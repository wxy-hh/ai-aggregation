/**
 * 知识库文档列表、上传与批量软删除路由（工单 04 / 知识检索 RAG / ADR-0108）
 *
 * 接口契约：
 * - GET    /api/knowledge-bases/[id]/documents：获取指定知识库的未删除文档列表及投递阶段
 * - POST   /api/knowledge-bases/[id]/documents：向知识库上传文档（multipart/form-data）
 *   - 仅支持 PDF/Markdown/TXT，超限与非法文件立即拒绝且 DB/Storage 零残留
 *   - 已归档知识库拒绝写入（409）
 *   - 配额检查（50 文档/20000 切片）超限返回 429
 *   - 对象存储 key 由 @repo/shared 的 buildFileStorageKey 统一构造：docs/{userId}/{documentId}/v{version}/{filename}
 *   - 幂等性：携带 requestId 时核对 (userId, kbId, channel, requestId) 与 SHA-256 contentHash，一致返回已有状态，不同返回 409
 *   - 同事务写入 Document(status=pending, contentHash) 与 DocumentDispatchIntent(deliveryStage=received)
 *   - 队列确认入队后推进为 queued；队列异常保持 received 并返回 202「文档已接收，等待投递」
 * - DELETE /api/knowledge-bases/[id]/documents：批量软删除文档（请求体 { documentIds: string[] }，单次上限 100 篇）
 */

import { createHash } from 'node:crypto';
import { NextRequest } from 'next/server';
import {
  prisma,
  createDispatchIntentInTransaction,
  findDispatchIntentByRequestKey,
  findLatestDispatchIntentsByDocumentIds,
  markDispatchQueued,
} from '@repo/db';
import {
  RAG_CAPACITY_LIMITS,
  RAG_CAPACITY_ERROR_MESSAGES,
  buildFileStorageKey,
  validateRagDocument,
  deriveDocumentDeliveryStage,
  isDocumentSearchable,
} from '@repo/shared';
import { createStorageProvider } from '@repo/storage';
import { ragIndexQueue } from '@repo/queue';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import {
  ApiError,
  ErrorCode,
  createErrorResponse,
  createSuccessResponse,
  handleAuthError,
} from '@/lib/api/responses';
import { reclaimDocumentStorageAssets } from '@/lib/rag/storage-reclaim';

/**
 * 规范化文档对外响应结构，附加投递阶段与可检索标志。
 */
function attachDeliveryFields<
  T extends {
    id: string;
    status: string;
    version?: number;
  },
>(
  doc: T,
  intent?: {
    documentVersion?: number;
    deliveryStage?: string | null;
    nextRetryAt?: Date | string | null;
    isFatal?: boolean;
    attemptCount?: number;
    maxAttempts?: number;
  } | null
) {
  const matchedIntent =
    intent && (intent.documentVersion == null || doc.version == null || intent.documentVersion === doc.version)
      ? intent
      : null;
  const deliveryStage = deriveDocumentDeliveryStage(doc.status, matchedIntent?.deliveryStage);
  const nextRetryAtValue = matchedIntent?.nextRetryAt;
  return {
    ...doc,
    deliveryStage,
    nextRetryAt:
      nextRetryAtValue instanceof Date
        ? nextRetryAtValue.toISOString()
        : nextRetryAtValue ?? null,
    isFatal: matchedIntent?.isFatal ?? false,
    attemptCount: matchedIntent?.attemptCount ?? 0,
    maxAttempts: matchedIntent?.maxAttempts ?? 3,
    searchable: isDocumentSearchable(deliveryStage),
  };
}

/**
 * 修复部分环境（如 Node.js / multipart 解析器）对 UTF-8 文件名的 latin1 误解码
 */
function sanitizeUploadFileName(rawName: string): string {
  try {
    const candidate = Buffer.from(rawName, 'latin1').toString('utf8');
    // 若还原后不包含替换字符且包含有效多字节字符，采用还原结果
    if (!candidate.includes('�') && candidate !== rawName) {
      return candidate;
    }
  } catch {
    // 忽略异常，降级回原始文件名
  }
  return rawName;
}

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * 获取知识库的有效文档列表
 */
export async function GET(req: NextRequest, context: RouteContext) {
  try {
    const user = await getCurrentUser(req);
    const { id: knowledgeBaseId } = await context.params;

    // 校验知识库归属
    const kb = await prisma.knowledgeBase.findUnique({
      where: { id: knowledgeBaseId },
    });

    if (!kb || kb.userId !== user.id) {
      return ApiError.notFound('知识库不存在');
    }

    const documents = await prisma.document.findMany({
      where: {
        knowledgeBaseId,
        userId: user.id,
        deletedAt: null,
      },
      orderBy: { createdAt: 'desc' },
    });

    const intentMap = await findLatestDispatchIntentsByDocumentIds(
      documents.map((doc) => doc.id)
    );
    const enrichedDocuments = documents.map((doc) =>
      attachDeliveryFields(doc, intentMap.get(doc.id))
    );

    return createSuccessResponse({ documents: enrichedDocuments });
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[knowledge-bases/documents] 获取文档列表失败:', error);
    return ApiError.internalError('获取文档列表失败，请稍后重试');
  }
}

/**
 * 上传文档到知识库
 */
export async function POST(req: NextRequest, context: RouteContext) {
  try {
    const user = await getCurrentUser(req);
    const { id: knowledgeBaseId } = await context.params;

    // 1. 校验知识库存在性与所有权（越权访问返回 404）
    const kb = await prisma.knowledgeBase.findUnique({
      where: { id: knowledgeBaseId },
    });

    if (!kb || kb.userId !== user.id) {
      return ApiError.notFound('知识库不存在');
    }

    if (kb.status === 'archived') {
      return createErrorResponse(
        '该知识库已归档，暂停写入新文档',
        ErrorCode.INVALID_REQUEST,
        409
      );
    }

    // 2. 解析 multipart/form-data
    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      return ApiError.badRequest('无效的表单数据，请使用 multipart/form-data');
    }

    const file = formData.get('file');
    if (!file || !(file instanceof Blob)) {
      return ApiError.badRequest('缺少上传文件');
    }

    const rawFileName = (file as { name?: string }).name || 'document.txt';
    const fileName = sanitizeUploadFileName(rawFileName);
    const fileSize = file.size;
    const fileType = file.type || '';

    const requestId =
      (formData.get('requestId') as string | null)?.trim() ||
      req.headers.get('x-request-id')?.trim() ||
      req.headers.get('idempotency-key')?.trim() ||
      null;

    const specifiedDocId = (formData.get('documentId') as string | null)?.trim() || null;

    // 3. 文件格式与大小严格校验（QA-015：非法/超大文件拒绝且 DB/Storage 零残留）
    const validation = validateRagDocument({
      name: fileName,
      size: fileSize,
      type: fileType,
    });

    if (!validation.valid) {
      return ApiError.badRequest(validation.error);
    }

    const safeFileName = validation.safeName;

    // 读取文件内容并计算 SHA-256 指纹，供幂等冲突检测与投递意图落库使用
    const buffer = Buffer.from(await file.arrayBuffer());
    const contentHash = createHash('sha256').update(buffer).digest('hex');

    // 4. 幂等检查：优先核对 DocumentDispatchIntent（校验 contentHash），兼容旧 Task
    if (requestId) {
      const existingIntent = await findDispatchIntentByRequestKey({
        userId: user.id,
        knowledgeBaseId,
        channel: 'web_file',
        requestId,
      });

      if (existingIntent) {
        if (existingIntent.contentHash !== contentHash) {
          return createErrorResponse(
            '相同请求标识对应的文件内容不一致，存在幂等冲突，请使用新的请求标识重新上传',
            ErrorCode.INVALID_REQUEST,
            409
          );
        }
        return createSuccessResponse(
          {
            document: attachDeliveryFields(existingIntent.document, existingIntent),
          },
          '文档已接收（幂等）',
          202
        );
      }

      const existingTask = await prisma.task.findUnique({
        where: {
          userId_requestId: {
            userId: user.id,
            requestId,
          },
        },
      });

      if (existingTask && existingTask.output && typeof existingTask.output === 'object') {
        const docId = (existingTask.output as { documentId?: string }).documentId;
        if (docId) {
          const doc = await prisma.document.findUnique({
            where: { id: docId },
          });
          if (doc) {
            return createSuccessResponse(
              { document: attachDeliveryFields(doc) },
              '文档已接收（幂等）',
              202
            );
          }
        }
      }
    }

    // 5. 检查是否为同名或指定文档的重上传（重上传同文档 version+1）
    let existingDoc = null;
    if (specifiedDocId) {
      existingDoc = await prisma.document.findFirst({
        where: {
          id: specifiedDocId,
          knowledgeBaseId,
          userId: user.id,
          deletedAt: null,
        },
      });
    } else {
      existingDoc = await prisma.document.findFirst({
        where: {
          knowledgeBaseId,
          userId: user.id,
          name: safeFileName,
          deletedAt: null,
        },
      });
    }

    const isReupload = Boolean(existingDoc);

    // 6. 容量配额检查（QA-009：超出时返回中文 429 提示）
    if (!isReupload) {
      // 检查当前知识库未删除文档数量（单库上限 50 篇）
      const docCount = await prisma.document.count({
        where: {
          knowledgeBaseId,
          userId: user.id,
          deletedAt: null,
        },
      });

      if (docCount >= RAG_CAPACITY_LIMITS.maxDocumentsPerKnowledgeBase) {
        return ApiError.tooManyRequests(RAG_CAPACITY_ERROR_MESSAGES.maxDocuments);
      }
    }

    // 检查用户跨库总切片数量（上限 20000 个切片）
    const totalChunks = await prisma.documentChunk.count({
      where: { userId: user.id },
    });

    if (totalChunks >= RAG_CAPACITY_LIMITS.maxChunksPerUser) {
      return ApiError.tooManyRequests(RAG_CAPACITY_ERROR_MESSAGES.maxChunks);
    }

    // 7. 计算目标 Document ID 与版本号
    const targetDocId = existingDoc
      ? existingDoc.id
      : (globalThis.crypto?.randomUUID?.() ?? `doc_${Date.now()}_${Math.random().toString(36).slice(2)}`);
    const targetVersion = existingDoc ? existingDoc.version + 1 : 1;

    // 8. 对象存储 key 由共享布局构造器统一产出：docs/{userId}/{documentId}/v{version}/{filename}
    const storageKey = buildFileStorageKey({
      userId: user.id,
      documentId: targetDocId,
      version: targetVersion,
      safeFileName,
    });

    // 9. 将文件写入对象存储
    const storage = createStorageProvider();
    await storage.upload(storageKey, buffer, fileType || 'application/octet-stream');

    // 10. 数据库事务落库：同事务写 Document(pending, contentHash) + DocumentDispatchIntent(received) + 兼容 Task
    const { document, dispatchIntent } = await prisma.$transaction(async (tx) => {
      let doc;
      if (existingDoc) {
        doc = await tx.document.update({
          where: { id: targetDocId },
          data: {
            name: safeFileName,
            storageKey,
            status: 'pending',
            version: targetVersion,
            contentHash,
            errorMessage: null,
          },
        });
      } else {
        doc = await tx.document.create({
          data: {
            id: targetDocId,
            knowledgeBaseId,
            userId: user.id,
            name: safeFileName,
            storageKey,
            status: 'pending',
            version: 1,
            chunkCount: 0,
            contentHash,
          },
        });
      }

      const intent = await createDispatchIntentInTransaction(tx, {
        userId: user.id,
        knowledgeBaseId,
        documentId: doc.id,
        documentVersion: doc.version,
        channel: 'web_file',
        requestId,
        contentHash,
      });

      if (requestId) {
        await tx.task.create({
          data: {
            userId: user.id,
            requestId,
            type: 'rag:document_upload',
            status: 'completed',
            input: {
              fileName: safeFileName,
              knowledgeBaseId,
            },
            output: { documentId: doc.id },
          },
        });
      }

      return { document: doc, dispatchIntent: intent };
    });

    // 11. 事务提交后再投递至 rag-index 索引队列：仅确认入队成功才推进 queued
    let finalIntent = dispatchIntent;
    let queuedConfirmed = false;
    try {
      await ragIndexQueue.add(
        'index-document',
        {
          documentId: document.id,
          knowledgeBaseId,
          userId: user.id,
          version: document.version,
          storageKey,
          fileName: safeFileName,
        },
        {
          jobId: `rag-index-${document.id}-v${document.version}`,
          attempts: 3,
          backoff: {
            type: 'exponential',
            delay: 2000,
          },
        }
      );
      const queuedRes = await markDispatchQueued({
        documentId: document.id,
        documentVersion: document.version,
      });
      if (queuedRes.intent) {
        finalIntent = queuedRes.intent;
      }
      queuedConfirmed = true;
    } catch (queueError) {
      console.error('[knowledge-bases/documents] 派发 rag-index 队列任务失败:', queueError);
      // 队列故障时保持 deliveryStage = 'received'，由后台补投扫描器恢复投递
    }

    // 12. 返回 202，明确区分「已上传并加入排队」与「已接收，等待投递」
    return createSuccessResponse(
      { document: attachDeliveryFields(document, finalIntent) },
      queuedConfirmed ? '文档已上传并加入排队' : '文档已接收，等待投递',
      202
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[knowledge-bases/documents] 文档上传失败:', error);
    return ApiError.internalError('文档上传失败，请稍后重试');
  }
}

const MAX_BATCH_DELETE_DOCUMENTS = 100;

/**
 * 批量软删除知识库文档
 * 原子标记 deletedAt，幂等且严格校验归属权，删除后立即退出检索召回
 */
export async function DELETE(req: NextRequest, context: RouteContext) {
  try {
    const user = await getCurrentUser(req);
    const { id: knowledgeBaseId } = await context.params;

    const kb = await prisma.knowledgeBase.findUnique({
      where: { id: knowledgeBaseId },
    });

    if (!kb || kb.userId !== user.id) {
      return ApiError.notFound('知识库不存在');
    }

    const body = await req.json().catch(() => null);
    if (!body || !Array.isArray(body.documentIds)) {
      return ApiError.badRequest('请提供要删除的文档 ID 列表');
    }

    const uniqueIds: string[] = Array.from(
      new Set<string>(
        body.documentIds
          .filter((id: unknown): id is string => typeof id === 'string')
          .map((id: string) => id.trim())
          .filter((id: string) => id.length > 0)
      )
    );

    if (uniqueIds.length === 0) {
      return ApiError.badRequest('请至少选择一篇要删除的文档');
    }

    if (uniqueIds.length > MAX_BATCH_DELETE_DOCUMENTS) {
      return ApiError.badRequest(`单次最多批量删除 ${MAX_BATCH_DELETE_DOCUMENTS} 篇文档`);
    }

    const rawDocsToReclaim =
      typeof prisma.document.findMany === 'function'
        ? await prisma.document.findMany({
            where: {
              id: { in: uniqueIds },
              knowledgeBaseId,
              userId: user.id,
              deletedAt: null,
            },
            select: {
              sourceType: true,
              storageKey: true,
              metadata: true,
            },
          })
        : [];
    const docsToReclaim = Array.isArray(rawDocsToReclaim) ? rawDocsToReclaim : [];

    const result = await prisma.document.updateMany({
      where: {
        id: { in: uniqueIds },
        knowledgeBaseId,
        userId: user.id,
        deletedAt: null,
      },
      data: {
        deletedAt: new Date(),
      },
    });

    if (result.count > 0 && docsToReclaim.length > 0) {
      await reclaimDocumentStorageAssets(
        docsToReclaim.map((d) => ({
          userId: user.id,
          sourceType: d.sourceType,
          storageKey: d.storageKey,
          metadata: d.metadata,
        })),
        { logTag: 'knowledge-bases/documents' }
      );
    }

    return createSuccessResponse(
      { deletedCount: result.count },
      `已删除 ${result.count} 篇文档`
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[knowledge-bases/documents] 批量删除文档失败:', error);
    return ApiError.internalError('批量删除文档失败，请稍后重试');
  }
}
