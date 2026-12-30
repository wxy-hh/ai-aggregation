/**
 * 星座寰宇引擎入口（窄入口，ADR-0096）。
 *
 * 含盘面分析、断语组装、术语表与行运挑选；**不含星历内核** `chart-engine.ts`。
 * 星历内核依赖服务端专用 WASM 包 `@astrologer/ephemera`，只能被服务端与安卓沙箱引用，
 * 因此单独放在 `./astrology/engine` 入口，客户端组件不得引用
 * （客户端隔离守卫见 `apps/web/src/lib/astrology/chart-engine-isolation.test.ts`）。
 */
export * from './chart-facts';
export * from './chart-analysis';
export * from './interpretation';
export * from './local-report';
export * from './timezone';
export * from './transit-selection';
export * from './zh-names';
export * from './zodiac-geometry';
export * from './dictionaries';
export * from './topic';
