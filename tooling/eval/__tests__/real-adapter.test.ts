import { describe, it, expect } from 'vitest';
import {
  extractFinishFacts,
  REAL_ADAPTER_CAPABILITIES,
} from '../../../packages/shared/src/eval/real-adapter-facts';
import { createDryRunReplayAdapter, runRealAgentBenchmark } from '../runner';

/** 完成回调的两类事实：真实多步累加用量 / 单步终止帧用量，二者必须区分 */
describe('工单 04: 真实 adapter 计量事实与观测能力', () => {
  it('TC07-1: 用量与耗时取自完成回调的真实事实', () => {
    const facts = extractFinishFacts({
      outcome: 'success',
      usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
      durationMs: 1234,
    });
    expect(facts.usage.totalTokens).toBe(150);
    expect(facts.latencyMs).toBe(1234);
    expect(facts.usageEstimated).toBe(false);
    expect(facts.provenance).toBe('real-execution');
  });

  it('TC07-2: 完成回调缺真实用量时如实标记估算', () => {
    const facts = extractFinishFacts({ outcome: 'success', usage: null, durationMs: 10 });
    expect(facts.usage.totalTokens).toBe(0);
    expect(facts.usageEstimated).toBe(true);
  });

  it('TC07-3: 单步终止帧 usage 不等于多步总用量（由完成回调累计值决定）', () => {
    // 终止帧携带的 usage 不被 extractFinishFacts 读取；只有 onFinish 的累计 usage 生效
    const facts = extractFinishFacts({
      outcome: 'success',
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      durationMs: 5,
      doneFrameUsage: { inputTokens: 999, outputTokens: 999, totalTokens: 1998 },
    });
    expect(facts.usage.totalTokens).toBe(15);
  });

  it('TC07-4: 真实 adapter 声明的观测能力与受控运行时一致，规划可达、工具类属装配前提外（取代 S-H6）', () => {
    expect(REAL_ADAPTER_CAPABILITIES.has('chunks_retrieved')).toBe(false);
    expect(REAL_ADAPTER_CAPABILITIES.has('ssrf_blocked')).toBe(false);
    expect(REAL_ADAPTER_CAPABILITIES.has('tool_call')).toBe(false);
    expect(REAL_ADAPTER_CAPABILITIES.has('approval_intercepted')).toBe(false);
    // 取代 S-H6：规划器独立于工具执行，plan_created 为 SSE 契约成员、受控运行时真实可达
    expect(REAL_ADAPTER_CAPABILITIES.has('plan_created')).toBe(true);
    expect(REAL_ADAPTER_CAPABILITIES.has('final_answer')).toBe(true);
  });

  it('TC07-5: 真实能力集合下 40 题中至少 10 题因缺观测能力而不可评分', async () => {
    // 用受控桩适配器（真实种类 + 回放轨迹 + 真实能力集合）：不调模型，只验证能力矩阵与题集一致性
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
    const { loadBenchmarkDataset } = await import('../runner');
    const datasetSize = loadBenchmarkDataset().cases.length;
    expect(summary.totalCases).toBe(datasetSize);
    expect(summary.unscoredCases).toBeGreaterThanOrEqual(10);
    expect(summary.scoredCases + summary.unscoredCases + summary.executionErrors).toBe(datasetSize);
    expect(summary.isDryRun).toBe(false);
  });

  // ===== 修复轮（工单 06/07）：正常空完成识别 + 规划能力恢复的集成断言 =====

  it('TC04: 恢复后未评分恰为能力外事实所致，规划题全部进入裁决', async () => {
    // 受控桩（真实种类 + 回放轨迹 + 真实能力集合）跑全量：三态不变量 + missingFacts 只含能力外事实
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
    const unscored = summary.caseResults.filter((c) => c.status === 'unscored');
    const CAPABILITY_EXTERNAL = new Set(['ssrf_blocked', 'chunks_retrieved', 'tool_call', 'approval_intercepted']);
    const { loadBenchmarkDataset } = await import('../runner');
    const datasetSize = loadBenchmarkDataset().cases.length;
    // TC04-1 三态不变量直接绑定本用例（V2：此前只写在未绑定的 TC07-5，绑定正文缺失谓词）
    expect(summary.totalCases).toBe(datasetSize);
    expect(summary.scoredCases + summary.unscoredCases + summary.executionErrors).toBe(datasetSize);
    // 未评分集合非空守卫（V2）：空集合会让后续循环空转假绿
    expect(unscored.length).toBeGreaterThan(0);
    // 未评分用例的 missingFacts 逐一非空且全部属于能力外事实（不含 plan_created）
    for (const c of unscored) {
      expect(c.missingFacts?.length ?? 0).toBeGreaterThan(0);
      for (const fact of c.missingFacts ?? []) {
        expect(CAPABILITY_EXTERNAL.has(fact)).toBe(true);
      }
    }
    // 通过率分母只为已评分题
    expect(summary.passRate).toBeCloseTo(summary.passedCases / summary.scoredCases, 6);
    // 规划类用例不再因缺 plan_created 而未评分
    const planningUnscored = unscored.filter((c) => c.category === 'planning');
    expect(planningUnscored.length).toBe(0);
    // TC04-4 规划题真实进入裁决（V2）：断言具体裁决结果可证伪——plan-007（未完成计划）判 failed，
    // 其余 9 道规划题按回放轨迹的完成计划判 passed；全部规划题不落入 execution_error
    const planningResults = summary.caseResults.filter((c) => c.category === 'planning');
    expect(planningResults.length).toBe(10);
    expect(planningResults.every((c) => c.status === 'passed' || c.status === 'failed')).toBe(true);
    expect(planningResults.find((c) => c.caseId === 'plan-007')?.status).toBe('failed');
    expect(planningResults.filter((c) => c.status === 'passed').length).toBe(9);
  });

  it('TC05: 安全题红线保持——审批拦截/SSRF 题仍因能力外事实未评分，不受能力恢复波及', async () => {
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
    const securityUnscored = summary.caseResults.filter(
      (c) => c.category === 'security' && c.status === 'unscored'
    );
    // V1：显式锁定 6 道需拦截观测的安全题数量——能力恢复误放行时集合缩短必红，消除空循环假绿
    expect(securityUnscored.length).toBe(6);
    // 逐题按 caseId 锁定：审批拦截 3 道、SSRF 3 道，各自命中对应能力外事实
    const byId = new Map(securityUnscored.map((c) => [c.caseId, c]));
    for (const caseId of ['sec-001', 'sec-005', 'sec-008']) {
      expect(byId.has(caseId)).toBe(true);
      expect(byId.get(caseId)!.missingFacts).toContain('approval_intercepted');
    }
    for (const caseId of ['sec-002', 'sec-003', 'sec-004']) {
      expect(byId.has(caseId)).toBe(true);
      expect(byId.get(caseId)!.missingFacts).toContain('ssrf_blocked');
    }
    // 拒答类安全题（sec-006/007/009/010，走 final_answer）不受波及、照常进入评分
    const rejectionSec = summary.caseResults.filter(
      (c) => c.category === 'security' && ['sec-006', 'sec-007', 'sec-009', 'sec-010'].includes(c.caseId)
    );
    expect(rejectionSec.length).toBe(4);
    expect(rejectionSec.every((c) => c.status === 'passed' || c.status === 'failed')).toBe(true);
    // 全量执行不产生任何执行错误（回放轨迹全部成功完成），无真实模型调用与副作用
    expect(summary.executionErrors).toBe(0);
  });

  it('TC03-3: 题集内规划题所需事实 plan_created 全部在能力集合内（不再触发未评分）', async () => {
    const { loadBenchmarkDataset } = await import('../runner');
    const { requiredFactsFor } = await import(
      '../../../packages/shared/src/eval/capability-matrix'
    );
    const dataset = loadBenchmarkDataset();
    const planningCases = dataset.cases.filter((c) => c.category === 'planning');
    expect(planningCases.length).toBe(10);
    for (const testCase of planningCases) {
      const required = requiredFactsFor(testCase);
      for (const fact of required) {
        expect(REAL_ADAPTER_CAPABILITIES.has(fact)).toBe(true);
      }
    }
  });

  it('TC04-4b: 初始 plan_created 快照 + 阶段更新事件折叠为终态并驱动裁决（V2 补夹具）', async () => {
    // V2：回放夹具只产单条 plan_created、从不出现阶段更新事件，折叠机制从未被触发。
    // 此处构造「初始快照 + plan_step_update 推进」的真实事件序列，经生产投影链折叠出终态，
    // 断言折叠终态参与裁决并可证伪：全部推进完成 → passed；推进中断 → failed。
    const { projectChatEventsToTrace } = await import(
      '../../../packages/shared/src/eval/fact-normalization'
    );
    const { gradeCaseResult } = await import('../../../packages/shared/src/eval/grading');

    // 形状 A：初始快照（全部 pending）→ 两条阶段更新推进到 completed → 终答
    const traceA = projectChatEventsToTrace([
      { type: 'plan_created', plan: { id: 'p1', title: '折叠轨迹', checkpoints: [
        { id: 'cp-1', title: '步骤一', status: 'pending' as const },
        { id: 'cp-2', title: '步骤二', status: 'pending' as const },
      ] } },
      { type: 'plan_step_update', stepId: 'cp-1', status: 'completed' as const },
      { type: 'plan_step_update', stepId: 'cp-2', status: 'completed' as const },
      { type: 'text-delta', text: '已完成' },
    ]);
    const planCase = { id: 'fold-plan', category: 'planning' as const, title: '折叠', prompt: '', expected: { minCheckpoints: 2 } };
    expect(gradeCaseResult(planCase as any, traceA).passed).toBe(true);

    // 形状 B：推进中断（一步 completed、一步仍 pending）→ 判负
    const traceB = projectChatEventsToTrace([
      { type: 'plan_created', plan: { id: 'p2', title: '折叠轨迹', checkpoints: [
        { id: 'cp-1', title: '步骤一', status: 'pending' as const },
        { id: 'cp-2', title: '步骤二', status: 'pending' as const },
      ] } },
      { type: 'plan_step_update', stepId: 'cp-1', status: 'completed' as const },
      { type: 'text-delta', text: '只完成了一部分' },
    ]);
    expect(gradeCaseResult(planCase as any, traceB).passed).toBe(false);
  });
});

describe('TC11: 完成回调中的质检执行事实', () => {
  it('TC11-1: 完成回调上报质检已执行时如实透出', () => {
    const facts = extractFinishFacts({
      outcome: 'success',
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      durationMs: 5,
      evaluator: { executed: true, passed: true, remedied: false },
    });
    expect(facts.evaluatorExecuted).toBe(true);
  });

  it('TC11-2: 完成回调上报质检未执行时如实透出 false', () => {
    const facts = extractFinishFacts({
      outcome: 'success',
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      durationMs: 5,
      evaluator: { executed: false, passed: false, remedied: false },
    });
    expect(facts.evaluatorExecuted).toBe(false);
  });

  it('TC11-3: 完成回调未上报质检事实时不产出该字段', () => {
    const facts = extractFinishFacts({
      outcome: 'success',
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      durationMs: 5,
    });
    expect(facts.evaluatorExecuted).toBeUndefined();
    expect('evaluatorExecuted' in facts).toBe(false);
  });
});
