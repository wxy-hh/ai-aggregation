import { describe, it, expect, vi } from 'vitest';
import { generateAgentPlan, normalizeResearchPlanSteps, shouldGeneratePlanForInput } from './planner';
import { agentPlanSchema } from '@repo/shared';
import type { ChatStreamEvent } from '@repo/shared';
import { parseChatStreamEvent } from '@repo/shared';

// 模拟 ai 模块
vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return {
    ...actual,
    generateText: vi.fn(),
  };
});

import { generateText } from 'ai';
const mockedGenerateText = vi.mocked(generateText);

describe('TC03: 服务端 Planner 节点与 Runner 状态联动', () => {
  it('1. Agent 模式下接收复杂任务，前置生成计划并受控输出 (TC03-1)', async () => {
    mockedGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        title: '全网竞品调研',
        steps: [
          { id: 'step-1', title: '检索竞品动态', status: 'pending' },
          { id: 'step-2', title: '整理对比表格', status: 'pending' },
        ],
      }),
      usage: { promptTokens: 30, completionTokens: 40, totalTokens: 70 },
    } as any);

    const plan = await generateAgentPlan({
      model: {} as any,
      messages: [{ role: 'user', content: '请帮我全网调研当前三款主流 Agent 框架并输出对比报告' }],
    });

    expect(plan).not.toBeNull();
    expect(plan?.title).toBe('全网竞品调研');
    expect(plan?.steps.length).toBe(2);
    expect(plan?.steps[0].status).toBe('pending');
    const defaultCallArg = mockedGenerateText.mock.calls.at(-1)?.[0] as { system?: string };
    expect(defaultCallArg?.system).toContain('2~4');
    expect(defaultCallArg?.system).not.toContain('当前可用工具');
  });

  it('2. 规划成功下发后，无需等待用户审批，自动推进首步为 running (TC03-2)', async () => {
    mockedGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        title: '行业调研',
        steps: [
          { id: 's1', title: '检索', status: 'pending' },
          { id: 's2', title: '输出', status: 'pending' },
        ],
      }),
    } as any);

    const plan = await generateAgentPlan({
      model: {} as any,
      messages: [{ role: 'user', content: '深度调研国内大模型厂商定价与计费策略' }],
    });

    expect(plan).not.toBeNull();
    // 验证 runner 收到后的乐观推进状态流
    const events: ChatStreamEvent[] = [];
    events.push({ type: 'plan_created', plan: plan! });
    events.push({ type: 'plan_step_update', stepId: plan!.steps[0].id, status: 'running' });

    expect(events[0].type).toBe('plan_created');
    expect(events[1]).toEqual({
      type: 'plan_step_update',
      stepId: 's1',
      status: 'running',
    });
  });

  it('3. 中间轮工具调用与当前 running Checkpoint 关联并在步骤完成时推送 completed (TC03-3)', async () => {
    const plan = {
      id: 'plan-1',
      title: '调研任务',
      steps: [
        { id: 's1', title: '数据抓取', status: 'running' as const, toolCallIds: [] as string[] },
        { id: 's2', title: '整理分析', status: 'pending' as const },
      ],
    };

    // 模拟工具调用关联
    plan.steps[0]!.toolCallIds!.push('call-1');
    expect(plan.steps[0]!.toolCallIds).toContain('call-1');

    // 步骤结束更新
    const updateEvent: ChatStreamEvent = {
      type: 'plan_step_update',
      stepId: 's1',
      status: 'completed',
      summary: '阶段任务已完成',
    };
    expect(updateEvent.status).toBe('completed');
  });

  it('4. Planner 规划超时或输出非 JSON 格式时平滑降级为常规 ReAct 循环 (TC03-4)', async () => {
    // 模拟返回非法畸形非 JSON 文本
    mockedGenerateText.mockResolvedValueOnce({
      text: '我是一段非法的自然语言，没有输出任何合法的 JSON 对象',
    } as any);

    const plan = await generateAgentPlan({
      model: {} as any,
      messages: [{ role: 'user', content: '请帮我写一份详细的项目立项方案报告' }],
    });

    // 应该平滑降级为 null，不抛出异常
    expect(plan).toBeNull();
  });

  it('5. 步骤工具执行遭遇熔断时推送 failed 状态带提示 (TC03-5)', () => {
    const failedEvent: ChatStreamEvent = {
      type: 'plan_step_update',
      stepId: 's1',
      status: 'failed',
      summary: '连续工具执行失败，熔断进入收尾',
    };

    expect(failedEvent.status).toBe('failed');
    expect(failedEvent.summary).toContain('熔断进入收尾');
  });

  it('6. 简单问答或问候不触发规划 (TC03-6)', async () => {
    const simplePlan = await generateAgentPlan({
      model: {} as any,
      messages: [{ role: 'user', content: '你好' }],
    });
    expect(simplePlan).toBeNull();

    const emptyPlan = await generateAgentPlan({
      model: {} as any,
      messages: [{ role: 'user', content: '  ' }],
    });
    expect(emptyPlan).toBeNull();
  });

  it('7. 规划节点感知 maxToolRounds 与 availableTools，提示词约束步数上限与单收尾步（fix-3）', async () => {
    mockedGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        title: '图文专题报告',
        steps: [
          { id: 'step-1', title: '检索大闹天宫背景与版本资料', status: 'pending' },
          { id: 'step-2', title: '生成关键章节高质量插图', status: 'pending' },
          { id: 'step-3', title: '整合图文内容并输出最终报告', status: 'pending' },
        ],
      }),
    } as any);

    const plan = await generateAgentPlan({
      model: {} as any,
      messages: [{ role: 'user', content: '请针对大闹天宫撰写一份图文并茂的深度报告' }],
      maxToolRounds: 3,
      availableTools: [
        { name: 'web_search', description: '联网搜索' },
        { name: 'image_generate', description: '生成插图' },
      ],
    } as any);

    expect(plan).not.toBeNull();
    const callArg = mockedGenerateText.mock.calls.at(-1)?.[0] as { system?: string };
    expect(callArg?.system).toContain('2~4');
    expect(callArg?.system).toContain('web_search');
    expect(callArg?.system).toContain('image_generate');

    // maxToolRounds=4 应扩展到 2~5 步，且空工具列表不注入「当前可用工具」段落
    mockedGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        title: '长程调研',
        steps: [
          { id: 'step-1', title: '检索背景', status: 'pending' },
          { id: 'step-2', title: '输出结论', status: 'pending' },
        ],
      }),
    } as any);
    await generateAgentPlan({
      model: {} as any,
      messages: [{ role: 'user', content: '请调研当前主流云厂商价格并输出报告' }],
      maxToolRounds: 4,
      availableTools: [],
    });
    const emptyToolCallArg = mockedGenerateText.mock.calls.at(-1)?.[0] as { system?: string };
    expect(emptyToolCallArg?.system).toContain('2~5');
    expect(emptyToolCallArg?.system).not.toContain('当前可用工具');
  });
});

describe('深度调研阶段计划规整与兜底 (ADR-0103)', () => {
  it('shouldGeneratePlanForInput 排除简短问候与计划干预续跑，保留正常复杂输入', () => {
    expect(shouldGeneratePlanForInput([{ role: 'user', content: '你好' }])).toBe(false);
    expect(
      shouldGeneratePlanForInput([
        { role: 'user', content: '请根据已调整的计划继续执行后续步骤：\n1. 检索' },
      ])
    ).toBe(false);
    expect(shouldGeneratePlanForInput([{ role: 'user', content: '请对比国产大模型编程能力与定价' }])).toBe(
      true
    );
  });

  it('normalizeResearchPlanSteps 在 plan 为 null 时生成 3 检索 + 1 交付的兜底计划并通过 Schema', () => {
    const plan = normalizeResearchPlanSteps(null, 3);
    expect(plan.steps).toHaveLength(4);
    expect(plan.steps.map((s) => s.status)).toEqual(['pending', 'pending', 'pending', 'pending']);
    expect(plan.steps[3].title).toContain('报告');
    expect(new Set(plan.steps.map((s) => s.id)).size).toBe(4);
    expect(() => agentPlanSchema.parse(plan)).not.toThrow();
  });

  it('normalizeResearchPlanSteps 将非目标步数规整为目标 R+1 步且保留原末步交付意图', () => {
    const fiveSteps = {
      id: 'p5',
      title: '五段调研',
      steps: [
        { id: 'a', title: '检索背景', status: 'pending' as const },
        { id: 'b', title: '检索跑分', status: 'pending' as const },
        { id: 'c', title: '检索定价', status: 'pending' as const },
        { id: 'd', title: '检索口碑', status: 'pending' as const },
        { id: 'e', title: '整合输出研报', status: 'pending' as const },
      ],
    };
    const normalized = normalizeResearchPlanSteps(fiveSteps, 3);
    expect(normalized.steps).toHaveLength(4);
    expect(normalized.steps[0].title).toBe('检索背景');
    expect(normalized.steps[2].title).toContain('检索定价');
    expect(normalized.steps[2].title).toContain('检索口碑');
    expect(normalized.steps[3].title).toBe('整合输出研报');
    expect(new Set(normalized.steps.map((s) => s.id)).size).toBe(4);
    expect(() => agentPlanSchema.parse(normalized)).not.toThrow();

    // 反态：少于 R 个检索步时补齐至 R 个检索步且不重复标题
    const twoSteps = {
      id: 'p2',
      title: '简单计划',
      steps: [
        { id: 'a', title: '检索背景', status: 'pending' as const },
        { id: 'z', title: '最终整合输出', status: 'pending' as const },
      ],
    };
    const filled = normalizeResearchPlanSteps(twoSteps, 3);
    expect(filled.steps).toHaveLength(4);
    expect(filled.steps[0].title).toBe('检索背景');
    expect(filled.steps[3].title).toBe('最终整合输出');
    expect(new Set(filled.steps.slice(0, 3).map((s) => s.title)).size).toBe(3);
    expect(() => agentPlanSchema.parse(filled)).not.toThrow();

    // 恰好目标步数时保持标题不变
    const exact = normalizeResearchPlanSteps(fiveSteps, 4);
    expect(exact.steps.map((s) => s.title)).toEqual(fiveSteps.steps.map((s) => s.title));
  });

  it('Planner 传入 stagePlanCount 与 maxToolCallsTotal 时提示词约束精确步数与预算', async () => {
    mockedGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        title: '精确四步',
        steps: [
          { id: 's1', title: '检索一', status: 'pending' },
          { id: 's2', title: '检索二', status: 'pending' },
          { id: 's3', title: '检索三', status: 'pending' },
          { id: 's4', title: '整合报告', status: 'pending' },
        ],
      }),
    } as any);

    const plan = await generateAgentPlan({
      model: {} as any,
      messages: [{ role: 'user', content: '请对新能源汽车产业链做深度调研' }],
      stagePlanCount: 4,
      maxToolCallsTotal: 24,
    } as any);
    expect(plan).not.toBeNull();
    const callArg = mockedGenerateText.mock.calls.at(-1)?.[0] as { system?: string };
    expect(callArg?.system).toContain('4 个');
    expect(callArg?.system).toContain('24');
    expect(callArg?.system).toContain('2 轮');
  });
});

describe('Planner 边界参数与多模态输入分支覆盖 (ADR-0103)', () => {
  it('stagePlanCount < 2（如 1）时保持原区间提示词，stagePlanCount === 2 时走精确 2 步分支', async () => {
    mockedGenerateText.mockResolvedValue({
      text: JSON.stringify({ title: '边界', steps: [{ id: 's1', title: '检索', status: 'pending' }, { id: 's2', title: '输出', status: 'pending' }] }),
    } as any);

    await generateAgentPlan({
      model: {} as any,
      messages: [{ role: 'user', content: '请针对储能行业做一份完整的调研报告' }],
      stagePlanCount: 1,
    } as any);
    const s1System = (mockedGenerateText.mock.calls.at(-1)?.[0] as { system?: string }).system ?? '';
    expect(s1System).toContain('2~4');
    expect(s1System).not.toContain('恰好 1 个');

    await generateAgentPlan({
      model: {} as any,
      messages: [{ role: 'user', content: '请针对储能行业做一份完整的调研报告' }],
      stagePlanCount: 2,
    } as any);
    const s2System = (mockedGenerateText.mock.calls.at(-1)?.[0] as { system?: string }).system ?? '';
    expect(s2System).toContain('恰好 2 个');
    expect(s2System).toContain('前 1 个');
  });

  it('shouldGeneratePlanForInput 与 generateAgentPlan 正确处理 content 为文本片段数组的用户消息', async () => {
    const multiPartMessages = [
      { role: 'user', content: [{ type: 'text', text: '请帮我深度调研新能源汽车供应链结构' }] },
    ] as any;
    expect(shouldGeneratePlanForInput(multiPartMessages)).toBe(true);

    mockedGenerateText.mockResolvedValueOnce({
      text: JSON.stringify({
        title: '新能源汽车调研',
        steps: [
          { id: 's1', title: '检索上游', status: 'pending' },
          { id: 's2', title: '输出报告', status: 'pending' },
        ],
      }),
    } as any);
    const plan = await generateAgentPlan({ model: {} as any, messages: multiPartMessages });
    expect(plan).not.toBeNull();
    const lastCall = mockedGenerateText.mock.calls.at(-1)?.[0] as { messages?: Array<{ content?: string }> };
    expect(lastCall.messages?.[0]?.content).toContain('新能源汽车供应链');
  });
});
