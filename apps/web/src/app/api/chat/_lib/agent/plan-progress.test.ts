import { describe, expect, it } from 'vitest';
import type { AgentPlan } from '@repo/shared';
import {
  buildPlanExecutionGuidance,
  buildPlanSummaryGuidance,
  computeSummaryEntryTransitions,
  computeToolRoundStepTransitions,
  summarizeRoundToolCalls,
} from './plan-progress';

describe('plan-progress 计划注入与状态推进纯函数', () => {
  const samplePlan: AgentPlan = {
    id: 'plan-1',
    title: '大闹天宫报告',
    steps: [
      { id: 's1', title: '检索背景资料', status: 'completed' },
      { id: 's2', title: '生成关键插图', status: 'running', toolCallIds: ['c1'] },
      { id: 's3', title: '核对补充线索', status: 'pending' },
      { id: 's4', title: '撰写最终图文报告', status: 'pending' },
    ],
  };

  it('buildPlanExecutionGuidance 与 buildPlanSummaryGuidance 正确输出中文计划状态引导', () => {
    const execText = buildPlanExecutionGuidance({
      id: 'p-all',
      title: '全状态计划',
      steps: [
        { id: '1', title: '步1', status: 'completed' },
        { id: '2', title: '步2', status: 'running' },
        { id: '3', title: '步3', status: 'pending' },
        { id: '4', title: '步4', status: 'failed' },
        { id: '5', title: '步5', status: 'skipped' },
      ],
    });
    expect(execText).toContain('【当前执行计划（全状态计划）】');
    expect(execText).toContain('[已完成] 步1');
    expect(execText).toContain('[当前执行中] 步2');
    expect(execText).toContain('[待执行] 步3');
    expect(execText).toContain('[失败] 步4');
    expect(execText).toContain('[已跳过] 步5');
    expect(execText).toContain('优先调用合适工具推进');

    const summaryText = buildPlanSummaryGuidance(samplePlan);
    expect(summaryText).toContain('【最终交付计划核对（大闹天宫报告）】');
    expect(summaryText).toContain('撰写最终图文报告');
  });

  it('summarizeRoundToolCalls 汇总并去重多工具结果，空列表/超长文本正常处理', () => {
    expect(summarizeRoundToolCalls([])).toBe('阶段任务已完成');
    expect(summarizeRoundToolCalls([{ name: 'web_search', summary: ' ', ok: true }])).toBe(
      '阶段任务已完成'
    );
    expect(
      summarizeRoundToolCalls([
        { name: 'image_generate', summary: '已生成图片 A', ok: true },
        { name: 'image_generate', summary: '已生成图片 A', ok: true },
        { name: 'image_generate', summary: '已生成图片 B', ok: true },
      ])
    ).toBe('已完成：已生成图片 A；已生成图片 B');

    const exactLimit = '乙'.repeat(140);
    expect(summarizeRoundToolCalls([{ name: 'web_fetch', summary: exactLimit, ok: true }])).toBe(
      `已完成：${exactLimit}`
    );

    const longText = '甲'.repeat(160);
    const clipped = summarizeRoundToolCalls([{ name: 'web_fetch', summary: longText, ok: true }]);
    expect(clipped.startsWith('已完成：')).toBe(true);
    expect(clipped.endsWith('...')).toBe(true);
    expect(clipped.length).toBeLessThanOrEqual(4 + 140);
  });

  it('computeToolRoundStepTransitions 完成当前 running 并跳过已 skipped 步骤激活下一个 pending', () => {
    const planWithSkipped: AgentPlan = {
      id: 'p2',
      title: '跳步测试',
      steps: [
        { id: 's1', title: '步1', status: 'running' },
        { id: 's2', title: '步2', status: 'skipped' },
        { id: 's3', title: '步3', status: 'pending' },
      ],
    };

    expect(
      computeToolRoundStepTransitions(planWithSkipped, [
        { name: 'web_search', summary: '检索 5 条', ok: true },
      ])
    ).toEqual([
      { stepId: 's1', status: 'completed', summary: '已完成：检索 5 条' },
      { stepId: 's3', status: 'running' },
    ]);

    // 后面无 pending 步骤时只完成当前步
    const noPendingAfter: AgentPlan = {
      id: 'p3',
      title: '末尾已跳过',
      steps: [
        { id: 's1', title: '步1', status: 'running' },
        { id: 's2', title: '步2', status: 'skipped' },
      ],
    };
    expect(
      computeToolRoundStepTransitions(noPendingAfter, [{ name: 't', summary: '完成', ok: true }])
    ).toEqual([{ stepId: 's1', status: 'completed', summary: '已完成：完成' }]);

    // 已在末步或无 running 时返回空
    expect(
      computeToolRoundStepTransitions(
        {
          id: 'p4',
          title: '末步',
          steps: [
            { id: 's1', title: '步1', status: 'completed' },
            { id: 's2', title: '步2', status: 'running' },
          ],
        },
        [{ name: 't', summary: '完成', ok: true }]
      )
    ).toEqual([]);
  });

  it('computeSummaryEntryTransitions 依据当前步骤是否执行过工具诚实收敛并激活最终交付步', () => {
    // 当前 running 步 s2 有 toolCallIds -> completed，s3 pending -> skipped，末步 s4 -> running
    expect(computeSummaryEntryTransitions(samplePlan)).toEqual([
      { stepId: 's2', status: 'completed', summary: '阶段任务已完成' },
      { stepId: 's3', status: 'skipped', summary: '信息已充分，直接进入最终交付' },
      { stepId: 's4', status: 'running', summary: '正在整理素材并生成最终交付内容' },
    ]);

    // 当前 running 步无 toolCallIds -> skipped，且中间已是 skipped 的步不重复下发
    const noToolInRunning: AgentPlan = {
      id: 'p-notool',
      title: '空步骤收敛',
      steps: [
        { id: 's1', title: '检索', status: 'completed' },
        { id: 's2', title: '补充核对', status: 'running' },
        { id: 's3', title: '已手动跳过', status: 'skipped' },
        { id: 's4', title: '最终交付', status: 'pending' },
      ],
    };
    expect(computeSummaryEntryTransitions(noToolInRunning)).toEqual([
      { stepId: 's2', status: 'skipped', summary: '信息已充分，直接进入最终交付' },
      { stepId: 's4', status: 'running', summary: '正在整理素材并生成最终交付内容' },
    ]);

    // 存在 failed、已在末步、无 running 或末步非 pending 时返回空
    expect(
      computeSummaryEntryTransitions({
        ...samplePlan,
        steps: [{ id: 's1', title: '步1', status: 'failed' }, samplePlan.steps[1], samplePlan.steps[3]],
      })
    ).toEqual([]);
    expect(
      computeSummaryEntryTransitions({
        id: 'p-last',
        title: '已在末步',
        steps: [
          { id: 's1', title: '步1', status: 'completed' },
          { id: 's2', title: '步2', status: 'running' },
        ],
      })
    ).toEqual([]);
    expect(
      computeSummaryEntryTransitions({
        id: 'p-last-skip',
        title: '末步已跳过',
        steps: [
          { id: 's1', title: '步1', status: 'running' },
          { id: 's2', title: '步2', status: 'skipped' },
        ],
      })
    ).toEqual([]);
  });
});
