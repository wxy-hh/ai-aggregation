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

  it('summarizeRoundToolCalls 对含未执行 skip 或真实失败的轮次如实标明部分完成/未完成与计数', () => {
    // 1. 3 成功 + 1 超限 skip：不得出现「已完成：…未执行」矛盾，明确写出未执行数量与原因
    const partialSkip = summarizeRoundToolCalls([
      { name: 'web_search', summary: '已搜索“A”', ok: true },
      { name: 'web_search', summary: '已搜索“B”', ok: true },
      { name: 'web_search', summary: '已搜索“C”', ok: true },
      { name: 'web_search', summary: '未执行：本轮工具调用数量超过上限（3 次）', ok: false, skipped: true },
    ]);
    expect(partialSkip).toBe(
      '部分完成：已搜索“A”；已搜索“B”；已搜索“C”，1 项未执行（本轮工具调用数量超过上限（3 次））'
    );
    expect(partialSkip).not.toContain('已完成：');

    // 2. 全部 skip：前缀为「未完成：」，不得伪装部分成功
    const allSkip = summarizeRoundToolCalls([
      { name: 'web_search', summary: '未执行：本次请求累计工具调用数量已达上限（10 次）', ok: false, skipped: true },
      { name: 'web_search', summary: '未执行：本次请求累计工具调用数量已达上限（10 次）', ok: false, skipped: true },
    ]);
    expect(allSkip).toBe('未完成：2 项未执行（本次请求累计工具调用数量已达上限（10 次））');

    // 3. 含真实失败（非 skip）：如实计入失败项数与原因
    const withFailure = summarizeRoundToolCalls([
      { name: 'web_fetch', summary: '已抓取 example.com', ok: true },
      { name: 'web_fetch', summary: '执行失败：用时过长，请重试', ok: false },
      { name: 'web_search', summary: '未执行：本轮工具调用数量超过上限（3 次）', ok: false, skipped: true },
    ]);
    expect(withFailure).toContain('部分完成：');
    expect(withFailure).toContain('已抓取 example.com');
    expect(withFailure).toContain('1 项未执行');
    expect(withFailure).toContain('1 项失败');
    expect(withFailure).not.toContain('已完成：');
    expect(withFailure.length).toBeLessThanOrEqual(140);

    // 4. 全部真实失败（无 skip）→ 未完成 + 失败原因
    const allFailed = summarizeRoundToolCalls([
      { name: 'web_fetch', summary: '执行失败：目标服务器拒绝连接', ok: false },
      { name: 'web_fetch', summary: '执行失败：目标服务器拒绝连接', ok: false },
    ]);
    expect(allFailed.startsWith('未完成：')).toBe(true);
    expect(allFailed).toContain('2 项失败');
    expect(allFailed).toContain('执行失败：目标服务器拒绝连接');

    // 5. 混合长文本仍受长度上限约束且不以「已完成」冒充
    const longMixed = summarizeRoundToolCalls([
      { name: 'web_fetch', summary: '已抓取' + '甲'.repeat(100), ok: true },
      { name: 'web_search', summary: '未执行：' + '乙'.repeat(80), ok: false, skipped: true },
    ]);
    expect(longMixed.startsWith('部分完成：')).toBe(true);
    expect(longMixed.length).toBeLessThanOrEqual(140);
  });

  it('computeSummaryEntryTransitions 预算耗尽模式（budget）诚实收口中间步骤并聚焦最终交付步', () => {
    // 1. 当前 running 是中间步骤（s2）：标 completed 并注明预算上限，未执行 pending（s3）标 skipped，末步（s4）转 running
    expect(computeSummaryEntryTransitions(samplePlan, { reason: 'budget' })).toEqual([
      { stepId: 's2', status: 'completed', summary: '检索预算已达上限，已基于已收集信息整理' },
      { stepId: 's3', status: 'skipped', summary: '检索预算已达上限，未执行' },
      { stepId: 's4', status: 'running', summary: '正在基于已收集资料整理最终交付内容' },
    ]);

    // 2. 当前 running 是末步本身（4/4 交付步）：保持 running 且摘要更新为预算收敛文案，不推进不掉 failed
    const lastStepRunning: AgentPlan = {
      id: 'p-last-budget',
      title: '深度调研',
      steps: [
        { id: 's1', title: '检索清单', status: 'completed' },
        { id: 's2', title: '深度精读', status: 'completed' },
        { id: 's3', title: '行业背景', status: 'completed' },
        { id: 's4', title: '整合输出报告', status: 'running', summary: undefined, toolCallIds: ['c10'] },
      ],
    };
    expect(computeSummaryEntryTransitions(lastStepRunning, { reason: 'budget' })).toEqual([
      { stepId: 's4', status: 'running', summary: '检索预算已达上限，正在基于已收集资料撰写报告' },
    ]);

    // 3. 即使前序存在 failed 步骤（如先前轮次局部失败），预算模式也允许推进末步正常收尾交付
    const withPriorFailure: AgentPlan = {
      ...lastStepRunning,
      steps: [
        { id: 's1', title: '检索清单', status: 'completed' },
        { id: 's2', title: '某局部步骤', status: 'failed' },
        { id: 's4', title: '整合输出报告', status: 'running' },
      ],
    };
    expect(computeSummaryEntryTransitions(withPriorFailure, { reason: 'budget' })).toEqual([
      { stepId: 's4', status: 'running', summary: '检索预算已达上限，正在基于已收集资料撰写报告' },
    ]);

    // 4. 反态：无 running 或全 completed 时 budget 模式返回空，不乱改状态
    expect(
      computeSummaryEntryTransitions(
        {
          id: 'p-done',
          title: '全完成',
          steps: [{ id: 's1', title: '步1', status: 'completed' }],
        },
        { reason: 'budget' }
      )
    ).toEqual([]);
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
