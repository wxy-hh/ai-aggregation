import type { AgentPlan, PlanStepStatus } from '@repo/shared';

export interface StepTransition {
  stepId: string;
  status: PlanStepStatus;
  summary?: string;
}

export interface RoundToolCallInfo {
  name: string;
  summary: string;
  ok: boolean;
  /** 是否被治理规则跳过未执行（区别于真实执行失败，ADR-0102） */
  skipped?: boolean;
}

const PLAN_STEP_STATUS_LABELS: Record<PlanStepStatus, string> = {
  completed: '已完成',
  running: '当前执行中',
  pending: '待执行',
  failed: '失败',
  skipped: '已跳过',
};

const MAX_ROUND_SUMMARY_LENGTH = 140;

/**
 * 格式化计划上下文，供决策步感知当前阶段检查点与待完成目标。
 */
export function buildPlanExecutionGuidance(plan: AgentPlan): string {
  const lines = plan.steps.map(
    (step, idx) => `${idx + 1}. [${PLAN_STEP_STATUS_LABELS[step.status]}] ${step.title}`
  );
  return [
    `【当前执行计划（${plan.title}）】：`,
    ...lines,
    '执行指引：',
    '1. 若当前或后续仍有需要调用工具收集信息/生成素材的步骤，请优先调用合适工具推进，不要在信息采集未完成前过早停止工具调用；',
    '2. 当所有工具执行步骤完成后，直接结束工具调用，系统将自动进入最终整理与交付阶段。',
  ].join('\n');
}

/**
 * 格式化计划目标，供独立收尾步紧扣既定交付要求输出完整内容。
 */
export function buildPlanSummaryGuidance(plan: AgentPlan): string {
  const lines = plan.steps.map(
    (step, idx) => `${idx + 1}. [${PLAN_STEP_STATUS_LABELS[step.status]}] ${step.title}`
  );
  return [
    `【最终交付计划核对（${plan.title}）】：`,
    ...lines,
    '请紧扣上述已规划目标与各阶段收集到的事实或产出，完整完成最终整理与交付，不要遗漏最终交付要求。',
  ].join('\n');
}

const clipJoinedText = (joined: string): string =>
  joined.length > MAX_ROUND_SUMMARY_LENGTH
    ? `${joined.slice(0, MAX_ROUND_SUMMARY_LENGTH - 3)}...`
    : joined;

/**
 * 汇总单轮工具执行摘要（支持多工具并发调用结果汇总，去重并限制展示长度）。
 * 含未执行（skip）或真实失败子项时不再冠以「已完成：」，改为如实标明完成/未执行/失败计数与原因（ADR-0102）。
 */
export function summarizeRoundToolCalls(calls: RoundToolCallInfo[]): string {
  if (calls.length === 0) return '阶段任务已完成';
  const summaries: string[] = [];
  let successCount = 0;
  let skipCount = 0;
  let failCount = 0;
  const skipReasons: string[] = [];
  const failReasons: string[] = [];

  for (const call of calls) {
    const trimmed = call.summary.trim();
    if (trimmed && !summaries.includes(trimmed)) {
      summaries.push(trimmed);
    }
    if (call.ok) {
      successCount++;
    } else if (call.skipped) {
      skipCount++;
      const reason = (trimmed || '超出调用限制').replace(/^未执行：/, '');
      if (!skipReasons.includes(reason)) skipReasons.push(reason);
    } else {
      failCount++;
      const reason = trimmed || '工具执行异常';
      if (!failReasons.includes(reason)) failReasons.push(reason);
    }
  }
  if (summaries.length === 0) return '阶段任务已完成';

  const successSummaries: string[] = [];
  for (const call of calls) {
    const trimmed = call.summary.trim();
    if (call.ok && trimmed && !successSummaries.includes(trimmed)) {
      successSummaries.push(trimmed);
    }
  }

  if (skipCount === 0 && failCount === 0) {
    return `已完成：${clipJoinedText(summaries.join('；'))}`;
  }

  const parts: string[] = [];
  if (successSummaries.length > 0) parts.push(successSummaries.join('；'));
  else if (successCount > 0) parts.push(`完成 ${successCount} 项`);
  if (skipCount > 0) parts.push(`${skipCount} 项未执行（${skipReasons.join('；')}）`);
  if (failCount > 0) parts.push(`${failCount} 项失败（${failReasons.join('；')}）`);
  const prefix = successCount > 0 ? '部分完成：' : '未完成：';
  const fullText = `${prefix}${parts.join('，')}`;
  return fullText.length > MAX_ROUND_SUMMARY_LENGTH
    ? `${fullText.slice(0, MAX_ROUND_SUMMARY_LENGTH - 3)}...`
    : fullText;
}

/**
 * 计算单轮工具执行完毕后的步骤推进迁移。
 * 当处于最后一步时不再向后推进（保留质检自愈复用最后一步的契约）。
 */
export function computeToolRoundStepTransitions(
  plan: AgentPlan,
  roundCalls: RoundToolCallInfo[]
): StepTransition[] {
  const runningIndex = plan.steps.findIndex((s) => s.status === 'running');
  if (runningIndex === -1 || runningIndex >= plan.steps.length - 1) {
    return [];
  }

  const transitions: StepTransition[] = [
    {
      stepId: plan.steps[runningIndex].id,
      status: 'completed',
      summary: summarizeRoundToolCalls(roundCalls),
    },
  ];

  const nextPending = plan.steps.find((s, idx) => idx > runningIndex && s.status === 'pending');
  if (nextPending) {
    transitions.push({
      stepId: nextPending.id,
      status: 'running',
    });
  }

  return transitions;
}

/**
 * 计算进入收尾步（Summary）前的计划状态流转：
 * 工具调用已提前收敛时，诚实收口未经历工具的中间步骤，并将最终交付步推进为 running，
 * 避免报告撰写期间停在旧步骤、结束后反把最终交付步骤标为「已略过」。
 * reason = 'budget' 时（检索预算耗尽降级交付，ADR-0102）：不视为失败，诚实收口未完成检索步骤，
 * 并允许已在末步的交付步更新摘要继续进入最终撰写。
 */
export function computeSummaryEntryTransitions(
  plan: AgentPlan,
  options?: { reason?: 'budget' | 'default' }
): StepTransition[] {
  if (options?.reason === 'budget') {
    const lastIdx = plan.steps.length - 1;
    const runIdx = plan.steps.findIndex((s) => s.status === 'running');
    if (runIdx === -1) return [];

    if (runIdx === lastIdx) {
      return [
        {
          stepId: plan.steps[runIdx].id,
          status: 'running',
          summary: '检索预算已达上限，正在基于已收集资料撰写报告',
        },
      ];
    }

    const transitions: StepTransition[] = [
      {
        stepId: plan.steps[runIdx].id,
        status: 'completed',
        summary: '检索预算已达上限，已基于已收集信息整理',
      },
    ];
    for (let i = runIdx + 1; i < lastIdx; i++) {
      if (plan.steps[i].status === 'pending') {
        transitions.push({
          stepId: plan.steps[i].id,
          status: 'skipped',
          summary: '检索预算已达上限，未执行',
        });
      }
    }
    const lastStep = plan.steps[lastIdx];
    if (lastStep.status === 'pending') {
      transitions.push({
        stepId: lastStep.id,
        status: 'running',
        summary: '正在基于已收集资料整理最终交付内容',
      });
    }
    return transitions;
  }

  if (plan.steps.some((s) => s.status === 'failed')) {
    return [];
  }

  const lastIndex = plan.steps.length - 1;
  const runningIndex = plan.steps.findIndex((s) => s.status === 'running');
  if (runningIndex === -1 || runningIndex >= lastIndex) {
    return [];
  }

  const lastStep = plan.steps[lastIndex];
  if (lastStep.status !== 'pending') {
    return [];
  }

  const transitions: StepTransition[] = [];
  const runningStep = plan.steps[runningIndex];
  const ranToolsInRunningStep = (runningStep.toolCallIds?.length ?? 0) > 0;
  transitions.push({
    stepId: runningStep.id,
    status: ranToolsInRunningStep ? 'completed' : 'skipped',
    summary: ranToolsInRunningStep ? '阶段任务已完成' : '信息已充分，直接进入最终交付',
  });

  for (let i = runningIndex + 1; i < lastIndex; i++) {
    if (plan.steps[i].status === 'pending') {
      transitions.push({
        stepId: plan.steps[i].id,
        status: 'skipped',
        summary: '信息已充分，直接进入最终交付',
      });
    }
  }

  transitions.push({
    stepId: lastStep.id,
    status: 'running',
    summary: '正在整理素材并生成最终交付内容',
  });

  return transitions;
}
