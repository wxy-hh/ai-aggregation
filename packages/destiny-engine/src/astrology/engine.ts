/**
 * 星座星历内核入口（服务端专用）。
 *
 * `chart-engine.ts` 依赖服务端专用 WASM 星历包 `@astrologer/ephemera`
 * （其入口靠 `import.meta.url` 找盘、靠 `process.getBuiltinModule('node:fs')` 读文件，
 * 纯 JS 环境不可用；安卓侧由打包脚本别名到 `packages/destiny-engine/android/ephemera-shim.mjs`）。
 * 客户端组件一律不得引用本入口。
 */
export * from './chart-engine';
