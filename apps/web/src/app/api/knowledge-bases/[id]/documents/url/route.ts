/**
 * 网页 URL 与微信文章批量录入接口 (ADR-0028 / 工单 09 / ADR-0108)
 *
 * 接口契约：
 * POST /api/knowledge-bases/[id]/documents/url
 * - 输入：兼容 `{ urls: string[], batchRequestId?: string }` 与
 *   `{ items: Array<{ url: string; itemRequestId?: string }>, batchRequestId?: string }`（1 <= length <= 10）
 * - 鉴权：需要登录，严格校验知识库归属 (ACL 隔离) 且未归档（归档库返回 409）
 * - 安全：逐篇通过 @repo/shared 的 validateUrlLiteral 进行字面量与内网拦截；
 *   全部非法返回 400；部分合法部分非法则合法项继续受理、非法项记入 items[](status='rejected')
 * - 幂等与恢复：为每篇生成独立 itemRequestId（绝不以批次共享 ID 充当唯一标识）与 SHA-256 contentHash，
 *   复用 Wave 1 的 DocumentDispatchIntent（channel='web_url'）：
 *   - ready / queued / processing：复用原文档返回 status='reused'，绝不重复建档
 *   - received / 可重试 failed：对原记录补发入队，绝不新建第二份文档
 *   - 致命失败：保留失败状态并返回明确原因与下一步建议
 * - 隔离：每篇新链接独立事务落库并逐篇独立 try/catch 入队，单篇队列异常保留 received 不阻断其余链接
 * - 配额：单知识库上限 50 篇；复用/补投项不占新增配额；纯新增全批超限时返回 429，
 *   混合批次超容量时优先处理复用/可容纳新项，超额新项记入 rejected
 * - 响应：202，载荷包含 `{ batchRequestId, documents, items, summary }`
 */

import { createHash, randomUUID } from 'node:crypto';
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
  buildUrlStorageKey,
  validateUrlLiteral,
  deriveDocumentDeliveryStage,
  isDocumentSearchable,
  type DocumentDeliveryStage,
} from '@repo/shared';
import { ragIndexQueue, JOB_NAMES } from '@repo/queue';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import {
  ApiError,
  ErrorCode,
  createErrorResponse,
  createSuccessResponse,
  handleAuthError,
} from '@/lib/api/responses';

const URL_CHANNEL = 'web_url';
const MAX_URLS_PER_BATCH = 10;
const INVALID_URL_NEXT_ACTION = '请修正为可公开访问的 HTTP/HTTPS 网址后重试';
const LOST_ACK_NEXT_ACTION = '已接收等待后台补投，可稍后刷新或单独重试';
const CAPACITY_NEXT_ACTION = '请清理过期文档或新建知识库后仅重试未入库项';

interface RouteContext {
  params: Promise<{ id: string }>;
}

interface RawBatchEntry {
  url: unknown;
  itemRequestId?: unknown;
}

type BatchItemStatus = 'queued' | 'received' | 'reused' | 'rejected' | 'failed';

interface BatchUrlSummary {
  total: number;
  queued: number;
  received: number;
  reused: number;
  rejected: number;
  failed: number;
}

interface BatchUrlItemResult {
  index: number;
  url: string;
  normalizedUrl?: string;
  itemRequestId?: string;
  status: BatchItemStatus;
  deliveryStage?: DocumentDeliveryStage;
  searchable?: boolean;
  documentId?: string;
  document?: Record<string, unknown>;
  error?: string;
  nextAction?: string;
  retried?: boolean;
}

interface ExistingDocWithIntent {
  document: {
    id: string;
    name: string;
    storageKey: string;
    status: string;
    version: number;
    sourceUrl: string | null;
    errorMessage?: string | null;
    [key: string]: unknown;
  };
  intent: {
    documentVersion?: number;
    deliveryStage?: string | null;
    isFatal?: boolean;
    attemptCount?: number;
    maxAttempts?: number;
    nextRetryAt?: Date | string | null;
    lastError?: string | null;
  } | null;
}

/** 计算文本的 SHA-256 十六进制摘要 */
function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * 为单篇链接确定性或随机生成独立请求标识（严禁复用批次共享 ID）。
 * 顺序：显式传入 itemRequestId > 由 batchRequestId 与规范化 URL 确定性派生 > 独立 UUID。
 */
function resolveItemRequestId(
  explicitId: unknown,
  batchRequestId: string | null,
  normalizedUrl: string
): string {
  if (typeof explicitId === 'string' && explicitId.trim()) {
    return explicitId.trim();
  }
  if (batchRequestId) {
    return `url_${sha256Hex(`${batchRequestId}:${normalizedUrl}`).slice(0, 32)}`;
  }
  return `url_${randomUUID()}`;
}

/** 附加投递阶段与可检索标志到对外文档对象 */
function enrichDocument(
  doc: ExistingDocWithIntent['document'],
  intent?: ExistingDocWithIntent['intent'] | null
): Record<string, unknown> {
  const matchedIntent =
    intent && (intent.documentVersion == null || intent.documentVersion === doc.version)
      ? intent
      : null;
  const deliveryStage = deriveDocumentDeliveryStage(doc.status, matchedIntent?.deliveryStage);
  return {
    ...doc,
    deliveryStage,
    searchable: isDocumentSearchable(deliveryStage),
    isFatal: matchedIntent?.isFatal ?? false, // qa-mutate-ignore: 布尔值或 undefined，?? 与 || 等价
    attemptCount: matchedIntent?.attemptCount ?? 0, // qa-mutate-ignore: 计数值非负整数或 undefined，0 ?? 0 与 0 || 0 等价
    maxAttempts: matchedIntent?.maxAttempts ?? 3, // qa-mutate-ignore: 最大重试次数为正整数或 undefined，?? 与 || 等价
  };
}

/** 根据结果列表计算状态汇总 */
function buildSummary(items: BatchUrlItemResult[]): BatchUrlSummary {
  const summary: BatchUrlSummary = {
    total: items.length,
    queued: 0,
    received: 0,
    reused: 0,
    rejected: 0,
    failed: 0,
  };
  for (const item of items) {
    summary[item.status] += 1;
  }
  return summary;
}

/** 安全查询已有投递意图（兼容未完整挂载 helper 的精简测试替身） */
async function lookupExistingByItemKeyOrSourceUrl(params: {
  userId: string;
  knowledgeBaseId: string;
  itemRequestId: string;
  originalUrl: string;
}): Promise<ExistingDocWithIntent | null> {
  // 1. 优先按 (userId, knowledgeBaseId, channel, requestId) 查投递意图
  if (typeof findDispatchIntentByRequestKey === 'function') {
    const byKey = await findDispatchIntentByRequestKey({
      userId: params.userId,
      knowledgeBaseId: params.knowledgeBaseId,
      channel: URL_CHANNEL,
      requestId: params.itemRequestId,
    });
    if (byKey && byKey.document) {
      return {
        document: byKey.document as unknown as ExistingDocWithIntent['document'],
        intent: byKey,
      };
    }
  }

  // 2. 兼容回查同知识库未删除的相同 sourceUrl 活跃文档及其最新意图
  if (typeof prisma.document?.findFirst === 'function') {
    const bySource = await prisma.document.findFirst({
      where: {
        knowledgeBaseId: params.knowledgeBaseId,
        userId: params.userId,
        sourceType: 'url',
        sourceUrl: params.originalUrl,
        deletedAt: null,
      },
      orderBy: { createdAt: 'desc' },
    });
    if (bySource) {
      let latestIntent: ExistingDocWithIntent['intent'] = null;
      if (typeof findLatestDispatchIntentsByDocumentIds === 'function') {
        const intentMap = await findLatestDispatchIntentsByDocumentIds([bySource.id]);
        latestIntent = intentMap.get(bySource.id) ?? null;
      }
      return {
        document: bySource as unknown as ExistingDocWithIntent['document'],
        intent: latestIntent,
      };
    }
  }

  return null;
}

/** 投递单篇链接抓取任务到队列并在确认后推进投递阶段为 queued */
async function enqueueUrlDocument(params: {
  doc: ExistingDocWithIntent['document'];
  knowledgeBaseId: string;
  userId: string;
  intent: ExistingDocWithIntent['intent'];
}): Promise<{ queuedConfirmed: boolean; finalIntent: ExistingDocWithIntent['intent'] }> {
  let finalIntent = params.intent;
  try {
    await ragIndexQueue.add(
      JOB_NAMES.RAG_INDEX,
      {
        documentId: params.doc.id,
        knowledgeBaseId: params.knowledgeBaseId,
        userId: params.userId,
        version: params.doc.version ?? 1,
        storageKey: params.doc.storageKey,
        fileName: `${params.doc.name}.md`,
        sourceType: 'url',
        sourceUrl: params.doc.sourceUrl ?? undefined,
      },
      {
        attempts: 2,
        backoff: { type: 'exponential', delay: 3000 },
        removeOnComplete: true,
      }
    );

    if (typeof markDispatchQueued === 'function') {
      const queuedRes = await markDispatchQueued({
        documentId: params.doc.id,
        documentVersion: params.doc.version ?? 1,
      });
      if (queuedRes?.intent) {
        finalIntent = queuedRes.intent;
      }
    }
    return { queuedConfirmed: true, finalIntent };
  } catch (queueError) {
    console.error('[knowledge-bases/documents/url] 单篇任务入队异常:', {
      documentId: params.doc.id,
      error: queueError,
    });
    return { queuedConfirmed: false, finalIntent };
  }
}

export async function POST(req: NextRequest, context: RouteContext) {
  try {
    const user = await getCurrentUser(req);
    const { id: knowledgeBaseId } = await context.params;

    // 1. 校验知识库存在性、归属与归档状态（越权返回 404，已归档返回 409）
    const kb = await prisma.knowledgeBase.findUnique({
      where: { id: knowledgeBaseId },
    });

    if (!kb || kb.userId !== user.id) {
      return ApiError.notFound('知识库不存在');
    }

    if (kb.status === 'archived') {
      return createErrorResponse(
        '该知识库已归档，暂停导入网页链接',
        ErrorCode.INVALID_REQUEST,
        409
      );
    }

    // 2. 解析请求体（兼容 urls 数组与 items 对象数组）
    let body: { urls?: unknown; items?: unknown; batchRequestId?: unknown };
    try {
      body = await req.json();
    } catch {
      return ApiError.badRequest('无效的 JSON 请求体');
    }

    const batchRequestId =
      typeof body.batchRequestId === 'string' && body.batchRequestId.trim()
        ? body.batchRequestId.trim()
        : null;

    let rawEntries: RawBatchEntry[];
    if (Array.isArray(body.items) && body.items.length > 0) {
      rawEntries = body.items.map((entry) => {
        if (entry && typeof entry === 'object') {
          const obj = entry as { url?: unknown; itemRequestId?: unknown };
          return { url: obj.url, itemRequestId: obj.itemRequestId };
        }
        return { url: '' };
      });
    } else if (Array.isArray(body.urls) && body.urls.length > 0) {
      rawEntries = body.urls.map((url) => ({ url }));
    } else {
      return ApiError.badRequest('请至少提供一个有效的网页网址');
    }

    if (rawEntries.length > MAX_URLS_PER_BATCH) {
      return ApiError.badRequest(`单次最多允许导入 ${MAX_URLS_PER_BATCH} 个网址，请分批导入`);
    }

    // 3. 逐篇执行格式与 SSRF 安全校验
    interface ValidCandidate {
      index: number;
      original: string;
      normalizedUrl: string;
      contentHash: string;
      itemRequestId: string;
      url: URL;
      hostname: string;
    }

    const results = new Array<BatchUrlItemResult>(rawEntries.length);
    const validCandidates: ValidCandidate[] = [];

    for (let index = 0; index < rawEntries.length; index++) {
      const entry = rawEntries[index];
      const rawUrl = typeof entry.url === 'string' ? entry.url.trim() : '';

      if (!rawUrl) {
        results[index] = {
          index,
          url: rawUrl,
          status: 'rejected',
          error: '列表中包含空网址',
          nextAction: INVALID_URL_NEXT_ACTION,
        };
        continue;
      }

      const guard = validateUrlLiteral(rawUrl);
      if (!guard.ok) {
        results[index] = {
          index,
          url: rawUrl,
          status: 'rejected',
          error: `网址 [${rawUrl}] 校验未通过: ${guard.reason}`,
          nextAction: INVALID_URL_NEXT_ACTION,
        };
        continue;
      }

      const normalizedUrl = guard.url.toString();
      const itemRequestId = resolveItemRequestId(entry.itemRequestId, batchRequestId, normalizedUrl);
      validCandidates.push({
        index,
        original: rawUrl,
        normalizedUrl,
        contentHash: sha256Hex(normalizedUrl),
        itemRequestId,
        url: guard.url,
        hostname: guard.hostname,
      });
    }

    // 若全部链接均被拒绝（0 条合法），返回 400 并携带明细
    if (validCandidates.length === 0) {
      const firstRejected = results.find((item) => item?.status === 'rejected');
      const summary = buildSummary(results);
      return createErrorResponse(
        firstRejected?.error || '所有网址均未通过安全与格式校验',
        ErrorCode.INVALID_REQUEST,
        400,
        {
          batchRequestId,
          items: results,
          summary,
        }
      );
    }

    // 4. 逐篇探测幂等复用/补投状态（仅对批内首次出现的规范化 URL 查询数据库）
    const existingByIndex = new Map<number, ExistingDocWithIntent>();
    const duplicateOfIndex = new Map<number, number>();
    const firstIndexByNormalizedUrl = new Map<string, number>();
    let newCandidateCount = 0;

    for (const candidate of validCandidates) {
      const prevIndex = firstIndexByNormalizedUrl.get(candidate.normalizedUrl);
      if (prevIndex !== undefined) {
        duplicateOfIndex.set(candidate.index, prevIndex);
        continue;
      }
      firstIndexByNormalizedUrl.set(candidate.normalizedUrl, candidate.index);

      const existing = await lookupExistingByItemKeyOrSourceUrl({
        userId: user.id,
        knowledgeBaseId,
        itemRequestId: candidate.itemRequestId,
        originalUrl: candidate.original,
      });
      if (existing) {
        existingByIndex.set(candidate.index, existing);
      } else {
        newCandidateCount += 1;
      }
    }

    // 5. 知识库容量检查（单库上限 50 篇；复用/补投项不占用新增配额）
    const currentCount = await prisma.document.count({
      where: {
        knowledgeBaseId,
        deletedAt: null,
      },
    });
    const remainingCapacity = Math.max(
      0,
      RAG_CAPACITY_LIMITS.maxDocumentsPerKnowledgeBase - currentCount
    );
    const hasRejectedBeforeQuota = results.some((item) => item?.status === 'rejected');
    const hasExistingToHandle = existingByIndex.size > 0;

    // 当全部请求均为全新合法链接且无其他混合情况时，超限仍直接返回 429
    if (
      newCandidateCount > remainingCapacity &&
      !hasRejectedBeforeQuota &&
      !hasExistingToHandle
    ) {
      return ApiError.tooManyRequests(RAG_CAPACITY_ERROR_MESSAGES.maxDocuments);
    }

    // 6. 逐篇独立受理、独立事务落库并独立 try/catch 投递队列
    let availableNewSlots = remainingCapacity;
    const responseDocuments: Record<string, unknown>[] = [];
    const seenDocIds = new Set<string>();

    const recordDocument = (docObj: Record<string, unknown>) => {
      const id = typeof docObj.id === 'string' ? docObj.id : '';
      if (id && seenDocIds.has(id)) return;
      if (id) seenDocIds.add(id);
      responseDocuments.push(docObj);
    };

    for (const candidate of validCandidates) {
      const dupIndex = duplicateOfIndex.get(candidate.index);
      if (dupIndex !== undefined) {
        const origin = results[dupIndex];
        results[candidate.index] = {
          index: candidate.index,
          url: candidate.original,
          normalizedUrl: candidate.normalizedUrl,
          itemRequestId: candidate.itemRequestId,
          status: origin.status === 'rejected' || origin.status === 'failed' ? origin.status : 'reused',
          deliveryStage: origin.deliveryStage,
          searchable: origin.searchable,
          documentId: origin.documentId,
          document: origin.document,
          error: origin.error,
          nextAction:
            origin.status === 'rejected' || origin.status === 'failed'
              ? origin.nextAction
              : '与同批重复链接已合并，不重复建档',
        };
        continue;
      }

      const existing = existingByIndex.get(candidate.index);
      if (existing) {
        const matchedIntentStage =
          existing.intent && existing.intent.documentVersion === existing.document.version
            ? existing.intent.deliveryStage
            : undefined;
        const currentStage = deriveDocumentDeliveryStage(
          existing.document.status,
          matchedIntentStage
        );

        // 已就绪/已排队/处理中：直接复用原记录，绝不重复建档或重复入队
        if (currentStage === 'ready' || currentStage === 'queued' || currentStage === 'processing') {
          const enriched = enrichDocument(existing.document, existing.intent);
          recordDocument(enriched);
          results[candidate.index] = {
            index: candidate.index,
            url: candidate.original,
            normalizedUrl: candidate.normalizedUrl,
            itemRequestId: candidate.itemRequestId,
            status: 'reused',
            deliveryStage: currentStage,
            searchable: isDocumentSearchable(currentStage),
            documentId: existing.document.id,
            document: enriched,
            nextAction:
              currentStage === 'ready'
                ? '已可检索'
                : '正在后台处理，请稍后刷新查看状态',
          };
          continue;
        }

        // 致命失败项：保留失败状态并提示用户修正，不新建第二份文档
        if (existing.intent?.isFatal) {
          const enriched = enrichDocument(existing.document, existing.intent);
          recordDocument(enriched);
          results[candidate.index] = {
            index: candidate.index,
            url: candidate.original,
            normalizedUrl: candidate.normalizedUrl,
            itemRequestId: candidate.itemRequestId,
            status: 'failed',
            deliveryStage: 'failed',
            searchable: false,
            documentId: existing.document.id,
            document: enriched,
            error: existing.intent.lastError || existing.document.errorMessage || '该链接抓取失败',
            nextAction: '请检查链接是否可公开访问，修正后重试',
          };
          continue;
        }

        // 入队确认丢失（received）或可重试失败（failed）：对原记录补发入队，绝不新建第二份文档
        const enqueueRes = await enqueueUrlDocument({
          doc: existing.document,
          knowledgeBaseId,
          userId: user.id,
          intent: existing.intent,
        });
        const finalStage: DocumentDeliveryStage = enqueueRes.queuedConfirmed ? 'queued' : 'received';
        const enriched = enrichDocument(
          existing.document,
          enqueueRes.finalIntent ?? {
            deliveryStage: finalStage,
            isFatal: false,
            attemptCount: existing.intent?.attemptCount ?? 0,
            maxAttempts: existing.intent?.maxAttempts ?? 3,
          }
        );
        recordDocument(enriched);
        results[candidate.index] = {
          index: candidate.index,
          url: candidate.original,
          normalizedUrl: candidate.normalizedUrl,
          itemRequestId: candidate.itemRequestId,
          status: enqueueRes.queuedConfirmed ? 'queued' : 'received',
          deliveryStage: finalStage,
          searchable: false,
          documentId: existing.document.id,
          document: enriched,
          retried: true,
          ...(enqueueRes.queuedConfirmed
            ? { nextAction: '已重新加入排队，等待后台抓取与切片' }
            : {
                error: '入队确认暂未完成',
                nextAction: LOST_ACK_NEXT_ACTION,
              }),
        };
        continue;
      }

      // 全新链接：先检查剩余配额
      if (availableNewSlots <= 0) {
        results[candidate.index] = {
          index: candidate.index,
          url: candidate.original,
          normalizedUrl: candidate.normalizedUrl,
          itemRequestId: candidate.itemRequestId,
          status: 'rejected',
          error: RAG_CAPACITY_ERROR_MESSAGES.maxDocuments,
          nextAction: CAPACITY_NEXT_ACTION,
        };
        continue;
      }
      availableNewSlots -= 1;

      // 单篇独立事务落库：创建 Document + DocumentDispatchIntent(channel='web_url', deliveryStage='received')
      let createdDoc: ExistingDocWithIntent['document'];
      let createdIntent: ExistingDocWithIntent['intent'] = null;
      try {
        const pathSuffix = candidate.url.pathname.replace(/^\/|\/$/g, '').slice(0, 24);
        const initialName = pathSuffix
          ? `${candidate.hostname}/${pathSuffix}`
          : candidate.hostname;
        // 存储路径由共享布局构造器统一产出：docs/{userId}/url-{timestamp}-{rand}/v1/content.md
        const storageKey = buildUrlStorageKey({
          userId: user.id,
          timestamp: Date.now(),
          randomToken: Math.random().toString(36).slice(2, 10),
        });

        const txResult = await prisma.$transaction(async (tx) => {
          const doc = await tx.document.create({
            data: {
              knowledgeBaseId,
              userId: user.id,
              name: initialName,
              storageKey,
              status: 'pending',
              version: 1,
              sourceType: 'url',
              sourceUrl: candidate.original,
              contentHash: candidate.contentHash,
            },
          });

          let intent: ExistingDocWithIntent['intent'] = null;
          if (typeof createDispatchIntentInTransaction === 'function') {
            intent = await createDispatchIntentInTransaction(tx, {
              userId: user.id,
              knowledgeBaseId,
              documentId: doc.id,
              documentVersion: doc.version ?? 1,
              channel: URL_CHANNEL,
              requestId: candidate.itemRequestId,
              contentHash: candidate.contentHash,
            });
          } else if (typeof tx.documentDispatchIntent?.create === 'function') {
            intent = await tx.documentDispatchIntent.create({
              data: {
                userId: user.id,
                knowledgeBaseId,
                documentId: doc.id,
                documentVersion: doc.version ?? 1,
                channel: URL_CHANNEL,
                requestId: candidate.itemRequestId,
                contentHash: candidate.contentHash,
                deliveryStage: 'received',
                attemptCount: 0,
                maxAttempts: 3,
                isFatal: false,
              },
            });
          }

          return { doc, intent };
        });

        createdDoc = txResult.doc as unknown as ExistingDocWithIntent['document'];
        createdIntent = txResult.intent;
      } catch (dbErr) {
        console.error('[knowledge-bases/documents/url] 单篇落库异常:', {
          url: candidate.original,
          error: dbErr,
        });
        results[candidate.index] = {
          index: candidate.index,
          url: candidate.original,
          normalizedUrl: candidate.normalizedUrl,
          itemRequestId: candidate.itemRequestId,
          status: 'failed',
          deliveryStage: 'failed',
          searchable: false,
          error: '创建导入记录失败，请重试',
          nextAction: '请稍后单独重试该链接',
        };
        continue;
      }

      // 事务提交后逐篇入队（独立 try/catch 隔离单篇异常）
      const enqueueRes = await enqueueUrlDocument({
        doc: createdDoc,
        knowledgeBaseId,
        userId: user.id,
        intent: createdIntent,
      });
      const finalStage: DocumentDeliveryStage = enqueueRes.queuedConfirmed ? 'queued' : 'received';
      const enriched = enrichDocument(
        createdDoc,
        enqueueRes.finalIntent ?? {
          deliveryStage: finalStage,
          isFatal: false,
          attemptCount: 0,
          maxAttempts: 3,
        }
      );
      recordDocument(enriched);

      results[candidate.index] = {
        index: candidate.index,
        url: candidate.original,
        normalizedUrl: candidate.normalizedUrl,
        itemRequestId: candidate.itemRequestId,
        status: enqueueRes.queuedConfirmed ? 'queued' : 'received',
        deliveryStage: finalStage,
        searchable: false,
        documentId: createdDoc.id,
        document: enriched,
        ...(enqueueRes.queuedConfirmed
          ? { nextAction: '已加入排队，等待后台抓取与切片' }
          : {
              error: '入队确认暂未完成',
              nextAction: LOST_ACK_NEXT_ACTION,
            }),
      };
    }

    const summary = buildSummary(results);
    const hasIssues = summary.rejected > 0 || summary.failed > 0 || summary.received > 0;

    return createSuccessResponse(
      {
        batchRequestId: batchRequestId ?? undefined,
        documents: responseDocuments,
        items: results,
        summary,
      },
      hasIssues
        ? '部分网页已处理，请查看逐篇结果并按需补交'
        : '网页抓取任务已接收，正在后台异步处理',
      202
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[knowledge-bases/documents/url] 导入网页外链异常:', error);
    return ApiError.internalError('导入网页失败，请稍后重试');
  }
}
