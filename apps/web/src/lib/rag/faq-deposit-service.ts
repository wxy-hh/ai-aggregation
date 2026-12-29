/**
 * FAQ 确认入库核心服务模块（工单 23 / ADR-0107 / ADR-0106）
 *
 * 核心流程：
 * 1. 先校验来源知识库/文档的归属与活跃态（保留来源绑定，改草稿不解除来源约束）；
 * 2. 通过 acquireKnowledgeDepositExecution 在事务锁内领取唯一执行权（含中断完整性确认、
 *    同键重放/冲突/已撤销不复活、同来源已存提示与 save_as_new 另存控制）；
 * 3. 仅在真正拿到执行权后才调用 insertFaqWithQuestions 执行向量化与入库；
 * 4. 核对 leaseToken 调用 completeKnowledgeDepositIntent 落 pending_verification。
 */

import {
  DEPOSIT_VERIFICATION_LABELS,
  acquireKnowledgeDepositExecution,
  buildFaqSourceMetadataSnapshot,
  completeKnowledgeDepositIntent,
  computeFaqDepositContentHash,
  failKnowledgeDepositIntent,
  insertFaqWithQuestions,
  prisma,
  type ExistingDepositItem,
  type FaqMetadataSnapshot,
  type FaqProvenanceInput,
  type FaqWithQuestionsResult,
} from '@repo/db';
import type { DepositFaqInput, DepositProvenanceInput, DepositVerificationStatus } from '@repo/shared';
import { embedText } from '@repo/text';
import { segmentFaqText } from '@/lib/rag/faq-service';

/** 目标知识库或来源资源不存在或越权错误（HTTP 404）。 */
export class FaqDepositTargetNotFoundError extends Error {
  constructor(message = '知识库不存在或无权访问') {
    super(message);
    this.name = 'FaqDepositTargetNotFoundError';
  }
}

/** 目标知识库、来源知识库/文档已归档或已删除错误（HTTP 409）。 */
export class FaqDepositTargetUnavailableError extends Error {
  constructor(message = '目标或来源知识库当前不可用') {
    super(message);
    this.name = 'FaqDepositTargetUnavailableError';
  }
}

/** 中断/未完成/已停止回答缺少额外完整性确认错误（HTTP 400）。 */
export class FaqDepositCompletenessRequiredError extends Error {
  constructor(message = '该回答未完整交付或已停止，请补充确认最终答案完整后再保存启用') {
    super(message);
    this.name = 'FaqDepositCompletenessRequiredError';
  }
}

/** 同 operationKey 内容变更冲突或执行权失租冲突错误（HTTP 409）。 */
export class FaqDepositConflictError extends Error {
  constructor(message = '该入库操作内容已变更或执行权失效，请刷新后重试') {
    super(message);
    this.name = 'FaqDepositConflictError';
  }
}

/** 同来源已存在已保存条目且未明确选择另存错误（HTTP 409）。 */
export class FaqDepositAlreadyExistsError extends Error {
  constructor(
    message = '该来源内容已保存到目标知识库，如需创建独立副本请明确选择另存',
    public readonly existingItems: ExistingDepositItem[] = []
  ) {
    super(message);
    this.name = 'FaqDepositAlreadyExistsError';
  }
}

export interface FaqDepositIntentSummary {
  id: string;
  operationKey: string;
  status: 'saved' | 'processing' | 'revoked';
  verificationStatus: DepositVerificationStatus;
  verificationLabel: string;
  deduplicated?: boolean;
  inProgress?: boolean;
  revoked?: boolean;
  initialEditRevision?: number;
  targetFaqId?: string | null;
  knowledgeBaseId?: string;
}

export type DepositFaqResult =
  | {
      outcome: 'saved';
      deduplicated: boolean;
      faq: FaqWithQuestionsResult;
      depositIntent: FaqDepositIntentSummary;
    }
  | {
      outcome: 'processing';
      depositIntent: FaqDepositIntentSummary;
    }
  | {
      outcome: 'revoked';
      depositIntent: FaqDepositIntentSummary;
    };

export interface DepositFaqServiceParams {
  userId: string;
  knowledgeBaseId: string;
  input: DepositFaqInput;
  embedFn?: (text: string) => Promise<number[]>;
  tokenizeFn?: (text: string) => string;
  nowFn?: () => Date;
}

function getVerificationLabel(status: string): string {
  if (status === 'verified') return DEPOSIT_VERIFICATION_LABELS.verified;
  if (status === 'verification_failed') return DEPOSIT_VERIFICATION_LABELS.verification_failed;
  return DEPOSIT_VERIFICATION_LABELS.pending_verification;
}

function normalizeIncomingMetadataSnapshot(
  raw: Record<string, unknown> | undefined
): FaqMetadataSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  if (
    Array.isArray(raw.tags) &&
    raw.metadata &&
    typeof raw.metadata === 'object' &&
    !Array.isArray(raw.metadata)
  ) {
    return buildFaqSourceMetadataSnapshot(raw.tags, raw.metadata);
  }
  return null;
}

/**
 * 校验并补全来源归属信息（保留来源绑定，禁止越权或引用已删/已归档来源）。
 */
async function resolveAndValidateFaqProvenance(
  userId: string,
  provenance?: DepositProvenanceInput
): Promise<FaqProvenanceInput | undefined> {
  if (!provenance || (!provenance.sourceKnowledgeBaseId && !provenance.sourceDocumentId)) {
    return undefined;
  }

  let resolvedKbId = provenance.sourceKnowledgeBaseId ?? null;
  let resolvedDocVersion = provenance.sourceDocumentVersion ?? null;
  let resolvedContentHash = provenance.sourceContentHash ?? null;
  let resolvedSnapshot = normalizeIncomingMetadataSnapshot(provenance.sourceMetadataSnapshot);

  if (provenance.sourceKnowledgeBaseId) {
    const srcKb = await prisma.knowledgeBase.findUnique({
      where: { id: provenance.sourceKnowledgeBaseId },
      select: { id: true, userId: true, status: true },
    });
    if (!srcKb || srcKb.userId !== userId) {
      throw new FaqDepositTargetNotFoundError('来源知识库不存在或无权访问');
    }
    if (srcKb.status !== 'active') {
      throw new FaqDepositTargetUnavailableError('来源知识库已归档或不可用，无法绑定该来源保存');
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
        servingVersion: true,
        contentHash: true,
        tags: true,
        metadata: true,
        knowledgeBase: { select: { status: true } },
      },
    });
    if (!srcDoc || srcDoc.userId !== userId) {
      throw new FaqDepositTargetNotFoundError('来源文档不存在或无权访问');
    }
    if (srcDoc.deletedAt !== null || srcDoc.knowledgeBase.status !== 'active') {
      throw new FaqDepositTargetUnavailableError('来源文档已删除或所属知识库已归档，无法绑定该来源保存');
    }
    if (resolvedKbId && resolvedKbId !== srcDoc.knowledgeBaseId) {
      throw new FaqDepositTargetUnavailableError('来源文档与来源知识库归属不匹配');
    }
    resolvedKbId = srcDoc.knowledgeBaseId;
    resolvedDocVersion = resolvedDocVersion ?? srcDoc.servingVersion ?? null;
    resolvedContentHash = resolvedContentHash ?? srcDoc.contentHash ?? null;
    resolvedSnapshot = resolvedSnapshot ?? buildFaqSourceMetadataSnapshot(srcDoc.tags, srcDoc.metadata);
  }

  return {
    sourceKnowledgeBaseId: resolvedKbId,
    sourceDocumentId: provenance.sourceDocumentId ?? null,
    sourceDocumentVersion: resolvedDocVersion,
    sourceContentHash: resolvedContentHash,
    sourceMetadataSnapshot: resolvedSnapshot,
  };
}

/**
 * 读取已保存 FAQ 的完整视图（含问法列表），用于幂等重放响应。
 */
async function loadSavedFaqView(
  userId: string,
  faqId: string
): Promise<FaqWithQuestionsResult | null> {
  const faq = await prisma.knowledgeFaq.findUnique({
    where: { id: faqId },
    include: { questions: true },
  });
  if (!faq || faq.userId !== userId) return null;
  const similarQuestions = faq.questions
    .filter((q) => !q.isPrimary)
    .map((q) => q.questionText);
  return {
    id: faq.id,
    knowledgeBaseId: faq.knowledgeBaseId,
    userId: faq.userId,
    question: faq.question,
    answer: faq.answer,
    enabled: faq.enabled,
    hitCount: faq.hitCount,
    reviewStatus: faq.reviewStatus as 'approved' | 'pending_review',
    reviewReason: faq.reviewReason,
    isIndependent: faq.isIndependent,
    sourceDocumentId: faq.sourceDocumentId,
    sourceDocumentVersion: faq.sourceDocumentVersion,
    sourceKnowledgeBaseId: faq.sourceKnowledgeBaseId,
    editRevision: faq.editRevision,
    similarQuestions,
    createdAt: faq.createdAt,
    updatedAt: faq.updatedAt,
  };
}

function resolveFaqOperationKey(input: DepositFaqInput): string {
  if (input.operationKey?.trim()) return input.operationKey.trim();
  if (input.sourceMessageId?.trim()) return `faq_msg:${input.sourceMessageId.trim()}`;
  return `faq_content:${computeFaqDepositContentHash(input).slice(0, 24)}`;
}

/**
 * 执行 FAQ 确认入库全流程（防重、完整性确认、来源校验、向量化写入与待核验登记）。
 */
export async function depositFaqToKnowledgeBase(
  params: DepositFaqServiceParams
): Promise<DepositFaqResult> {
  const {
    userId,
    knowledgeBaseId,
    input,
    embedFn = embedText,
    tokenizeFn = segmentFaqText,
    nowFn = () => new Date(),
  } = params;

  const operationKey = resolveFaqOperationKey(input);
  const contentHash = computeFaqDepositContentHash(input);

  // 1. 若携带来源引用，先校验来源归属与活跃态，防止产生孤立或非法依赖
  const resolvedProvenance = await resolveAndValidateFaqProvenance(userId, input.provenance);

  // 2. 原子领取入库唯一执行权（含目标库锁、中断完整性确认、幂等/冲突/撤销/同来源判定）
  const acquired = await acquireKnowledgeDepositExecution({
    userId,
    knowledgeBaseId,
    assetKind: 'faq',
    operationKey,
    contentHash,
    sourceSessionId: input.sourceSessionId ?? null,
    sourceMessageId: input.sourceMessageId ?? null,
    sourceDeliveryState: input.sourceDeliveryState ?? 'complete',
    completenessConfirmed: input.completenessConfirmed === true,
    saveMode: input.saveMode ?? 'default',
    provenanceSnapshot: input.provenance ?? null,
    now: nowFn(),
  });

  if (acquired.status === 'target_not_found') {
    throw new FaqDepositTargetNotFoundError('知识库不存在或无权访问');
  }
  if (acquired.status === 'target_unavailable') {
    throw new FaqDepositTargetUnavailableError(acquired.reason);
  }
  if (acquired.status === 'completeness_confirmation_required') {
    throw new FaqDepositCompletenessRequiredError(acquired.reason);
  }
  if (acquired.status === 'content_conflict') {
    throw new FaqDepositConflictError('该入库操作内容已变更，无法覆盖已保存条目，请另存为新条目');
  }
  if (acquired.status === 'existing_found') {
    throw new FaqDepositAlreadyExistsError(
      '该来源内容已保存到目标知识库，如需独立副本请明确选择另存',
      acquired.existingItems
    );
  }
  if (acquired.status === 'revoked') {
    return {
      outcome: 'revoked',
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
    return {
      outcome: 'processing',
      depositIntent: {
        id: acquired.intent.id,
        operationKey: acquired.intent.operationKey,
        status: 'processing',
        verificationStatus: 'pending_verification',
        verificationLabel: DEPOSIT_VERIFICATION_LABELS.processing,
        inProgress: true,
      },
    };
  }
  if (acquired.status === 'already_saved') {
    const existingFaq = acquired.intent.targetFaqId
      ? await loadSavedFaqView(userId, acquired.intent.targetFaqId)
      : null;
    if (!existingFaq) {
      throw new FaqDepositTargetUnavailableError('原保存问答已删除，无法继续原操作');
    }
    return {
      outcome: 'saved',
      deduplicated: true,
      faq: existingFaq,
      depositIntent: {
        id: acquired.intent.id,
        operationKey: acquired.intent.operationKey,
        status: 'saved',
        verificationStatus: acquired.intent.verificationStatus as DepositVerificationStatus,
        verificationLabel: getVerificationLabel(acquired.intent.verificationStatus),
        deduplicated: true,
        initialEditRevision: acquired.intent.initialEditRevision,
        targetFaqId: existingFaq.id,
        knowledgeBaseId: acquired.intent.knowledgeBaseId,
      },
    };
  }

  // 3. 取得唯一执行权后才执行向量化与写入，并保留来源绑定
  const { intent, leaseToken } = acquired;
  try {
    const faq = await insertFaqWithQuestions({
      userId,
      knowledgeBaseId,
      question: input.question,
      answer: input.answer,
      similarQuestions: input.similarQuestions ?? [],
      enabled: input.enabled ?? true,
      provenance: resolvedProvenance,
      embedFn,
      tokenizeFn,
    });

    const completed = await completeKnowledgeDepositIntent({
      intentId: intent.id,
      leaseToken,
      targetFaqId: faq.id,
      initialVersion: 1,
      initialEditRevision: faq.editRevision,
    });
    if (!completed.updated || !completed.intent) {
      throw new FaqDepositConflictError('保存完成时执行权已失效，请刷新后确认条目状态');
    }

    return {
      outcome: 'saved',
      deduplicated: false,
      faq,
      depositIntent: {
        id: completed.intent.id,
        operationKey: completed.intent.operationKey,
        status: 'saved',
        verificationStatus: 'pending_verification',
        verificationLabel: DEPOSIT_VERIFICATION_LABELS.pending_verification,
        deduplicated: false,
        initialEditRevision: completed.intent.initialEditRevision,
        targetFaqId: faq.id,
        knowledgeBaseId: completed.intent.knowledgeBaseId,
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await failKnowledgeDepositIntent({
      intentId: intent.id,
      leaseToken,
      errorMessage: message,
    }).catch(() => undefined);
    throw err;
  }
}
