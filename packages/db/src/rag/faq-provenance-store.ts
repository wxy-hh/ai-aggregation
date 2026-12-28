/**
 * 标准问答来源复核与确定性换版核验模块 (FaqProvenanceStore · 工单 07 / ADR-0106)
 *
 * 核心不变量：
 * 1. 严禁复用 enabled 表示来源复核资格：来源失效或换版仅置 reviewStatus = 'pending_review'，
 *    绝不修改 enabled 与 editRevision，也绝不删除用户修订的答案；
 * 2. 确定性等价核验：仅当来源文档存活且所属库 active、servingVersion 匹配目标版本、
 *    内容哈希非空且完全相等、规范化适用元数据（排序去重 tags + 排除解析派生键后的业务 metadata）
 *    非空且深度相等、且其他全部关联依赖仍可用时，才自动恢复 reviewStatus = 'approved'；
 *    绝不以文本相似度放行；
 * 3. CAS 防过期覆盖守卫：写回前复查文档服务版本未变、未删除、FAQ editRevision 与 revalidationEpoch 未变、
 *    仍为非独立且处于 pending_review、且无新增已删依赖；否则丢弃过期核验结果；
 * 4. confirmFaqIndependentUse 解除待复核并清空来源绑定、递增 editRevision、解绑依赖，
 *    绝不覆盖用户手动停用（enabled = false）。
 */

import { Prisma } from '@prisma/client';
import { prisma } from '../client';
import { evaluateKnowledgeSourceAvailability } from './source-invalidation-store';

type PrismaLike = Prisma.TransactionClient | typeof prisma;

export type FaqReviewStatus = 'approved' | 'pending_review';

/** 规范化后的来源文档适用元数据快照（用于确定性深度比对） */
export interface FaqMetadataSnapshot {
  tags: string[];
  metadata: Record<string, unknown>;
}

/** 写入 FAQ 时可选绑定的来源信息 */
export interface FaqProvenanceInput {
  sourceKnowledgeBaseId?: string | null;
  sourceDocumentId?: string | null;
  sourceDocumentVersion?: number | null;
  sourceContentHash?: string | null;
  sourceMetadataSnapshot?: FaqMetadataSnapshot | null;
}

export interface RevalidateFaqsForDocumentVersionParams {
  userId: string;
  documentId: string;
  targetServingVersion: number;
  db?: typeof prisma;
  /** 可选钩子（仅用于集成测试验证捕获与写回之间的并发竞态） */
  beforeWriteBack?: () => Promise<void>;
}

export interface RevalidateFaqsForDocumentVersionResult {
  scannedCount: number;
  approvedCount: number;
  keptPendingCount: number;
  discardedStaleCount: number;
}

export interface ConfirmedIndependentFaqView {
  id: string;
  knowledgeBaseId: string;
  userId: string;
  question: string;
  answer: string;
  enabled: boolean;
  hitCount: number;
  reviewStatus: FaqReviewStatus;
  reviewReason: string | null;
  isIndependent: boolean;
  sourceDocumentId: string | null;
  sourceDocumentVersion: number | null;
  sourceKnowledgeBaseId: string | null;
  editRevision: number;
  similarQuestions: string[];
  createdAt: Date;
  updatedAt: Date;
}

export type ConfirmFaqIndependentUseResult =
  | { status: 'updated'; faq: ConfirmedIndependentFaqView }
  | { status: 'not_found' }
  | { status: 'conflict'; currentEditRevision: number };

/** 解析阶段衍生、不影响适用条件判定的元数据键 */
const EXCLUDED_METADATA_KEYS = new Set<string>(['outline', 'storedAssetKeys']);

/** 递归按键名排序规范化 JSON 值，保证稳定深度比较 */
function canonicalizeJsonValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJsonValue(item));
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const normalized: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      normalized[k] = canonicalizeJsonValue(v);
    }
    return normalized;
  }
  return value;
}

/** 规范化来源文档的 tags 与业务 metadata（剔除 outline 与 storedAssetKeys） */
export function buildFaqSourceMetadataSnapshot(
  tags: unknown,
  metadata: unknown
): FaqMetadataSnapshot {
  const normalizedTags = Array.isArray(tags)
    ? Array.from(
        new Set(
          tags
            .filter((t): t is string => typeof t === 'string')
            .map((t) => t.trim())
            .filter(Boolean)
        )
      ).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    : [];

  const filteredMetadata: Record<string, unknown> = {};
  if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
    for (const [key, value] of Object.entries(metadata as Record<string, unknown>)) {
      if (EXCLUDED_METADATA_KEYS.has(key) || value === undefined) continue;
      filteredMetadata[key] = value;
    }
  }

  return {
    tags: normalizedTags,
    metadata: canonicalizeJsonValue(filteredMetadata) as Record<string, unknown>,
  };
}

/** 校验并提取已持久化的来源元数据快照；缺失或结构非法时返回 null */
function parseStoredMetadataSnapshot(raw: unknown): FaqMetadataSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.tags) || !obj.metadata || typeof obj.metadata !== 'object' || Array.isArray(obj.metadata)) {
    return null;
  }
  return buildFaqSourceMetadataSnapshot(obj.tags, obj.metadata);
}

/** 深度比较两份规范化适用元数据快照是否完全等价 */
function areSnapshotsEqual(a: FaqMetadataSnapshot, b: FaqMetadataSnapshot): boolean {
  return JSON.stringify(canonicalizeJsonValue(a)) === JSON.stringify(canonicalizeJsonValue(b));
}

/** 评估一条 FAQ 除目标换版文档外的全部关联依赖是否仍然可用 */
async function evaluateDependenciesForRevalidation(
  tx: PrismaLike,
  params: {
    userId: string;
    faqId: string;
    targetDocumentId: string;
  }
): Promise<{ allAvailable: boolean; hasDeletedTargetDep: boolean; reason?: string }> {
  const deps = await tx.knowledgeSourceDependency.findMany({
    where: {
      userId: params.userId,
      consumerType: 'knowledge_faq',
      consumerId: params.faqId,
    },
  });

  for (const dep of deps) {
    // 任意依赖已被标记为删除失效均不得放行
    if (dep.status === 'invalidated_deleted') {
      return {
        allAvailable: false,
        hasDeletedTargetDep: dep.sourceDocumentId === params.targetDocumentId,
        reason:
          dep.sourceDocumentId === params.targetDocumentId
            ? '来源文档依赖已失效，需人工复核'
            : '其他关联来源已删除或失效，需人工复核',
      };
    }

    // 目标文档本身在切换时已被置为 invalidated_version_changed，由外层文档版本与哈希校验接管
    if (dep.sourceDocumentId === params.targetDocumentId) {
      continue;
    }

    if (dep.status !== 'active') {
      return {
        allAvailable: false,
        hasDeletedTargetDep: false,
        reason: '其他关联来源已失效或已换版，需人工复核',
      };
    }

    if (dep.sourceKnowledgeBaseId || dep.sourceDocumentId || dep.sourceFaqId) {
      const availability = await evaluateKnowledgeSourceAvailability(
        {
          userId: params.userId,
          knowledgeBaseId: dep.sourceKnowledgeBaseId,
          documentId: dep.sourceDocumentId,
          documentVersion: dep.sourceDocumentVersion,
          faqId: dep.sourceFaqId,
        },
        tx
      );
      if (availability !== 'available') {
        return {
          allAvailable: false,
          hasDeletedTargetDep: false,
          reason: '其他关联来源不可用或已失效，需人工复核',
        };
      }
    }
  }

  return { allAvailable: true, hasDeletedTargetDep: false };
}

/**
 * 针对已切换至 targetServingVersion 的来源文档，执行确定性 FAQ 换版核验（含 CAS 过期结果防覆盖守卫）
 */
export async function revalidateFaqsForDocumentVersion(
  params: RevalidateFaqsForDocumentVersionParams
): Promise<RevalidateFaqsForDocumentVersionResult> {
  const { userId, documentId, targetServingVersion, beforeWriteBack } = params;
  const db = params.db ?? prisma;

  // 1. 捕获目标文档当前服务版本与规范化指纹
  const targetDoc = await db.document.findUnique({
    where: { id: documentId },
    select: {
      id: true,
      userId: true,
      knowledgeBaseId: true,
      deletedAt: true,
      servingVersion: true,
      contentHash: true,
      tags: true,
      metadata: true,
      knowledgeBase: { select: { status: true } },
    },
  });

  if (
    !targetDoc ||
    targetDoc.userId !== userId ||
    targetDoc.deletedAt !== null ||
    targetDoc.knowledgeBase.status !== 'active' ||
    targetDoc.servingVersion !== targetServingVersion
  ) {
    return {
      scannedCount: 0,
      approvedCount: 0,
      keptPendingCount: 0,
      discardedStaleCount: 0,
    };
  }

  // 同时收集经 sourceDocumentId 直接绑定与仅经依赖表关联的候选 FAQ
  const depRows = await db.knowledgeSourceDependency.findMany({
    where: {
      userId,
      consumerType: 'knowledge_faq',
      sourceDocumentId: documentId,
      status: { in: ['active', 'invalidated_version_changed'] },
    },
    select: { consumerId: true },
  });
  const depFaqIds = depRows.map((d) => d.consumerId);

  const orConditions: Prisma.KnowledgeFaqWhereInput[] = [{ sourceDocumentId: documentId }];
  if (depFaqIds.length > 0) {
    orConditions.push({ id: { in: depFaqIds } });
  }

  const candidates = await db.knowledgeFaq.findMany({
    where: {
      userId,
      isIndependent: false,
      reviewStatus: 'pending_review',
      OR: orConditions,
    },
    select: {
      id: true,
      editRevision: true,
      revalidationEpoch: true,
      sourceDocumentId: true,
      sourceDocumentVersion: true,
      sourceContentHash: true,
      sourceMetadataSnapshot: true,
    },
  });

  if (candidates.length === 0) {
    return {
      scannedCount: 0,
      approvedCount: 0,
      keptPendingCount: 0,
      discardedStaleCount: 0,
    };
  }

  // 2. 基于捕获时刻的快照执行确定性等价判定
  const docHash = targetDoc.contentHash?.trim() || null;
  const docSnapshot = buildFaqSourceMetadataSnapshot(targetDoc.tags, targetDoc.metadata);

  const decisions = new Map<string, { approved: boolean; reason: string | null }>();
  for (const faq of candidates) {
    const depCheck = await evaluateDependenciesForRevalidation(db, {
      userId,
      faqId: faq.id,
      targetDocumentId: documentId,
    });
    if (!depCheck.allAvailable) {
      decisions.set(faq.id, {
        approved: false,
        reason: depCheck.reason ?? '其他关联来源不可用或已失效，需人工复核',
      });
      continue;
    }

    const faqHash = faq.sourceContentHash?.trim() || null;
    const faqSnapshot = parseStoredMetadataSnapshot(faq.sourceMetadataSnapshot);

    if (!docHash || !faqHash || !faqSnapshot) {
      decisions.set(faq.id, {
        approved: false,
        reason: `来源文档已切换至 v${targetServingVersion}，缺乏可验证的哈希或适用条件快照，需人工复核`,
      });
      continue;
    }

    if (docHash !== faqHash) {
      decisions.set(faq.id, {
        approved: false,
        reason: `来源文档内容已在 v${targetServingVersion} 变更，需人工复核`,
      });
      continue;
    }

    if (!areSnapshotsEqual(docSnapshot, faqSnapshot)) {
      decisions.set(faq.id, {
        approved: false,
        reason: `来源文档适用条件或标签已在 v${targetServingVersion} 变更，需人工复核`,
      });
      continue;
    }

    decisions.set(faq.id, { approved: true, reason: null });
  }

  if (beforeWriteBack) {
    await beforeWriteBack();
  }

  // 3. CAS 事务写回：复查文档版本、存活状态、FAQ 修订与纪元号、以及最新依赖状态
  let approvedCount = 0;
  let keptPendingCount = 0;
  let discardedStaleCount = 0;

  for (const faq of candidates) {
    const decision = decisions.get(faq.id)!;

    const outcome = await db.$transaction(async (tx) => {
      // 锁内复查目标文档仍存活、库 active 且 servingVersion 仍等于发起时的 targetServingVersion
      const freshDoc = await tx.document.findUnique({
        where: { id: documentId },
        select: {
          userId: true,
          deletedAt: true,
          servingVersion: true,
          contentHash: true,
          tags: true,
          metadata: true,
          knowledgeBase: { select: { status: true } },
        },
      });

      if (
        !freshDoc ||
        freshDoc.userId !== userId ||
        freshDoc.deletedAt !== null ||
        freshDoc.knowledgeBase.status !== 'active' ||
        freshDoc.servingVersion !== targetServingVersion
      ) {
        return 'discarded' as const;
      }

      // 复查当前 FAQ 是否未被人工修改、未被确认独立、未被其他换版推进纪元
      const freshFaq = await tx.knowledgeFaq.findUnique({
        where: { id: faq.id },
        select: {
          userId: true,
          isIndependent: true,
          reviewStatus: true,
          editRevision: true,
          revalidationEpoch: true,
        },
      });

      if (
        !freshFaq ||
        freshFaq.userId !== userId ||
        freshFaq.isIndependent ||
        freshFaq.reviewStatus !== 'pending_review' ||
        freshFaq.editRevision !== faq.editRevision ||
        freshFaq.revalidationEpoch !== faq.revalidationEpoch
      ) {
        return 'discarded' as const;
      }

      // 写回前再次复查依赖集合，防止写回间隙发生其他来源被删
      const freshDepCheck = await evaluateDependenciesForRevalidation(tx, {
        userId,
        faqId: faq.id,
        targetDocumentId: documentId,
      });

      if (freshDepCheck.hasDeletedTargetDep) {
        return 'discarded' as const;
      }

      // 若待通过但写回间隙哈希/元数据/其他依赖已变更，保守丢弃或维持 pending_review
      if (decision.approved) {
        const freshHash = freshDoc.contentHash?.trim() || null;
        const freshSnapshot = buildFaqSourceMetadataSnapshot(freshDoc.tags, freshDoc.metadata);
        if (
          !freshDepCheck.allAvailable ||
          !freshHash ||
          freshHash !== faq.sourceContentHash?.trim() ||
          !faq.sourceMetadataSnapshot
        ) {
          return 'discarded' as const;
        }
        const storedSnap = parseStoredMetadataSnapshot(faq.sourceMetadataSnapshot);
        if (!storedSnap || !areSnapshotsEqual(freshSnapshot, storedSnap)) {
          return 'discarded' as const;
        }

        const updated = await tx.knowledgeFaq.updateMany({
          where: {
            id: faq.id,
            userId,
            isIndependent: false,
            reviewStatus: 'pending_review',
            editRevision: faq.editRevision,
            revalidationEpoch: faq.revalidationEpoch,
          },
          data: {
            reviewStatus: 'approved',
            reviewReason: null,
            sourceDocumentVersion: targetServingVersion,
            // 仅恢复来源资格，绝不修改 enabled 与 editRevision
          },
        });
        if (updated.count === 0) {
          return 'discarded' as const;
        }

        await tx.knowledgeSourceDependency.updateMany({
          where: {
            userId,
            consumerType: 'knowledge_faq',
            consumerId: faq.id,
            sourceDocumentId: documentId,
            status: { in: ['active', 'invalidated_version_changed'] },
          },
          data: {
            sourceDocumentVersion: targetServingVersion,
            status: 'active',
            invalidationReason: null,
            invalidatedAt: null,
          },
        });

        return 'approved' as const;
      }

      const updated = await tx.knowledgeFaq.updateMany({
        where: {
          id: faq.id,
          userId,
          isIndependent: false,
          reviewStatus: 'pending_review',
          editRevision: faq.editRevision,
          revalidationEpoch: faq.revalidationEpoch,
        },
        data: {
          reviewStatus: 'pending_review',
          reviewReason: decision.reason,
        },
      });
      return updated.count === 0 ? ('discarded' as const) : ('kept_pending' as const);
    });

    if (outcome === 'approved') approvedCount += 1;
    else if (outcome === 'kept_pending') keptPendingCount += 1;
    else discardedStaleCount += 1;
  }

  return {
    scannedCount: candidates.length,
    approvedCount,
    keptPendingCount,
    discardedStaleCount,
  };
}

/**
 * 人工确认标准问答可独立使用：
 * 解除 pending_review、清空旧来源绑定并解绑依赖、递增 editRevision，
 * 严禁覆盖用户原本的 enabled 状态。
 */
export async function confirmFaqIndependentUse(
  params: {
    userId: string;
    faqId: string;
    expectedEditRevision?: number;
  },
  db: typeof prisma = prisma
): Promise<ConfirmFaqIndependentUseResult> {
  const { userId, faqId, expectedEditRevision } = params;

  return db.$transaction(async (tx) => {
    const existing = await tx.knowledgeFaq.findUnique({
      where: { id: faqId },
      include: {
        questions: {
          where: { isPrimary: false },
          select: { questionText: true },
        },
      },
    });

    if (!existing || existing.userId !== userId) {
      return { status: 'not_found' };
    }

    if (
      typeof expectedEditRevision === 'number' &&
      existing.editRevision !== expectedEditRevision
    ) {
      return {
        status: 'conflict',
        currentEditRevision: existing.editRevision,
      };
    }

    const updatedCount = await tx.knowledgeFaq.updateMany({
      where: {
        id: faqId,
        userId,
        editRevision: existing.editRevision,
      },
      data: {
        reviewStatus: 'approved',
        reviewReason: null,
        isIndependent: true,
        sourceKnowledgeBaseId: null,
        sourceDocumentId: null,
        sourceDocumentVersion: null,
        sourceContentHash: null,
        sourceMetadataSnapshot: Prisma.DbNull,
        editRevision: { increment: 1 },
        revalidationEpoch: { increment: 1 },
      },
    });

    if (updatedCount.count === 0) {
      const latest = await tx.knowledgeFaq.findUnique({
        where: { id: faqId },
        select: { editRevision: true },
      });
      return {
        status: 'conflict',
        currentEditRevision: latest?.editRevision ?? existing.editRevision,
      };
    }

    await tx.knowledgeSourceDependency.deleteMany({
      where: {
        userId,
        consumerType: 'knowledge_faq',
        consumerId: faqId,
      },
    });

    const fresh = await tx.knowledgeFaq.findUniqueOrThrow({
      where: { id: faqId },
    });

    return {
      status: 'updated',
      faq: {
        id: fresh.id,
        knowledgeBaseId: fresh.knowledgeBaseId,
        userId: fresh.userId,
        question: fresh.question,
        answer: fresh.answer,
        enabled: fresh.enabled,
        hitCount: fresh.hitCount,
        reviewStatus: fresh.reviewStatus as FaqReviewStatus,
        reviewReason: fresh.reviewReason,
        isIndependent: fresh.isIndependent,
        sourceDocumentId: fresh.sourceDocumentId,
        sourceDocumentVersion: fresh.sourceDocumentVersion,
        sourceKnowledgeBaseId: fresh.sourceKnowledgeBaseId,
        editRevision: fresh.editRevision,
        similarQuestions: existing.questions.map((q) => q.questionText),
        createdAt: fresh.createdAt,
        updatedAt: fresh.updatedAt,
      },
    };
  });
}
