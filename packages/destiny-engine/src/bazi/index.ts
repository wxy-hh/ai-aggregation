/**
 * 八字断语组装引擎入口（窄入口，ADR-0096）。
 *
 * 只再导出八字断语组装与起盘上下文相关的公开函数与类型，
 * 不引 `@repo/shared` 根 barrel（根 barrel 会把 490K 出生城市库拖进 bundle）。
 */
export * from './chart-corpus';
export * from './compose-report';
export * from './context';
export * from './corpus-types';
export * from './fortune-corpus';
export * from './year-facts';
