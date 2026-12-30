/**
 * 星座关注主题（关注主题只影响报告排序，不改变盘面）。
 *
 * 原先定义在 Web 页面目录 `astrology-types.ts`，引擎不能反向依赖 app，
 * 故随引擎下沉；页面目录改为从引擎包再导出（ADR-0096 决策 2）。
 */
export type AstrologyTopic = 'self' | 'love' | 'career' | 'recent';
