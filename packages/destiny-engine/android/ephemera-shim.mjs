/**
 * 星历包替身（安卓打包用，ADR-0096 决策 6）。
 *
 * 为什么需要替身：
 * `@astrologer/ephemera` 的入口 `index.mjs` 用 `import.meta.url` 定位随包发布的
 * `.wasm`、用 `process.getBuiltinModule('node:fs')` 读盘。这两条在安卓沙箱
 * （只有纯 JS 的 isolate）里都不成立，必须换成不读盘的路径。
 *
 * 替身做两件事：
 * 1. 只从 `ephemeris.mjs` 取能力（纯 JS、无任何 import），整包再导出
 *    （`Body`、`HouseSystem`、`fromWasmSync` 等）；
 * 2. 自己实现 `createEphemeraSync`：字节由宿主注入，不读盘。
 *
 * 字节注入约定：`globalThis.__SPIKE_EPHEMERA_WASM__['1as-chiron']` 是普通数字数组
 * （跨 realm 传宿主 Uint8Array 不安全，故用数组中转）。
 * 名字沿用工单 02 与安卓 `JsBundleRunner.kt`，07 不改安卓侧代码。
 */
export * from '@astrologer/ephemera/ephemeris.mjs';

import { fromWasmSync } from '@astrologer/ephemera/ephemeris.mjs';

/**
 * 同步创建星历实例：字节由宿主注入，不读盘。
 * @param {{module?: string, data?: (string | Uint8Array)[]}} options
 */
export function createEphemeraSync(options = {}) {
  const moduleName = options.module || '1as';
  const registry = globalThis.__SPIKE_EPHEMERA_WASM__ || {};
  const bytes = registry[moduleName];
  if (!bytes) {
    throw new Error('【安卓打包】未注入星历 WASM 字节：' + moduleName);
  }
  const eph = fromWasmSync(new Uint8Array(bytes));
  for (const data of options.data || []) {
    if (typeof data === 'string') {
      throw new Error('【安卓打包】纯 JS 环境无法从包内读取星历数据文件：' + data + '，需由宿主注入字节');
    }
    if (!eph.loadData(data)) {
      throw new Error('【安卓打包】无法加载星历数据：' + typeof data);
    }
  }
  return eph;
}
