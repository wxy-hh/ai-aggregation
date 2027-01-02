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

const DEFAULT_DISPATCH_LEASE_MS = 120_000;
const DEFAULT_DISPATCH_MAX_ATTEMPTS = 3;
const DEFAULT_DISPATCH_BASE_RETRY_MS = 2_000;
const DEFAULT_DISPATCH_MAX_RETRY_MS = 60_000;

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

export interface MarkExhaustedDispatchIntentResult {
  markedFailed: boolean;
  intent: DocumentDispatchIntent | null;
}

/** 重投次数耗尽且租约过期时的默认中文失败原因（非文件格式致命错误，isFatal 保持 false） */
const EXHAUSTED_DISPATCH_ERROR_MESSAGE =
  '索引任务多次执行超时或未完成，已达到最大重试次数，请重新上传文档';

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
async function findDispatchIntentByDocumentVersion(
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
      ],
    },
    data: {
      deliveryStage: 'queued',
      dispatchedAt: now,
      leaseToken: null,
      leaseExpiresAt: null,
    },
  });

  // processing 过期分支限制 attemptCount < maxAttempts，防止达上限记录被刷成 queued 绕过领取拦截；
  // processing 期间 attemptCount 不会被合法执行路径递增，故以标量上界写入 Prisma updateMany 条件实现原子比较
  const current = await findDispatchIntentByDocumentVersion(
    { documentId: params.documentId, documentVersion: params.documentVersion },
    db
  );
  let expiredProcessingCount = 0;
  if (
    current &&
    current.deliveryStage === 'processing' &&
    current.leaseExpiresAt !== null &&
    current.leaseExpiresAt.getTime() <= now.getTime() &&
    current.attemptCount < current.maxAttempts
  ) {
    const res = await db.documentDispatchIntent.updateMany({
      where: {
        id: current.id,
        isFatal: false,
        deliveryStage: 'processing',
        leaseExpiresAt: { not: null, lte: now },
        attemptCount: { lt: current.maxAttempts },
      },
      data: {
        deliveryStage: 'queued',
        dispatchedAt: now,
        leaseToken: null,
        leaseExpiresAt: null,
      },
    });
    expiredProcessingCount = res.count;
  }

  const intent = await findDispatchIntentByDocumentVersion(
    {
      documentId: params.documentId,
      documentVersion: params.documentVersion,
    },
    db
  );

  return {
    updated: updatedRes.count + expiredProcessingCount > 0,
    intent,
  };
}

/**
 * 判定意图是否为已耗尽次数的过期 processing 记录
 */
function isExpiredOverLimitIntent(
  intent: Pick<DocumentDispatchIntent, 'deliveryStage' | 'leaseExpiresAt' | 'attemptCount' | 'maxAttempts'>,
  now: Date
): boolean {
  return (
    intent.deliveryStage === 'processing' &&
    intent.leaseExpiresAt !== null &&
    intent.leaseExpiresAt.getTime() <= now.getTime() &&
    intent.attemptCount >= intent.maxAttempts
  );
}

/**
 * 在事务内对已达次数上限且租约过期的 processing 意图落失败状态并同步版本/文档主表。
 * 通过 SELECT ... FOR UPDATE 锁定意图行后核对条件，保证并发领取/收尾只有一个事务写入。
 */
async function failExhaustedDispatchIntentInTransaction(
  tx: Prisma.TransactionClient,
  documentId: string,
  documentVersion: number,
  now: Date,
  reason: string
): Promise<MarkExhaustedDispatchIntentResult> {
  const lockedRows = await tx.$queryRaw<
    Array<{
      id: string;
      delivery_stage: string;
      lease_expires_at: Date | null;
      attempt_count: number;
      max_attempts: number;
    }>
  >`
    SELECT "id", "delivery_stage", "lease_expires_at", "attempt_count", "max_attempts"
    FROM "document_dispatch_intents"
    WHERE "document_id" = ${documentId}
      AND "document_version" = ${documentVersion}
    FOR UPDATE;
  `;
  const locked = lockedRows[0];
  if (!locked || locked.delivery_stage !== 'processing') {
    const current = await tx.documentDispatchIntent.findUnique({
      where: { documentId_documentVersion: { documentId, documentVersion } },
    });
    return { markedFailed: false, intent: current };
  }

  const leaseExpired =
    locked.lease_expires_at !== null && locked.lease_expires_at.getTime() <= now.getTime();
  if (!leaseExpired || locked.attempt_count < locked.max_attempts) {
    const current = await tx.documentDispatchIntent.findUnique({
      where: { id: locked.id },
    });
    return { markedFailed: false, intent: current };
  }

  const updatedIntent = await tx.documentDispatchIntent.update({
    where: { id: locked.id },
    data: {
      deliveryStage: 'failed',
      lastError: reason,
      leaseToken: null,
      leaseExpiresAt: null,
      nextRetryAt: null,
      completedAt: now,
      isFatal: false,
    },
  });

  // 同步文档版本失败状态，但绝不覆盖已 ready / superseded 终态
  await tx.documentVersion.updateMany({
    where: {
      documentId,
      version: documentVersion,
      status: { notIn: ['ready', 'superseded'] },
    },
    data: {
      status: 'failed',
      errorMessage: reason,
    },
  });

  // 锁定文档主表：仅在未删除、任务等于最新提交版本且无旧版 serving_version 提供服务时才把主表置 failed
  const lockedDocs = await tx.$queryRaw<
    Array<{ version: number; serving_version: number | null; deleted_at: Date | null }>
  >`
    SELECT "version", "serving_version", "deleted_at"
    FROM "documents"
    WHERE "id" = ${documentId}
    FOR UPDATE;
  `;
  const lockedDoc = lockedDocs[0];
  if (
    lockedDoc &&
    lockedDoc.deleted_at === null &&
    lockedDoc.version === documentVersion &&
    lockedDoc.serving_version === null
  ) {
    await tx.document.update({
      where: { id: documentId },
      data: {
        status: 'failed',
        errorMessage: reason,
      },
    });
  }

  return { markedFailed: true, intent: updatedIntent };
}

/**
 * 事务外/可组合调用的耗尽失败收尾入口。
 * 仅当意图仍处于 processing 且租约已过期且 attemptCount >= maxAttempts 时才独立事务落失败；
 * 已 ready 或已 failed、或尚未过期/未达上限时一律不写库，返回 markedFailed: false。
 */
export async function markExhaustedDispatchIntentIfNeeded(
  params: {
    documentId: string;
    documentVersion: number;
    now?: Date;
    reason?: string;
  },
  db: PrismaLike = prisma
): Promise<MarkExhaustedDispatchIntentResult> {
  const now = params.now ?? new Date();
  const reason = params.reason ?? EXHAUSTED_DISPATCH_ERROR_MESSAGE;

  // 若传入的已是事务客户端（无 $transaction 方法），直接复用当前事务，避免嵌套开启事务报错
  const maybePrisma = db as typeof prisma;
  if (typeof maybePrisma.$transaction === 'function') {
    return maybePrisma.$transaction((tx) =>
      failExhaustedDispatchIntentInTransaction(
        tx,
        params.documentId,
        params.documentVersion,
        now,
        reason
      )
    );
  }
  return failExhaustedDispatchIntentInTransaction(
    db as Prisma.TransactionClient,
    params.documentId,
    params.documentVersion,
    now,
    reason
  );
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

  // processing 租约已过期且已达 maxAttempts：不再递增领取，直接落耗尽失败并返回 exhausted_failed
  if (isExpiredOverLimitIntent(existing, now)) {
    const exhaustedRes = await markExhaustedDispatchIntentIfNeeded(
      { documentId: params.documentId, documentVersion: params.documentVersion, now },
      db
    );
    const latest =
      exhaustedRes.intent ??
      (await findDispatchIntentByDocumentVersion(
        { documentId: params.documentId, documentVersion: params.documentVersion },
        db
      ));
    if (!latest) return { status: 'not_found' };
    if (latest.deliveryStage === 'ready') return { status: 'already_ready', intent: latest };
    if (latest.deliveryStage === 'failed') return { status: 'exhausted_failed', intent: latest };
    return { status: 'busy', intent: latest };
  }

  const claimed = await db.documentDispatchIntent.updateMany({
    where: {
      id: existing.id,
      isFatal: false,
      // 原子排除已达上限记录（maxAttempts 为该行固定上限值，可作标量比较），防止并发领取同时超上限递增
      attemptCount: { lt: existing.maxAttempts },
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
    // 并发下另一条领取恰好耗尽到上限导致本次 updateMany 未命中：补做事务外耗尽收尾
    if (isExpiredOverLimitIntent(latest, now)) {
      const exhaustedRes = await markExhaustedDispatchIntentIfNeeded(
        { documentId: params.documentId, documentVersion: params.documentVersion, now },
        db
      );
      if (exhaustedRes.markedFailed && exhaustedRes.intent) {
        return { status: 'exhausted_failed', intent: exhaustedRes.intent };
      }
      const afterRes = await findDispatchIntentByDocumentVersion(
        { documentId: params.documentId, documentVersion: params.documentVersion },
        db
      );
      if (afterRes?.deliveryStage === 'failed') {
        return { status: 'exhausted_failed', intent: afterRes };
      }
    }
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
 * 在租约有效期内顺延执行权期限。
 * 仅当阶段为 processing、leaseToken 匹配且当前 leaseExpiresAt > now 时顺延至 now + leaseMs；
 * 已过期租约禁止通过续期复活。
 */
export async function renewDispatchLease(
  params: {
    documentId: string;
    documentVersion: number;
    leaseToken: string;
    leaseMs?: number;
    now?: Date;
  },
  db: PrismaLike = prisma
): Promise<{ renewed: boolean; leaseExpiresAt?: Date }> {
  const now = params.now ?? new Date();
  const leaseMs = params.leaseMs ?? DEFAULT_DISPATCH_LEASE_MS;
  const nextLeaseExpiresAt = new Date(now.getTime() + leaseMs);

  const updatedRes = await db.documentDispatchIntent.updateMany({
    where: {
      documentId: params.documentId,
      documentVersion: params.documentVersion,
      deliveryStage: 'processing',
      leaseToken: params.leaseToken,
      leaseExpiresAt: { gt: now },
    },
    data: {
      leaseExpiresAt: nextLeaseExpiresAt,
    },
  });

  if (updatedRes.count === 0) {
    return { renewed: false };
  }

  return { renewed: true, leaseExpiresAt: nextLeaseExpiresAt };
}

/**
 * 在发布完成时原子核对 leaseToken 与租约有效期并推进投递意图为 ready。
 * 过期或租约期限为空时即使 leaseToken 匹配也返回 updated=false，且不做隐式失败标记。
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
      leaseExpiresAt: { gt: now },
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

  // 1. 先收尾“最后一次执行期间进程崩溃”遗留的已达次数上限过期任务（审查 F1 修复）：
  //    这些任务不会再被领取也不会重投，若不主动落失败会永远卡在 processing。
  //    维护定时器每 30s 调用本函数，由这里驱动周期收尾（单批限量 50 条，避免长事务）。
  const exhaustedRows = await db.$queryRaw<
    Array<{ document_id: string; document_version: number }>
  >`
    SELECT intent."document_id", intent."document_version"
    FROM "document_dispatch_intents" AS intent
    WHERE intent."delivery_stage" = 'processing'
      AND intent."lease_expires_at" IS NOT NULL
      AND intent."lease_expires_at" <= ${now}
      AND intent."attempt_count" >= intent."max_attempts"
      AND intent."is_fatal" = false
    ORDER BY intent."lease_expires_at" ASC
    LIMIT 50
  `;
  for (const row of exhaustedRows) {
    try {
      await markExhaustedDispatchIntentIfNeeded(
        { documentId: row.document_id, documentVersion: row.document_version, now },
        db
      );
    } catch (error) {
      console.warn('[dispatch-store] 收尾已达上限的过期投递意图失败，留待下轮重试:', error);
    }
  }

  // 2. 单次 Prisma findMany 在同一数据库快照内完成状态、时间与活跃关系过滤（避免两步查询间并发删文档导致关联为 null）；
  //    列间比较 attemptCount < maxAttempts 在结果侧用 JS 过滤，不依赖 SQL 时间强转，也不对候选先截断 LIMIT（避免饥饿）。
  const candidates = await db.documentDispatchIntent.findMany({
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
  });

  return candidates
    .filter((item) => item.attemptCount < item.maxAttempts)
    .slice(0, limit);
}
