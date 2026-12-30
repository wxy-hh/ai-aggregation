/**
 * 八字合盘引擎入口（窄入口，ADR-0096）。
 *
 * 含双方起盘、视角适配分、断语组装与关系维度常量；
 * 不引 `@repo/shared` 根 barrel。
 */
export * from './compatibility-chart';
export * from './compose-report';
export * from './corpus';
export * from './score';
export * from './dimensions';
// CompatReport 由 compose-report 再导出，此处只补其余类型，避免重复导出歧义
export type { CompatDimension, CompatDimensionLevel, CompatViewPayload } from './types';
