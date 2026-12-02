import type { BenchmarkRunSummary, CaseResult } from './types';
import type { AblationVariable } from './ablation-contract';

/**
 * 消融对照组相对基准组的差值（ADR-0071 决策 6/7）。
 *
 * 全部差值只能由执行事实推导；任一侧分母不存在时对应差值为空（不可计算），
 * 不以 0 或任何默认值替代。
 */
export interface AblationDelta {
  /** 全量通过率差值（分母为已评分题） */
  passRateDelta: number | null;
  /** 规划类子集通过率差值 */
  planningPassRateDelta: number | null;
  /** 平均端到端时延差值（毫秒，覆盖该组全部已执行题） */
  avgLatencyMsDelta: number | null;
  /** 总 Token 差值（覆盖该组全部已执行题） */
  totalTokensDelta: number | null;
  /** 差值不可计算的原因；为空表示差值均已算出 */
  unavailableReason?: string;
  /**
   * 观测缺口提示：基准组规划类题全部未评分时，守卫无从判断变量是否有生效机会。
   * 此时差值照算但必须显式提示，不得让读者把「无从判断」误读成「变量无影响」。
   */
  planningObservationGap?: string;
  /** 任一组用量含估算 */
  usageEstimated: boolean;
}

/** 基准组规划类题全部未评分时的观测缺口提示 */
export const PLANNING_OBSERVATION_GAP = '基准组规划类题全部未评分，无法判断变量是否有生效机会';

/** 规划守卫未通过时的统一原因 */
export const NO_EFFECT_REASON = '变量无生效机会：基准组规划类题未产出任何计划';

/** 规划类子集通过率；该类无已评分题时返回 null（不可计算） */
export function planningPassRate(cases: CaseResult[]): number | null {
  const planning = cases.filter((c) => c.category === 'planning');
  const scored = planning.filter((c) => c.status === 'passed' || c.status === 'failed');
  if (scored.length === 0) return null;
  return scored.filter((c) => c.status === 'passed').length / scored.length;
}

/** 基准组的规划类题中是否至少有一题真实产出计划 */
export function baselineProducedPlan(baseline: BenchmarkRunSummary): boolean {
  return baseline.caseResults
    .filter((c) => c.category === 'planning')
    .some((c) => (c.traceEvents ?? []).some((e) => e.type === 'plan_created'));
}

/**
 * 基准组的规划类题中是否存在「已评分但未产出计划」的题。
 *
 * 只有这类题才能说明变量有过生效机会却没生效；因观测能力不足而未评分的题
 * 不构成「无生效机会」的证据——那是另一种缺口。
 */
export function baselineHasScoredPlanningCase(baseline: BenchmarkRunSummary): boolean {
  return baseline.caseResults
    .filter((c) => c.category === 'planning')
    .some((c) => c.status === 'passed' || c.status === 'failed');
}

/** 保留 6 位小数，避免浮点噪声被误读为真实差异 */
function round(value: number): number {
  return Number(value.toFixed(6));
}

/**
 * 计算一个对照组相对基准组的差值。
 *
 * 规划守卫：若被测变量是 enablePlanning，而基准组的规划类题一题计划都没产出，
 * 说明该变量根本没有生效机会，此时全部差值不可计算，并给出原因——
 * 禁止在空集合上得出「关闭某节点无影响」的结论。
 */
export function computeAblationDelta(input: {
  baseline: BenchmarkRunSummary;
  control: BenchmarkRunSummary;
  /** 对照组相对基准组切换的变量；为空表示未提供，不启用变量专属守卫 */
  switchedVariable?: AblationVariable;
}): AblationDelta {
  const { baseline, control, switchedVariable } = input;
  const usageEstimated = Boolean(baseline.usageEstimated || control.usageEstimated);

  if (
    switchedVariable === 'enablePlanning' &&
    baselineHasScoredPlanningCase(baseline) &&
    !baselineProducedPlan(baseline)
  ) {
    return {
      passRateDelta: null,
      planningPassRateDelta: null,
      avgLatencyMsDelta: null,
      totalTokensDelta: null,
      unavailableReason: NO_EFFECT_REASON,
      usageEstimated,
    };
  }

  const passRateDelta =
    baseline.scoredCases > 0 && control.scoredCases > 0
      ? round(control.passRate - baseline.passRate)
      : null;

  const baselinePlanning = planningPassRate(baseline.caseResults);
  const controlPlanning = planningPassRate(control.caseResults);
  const planningPassRateDelta =
    baselinePlanning !== null && controlPlanning !== null
      ? round(controlPlanning - baselinePlanning)
      : null;

  // 基准组规划类题全部未评分 ⇒ 守卫无从判断变量是否有生效机会，
  // 差值照算但显式标注缺口，避免读者把「无从判断」误读成「变量无影响」
  const planningObservationGap =
    switchedVariable === 'enablePlanning' && !baselineHasScoredPlanningCase(baseline)
      ? PLANNING_OBSERVATION_GAP
      : undefined;

  return {
    passRateDelta,
    planningPassRateDelta,
    avgLatencyMsDelta: round(control.avgLatencyMs - baseline.avgLatencyMs),
    totalTokensDelta: control.totalTokens - baseline.totalTokens,
    ...(planningObservationGap ? { planningObservationGap } : {}),
    usageEstimated,
  };
}
