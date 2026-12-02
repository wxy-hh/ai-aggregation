/**
 * 真实 Case Executor 适配器的开关透传与生效验证（ADR-0071 决策 4/6）
 *
 * 本文件只验证「开关传到了执行端」与「开关真的改变了执行行为」两件事：
 * - 基准配置：前置规划节点发生，轨迹含 plan_created，探针回报 enablePlanning=true；
 * - 无规划配置：前置规划节点不发生，轨迹不含 plan_created，探针回报 enablePlanning=false。
 *
 * 全程不调真实模型：ai 模块的 streamText / generateText 被 mock 替换，
 * 凭据用 vi.stubEnv 补一个假键（沿用 agent-baseline.eval.test.ts 的既有做法）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { streamTextMock, generateTextMock } = vi.hoisted(() => {
  return { streamTextMock: vi.fn(), generateTextMock: vi.fn() };
});

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return {
    ...actual,
    streamText: streamTextMock,
    generateText: generateTextMock,
  };
});

import { createRealAgentAdapter } from './real-adapter';
import { BASELINE_ABLATION_CONFIG } from '../../../../../packages/shared/src/eval/ablation-contract';
import type { BenchmarkCase } from '../../../../../packages/shared/src/eval/types';

/** 构造规划类用例；提示词长度 ≥ 8 字，避开规划器的短问候短路（planner.ts:54-60） */
const PLANNING_CASE: BenchmarkCase = {
  id: 'plan-001',
  category: 'planning',
  title: '规划类用例',
  prompt: '请把这份季度增长方案拆解成可执行的阶段计划',
  expected: { minCheckpoints: 2 },
};

/** 规划器输出的合法计划 JSON */
const PLAN_JSON = JSON.stringify({
  title: '测试计划',
  steps: [
    { id: 'step-1', title: '阶段一', status: 'pending' },
    { id: 'step-2', title: '阶段二', status: 'pending' },
  ],
});

/** 构造 mock 的模型流式返回 */
function makeMockStreamResult(text = '已完成本阶段工作') {
  return {
    fullStream: (async function* () {
      yield { type: 'text-delta', text };
    })(),
    toolCalls: Promise.resolve([]),
    usage: Promise.resolve({ inputTokens: 20, outputTokens: 10, totalTokens: 30 }),
    finishReason: Promise.resolve('stop'),
    response: Promise.resolve({ id: 'mock_resp_1', messages: [] }),
  };
}

describe('TC07: 真实适配器按配置启停前置规划', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // 凭据只用于让 createProvider 通过校验，模型调用已被 mock 替换
    vi.stubEnv('DEEPSEEK_MODEL', 'test-deepseek-key');
    generateTextMock.mockResolvedValue({ text: PLAN_JSON });
    streamTextMock.mockImplementation(() => makeMockStreamResult());
  });

  it('TC07-1: 基准配置下前置规划节点被触发', async () => {
    const adapter = createRealAgentAdapter(BASELINE_ABLATION_CONFIG);
    await adapter.executeCase(PLANNING_CASE);
    expect(generateTextMock.mock.calls.length).toBeGreaterThanOrEqual(1);
    const planningCall = generateTextMock.mock.calls[0][0] as { messages: unknown[] };
    expect(JSON.stringify(planningCall.messages)).toContain('请针对以下用户请求制定阶段执行计划');
  });

  it('TC07-2: 基准配置下轨迹含 plan_created 事件', async () => {
    const adapter = createRealAgentAdapter(BASELINE_ABLATION_CONFIG);
    const execution = await adapter.executeCase(PLANNING_CASE);
    expect(execution.traceEvents.some((e) => e.type === 'plan_created')).toBe(true);
  });

  it('TC07-3: 无规划配置下不发生规划调用', async () => {
    const adapter = createRealAgentAdapter({ ...BASELINE_ABLATION_CONFIG, enablePlanning: false });
    await adapter.executeCase(PLANNING_CASE);
    expect(generateTextMock.mock.calls.length).toBe(0);
  });

  it('TC07-4: 无规划配置下轨迹不含 plan_created 事件', async () => {
    const adapter = createRealAgentAdapter({ ...BASELINE_ABLATION_CONFIG, enablePlanning: false });
    const execution = await adapter.executeCase(PLANNING_CASE);
    expect(execution.traceEvents.some((e) => e.type === 'plan_created')).toBe(false);
  });

  it('TC07-5: 探针回报执行端实际收到的配置', async () => {
    // 两种配置都要覆盖：只测无规划配置时，「显式传基准配置被实现覆盖」这一回归抓不住
    const noPlanning = { ...BASELINE_ABLATION_CONFIG, enablePlanning: false };
    const noPlanningAdapter = createRealAgentAdapter(noPlanning);
    const noPlanningExecution = await noPlanningAdapter.executeCase(PLANNING_CASE);
    expect(noPlanningExecution.appliedConfig).toEqual(noPlanning);

    const baselineAdapter = createRealAgentAdapter(BASELINE_ABLATION_CONFIG);
    const baselineExecution = await baselineAdapter.executeCase(PLANNING_CASE);
    expect(baselineExecution.appliedConfig).toEqual(BASELINE_ABLATION_CONFIG);
  });

  it('TC07-6: 无参创建时探针回报基准态配置', async () => {
    const adapter = createRealAgentAdapter();
    const execution = await adapter.executeCase(PLANNING_CASE);
    expect(execution.appliedConfig).toEqual(BASELINE_ABLATION_CONFIG);
  });

  it('TC07-7: 适配器声明的可达变量与原因', () => {
    const adapter = createRealAgentAdapter();
    const reachability = adapter.variableReachability;
    expect(reachability).toBeDefined();
    expect([...(reachability!.supportedVariables)]).toEqual(['enablePlanning']);
    expect(reachability!.unsupportedReasons?.disableRerank?.length).toBeGreaterThan(0);
    expect(reachability!.unsupportedReasons?.disableEvaluator?.length).toBeGreaterThan(0);
  });

  it('TC07-8: 质检执行事实为布尔值而非缺省', async () => {
    // 两种配置都要覆盖：无规划路径若把质检事实恒置缺省，本用例必须能发现
    const baselineAdapter = createRealAgentAdapter(BASELINE_ABLATION_CONFIG);
    const baselineExecution = await baselineAdapter.executeCase(PLANNING_CASE);
    expect(typeof baselineExecution.evaluatorExecuted).toBe('boolean');
    expect(baselineExecution.evaluatorExecuted).toBe(false);

    const noPlanningAdapter = createRealAgentAdapter({
      ...BASELINE_ABLATION_CONFIG,
      enablePlanning: false,
    });
    const noPlanningExecution = await noPlanningAdapter.executeCase(PLANNING_CASE);
    expect(typeof noPlanningExecution.evaluatorExecuted).toBe('boolean');
    expect(noPlanningExecution.evaluatorExecuted).toBe(false);
  });
});
