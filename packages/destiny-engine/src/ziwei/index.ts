/**
 * 紫微斗数引擎入口（窄入口，ADR-0096）。
 *
 * 包含排盘（iztro）与断语组装、格局判定；不引 `@repo/shared` 根 barrel。
 */
export * from './ziwei-chart';
export * from './compose-report';
export * from './decade';
export * from './corpus';
export * from './patterns';
export * from './patterns-ref-core';
export * from './patterns-ref-types';
export * from './patterns-dingfu';
export * from './patterns-dinggui';
export * from './patterns-dingpin';
