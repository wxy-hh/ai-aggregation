/**
 * 安卓离线命理应用 · 引擎打包脚本（工单 07 入库版）。
 *
 * 目的：把五个学科的引擎从 `packages/destiny-engine` 打成纯 JS 脚本，供安卓沙箱执行。
 * 与工单 02 的试验脚本（`.scratch/android-app/spike/lib/bundle.mjs`）保持同一套打包参数，
 * 差别只有三处：引擎来源改为引擎包子路径、去掉 `process.env` 内联、星历别名指向引擎包内替身。
 *
 * 关键处理：
 * 1. 路径别名：`@/` → apps/web/src（验证入口要引黄金样例）、`@repo/destiny-engine/*` → 引擎包、
 *    `@repo/shared/*` → 共享包子路径。用 esbuild 插件显式接管（入口在 tooling/ 下，
 *    Node 解析走不到工作区包的 node_modules）。
 * 2. `@astrologer/ephemera` 的入口 index.mjs 靠 import.meta.url 找盘、靠
 *    process.getBuiltinModule('node:fs') 读文件，纯 JS 环境里必挂。这里改指向
 *    `packages/destiny-engine/android/ephemera-shim.mjs`（只取 ephemeris.mjs 的能力，
 *    自己实现 createEphemeraSync 读宿主注入的字节）。
 * 3. node: 内置模块桩掉并记录 —— 若引擎路径真的需要，会在报告里显式列出。
 */

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const WEB_SRC = path.join(REPO, 'apps/web/src');
const SHARED_SRC = path.join(REPO, 'packages/shared/src');
const ENGINE_SRC = path.join(REPO, 'packages/destiny-engine/src');
const EPHEMERA_SHIM = path.join(REPO, 'packages/destiny-engine/android/ephemera-shim.mjs');

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

/** 五个模块的入口与元信息 */
export const MODULES = [
  { id: 'bazi', label: '八字', entry: 'entries/bazi.ts' },
  { id: 'ziwei', label: '紫微斗数', entry: 'entries/ziwei.ts' },
  { id: 'qimen', label: '奇门遁甲', entry: 'entries/qimen.ts' },
  { id: 'astrology', label: '星座寰宇', entry: 'entries/astrology.ts' },
  { id: 'compatibility', label: '八字合盘', entry: 'entries/compatibility.ts' },
];

/**
 * 补全模块路径的扩展名：绝对路径交给 esbuild 时不会自动补 `.ts`，
 * 这里按「原样 → .ts → .tsx → /index.ts」顺序找第一个存在的文件。
 */
function resolveWithExt(basePath) {
  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    path.join(basePath, 'index.ts'),
    path.join(basePath, 'index.tsx'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return basePath;
}

/**
 * 共享包子路径导出 → 包内源文件（与 packages/shared/package.json 的 exports 保持一致）。
 * birth-time 的文件在 birthplace/ 下，不能按子路径名直接拼路径。
 */
const SHARED_SUBPATHS = {
  'server': 'server.ts',
  'bazi-analysis': 'bazi-analysis/index.ts',
  'bazi-analysis-types': 'bazi-analysis-types.ts',
  'bazi-chart': 'bazi-chart.ts',
  'lunar-calendar': 'lunar-calendar.ts',
  'decade-fortune': 'decade-fortune.ts',
  'birth-time': 'birthplace/birth-time.ts',
  'ziwei-glossary': 'ziwei-glossary.ts',
  'destiny-report': 'destiny-report.ts',
  'compatibility-contract': 'compatibility-contract.ts',
  'qimen': 'qimen/index.ts',
};

/**
 * 路径别名 + Node 内置桩 + 星历替换插件。
 * @param {{nodeStubs: string[]}} sink 记录被桩掉的 node: 模块
 */
function aliasPlugin(sink) {
  return {
    name: 'android-engine-alias',
    setup(build) {
      // 引擎包子路径 → 引擎包源码
      build.onResolve({ filter: /^@repo\/destiny-engine\// }, (args) => ({
        path: resolveWithExt(path.join(ENGINE_SRC, args.path.replace('@repo/destiny-engine/', ''))),
      }));

      // @repo/shared 与其子路径 → packages/shared/src
      build.onResolve({ filter: /^@repo\/shared$/ }, () => ({
        path: resolveWithExt(path.join(SHARED_SRC, 'index.ts')),
      }));
      build.onResolve({ filter: /^@repo\/shared\// }, (args) => {
        const sub = args.path.replace('@repo/shared/', '');
        return { path: resolveWithExt(path.join(SHARED_SRC, SHARED_SUBPATHS[sub] ?? sub)) };
      });

      // @/ → apps/web/src（验证入口要引黄金样例的输入与投影）
      build.onResolve({ filter: /^@\// }, (args) => ({
        path: resolveWithExt(path.join(WEB_SRC, args.path.slice(2))),
      }));

      // node: 内置模块 → 桩，并记录
      build.onResolve({ filter: /^node:/ }, (args) => {
        sink.nodeStubs.push(args.path);
        return { path: args.path, namespace: 'node-stub' };
      });
      build.onLoad({ filter: /.*/, namespace: 'node-stub' }, (args) => ({
        contents: `
          const missing = (name) => { throw new Error('【引擎打包】该引擎路径需要 Node 内置模块 ' + name + '，纯 JS 环境不可用'); };
          module.exports = new Proxy({}, { get: (_t, key) => missing(${JSON.stringify(args.path)} + '#' + String(key)) });
        `,
        loader: 'js',
      }));

      // @astrologer/ephemera → 引擎包内的星历替身（不读盘，用宿主注入的 WASM 字节）
      build.onResolve({ filter: /^@astrologer\/ephemera$/ }, () => ({
        path: EPHEMERA_SHIM,
      }));
    },
  };
}

/**
 * 打包单个模块。
 * @param {{id: string, entry: string}} mod
 * @param {{minify: boolean, outDir: string}} opts
 */
export async function bundleModule(mod, opts) {
  const sink = { nodeStubs: [] };
  const outfile = path.join(opts.outDir, `${mod.id}${opts.minify ? '.min' : ''}.iife.js`);
  const result = await esbuild.build({
    entryPoints: [path.join(HERE, mod.entry)],
    outfile,
    bundle: true,
    format: 'iife',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    conditions: ['import', 'default'],
    target: 'es2019',
    minify: opts.minify,
    metafile: true,
    legalComments: 'none',
    logLevel: 'warning',
    plugins: [aliasPlugin(sink)],
  });
  return {
    outfile,
    bytes: fs.statSync(outfile).size,
    nodeStubs: sink.nodeStubs,
    metafile: result.metafile,
  };
}

/** 定位星历 WASM 文件（1as-chiron = 1 角秒精度 + 凯龙，与生产一致） */
export function resolveEphemeraWasm() {
  const requireFromEngine = createRequire(path.join(ENGINE_SRC, 'index.js'));
  const pkgJson = requireFromEngine.resolve('@astrologer/ephemera/package.json');
  const file = path.join(path.dirname(pkgJson), 'wasm/ephemeris-1as-chiron.wasm');
  if (!fs.existsSync(file)) {
    throw new Error(`找不到星历 WASM：${file}`);
  }
  return file;
}
