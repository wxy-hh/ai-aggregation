/**
 * 知识库单文档全文只读内容与安全隔离路由（DocumentPreview 读取投影）
 *
 * 接口契约：
 * - GET /api/knowledge-bases/[id]/documents/[docId]/content
 *   - 权限守卫：强制认证用户并校验知识库与文档所属权 (userId === user.id)；
 *   - 越权/不存在/已软删除：一律返回 404 Not Found；
 *   - 状态门控、正文来源与回退、当前版本切片、源资产签名与 DTO 组装全部由
 *     DocumentPreviewProjection 决定；本路由只负责认证、归属校验、依赖装配与 HTTP 映射；
 *   - 投影读取失败统一映射为既有中文 500，不返回 ready 空白页。
 */

import { NextRequest, NextResponse } from 'next/server';
import {
  evaluateKnowledgeSourceAvailability,
  findDocumentVersion,
} from '@repo/db';
import { createStorageProvider } from '@repo/storage';
import { deriveSourceFormat, isDocumentStatus } from '@repo/shared';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import {
  ApiError,
  ErrorCode,
  createErrorResponse,
  createSuccessResponse,
  handleAuthError,
} from '@/lib/api/responses';
import { loadOwnedDocument } from '@/lib/api/owned-document';
import { createDocumentPreviewChunkLoader } from '@/lib/rag/document-preview-chunk-loader';
import type { DocumentPreviewData } from '@/lib/rag/document-preview-contract';
import { DocumentPreviewProjection } from '@/lib/rag/document-preview-projection';

interface RouteContext {
  params: Promise<{ id: string; docId: string }>;
}

/** 构造携带稳定机器码 code 的来源状态错误响应（工单 08 / ADR-0106） */
function sourceErrorResponse(params: {
  status: number;
  error: string;
  code: 'SOURCE_DELETED' | 'SOURCE_ARCHIVED' | 'VERSION_RECLAIMED';
  errorCode: (typeof ErrorCode)[keyof typeof ErrorCode];
  details?: Record<string, unknown>;
}) {
  return NextResponse.json(
    {
      success: false as const,
      error: params.error,
      code: params.code,
      errorCode: params.errorCode,
      ...(params.details ? { details: params.details } : {}),
    },
    { status: params.status }
  );
}

/** 构造不可用版本的中文提示 */
function buildUnavailableVersionMessage(
  version: number,
  status: string,
  errorMessage?: string | null
): string {
  switch (status) {
    case 'failed':
      return errorMessage
        ? `所请求的版本 v${version} 构建失败：${errorMessage}，暂不可预览`
        : `所请求的版本 v${version} 构建失败，暂不可预览`;
    case 'processing':
      return `所请求的版本 v${version} 正在处理中，暂不可预览`;
    case 'superseded':
      return `所请求的版本 v${version} 已被新版本替代，请查看当前检索版本`;
    case 'pending':
    default:
      return `所请求的版本 v${version} 尚未就绪，暂不可预览`;
  }
}

export async function GET(req: NextRequest, context: RouteContext) {
  try {
    const user = await getCurrentUser(req);
    const { id: knowledgeBaseId, docId } = await context.params;

    // 解析可选 ?version=N 查询参数
    const rawVersionParam = req.nextUrl.searchParams.get('version');
    let requestedVersion: number | null = null;
    if (rawVersionParam !== null) {
      if (!/^\d+$/.test(rawVersionParam) || Number(rawVersionParam) < 1) {
        return ApiError.badRequest('查询参数 version 必须为正整数');
      }
      requestedVersion = Number(rawVersionParam);
    }

    // 1-2. 认证后的知识库与文档归属校验由共享读取器统一完成（越权统一 404）
    const access = await loadOwnedDocument({
      userId: user.id,
      knowledgeBaseId,
      docId,
    });

    if (!access.ok) {
      if (access.reason === 'knowledgeBaseArchived') {
        return sourceErrorResponse({
          status: 409,
          error: '该知识库已归档，已暂停查询与访问，恢复活跃后可继续使用',
          code: 'SOURCE_ARCHIVED',
          errorCode: ErrorCode.INVALID_REQUEST,
        });
      }
      if (
        access.reason === 'documentNotFound' ||
        access.reason === 'knowledgeBaseNotFound'
      ) {
        const availability = await evaluateKnowledgeSourceAvailability({
          userId: user.id,
          knowledgeBaseId,
          documentId: access.reason === 'documentNotFound' ? docId : null,
        });
        if (availability === 'deleted') {
          return sourceErrorResponse({
            status: 404,
            error:
              access.reason === 'knowledgeBaseNotFound'
                ? '知识库不存在或已被删除'
                : '文档不存在或已被删除',
            code: 'SOURCE_DELETED',
            errorCode: ErrorCode.NOT_FOUND,
          });
        }
      }
      return access.response;
    }

    const { document } = access;
    const latestVersion = document.version;
    const servingVersion = document.servingVersion ?? null;
    const servingStorageKey = document.servingStorageKey ?? null;
    const servingChunkCount = document.servingChunkCount ?? 0;

    // 3. 明确指定 ?version=N 时严格核对对应版本状态，绝不拿旧版代答
    let targetDocForProjection: {
      id: string;
      knowledgeBaseId: string;
      name: string;
      version: number;
      status: string;
      storageKey: string;
      sourceType: string;
      sourceUrl: string | null;
      errorMessage: string | null;
    };

    if (requestedVersion !== null) {
      const versionRow = await findDocumentVersion({
        documentId: document.id,
        version: requestedVersion,
      });

      if (!versionRow) {
        return ApiError.notFound(`文档版本 v${requestedVersion} 不存在`);
      }

      if (versionRow.status !== 'ready' || requestedVersion !== servingVersion) {
        // 历史已替代版本：若同版授权切片仍存在，仅返回同版只读切片；否则返回 VERSION_RECLAIMED
        if (
          versionRow.status === 'superseded' ||
          (versionRow.status === 'ready' && requestedVersion !== servingVersion)
        ) {
          const chunkLoader = createDocumentPreviewChunkLoader({
            knowledgeBaseId,
            userId: user.id,
          });
          const sameVersionChunks = await chunkLoader({
            id: document.id,
            knowledgeBaseId: document.knowledgeBaseId,
            name: document.name,
            version: requestedVersion,
            status: 'ready',
            storageKey: versionRow.storageKey,
            sourceType: document.sourceType,
            sourceUrl: document.sourceUrl,
            errorMessage: null,
          });

          if (sameVersionChunks.length > 0) {
            const sourceFormat = deriveSourceFormat({
              sourceType: document.sourceType,
              storageKey: versionRow.storageKey,
            });
            return createSuccessResponse<DocumentPreviewData>({
              id: document.id,
              name: document.name,
              version: requestedVersion,
              latestVersion,
              servingVersion,
              servingChunkCount,
              currentServingVersion: servingVersion,
              isHistoricalVersion: true,
              chunksOnly: true,
              chunkCount: sameVersionChunks.length,
              status: 'ready',
              errorMessage: null,
              sourceFormat,
              renderMode: sourceFormat === 'pdf' ? 'pdf-chunks' : 'markdown',
              content: '',
              chunks: sameVersionChunks,
              originalUrl: null,
              sourceType: document.sourceType,
              sourceUrl: document.sourceUrl,
            });
          }

          return sourceErrorResponse({
            status: 409,
            error: `所请求的版本 v${requestedVersion} 已被新版本替代且原版已回收，无法查看原版依据`,
            code: 'VERSION_RECLAIMED',
            errorCode: ErrorCode.INVALID_REQUEST,
            details: {
              requestedVersion,
              currentServingVersion: servingVersion,
              latestVersion,
              canViewLatest: servingVersion !== null,
            },
          });
        }

        return createErrorResponse(
          buildUnavailableVersionMessage(
            requestedVersion,
            versionRow.status,
            versionRow.errorMessage
          ),
          ErrorCode.INVALID_REQUEST,
          409
        );
      }

      targetDocForProjection = {
        ...document,
        version: versionRow.version,
        storageKey: versionRow.storageKey,
        status: 'ready',
        errorMessage: null,
      };
    } else if (servingVersion !== null) {
      // 未指定 version 且存在有效检索版本：按服务版事实投影，即使最新版处理中或失败仍可预览旧版
      targetDocForProjection = {
        ...document,
        version: servingVersion,
        storageKey: servingStorageKey || document.storageKey,
        status: 'ready',
        errorMessage: null,
      };
    } else {
      // 首次构建尚未完成（servingVersion 为空）：保持非 ready 状态门控
      targetDocForProjection = document;
    }

    // 4. Prisma 列是 string；进入投影前收窄为四态，脏数据落 500 而不是伪装成索引中
    if (!isDocumentStatus(targetDocForProjection.status)) {
      console.error('[knowledge-bases/documents/[docId]/content] 文档状态异常:', {
        documentId: document.id,
        status: targetDocForProjection.status,
      });
      return ApiError.internalError('文档状态异常，请稍后重试');
    }

    // 5. 依赖装配：存储与对应版本切片加载器由投影按状态与来源决定是否使用
    const projection = new DocumentPreviewProjection({
      getStorage: createStorageProvider,
      loadCurrentVersionChunks: createDocumentPreviewChunkLoader({
        knowledgeBaseId,
        userId: user.id,
      }),
    });

    const { data, bodySource } = await projection.project({
      ...targetDocForProjection,
      status: targetDocForProjection.status,
    });
    const isChunksOnlyFallback =
      data.status === 'ready' && bodySource === 'chunks' && data.sourceFormat !== 'pdf';
    return createSuccessResponse<DocumentPreviewData>({
      ...data,
      latestVersion,
      servingVersion,
      servingChunkCount,
      ...(isChunksOnlyFallback ? { chunksOnly: true } : {}),
    });
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[knowledge-bases/documents/[docId]/content] 获取文档内容失败:', error);
    return ApiError.internalError('获取文档内容失败，请稍后重试');
  }
}
