/**
 * 删除失效标记、来源依赖与安全存储回收访问层 (SourceInvalidationStore · 工单 05 / ADR-0106 / ADR-0108)
 *
 * 核心不变量：
 * 1. 文档/整库删除先在事务内原子撤销查询、预览、下载、有效容量及发布资格，并持久化独立于级联的回收清单、墓碑与失效标记；
 * 2. 归档状态（archived）仅暂停查写，绝不被误判为已删除（deleted），恢复活跃后依赖状态自动恢复；
 * 3. 跨用户查询（含查询他人删除墓碑）统一返回 unauthorized_or_missing，不泄漏他人删除事实；
 * 4. 物理删除对象存储键前必须复核是否仍被未删除文档或活跃版本引用，防止误删其他版本或独立副本；
 * 5. 存储回收失败仅记录退避重试状态，绝不恢复文档或知识库的可见性。
 */

import type { Prisma, StorageReclaimTask } from '@prisma/client';
import { collectDocumentStorageKeys } from '@repo/shared';
import { prisma } from '../client';

type PrismaLike = Prisma.TransactionClient | typeof prisma;

export type StorageReclaimReason =
  | 'document_deleted'
  | 'kb_deleted'
  | 'late_worker_orphan'
  | 'version_superseded';

export type KnowledgeSourceType = 'knowledge_base' | 'document' | 'faq';

export type KnowledgeConsumerType =
  | 'chat_message'
  | 'knowledge_faq'
  | 'memory_chunk'
  | 'derived_message';

export type KnowledgeSourceAvailability =
  | 'available'
  | 'archived'
  | 'deleted'
  | 'version_superseded'
  | 'version_not_ready'
  | 'unauthorized_or_missing';

export interface RegisterKnowledgeSourceDependencyInput {
  userId: string;
  consumerType: KnowledgeConsumerType;
  consumerId: string;
  consumerKnowledgeBaseId?: string | null;
  sourceKnowledgeBaseId?: string | null;
  sourceDocumentId?: string | null;
  sourceDocumentVersion?: number | null;
  sourceFaqId?: string | null;
  parentConsumerType?: KnowledgeConsumerType | null;
  parentConsumerId?: string | null;
}

export interface StorageReclaimTaskInput {
  userId: string;
  knowledgeBaseId?: string | null;
  documentId?: string | null;
  documentVersion?: number | null;
  storageKey: string;
  reason: StorageReclaimReason;
  maxAttempts?: number;
}

export interface DeleteDocumentInvalidationResult {
  documentId: string;
  documentName: string;
  knowledgeBaseId: string;
  sourceType: string;
  storageKey: string;
  metadata: unknown;
  reclaimTaskCount: number;
  reclaimTaskIds: string[];
  invalidatedDependencyCount: number;
}

export interface BatchDeleteDocumentsInvalidationResult {
  deletedCount: number;
  reclaimTaskCount: number;
  reclaimTaskIds: string[];
  invalidatedDependencyCount: number;
  deletedDocuments: DeleteDocumentInvalidationResult[];
}

export interface DeleteKnowledgeBaseInvalidationResult {
  knowledgeBaseId: string;
  deletedDocumentCount: number;
  deletedFaqCount: number;
  reclaimTaskCount: number;
  reclaimTaskIds: string[];
  removedInKbDependencyCount: number;
  invalidatedDependencyCount: number;
}

export interface EvaluatedDependencyItem {
  id: string;
  consumerType: string;
  consumerId: string;
  sourceKnowledgeBaseId: string | null;
  sourceDocumentId: string | null;
  sourceDocumentVersion: number | null;
  sourceFaqId: string | null;
  parentConsumerType: string | null;
  parentConsumerId: string | null;
  persistedStatus: string;
  availability: KnowledgeSourceAvailability;
  invalidationReason: string | null;
}

export interface ConsumerSourceDependencyEvaluation {
  hasDependencies: boolean;
  hasDeletedSource: boolean;
  hasArchivedSource: boolean;
  hasVersionChangedSource: boolean;
  items: EvaluatedDependencyItem[];
}

export interface DrainStorageReclaimResult {
  scanned: number;
  reclaimed: number;
  skippedReferenced: number;
  failed: number;
  exhausted: number;
}

const DEFAULT_RECLAIM_MAX_ATTEMPTS = 5;
const DEFAULT_RECLAIM_BASE_RETRY_MS = 5_000;
const DEFAULT_RECLAIM_MAX_RETRY_MS = 10 * 60_000;

/** 计算回收任务有界指数退避延迟（毫秒） */
function computeReclaimRetryDelayMs(attemptCount: number): number {
  const safeAttempt = Math.max(1, attemptCount);
  return Math.min(DEFAULT_RECLAIM_BASE_RETRY_MS * 2 ** (safeAttempt - 1), DEFAULT_RECLAIM_MAX_RETRY_MS);
}

/** 汇总单篇文档及其全部版本的对象存储待回收键 */
function collectAllKeysForDocument(
  doc: {
    userId: string;
    sourceType: string;
    storageKey: string;
    servingStorageKey?: string | null;
    metadata?: unknown;
  },
  versions: Array<{ storageKey: string; derivedContentKey?: string | null }>
): string[] {
  const keys = new Set<string>();

  for (const key of collectDocumentStorageKeys({
    userId: doc.userId,
    sourceType: doc.sourceType,
    storageKey: doc.storageKey,
    metadata: doc.metadata,
  })) {
    keys.add(key);
  }

  if (doc.servingStorageKey?.trim()) {
    for (const key of collectDocumentStorageKeys({
      userId: doc.userId,
      sourceType: doc.sourceType,
      storageKey: doc.servingStorageKey,
      metadata: undefined,
    })) {
      keys.add(key);
    }
  }

  for (const ver of versions) {
    if (ver.storageKey?.trim()) {
      for (const key of collectDocumentStorageKeys({
        userId: doc.userId,
        sourceType: doc.sourceType,
        storageKey: ver.storageKey,
        metadata: undefined,
      })) {
        keys.add(key);
      }
    }
    if (ver.derivedContentKey?.trim()) {
      keys.add(ver.derivedContentKey.trim());
    }
  }

  return [...keys];
}

/** 幂等写入对象存储安全回收任务 */
export async function enqueueStorageReclaimTasks(
  tasks: StorageReclaimTaskInput[],
  db: PrismaLike = prisma
): Promise<StorageReclaimTask[]> {
  const created: StorageReclaimTask[] = [];
  const seen = new Set<string>();

  for (const task of tasks) {
    const key = task.storageKey?.trim();
    if (!key) continue;
    const dedupSig = `${task.userId}|${key}|${task.reason}`;
    if (seen.has(dedupSig)) continue;
    seen.add(dedupSig);

    const existing = await db.storageReclaimTask.findFirst({
      where: {
        userId: task.userId,
        storageKey: key,
        reason: task.reason,
        status: 'pending',
      },
    });
    if (existing) {
      created.push(existing);
      continue;
    }

    const row = await db.storageReclaimTask.create({
      data: {
        userId: task.userId,
        knowledgeBaseId: task.knowledgeBaseId ?? null,
        documentId: task.documentId ?? null,
        documentVersion: task.documentVersion ?? null,
        storageKey: key,
        reason: task.reason,
        status: 'pending',
        attemptCount: 0,
        maxAttempts: task.maxAttempts ?? DEFAULT_RECLAIM_MAX_ATTEMPTS,
      },
    });
    created.push(row);
  }

  return created;
}

/** 幂等登记直接来源依赖与派生链路依赖 */
export async function registerKnowledgeSourceDependencies(
  deps: RegisterKnowledgeSourceDependencyInput[],
  db: PrismaLike = prisma
): Promise<{ createdCount: number; skippedCount: number }> {
  let createdCount = 0;
  let skippedCount = 0;

  for (const dep of deps) {
    const existing = await db.knowledgeSourceDependency.findFirst({
      where: {
        userId: dep.userId,
        consumerType: dep.consumerType,
        consumerId: dep.consumerId,
        consumerKnowledgeBaseId: dep.consumerKnowledgeBaseId ?? null,
        sourceKnowledgeBaseId: dep.sourceKnowledgeBaseId ?? null,
        sourceDocumentId: dep.sourceDocumentId ?? null,
        sourceDocumentVersion: dep.sourceDocumentVersion ?? null,
        sourceFaqId: dep.sourceFaqId ?? null,
        parentConsumerType: dep.parentConsumerType ?? null,
        parentConsumerId: dep.parentConsumerId ?? null,
      },
      select: { id: true },
    });

    if (existing) {
      skippedCount += 1;
      continue;
    }

    await db.knowledgeSourceDependency.create({
      data: {
        userId: dep.userId,
        consumerType: dep.consumerType,
        consumerId: dep.consumerId,
        consumerKnowledgeBaseId: dep.consumerKnowledgeBaseId ?? null,
        sourceKnowledgeBaseId: dep.sourceKnowledgeBaseId ?? null,
        sourceDocumentId: dep.sourceDocumentId ?? null,
        sourceDocumentVersion: dep.sourceDocumentVersion ?? null,
        sourceFaqId: dep.sourceFaqId ?? null,
        parentConsumerType: dep.parentConsumerType ?? null,
        parentConsumerId: dep.parentConsumerId ?? null,
        status: 'active',
      },
    });
    createdCount += 1;
  }

  return { createdCount, skippedCount };
}

/** 在事务内递归将直接依赖与下游派生链路标记为 invalidated_deleted */
async function invalidateDependentConsumersInTransaction(
  tx: Prisma.TransactionClient,
  params: {
    userId: string;
    sourceKnowledgeBaseId?: string;
    sourceDocumentIds?: string[];
    sourceFaqIds?: string[];
    reason: string;
    now: Date;
  }
): Promise<number> {
  const orConditions: Prisma.KnowledgeSourceDependencyWhereInput[] = [];
  if (params.sourceKnowledgeBaseId) {
    orConditions.push({ sourceKnowledgeBaseId: params.sourceKnowledgeBaseId });
  }
  if (params.sourceDocumentIds && params.sourceDocumentIds.length > 0) {
    orConditions.push({ sourceDocumentId: { in: params.sourceDocumentIds } });
  }
  if (params.sourceFaqIds && params.sourceFaqIds.length > 0) {
    orConditions.push({ sourceFaqId: { in: params.sourceFaqIds } });
  }

  if (orConditions.length === 0) return 0;

  const directRows = await tx.knowledgeSourceDependency.findMany({
    where: {
      userId: params.userId,
      status: 'active',
      OR: orConditions,
    },
    select: {
      id: true,
      consumerType: true,
      consumerId: true,
    },
  });

  if (directRows.length === 0) return 0;

  const allIdsToInvalidate = new Set<string>();
  const visitedConsumers = new Set<string>();
  const queue: Array<{ consumerType: string; consumerId: string }> = [];

  for (const row of directRows) {
    allIdsToInvalidate.add(row.id);
    const key = `${row.consumerType}:${row.consumerId}`;
    if (!visitedConsumers.has(key)) {
      visitedConsumers.add(key);
      queue.push({ consumerType: row.consumerType, consumerId: row.consumerId });
    }
  }

  // BFS 沿派生父链向后传播失效状态
  while (queue.length > 0) {
    const batch = queue.splice(0, 50);
    const childRows = await tx.knowledgeSourceDependency.findMany({
      where: {
        userId: params.userId,
        status: 'active',
        OR: batch.map((parent) => ({
          parentConsumerType: parent.consumerType,
          parentConsumerId: parent.consumerId,
        })),
      },
      select: {
        id: true,
        consumerType: true,
        consumerId: true,
      },
    });

    for (const child of childRows) {
      allIdsToInvalidate.add(child.id);
      const key = `${child.consumerType}:${child.consumerId}`;
      if (!visitedConsumers.has(key)) {
        visitedConsumers.add(key);
        queue.push({ consumerType: child.consumerType, consumerId: child.consumerId });
      }
    }
  }

  const updateRes = await tx.knowledgeSourceDependency.updateMany({
    where: {
      id: { in: [...allIdsToInvalidate] },
      status: 'active',
    },
    data: {
      status: 'invalidated_deleted',
      invalidationReason: params.reason,
      invalidatedAt: params.now,
    },
  });

  return updateRes.count;
}

interface LockedDocForDelete {
  id: string;
  knowledge_base_id: string;
  user_id: string;
  name: string;
  source_type: string;
  storage_key: string;
  serving_version: number | null;
  serving_storage_key: string | null;
  metadata: unknown;
  deleted_at: Date | null;
}

/**
 * 在事务内原子删除单篇文档并完成失效传播、墓碑写入与全版本回收任务登记
 */
export async function deleteDocumentWithInvalidationInTransaction(
  tx: Prisma.TransactionClient,
  params: {
    userId: string;
    knowledgeBaseId?: string;
    documentId: string;
    now?: Date;
  }
): Promise<DeleteDocumentInvalidationResult | null> {
  const now = params.now ?? new Date();
  const lockedRows = params.knowledgeBaseId
    ? await tx.$queryRaw<LockedDocForDelete[]>`
        SELECT
          "id",
          "knowledge_base_id",
          "user_id",
          "name",
          "source_type",
          "storage_key",
          "serving_version",
          "serving_storage_key",
          "metadata",
          "deleted_at"
        FROM "documents"
        WHERE "id" = ${params.documentId}
          AND "knowledge_base_id" = ${params.knowledgeBaseId}
          AND "user_id" = ${params.userId}
        FOR UPDATE;
      `
    : await tx.$queryRaw<LockedDocForDelete[]>`
        SELECT
          "id",
          "knowledge_base_id",
          "user_id",
          "name",
          "source_type",
          "storage_key",
          "serving_version",
          "serving_storage_key",
          "metadata",
          "deleted_at"
        FROM "documents"
        WHERE "id" = ${params.documentId}
          AND "user_id" = ${params.userId}
        FOR UPDATE;
      `;

  const locked = lockedRows[0];
  if (!locked || locked.deleted_at !== null) {
    return null;
  }

  const versions = await tx.documentVersion.findMany({
    where: { documentId: locked.id },
    select: { storageKey: true, derivedContentKey: true },
  });

  const reclaimKeys = collectAllKeysForDocument(
    {
      userId: locked.user_id,
      sourceType: locked.source_type,
      storageKey: locked.storage_key,
      servingStorageKey: locked.serving_storage_key,
      metadata: locked.metadata,
    },
    versions
  );

  // 1. 主表立即退出查询与有效容量
  await tx.document.update({
    where: { id: locked.id },
    data: {
      deletedAt: now,
      servingVersion: null,
      servingStorageKey: null,
      servingChunkCount: 0,
      chunkCount: 0,
    },
  });

  // 2. 删除该文档全部切片
  await tx.documentChunk.deleteMany({
    where: { documentId: locked.id },
  });

  // 3. 将非终态文档版本标为 deleted
  await tx.documentVersion.updateMany({
    where: {
      documentId: locked.id,
      status: { notIn: ['ready', 'superseded', 'deleted'] },
    },
    data: {
      status: 'deleted',
    },
  });

  // 4. 作废全部未完成投递意图，防止迟到任务重新拉起或发布
  await tx.documentDispatchIntent.updateMany({
    where: {
      documentId: locked.id,
      deliveryStage: { not: 'ready' },
    },
    data: {
      deliveryStage: 'failed',
      isFatal: true,
      leaseToken: null,
      leaseExpiresAt: null,
      nextRetryAt: null,
      completedAt: now,
      lastError: '文档已删除，索引任务作废',
    },
  });

  // 5. 写入独立于级联的回收任务
  const reclaimTasks = await enqueueStorageReclaimTasks(
    reclaimKeys.map((key) => ({
      userId: locked.user_id,
      knowledgeBaseId: locked.knowledge_base_id,
      documentId: locked.id,
      storageKey: key,
      reason: 'document_deleted' as const,
    })),
    tx
  );

  // 6. 写入删除墓碑
  await tx.knowledgeSourceTombstone.upsert({
    where: {
      userId_sourceType_sourceId: {
        userId: locked.user_id,
        sourceType: 'document',
        sourceId: locked.id,
      },
    },
    create: {
      userId: locked.user_id,
      sourceType: 'document',
      sourceId: locked.id,
      knowledgeBaseId: locked.knowledge_base_id,
      documentId: locked.id,
      lastServingVersion: locked.serving_version,
      reason: 'deleted',
      deletedAt: now,
    },
    update: {
      lastServingVersion: locked.serving_version,
      reason: 'deleted',
      deletedAt: now,
    },
  });

  // 6.5 在依赖标记失效前收集并暂停所有依赖被删文档的非独立 FAQ（保留原答案、enabled 与 editRevision）
  const depFaqRows = await tx.knowledgeSourceDependency.findMany({
    where: {
      userId: locked.user_id,
      consumerType: 'knowledge_faq',
      sourceDocumentId: locked.id,
      status: 'active',
    },
    select: { consumerId: true },
  });
  const faqOrConditions: Prisma.KnowledgeFaqWhereInput[] = [{ sourceDocumentId: locked.id }];
  if (depFaqRows.length > 0) {
    faqOrConditions.push({ id: { in: depFaqRows.map((row) => row.consumerId) } });
  }
  await tx.knowledgeFaq.updateMany({
    where: {
      userId: locked.user_id,
      isIndependent: false,
      OR: faqOrConditions,
    },
    data: {
      reviewStatus: 'pending_review',
      reviewReason: '来源文档已删除，请复核后确认可独立使用或删除该条目',
      revalidationEpoch: { increment: 1 },
    },
  });

  // 7. 递归失效直接依赖与下游派生依赖
  const invalidatedDependencyCount = await invalidateDependentConsumersInTransaction(tx, {
    userId: locked.user_id,
    sourceDocumentIds: [locked.id],
    reason: 'document_deleted',
    now,
  });

  return {
    documentId: locked.id,
    documentName: locked.name,
    knowledgeBaseId: locked.knowledge_base_id,
    sourceType: locked.source_type,
    storageKey: locked.storage_key,
    metadata: locked.metadata,
    reclaimTaskCount: reclaimTasks.length,
    reclaimTaskIds: reclaimTasks.map((t) => t.id),
    invalidatedDependencyCount,
  };
}

/**
 * 在事务内原子批量删除多篇文档并完成失效传播与回收任务登记
 * 按 ID 排序加锁避免并发批删产生死锁
 */
export async function batchDeleteDocumentsWithInvalidationInTransaction(
  tx: Prisma.TransactionClient,
  params: {
    userId: string;
    knowledgeBaseId: string;
    documentIds: string[];
    now?: Date;
  }
): Promise<BatchDeleteDocumentsInvalidationResult> {
  const uniqueSortedIds = Array.from(
    new Set(params.documentIds.map((id) => id.trim()).filter(Boolean))
  ).sort();

  const deletedDocuments: DeleteDocumentInvalidationResult[] = [];
  const allReclaimTaskIds: string[] = [];
  let invalidatedDependencyCount = 0;

  for (const docId of uniqueSortedIds) {
    const res = await deleteDocumentWithInvalidationInTransaction(tx, {
      userId: params.userId,
      knowledgeBaseId: params.knowledgeBaseId,
      documentId: docId,
      now: params.now,
    });
    if (res) {
      deletedDocuments.push(res);
      allReclaimTaskIds.push(...res.reclaimTaskIds);
      invalidatedDependencyCount += res.invalidatedDependencyCount;
    }
  }

  return {
    deletedCount: deletedDocuments.length,
    reclaimTaskCount: allReclaimTaskIds.length,
    reclaimTaskIds: allReclaimTaskIds,
    invalidatedDependencyCount,
    deletedDocuments,
  };
}

/**
 * 在事务内原子硬删除整库：
 * 先登记全版本回收任务、写入 KB/文档/FAQ 墓碑、移除库内依赖并失效外库与旧答依赖，最后级联删库
 */
export async function deleteKnowledgeBaseWithInvalidationInTransaction(
  tx: Prisma.TransactionClient,
  params: {
    userId: string;
    knowledgeBaseId: string;
    now?: Date;
  }
): Promise<DeleteKnowledgeBaseInvalidationResult | null> {
  const now = params.now ?? new Date();
  const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id"
    FROM "knowledge_bases"
    WHERE "id" = ${params.knowledgeBaseId}
      AND "user_id" = ${params.userId}
    FOR UPDATE;
  `;

  if (lockedRows.length === 0) {
    return null;
  }

  const documents = await tx.document.findMany({
    where: {
      knowledgeBaseId: params.knowledgeBaseId,
      userId: params.userId,
    },
    select: {
      id: true,
      userId: true,
      sourceType: true,
      storageKey: true,
      servingVersion: true,
      servingStorageKey: true,
      metadata: true,
    },
  });

  const docIds = documents.map((d) => d.id);
  const versions =
    docIds.length > 0
      ? await tx.documentVersion.findMany({
          where: { documentId: { in: docIds } },
          select: { documentId: true, storageKey: true, derivedContentKey: true },
        })
      : [];

  const versionMap = new Map<string, Array<{ storageKey: string; derivedContentKey: string | null }>>();
  for (const v of versions) {
    const list = versionMap.get(v.documentId) ?? [];
    list.push({ storageKey: v.storageKey, derivedContentKey: v.derivedContentKey });
    versionMap.set(v.documentId, list);
  }

  const faqs = await tx.knowledgeFaq.findMany({
    where: {
      knowledgeBaseId: params.knowledgeBaseId,
      userId: params.userId,
    },
    select: { id: true },
  });
  const faqIds = faqs.map((f) => f.id);

  // 1. 汇总全版本源资产/衍生正文/配图键，写入独立于级联的回收任务
  const reclaimInputs: StorageReclaimTaskInput[] = [];
  for (const doc of documents) {
    const keys = collectAllKeysForDocument(doc, versionMap.get(doc.id) ?? []);
    for (const key of keys) {
      reclaimInputs.push({
        userId: params.userId,
        knowledgeBaseId: params.knowledgeBaseId,
        documentId: doc.id,
        storageKey: key,
        reason: 'kb_deleted',
      });
    }
  }
  const reclaimTasks = await enqueueStorageReclaimTasks(reclaimInputs, tx);

  // 2. 写入 KB、全部文档与全部 FAQ 的删除墓碑
  await tx.knowledgeSourceTombstone.upsert({
    where: {
      userId_sourceType_sourceId: {
        userId: params.userId,
        sourceType: 'knowledge_base',
        sourceId: params.knowledgeBaseId,
      },
    },
    create: {
      userId: params.userId,
      sourceType: 'knowledge_base',
      sourceId: params.knowledgeBaseId,
      knowledgeBaseId: params.knowledgeBaseId,
      reason: 'kb_deleted',
      deletedAt: now,
    },
    update: {
      reason: 'kb_deleted',
      deletedAt: now,
    },
  });

  for (const doc of documents) {
    await tx.knowledgeSourceTombstone.upsert({
      where: {
        userId_sourceType_sourceId: {
          userId: params.userId,
          sourceType: 'document',
          sourceId: doc.id,
        },
      },
      create: {
        userId: params.userId,
        sourceType: 'document',
        sourceId: doc.id,
        knowledgeBaseId: params.knowledgeBaseId,
        documentId: doc.id,
        lastServingVersion: doc.servingVersion,
        reason: 'kb_deleted',
        deletedAt: now,
      },
      update: {
        lastServingVersion: doc.servingVersion,
        reason: 'kb_deleted',
        deletedAt: now,
      },
    });
  }

  for (const faq of faqs) {
    await tx.knowledgeSourceTombstone.upsert({
      where: {
        userId_sourceType_sourceId: {
          userId: params.userId,
          sourceType: 'faq',
          sourceId: faq.id,
        },
      },
      create: {
        userId: params.userId,
        sourceType: 'faq',
        sourceId: faq.id,
        knowledgeBaseId: params.knowledgeBaseId,
        reason: 'kb_deleted',
        deletedAt: now,
      },
      update: {
        reason: 'kb_deleted',
        deletedAt: now,
      },
    });
  }

  // 3. 移除库内消费者的依赖记录（随库删除）
  const removedDeps = await tx.knowledgeSourceDependency.deleteMany({
    where: {
      userId: params.userId,
      consumerKnowledgeBaseId: params.knowledgeBaseId,
    },
  });

  // 3.5 在失效外库依赖前收集并暂停依赖被删库/文档/FAQ 的外库非独立 FAQ（本库 FAQ 随库级联删除）
  const extDepOrConditions: Prisma.KnowledgeSourceDependencyWhereInput[] = [
    { sourceKnowledgeBaseId: params.knowledgeBaseId },
  ];
  if (docIds.length > 0) {
    extDepOrConditions.push({ sourceDocumentId: { in: docIds } });
  }
  if (faqIds.length > 0) {
    extDepOrConditions.push({ sourceFaqId: { in: faqIds } });
  }
  const extDepFaqRows = await tx.knowledgeSourceDependency.findMany({
    where: {
      userId: params.userId,
      consumerType: 'knowledge_faq',
      status: 'active',
      OR: extDepOrConditions,
    },
    select: { consumerId: true },
  });
  const extFaqOrConditions: Prisma.KnowledgeFaqWhereInput[] = [
    { sourceKnowledgeBaseId: params.knowledgeBaseId },
  ];
  if (docIds.length > 0) {
    extFaqOrConditions.push({ sourceDocumentId: { in: docIds } });
  }
  if (extDepFaqRows.length > 0) {
    extFaqOrConditions.push({ id: { in: extDepFaqRows.map((row) => row.consumerId) } });
  }
  await tx.knowledgeFaq.updateMany({
    where: {
      userId: params.userId,
      knowledgeBaseId: { not: params.knowledgeBaseId },
      isIndependent: false,
      OR: extFaqOrConditions,
    },
    data: {
      reviewStatus: 'pending_review',
      reviewReason: '来源知识库已删除，请复核后确认可独立使用或删除该条目',
      revalidationEpoch: { increment: 1 },
    },
  });

  // 4. 递归失效所有外库 FAQ、对话消息、记忆片段及派生消费者的关联依赖
  const invalidatedDependencyCount = await invalidateDependentConsumersInTransaction(tx, {
    userId: params.userId,
    sourceKnowledgeBaseId: params.knowledgeBaseId,
    sourceDocumentIds: docIds,
    sourceFaqIds: faqIds,
    reason: 'kb_deleted',
    now,
  });

  // 5. 执行物理级联删库
  await tx.knowledgeBase.delete({
    where: { id: params.knowledgeBaseId },
  });

  return {
    knowledgeBaseId: params.knowledgeBaseId,
    deletedDocumentCount: documents.length,
    deletedFaqCount: faqs.length,
    reclaimTaskCount: reclaimTasks.length,
    reclaimTaskIds: reclaimTasks.map((t) => t.id),
    removedInKbDependencyCount: removedDeps.count,
    invalidatedDependencyCount,
  };
}

/**
 * 评估指定知识来源的实时可用性状态：
 * - 归档库（文档未删）严格返回 archived，绝不返回 deleted；
 * - 跨用户（包括他人墓碑）统一返回 unauthorized_or_missing。
 */
export async function evaluateKnowledgeSourceAvailability(
  params: {
    userId: string;
    knowledgeBaseId?: string | null;
    documentId?: string | null;
    documentVersion?: number | null;
    faqId?: string | null;
  },
  db: PrismaLike = prisma
): Promise<KnowledgeSourceAvailability> {
  const { userId, knowledgeBaseId, documentId, documentVersion, faqId } = params;

  if (documentId) {
    const doc = await db.document.findUnique({
      where: { id: documentId },
      select: {
        userId: true,
        knowledgeBaseId: true,
        deletedAt: true,
        servingVersion: true,
        knowledgeBase: { select: { status: true } },
      },
    });

    if (doc) {
      if (doc.userId !== userId) {
        return 'unauthorized_or_missing';
      }
      if (knowledgeBaseId && doc.knowledgeBaseId !== knowledgeBaseId) {
        return 'unauthorized_or_missing';
      }
      if (doc.deletedAt !== null) {
        return 'deleted';
      }
      if (doc.knowledgeBase.status === 'archived') {
        return 'archived';
      }
      if (typeof documentVersion === 'number') {
        if (doc.servingVersion === documentVersion) {
          return 'available';
        }
        const ver = await db.documentVersion.findUnique({
          where: {
            documentId_version: {
              documentId,
              version: documentVersion,
            },
          },
          select: { status: true },
        });
        if (ver?.status === 'deleted') {
          return 'deleted';
        }
        if (ver?.status === 'superseded' || ver?.status === 'ready') {
          return 'version_superseded';
        }
        if (ver?.status === 'pending' || ver?.status === 'processing' || ver?.status === 'failed') {
          return 'version_not_ready';
        }
        if (doc.servingVersion !== null && documentVersion < doc.servingVersion) {
          return 'version_superseded';
        }
        return 'version_not_ready';
      }
      return doc.servingVersion !== null ? 'available' : 'version_not_ready';
    }

    const tombstone = await db.knowledgeSourceTombstone.findUnique({
      where: {
        userId_sourceType_sourceId: {
          userId,
          sourceType: 'document',
          sourceId: documentId,
        },
      },
      select: { id: true },
    });
    return tombstone ? 'deleted' : 'unauthorized_or_missing';
  }

  if (faqId) {
    const faq = await db.knowledgeFaq.findUnique({
      where: { id: faqId },
      select: {
        userId: true,
        knowledgeBaseId: true,
        knowledgeBase: { select: { status: true } },
      },
    });
    if (faq) {
      if (faq.userId !== userId) {
        return 'unauthorized_or_missing';
      }
      if (knowledgeBaseId && faq.knowledgeBaseId !== knowledgeBaseId) {
        return 'unauthorized_or_missing';
      }
      return faq.knowledgeBase.status === 'archived' ? 'archived' : 'available';
    }
    const tombstone = await db.knowledgeSourceTombstone.findUnique({
      where: {
        userId_sourceType_sourceId: {
          userId,
          sourceType: 'faq',
          sourceId: faqId,
        },
      },
      select: { id: true },
    });
    return tombstone ? 'deleted' : 'unauthorized_or_missing';
  }

  if (knowledgeBaseId) {
    const kb = await db.knowledgeBase.findUnique({
      where: { id: knowledgeBaseId },
      select: { userId: true, status: true },
    });
    if (kb) {
      if (kb.userId !== userId) {
        return 'unauthorized_or_missing';
      }
      return kb.status === 'archived' ? 'archived' : 'available';
    }
    const tombstone = await db.knowledgeSourceTombstone.findUnique({
      where: {
        userId_sourceType_sourceId: {
          userId,
          sourceType: 'knowledge_base',
          sourceId: knowledgeBaseId,
        },
      },
      select: { id: true },
    });
    return tombstone ? 'deleted' : 'unauthorized_or_missing';
  }

  return 'unauthorized_or_missing';
}

/**
 * 评估消费者（消息、FAQ、记忆片段或派生消息）的全部直接与派生父链来源依赖状态
 */
export async function evaluateConsumerSourceDependencies(
  params: {
    userId: string;
    consumerType: KnowledgeConsumerType;
    consumerId: string;
  },
  db: PrismaLike = prisma
): Promise<ConsumerSourceDependencyEvaluation> {
  const visitedConsumers = new Set<string>();
  const queue: Array<{ consumerType: string; consumerId: string }> = [
    { consumerType: params.consumerType, consumerId: params.consumerId },
  ];
  visitedConsumers.add(`${params.consumerType}:${params.consumerId}`);

  const collected = new Map<string, Awaited<ReturnType<typeof db.knowledgeSourceDependency.findMany>>[number]>();

  // BFS 向上追溯所有派生父链依赖
  while (queue.length > 0) {
    const current = queue.shift()!;
    const rows = await db.knowledgeSourceDependency.findMany({
      where: {
        userId: params.userId,
        consumerType: current.consumerType,
        consumerId: current.consumerId,
      },
    });
    for (const row of rows) {
      collected.set(row.id, row);
      if (row.parentConsumerType && row.parentConsumerId) {
        const parentKey = `${row.parentConsumerType}:${row.parentConsumerId}`;
        if (!visitedConsumers.has(parentKey)) {
          visitedConsumers.add(parentKey);
          queue.push({
            consumerType: row.parentConsumerType,
            consumerId: row.parentConsumerId,
          });
        }
      }
    }
  }

  const items: EvaluatedDependencyItem[] = [];
  let hasDeletedSource = false;
  let hasArchivedSource = false;
  let hasVersionChangedSource = false;

  for (const row of collected.values()) {
    let availability: KnowledgeSourceAvailability = 'available';

    if (row.status === 'invalidated_deleted') {
      availability = 'deleted';
      hasDeletedSource = true;
    } else if (row.status === 'invalidated_version_changed') {
      availability = 'version_superseded';
      hasVersionChangedSource = true;
    } else if (row.sourceKnowledgeBaseId || row.sourceDocumentId || row.sourceFaqId) {
      availability = await evaluateKnowledgeSourceAvailability(
        {
          userId: params.userId,
          knowledgeBaseId: row.sourceKnowledgeBaseId,
          documentId: row.sourceDocumentId,
          documentVersion: row.sourceDocumentVersion,
          faqId: row.sourceFaqId,
        },
        db
      );
      if (availability === 'deleted' || availability === 'unauthorized_or_missing') {
        hasDeletedSource = true;
      } else if (availability === 'archived') {
        hasArchivedSource = true;
      } else if (availability === 'version_superseded') {
        hasVersionChangedSource = true;
      }
    }

    items.push({
      id: row.id,
      consumerType: row.consumerType,
      consumerId: row.consumerId,
      sourceKnowledgeBaseId: row.sourceKnowledgeBaseId,
      sourceDocumentId: row.sourceDocumentId,
      sourceDocumentVersion: row.sourceDocumentVersion,
      sourceFaqId: row.sourceFaqId,
      parentConsumerType: row.parentConsumerType,
      parentConsumerId: row.parentConsumerId,
      persistedStatus: row.status,
      availability,
      invalidationReason: row.invalidationReason,
    });
  }

  return {
    hasDependencies: items.length > 0,
    hasDeletedSource,
    hasArchivedSource,
    hasVersionChangedSource,
    items,
  };
}

/**
 * 核对某个对象存储键是否仍被未删除文档或活跃版本引用，防止误删其他版本或独立副本
 */
export async function isStorageKeyReferencedByLiveAsset(
  storageKey: string,
  db: PrismaLike = prisma
): Promise<boolean> {
  const key = storageKey.trim();
  if (!key) return false;

  const docHits = await db.$queryRaw<Array<{ exists: number }>>`
    SELECT 1 AS exists
    FROM "documents" d
    WHERE d."deleted_at" IS NULL
      AND (
        d."storage_key" = ${key}
        OR d."serving_storage_key" = ${key}
        OR (
          jsonb_typeof(d."metadata"->'storedAssetKeys') = 'array'
          AND (d."metadata"->'storedAssetKeys') @> to_jsonb(ARRAY[${key}]::text[])
        )
        OR d."metadata"->>'originalImageStorageKey' = ${key}
      )
    LIMIT 1;
  `;
  if (docHits.length > 0) return true;

  const verHits = await db.$queryRaw<Array<{ exists: number }>>`
    SELECT 1 AS exists
    FROM "document_versions" dv
    INNER JOIN "documents" d ON dv."document_id" = d."id"
    WHERE d."deleted_at" IS NULL
      AND dv."status" <> 'deleted'
      AND (
        dv."storage_key" = ${key}
        OR dv."derived_content_key" = ${key}
      )
    LIMIT 1;
  `;
  return verHits.length > 0;
}

/**
 * 执行待处理的对象存储安全回收任务：
 * - 删除前复核活跃引用，若仍有引用则标记 skipped_referenced 绝不误删；
 * - 删除失败记录退避时间与错误原因，支持后续幂等重试，绝不恢复文档或知识库可见性。
 */
export async function drainStorageReclaimTasks(
  params: {
    storage: { delete: (key: string) => Promise<void> };
    userId?: string;
    taskIds?: string[];
    limit?: number;
    now?: Date;
  },
  db: PrismaLike = prisma
): Promise<DrainStorageReclaimResult> {
  const now = params.now ?? new Date();
  const limit = params.limit ?? 100;

  const where: Prisma.StorageReclaimTaskWhereInput = {
    status: 'pending',
    OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }],
  };
  if (params.userId) {
    where.userId = params.userId;
  }
  if (params.taskIds && params.taskIds.length > 0) {
    where.id = { in: params.taskIds };
  }

  const tasks = await db.storageReclaimTask.findMany({
    where,
    orderBy: [{ createdAt: 'asc' }],
    take: limit,
  });

  let reclaimed = 0;
  let skippedReferenced = 0;
  let failed = 0;
  let exhausted = 0;

  for (const task of tasks) {
    const referenced = await isStorageKeyReferencedByLiveAsset(task.storageKey, db);
    if (referenced) {
      await db.storageReclaimTask.update({
        where: { id: task.id },
        data: {
          status: 'skipped_referenced',
          nextRetryAt: null,
          lastError: '对象仍被未删除文档或活跃版本引用，跳过物理删除',
        },
      });
      skippedReferenced += 1;
      continue;
    }

    try {
      await params.storage.delete(task.storageKey);
      await db.storageReclaimTask.update({
        where: { id: task.id },
        data: {
          status: 'reclaimed',
          reclaimedAt: now,
          nextRetryAt: null,
          lastError: null,
        },
      });
      reclaimed += 1;
    } catch (err) {
      const nextAttempt = task.attemptCount + 1;
      const isExhausted = nextAttempt >= task.maxAttempts;
      const errMessage = err instanceof Error ? err.message : String(err);

      await db.storageReclaimTask.update({
        where: { id: task.id },
        data: {
          status: isExhausted ? 'failed' : 'pending',
          attemptCount: nextAttempt,
          nextRetryAt: isExhausted
            ? null
            : new Date(now.getTime() + computeReclaimRetryDelayMs(nextAttempt)),
          lastError: errMessage,
        },
      });
      failed += 1;
      if (isExhausted) exhausted += 1;
    }
  }

  return {
    scanned: tasks.length,
    reclaimed,
    skippedReferenced,
    failed,
    exhausted,
  };
}
