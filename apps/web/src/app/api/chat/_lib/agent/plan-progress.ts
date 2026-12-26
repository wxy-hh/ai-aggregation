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

export interface PlanExecutionGuidanceOptions {
  /** 是否启用深度调研阶段语义推进（ADR-0103） */
  stageResearch?: boolean;
  /** 本次计划检索阶段数量（不含末步交付阶段） */
  searchStepCount?: number;
  /** 当前是否为末步交付阶段 */
  isDeliveryStep?: boolean;
  /** 本次请求全局工具调用预算 */
  maxToolCallsTotal?: number;
}

/**
 * 格式化计划上下文，供决策步感知当前阶段检查点与待完成目标。
 */
export function buildPlanExecutionGuidance(
  plan: AgentPlan,
  options?: PlanExecutionGuidanceOptions
): string {
  const lines = plan.steps.map(
    (step, idx) => `${idx + 1}. [${PLAN_STEP_STATUS_LABELS[step.status]}] ${step.title}`
  );
  if (options?.stageResearch) {
    const budgetText =
      typeof options.maxToolCallsTotal === 'number'
        ? `本次全局工具调用预算 ${options.maxToolCallsTotal} 次，单轮最多 3 次，请避免重复检索浪费预算。`
        : '';
    const fallbackR = Math.max(1, plan.steps.length - 1);
    const rawR = options.searchStepCount || fallbackR;
    const rCount = Math.max(1, rawR);
    const runningIdx = plan.steps.findIndex((s) => s.status === 'running');
    const kStage = Math.min(rCount, Math.max(1, runningIdx + 1));
    const stepRule = options.isDeliveryStep
      ? '当前为最终交付阶段：检索阶段已全部完成。如确有必须执行的工具动作本轮可调用（最多 1 轮），否则请直接简要说明「检索资料已整理完毕，开始撰写报告」并结束工具调用，系统将自动进入正式报告撰写阶段完整输出结构化报告。'
      : `当前处于第 ${kStage} / ${rCount} 个检索阶段（本次共 ${rCount} 个检索阶段，每阶段最多执行 2 轮工具调用）：请围绕当前执行中的检索阶段目标调用工具收集信息并做交叉验证。本阶段信息充分后请直接结束工具调用并简要说明已获信息（不要在此步直接撰写完整报告正文），系统将推进到下一研究环节。`;
    return [
      `【当前执行计划（${plan.title}）】：`,
      ...lines,
      '执行指引：',
      `1. ${stepRule}`,
      `2. ${budgetText}`,
    ].join('\n');
  }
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
 * 汇总一个检索阶段内所有轮次的工具执行结果（用于跨轮累计摘要，ADR-0103）：
 * 混合/异常时把未执行/失败计数放在前半部分，避免超长截断把计数截掉（修复 ADR-0102 审查遗留项 1）。
 */
export function summarizeStageToolCalls(calls: RoundToolCallInfo[]): string {
  if (calls.length === 0) return '阶段任务已完成';
  const successSummaries: string[] = [];
  let successCount = 0;
  let skipCount = 0;
  let failCount = 0;
  const skipReasons: string[] = [];
  const failReasons: string[] = [];

  for (const call of calls) {
    const trimmed = call.summary.trim();
    if (call.ok) {
      successCount++;
      if (trimmed && !successSummaries.includes(trimmed)) successSummaries.push(trimmed);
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

  if (successCount === 0 && skipCount === 0 && failCount === 0) return '阶段任务已完成';
  if (skipCount === 0 && failCount === 0) {
    if (successSummaries.length === 0) return '已完成阶段检索';
    return `已完成：${clipJoinedText(successSummaries.join('；'))}`;
  }

  const counts: string[] = [];
  if (successCount > 0) counts.push(`${successCount} 项成功`);
  if (skipCount > 0) counts.push(`${skipCount} 项未执行（${skipReasons.join('；')}）`);
  if (failCount > 0) counts.push(`${failCount} 项失败（${failReasons.join('；')}）`);

  const prefix = successCount > 0 ? '部分完成' : '未完成';
  const head = `${prefix}（${counts.join('，')}）`;
  if (successSummaries.length === 0) {
    return head.length > MAX_ROUND_SUMMARY_LENGTH
      ? `${head.slice(0, MAX_ROUND_SUMMARY_LENGTH - 3)}...`
      : head;
  }
  const budgetForDetails = MAX_ROUND_SUMMARY_LENGTH - head.length - 2;
  if (budgetForDetails <= 3) {
    return head.length > MAX_ROUND_SUMMARY_LENGTH
      ? `${head.slice(0, MAX_ROUND_SUMMARY_LENGTH - 3)}...`
      : head;
  }
  const details = successSummaries.join('；');
  const clippedDetails =
    details.length > budgetForDetails
      ? `${details.slice(0, budgetForDetails - 3)}...`
      : details;
  return `${head}：${clippedDetails}`;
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
 * reason = 'budget'（检索次数预算耗尽）或 'time_budget'（执行时间预算耗尽）时（ADR-0102 / ADR-0103）：
 * 不视为失败，诚实收口未完成检索步骤，并允许已在末步的交付步更新摘要继续进入最终撰写。
 */
export function computeSummaryEntryTransitions(
  plan: AgentPlan,
  options?: {
    reason?: 'budget' | 'time_budget' | 'default';
    /** 深度调研阶段语义推进模式：当前 running 检索步若已执行过检索则标 completed 汇总，而非 skipped */
    stageResearch?: boolean;
    stageToolSummary?: string;
    maxStepsReached?: boolean;
  }
): StepTransition[] {
  if (options?.reason === 'budget' || options?.reason === 'time_budget') {
    const budgetLabel =
      options.reason === 'time_budget' ? '执行时间已达上限' : '检索预算已达上限';
    const lastIdx = plan.steps.length - 1;
    const runIdx = plan.steps.findIndex((s) => s.status === 'running');
    if (runIdx === -1) return [];

    if (runIdx === lastIdx) {
      return [
        {
          stepId: plan.steps[runIdx].id,
          status: 'running',
          summary: `${budgetLabel}，正在基于已收集资料撰写报告`,
        },
      ];
    }

    // 若已积累本阶段检索结果摘要，预算收敛时保留明细并注明达到上限（优先保住末尾上限归因不被截断）
    const tailNote = `（${budgetLabel}，未继续补充检索）`;
    const accumulatedSummary = options.stageToolSummary?.trim();
    const budgetSummary = accumulatedSummary
      ? (() => {
          const budgetForBody = MAX_ROUND_SUMMARY_LENGTH - tailNote.length;
          const body =
            accumulatedSummary.length > budgetForBody
              ? `${accumulatedSummary.slice(0, Math.max(0, budgetForBody - 3))}...`
              : accumulatedSummary;
          return `${body}${tailNote}`;
        })()
      : `${budgetLabel}，已基于已收集信息整理`;

    const transitions: StepTransition[] = [
      {
        stepId: plan.steps[runIdx].id,
        status: 'completed',
        summary: budgetSummary,
      },
    ];
    for (let i = runIdx + 1; i < lastIdx; i++) {
      if (plan.steps[i].status === 'pending') {
        transitions.push({
          stepId: plan.steps[i].id,
          status: 'skipped',
          summary: `${budgetLabel}，未执行`,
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

  if (options?.stageResearch) {
    const runningStep = plan.steps[runningIndex];
    const hasStageTools = (runningStep.toolCallIds?.length ?? 0) > 0;
    const limitText = options.maxStepsReached
      ? '本阶段检索轮次已达上限，未执行后续补充检索'
      : '信息已充分，本阶段未执行检索';
    const transitions: StepTransition[] = [
      hasStageTools
        ? {
            stepId: runningStep.id,
            status: 'completed',
            summary: options.stageToolSummary || runningStep.summary || '已完成阶段检索',
          }
        : {
            stepId: runningStep.id,
            status: 'skipped',
            summary: limitText,
          },
    ];
    for (let i = runningIndex + 1; i < lastIndex; i++) {
      if (plan.steps[i].status === 'pending') {
        transitions.push({
          stepId: plan.steps[i].id,
          status: 'skipped',
          summary: options.maxStepsReached ? limitText : '前序检索已收敛，本阶段未执行',
        });
      }
    }
    transitions.push({
      stepId: lastStep.id,
      status: 'running',
      summary: '正在基于已收集资料撰写调研报告',
    });
    return transitions;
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
