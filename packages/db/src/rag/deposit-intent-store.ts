/**
 * 确认入库意图与防重身份存储访问层（KnowledgeDepositIntentStore · 工单 23 / ADR-0107）
 *
 * 核心不变量：
 * 1. 同一 (userId, knowledgeBaseId, assetKind, operationKey) 严格唯一，双击、断网或响应丢失重放时
 *    仅返回原进度、原结果或已撤销状态；
 * 2. 同操作键下内容指纹变更必须拒绝（content_conflict），绝不覆盖已有条目或人工修改；
 * 3. 已撤销（revoked）记录重放一律返回 revoked，绝不复活资产；
 * 4. 中断、未完成或已停止回答（sourceDeliveryState !== 'complete'）缺少 completenessConfirmed=true
 *    时拒绝写入；
 * 5. 同来源（sourceMessageId 或 sourceArtifactId + sourceArtifactVersion）已存在已保存条目且
 *    saveMode !== 'save_as_new' 时返回 existing_found，只有明确另存才允许新建独立副本；
 * 6. 所有完成与失败写回均校验 leaseToken 与 status='processing'，防止失租覆盖。
 */

import { createHash, randomUUID } from 'node:crypto';
import type { KnowledgeDepositIntent, Prisma } from '@prisma/client';
import type {
  DepositProvenanceInput,
  DepositSaveMode,
  DepositSourceDeliveryState,
  DepositVerificationStatus,
} from '@repo/shared';
import { prisma } from '../client';
import { deleteDocumentWithInvalidationInTransaction } from './source-invalidation-store';

type PrismaLike = Prisma.TransactionClient | typeof prisma;

export type DepositAssetKind = 'faq' | 'artifact';

export const DEFAULT_DEPOSIT_LEASE_MS = 120_000;

export const DEPOSIT_VERIFICATION_LABELS = {
  pending_verification: '已保存，等待验证',
  processing: '正在保存处理中',
  revoked: '该入库记录已撤销',
  verified: '已可检索',
  verification_failed: '核验失败',
} as const;

export interface ExistingDepositItem {
  intentId: string;
  operationKey: string;
  assetKind: DepositAssetKind;
  knowledgeBaseId: string;
  targetFaqId: string | null;
  targetDocumentId: string | null;
  title: string | null;
  initialVersion: number;
  initialEditRevision: number;
  verificationStatus: DepositVerificationStatus;
  sourceMessageId: string | null;
  sourceArtifactId: string | null;
  sourceArtifactVersion: number | null;
  createdAt: Date;
}

export interface AcquireKnowledgeDepositExecutionParams {
  userId: string;
  knowledgeBaseId: string;
  assetKind: DepositAssetKind;
  operationKey: string;
  contentHash: string;
  sourceSessionId?: string | null;
  sourceMessageId?: string | null;
  sourceArtifactId?: string | null;
  sourceArtifactVersion?: number | null;
  sourceDeliveryState?: DepositSourceDeliveryState;
  completenessConfirmed?: boolean;
  saveMode?: DepositSaveMode;
  provenanceSnapshot?: DepositProvenanceInput | Record<string, unknown> | null;
  leaseMs?: number;
  now?: Date;
}

export type AcquireKnowledgeDepositExecutionResult =
  | {
      status: 'acquired';
      intent: KnowledgeDepositIntent;
      leaseToken: string;
      leaseExpiresAt: Date;
      resumed: boolean;
    }
  | { status: 'already_saved'; intent: KnowledgeDepositIntent }
  | { status: 'in_progress'; intent: KnowledgeDepositIntent }
  | { status: 'revoked'; intent: KnowledgeDepositIntent }
  | { status: 'content_conflict'; intent: KnowledgeDepositIntent }
  | { status: 'existing_found'; existingItems: ExistingDepositItem[] }
  | { status: 'completeness_confirmation_required'; reason: string }
  | { status: 'target_not_found' }
  | { status: 'target_unavailable'; intent?: KnowledgeDepositIntent; reason: string };

export interface CompleteKnowledgeDepositIntentParams {
  intentId: string;
  leaseToken: string;
  targetFaqId?: string | null;
  targetDocumentId?: string | null;
  initialVersion?: number;
  initialEditRevision?: number;
}

export interface FailKnowledgeDepositIntentParams {
  intentId: string;
  leaseToken: string;
  errorMessage: string;
}

export interface FindExistingDepositsForSourceParams {
  userId: string;
  knowledgeBaseId: string;
  assetKind: DepositAssetKind;
  sourceMessageId?: string | null;
  sourceArtifactId?: string | null;
  sourceArtifactVersion?: number | null;
}

export interface RevokeDepositIntentParams {
  intentId: string;
  userId: string;
  now?: Date;
}

/** 递归按键名排序规范化 JSON 值，确保内容指纹稳定 */
function canonicalizeValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const normalized: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      normalized[k] = canonicalizeValue(v);
    }
    return normalized;
  }
  return value;
}

function normalizeStringList(values: string[] | undefined, exclude?: string): string[] {
  if (!values || values.length === 0) return [];
  const excluded = exclude?.trim();
  return Array.from(
    new Set(
      values
        .map((item) => item.trim())
        .filter((item) => item.length > 0 && item !== excluded)
    )
  ).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function isUniqueConstraintError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { code?: string }).code === 'P2002');
}

/**
 * 计算 FAQ 确认入库的确定性内容指纹（SHA-256）。
 */
export function computeFaqDepositContentHash(input: {
  question: string;
  answer: string;
  similarQuestions?: string[];
  enabled?: boolean;
  sourceDeliveryState?: DepositSourceDeliveryState;
  completenessConfirmed?: boolean;
  provenance?: DepositProvenanceInput | null;
}): string {
  const cleanQuestion = input.question.trim();
  const payload = {
    question: cleanQuestion,
    answer: input.answer.trim(),
    similarQuestions: normalizeStringList(input.similarQuestions, cleanQuestion),
    enabled: input.enabled ?? true,
    sourceDeliveryState: input.sourceDeliveryState ?? 'complete',
    completenessConfirmed: input.completenessConfirmed ?? false,
    provenance: input.provenance ? canonicalizeValue(input.provenance) : null,
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/**
 * 计算产物确认入库的确定性内容指纹（SHA-256）。
 */
export function computeArtifactDepositContentHash(input: {
  title: string;
  type: 'markdown' | 'table' | 'code';
  content: string;
  tags?: string[];
  sourceDeliveryState?: DepositSourceDeliveryState;
  completenessConfirmed?: boolean;
  provenance?: DepositProvenanceInput | null;
}): string {
  const payload = {
    title: input.title.trim(),
    type: input.type,
    content: input.content,
    tags: normalizeStringList(input.tags),
    sourceDeliveryState: input.sourceDeliveryState ?? 'complete',
    completenessConfirmed: input.completenessConfirmed ?? false,
    provenance: input.provenance ? canonicalizeValue(input.provenance) : null,
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/**
 * 按来源查找目标知识库中已保存且仍然存活的入库条目（排除已撤销和已删除资产）。
 */
export async function findExistingDepositsForSource(
  params: FindExistingDepositsForSourceParams,
  db: PrismaLike = prisma
): Promise<ExistingDepositItem[]> {
  const sourceConditions: Prisma.KnowledgeDepositIntentWhereInput[] = [];
  if (params.sourceArtifactId) {
    sourceConditions.push({
      sourceArtifactId: params.sourceArtifactId,
      ...(params.sourceArtifactVersion !== undefined && params.sourceArtifactVersion !== null
        ? { sourceArtifactVersion: params.sourceArtifactVersion }
        : {}),
    });
  } else if (params.sourceMessageId) {
    sourceConditions.push({
      sourceMessageId: params.sourceMessageId,
    });
  }

  if (sourceConditions.length === 0) {
    return [];
  }

  const intents = await db.knowledgeDepositIntent.findMany({
    where: {
      userId: params.userId,
      knowledgeBaseId: params.knowledgeBaseId,
      assetKind: params.assetKind,
      status: 'saved',
      OR: sourceConditions,
    },
    orderBy: { createdAt: 'desc' },
  });

  if (intents.length === 0) {
    return [];
  }

  const items: ExistingDepositItem[] = [];
  if (params.assetKind === 'faq') {
    const faqIds = intents
      .map((item) => item.targetFaqId)
      .filter((id): id is string => Boolean(id));
    if (faqIds.length === 0) return [];
    const faqs = await db.knowledgeFaq.findMany({
      where: {
        id: { in: faqIds },
        userId: params.userId,
        knowledgeBaseId: params.knowledgeBaseId,
      },
      select: { id: true, question: true },
    });
    const faqMap = new Map(faqs.map((faq) => [faq.id, faq]));
    for (const intent of intents) {
      if (!intent.targetFaqId) continue;
      const faq = faqMap.get(intent.targetFaqId);
      if (!faq) continue;
      items.push({
        intentId: intent.id,
        operationKey: intent.operationKey,
        assetKind: 'faq',
        knowledgeBaseId: intent.knowledgeBaseId,
        targetFaqId: intent.targetFaqId,
        targetDocumentId: null,
        title: faq.question,
        initialVersion: intent.initialVersion,
        initialEditRevision: intent.initialEditRevision,
        verificationStatus: intent.verificationStatus as DepositVerificationStatus,
        sourceMessageId: intent.sourceMessageId,
        sourceArtifactId: intent.sourceArtifactId,
        sourceArtifactVersion: intent.sourceArtifactVersion,
        createdAt: intent.createdAt,
      });
    }
  } else {
    const docIds = intents
      .map((item) => item.targetDocumentId)
      .filter((id): id is string => Boolean(id));
    if (docIds.length === 0) return [];
    const docs = await db.document.findMany({
      where: {
        id: { in: docIds },
        userId: params.userId,
        knowledgeBaseId: params.knowledgeBaseId,
        deletedAt: null,
      },
      select: { id: true, name: true },
    });
    const docMap = new Map(docs.map((doc) => [doc.id, doc]));
    for (const intent of intents) {
      if (!intent.targetDocumentId) continue;
      const doc = docMap.get(intent.targetDocumentId);
      if (!doc) continue;
      items.push({
        intentId: intent.id,
        operationKey: intent.operationKey,
        assetKind: 'artifact',
        knowledgeBaseId: intent.knowledgeBaseId,
        targetFaqId: null,
        targetDocumentId: intent.targetDocumentId,
        title: doc.name,
        initialVersion: intent.initialVersion,
        initialEditRevision: intent.initialEditRevision,
        verificationStatus: intent.verificationStatus as DepositVerificationStatus,
        sourceMessageId: intent.sourceMessageId,
        sourceArtifactId: intent.sourceArtifactId,
        sourceArtifactVersion: intent.sourceArtifactVersion,
        createdAt: intent.createdAt,
      });
    }
  }

  return items;
}

/**
 * 评估已存在同 operationKey 意图的重放/冲突/接管决策。
 */
async function evaluateExistingDepositIntent(
  tx: PrismaLike,
  existing: KnowledgeDepositIntent,
  params: {
    userId: string;
    assetKind: DepositAssetKind;
    contentHash: string;
    now: Date;
    leaseMs: number;
  }
): Promise<AcquireKnowledgeDepositExecutionResult> {
  if (existing.contentHash !== params.contentHash) {
    return { status: 'content_conflict', intent: existing };
  }

  if (existing.status === 'revoked') {
    return { status: 'revoked', intent: existing };
  }

  if (existing.status === 'saved') {
    if (params.assetKind === 'faq' && existing.targetFaqId) {
      const faq = await tx.knowledgeFaq.findUnique({
        where: { id: existing.targetFaqId },
        select: { id: true, userId: true },
      });
      if (!faq || faq.userId !== params.userId) {
        return {
          status: 'target_unavailable',
          intent: existing,
          reason: '原保存问答已删除，无法继续原操作',
        };
      }
    } else if (params.assetKind === 'artifact' && existing.targetDocumentId) {
      const doc = await tx.document.findUnique({
        where: { id: existing.targetDocumentId },
        select: { id: true, userId: true, deletedAt: true },
      });
      if (!doc || doc.userId !== params.userId || doc.deletedAt !== null) {
        return {
          status: 'target_unavailable',
          intent: existing,
          reason: '原保存文档已删除，无法继续原操作',
        };
      }
    }
    return { status: 'already_saved', intent: existing };
  }

  if (
    existing.status === 'processing' &&
    existing.leaseExpiresAt &&
    existing.leaseExpiresAt.getTime() > params.now.getTime()
  ) {
    return { status: 'in_progress', intent: existing };
  }

  // 待处理、已失败或租约过期时原子接管执行权
  const leaseToken = randomUUID();
  const leaseExpiresAt = new Date(params.now.getTime() + params.leaseMs);
  const updated = await tx.knowledgeDepositIntent.update({
    where: { id: existing.id },
    data: {
      status: 'processing',
      leaseToken,
      leaseExpiresAt,
      lastError: null,
    },
  });

  return {
    status: 'acquired',
    intent: updated,
    leaseToken,
    leaseExpiresAt,
    resumed: true,
  };
}

/**
 * 在事务锁内原子核验并领取确认入库唯一执行权。
 */
export async function acquireKnowledgeDepositExecution(
  params: AcquireKnowledgeDepositExecutionParams,
  db: typeof prisma = prisma
): Promise<AcquireKnowledgeDepositExecutionResult> {
  const now = params.now ?? new Date();
  const leaseMs = params.leaseMs ?? DEFAULT_DEPOSIT_LEASE_MS;
  const sourceDeliveryState: DepositSourceDeliveryState = params.sourceDeliveryState ?? 'complete';
  const completenessConfirmed = params.completenessConfirmed === true;
  const saveMode: DepositSaveMode = params.saveMode ?? 'default';

  try {
    return await db.$transaction(async (tx) => {
      // 1. 锁定目标知识库行，确保归属检查、同键防重与同来源查重串行化
      const lockedKbs = await tx.$queryRaw<
        Array<{ id: string; user_id: string; status: string }>
      >`
        SELECT "id", "user_id", "status"
        FROM "knowledge_bases"
        WHERE "id" = ${params.knowledgeBaseId}
        FOR UPDATE;
      `;
      const lockedKb = lockedKbs[0];
      if (!lockedKb || lockedKb.user_id !== params.userId) {
        return { status: 'target_not_found' };
      }
      if (lockedKb.status !== 'active') {
        return {
          status: 'target_unavailable',
          reason: '该知识库已归档或不可用，暂停保存',
        };
      }

      // 2. 中断/未完成/停止回答缺少额外完整性确认时拒绝写入
      if (sourceDeliveryState !== 'complete' && !completenessConfirmed) {
        return {
          status: 'completeness_confirmation_required',
          reason: '该回答未完整交付或已停止，请补充确认最终答案完整后再保存启用',
        };
      }

      // 3. 按唯一操作键查重与重放判定
      const existing = await tx.knowledgeDepositIntent.findUnique({
        where: {
          userId_knowledgeBaseId_assetKind_operationKey: {
            userId: params.userId,
            knowledgeBaseId: params.knowledgeBaseId,
            assetKind: params.assetKind,
            operationKey: params.operationKey,
          },
        },
      });
      if (existing) {
        return evaluateExistingDepositIntent(tx, existing, {
          userId: params.userId,
          assetKind: params.assetKind,
          contentHash: params.contentHash,
          now,
          leaseMs,
        });
      }

      // 4. 新操作键下，若未明确另存且存在来源身份，检查是否已有存活保存记录
      if (saveMode !== 'save_as_new' && (params.sourceArtifactId || params.sourceMessageId)) {
        const existingItems = await findExistingDepositsForSource(
          {
            userId: params.userId,
            knowledgeBaseId: params.knowledgeBaseId,
            assetKind: params.assetKind,
            sourceMessageId: params.sourceMessageId,
            sourceArtifactId: params.sourceArtifactId,
            sourceArtifactVersion: params.sourceArtifactVersion,
          },
          tx
        );
        if (existingItems.length > 0) {
          return { status: 'existing_found', existingItems };
        }
      }

      // 5. 原子新建 processing 意图并签发租约令牌
      const leaseToken = randomUUID();
      const leaseExpiresAt = new Date(now.getTime() + leaseMs);
      const created = await tx.knowledgeDepositIntent.create({
        data: {
          userId: params.userId,
          knowledgeBaseId: params.knowledgeBaseId,
          assetKind: params.assetKind,
          operationKey: params.operationKey,
          sourceSessionId: params.sourceSessionId ?? null,
          sourceMessageId: params.sourceMessageId ?? null,
          sourceArtifactId: params.sourceArtifactId ?? null,
          sourceArtifactVersion: params.sourceArtifactVersion ?? null,
          sourceDeliveryState,
          completenessConfirmed,
          saveMode,
          contentHash: params.contentHash,
          provenanceSnapshot: params.provenanceSnapshot
            ? (canonicalizeValue(params.provenanceSnapshot) as Prisma.InputJsonValue)
            : undefined,
          status: 'processing',
          verificationStatus: 'pending_verification',
          verificationReason: null,
          verificationEpoch: 0,
          leaseToken,
          leaseExpiresAt,
        },
      });

      return {
        status: 'acquired',
        intent: created,
        leaseToken,
        leaseExpiresAt,
        resumed: false,
      };
    });
  } catch (err) {
    if (!isUniqueConstraintError(err)) {
      throw err;
    }
    // 兜底唯一键冲突：回查并按同键规则响应
    const winner = await db.knowledgeDepositIntent.findUnique({
      where: {
        userId_knowledgeBaseId_assetKind_operationKey: {
          userId: params.userId,
          knowledgeBaseId: params.knowledgeBaseId,
          assetKind: params.assetKind,
          operationKey: params.operationKey,
        },
      },
    });
    if (!winner) {
      throw err;
    }
    return evaluateExistingDepositIntent(db, winner, {
      userId: params.userId,
      assetKind: params.assetKind,
      contentHash: params.contentHash,
      now,
      leaseMs,
    });
  }
}

/**
 * 核对 leaseToken 与 processing 状态后原子完成入库意图（初始置为 pending_verification）。
 */
export async function completeKnowledgeDepositIntent(
  params: CompleteKnowledgeDepositIntentParams,
  db: PrismaLike = prisma
): Promise<{ updated: boolean; intent: KnowledgeDepositIntent | null }> {
  const result = await db.knowledgeDepositIntent.updateMany({
    where: {
      id: params.intentId,
      status: 'processing',
      leaseToken: params.leaseToken,
    },
    data: {
      status: 'saved',
      verificationStatus: 'pending_verification',
      verificationReason: null,
      targetFaqId: params.targetFaqId ?? null,
      targetDocumentId: params.targetDocumentId ?? null,
      initialVersion: params.initialVersion ?? 1,
      initialEditRevision: params.initialEditRevision ?? 1,
      leaseToken: null,
      leaseExpiresAt: null,
      lastError: null,
    },
  });

  if (result.count === 0) {
    return { updated: false, intent: null };
  }

  const intent = await db.knowledgeDepositIntent.findUnique({
    where: { id: params.intentId },
  });
  return { updated: true, intent };
}

/**
 * 核对 leaseToken 与 processing 状态后记录入库失败，供后续同键重试接管。
 */
export async function failKnowledgeDepositIntent(
  params: FailKnowledgeDepositIntentParams,
  db: PrismaLike = prisma
): Promise<{ updated: boolean }> {
  const result = await db.knowledgeDepositIntent.updateMany({
    where: {
      id: params.intentId,
      status: 'processing',
      leaseToken: params.leaseToken,
    },
    data: {
      status: 'failed',
      lastError: params.errorMessage.slice(0, 2000),
      leaseToken: null,
      leaseExpiresAt: null,
    },
  });
  return { updated: result.count > 0 };
}

/**
 * 按归属校验将已保存入库意图标记为已撤销（幂等），防止后续重放误复活资产。
 */
export async function revokeDepositIntent(
  params: RevokeDepositIntentParams,
  db: PrismaLike = prisma
): Promise<{ updated: boolean; alreadyRevoked: boolean; intent: KnowledgeDepositIntent | null }> {
  const existing = await db.knowledgeDepositIntent.findFirst({
    where: {
      id: params.intentId,
      userId: params.userId,
    },
  });
  if (!existing) {
    return { updated: false, alreadyRevoked: false, intent: null };
  }
  if (existing.status === 'revoked') {
    return { updated: true, alreadyRevoked: true, intent: existing };
  }

  const now = params.now ?? new Date();
  const result = await db.knowledgeDepositIntent.updateMany({
    where: {
      id: params.intentId,
      userId: params.userId,
      status: 'saved',
    },
    data: {
      status: 'revoked',
      revokedAt: now,
      leaseToken: null,
      leaseExpiresAt: null,
    },
  });
  if (result.count === 0) {
    const latest = await db.knowledgeDepositIntent.findUnique({ where: { id: params.intentId } });
    return {
      updated: latest?.status === 'revoked',
      alreadyRevoked: latest?.status === 'revoked',
      intent: latest,
    };
  }

  const updated = await db.knowledgeDepositIntent.findUnique({ where: { id: params.intentId } });
  return { updated: true, alreadyRevoked: false, intent: updated };
}

export interface UndoKnowledgeDepositIntentParams {
  intentId: string;
  userId: string;
  knowledgeBaseId?: string;
  now?: Date;
}

export type UndoKnowledgeDepositIntentResult =
  | {
      status: 'revoked' | 'already_revoked' | 'already_deleted';
      intent: KnowledgeDepositIntent;
      reclaimTaskIds: string[];
      reclaimTaskCount: number;
    }
  | {
      status: 'modified';
      assetKind: DepositAssetKind;
      knowledgeBaseId: string;
      targetFaqId: string | null;
      targetDocumentId: string | null;
      initialVersion: number;
      currentVersion: number | null;
      initialEditRevision: number;
      currentEditRevision: number | null;
      reason: string;
    }
  | {
      status: 'in_progress' | 'not_saved';
      intent: KnowledgeDepositIntent;
    }
  | {
      status: 'not_found';
    };

/**
 * 在单一数据库事务内按统一锁序（intent -> asset）原子撤销本次新建且未被人工修改的入库资产。
 *
 * 锁序说明：
 * - FAQ 路径：先锁 knowledge_deposit_intents，再锁 knowledge_faqs，随后删除依赖与 FAQ（级联删问法向量）。
 * - 文档路径：先锁 knowledge_deposit_intents，再锁 documents，复核版本与 editRevision 后复用
 *   deleteDocumentWithInvalidationInTransaction（同事务重入文档行锁，安全无环）。
 */
export async function undoKnowledgeDepositIntent(
  params: UndoKnowledgeDepositIntentParams,
  db: typeof prisma = prisma
): Promise<UndoKnowledgeDepositIntentResult> {
  const now = params.now ?? new Date();

  const markIntentRevoked = async (
    tx: Prisma.TransactionClient,
    intentId: string
  ): Promise<KnowledgeDepositIntent> => {
    return tx.knowledgeDepositIntent.update({
      where: { id: intentId },
      data: {
        status: 'revoked',
        revokedAt: now,
        verificationEpoch: { increment: 1 },
        leaseToken: null,
        leaseExpiresAt: null,
      },
    });
  };

  return db.$transaction(async (tx) => {
    // 1. 先锁定入库意图行并校验归属与可选知识库范围
    const lockedIntents = await tx.$queryRaw<
      Array<{
        id: string;
        user_id: string;
        knowledge_base_id: string;
        asset_kind: string;
        status: string;
        target_faq_id: string | null;
        target_document_id: string | null;
        initial_version: number;
        initial_edit_revision: number;
      }>
    >`
      SELECT
        "id",
        "user_id",
        "knowledge_base_id",
        "asset_kind",
        "status",
        "target_faq_id",
        "target_document_id",
        "initial_version",
        "initial_edit_revision"
      FROM "knowledge_deposit_intents"
      WHERE "id" = ${params.intentId}
        AND "user_id" = ${params.userId}
      FOR UPDATE;
    `;

    const lockedIntent = lockedIntents[0];
    if (!lockedIntent) {
      return { status: 'not_found' };
    }
    if (params.knowledgeBaseId && lockedIntent.knowledge_base_id !== params.knowledgeBaseId) {
      return { status: 'not_found' };
    }

    // 2. 处理非已保存态：已撤销幂等返回，处理中或未保存拒绝直接撤销
    if (lockedIntent.status === 'revoked') {
      const fullIntent = await tx.knowledgeDepositIntent.findUniqueOrThrow({
        where: { id: lockedIntent.id },
      });
      return {
        status: 'already_revoked',
        intent: fullIntent,
        reclaimTaskIds: [],
        reclaimTaskCount: 0,
      };
    }

    if (lockedIntent.status === 'processing') {
      const fullIntent = await tx.knowledgeDepositIntent.findUniqueOrThrow({
        where: { id: lockedIntent.id },
      });
      return { status: 'in_progress', intent: fullIntent };
    }

    if (lockedIntent.status !== 'saved') {
      const fullIntent = await tx.knowledgeDepositIntent.findUniqueOrThrow({
        where: { id: lockedIntent.id },
      });
      return { status: 'not_saved', intent: fullIntent };
    }

    // 3. FAQ 原子撤销分支
    if (lockedIntent.asset_kind === 'faq') {
      if (!lockedIntent.target_faq_id) {
        const revokedIntent = await markIntentRevoked(tx, lockedIntent.id);
        return {
          status: 'already_deleted',
          intent: revokedIntent,
          reclaimTaskIds: [],
          reclaimTaskCount: 0,
        };
      }

      const lockedFaqs = await tx.$queryRaw<
        Array<{ id: string; edit_revision: number }>
      >`
        SELECT "id", "edit_revision"
        FROM "knowledge_faqs"
        WHERE "id" = ${lockedIntent.target_faq_id}
          AND "user_id" = ${params.userId}
        FOR UPDATE;
      `;

      const faq = lockedFaqs[0];
      if (!faq) {
        const revokedIntent = await markIntentRevoked(tx, lockedIntent.id);
        return {
          status: 'already_deleted',
          intent: revokedIntent,
          reclaimTaskIds: [],
          reclaimTaskCount: 0,
        };
      }

      // 严格以 edit_revision 判断是否经过人工修改（hitCount 与自动复核不递增此字段）
      if (faq.edit_revision !== lockedIntent.initial_edit_revision) {
        return {
          status: 'modified',
          assetKind: 'faq',
          knowledgeBaseId: lockedIntent.knowledge_base_id,
          targetFaqId: faq.id,
          targetDocumentId: null,
          initialVersion: lockedIntent.initial_version,
          currentVersion: null,
          initialEditRevision: lockedIntent.initial_edit_revision,
          currentEditRevision: faq.edit_revision,
          reason: '该标准问答已人工修改，请前往知识库查看并处理',
        };
      }

      await tx.knowledgeSourceDependency.deleteMany({
        where: {
          userId: params.userId,
          consumerType: 'knowledge_faq',
          consumerId: faq.id,
        },
      });

      const deleteRes = await tx.knowledgeFaq.deleteMany({
        where: {
          id: faq.id,
          userId: params.userId,
          editRevision: lockedIntent.initial_edit_revision,
        },
      });

      if (deleteRes.count === 0) {
        const latestFaq = await tx.knowledgeFaq.findUnique({
          where: { id: faq.id },
          select: { editRevision: true },
        });
        if (latestFaq) {
          return {
            status: 'modified',
            assetKind: 'faq',
            knowledgeBaseId: lockedIntent.knowledge_base_id,
            targetFaqId: faq.id,
            targetDocumentId: null,
            initialVersion: lockedIntent.initial_version,
            currentVersion: null,
            initialEditRevision: lockedIntent.initial_edit_revision,
            currentEditRevision: latestFaq.editRevision,
            reason: '该标准问答已人工修改，请前往知识库查看并处理',
          };
        }
        const revokedIntent = await markIntentRevoked(tx, lockedIntent.id);
        return {
          status: 'already_deleted',
          intent: revokedIntent,
          reclaimTaskIds: [],
          reclaimTaskCount: 0,
        };
      }

      const revokedIntent = await markIntentRevoked(tx, lockedIntent.id);
      return {
        status: 'revoked',
        intent: revokedIntent,
        reclaimTaskIds: [],
        reclaimTaskCount: 0,
      };
    }

    // 4. 文档产物原子撤销分支
    if (!lockedIntent.target_document_id) {
      const revokedIntent = await markIntentRevoked(tx, lockedIntent.id);
      return {
        status: 'already_deleted',
        intent: revokedIntent,
        reclaimTaskIds: [],
        reclaimTaskCount: 0,
      };
    }

    const lockedDocs = await tx.$queryRaw<
      Array<{
        id: string;
        version: number;
        serving_version: number | null;
        edit_revision: number;
        deleted_at: Date | null;
      }>
    >`
      SELECT "id", "version", "serving_version", "edit_revision", "deleted_at"
      FROM "documents"
      WHERE "id" = ${lockedIntent.target_document_id}
        AND "user_id" = ${params.userId}
      FOR UPDATE;
    `;

    const doc = lockedDocs[0];
    if (!doc || doc.deleted_at !== null) {
      const revokedIntent = await markIntentRevoked(tx, lockedIntent.id);
      return {
        status: 'already_deleted',
        intent: revokedIntent,
        reclaimTaskIds: [],
        reclaimTaskCount: 0,
      };
    }

    const newerVersion = await tx.documentVersion.findFirst({
      where: {
        documentId: doc.id,
        version: { gt: lockedIntent.initial_version },
      },
      select: { version: true },
      orderBy: { version: 'desc' },
    });

    const editModified = doc.edit_revision !== lockedIntent.initial_edit_revision;
    const versionChanged =
      doc.version !== lockedIntent.initial_version ||
      (doc.serving_version !== null && doc.serving_version !== lockedIntent.initial_version) ||
      Boolean(newerVersion);

    if (editModified || versionChanged) {
      const currentVersion = Math.max(
        doc.version,
        doc.serving_version ?? 0,
        newerVersion?.version ?? 0
      );
      return {
        status: 'modified',
        assetKind: 'artifact',
        knowledgeBaseId: lockedIntent.knowledge_base_id,
        targetFaqId: null,
        targetDocumentId: doc.id,
        initialVersion: lockedIntent.initial_version,
        currentVersion,
        initialEditRevision: lockedIntent.initial_edit_revision,
        currentEditRevision: doc.edit_revision,
        reason: versionChanged
          ? '该文档已产生新版本或换版，请前往知识库查看并处理'
          : '该文档已人工修改，请前往知识库查看并处理',
      };
    }

    const deleted = await deleteDocumentWithInvalidationInTransaction(tx, {
      userId: params.userId,
      knowledgeBaseId: lockedIntent.knowledge_base_id,
      documentId: doc.id,
      now,
    });

    const revokedIntent = await markIntentRevoked(tx, lockedIntent.id);
    if (!deleted) {
      return {
        status: 'already_deleted',
        intent: revokedIntent,
        reclaimTaskIds: [],
        reclaimTaskCount: 0,
      };
    }

    return {
      status: 'revoked',
      intent: revokedIntent,
      reclaimTaskIds: deleted.reclaimTaskIds,
      reclaimTaskCount: deleted.reclaimTaskCount,
    };
  });
}
