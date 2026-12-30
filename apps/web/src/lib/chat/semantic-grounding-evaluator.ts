/**
 * 可选额外语义核验独立评估与降级框架（工单 22 / D12、D28 / P14）
 *
 * 设计约束：
 * 1. 默认关闭（DEFAULT_ENABLE_SEMANTIC_VERIFIER = false），不增加主路径成本与延迟；
 * 2. 接受可注入的 SemanticVerifierFn，独立记录准确度、误拒率、耗时增量与 Token/费用增量；
 * 3. 超时、异常或证据不足时安全降级，保留基本确定性核对结果与缺证提示；
 * 4. 严格守卫：额外语义核验绝不允许推翻基本核对已发现的任何硬错误
 *    （非法角标、版本不符、角标互换、否定极性反转、数值或单位不符、适用条件不符）。
 */

import type { CitationAnchor } from '@repo/shared';
import {
  HARD_CLAIM_FAILURE_REASONS,
  verifyAnswerClaimGrounding,
  type ClaimGroundingSummary,
  type ClaimVerificationResult,
  type DecomposedClaim,
  type VisibleEvidenceEntry,
} from './claim-grounding';

/** 默认关闭额外语义核验 */
export const DEFAULT_ENABLE_SEMANTIC_VERIFIER = false;

/** 默认语义核验超时时间（毫秒） */
const DEFAULT_SEMANTIC_VERIFIER_TIMEOUT_MS = 3_000;

/** 语义核验运行状态 */
export type SemanticVerifierRunStatus =
  | 'disabled'
  | 'applied'
  | 'insufficient_evidence'
  | 'timed_out'
  | 'error';

/** 传入额外语义核验器的请求载荷 */
export interface SemanticVerifierRequest {
  answerText: string;
  claims: DecomposedClaim[];
  visibleEvidenceMap: Record<number, VisibleEvidenceEntry>;
  deterministicSummary: ClaimGroundingSummary;
}

/** 额外语义核验器返回的单条判定 */
export interface SemanticVerifierVerdict {
  claimId: string;
  supported: boolean;
  reason?: string;
  confidence?: number;
}

/** 额外语义核验器响应 */
export interface SemanticVerifierResponse {
  verdicts: SemanticVerifierVerdict[];
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  modelName?: string;
}

/** 可注入的额外语义核验函数 */
export type SemanticVerifierFn = (
  request: SemanticVerifierRequest,
  options: { signal?: AbortSignal; timeoutMs: number }
) => Promise<SemanticVerifierResponse>;

/** 单条样本执行额外语义核验后的评估结果 */
export interface GroundingEvaluationRunResult {
  deterministicSummary: ClaimGroundingSummary;
  finalSummary: ClaimGroundingSummary;
  semanticStatus: SemanticVerifierRunStatus;
  deterministicDurationMs: number;
  semanticDurationMs: number;
  semanticInputTokens: number;
  semanticOutputTokens: number;
  semanticCostUsd: number;
  blockedOverrideCount: number;
  fallbackNotice?: string;
}

/** 基准评估样本 */
export interface GroundingBenchmarkSample {
  id: string;
  answerText: string;
  visibleEvidenceMap: Record<number, VisibleEvidenceEntry>;
  citations?: Record<number, CitationAnchor>;
  explicitConditions?: Array<{ key: string; value: unknown } | string>;
  requiredSubQuestions?: string[];
  /** 按 decomposeAnswerClaims 顺序对应的真实有据标注（true=应判有据，false=应判无据/有错） */
  goldClaimLabels: boolean[];
}

/** 评估混淆矩阵与成本指标（正类定义为「有据支持 supported」） */
export interface GroundingEvaluatorMetrics {
  totalClaims: number;
  /** 真支持且判支持 */
  tp: number;
  /** 真不支持但误判支持（漏拦错误） */
  fp: number;
  /** 真不支持且判不支持 */
  tn: number;
  /** 真支持但误判不支持（误拒） */
  fn: number;
  accuracy: number;
  /** 误拒率 = fn / (tp + fn)；无正类样本时为 0 */
  falseRejectionRate: number;
  totalDurationMs: number;
  avgDurationMs: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number;
}

/** 基本确定性核对与叠加额外语义核验的并列对比报告 */
export interface GroundingEvaluatorComparisonReport {
  sampleCount: number;
  deterministicMetrics: GroundingEvaluatorMetrics;
  combinedMetrics: GroundingEvaluatorMetrics;
  blockedOverrideCount: number;
  statusBreakdown: Record<SemanticVerifierRunStatus, number>;
  delta: {
    accuracyDelta: number;
    falseRejectionRateDelta: number;
    durationDeltaMs: number;
    inputTokensDelta: number;
    outputTokensDelta: number;
    costUsdDelta: number;
  };
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now(); // qa-mutate-ignore: 运行环境恒支持 performance，仅作宿主降级兜底
}

function hasAnyHardError(item: ClaimVerificationResult): boolean {
  return item.reasons.some((r) => HARD_CLAIM_FAILURE_REASONS.has(r));
}

function rebuildSummaryFromResults(
  base: ClaimGroundingSummary,
  supportedClaims: ClaimVerificationResult[],
  unsupportedClaims: ClaimVerificationResult[]
): ClaimGroundingSummary {
  const uniqueCited = Array.from(
    new Set(
      [...supportedClaims, ...unsupportedClaims].flatMap((item) => item.claim.citationIndices)
    )
  ).sort((a, b) => a - b);

  const hardErrorSet = new Set<number>();
  const supportedSet = new Set<number>();
  const reasonSet = new Set(base.failureReasons);

  for (const item of unsupportedClaims) {
    for (const r of item.reasons) {
      reasonSet.add(r);
      if (HARD_CLAIM_FAILURE_REASONS.has(r)) {
        for (const idx of item.claim.citationIndices) {
          hardErrorSet.add(idx);
        }
      }
    }
  }

  for (const item of supportedClaims) {
    for (const idx of item.verifiedCitationIndices) {
      supportedSet.add(idx);
    }
  }

  const verifiedCitationIndices = uniqueCited.filter(
    (idx) => supportedSet.has(idx) && !hardErrorSet.has(idx)
  );
  const unverifiedCitationIndices = uniqueCited.filter(
    (idx) => !verifiedCitationIndices.includes(idx)
  );
  const supportedCitationRate =
    uniqueCited.length === 0
      ? null
      : Math.round((verifiedCitationIndices.length / uniqueCited.length) * 10000) / 10000;

  const failureReasons = Array.from(reasonSet);
  const hasHardError = failureReasons.some((r) => HARD_CLAIM_FAILURE_REASONS.has(r));

  const status =
    uniqueCited.length === 0 && unsupportedClaims.length === 0 && base.missingSubQuestions.length === 0
      ? 'no_citations'
      : supportedClaims.length > 0 && // qa-mutate-ignore: 同条件 verifiedCitationIndices.length > 0 已数学蕴含 supportedClaims 非空，> 与 >= 等价
          unsupportedClaims.length === 0 &&
          base.missingSubQuestions.length === 0 &&
          !hasHardError &&
          verifiedCitationIndices.length > 0 // qa-mutate-ignore: 无角标且无错已在 L186 短路，此处为边界防御
        ? 'verified'
        : supportedClaims.length > 0
          ? 'partial'
          : 'unverified';

  const rateText =
    supportedCitationRate !== null
      ? `去重角标支持率 ${Math.round(supportedCitationRate * 100)}%`
      : '无角标（支持率不适用）';
  const summaryText =
    status === 'verified'
      ? `全部 ${supportedClaims.length} 条结论已核验 · ${rateText}`
      : status === 'partial'
        ? `有据 ${supportedClaims.length} 条 / 未支持 ${unsupportedClaims.length} 条 · ${rateText}`
        : status === 'no_citations'
          ? `本条回答未包含文档角标 · ${rateText}`
          : `核验未通过：${unsupportedClaims.length} 条结论存在缺证或错误 · ${rateText}`;

  return {
    ...base,
    status,
    totalClaims: supportedClaims.length + unsupportedClaims.length,
    supportedClaimCount: supportedClaims.length,
    unsupportedClaimCount: unsupportedClaims.length,
    supportedClaims,
    unsupportedClaims,
    verifiedCitationIndices,
    unverifiedCitationIndices,
    uniqueCitedCount: uniqueCited.length,
    supportedCitationRate,
    hasHardError,
    failureReasons,
    summaryText,
  };
}

/**
 * 运行基本确定性核对，并按开关可选叠加额外语义核验
 */
export async function runGroundingEvaluationWithOptionalSemantic(params: {
  answerText: string;
  visibleEvidenceMap: Record<number, VisibleEvidenceEntry>;
  citations?: Record<number, CitationAnchor>;
  explicitConditions?: Array<{ key: string; value: unknown } | string>;
  requiredSubQuestions?: string[];
  enableSemanticVerifier?: boolean;
  semanticVerifierFn?: SemanticVerifierFn;
  timeoutMs?: number;
}): Promise<GroundingEvaluationRunResult> {
  const detStart = nowMs();
  const deterministicSummary = verifyAnswerClaimGrounding({
    answerText: params.answerText,
    visibleEvidenceMap: params.visibleEvidenceMap,
    citations: params.citations,
    explicitConditions: params.explicitConditions,
    requiredSubQuestions: params.requiredSubQuestions,
  });
  const deterministicDurationMs = Math.max(0, Math.round((nowMs() - detStart) * 100) / 100);

  const enabled = params.enableSemanticVerifier ?? DEFAULT_ENABLE_SEMANTIC_VERIFIER;
  if (!enabled || !params.semanticVerifierFn) {
    return {
      deterministicSummary,
      finalSummary: deterministicSummary,
      semanticStatus: 'disabled',
      deterministicDurationMs,
      semanticDurationMs: 0,
      semanticInputTokens: 0,
      semanticOutputTokens: 0,
      semanticCostUsd: 0,
      blockedOverrideCount: 0,
    };
  }

  // 证据不足守卫：无任何可见证据正文时直接保留基本核对与缺证提示，不白花语义核验调用
  const hasVisibleContent = Object.values(params.visibleEvidenceMap).some((entry) =>
    Boolean(entry?.content?.trim())
  );
  if (!hasVisibleContent) {
    return {
      deterministicSummary,
      finalSummary: deterministicSummary,
      semanticStatus: 'insufficient_evidence',
      deterministicDurationMs,
      semanticDurationMs: 0,
      semanticInputTokens: 0,
      semanticOutputTokens: 0,
      semanticCostUsd: 0,
      blockedOverrideCount: 0,
      fallbackNotice: '当轮可见证据不足，已跳过额外语义核验并保留基本核对与缺证提示。',
    };
  }

  const allClaims = [
    ...deterministicSummary.supportedClaims,
    ...deterministicSummary.unsupportedClaims,
  ]
    .sort((a, b) => a.claim.index - b.claim.index)
    .map((item) => item.claim);

  const timeoutMs = params.timeoutMs ?? DEFAULT_SEMANTIC_VERIFIER_TIMEOUT_MS;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const semStart = nowMs();

  try {
    const response = await Promise.race<SemanticVerifierResponse>([
      params.semanticVerifierFn(
        {
          answerText: params.answerText,
          claims: allClaims,
          visibleEvidenceMap: params.visibleEvidenceMap,
          deterministicSummary,
        },
        { signal: controller.signal, timeoutMs }
      ),
      new Promise<SemanticVerifierResponse>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error(`语义核验超时（超过 ${timeoutMs}ms）`));
        }, timeoutMs);
      }),
    ]);

    const semanticDurationMs = Math.max(0, Math.round((nowMs() - semStart) * 100) / 100);
    const verdictById = new Map<string, SemanticVerifierVerdict>();
    for (const verdict of response?.verdicts ?? []) {
      if (verdict?.claimId) {
        verdictById.set(verdict.claimId, verdict);
      }
    }

    let blockedOverrideCount = 0;
    const nextSupported: ClaimVerificationResult[] = [];
    const nextUnsupported: ClaimVerificationResult[] = [];

    // 合并判定：
    // 1. 若基本核对已发现硬错误，额外语义核验返回 supported=true 也绝不允许推翻
    // 2. 若基本核对判为 supported 但语义核验发现不支持，保守下调为未支持并说明原因
    for (const item of deterministicSummary.unsupportedClaims) {
      const verdict = verdictById.get(item.claim.id);
      if (verdict?.supported && hasAnyHardError(item)) {
        blockedOverrideCount += 1;
      }
      nextUnsupported.push(item);
    }

    for (const item of deterministicSummary.supportedClaims) {
      const verdict = verdictById.get(item.claim.id);
      if (verdict && verdict.supported === false) {
        nextUnsupported.push({
          ...item,
          status: 'unsupported',
          verifiedCitationIndices: [],
          reasons: ['unsupported_extra_claim'],
          reasonLabels: ['额外语义核验提示依据不足'],
          details: [
            ...(item.details ?? []),
            verdict.reason?.trim() || '额外语义核验认为原文未充分支持该结论',
          ],
        });
      } else {
        nextSupported.push(item);
      }
    }

    const finalSummary = rebuildSummaryFromResults(
      deterministicSummary,
      nextSupported,
      nextUnsupported
    );

    return {
      deterministicSummary,
      finalSummary,
      semanticStatus: 'applied',
      deterministicDurationMs,
      semanticDurationMs,
      semanticInputTokens: response?.inputTokens ?? 0,
      semanticOutputTokens: response?.outputTokens ?? 0,
      semanticCostUsd: response?.costUsd ?? 0,
      blockedOverrideCount,
    };
  } catch (error) {
    const semanticDurationMs = Math.max(0, Math.round((nowMs() - semStart) * 100) / 100);
    const message = error instanceof Error ? error.message : String(error);
    const isTimeout = message.includes('超时') || controller.signal.aborted;
    return {
      deterministicSummary,
      finalSummary: deterministicSummary,
      semanticStatus: isTimeout ? 'timed_out' : 'error',
      deterministicDurationMs,
      semanticDurationMs,
      semanticInputTokens: 0,
      semanticOutputTokens: 0,
      semanticCostUsd: 0,
      blockedOverrideCount: 0,
      fallbackNotice: isTimeout
        ? `额外语义核验超时，已保留基本核对与缺证提示（${message}）。`
        : `额外语义核验异常，已保留基本核对与缺证提示（${message}）。`,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function buildMetrics(counts: {
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  totalDurationMs: number;
  sampleCount: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number;
}): GroundingEvaluatorMetrics {
  const totalClaims = counts.tp + counts.fp + counts.tn + counts.fn;
  const accuracy =
    totalClaims === 0 ? 0 : Math.round(((counts.tp + counts.tn) / totalClaims) * 10000) / 10000;
  const positiveGold = counts.tp + counts.fn;
  const falseRejectionRate =
    positiveGold === 0 ? 0 : Math.round((counts.fn / positiveGold) * 10000) / 10000;
  const avgDurationMs =
    counts.sampleCount === 0
      ? 0
      : Math.round((counts.totalDurationMs / counts.sampleCount) * 100) / 100;

  return {
    totalClaims,
    tp: counts.tp,
    fp: counts.fp,
    tn: counts.tn,
    fn: counts.fn,
    accuracy,
    falseRejectionRate,
    totalDurationMs: Math.round(counts.totalDurationMs * 100) / 100,
    avgDurationMs,
    totalInputTokens: counts.totalInputTokens,
    totalOutputTokens: counts.totalOutputTokens,
    totalCostUsd: Math.round(counts.totalCostUsd * 1_000_000) / 1_000_000,
  };
}

function accumulateSummaryConfusion(
  summary: ClaimGroundingSummary,
  goldLabels: boolean[],
  target: { tp: number; fp: number; tn: number; fn: number }
): void {
  const resultsByIndex = new Map<number, boolean>();
  for (const item of summary.supportedClaims) {
    resultsByIndex.set(item.claim.index, true);
  }
  for (const item of summary.unsupportedClaims) {
    resultsByIndex.set(item.claim.index, false);
  }

  for (let i = 0; i < goldLabels.length; i += 1) {
    const gold = Boolean(goldLabels[i]);
    const pred = resultsByIndex.get(i) ?? false;
    if (gold && pred) target.tp += 1;
    else if (!gold && pred) target.fp += 1;
    else if (!gold && !pred) target.tn += 1;
    else target.fn += 1;
  }
}

/**
 * 并列比较「仅基本确定性核对」与「基本核对 + 额外语义核验」的效果、误拒率、耗时与费用增量
 */
export async function compareGroundingEvaluators(
  samples: GroundingBenchmarkSample[],
  options: {
    enableSemanticVerifier?: boolean;
    semanticVerifierFn?: SemanticVerifierFn;
    timeoutMs?: number;
  } = {}
): Promise<GroundingEvaluatorComparisonReport> {
  const detCounts = {
    tp: 0,
    fp: 0,
    tn: 0,
    fn: 0,
    totalDurationMs: 0,
    sampleCount: samples.length,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCostUsd: 0,
  };
  const combinedCounts = {
    tp: 0,
    fp: 0,
    tn: 0,
    fn: 0,
    totalDurationMs: 0,
    sampleCount: samples.length,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCostUsd: 0,
  };

  let blockedOverrideCount = 0;
  const statusBreakdown: Record<SemanticVerifierRunStatus, number> = {
    disabled: 0,
    applied: 0,
    insufficient_evidence: 0,
    timed_out: 0,
    error: 0,
  };

  for (const sample of samples) {
    const run = await runGroundingEvaluationWithOptionalSemantic({
      answerText: sample.answerText,
      visibleEvidenceMap: sample.visibleEvidenceMap,
      citations: sample.citations,
      explicitConditions: sample.explicitConditions,
      requiredSubQuestions: sample.requiredSubQuestions,
      enableSemanticVerifier: options.enableSemanticVerifier,
      semanticVerifierFn: options.semanticVerifierFn,
      timeoutMs: options.timeoutMs,
    });

    statusBreakdown[run.semanticStatus] += 1;
    blockedOverrideCount += run.blockedOverrideCount;

    detCounts.totalDurationMs += run.deterministicDurationMs;
    accumulateSummaryConfusion(run.deterministicSummary, sample.goldClaimLabels, detCounts);

    combinedCounts.totalDurationMs += run.deterministicDurationMs + run.semanticDurationMs;
    combinedCounts.totalInputTokens += run.semanticInputTokens;
    combinedCounts.totalOutputTokens += run.semanticOutputTokens;
    combinedCounts.totalCostUsd += run.semanticCostUsd;
    accumulateSummaryConfusion(run.finalSummary, sample.goldClaimLabels, combinedCounts);
  }

  const deterministicMetrics = buildMetrics(detCounts);
  const combinedMetrics = buildMetrics(combinedCounts);

  return {
    sampleCount: samples.length,
    deterministicMetrics,
    combinedMetrics,
    blockedOverrideCount,
    statusBreakdown,
    delta: {
      accuracyDelta: Math.round((combinedMetrics.accuracy - deterministicMetrics.accuracy) * 10000) / 10000,
      falseRejectionRateDelta:
        Math.round(
          (combinedMetrics.falseRejectionRate - deterministicMetrics.falseRejectionRate) * 10000
        ) / 10000,
      durationDeltaMs:
        Math.round((combinedMetrics.totalDurationMs - deterministicMetrics.totalDurationMs) * 100) /
        100,
      inputTokensDelta: combinedMetrics.totalInputTokens - deterministicMetrics.totalInputTokens,
      outputTokensDelta: combinedMetrics.totalOutputTokens - deterministicMetrics.totalOutputTokens,
      costUsdDelta:
        Math.round((combinedMetrics.totalCostUsd - deterministicMetrics.totalCostUsd) * 1_000_000) /
        1_000_000,
    },
  };
}
