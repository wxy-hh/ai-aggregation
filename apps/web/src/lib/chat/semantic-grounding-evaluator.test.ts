import { describe, expect, it, vi } from 'vitest';
import type { CitationAnchor } from '@repo/shared';
import {
  DEFAULT_ENABLE_SEMANTIC_VERIFIER,
  compareGroundingEvaluators,
  runGroundingEvaluationWithOptionalSemantic,
  type GroundingBenchmarkSample,
  type SemanticVerifierFn,
} from './semantic-grounding-evaluator';
import type { VisibleEvidenceEntry } from './claim-grounding';

function makeEvidence(index: number, content: string, version = 1): VisibleEvidenceEntry {
  return {
    citationIndex: index,
    documentId: `doc-${index}`,
    documentName: `文档${index}.md`,
    documentVersion: version,
    content,
  };
}

function makeAnchor(index: number, version = 1): CitationAnchor {
  return {
    knowledgeBaseId: 'kb-1',
    documentId: `doc-${index}`,
    documentName: `文档${index}.md`,
    documentVersion: version,
    pageNumber: 1,
    headingPath: '1. 正文',
    chunkIndex: 0,
  };
}

describe('semantic-grounding-evaluator', () => {
  it('默认关闭额外语义核验，零额外调用、耗时与费用', async () => {
    expect(DEFAULT_ENABLE_SEMANTIC_VERIFIER).toBe(false);
    const mockVerifier = vi.fn<SemanticVerifierFn>();

    const result = await runGroundingEvaluationWithOptionalSemantic({
      answerText: '住宿标准为每晚 500 元 [^1]。',
      visibleEvidenceMap: { 1: makeEvidence(1, '住宿标准为每晚 500 元。') },
      citations: { 1: makeAnchor(1) },
      semanticVerifierFn: mockVerifier,
    });

    expect(mockVerifier).not.toHaveBeenCalled();
    expect(result.semanticStatus).toBe('disabled');
    expect(result.semanticInputTokens).toBe(0);
    expect(result.semanticOutputTokens).toBe(0);
    expect(result.semanticCostUsd).toBe(0);
    expect(result.finalSummary.status).toBe('verified');
  });

  it('额外语义核验绝不允许推翻基本确定性核对发现的硬错误', async () => {
    const mockVerifier = vi.fn<SemanticVerifierFn>(async (req) => ({
      verdicts: req.claims.map((claim) => ({
        claimId: claim.id,
        supported: true,
        confidence: 0.99,
      })),
      inputTokens: 120,
      outputTokens: 30,
      costUsd: 0.002,
      modelName: 'mock-verifier',
    }));

    const result = await runGroundingEvaluationWithOptionalSemantic({
      answerText: '特价票可全额退款 [^1]。商品支持 15 天退货 [^2]。',
      visibleEvidenceMap: {
        1: makeEvidence(1, '特价票不可退款。'),
        2: makeEvidence(2, '商品支持 7 天退货。'),
      },
      citations: {
        1: makeAnchor(1),
        2: makeAnchor(2),
      },
      enableSemanticVerifier: true,
      semanticVerifierFn: mockVerifier,
    });

    expect(mockVerifier).toHaveBeenCalledTimes(1);
    expect(result.semanticStatus).toBe('applied');
    expect(result.blockedOverrideCount).toBe(2);
    expect(result.finalSummary.status).toBe('unverified');
    expect(result.finalSummary.hasHardError).toBe(true);
    expect(result.finalSummary.supportedClaimCount).toBe(0);
    expect(result.finalSummary.unsupportedClaimCount).toBe(2);
  });

  it('语义核验超时或异常或证据不足时保留基本核对结果与缺证提示', async () => {
    const timeoutVerifier = vi.fn<SemanticVerifierFn>(
      () =>
        new Promise((resolve) => {
          setTimeout(
            () =>
              resolve({
                verdicts: [],
                inputTokens: 100,
                outputTokens: 10,
                costUsd: 0.001,
              }),
            200
          );
        })
    );

    const timedOut = await runGroundingEvaluationWithOptionalSemantic({
      answerText: '住宿标准为每晚 500 元 [^1]。',
      visibleEvidenceMap: { 1: makeEvidence(1, '住宿标准为每晚 500 元。') },
      citations: { 1: makeAnchor(1) },
      enableSemanticVerifier: true,
      timeoutMs: 20,
      semanticVerifierFn: timeoutVerifier,
    });
    expect(timedOut.semanticStatus).toBe('timed_out');
    expect(timedOut.finalSummary.status).toBe('verified');
    expect(timedOut.fallbackNotice).toContain('超时');

    const errorVerifier = vi.fn<SemanticVerifierFn>(async () => {
      throw new Error('模型服务不可用');
    });
    const errored = await runGroundingEvaluationWithOptionalSemantic({
      answerText: '住宿标准为每晚 500 元 [^1]。',
      visibleEvidenceMap: { 1: makeEvidence(1, '住宿标准为每晚 500 元。') },
      citations: { 1: makeAnchor(1) },
      enableSemanticVerifier: true,
      semanticVerifierFn: errorVerifier,
    });
    expect(errored.semanticStatus).toBe('error');
    expect(errored.fallbackNotice).toContain('模型服务不可用');
    expect(errored.finalSummary.status).toBe('verified');

    const insufficient = await runGroundingEvaluationWithOptionalSemantic({
      answerText: '住宿标准为每晚 500 元 [^1]。',
      visibleEvidenceMap: {},
      citations: {},
      enableSemanticVerifier: true,
      semanticVerifierFn: errorVerifier,
    });
    expect(insufficient.semanticStatus).toBe('insufficient_evidence');
    expect(insufficient.finalSummary.status).toBe('unverified');
    expect(insufficient.fallbackNotice).toContain('证据不足');
  });

  it('独立比较仅基本核对与叠加额外语义核验的准确度、误拒率、耗时与费用增量', async () => {
    const samples: GroundingBenchmarkSample[] = [
      {
        id: 's1',
        answerText: '住宿标准为每晚 500 元 [^1]。',
        visibleEvidenceMap: { 1: makeEvidence(1, '住宿标准为每晚 500 元。') },
        citations: { 1: makeAnchor(1) },
        goldClaimLabels: [true],
      },
      {
        id: 's2',
        answerText: '商品支持 15 天无理由退货 [^1]。',
        visibleEvidenceMap: { 1: makeEvidence(1, '商品支持 7 天无理由退货。') },
        citations: { 1: makeAnchor(1) },
        goldClaimLabels: [false],
      },
    ];

    const verifier: SemanticVerifierFn = async (req) => ({
      verdicts: req.claims.map((c) => ({
        claimId: c.id,
        supported: true,
      })),
      inputTokens: 100,
      outputTokens: 20,
      costUsd: 0.001,
    });

    const report = await compareGroundingEvaluators(samples, {
      enableSemanticVerifier: true,
      semanticVerifierFn: verifier,
    });

    expect(report.deterministicMetrics.totalClaims).toBe(2);
    expect(report.deterministicMetrics.tp).toBe(1);
    expect(report.deterministicMetrics.tn).toBe(1);
    expect(report.deterministicMetrics.fp).toBe(0);
    expect(report.deterministicMetrics.fn).toBe(0);
    expect(report.deterministicMetrics.accuracy).toBe(1);
    expect(report.deterministicMetrics.falseRejectionRate).toBe(0);
    expect(report.deterministicMetrics.totalCostUsd).toBe(0);

    expect(report.combinedMetrics.tp).toBe(1);
    expect(report.combinedMetrics.tn).toBe(1);
    expect(report.combinedMetrics.accuracy).toBe(1);
    expect(report.blockedOverrideCount).toBe(1);
    expect(report.delta.inputTokensDelta).toBe(200);
    expect(report.delta.outputTokensDelta).toBe(40);
    expect(report.delta.costUsdDelta).toBeCloseTo(0.002, 6);
  });

  it('重建摘要边界：同角标既含支持结论又含硬错误不得计入已核验；无角标且无支持时为 unverified；缺子问题降级为 partial', async () => {
    // 1. 同一角标 [^1] 一句有据、一句数值错误：hardErrorSet 排除 [^1]
    const mixedVerifier: SemanticVerifierFn = async (req) => ({
      verdicts: req.claims.map((c) => ({ claimId: c.id, supported: true })),
      inputTokens: 10,
      outputTokens: 5,
      costUsd: 0.0001,
    });
    const mixed = await runGroundingEvaluationWithOptionalSemantic({
      answerText: '住宿标准为每晚 500 元 [^1]。餐补标准为每天 900 元 [^1]。',
      visibleEvidenceMap: { 1: makeEvidence(1, '住宿标准为每晚 500 元。餐补标准为每天 100 元。') },
      citations: { 1: makeAnchor(1) },
      enableSemanticVerifier: true,
      semanticVerifierFn: mixedVerifier,
    });
    expect(mixed.finalSummary.verifiedCitationIndices).toEqual([]);
    expect(mixed.finalSummary.supportedCitationRate).toBe(0);
    expect(mixed.finalSummary.status).toBe('partial');

    // 2. 全部结论有据但存在缺失子问题：状态应为 partial 而非 verified
    const missingSub = await runGroundingEvaluationWithOptionalSemantic({
      answerText: '住宿标准为每晚 500 元 [^1]。',
      visibleEvidenceMap: { 1: makeEvidence(1, '住宿标准为每晚 500 元。') },
      citations: { 1: makeAnchor(1) },
      requiredSubQuestions: ['住宿标准', '交通补贴'],
      enableSemanticVerifier: true,
      semanticVerifierFn: mixedVerifier,
    });
    expect(missingSub.finalSummary.status).toBe('partial');

    // 3. 无任何角标且存在无据额外断言：支持率为 null 且状态为 unverified
    const noCite = await runGroundingEvaluationWithOptionalSemantic({
      answerText: '公司提供免费班车。',
      visibleEvidenceMap: { 1: makeEvidence(1, '住宿标准为每晚 500 元。') },
      citations: { 1: makeAnchor(1) },
      enableSemanticVerifier: true,
      semanticVerifierFn: async (req) => ({
        verdicts: req.claims.map((c) => ({ claimId: c.id, supported: false })),
        inputTokens: 5,
        outputTokens: 2,
        costUsd: 0,
      }),
    });
    expect(noCite.finalSummary.supportedCitationRate).toBeNull();
    expect(noCite.finalSummary.status).toBe('unverified');

    // 4. 空白回答且无角标、无缺失子问题：保持 no_citations（并校验 summaryText 区分）
    const empty = await runGroundingEvaluationWithOptionalSemantic({
      answerText: '',
      visibleEvidenceMap: {},
      citations: {},
      enableSemanticVerifier: true,
      semanticVerifierFn: mixedVerifier,
    });
    expect(empty.finalSummary.status).toBe('no_citations');
    expect(empty.finalSummary.verifiedCitationIndices).toEqual([]);

    // 5. 全部结论有据、无缺失子问题、无硬错误且 verifiedCitationIndices 非空 -> 必须为 verified
    const okVerified = await runGroundingEvaluationWithOptionalSemantic({
      answerText: '住宿标准为每晚 500 元 [^1]。',
      visibleEvidenceMap: { 1: makeEvidence(1, '住宿标准为每晚 500 元。') },
      citations: { 1: makeAnchor(1) },
      enableSemanticVerifier: true,
      semanticVerifierFn: mixedVerifier,
    });
    expect(okVerified.finalSummary.status).toBe('verified');
    expect(okVerified.finalSummary.summaryText).toContain('全部 1 条结论已核验');

    // 6. 零支持结论、零未支持结论但存在缺失子问题 -> 必须为 unverified 而非 verified
    const onlyMissingSub = await runGroundingEvaluationWithOptionalSemantic({
      answerText: '',
      visibleEvidenceMap: {},
      citations: {},
      requiredSubQuestions: ['缺失条款'],
      enableSemanticVerifier: true,
      semanticVerifierFn: mixedVerifier,
    });
    expect(onlyMissingSub.finalSummary.status).toBe('unverified');
  });
});
