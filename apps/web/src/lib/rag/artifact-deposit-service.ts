/**
 * 对话产物回写知识库服务模块 (AGENT-KB-LOOP / ADR-0034 / ADR-0108)
 *
 * 核心机制：
 * 1. 确定性指纹与幂等意图：按 (userId, knowledgeBaseId, 'web_artifact', operationKey) 唯一识别重试，
 *    内容指纹不同直接抛出冲突异常，绝不覆盖首次保存结果；
 * 2. 锁内有效容量核算：事务内锁定目标库行，校验归属与活跃态，仅统计已发布有效文档与有效切片，
 *    另设在途未发布保护上限防止无界堆积；
 * 3. 执行权与中断恢复：向量化与上传前领取租约 leaseToken，对象键按写入尝试隔离，
 *    失败记录真实进度并回收本次未发布孤儿对象，绝不将未就绪文档置为 ready；
 * 4. 原子发布：经 replaceDocumentChunksInTransaction 同步写入切片、DocumentVersion(ready)、
 *    Document.servingVersion 与投递意图完成态。
 */

import {
  DEPOSIT_VERIFICATION_LABELS,
  acquireKnowledgeDepositExecution,
  claimDispatchExecution,
  completeKnowledgeDepositIntent,
  computeArtifactDepositContentHash,
  countActiveServingChunksByUser,
  createDispatchIntentInTransaction,
  createDocumentVersionInTransaction,
  DispatchLeaseLostError,
  DocumentUnavailableError,
  failKnowledgeDepositIntent,
  findDispatchIntentByRequestKey,
  prisma,
  recordDispatchFailure,
  replaceDocumentChunksInTransaction,
  type DispatchIntentWithDocument,
  type Document,
  type ExistingDepositItem,
  type Prisma,
} from '@repo/db';
import { createStorageProvider, type StorageProvider } from '@repo/storage';
import { embedTexts, segmentForIndex } from '@repo/text';
import {
  buildArtifactStorageKey,
  estimateTokenCount,
  RAG_CAPACITY_ERROR_MESSAGES,
  RAG_CAPACITY_LIMITS,
  type DepositArtifactInput,
  type DepositProvenanceInput,
  type DepositVerificationStatus,
} from '@repo/shared';

import { randomUUID } from 'node:crypto';

const ARTIFACT_DEPOSIT_CHANNEL = 'web_artifact' as const;
const MAX_PENDING_ARTIFACTS_PER_KB = 20 as const;

export interface ArtifactChunkSlice {
  chunkIndex: number;
  content: string;
  contentSegmented: string;
  headingPath: string | null;
  tokenCount: number;
}

/**
 * 目标知识库不存在或无权访问错误（HTTP 404）。
 */
export class ArtifactTargetNotFoundError extends Error {
  constructor(message = '知识库不存在') {
    super(message);
    this.name = 'ArtifactTargetNotFoundError';
  }
}

/**
 * 目标知识库已归档或关联文档已删除等不可用错误（HTTP 409）。
 */
export class ArtifactTargetUnavailableError extends Error {
  constructor(message = '目标知识库或文档当前不可用') {
    super(message);
    this.name = 'ArtifactTargetUnavailableError';
  }
}

/**
 * 同一产物版本内容变更冲突或并发争写/失租冲突错误（HTTP 409）。
 */
export class ArtifactDepositConflictError extends Error {
  constructor(
    message = '当前产物版本发生内容冲突或执行权变更，请刷新后重试',
    public readonly code: string = 'DEPOSIT_CONTENT_CONFLICT'
  ) {
    super(message);
    this.name = 'ArtifactDepositConflictError';
  }
}

/**
 * 中断/未完成/已停止回答缺少额外完整性确认错误（HTTP 400）。
 */
export class ArtifactDepositCompletenessRequiredError extends Error {
  constructor(message = '该回答未完整交付或已停止，请补充确认最终答案完整后再保存启用') {
    super(message);
    this.name = 'ArtifactDepositCompletenessRequiredError';
  }
}

/**
 * 同来源已存在已保存产物且未明确选择另存错误（HTTP 409）。
 */
export class ArtifactDepositAlreadyExistsError extends Error {
  constructor(
    message = '该来源内容已保存到目标知识库，如需独立副本请明确选择另存',
    public readonly existingItems: ExistingDepositItem[] = []
  ) {
    super(message);
    this.name = 'ArtifactDepositAlreadyExistsError';
  }
}

/**
 * 知识库有效文档配额、在途未发布保护上限或用户有效切片上限超限错误（HTTP 429）。
 */
export class ArtifactCapacityExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArtifactCapacityExceededError';
  }
}

export type ArtifactDeliveryStage =
  | 'received'
  | 'queued'
  | 'processing'
  | 'ready'
  | 'failed'
  | 'revoked';

export interface ArtifactDepositIntentSummary {
  id: string;
  operationKey: string;
  status: 'saved' | 'processing' | 'revoked';
  verificationStatus: DepositVerificationStatus;
  verificationLabel: string;
  deduplicated?: boolean;
  inProgress?: boolean;
  revoked?: boolean;
  initialVersion?: number;
  initialEditRevision?: number;
  targetDocumentId?: string | null;
  knowledgeBaseId?: string;
}

export interface DepositArtifactResult {
  document: Document | null;
  chunkCount: number;
  deliveryStage: ArtifactDeliveryStage;
  searchable: boolean;
  deduplicated: boolean;
  inProgress: boolean;
  revoked?: boolean;
  servingVersion: number | null;
  depositIntent: ArtifactDepositIntentSummary;
}

/**
 * 内存轻量 Markdown / 文本切块器
 * 保持标题层级栈并按段落切片（目标大小 ~500 字符，最大 800 字符）
 */
export function splitArtifactMarkdown(
  content: string,
  targetChunkSize = 500,
  maxChunkSize = 800
): Array<{ chunkIndex: number; content: string; headingPath: string | null; tokenCount: number }> {
  const normalized = content.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const lines = normalized.split('\n');
  const rawSections: Array<{ headingPath: string | null; text: string }> = [];

  const headingStack: Array<{ level: number; text: string }> = [];
  let currentBuffer: string[] = [];

  const getCurrentHeadingPath = (): string | null => {
    return headingStack.length > 0 ? headingStack.map((h) => h.text).join(' > ') : null;
  };

  const flushBuffer = () => {
    const text = currentBuffer.join('\n').trim();
    if (text) {
      rawSections.push({
        headingPath: getCurrentHeadingPath(),
        text,
      });
    }
    currentBuffer = [];
  };

  for (const line of lines) {
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      flushBuffer();
      const level = headingMatch[1].length;
      const text = headingMatch[2].trim();

      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      headingStack.push({ level, text });
      currentBuffer.push(line);
    } else {
      currentBuffer.push(line);
    }
  }
  flushBuffer();

  // 若无标题，兜底作为无标题单段
  if (rawSections.length === 0) {
    rawSections.push({ headingPath: null, text: normalized });
  }

  // 二次分块：对于超过 targetChunkSize 的段落按空行（段落）进一步切开
  const finalChunks: Array<{
    chunkIndex: number;
    content: string;
    headingPath: string | null;
    tokenCount: number;
  }> = [];

  let chunkIndex = 0;

  for (const section of rawSections) {
    if (section.text.length <= targetChunkSize) {
      finalChunks.push({
        chunkIndex: chunkIndex++,
        content: section.text,
        headingPath: section.headingPath,
        tokenCount: estimateTokenCount(section.text),
      });
      continue;
    }

    // 按段落切分
    const paragraphs = section.text.split(/\n\s*\n/);
    let accum = '';

    for (const p of paragraphs) {
      const trimmed = p.trim();
      if (!trimmed) continue;

      if (!accum) {
        accum = trimmed;
      } else if (accum.length + trimmed.length + 2 <= targetChunkSize) {
        accum += '\n\n' + trimmed;
      } else {
        finalChunks.push({
          chunkIndex: chunkIndex++,
          content: accum,
          headingPath: section.headingPath,
          tokenCount: estimateTokenCount(accum),
        });
        accum = trimmed;
      }

      // 如果单段本身超长（大于 maxChunkSize），硬切块
      while (accum.length > maxChunkSize) {
        const slice = accum.slice(0, maxChunkSize);
        finalChunks.push({
          chunkIndex: chunkIndex++,
          content: slice,
          headingPath: section.headingPath,
          tokenCount: estimateTokenCount(slice),
        });
        accum = accum.slice(maxChunkSize).trim();
      }
    }

    if (accum.trim()) {
      finalChunks.push({
        chunkIndex: chunkIndex++,
        content: accum.trim(),
        headingPath: section.headingPath,
        tokenCount: estimateTokenCount(accum.trim()),
      });
    }
  }

  if (finalChunks.length === 0 && normalized) {
    finalChunks.push({
      chunkIndex: 0,
      content: normalized.slice(0, maxChunkSize),
      headingPath: null,
      tokenCount: estimateTokenCount(normalized.slice(0, maxChunkSize)),
    });
  }

  return finalChunks;
}

export interface DepositArtifactServiceParams {
  userId: string;
  knowledgeBaseId: string;
  input: DepositArtifactInput;
  embedTextsFn?: typeof embedTexts;
  segmentFn?: typeof segmentForIndex;
  storage?: StorageProvider;
  leaseMs?: number;
  nowFn?: () => Date;
}

function resolveArtifactOperationKey(input: DepositArtifactInput): string {
  return (
    input.operationKey?.trim() ||
    input.requestId?.trim() ||
    `artifact:${input.artifactId}:v${input.artifactVersion ?? 1}` // qa-mutate-ignore: artifactVersion 由 schema 保证为正整数或 undefined，?? 与 || 等价
  );
}

function getVerificationLabel(status: string): string {
  if (status === 'verified') return DEPOSIT_VERIFICATION_LABELS.verified;
  if (status === 'verification_failed') return DEPOSIT_VERIFICATION_LABELS.verification_failed;
  return DEPOSIT_VERIFICATION_LABELS.pending_verification;
}

function isUniqueConstraintError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { code?: string }).code === 'P2002'); // qa-mutate-ignore: 第 692 行已前置查重，此分支仅在极端并发事务竞态时触发
}

function buildArtifactMetadata(input: DepositArtifactInput, depositedAtIso: string) {
  return {
    sourceType: 'chat_artifact',
    sourceSessionId: input.sourceSessionId || null,
    sourceMessageId: input.sourceMessageId || null,
    sourceArtifactId: input.artifactId,
    artifactVersion: input.artifactVersion ?? 1, // qa-mutate-ignore: artifactVersion 由 schema 保证为正整数或 undefined，?? 与 || 等价
    depositedAt: depositedAtIso,
    artifactType: input.type,
    ...(input.provenance ? { provenance: input.provenance } : {}),
  };
}

/**
 * 校验产物携带的来源知识库/文档归属与活跃态。
 */
async function validateArtifactProvenance(
  userId: string,
  provenance?: DepositProvenanceInput
): Promise<void> {
  if (!provenance || (!provenance.sourceKnowledgeBaseId && !provenance.sourceDocumentId)) { // qa-mutate-ignore: 仅携带单一来源标识时需继续校验归属与活跃态
    return;
  }
  if (provenance.sourceKnowledgeBaseId) {
    const srcKb = await prisma.knowledgeBase.findUnique({
      where: { id: provenance.sourceKnowledgeBaseId },
      select: { id: true, userId: true, status: true }, // qa-mutate-ignore: 数据库查询字段投影，单测已通过 mock 校验归属
    });
    if (!srcKb || srcKb.userId !== userId) {
      throw new ArtifactTargetNotFoundError('来源知识库不存在或无权访问');
    }
    if (srcKb.status !== 'active') {
      throw new ArtifactTargetUnavailableError('来源知识库已归档或不可用，无法绑定该来源保存');
    }
  }
  if (provenance.sourceDocumentId) {
    const srcDoc = await prisma.document.findUnique({
      where: { id: provenance.sourceDocumentId },
      select: {
        id: true,
        userId: true,
        knowledgeBaseId: true,
        deletedAt: true,
        knowledgeBase: { select: { status: true } },
      },
    });
    if (!srcDoc || srcDoc.userId !== userId) {
      throw new ArtifactTargetNotFoundError('来源文档不存在或无权访问');
    }
    if (srcDoc.deletedAt !== null || srcDoc.knowledgeBase.status !== 'active') {
      throw new ArtifactTargetUnavailableError('来源文档已删除或所属知识库已归档，无法绑定该来源保存');
    }
    if (
      provenance.sourceKnowledgeBaseId &&
      provenance.sourceKnowledgeBaseId !== srcDoc.knowledgeBaseId
    ) {
      throw new ArtifactTargetUnavailableError('来源文档与来源知识库归属不匹配');
    }
  }
}

async function cleanupUnpublishedObject(storage: StorageProvider | null, key: string | null) {
  if (!storage || !key || typeof storage.delete !== 'function') return;
  try {
    await storage.delete(key);
  } catch (err) {
    console.warn('[depositArtifact] 清理未发布临时对象失败:', { key, err });
  }
}

async function ensureActiveKnowledgeBase(userId: string, knowledgeBaseId: string) {
  const kb = await prisma.knowledgeBase.findUnique({
    where: { id: knowledgeBaseId },
    select: { id: true, userId: true, status: true },
  });
  if (!kb || kb.userId !== userId) {
    throw new ArtifactTargetNotFoundError('知识库不存在');
  }
  if (kb.status !== 'active') {
    throw new ArtifactTargetUnavailableError('该知识库已归档或不可用，暂停保存产物');
  }
}

function buildReadyResult(
  doc: Document,
  deduplicated: boolean,
  depositIntent: ArtifactDepositIntentSummary
): DepositArtifactResult {
  return {
    document: doc,
    chunkCount: doc.servingChunkCount || doc.chunkCount,
    deliveryStage: 'ready',
    searchable: true,
    deduplicated,
    inProgress: false,
    servingVersion: doc.servingVersion,
    depositIntent,
  };
}

function buildInProgressResult(
  doc: Document | null,
  depositIntent: ArtifactDepositIntentSummary
): DepositArtifactResult {
  return {
    document: doc,
    chunkCount: 0,
    deliveryStage: 'processing',
    searchable: false,
    deduplicated: true,
    inProgress: true,
    servingVersion: doc?.servingVersion ?? null,
    depositIntent,
  };
}

/** 并发碰撞 in_progress 时短暂回查关联文档 ID，确保并发调用方返回同一份文档身份 */
async function waitForTargetDocumentId(intentId: string): Promise<string | null> {
  for (let i = 0; i < 10; i++) {
    const latest = await prisma.knowledgeDepositIntent.findUnique({
      where: { id: intentId },
      select: { targetDocumentId: true, status: true },
    });
    if (latest?.targetDocumentId) return latest.targetDocumentId;
    if (!latest || latest.status !== 'processing') return null;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return null;
}

function buildFatalArtifactError(message: string): Error {
  const err = new Error(message);
  (err as { isFatal?: boolean }).isFatal = true;
  return err;
}

/**
 * 产物同步切块向量化入库核心服务（含确认入库防重意图、中断恢复、并发控制与双版本原子发布）。
 */
export async function depositArtifactToKnowledgeBase(
  params: DepositArtifactServiceParams
): Promise<DepositArtifactResult> {
  const {
    userId,
    knowledgeBaseId,
    input,
    embedTextsFn = embedTexts,
    segmentFn = segmentForIndex,
    leaseMs,
    nowFn = () => new Date(),
  } = params;

  const contentHash = computeArtifactDepositContentHash(input);
  const operationKey = resolveArtifactOperationKey(input);
  const now = nowFn();

  // 0. 若携带来源归属，先校验来源知识库/文档归属与活跃态
  await validateArtifactProvenance(userId, input.provenance);

  // 1. 先在事务锁内领取确认入库唯一执行权（含中断确认、同键幂等/冲突/撤销、同来源提示与 save_as_new）
  const acquired = await acquireKnowledgeDepositExecution({
    userId,
    knowledgeBaseId,
    assetKind: 'artifact',
    operationKey,
    contentHash,
    sourceSessionId: input.sourceSessionId ?? null,
    sourceMessageId: input.sourceMessageId ?? null,
    sourceArtifactId: input.artifactId,
    sourceArtifactVersion: input.artifactVersion ?? 1,
    sourceDeliveryState: input.sourceDeliveryState ?? 'complete',
    completenessConfirmed: input.completenessConfirmed === true,
    saveMode: input.saveMode ?? 'default',
    provenanceSnapshot: input.provenance ?? null,
    leaseMs,
    now,
  });

  if (acquired.status === 'target_not_found') {
    throw new ArtifactTargetNotFoundError('知识库不存在');
  }
  if (acquired.status === 'target_unavailable') {
    throw new ArtifactTargetUnavailableError(acquired.reason);
  }
  if (acquired.status === 'completeness_confirmation_required') {
    throw new ArtifactDepositCompletenessRequiredError(acquired.reason);
  }
  if (acquired.status === 'content_conflict') {
    throw new ArtifactDepositConflictError(
      '该产物版本已保存且内容不同，无法覆盖首次保存结果，请升版或另存',
      'DEPOSIT_CONTENT_CONFLICT'
    );
  }
  if (acquired.status === 'existing_found') {
    throw new ArtifactDepositAlreadyExistsError(
      '该来源产物已保存到目标知识库，如需独立副本请明确选择另存',
      acquired.existingItems
    );
  }
  if (acquired.status === 'revoked') {
    return {
      document: null,
      chunkCount: 0,
      deliveryStage: 'revoked',
      searchable: false,
      deduplicated: true,
      inProgress: false,
      revoked: true,
      servingVersion: null,
      depositIntent: {
        id: acquired.intent.id,
        operationKey: acquired.intent.operationKey,
        status: 'revoked',
        revoked: true,
        verificationStatus: 'pending_verification',
        verificationLabel: DEPOSIT_VERIFICATION_LABELS.revoked,
      },
    };
  }
  if (acquired.status === 'in_progress') {
    const resolvedDocId =
      acquired.intent.targetDocumentId ?? (await waitForTargetDocumentId(acquired.intent.id));
    const doc = resolvedDocId
      ? await prisma.document.findUnique({ where: { id: resolvedDocId } })
      : null;
    return buildInProgressResult(doc, {
      id: acquired.intent.id,
      operationKey: acquired.intent.operationKey,
      status: 'processing',
      verificationStatus: 'pending_verification',
      verificationLabel: DEPOSIT_VERIFICATION_LABELS.processing,
      inProgress: true,
    });
  }
  if (acquired.status === 'already_saved') {
    const existingDoc = acquired.intent.targetDocumentId
      ? await prisma.document.findUnique({ where: { id: acquired.intent.targetDocumentId } })
      : null;
    if (!existingDoc || existingDoc.deletedAt !== null) {
      throw new ArtifactTargetUnavailableError('原保存文档已删除，无法继续原操作');
    }
    return buildReadyResult(existingDoc, true, {
      id: acquired.intent.id,
      operationKey: acquired.intent.operationKey,
      status: 'saved',
      verificationStatus: acquired.intent.verificationStatus as DepositVerificationStatus,
      verificationLabel: getVerificationLabel(acquired.intent.verificationStatus),
      deduplicated: true,
      inProgress: false,
      initialVersion: acquired.intent.initialVersion,
      initialEditRevision: acquired.intent.initialEditRevision,
      targetDocumentId: existingDoc.id,
      knowledgeBaseId: acquired.intent.knowledgeBaseId,
    });
  }

  const depositIntentId = acquired.intent.id;
  const depositLeaseToken = acquired.leaseToken;

  const finalizeSavedIntent = async (doc: Document, version: number, deduplicated: boolean) => {
    const completed = await completeKnowledgeDepositIntent({
      intentId: depositIntentId,
      leaseToken: depositLeaseToken,
      targetDocumentId: doc.id,
      initialVersion: version,
      initialEditRevision: doc.editRevision,
    });
    if (!completed.updated || !completed.intent) {
      throw new ArtifactDepositConflictError('保存完成时执行权已失效，请刷新后确认条目状态');
    }
    return {
      id: completed.intent.id,
      operationKey: completed.intent.operationKey,
      status: 'saved' as const,
      verificationStatus: 'pending_verification' as DepositVerificationStatus,
      verificationLabel: DEPOSIT_VERIFICATION_LABELS.pending_verification,
      deduplicated,
      inProgress: false,
      initialVersion: completed.intent.initialVersion,
      initialEditRevision: completed.intent.initialEditRevision,
      targetDocumentId: doc.id,
      knowledgeBaseId: completed.intent.knowledgeBaseId,
    };
  };

  // 辅助：解析已存在的同操作身份投递意图（幂等复用、冲突拒绝、进行中透出或继续恢复）
  const evaluateExistingIntent = async (
    existing: DispatchIntentWithDocument
  ): Promise<{ returnResult: DepositArtifactResult } | { resumeDocId: string; resumeVersion: number }> => {
    if (existing.contentHash !== contentHash) {
      throw new ArtifactDepositConflictError(
        '该产物版本已保存且内容不同，无法覆盖首次保存结果，请升版或另存'
      );
    }

    if (existing.document.deletedAt !== null) {
      throw new ArtifactTargetUnavailableError('原保存文档已删除，无法继续原操作');
    }

    if (existing.deliveryStage === 'ready' && existing.document.servingVersion !== null) {
      const intentSummary = await finalizeSavedIntent(
        existing.document,
        existing.document.servingVersion,
        true
      );
      return { returnResult: buildReadyResult(existing.document, true, intentSummary) };
    }

    if (
      existing.deliveryStage === 'processing' &&
      existing.leaseExpiresAt &&
      existing.leaseExpiresAt.getTime() > now.getTime()
    ) {
      // 释放本次刚领取的入库意图租约，避免阻断后续在对方释放后的重试接管
      await failKnowledgeDepositIntent({
        intentId: depositIntentId,
        leaseToken: depositLeaseToken,
        errorMessage: '已有其他执行者正在处理该产物',
      }).catch(() => undefined);
      return {
        returnResult: buildInProgressResult(existing.document, {
          id: depositIntentId,
          operationKey,
          status: 'processing',
          verificationStatus: 'pending_verification',
          verificationLabel: DEPOSIT_VERIFICATION_LABELS.processing,
          inProgress: true,
        }),
      };
    }

    // 校验目标库仍活跃后允许继续恢复
    await ensureActiveKnowledgeBase(userId, knowledgeBaseId);

    // 对于非致命且未耗尽的可重试 failed 状态，先原子回退为 queued 以便重新领取租约
    if (
      existing.deliveryStage === 'failed' &&
      !existing.isFatal &&
      existing.attemptCount < existing.maxAttempts
    ) {
      await prisma.documentDispatchIntent.updateMany({
        where: {
          id: existing.id,
          deliveryStage: 'failed',
          isFatal: false,
          attemptCount: { lt: existing.maxAttempts },
        },
        data: {
          deliveryStage: 'queued',
          nextRetryAt: null,
        },
      });
    }

    return {
      resumeDocId: existing.documentId,
      resumeVersion: existing.documentVersion,
    };
  };

  // 2. 按投递操作身份查重，兼容工单 13 已有 DocumentDispatchIntent 恢复链路
  let targetDocumentId: string;
  let targetVersion = 1;
  let deduplicated = false;
  let cachedChunks: ReturnType<typeof splitArtifactMarkdown> | null = null;

  try {
    const existingBefore = await findDispatchIntentByRequestKey({
      userId,
      knowledgeBaseId,
      channel: ARTIFACT_DEPOSIT_CHANNEL,
      requestId: operationKey,
    });

    if (existingBefore) {
      const decision = await evaluateExistingIntent(existingBefore);
      if ('returnResult' in decision) {
        return decision.returnResult;
      }
      targetDocumentId = decision.resumeDocId;
      targetVersion = decision.resumeVersion;
      deduplicated = true;
    } else {
      // 3. 纯内存切块预检，提前计算片数以便事务锁内精准校验用户有效切片容量
      cachedChunks = splitArtifactMarkdown(input.content);
      if (cachedChunks.length === 0) {
        throw buildFatalArtifactError('产物内容不能为空或无法切块');
      }

      const depositedAtIso = now.toISOString();
      const initialStorageKey = buildArtifactStorageKey({
        userId,
        timestamp: now.getTime(),
        randomToken: randomUUID().slice(0, 8),
      });

      // 4. 首次受理事务：锁目标库、核对有效容量、同事务写 Document + DocumentVersion + DocumentDispatchIntent
      try {
        const created = await prisma.$transaction(async (tx) => {
          const lockedKbs = await tx.$queryRaw<
            Array<{ id: string; user_id: string; status: string }>
          >`
            SELECT "id", "user_id", "status"
            FROM "knowledge_bases"
            WHERE "id" = ${knowledgeBaseId}
            FOR UPDATE;
          `;
          const lockedKb = lockedKbs[0];
          if (!lockedKb || lockedKb.user_id !== userId) {
            throw new ArtifactTargetNotFoundError('知识库不存在');
          }
          if (lockedKb.status !== 'active') {
            throw new ArtifactTargetUnavailableError('该知识库已归档或不可用，暂停保存产物');
          }

          // 单库有效文档数仅统计已发布 servingVersion 非空的未删除文档
          const activeDocCount = await tx.document.count({
            where: {
              knowledgeBaseId,
              deletedAt: null,
              servingVersion: { not: null },
            },
          });
          if (activeDocCount >= RAG_CAPACITY_LIMITS.maxDocumentsPerKnowledgeBase) {
            throw new ArtifactCapacityExceededError(RAG_CAPACITY_ERROR_MESSAGES.maxDocuments);
          }

          // 在途未发布文档保护上限，防止无界堆积
          const pendingDocCount = await tx.document.count({
            where: {
              knowledgeBaseId,
              deletedAt: null,
              servingVersion: null,
              status: { in: ['pending', 'processing'] },
            },
          });
          if (pendingDocCount >= MAX_PENDING_ARTIFACTS_PER_KB) {
            throw new ArtifactCapacityExceededError(
              '当前知识库有过多未完成的入库任务，请稍后重试'
            );
          }

          // 用户有效切片数仅统计未删除文档的 servingVersion
          const activeChunkCount = await countActiveServingChunksByUser(userId, tx);
          if (
            activeChunkCount >= RAG_CAPACITY_LIMITS.maxChunksPerUser ||
            activeChunkCount + cachedChunks!.length > RAG_CAPACITY_LIMITS.maxChunksPerUser
          ) {
            throw new ArtifactCapacityExceededError(RAG_CAPACITY_ERROR_MESSAGES.maxChunks);
          }

          const docMetadata = buildArtifactMetadata(input, depositedAtIso);
          const doc = await tx.document.create({
            data: {
              knowledgeBaseId,
              userId,
              name: input.title,
              storageKey: initialStorageKey,
              status: 'pending',
              version: 1,
              servingVersion: null,
              servingStorageKey: null,
              servingChunkCount: 0,
              chunkCount: 0,
              contentHash,
              sourceType: 'chat_artifact',
              tags: input.tags ?? [],
              metadata: docMetadata as unknown as Prisma.InputJsonValue,
            },
          });

          await createDocumentVersionInTransaction(tx, {
            documentId: doc.id,
            knowledgeBaseId,
            userId,
            version: 1,
            storageKey: initialStorageKey,
            contentHash,
            status: 'pending',
          });

          await createDispatchIntentInTransaction(tx, {
            userId,
            knowledgeBaseId,
            documentId: doc.id,
            documentVersion: 1,
            channel: ARTIFACT_DEPOSIT_CHANNEL,
            requestId: operationKey,
            contentHash,
          });

          await tx.knowledgeDepositIntent.updateMany({
            where: { id: depositIntentId, leaseToken: depositLeaseToken },
            data: { targetDocumentId: doc.id },
          });

          return doc;
        });

        targetDocumentId = created.id;
        targetVersion = 1;
      } catch (err) {
        if (!isUniqueConstraintError(err)) {
          throw err;
        }
        // 并发争写触发唯一键冲突：回查胜者意图按幂等/冲突规则响应
        const winner = await findDispatchIntentByRequestKey({
          userId,
          knowledgeBaseId,
          channel: ARTIFACT_DEPOSIT_CHANNEL,
          requestId: operationKey,
        });
        if (!winner) {
          throw new ArtifactDepositConflictError('并发写入冲突，请稍后重试');
        }
        const decision = await evaluateExistingIntent(winner);
        if ('returnResult' in decision) {
          return decision.returnResult;
        }
        targetDocumentId = decision.resumeDocId;
        targetVersion = decision.resumeVersion;
        deduplicated = true;
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await failKnowledgeDepositIntent({
      intentId: depositIntentId,
      leaseToken: depositLeaseToken,
      errorMessage: message,
    }).catch(() => undefined);
    throw err;
  }

  // 关联恢复路径上的文档 ID，确保并发观察者可查到同一文档
  await prisma.knowledgeDepositIntent.updateMany({
    where: { id: depositIntentId, leaseToken: depositLeaseToken, targetDocumentId: null },
    data: { targetDocumentId },
  });

  // 5. 向量化与上传前领取执行权租约
  const claim = await claimDispatchExecution({
    documentId: targetDocumentId,
    documentVersion: targetVersion,
    leaseMs,
    now: nowFn(),
  });

  if (claim.status === 'already_ready') {
    const readyDoc = await prisma.document.findUnique({ where: { id: targetDocumentId } });
    if (!readyDoc || readyDoc.deletedAt !== null) {
      await failKnowledgeDepositIntent({
        intentId: depositIntentId,
        leaseToken: depositLeaseToken,
        errorMessage: '原保存文档已删除',
      }).catch(() => undefined);
      throw new ArtifactTargetUnavailableError('原保存文档已删除');
    }
    const intentSummary = await finalizeSavedIntent(readyDoc, targetVersion, true);
    return buildReadyResult(readyDoc, true, intentSummary);
  }

  if (claim.status === 'busy') {
    const busyDoc = await prisma.document.findUnique({ where: { id: targetDocumentId } });
    if (!busyDoc || busyDoc.deletedAt !== null) {
      await failKnowledgeDepositIntent({
        intentId: depositIntentId,
        leaseToken: depositLeaseToken,
        errorMessage: '原保存文档已删除',
      }).catch(() => undefined);
      throw new ArtifactTargetUnavailableError('原保存文档已删除');
    }
    await failKnowledgeDepositIntent({
      intentId: depositIntentId,
      leaseToken: depositLeaseToken,
      errorMessage: '已有其他执行者正在处理该产物',
    }).catch(() => undefined);
    return buildInProgressResult(busyDoc, {
      id: depositIntentId,
      operationKey,
      status: 'processing',
      verificationStatus: 'pending_verification',
      verificationLabel: DEPOSIT_VERIFICATION_LABELS.processing,
      inProgress: true,
    });
  }

  if (claim.status === 'fatal_failed' || claim.status === 'exhausted_failed') {
    const msg = claim.intent.lastError || '产物入库已失败且不可继续自动重试';
    await failKnowledgeDepositIntent({
      intentId: depositIntentId,
      leaseToken: depositLeaseToken,
      errorMessage: msg,
    }).catch(() => undefined);
    throw buildFatalArtifactError(msg);
  }

  if (claim.status === 'not_found') {
    await failKnowledgeDepositIntent({
      intentId: depositIntentId,
      leaseToken: depositLeaseToken,
      errorMessage: '原保存文档或投递意图不存在',
    }).catch(() => undefined);
    throw new ArtifactTargetUnavailableError('原保存文档或投递意图不存在');
  }

  const { leaseToken } = claim;
  const attemptToken = `${claim.intent.attemptCount}-${randomUUID().slice(0, 8)}`;
  const attemptStorageKey = buildArtifactStorageKey({
    userId,
    timestamp: nowFn().getTime(),
    randomToken: attemptToken,
  });

  let storage: StorageProvider | null = null;
  let uploadedAttemptKey: string | null = null;

  try {
    // 6. 内存切块（若从已有中断记录恢复则重新切块）
    const rawChunks = cachedChunks ?? splitArtifactMarkdown(input.content);
    if (rawChunks.length === 0) {
      throw buildFatalArtifactError('产物内容不能为空或无法切块');
    }

    // 7. 按写入尝试隔离上传对象存储备份（失败时优雅降级由切片聚合）
    try {
      storage = params.storage ?? createStorageProvider();
      await storage.upload(attemptStorageKey, Buffer.from(input.content, 'utf-8'), 'text/markdown');
      uploadedAttemptKey = attemptStorageKey;
    } catch (storageErr) {
      console.warn('[depositArtifact] 对象存储上传备份警告 (已优雅降级由切片聚合):', storageErr);
    }

    // 8. 统一批量向量化与应用层分词（顺序保持，失败即中止且不置 ready）
    const embeddings = await embedTextsFn(
      rawChunks.map((chunk) => chunk.content),
      {
        feature: 'artifact-deposit',
        context: { userId, knowledgeBaseId, artifactId: input.artifactId },
      }
    );
    const preparedChunks = rawChunks.map((chunk, index) => ({
      ...chunk,
      embedding: embeddings[index],
      contentSegmented: segmentFn(chunk.content),
    }));

    const docMetadata = buildArtifactMetadata(input, nowFn().toISOString());
    const chunkInputs = preparedChunks.map((pc) => ({
      documentId: targetDocumentId,
      knowledgeBaseId,
      userId,
      documentVersion: targetVersion,
      chunkIndex: pc.chunkIndex,
      content: pc.content,
      contentSegmented: pc.contentSegmented,
      headingPath: pc.headingPath,
      tokenCount: pc.tokenCount,
      embedding: pc.embedding,
    }));

    // 9. 单事务原子发布切片、版本记录、servingVersion 与投递意图完成态
    const published = await replaceDocumentChunksInTransaction({
      documentId: targetDocumentId,
      version: targetVersion,
      storageKey: attemptStorageKey,
      chunks: chunkInputs,
      metadata: docMetadata,
      inheritance: {
        sourceType: 'chat_artifact',
        name: input.title,
        storageKey: attemptStorageKey,
        tags: input.tags ?? [],
        metadata: docMetadata,
      },
      leaseToken,
    });

    // 同步当前已发布版本的源资产键到主表 storageKey（严格限定 version/servingVersion，防止覆盖并发新版本）
    await prisma.document.updateMany({
      where: {
        id: targetDocumentId,
        version: targetVersion,
        servingVersion: targetVersion,
        servingStorageKey: attemptStorageKey,
      },
      data: {
        storageKey: attemptStorageKey,
      },
    });

    const refreshedDoc = await prisma.document.findUnique({ where: { id: targetDocumentId } });
    if (!refreshedDoc || refreshedDoc.deletedAt !== null) {
      throw new ArtifactTargetUnavailableError('发布完成时目标文档已不可用');
    }

    const intentSummary = await finalizeSavedIntent(refreshedDoc, targetVersion, deduplicated);

    return {
      document: refreshedDoc,
      chunkCount: published.chunkCount,
      deliveryStage: 'ready',
      searchable: true,
      deduplicated,
      inProgress: false,
      servingVersion: refreshedDoc.servingVersion,
      depositIntent: intentSummary,
    };
  } catch (err) {
    // 任一阶段失败立即回收本次未发布隔离对象，绝不污染既有有效版本
    await cleanupUnpublishedObject(storage, uploadedAttemptKey);

    const message = err instanceof Error ? err.message : String(err);
    await failKnowledgeDepositIntent({
      intentId: depositIntentId,
      leaseToken: depositLeaseToken,
      errorMessage: message,
    }).catch(() => undefined);

    if (err instanceof DispatchLeaseLostError) {
      throw new ArtifactDepositConflictError(err.message);
    }

    if (err instanceof DocumentUnavailableError) {
      await recordDispatchFailure({
        documentId: targetDocumentId,
        documentVersion: targetVersion,
        leaseToken,
        errorMessage: err.message,
        isFatal: true,
        now: nowFn(),
      }).catch(() => undefined);
      throw new ArtifactTargetUnavailableError(err.message);
    }

    const isFatal = Boolean((err as { isFatal?: boolean })?.isFatal);

    await recordDispatchFailure({
      documentId: targetDocumentId,
      documentVersion: targetVersion,
      leaseToken,
      errorMessage: message,
      isFatal,
      now: nowFn(),
    }).catch(() => undefined);

    throw err;
  }
}
