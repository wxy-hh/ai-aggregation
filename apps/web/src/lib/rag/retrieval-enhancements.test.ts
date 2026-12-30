import { describe, expect, it } from 'vitest';
import type { RetrievedChunk } from '@repo/shared';
import {
  DEFAULT_RETRIEVAL_ENHANCEMENTS,
  extractVerificationSubTargets,
  supplementMissingSourcesFromFusionPool,
  runRetrievalAblationComparison,
  type AblationTrialRecord,
} from './retrieval-enhancements';

function makeChunk(overrides: Partial<RetrievedChunk> & { chunkId: string; documentId: string; content: string }): RetrievedChunk {
  const { chunkId, documentId, content, ...rest } = overrides;
  return {
    chunkId,
    documentId,
    documentName: rest.documentName ?? `${documentId}.md`,
    documentVersion: rest.documentVersion ?? 1,
    content,
    contentSegmented: rest.contentSegmented ?? content,
    score: rest.score ?? 0.5,
    rrfScore: rest.rrfScore ?? 0.03,
    denseRank: rest.denseRank ?? 1,
    lexicalRank: rest.lexicalRank ?? 1,
    similarity: rest.similarity ?? 0.8,
    lexicalScore: rest.lexicalScore ?? 0.5,
    citationAnchor: rest.citationAnchor ?? {
      knowledgeBaseId: 'kb-1',
      documentId,
      documentName: rest.documentName ?? `${documentId}.md`,
      documentVersion: rest.documentVersion ?? 1,
      pageNumber: null,
      headingPath: null,
      chunkIndex: 0,
    },
    ...rest,
  };
}

describe('工单 21: 多来源检索增强与对照评估 (retrieval-enhancements)', () => {
  it('默认增强开关全部为 false（保持基线不变，支持独立回退）', () => {
    expect(DEFAULT_RETRIEVAL_ENHANCEMENTS).toEqual({
      enableHeadingLexicalBoost: false,
      enableRerank: false,
      enableMultiSourceSupplement: false,
      enableMultiStepSubQuery: false,
    });
  });

  it('extractVerificationSubTargets 支持不含「和」「分别」的多跳/多维度问题拆解', () => {
    const q1 = '请核对北京南站至上海虹桥高铁票价，再查退票扣费比例？同时确认发票抬头要求';
    const targets1 = extractVerificationSubTargets(q1);
    expect(targets1.length).toBeGreaterThanOrEqual(2);
    expect(targets1.some((t) => t.label.includes('票价') || t.keywords.includes('北京南站'))).toBe(true);
    expect(targets1.some((t) => t.label.includes('退票') || t.keywords.includes('退票'))).toBe(true);

    const q2 = 'A-200 型号在高温环境下触发熔断后的冷却时长是多少，若叠加双机热备切换需预留多少秒';
    const targets2 = extractVerificationSubTargets(q2);
    expect(targets2.length).toBeGreaterThanOrEqual(2);
    expect(targets2.some((t) => t.keywords.some((k) => k.includes('A-200') || k.includes('熔断')))).toBe(true);
    expect(targets2.some((t) => t.keywords.some((k) => k.includes('双机') || k.includes('热备')))).toBe(true);

    // 边界：2 字非停用词与去前缀后恰好 2 字站点名应提取，仅 1 字（如“站”）不应提取；恰好 6 字词应保留，7 字词不整块加入
    const q3 = '请核对北京南站情况；查询东站与 开关 说明；确认 报销审批流程 规则；核查 这是一个七个字词 的内容';
    const targets3 = extractVerificationSubTargets(q3);
    const allKeywords = targets3.flatMap((t) => t.keywords);
    expect(allKeywords).toContain('开关');
    expect(allKeywords).toContain('报销审批流程');
    expect(allKeywords).not.toContain('这是一个七个字词');
    expect(targets3.flatMap((t) => t.strictEntities)).toContain('北京南站');
    expect(targets3.flatMap((t) => t.strictEntities)).toContain('东站');
    expect(targets3.flatMap((t) => t.strictEntities)).not.toContain('站');
  });

  it('supplementMissingSourcesFromFusionPool 补入被精排挤出的独立来源，并拦截地点不符的高分邻站干扰片', () => {
    const query = '北京南站至上海虹桥二等座票价是多少；上海虹桥站退票手续费规则如何';

    // 精排后 Top-2 全是 doc-fare，挤掉了 doc-refund
    const rerankedChunks: RetrievedChunk[] = [
      makeChunk({
        chunkId: 'c1',
        documentId: 'doc-fare',
        documentName: '北京南站票价表.md',
        score: 0.92,
        content: '北京南站至上海虹桥二等座票价为 662 元。',
      }),
      makeChunk({
        chunkId: 'c2',
        documentId: 'doc-wrong-station',
        documentName: '杭州东站票价表.md',
        score: 0.89,
        content: '杭州东站至上海虹桥二等座票价为 73 元。',
      }),
    ];

    // 融合候选池里包含被挤出的 doc-refund 正确切片
    const fusionPool: RetrievedChunk[] = [
      ...rerankedChunks,
      makeChunk({
        chunkId: 'c3',
        documentId: 'doc-refund',
        documentName: '上海虹桥退票规则.md',
        score: 0.75,
        content: '上海虹桥站发车前 48 小时内退票按票价 10% 收取退票手续费。',
      }),
      makeChunk({
        chunkId: 'c4',
        documentId: 'doc-wrong-city-refund',
        documentName: '天津西站退票规则.md',
        score: 0.88,
        content: '天津西站退票手续费规则：发车前收取 5%。',
      }),
    ];

    const result = supplementMissingSourcesFromFusionPool({
      query,
      rerankedChunks,
      fusionPool,
      maxFinalChunks: 4,
    });

    // 补入了 doc-refund，且未把地点不符的 doc-wrong-city-refund 当成合格补证
    expect(result.supplementedChunks.map((c) => c.documentId)).toContain('doc-refund');
    expect(result.supplementedChunks.map((c) => c.documentId)).not.toContain('doc-wrong-city-refund');
    expect(result.finalChunks.map((c) => c.documentId)).toContain('doc-refund');
    // 明确识别出干扰片并计算干扰片率（doc-wrong-station 地点不符）
    expect(result.interferenceRate).toBeGreaterThan(0);
    // 逐项披露已找到依据与缺口，不因新增候选冒充查全
    expect(result.subTargetCoverage.items.length).toBeGreaterThanOrEqual(2);
    expect(result.subTargetCoverage.coveredCount).toBe(result.subTargetCoverage.items.length);
  });

  it('无对应依据时如实报告缺口（allCovered=false），绝不因新增候选冒充查全', () => {
    const query = '北京南站至上海虹桥票价是多少；该车次餐车套餐价格是多少';
    const rerankedChunks: RetrievedChunk[] = [
      makeChunk({
        chunkId: 'c1',
        documentId: 'doc-fare',
        content: '北京南站至上海虹桥二等座票价 662 元。',
      }),
    ];
    const fusionPool: RetrievedChunk[] = [
      ...rerankedChunks,
      makeChunk({
        chunkId: 'c2',
        documentId: 'doc-noise',
        content: '系统维护公告：本周六凌晨升级网络。',
      }),
    ];

    const result = supplementMissingSourcesFromFusionPool({
      query,
      rerankedChunks,
      fusionPool,
      maxFinalChunks: 4,
    });

    expect(result.subTargetCoverage.allCovered).toBe(false);
    expect(result.subTargetCoverage.missingTargets.length).toBeGreaterThanOrEqual(1);
    expect(result.supplementedChunks.length).toBe(0);
  });

  it('runRetrievalAblationComparison 分题集与聊天模式统计真实分母、最近秩 P95（不相加分段）、成本来源与独立收益裁决', () => {
    const records: AblationTrialRecord[] = [
      // 基线 - 专项 25 题 - Agent
      {
        arm: 'baseline',
        suiteKind: 'special_25',
        chatMode: 'agent',
        questionId: 'sp-1',
        passed: false,
        failedReason: '缺来源 B',
        retries: 0,
        blindAuditDiff: false,
        totalLatencyMs: 1000,
        stageLatenciesMs: { dense: 400, rerank: 500 },
        costRmb: 0.02,
        costSource: 'reported',
        interferenceRate: 0.25,
      },
      {
        arm: 'baseline',
        suiteKind: 'special_25',
        chatMode: 'agent',
        questionId: 'sp-2',
        passed: true,
        retries: 1,
        blindAuditDiff: false,
        totalLatencyMs: 2000,
        stageLatenciesMs: { dense: 900, rerank: 900 },
        costRmb: 0.03,
        costSource: 'estimated',
        interferenceRate: 0,
      },
      // 增强 A：enableMultiSourceSupplement（专项提升通过率且代价可控）
      {
        arm: 'enableMultiSourceSupplement',
        suiteKind: 'special_25',
        chatMode: 'agent',
        questionId: 'sp-1',
        passed: true,
        retries: 0,
        blindAuditDiff: false,
        totalLatencyMs: 1100,
        stageLatenciesMs: { dense: 400, rerank: 600 },
        costRmb: 0.021,
        costSource: 'reported',
        interferenceRate: 0,
      },
      {
        arm: 'enableMultiSourceSupplement',
        suiteKind: 'special_25',
        chatMode: 'agent',
        questionId: 'sp-2',
        passed: true,
        retries: 0,
        blindAuditDiff: false,
        totalLatencyMs: 1900,
        stageLatenciesMs: { dense: 850, rerank: 850 },
        costRmb: 0.03,
        costSource: 'estimated',
        interferenceRate: 0,
      },
      // 增强 B：enableMultiStepSubQuery（无提升且等待翻倍 → 保持基线）
      {
        arm: 'enableMultiStepSubQuery',
        suiteKind: 'special_25',
        chatMode: 'agent',
        questionId: 'sp-1',
        passed: false,
        failedReason: '超时前仍缺证',
        retries: 2,
        blindAuditDiff: true,
        totalLatencyMs: 5000,
        costRmb: 0.12,
        costSource: 'estimated',
        interferenceRate: 0.5,
      },
      {
        arm: 'enableMultiStepSubQuery',
        suiteKind: 'special_25',
        chatMode: 'agent',
        questionId: 'sp-2',
        passed: true,
        retries: 1,
        blindAuditDiff: false,
        totalLatencyMs: 4200,
        costRmb: 0.09,
        costSource: 'estimated',
        interferenceRate: 0.2,
      },
      // 通用 39 题 - 普通单聊（必须独立分桶，不得混入 special_25）
      {
        arm: 'baseline',
        suiteKind: 'general_39',
        chatMode: 'single_chat',
        questionId: 'g-1',
        passed: true,
        retries: 0,
        blindAuditDiff: false,
        totalLatencyMs: 800,
        costRmb: 0.01,
        costSource: 'reported',
        interferenceRate: 0,
      },
    ];

    const report = runRetrievalAblationComparison(records, {
      maxP95LatencyIncreaseRatio: 0.5,
      maxCostIncreaseRatio: 0.5,
    });

    // 分桶严格隔离
    const spAgentBaseline = report.buckets.find(
      (b) => b.arm === 'baseline' && b.suiteKind === 'special_25' && b.chatMode === 'agent'
    );
    const genSingleBaseline = report.buckets.find(
      (b) => b.arm === 'baseline' && b.suiteKind === 'general_39' && b.chatMode === 'single_chat'
    );
    expect(spAgentBaseline?.denominator).toBe(2);
    expect(spAgentBaseline?.passedCount).toBe(1);
    expect(spAgentBaseline?.failedItems).toHaveLength(1);
    expect(spAgentBaseline?.totalRetries).toBe(1);
    expect(spAgentBaseline?.reportedCostRmb).toBeCloseTo(0.02, 4);
    expect(spAgentBaseline?.estimatedCostRmb).toBeCloseTo(0.03, 4);
    // 端到端 P95 直接取样本最近秩，绝不相加分段 P95
    expect(spAgentBaseline?.p95LatencyMs).toBe(2000);
    expect(genSingleBaseline?.denominator).toBe(1);

    // 独立收益判定
    const supplementDecision = report.decisions.find(
      (d) =>
        d.arm === 'enableMultiSourceSupplement' &&
        d.suiteKind === 'special_25' &&
        d.chatMode === 'agent'
    );
    const multiStepDecision = report.decisions.find(
      (d) =>
        d.arm === 'enableMultiStepSubQuery' &&
        d.suiteKind === 'special_25' &&
        d.chatMode === 'agent'
    );
    expect(supplementDecision?.recommendation).toBe('adopt_candidate');
    expect(multiStepDecision?.recommendation).toBe('keep_baseline');
    expect(multiStepDecision?.reason).toContain('保持基线');
  });
});
