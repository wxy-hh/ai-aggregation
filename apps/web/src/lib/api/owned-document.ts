/**
 * 知识库单文档归属读取 (ADR-0053, C7)
 *
 * 内容路由与下载路由共享同一认证后的归属校验骨架：
 * 先校验知识库归属，再校验未软删除且归属当前用户的文档。
 * 越权与不存在统一映射为既有 404 文案，由调用方直接返回。
 */

import type { NextResponse } from 'next/server';
import { prisma, type Document } from '@repo/db';
import { ApiError, ErrorCode, createErrorResponse } from '@/lib/api/responses';

export type OwnedDocumentFailureReason =
  | 'knowledgeBaseNotFound'
  | 'knowledgeBaseArchived'
  | 'documentNotFound';

export type OwnedDocumentResult =
  | { ok: true; document: Document }
  | { ok: false; reason: OwnedDocumentFailureReason; response: NextResponse };

/** 校验知识库与文档所属权，区分归档（409）与不存在/越权/软删除（404） */
export async function loadOwnedDocument(params: {
  userId: string;
  knowledgeBaseId: string;
  docId: string;
}): Promise<OwnedDocumentResult> {
  const { userId, knowledgeBaseId, docId } = params;

  // 1. 严格校验知识库存在性与归属（越权访问统一 404）
  const kb = await prisma.knowledgeBase.findUnique({
    where: { id: knowledgeBaseId },
    select: { id: true, userId: true, status: true },
  });

  if (!kb || kb.userId !== userId) {
    return {
      ok: false,
      reason: 'knowledgeBaseNotFound',
      response: ApiError.notFound('知识库不存在'),
    };
  }

  // 归档知识库仅暂停查询与访问，返回 409 与删除 404 严格区分（兼容未传 status 的旧桩）
  if (kb.status === 'archived') {
    return {
      ok: false,
      reason: 'knowledgeBaseArchived',
      response: createErrorResponse(
        '该知识库已归档，已暂停查询与访问，恢复活跃后可继续使用',
        ErrorCode.INVALID_REQUEST,
        409
      ),
    };
  }

  // 2. 严格校验目标文档存在性、未软删除且归属当前用户
  const document = await prisma.document.findFirst({
    where: {
      id: docId,
      knowledgeBaseId,
      userId,
      deletedAt: null,
    },
  });

  if (!document) {
    return {
      ok: false,
      reason: 'documentNotFound',
      response: ApiError.notFound('文档不存在'),
    };
  }

  return { ok: true, document };
}
