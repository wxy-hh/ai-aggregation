/**
 * 文档索引投递意图存储访问层 (DocumentDispatchStore · ADR-0108)
 *
 * 核心不变量：
 * 1. 文档版本创建与投递意图必须在同一数据库事务内提交，初始阶段固定为 received；
 * 2. 只有外部队列确认入队后，才推进为 queued；
 * 3. Worker 处理前必须原子领取租约 leaseToken，已发布项不重复执行，过期租约允许接管；
 * 4. 致命错误立即标 isFatal=true、deliveryStage='failed'；暂时故障按有界指数退避重试，仅耗尽后置 failed；
 * 5. 发布完成与失败回写均严格校验 leaseToken，旧执行者无法覆盖新执行者结果。
 */

import { randomUUID } from 'node:crypto';
import type { Document, DocumentDispatchIntent, Prisma } from '@prisma/client';
import { prisma } from '../client';

type PrismaLike = Prisma.TransactionClient | typeof prisma;

export const DEFAULT_DISPATCH_LEASE_MS = 120_000;
export const DEFAULT_DISPATCH_MAX_ATTEMPTS = 3;
export const DEFAULT_DISPATCH_BASE_RETRY_MS = 2_000;
export const DEFAULT_DISPATCH_MAX_RETRY_MS = 60_000;

export interface CreateDispatchIntentInput {
  userId: string;
  knowledgeBaseId: string;
  documentId: string;
  documentVersion: number;
  channel?: string;
  requestId?: string | null;
  contentHash: string;
  maxAttempts?: number;
}

export interface DispatchIntentWithDocument extends DocumentDispatchIntent {
  document: Document;
}

export type ClaimDispatchResult =
  | { status: 'claimed'; leaseToken: string; leaseExpiresAt: Date; intent: DocumentDispatchIntent }
  | { status: 'already_ready'; intent: DocumentDispatchIntent }
  | { status: 'busy'; intent: DocumentDispatchIntent }
  | { status: 'fatal_failed'; intent: DocumentDispatchIntent }
  | { status: 'exhausted_failed'; intent: DocumentDispatchIntent }
  | { status: 'not_found' };

export interface MarkDispatchQueuedResult {
  updated: boolean;
  intent: DocumentDispatchIntent | null;
}

export interface RecordDispatchFailureResult {
  updated: boolean;
  exhausted: boolean;
  intent: DocumentDispatchIntent | null;
}

export interface CompleteDispatchIntentResult {
  updated: boolean;
}

/**
 * 投递执行权（租约令牌）失效异常。
 * 当旧执行者或重复投递在失去有效 leaseToken 后尝试发布切片或更新状态时抛出。
 */
export class DispatchLeaseLostError extends Error {
  constructor(
    public readonly documentId: string,
    public readonly documentVersion: number,
    message = '当前索引任务执行权已失效，放弃发布以避免覆盖最新状态'
  ) {
    super(message);
    this.name = 'DispatchLeaseLostError';
  }
}

/**
 * 计算有界指数退避延迟（毫秒）。
 */
export function computeDispatchRetryDelayMs(
  attemptCount: number,
  baseDelayMs = DEFAULT_DISPATCH_BASE_RETRY_MS,
  maxDelayMs = DEFAULT_DISPATCH_MAX_RETRY_MS
): number {
  const safeAttempt = Math.max(1, attemptCount);
  return Math.min(baseDelayMs * 2 ** (safeAttempt - 1), maxDelayMs);
}

/**
 * 在与文档创建/重传相同的数据库事务内写入投递意图（初始阶段 received）。
 */
export async function createDispatchIntentInTransaction(
  tx: PrismaLike,
  input: CreateDispatchIntentInput
): Promise<DocumentDispatchIntent> {
  return tx.documentDispatchIntent.create({
    data: {
      userId: input.userId,
      knowledgeBaseId: input.knowledgeBaseId,
      documentId: input.documentId,
      documentVersion: input.documentVersion,
      channel: input.channel ?? 'web_file',
      requestId: input.requestId ?? null,
      contentHash: input.contentHash,
      deliveryStage: 'received',
      attemptCount: 0,
      maxAttempts: input.maxAttempts ?? DEFAULT_DISPATCH_MAX_ATTEMPTS,
      isFatal: false,
    },
  });
}

/**
 * 按幂等键 (userId, knowledgeBaseId, channel, requestId) 查询已有投递意图及其关联文档。
 */
export async function findDispatchIntentByRequestKey(
  params: {
    userId: string;
    knowledgeBaseId: string;
    channel: string;
    requestId: string;
  },
  db: PrismaLike = prisma
): Promise<DispatchIntentWithDocument | null> {
  return db.documentDispatchIntent.findUnique({
    where: {
      userId_knowledgeBaseId_channel_requestId: {
        userId: params.userId,
        knowledgeBaseId: params.knowledgeBaseId,
        channel: params.channel,
        requestId: params.requestId,
      },
    },
    include: {
      document: true,
    },
  });
}

/**
 * 查询指定文档版本的投递意图。
 */
export async function findDispatchIntentByDocumentVersion(
  params: {
    documentId: string;
    documentVersion: number;
  },
  db: PrismaLike = prisma
): Promise<DocumentDispatchIntent | null> {
  return db.documentDispatchIntent.findUnique({
    where: {
      documentId_documentVersion: {
        documentId: params.documentId,
        documentVersion: params.documentVersion,
      },
    },
  });
}

/**
 * 批量查询多篇文档的最新版本投递意图（避免文档列表接口 N+1 查询）。
 */
export async function findLatestDispatchIntentsByDocumentIds(
  documentIds: string[],
  db: PrismaLike = prisma
): Promise<Map<string, DocumentDispatchIntent>> {
  const result = new Map<string, DocumentDispatchIntent>();
  if (documentIds.length === 0) return result;

  const intents = await db.documentDispatchIntent.findMany({
    where: {
      documentId: { in: documentIds },
    },
    orderBy: [{ documentId: 'asc' }, { documentVersion: 'desc' }],
  });

  for (const intent of intents) {
    if (!result.has(intent.documentId)) {
      result.set(intent.documentId, intent);
    }
  }
  return result;
}

/**
 * 队列确认入队成功后推进投递阶段为 queued。
 * 绝不回退已就绪、致命失败或活跃租约处理中的意图。
 */
export async function markDispatchQueued(
  params: {
    documentId: string;
    documentVersion: number;
    now?: Date;
  },
  db: PrismaLike = prisma
): Promise<MarkDispatchQueuedResult> {
  const now = params.now ?? new Date();
  const updatedRes = await db.documentDispatchIntent.updateMany({
    where: {
      documentId: params.documentId,
      documentVersion: params.documentVersion,
      isFatal: false,
      OR: [
        { deliveryStage: 'received' },
        {
          deliveryStage: 'queued',
          OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }],
        },
        {
          deliveryStage: 'processing',
          leaseExpiresAt: { not: null, lte: now },
        },
      ],
    },
    data: {
      deliveryStage: 'queued',
      dispatchedAt: now,
      leaseToken: null,
      leaseExpiresAt: null,
    },
  });

  const intent = await findDispatchIntentByDocumentVersion(
    {
      documentId: params.documentId,
      documentVersion: params.documentVersion,
    },
    db
  );

  return {
    updated: updatedRes.count > 0,
    intent,
  };
}

/**
 * Worker 原子领取指定文档版本的执行权（租约令牌 leaseToken）。
 * 并发争抢时只有一个胜者；已发布或致命失败项直接跳过；租约过期允许新执行者接管。
 */
export async function claimDispatchExecution(
  params: {
    documentId: string;
    documentVersion: number;
    leaseMs?: number;
    now?: Date;
  },
  db: typeof prisma = prisma
): Promise<ClaimDispatchResult> {
  const now = params.now ?? new Date();
  const leaseMs = params.leaseMs ?? DEFAULT_DISPATCH_LEASE_MS;
  const leaseToken = `lease_${randomUUID()}`;
  const leaseExpiresAt = new Date(now.getTime() + leaseMs);

  const existing = await findDispatchIntentByDocumentVersion(
    {
      documentId: params.documentId,
      documentVersion: params.documentVersion,
    },
    db
  );

  if (!existing) {
    return { status: 'not_found' };
  }
  if (existing.deliveryStage === 'ready') {
    return { status: 'already_ready', intent: existing };
  }
  if (existing.isFatal) {
    return { status: 'fatal_failed', intent: existing };
  }
  if (existing.deliveryStage === 'failed' && existing.attemptCount >= existing.maxAttempts) {
    return { status: 'exhausted_failed', intent: existing };
  }

  const claimed = await db.documentDispatchIntent.updateMany({
    where: {
      id: existing.id,
      isFatal: false,
      deliveryStage: { notIn: ['ready', 'failed'] },
      OR: [
        { deliveryStage: { in: ['received', 'queued'] } },
        {
          deliveryStage: 'processing',
          OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
        },
      ],
    },
    data: {
      deliveryStage: 'processing',
      leaseToken,
      leaseExpiresAt,
      attemptCount: { increment: 1 },
      nextRetryAt: null,
      lastError: null,
    },
  });

  if (claimed.count === 0) {
    const latest = await findDispatchIntentByDocumentVersion(
      {
        documentId: params.documentId,
        documentVersion: params.documentVersion,
      },
      db
    );
    if (!latest) return { status: 'not_found' };
    if (latest.deliveryStage === 'ready') return { status: 'already_ready', intent: latest };
    if (latest.isFatal) return { status: 'fatal_failed', intent: latest };
    if (latest.deliveryStage === 'failed') return { status: 'exhausted_failed', intent: latest };
    return { status: 'busy', intent: latest };
  }

  const refreshed = await db.documentDispatchIntent.findUnique({
    where: { id: existing.id },
  });

  if (!refreshed) {
    return { status: 'not_found' };
  }

  return {
    status: 'claimed',
    leaseToken,
    leaseExpiresAt,
    intent: refreshed,
  };
}

/**
 * 记录执行失败并按致命/暂时故障分级流转：
 * - 严格校验 leaseToken 匹配，防止过期执行者覆盖新执行者或已发布状态；
 * - 致命错误立即标 isFatal=true、deliveryStage='failed' 并同步文档 failed；
 * - 暂时故障未耗尽 maxAttempts 前保持 deliveryStage='queued'、Document.status='pending' 并写入退避 nextRetryAt。
 */
export async function recordDispatchFailure(
  params: {
    documentId: string;
    documentVersion: number;
    leaseToken: string;
    errorMessage: string;
    isFatal: boolean;
    retryDelayMs?: number;
    now?: Date;
  },
  db: typeof prisma = prisma
): Promise<RecordDispatchFailureResult> {
  const now = params.now ?? new Date();

  return db.$transaction(async (tx) => {
    const current = await tx.documentDispatchIntent.findUnique({
      where: {
        documentId_documentVersion: {
          documentId: params.documentId,
          documentVersion: params.documentVersion,
        },
      },
    });

    if (
      !current ||
      current.deliveryStage !== 'processing' ||
      current.leaseToken !== params.leaseToken
    ) {
      return {
        updated: false,
        exhausted: false,
        intent: current,
      };
    }

    const exhausted = params.isFatal || current.attemptCount >= current.maxAttempts;
    const retryDelay =
      params.retryDelayMs ?? computeDispatchRetryDelayMs(current.attemptCount);
    const nextRetryAt = exhausted ? null : new Date(now.getTime() + retryDelay);

    const updatedRes = await tx.documentDispatchIntent.updateMany({
      where: {
        id: current.id,
        deliveryStage: 'processing',
        leaseToken: params.leaseToken,
      },
      data: {
        deliveryStage: exhausted ? 'failed' : 'queued',
        isFatal: params.isFatal,
        lastError: params.errorMessage,
        nextRetryAt,
        leaseToken: null,
        leaseExpiresAt: null,
        completedAt: exhausted ? now : null,
      },
    });

    if (updatedRes.count === 0) {
      return {
        updated: false,
        exhausted: false,
        intent: null,
      };
    }

    // 同步更新对应文档版本记录（仅在未进入 ready/superseded 终态时写入）
    await tx.documentVersion.updateMany({
      where: {
        documentId: params.documentId,
        version: params.documentVersion,
        status: { notIn: ['ready', 'superseded'] },
      },
      data: {
        status: exhausted ? 'failed' : 'pending',
        errorMessage: params.errorMessage,
      },
    });

    // 锁定文档主表核对版本与当前服务版本，防止迟到旧任务或失败新版破坏正在服务的旧版
    const lockedDocs = await tx.$queryRaw<
      Array<{ version: number; serving_version: number | null; deleted_at: Date | null }>
    >`
      SELECT "version", "serving_version", "deleted_at"
      FROM "documents"
      WHERE "id" = ${params.documentId}
      FOR UPDATE;
    `;
    const lockedDoc = lockedDocs[0];

    if (
      lockedDoc &&
      lockedDoc.deleted_at === null &&
      lockedDoc.version === params.documentVersion &&
      lockedDoc.serving_version === null
    ) {
      // 仅当任务等于最新提交版本且尚无可用服务版本时，才更新 Document.status
      // 若已有可用旧版（serving_version 非空），保留主表 ready 与原服务版本可继续检索/预览/下载
      await tx.document.update({
        where: { id: params.documentId },
        data: {
          status: exhausted ? 'failed' : 'pending',
          errorMessage: params.errorMessage,
        },
      });
    }

    const refreshed = await tx.documentDispatchIntent.findUnique({
      where: { id: current.id },
    });

    return {
      updated: true,
      exhausted,
      intent: refreshed,
    };
  });
}

/**
 * 在发布完成时原子核对 leaseToken 并推进投递意图为 ready。
 */
export async function completeDispatchIntent(
  params: {
    documentId: string;
    documentVersion: number;
    leaseToken: string;
    now?: Date;
  },
  db: PrismaLike = prisma
): Promise<CompleteDispatchIntentResult> {
  const now = params.now ?? new Date();
  const updatedRes = await db.documentDispatchIntent.updateMany({
    where: {
      documentId: params.documentId,
      documentVersion: params.documentVersion,
      deliveryStage: 'processing',
      leaseToken: params.leaseToken,
    },
    data: {
      deliveryStage: 'ready',
      completedAt: now,
      leaseToken: null,
      leaseExpiresAt: null,
      nextRetryAt: null,
      lastError: null,
      isFatal: false,
    },
  });

  return { updated: updatedRes.count > 0 };
}

/**
 * 扫描需要补投或恢复执行的投递意图：
 * 1. deliveryStage === 'received'（入队确认丢失或队列曾不可用）
 * 2. deliveryStage === 'queued' 且 nextRetryAt <= now（指数退避已到期）
 * 3. deliveryStage === 'processing' 且 leaseExpiresAt <= now（执行者崩溃或租约过期）
 * 严格排除致命失败、已就绪及关联文档已软删除的记录。
 */
export async function listRecoverableDispatchIntents(
  params?: {
    limit?: number;
    now?: Date;
  },
  db: PrismaLike = prisma
): Promise<DispatchIntentWithDocument[]> {
  const now = params?.now ?? new Date();
  const limit = params?.limit ?? 50;

  return db.documentDispatchIntent.findMany({
    where: {
      isFatal: false,
      document: {
        deletedAt: null,
        knowledgeBase: {
          status: 'active',
        },
      },
      OR: [
        { deliveryStage: 'received' },
        {
          deliveryStage: 'queued',
          nextRetryAt: { not: null, lte: now },
        },
        {
          deliveryStage: 'processing',
          leaseExpiresAt: { not: null, lte: now },
        },
      ],
    },
    include: {
      document: true,
    },
    orderBy: [{ createdAt: 'asc' }],
    take: limit,
  });
}
