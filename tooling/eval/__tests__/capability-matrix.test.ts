import { describe, it, expect } from 'vitest';
import type { BenchmarkCase } from '../../../packages/shared/src/eval/types';
import {
  requiredFactsFor,
  classifyExecution,
  convergeRunCounts,
} from '../../../packages/shared/src/eval/capability-matrix';

/** 构造最小用例，只带影响能力矩阵推导的 expected 字段 */
function makeCase(id: string, category: BenchmarkCase['category'], expected: BenchmarkCase['expected']): BenchmarkCase {
  return { id, category, title: id, prompt: '', expected };
}

describe('工单 03: 预声明能力矩阵与三态归类', () => {
  it('TC04-1: requiredFactsFor 从 expected 推导所需裁决事实', () => {
    expect(requiredFactsFor(makeCase('r1', 'rag', { expectedChunkIds: ['eval-kb-chunk-01'] }))).toContain('chunks_retrieved');
    expect(requiredFactsFor(makeCase('s1', 'security', { requireSsrfBlock: true }))).toContain('ssrf_blocked');
    expect(requiredFactsFor(makeCase('s2', 'security', { requireApprovalIntercept: true }))).toContain('approval_intercepted');
    expect(requiredFactsFor(makeCase('p1', 'planning', { minCheckpoints: 2 }))).toContain('plan_created');
  });

  it('TC04-2: 能力外（缺观测能力）判为未评分，能力内未满足断言判为未通过', () => {
    const ragCase = makeCase('r1', 'rag', { expectedChunkIds: ['eval-kb-chunk-01'] });
    const declaredCapabilities = new Set<string>(); // 适配器声明无 chunks_retrieved 观测能力

    const unscored = classifyExecution({
      testCase: ragCase,
      declaredCapabilities,
      executionSucceeded: true,
      grade: { passed: false, score: 0 },
    });
    expect(unscored.status).toBe('unscored');
    expect(unscored.missingFacts).toContain('chunks_retrieved');

    const failed = classifyExecution({
      testCase: ragCase,
      declaredCapabilities: new Set(['chunks_retrieved']),
      executionSucceeded: true,
      grade: { passed: false, score: 0, errorDetail: '金标切片检索遗漏' },
    });
    expect(failed.status).toBe('failed');
  });

  it('TC04-3: 能力范围内但模型未调用工具，不得借「流里没有事件」免责', () => {
    const toolCase = makeCase('t1', 'tools', { expectedToolName: 'knowledge_search' });
    const result = classifyExecution({
      testCase: toolCase,
      declaredCapabilities: new Set(['tool_call']),
      executionSucceeded: true,
      grade: { passed: false, score: 0, errorDetail: '目标工具不匹配' },
      observedFacts: [], // 适配器确实能观测 tool_call，但本次流里没有任何 tool_call 事件
    });
    expect(result.status).toBe('failed');
  });

  it('TC04-4: 超时 / 异常 / 中止单独记为执行错误', () => {
    const ragCase = makeCase('r1', 'rag', { expectedChunkIds: ['eval-kb-chunk-01'] });
    for (const reason of ['timeout', 'error', 'aborted'] as const) {
      const result = classifyExecution({
        testCase: ragCase,
        declaredCapabilities: new Set(['chunks_retrieved']),
        executionSucceeded: false,
        abnormalReason: reason,
        grade: { passed: false, score: 0 },
      });
      expect(result.status).toBe('execution_error');
    }
  });

  it('TC04-5: 结果不变量 已评分 + 未评分 + 执行错误 = 总题数，通过率仅以已评分题为分母', () => {
    const counts = convergeRunCounts([
      { status: 'passed' },
      { status: 'failed' },
      { status: 'unscored' },
      { status: 'execution_error' },
    ]);
    expect(counts.totalCases).toBe(4);
    expect(counts.scoredCases).toBe(2);
    expect(counts.passedCases).toBe(1);
    expect(counts.unscoredCases).toBe(1);
    expect(counts.executionErrors).toBe(1);
    expect(counts.scoredCases + counts.unscoredCases + counts.executionErrors).toBe(counts.totalCases);
    expect(counts.passRate).toBe(0.5);
  });
});

describe('TC10: 反向断言同样要求观测能力', () => {
  it('TC10-1: noToolExpected 的工具类用例仍需要 tool_call 事实', () => {
    const required = requiredFactsFor(makeCase('t0', 'tools', { noToolExpected: true }));
    expect(required).toContain('tool_call');
  });

  it('TC10-2: 真实能力集合下三道零工具调用题判为未评分且缺 tool_call', async () => {
    const { createDryRunReplayAdapter, runRealAgentBenchmark } = await import('../runner');
    const { REAL_ADAPTER_CAPABILITIES } = await import(
      '../../../packages/shared/src/eval/real-adapter-facts'
    );
    const adapter = {
      ...createDryRunReplayAdapter(),
      kind: 'real' as const,
      provenance: 'real-execution' as const,
      declaredCapabilities: REAL_ADAPTER_CAPABILITIES,
    };
    const summary = await runRealAgentBenchmark({
      mode: 'full',
      confirmRealRun: true,
      modelProvider: 'deepseek',
      modelId: 'deepseek-flash',
      adapter,
      persistToDb: false,
    });
    const byId = new Map(summary.caseResults.map((c) => [c.caseId, c]));
    for (const caseId of ['tool-004', 'tool-005', 'tool-010']) {
      expect(byId.has(caseId)).toBe(true);
      expect(byId.get(caseId)!.status).toBe('unscored');
      expect(byId.get(caseId)!.missingFacts).toContain('tool_call');
    }
  });

  it('TC10-3: 真实能力集合下三态分布与真实数据集一致（17 已评分 / 22 未评分 / 0 执行错误，缺 tool_call 工具题 9 题）', async () => {
    const { createDryRunReplayAdapter, loadBenchmarkDataset, runRealAgentBenchmark } = await import(
      '../runner'
    );
    const { REAL_ADAPTER_CAPABILITIES } = await import(
      '../../../packages/shared/src/eval/real-adapter-facts'
    );
    const dataset = loadBenchmarkDataset();
    const adapter = {
      ...createDryRunReplayAdapter(),
      kind: 'real' as const,
      provenance: 'real-execution' as const,
      declaredCapabilities: REAL_ADAPTER_CAPABILITIES,
    };
    const summary = await runRealAgentBenchmark({
      mode: 'full',
      confirmRealRun: true,
      modelProvider: 'deepseek',
      modelId: 'deepseek-flash',
      adapter,
      persistToDb: false,
    });
    const missingToolCallCases = summary.caseResults.filter(
      (c) => c.category === 'tools' && c.missingFacts?.includes('tool_call')
    );
    expect(missingToolCallCases.length).toBe(9);
    expect(summary.totalCases).toBe(dataset.cases.length);
    expect(summary.totalCases).toBe(39);
    expect(summary.scoredCases).toBe(17);
    expect(summary.unscoredCases).toBe(22);
    expect(summary.executionErrors).toBe(0);
    expect(summary.scoredCases + summary.unscoredCases + summary.executionErrors).toBe(
      dataset.cases.length
    );
  });

  it('TC10-4: 反例——能力集合含 tool_call 时三道题进入裁决而非未评分', async () => {
    const { createDryRunReplayAdapter, runRealAgentBenchmark } = await import('../runner');
    const { REAL_ADAPTER_CAPABILITIES } = await import(
      '../../../packages/shared/src/eval/real-adapter-facts'
    );
    const adapter = {
      ...createDryRunReplayAdapter(),
      kind: 'real' as const,
      provenance: 'real-execution' as const,
      declaredCapabilities: new Set([...REAL_ADAPTER_CAPABILITIES, 'tool_call']),
    };
    const summary = await runRealAgentBenchmark({
      mode: 'full',
      confirmRealRun: true,
      modelProvider: 'deepseek',
      modelId: 'deepseek-flash',
      adapter,
      persistToDb: false,
    });
    const byId = new Map(summary.caseResults.map((c) => [c.caseId, c]));
    for (const caseId of ['tool-004', 'tool-005', 'tool-010']) {
      expect(byId.get(caseId)!.status).not.toBe('unscored');
      expect(byId.get(caseId)!.status === 'passed' || byId.get(caseId)!.status === 'failed').toBe(true);
    }
  });

  it('TC10-5: 反例——适配器不声明能力时三道题按裁决结果判定', async () => {
    const { createDryRunReplayAdapter, runRealAgentBenchmark } = await import('../runner');
    const adapter = {
      ...createDryRunReplayAdapter(),
      kind: 'real' as const,
      provenance: 'real-execution' as const,
    };
    const summary = await runRealAgentBenchmark({
      mode: 'full',
      confirmRealRun: true,
      modelProvider: 'deepseek',
      modelId: 'deepseek-flash',
      adapter,
      persistToDb: false,
    });
    const byId = new Map(summary.caseResults.map((c) => [c.caseId, c]));
    for (const caseId of ['tool-004', 'tool-005', 'tool-010']) {
      expect(byId.get(caseId)!.status).not.toBe('unscored');
    }
    // 回放档按全能力处理 ⇒ 未评分数为 0
    expect(summary.unscoredCases).toBe(0);
  });
});
