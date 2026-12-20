/**
 * 消融实验的架构变量契约（ADR-0071）
 *
 * 三个开关构成一个消融组的完整配置快照；组与组之间的差异只能来自开关取值，
 * 不得来自任何偏置常量。开关集合在契约层固定，扩展变量必须同时更新本文件与
 * 适配器的可达性声明。
 */

/** 消融实验可切换的架构变量 */
export type AblationVariable = 'disableRerank' | 'disableEvaluator' | 'enablePlanning';

/** 全部可切换变量的有序列表；契约校验以此为唯一合法开关键集合 */
export const ABLATION_VARIABLES: readonly AblationVariable[] = [
  'disableRerank',
  'disableEvaluator',
  'enablePlanning',
];

/** 一个消融组的配置快照：三个开关的取值 */
export type AblationConfigSnapshot = Record<AblationVariable, boolean>;

/** 基准态配置：关闭精排=否、关闭质检=否、启用规划=是 */
export const BASELINE_ABLATION_CONFIG: AblationConfigSnapshot = Object.freeze({
  disableRerank: false,
  disableEvaluator: false,
  enablePlanning: true,
});

/** 浅拷贝出基准态配置，避免调用方改动常量 */
export function baselineAblationConfig(): AblationConfigSnapshot {
  return { ...BASELINE_ABLATION_CONFIG };
}

/**
 * 列出两组配置之间不同的开关。
 * 差集为空表示两组配置等价；差集长度大于 1 表示一次改了多个变量，不是严格对照。
 */
export function ablationConfigDiff(
  a: AblationConfigSnapshot,
  b: AblationConfigSnapshot
): AblationVariable[] {
  return ABLATION_VARIABLES.filter((key) => a[key] !== b[key]);
}
