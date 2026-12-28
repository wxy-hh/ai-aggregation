/**
 * 渠道入库文档查重、软删除撤回与事务化跨库迁移 (PRD-06 / ADR-0032 / ADR-0093)
 */

import { RAG_CAPACITY_LIMITS } from '@repo/shared';
import type { Prisma } from '@prisma/client';
import { prisma } from '../client';
import { deleteDocumentWithInvalidationInTransaction } from '../rag/source-invalidation-store';
import type { ChannelDbClient } from './binding-store';

export interface DuplicateDocumentMatch {
  id: string;
  name: string;
  knowledgeBaseId: string;
  knowledgeBaseName: string;
  sourceUrl: string | null;
  contentHash: string | null;
  version: number;
  createdAt: Date;
}

export type MoveDocumentResult =
  | {
      ok: true;
      documentId: string;
      documentName: string;
      sourceKbId: string;
      targetKbId: string;
      targetKbName: string;
      movedChunkCount: number;
    }
  | {
      ok: false;
      reason: 'not_found' | 'target_kb_not_found' | 'target_kb_full';
      message: string;
    };

export type SoftDeleteDocumentResult =
  | {
      ok: true;
      documentId: string;
      documentName: string;
      knowledgeBaseId: string;
      knowledgeBaseName: string;
      sourceType?: string;
      storageKey?: string;
      metadata?: unknown;
    }
  | {
      ok: false;
      message: string;
    };

/**
 * 查询名下是否已存在同来源 URL 或同内容指纹的未删除文档
 */
export async function findDuplicateUserDocument(
  input: {
    userId: string;
    sourceUrl?: string | null;
    contentHash?: string | null;
    excludeDocumentId?: string;
  },
  db: ChannelDbClient = prisma
): Promise<DuplicateDocumentMatch | null> {
  const conditions: Array<{ sourceUrl?: string; contentHash?: string }> = [];
  if (input.sourceUrl?.trim()) {
    conditions.push({ sourceUrl: input.sourceUrl.trim() });
  }
  if (input.contentHash?.trim()) {
    conditions.push({ contentHash: input.contentHash.trim() });
  }
  if (conditions.length === 0) return null;

  const doc = await db.document.findFirst({
    where: {
      userId: input.userId,
      deletedAt: null,
      ...(input.excludeDocumentId ? { id: { not: input.excludeDocumentId } } : {}),
      OR: conditions,
    },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      name: true,
      knowledgeBaseId: true,
      sourceUrl: true,
      contentHash: true,
      version: true,
      createdAt: true,
      knowledgeBase: {
        select: { name: true, status: true },
      },
    },
  });

  if (!doc || doc.knowledgeBase.status !== 'active') {
    return null;
  }

  return {
    id: doc.id,
    name: doc.name,
    knowledgeBaseId: doc.knowledgeBaseId,
    knowledgeBaseName: doc.knowledgeBase.name,
    sourceUrl: doc.sourceUrl,
    contentHash: doc.contentHash,
    version: doc.version,
    createdAt: doc.createdAt,
  };
}

/**
 * 事务化跨库迁移文档及全量关联切片（保障 ADR-0032 检索前置 ACL 一致性）
 */
export async function moveDocumentToKnowledgeBase(
  input: {
    userId: string;
    documentId: string;
    targetKbId: string;
  },
  db: ChannelDbClient = prisma
): Promise<MoveDocumentResult> {
  return db.$transaction(async (tx) => {
    const doc = await tx.document.findFirst({
      where: {
        id: input.documentId,
        userId: input.userId,
        deletedAt: null,
      },
      select: {
        id: true,
        name: true,
        knowledgeBaseId: true,
      },
    });

    if (!doc) {
      return {
        ok: false,
        reason: 'not_found',
        message: '原入库文档不存在或已被删除，无法迁移',
      };
    }

    const targetKb = await tx.knowledgeBase.findFirst({
      where: {
        id: input.targetKbId,
        userId: input.userId,
        status: 'active',
      },
      select: { id: true, name: true },
    });

    if (!targetKb) {
      return {
        ok: false,
        reason: 'target_kb_not_found',
        message: '目标知识库不存在或未激活，原文档保留在原库',
      };
    }

    if (doc.knowledgeBaseId === targetKb.id) {
      return {
        ok: true,
        documentId: doc.id,
        documentName: doc.name,
        sourceKbId: doc.knowledgeBaseId,
        targetKbId: targetKb.id,
        targetKbName: targetKb.name,
        movedChunkCount: 0,
      };
    }

    const targetDocCount = await tx.document.count({
      where: {
        knowledgeBaseId: targetKb.id,
        deletedAt: null,
      },
    });

    if (targetDocCount >= RAG_CAPACITY_LIMITS.maxDocumentsPerKnowledgeBase) {
      return {
        ok: false,
        reason: 'target_kb_full',
        message: `《${targetKb.name}》文档数已达上限（${RAG_CAPACITY_LIMITS.maxDocumentsPerKnowledgeBase} 篇），请清理后再迁移`,
      };
    }

    await tx.document.update({
      where: { id: doc.id },
      data: { knowledgeBaseId: targetKb.id },
    });

    const movedChunks = await tx.$executeRaw`
      UPDATE document_chunks
      SET knowledge_base_id = ${targetKb.id}
      WHERE document_id = ${doc.id} AND user_id = ${input.userId}
    `;

    return {
      ok: true,
      documentId: doc.id,
      documentName: doc.name,
      sourceKbId: doc.knowledgeBaseId,
      targetKbId: targetKb.id,
      targetKbName: targetKb.name,
      movedChunkCount: Number(movedChunks),
    };
  });
}

/** 软删除指定用户的入库文档（完整客户端复用失效删除原语，撤回即时退出检索并登记回收清单与墓碑） */
export async function softDeleteUserDocument(
  input: {
    userId: string;
    documentId: string;
  },
  db: ChannelDbClient = prisma
): Promise<SoftDeleteDocumentResult> {
  const doc = await db.document.findFirst({
    where: {
      id: input.documentId,
      userId: input.userId,
      deletedAt: null,
    },
    select: {
      id: true,
      name: true,
      knowledgeBaseId: true,
      sourceType: true,
      storageKey: true,
      metadata: true,
      knowledgeBase: { select: { name: true } },
    },
  });

  if (!doc) {
    return {
      ok: false,
      message: '未找到可撤回的入库文档（可能已被删除）',
    };
  }

  const candidateDb = db as unknown as {
    $transaction?: <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) => Promise<T>;
    storageReclaimTask?: unknown;
  };
  const supportsInvalidationTx =
    typeof candidateDb.$transaction === 'function' &&
    Boolean(candidateDb.storageReclaimTask);

  if (supportsInvalidationTx && candidateDb.$transaction) {
    const deleted = await candidateDb.$transaction((tx) =>
      deleteDocumentWithInvalidationInTransaction(tx, {
        userId: input.userId,
        knowledgeBaseId: doc.knowledgeBaseId,
        documentId: doc.id,
      })
    );
    if (!deleted) {
      return {
        ok: false,
        message: '未找到可撤回的入库文档（可能已被删除）',
      };
    }
  } else {
    await db.document.update({
      where: { id: doc.id },
      data: { deletedAt: new Date() },
    });
  }

  return {
    ok: true,
    documentId: doc.id,
    documentName: doc.name,
    knowledgeBaseId: doc.knowledgeBaseId,
    knowledgeBaseName: doc.knowledgeBase.name,
    sourceType: doc.sourceType,
    storageKey: doc.storageKey,
    metadata: doc.metadata,
  };
}
