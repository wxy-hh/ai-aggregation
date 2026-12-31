/**
 * 安卓打包脚本（工单 07 入库版，工单 08 加真实入口与引擎版本）。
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
 * 4. 工单 08：构建期注入 `__ENGINE_VERSION__`（引擎包版本 + 本 bundle 输入内容哈希），
 *    Kotlin 不手写版本号；为此打两遍 —— 第一遍拿输入清单，第二遍注入版本落盘。
 */

import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const WEB_SRC = path.join(REPO, 'apps/web/src');
const SHARED_SRC = path.join(REPO, 'packages/shared/src');
const ENGINE_SRC = path.join(REPO, 'packages/destiny-engine/src');
const ENGINE_PKG = path.join(REPO, 'packages/destiny-engine/package.json');
const EPHEMERA_SHIM = path.join(REPO, 'packages/destiny-engine/android/ephemera-shim.mjs');
const CITY_LIBRARY = path.join(REPO, 'packages/shared/src/birthplace/birthplaces.generated.json');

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

/** 只给 Node 用的辅助入口（投影函数与黄金样例输入），不进 assets */
export const AUXILIARY_ENTRIES = [
  { id: 'projection', label: '投影辅助', entry: 'entries/projection.ts' },
  { id: 'golden', label: '黄金样例输入', entry: 'entries/golden.ts' },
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
 * 引擎版本：引擎包版本 + 本 bundle 输入内容哈希前 12 位。
 *
 * 内容寻址 —— 引擎源码或入口变了，版本就变；同一份源码打出来的版本永远一样。
 * 构建期注入 bundle（`__ENGINE_VERSION__`），Kotlin 侧不手写。
 */
export function engineVersionFor(metafile) {
  const pkg = JSON.parse(fs.readFileSync(ENGINE_PKG, 'utf8'));
  const hash = crypto.createHash('sha256');
  for (const file of Object.keys(metafile.inputs).sort()) {
    hash.update(file);
    hash.update('\0');
    const abs = path.resolve(REPO, file);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      hash.update(fs.readFileSync(abs));
    }
    hash.update('\0');
  }
  return `${pkg.version}+${hash.digest('hex').slice(0, 12)}`;
}

/**
 * 打包单个模块。
 * @param {{id: string, entry: string}} mod
 * @param {{minify: boolean, outDir: string}} opts
 */
export async function bundleModule(mod, opts) {
  const outfile = path.join(opts.outDir, `${mod.id}${opts.minify ? '.min' : ''}.iife.js`);

  const buildOnce = async (define, write) => {
    const sink = { nodeStubs: [] };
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
      absWorkingDir: REPO,
      write,
      define,
      plugins: [aliasPlugin(sink)],
    });
    return { result, sink };
  };

  // 第一遍：只拿输入清单，用来算引擎版本
  const probe = await buildOnce({ __ENGINE_VERSION__: JSON.stringify('0.0.0+probe') }, false);
  const engineVersion = engineVersionFor(probe.result.metafile);
  // 第二遍：注入真实版本并落盘
  const final = await buildOnce({ __ENGINE_VERSION__: JSON.stringify(engineVersion) }, true);

  return {
    outfile,
    bytes: fs.statSync(outfile).size,
    nodeStubs: [...new Set([...probe.sink.nodeStubs, ...final.sink.nodeStubs])],
    metafile: final.result.metafile,
    engineVersion,
  };
}

/**
 * 打包只给 Node 用的辅助脚本（投影函数）：不进 assets、不进 APK。
 * @param {{id: string, entry: string}} mod
 * @param {{outDir: string}} opts
 */
export async function bundleAuxiliary(mod, opts) {
  const sink = { nodeStubs: [] };
  const outfile = path.join(opts.outDir, `${mod.id}.iife.js`);
  await esbuild.build({
    entryPoints: [path.join(HERE, mod.entry)],
    outfile,
    bundle: true,
    format: 'iife',
    platform: 'neutral',
    target: 'es2019',
    metafile: true,
    legalComments: 'none',
    logLevel: 'warning',
    absWorkingDir: REPO,
    plugins: [aliasPlugin(sink)],
  });
  return { outfile, source: fs.readFileSync(outfile, 'utf8') };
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

/** 出生城市库源文件（安卓 assets 里的 birthplaces.json 由它刷新） */
export function cityLibraryPath() {
  return CITY_LIBRARY;
}
