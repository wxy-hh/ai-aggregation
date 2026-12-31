/**
 * 安卓离线命理应用 · 引擎打包验证运行器。
 *
 * 职责：
 * 1. 用 esbuild 把五个模块各打成一份 IIFE 脚本（不压缩 + 压缩各一份，记体积）
 * 2. 把脚本放进「只有纯 JS」的沙箱里跑：
 *    - 基线轮：只保留 ECMAScript 标准内建 + Intl + 必需垫片，跑全部样例并与黄金样例逐字段比对
 *    - 真实入口轮：按生辰出盘（真实入口），投影后与黄金样例逐字段比对
 *    - 垫片探针：在基线之上逐项移除某个垫片，看谁报错 → 得出「缺哪些 API」的清单
 * 3. 记录首次加载耗时、单次排盘耗时（冷/热）
 * 4. 校验安卓 assets 里的 bundle 与城市库和当前源码一致（不一致要 --write-assets 刷新）
 * 5. 加 --write-assets 时，把五份非压缩 bundle 与城市库写进安卓 assets 目录
 *
 * 沙箱用 Node 的 `node:vm` 裸上下文：默认没有 process/require/Buffer，
 * 只保留 ECMAScript 标准内建 + Intl。Intl 按工单 02 的要求保留，但会单独做依赖探针。
 *
 * 用法：
 *   node tooling/scripts/android-engine/run.mjs              # 只验证
 *   node tooling/scripts/android-engine/run.mjs --write-assets  # 验证并刷新安卓 assets
 */
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { astroGlyphsJson } from './astro-glyphs.mjs';
import { formOptionsJson } from './form-options.mjs';
import { licensesJson } from './licenses.mjs';
import { lunarTableJson } from './lunar-table.mjs';
import { AUXILIARY_ENTRIES, MODULES, bundleAuxiliary, bundleModule, cityLibraryPath, resolveEphemeraWasm } from './bundle.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const OUT_DIR = path.join(REPO, '.scratch/android-app/spike/lib/out');
const ASSETS_DIR = path.join(REPO, 'apps/android/app/src/main/assets');
const SNAPSHOT_DIR = path.join(REPO, 'apps/web/src/__tests__/golden/snapshots');
const CITY_ASSET_NAME = 'birthplaces.json';

/** 定稿写定数值的样例 */
const FIXED_CASES = [
  {
    module: 'astrology',
    id: 'reading-copy',
    input: {
      name: '周屿', birthDate: { year: 1994, month: 1, day: 10 }, timePrecision: 'accurate',
      birthTime: { hour: '10', minute: '30' }, approximateSlot: '',
      location: { name: '北京市北京城区东城区', lat: 39.928353, lon: 116.416357, timezone: 'Asia/Shanghai' },
      localTimeDisambiguation: null, topic: 'self',
    },
    check(envelope) {
      assert.equal(envelope.ok, true, envelope.error?.message);
      const { facts, copy, notes, patterns } = envelope.payload;
      // 每颗可展示的星都要有白话一句和落宫说明
      for (const planet of facts.planets.filter((p) => p.sign && ['stable', 'signOnly'].includes(p.stability))) {
        assert.ok(copy[planet.body]?.plain, `缺 ${planet.body} 的白话解读`);
      }
      assert.ok(Array.isArray(notes) && notes.every((n) => n.length === 2 && n[0] && n[1]), '结构说明应是 [标题, 文字]');
      assert.ok(Array.isArray(patterns) && patterns.every((text) => typeof text === 'string'));
    },
  },
  ...['00', '03', '06', '09', '12', '15', '18', '21'].map((from) => {
    const to = String(Number(from) + 3).padStart(2, '0');
    return {
      module: 'astrology',
      id: `slot-${from}`,
      input: {
        name: '',
        birthDate: { year: 1995, month: 10, day: 8 },
        timePrecision: 'approximate',
        birthTime: { hour: '', minute: '' },
        approximateSlot: `${from}:00-${to}:00`,
        location: { name: '上海市', lat: 31.2304, lon: 121.4737, timezone: 'Asia/Shanghai' },
        localTimeDisambiguation: null,
        topic: 'career',
      },
      // 快照里没有这些时段：与「换算函数 + 引擎直接调用」逐字段比对
      compareDirect: true,
      check(envelope) {
        assert.equal(envelope.ok, true, envelope.error?.message);
        assert.equal(envelope.payload.facts.dataCompleteness, 'without-houses');
        const { timeRange } = envelope.payload.profile;
        assert.equal(timeRange.localStart.slice(11, 16), `${from}:00`);
        assert.equal(timeRange.localEnd.slice(11, 16), to === '24' ? '00:00' : `${to}:00`);
      },
    };
  }),
  {
    module: 'compatibility',
    id: 'relation-and-tags',
    input: {
      self: {
        name: '甲', gender: 'male', calendarType: 'solar', birthDate: { year: 1993, month: 10, day: 13 },
        birthTime: { hour: '09', minute: '20' },
        location: { name: '北京', lat: 39.93, lon: 116.42, timezone: 'Asia/Shanghai' },
      },
      partner: {
        name: '乙', gender: 'female', calendarType: 'solar', birthDate: { year: 1995, month: 1, day: 16 },
        birthTime: { hour: '19', minute: '40' },
        location: { name: '北京', lat: 39.93, lon: 116.42, timezone: 'Asia/Shanghai' },
      },
      relationType: 'partnership',
      focusTags: ['如何决策'],
      sourceBaziHistoryId: 'record-1',
    },
    check(envelope) {
      assert.equal(envelope.ok, true, envelope.error?.message);
      const { report } = envelope.payload;
      assert.equal(report.relationType, 'partnership');
      assert.deepEqual(report.focusTags, ['如何决策']);
      assert.equal(report.sourceBaziHistoryId, 'record-1');
    },
  },
  {
    module: 'compatibility',
    id: 'spec-scores',
    input: {
      self: {
        name: '陈默', gender: 'male', calendarType: 'solar', birthDate: { year: 1993, month: 10, day: 13 },
        birthTime: { hour: '09', minute: '20' },
        location: { name: '北京市北京城区东城区', lat: 39.928353, lon: 116.416357, timezone: 'Asia/Shanghai' },
      },
      partner: {
        name: '林晚', gender: 'female', calendarType: 'solar', birthDate: { year: 1995, month: 1, day: 16 },
        birthTime: { hour: '19', minute: '40' },
        location: { name: '北京市北京城区东城区', lat: 39.928353, lon: 116.416357, timezone: 'Asia/Shanghai' },
      },
      relationType: 'romance',
      focusTags: [],
    },
    check(envelope) {
      assert.equal(envelope.ok, true, envelope.error?.message);
      const { facts, scores, correct, partnerCorrect, glossary } = envelope.payload;
      // 定稿 app-spec.md §4：命盘底分 68，四视角 74 / 85 / 81 / 77
      assert.equal(facts.score, 68);
      assert.deepEqual(['romance', 'marriage', 'friendship', 'partnership'].map((k) => scores[k].score), [74, 85, 81, 77]);
      for (const key of Object.keys(scores)) {
        assert.ok(scores[key].band.title && scores[key].band.hint);
        assert.equal(scores[key].basisLines.length, 3);
      }
      assert.ok(correct && partnerCorrect);
      assert.equal(glossary, undefined);
    },
  },
  {
    module: 'ziwei',
    id: 'correct-and-glossary',
    input: {
      name: '陈默', gender: 'male', calendarType: 'solar', birthDate: { year: 1993, month: 10, day: 13 },
      birthTime: { hour: '09', minute: '20' },
      location: { name: '新疆维吾尔自治区乌鲁木齐市天山区', lat: 43.79, lon: 87.63, timezone: 'Asia/Shanghai' },
    },
    check(envelope) {
      assert.equal(envelope.ok, true, envelope.error?.message);
      const { correct, glossary, chart } = envelope.payload;
      assert.deepEqual([correct.hour, correct.minute], [7, 25]);
      // 盘上每颗主星和四化都要能点开看解释
      for (const star of chart.palaces.flatMap((p) => p.majorStars)) assert.ok(glossary[star.name], `缺词条 ${star.name}`);
      for (const term of ['化禄', '化权', '化科', '化忌', '三方四正']) assert.ok(glossary[term], `缺词条 ${term}`);
    },
  },
  {
    module: 'bazi',
    id: 'spec-urumqi-0920',
    input: {
      name: '陈默',
      gender: 'male',
      calendarType: 'solar',
      birthDate: { year: 1993, month: 10, day: 13 },
      birthTime: { hour: '09', minute: '20' },
      location: { name: '新疆维吾尔自治区乌鲁木齐市天山区', lat: 43.79, lon: 87.63, timezone: 'Asia/Shanghai' },
    },
    check(envelope) {
      assert.equal(envelope.schemaVersion, 2);
      const { correct, baziBasis } = envelope.payload;
      assert.deepEqual([correct.hour, correct.minute], [7, 25]);
      assert.equal(baziBasis.pillars[3].name, '甲辰');
    },
  },
];

const argv = process.argv.slice(2);
const writeAssets = argv.includes('--write-assets');
const outIndex = argv.indexOf('--out');
const OUT = outIndex >= 0 && argv[outIndex + 1] ? path.resolve(argv[outIndex + 1]) : OUT_DIR;

/* ============================== 工具 ============================== */

function readSnapshot(name) {
  return JSON.parse(fs.readFileSync(path.join(SNAPSHOT_DIR, `${name}.json`), 'utf8'));
}

/** 深度相等；不等时返回第一条不一致的字段路径与两侧取值 */
function diffPath(actual, expected, trail = '') {
  if (!Object.is(actual, expected)) {
    const typeMismatch = typeof actual !== typeof expected || actual === null || expected === null;
    if (typeMismatch) {
      return { path: trail || '(根)', actual, expected };
    }
    if (typeof actual !== 'object') {
      return { path: trail || '(根)', actual, expected };
    }
    if (Array.isArray(actual) !== Array.isArray(expected)) {
      return { path: trail || '(根)', actual, expected };
    }
    if (Array.isArray(actual)) {
      if (actual.length !== expected.length) {
        return { path: `${trail}.length`, actual: actual.length, expected: expected.length };
      }
      for (let i = 0; i < actual.length; i += 1) {
        const d = diffPath(actual[i], expected[i], `${trail}[${i}]`);
        if (d) return d;
      }
    } else {
      for (const key of new Set([...Object.keys(actual), ...Object.keys(expected)])) {
        const d = diffPath(actual[key], expected[key], trail ? `${trail}.${key}` : key);
        if (d) return d;
      }
    }
  }
  return null;
}

/** 输出里出现非有限数值说明不可跨端比对（递归下钻到最深的那个字段） */
function findNonFinite(value, trail = '') {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? null : { path: trail, value };
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const found = findNonFinite(value[i], `${trail}[${i}]`);
      if (found) return found;
    }
  } else if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      const found = findNonFinite(value[key], trail ? `${trail}.${key}` : key);
      if (found) return found;
    }
  }
  return null;
}

/**
 * 真实入口的输入：黄金样例的输入。
 * 星座要换成表单级输入（归一在 bundle 内做），并带上样例本来的时间精度。
 */
function realInputFor(modId, item) {
  if (modId === 'compatibility') {
    return { self: item.self, partner: item.partner };
  }
  if (modId === 'astrology') {
    return astrologyForm(item.input);
  }
  return item.input;
}

/** 黄金档案 → 安卓提交的表单 */
function astrologyForm(profile) {
  return {
    name: profile.name ?? '',
    birthDate: profile.birthDate,
    timePrecision: profile.timePrecision,
    birthTime: {
      hour: profile.birthTime ? String(profile.birthTime.hour) : '',
      minute: profile.birthTime ? String(profile.birthTime.minute) : '',
    },
    approximateSlot: profile.timeRange
      ? `${profile.timeRange.localStart.slice(11, 16)}-${profile.timeRange.localEnd.slice(11, 16)}`
      : '',
    location: { name: profile.city, lat: profile.latitude, lon: profile.longitude, timezone: profile.timezone },
    localTimeDisambiguation: null,
  };
}

/** 表单给不出的样例：大约档的区间 13:00–16:00 不在时段选项里 */
function outOfRealEntryScope(modId, item) {
  return modId === 'astrology' && item.input.timePrecision === 'approximate';
}

/* ============================== 沙箱 ============================== */

/** Node 与浏览器全局清单：这些在纯 JS 沙箱里都不该被依赖 */
const REMOVABLE_GLOBALS = [
  'console',
  'TextDecoder',
  'TextEncoder',
  'atob',
  'btoa',
  'URL',
  'URLSearchParams',
  'fetch',
  'performance',
  'structuredClone',
  'setTimeout',
  'setInterval',
  'clearTimeout',
  'clearInterval',
  'queueMicrotask',
  'requestAnimationFrame',
  'localStorage',
  'sessionStorage',
  'window',
  'document',
  'navigator',
  'location',
  'history',
  'process',
  'require',
  'module',
  'exports',
  'Buffer',
  'global',
];

/**
 * 垫片清单：每个模块按需补的宿主 API。
 * 用宿主对象直接注入（跨 realm 调用宿主方法没有兼容问题，实测可用）。
 */
function shimsFor(modId) {
  const shims = {
    // 静默 console：引擎里只有异常路径用它，日志不进沙箱
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    // 星历 WASM 编译与字节处理
    WebAssembly,
    TextEncoder,
    TextDecoder,
  };
  if (modId === 'astrology') {
    // 跨 realm 不能直接传宿主 Uint8Array，改传普通数组
    shims.__SPIKE_EPHEMERA_WASM__ = {
      '1as-chiron': Array.from(fs.readFileSync(resolveEphemeraWasm())),
    };
  }
  return shims;
}

/**
 * 创建沙箱：先注入垫片，再删掉不该有的全局。
 * 垫片里明确注入的键不会被连带删除（`remove` 里显式点名的除外，用于探针）。
 */
function createSandbox({ shims, remove = [] }) {
  const context = vm.createContext({ ...shims });
  const all = [...REMOVABLE_GLOBALS, ...remove].filter(
    (name) => !(name in shims) || remove.includes(name)
  );
  vm.runInContext(
    `for (const name of ${JSON.stringify(all)}) {
       try { delete globalThis[name]; } catch (e) { /* 不可删的内建忽略 */ }
     }`,
    context
  );
  return context;
}

/** 把错误压成可记录的结构 */
function describeError(error) {
  return {
    message: String(error?.message ?? error),
    stack: String(error?.stack ?? '')
      .split('\n')
      .slice(0, 6)
      .map((line) => line.trim()),
  };
}

/* ============================== 主流程 ============================== */

fs.mkdirSync(OUT, { recursive: true });

// 只给 Node 用的辅助脚本：投影函数 + 黄金样例输入
const auxSources = [];
/**
 * 星座的对照实现：不经真实入口，直接调换算函数与引擎。
 * 装在与真实入口同样垫片的沙箱里，返回 (表单, 参照时刻) => { profile, facts, analysis, report }。
 */
let directAstrologyRun = null;
async function directAstrology() {
  if (directAstrologyRun) return directAstrologyRun;
  const entry = path.join(OUT, 'direct-astrology-entry.ts');
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(
    entry,
    `import { mapFormToAstroProfile } from '@repo/destiny-engine/astrology/form-profile';
import { analyzeChartFacts, buildLocalAstrologyReport } from '@repo/destiny-engine/astrology';
import { computeChartFactsAt } from '@repo/destiny-engine/astrology/engine';

globalThis.__direct = (formJson: string, referenceEpochMs: number) => {
  const form = JSON.parse(formJson);
  const profile = mapFormToAstroProfile(form, { tzdbVersion: 'android-intl' })!;
  const at = new Date(referenceEpochMs);
  const facts = computeChartFactsAt(profile, at);
  const analysis = analyzeChartFacts(facts);
  const report = buildLocalAstrologyReport(facts, analysis, { topic: form.topic ?? null, at });
  return JSON.stringify({ profile, facts, analysis, report });
};
`,
  );
  const bundled = await bundleAuxiliary(
    { id: 'direct-astrology', label: '星座对照', entry: path.relative(HERE, entry) },
    { outDir: OUT },
  );
  const context = createSandbox({ shims: shimsFor('astrology') });
  vm.runInContext(bundled.source, context);
  directAstrologyRun = (form, referenceEpochMs) =>
    JSON.parse(vm.runInContext(`globalThis.__direct(${JSON.stringify(JSON.stringify(form))}, ${referenceEpochMs})`, context));
  return directAstrologyRun;
}

for (const aux of AUXILIARY_ENTRIES) {
  const bundled = await bundleAuxiliary(aux, { outDir: OUT });
  auxSources.push({ id: aux.id, source: bundled.source });
}

const results = {
  generatedAt: new Date().toISOString(),
  node: process.version,
  icu: process.versions.icu,
  source: 'packages/destiny-engine',
  modules: [],
};

for (const mod of MODULES) {
  const plain = await bundleModule(mod, { minify: false, outDir: OUT });
  const min = await bundleModule(mod, { minify: true, outDir: OUT });
  const source = fs.readFileSync(plain.outfile, 'utf8');
  const minSource = fs.readFileSync(min.outfile, 'utf8');

  const record = {
    id: mod.id,
    label: mod.label,
    engineVersion: plain.engineVersion,
    bytes: {
      plain: plain.bytes,
      plainGzip: zlib.gzipSync(source).length,
      minified: min.bytes,
      minifiedGzip: zlib.gzipSync(minSource).length,
      wasm: mod.id === 'astrology' ? fs.statSync(resolveEphemeraWasm()).size : 0,
    },
    nodeStubs: [...new Set(plain.nodeStubs)],
    bundledFiles: Object.keys(plain.metafile.inputs).length,
    topInputs: Object.entries(plain.metafile.outputs[path.relative(REPO, plain.outfile)].inputs)
      .sort((a, b) => b[1].bytesInOutput - a[1].bytesInOutput)
      .slice(0, 12)
      .map(([file, info]) => ({ file, bytes: info.bytesInOutput })),
    /** 打包产物里对 Intl 的引用次数（跨端一致性的硬依赖） */
    intlUsage: (source.match(/Intl\.[A-Za-z]+/g) || []).length,
    baseline: null,
    real: null,
    probes: [],
  };

  /* ---------- 基线轮：最小垫片 + 标准内建 + Intl ---------- */
  {
    const shims = shimsFor(mod.id);
    const context = createSandbox({ shims });
    const round = { name: '基线轮 · 标准内建 + Intl + 最小垫片', ok: false, error: null, cases: [] };

    const loadStart = process.hrtime.bigint();
    try {
      vm.runInContext(source, context, { filename: `${mod.id}.js` });
      round.loadMs = Number((Number(process.hrtime.bigint() - loadStart) / 1e6).toFixed(3));

      const caseIds = vm.runInContext('globalThis.__spike.caseIds', context);
      round.caseIds = caseIds;

      for (const caseId of caseIds) {
        const expected = readSnapshot(`${mod.id}-${caseId}`);
        const coldStart = process.hrtime.bigint();
        let actual;
        try {
          actual = vm.runInContext(`globalThis.__spike.run(${JSON.stringify(caseId)})`, context);
        } catch (error) {
          round.cases.push({ caseId, ok: false, error: String(error?.message ?? error) });
          continue;
        }
        const coldMs = Number(process.hrtime.bigint() - coldStart) / 1e6;

        const hotStart = process.hrtime.bigint();
        vm.runInContext(`globalThis.__spike.run(${JSON.stringify(caseId)})`, context);
        const hotMs = Number(process.hrtime.bigint() - hotStart) / 1e6;

        // 非有限数值必须在 JSON 往返**之前**检查：NaN / Infinity 经 JSON.stringify 会变成 null，
        // 往返之后再查就永远查不到（独立审查 F-2 指出的假绿路径）
        const nonFinite = findNonFinite(actual);
        const plainActual = JSON.parse(JSON.stringify(actual));
        const d = diffPath(plainActual, expected);
        round.cases.push({
          caseId,
          ok: !d && !nonFinite,
          coldMs: Number(coldMs.toFixed(3)),
          hotMs: Number(hotMs.toFixed(3)),
          diff: d,
          nonFinite,
        });
      }
      round.ok = round.cases.length > 0 && round.cases.every((c) => c.ok);
    } catch (error) {
      round.error = describeError(error);
    }
    record.baseline = round;
  }

  /* ---------- 真实入口轮：按生辰出盘，投影后与快照逐字段一致 ---------- */
  {
    const shims = shimsFor(mod.id);
    const context = createSandbox({ shims });
    const round = { name: '真实入口轮 · 按生辰出盘', ok: false, error: null, cases: [] };
    try {
      for (const aux of auxSources) vm.runInContext(aux.source, context);
      vm.runInContext(source, context, { filename: `${mod.id}.js` });

      const golden = vm.runInContext('globalThis.__golden', context);
      const referenceEpochMs = golden.referenceEpochMs;
      const items = golden[mod.id] ?? [];
      round.referenceEpochMs = referenceEpochMs;

      for (const item of items) {
        const input = realInputFor(mod.id, item);
        const expectSuccess = !outOfRealEntryScope(mod.id, item);
        const inputJson = JSON.stringify(input);
        let out;
        try {
          out = vm.runInContext(
            `(function () {
               var env = globalThis.__mingli.chart(${JSON.stringify(inputJson)}, ${referenceEpochMs});
               var text = JSON.stringify(env);
               return {
                 text: text,
                 ok: !!env.ok,
                 error: env.error || null,
                 projected: env.ok ? globalThis.__project.${mod.id}(env.payload) : null,
               };
             })()`,
            context,
          );
        } catch (error) {
          round.cases.push({
            caseId: item.id,
            ok: !expectSuccess,
            error: String(error?.message ?? error),
          });
          continue;
        }
        if (expectSuccess) {
          if (!out.ok) {
            round.cases.push({ caseId: item.id, ok: false, error: out.error?.message ?? '未知错误' });
            continue;
          }
          const expected = readSnapshot(`${mod.id}-${item.id}`);
          const nonFinite = findNonFinite(out.projected);
          const plainActual = JSON.parse(JSON.stringify(out.projected));
          const d = diffPath(plainActual, expected);
          round.cases.push({
            caseId: item.id,
            ok: !d && !nonFinite,
            payloadBytes: out.text.length,
            diff: d,
            nonFinite,
          });
        } else {
          // 范围外的档位：真实入口要明确拒绝，而不是悄悄当成准确档
          round.cases.push({
            caseId: item.id,
            ok: !out.ok && out.error?.code === 'INVALID_INPUT',
            error: out.error?.message ?? '',
          });
        }
      }
      /* 定稿里写定数值的样例（app-spec.md §4、§5）：真实入口的 payload 要直接给出这些值 */
      for (const fixed of FIXED_CASES.filter((c) => c.module === mod.id)) {
        const actual = JSON.parse(
          vm.runInContext(
            `JSON.stringify(globalThis.__mingli.chart(${JSON.stringify(JSON.stringify(fixed.input))}, ${referenceEpochMs}))`,
            context,
          ),
        );
        let problem = null;
        try {
          fixed.check(actual);
          if (fixed.compareDirect) {
            const { profile, facts, analysis, report } = actual.payload;
            const expected = (await directAstrology())(fixed.input, referenceEpochMs);
            assert.deepStrictEqual({ profile, facts, analysis, report }, expected);
          }
        } catch (error) {
          problem = String(error?.message ?? error);
        }
        round.cases.push({ caseId: fixed.id, ok: !problem, diff: problem });
      }
      const evaluated = round.cases.filter((c) => c.ok !== undefined);
      round.evaluated = evaluated.length;
      round.ok = evaluated.length > 0 && evaluated.every((c) => c.ok);
    } catch (error) {
      round.error = describeError(error);
    }
    record.real = round;
  }

  /* ---------- 零垫片轮：什么都不给，看第一个撞上什么 ---------- */
  {
    // 星座必须同时给宿主注入 WASM 字节，否则「未注入字节」这个自定义错误
    // 会盖住真正的首个缺失 API（如 TextEncoder）。这里给字节但不给 API 垫片。
    const shims =
      mod.id === 'astrology'
        ? { __SPIKE_EPHEMERA_WASM__: shimsFor(mod.id).__SPIKE_EPHEMERA_WASM__ }
        : {};
    const context = createSandbox({ shims });
    const round = { name: '零垫片轮 · 只留标准内建 + Intl', ok: false, error: null };
    try {
      vm.runInContext(source, context, { filename: `${mod.id}.js` });
      const caseIds = vm.runInContext('globalThis.__spike.caseIds', context);
      if (caseIds[0]) {
        vm.runInContext(`globalThis.__spike.run(${JSON.stringify(caseIds[0])})`, context);
      }
      round.ok = true;
    } catch (error) {
      round.error = describeError(error);
    }
    record.zeroShim = round;
  }

  /* ---------- 垫片探针：在基线之上逐项移除，验证必要性 ---------- */
  for (const shimName of ['console', 'WebAssembly', 'TextEncoder', 'TextDecoder', 'Intl']) {
    const shims = shimsFor(mod.id);
    delete shims[shimName];
    const context = createSandbox({ shims, remove: [shimName] });
    const probe = { removed: shimName, needed: false, error: null };
    try {
      vm.runInContext(source, context, { filename: `${mod.id}.js` });
      const caseIds = vm.runInContext('globalThis.__spike.caseIds', context);
      if (caseIds[0]) {
        vm.runInContext(`globalThis.__spike.run(${JSON.stringify(caseIds[0])})`, context);
      }
    } catch (error) {
      probe.needed = true;
      probe.error = describeError(error);
    }
    record.probes.push(probe);
  }

  /* ---------- 入库 assets 与当前源码是否一致 ---------- */
  const assetPath = path.join(ASSETS_DIR, `${mod.id}.iife.js`);
  record.assetsInSync =
    fs.existsSync(assetPath) &&
    fs.readFileSync(assetPath).equals(fs.readFileSync(plain.outfile));

  results.modules.push(record);

  const r = record.baseline;
  const status = r.ok
    ? '✅ 全部一致'
    : r.error
      ? `❌ ${r.error.message.slice(0, 90)}`
      : `❌ ${r.cases.filter((c) => !c.ok).length} 个样例不一致`;
  const real = record.real;
  const realStatus = real.ok
    ? `✅ 真实入口 ${real.evaluated}/${real.evaluated} 一致`
    : real.error
      ? `❌ ${real.error.message.slice(0, 90)}`
      : `❌ ${real.cases.filter((c) => c.ok === false).length} 条不一致`;
  console.log(
    `${mod.label.padEnd(6)} ${String((record.bytes.plain / 1024).toFixed(0)).padStart(4)}K  ` +
      `gzip ${String((record.bytes.plainGzip / 1024).toFixed(0)).padStart(4)}K  ` +
      `加载 ${String(r.loadMs ?? '-').padStart(8)}ms  ${status}  ${realStatus}`
  );
  console.log(`       引擎版本 ${record.engineVersion}  assets ${record.assetsInSync ? '一致' : '过期（跑 --write-assets 刷新）'}`);
  const needed = record.probes.filter((p) => p.needed);
  console.log(
    `       必需垫片：${needed.length ? needed.map((p) => p.removed).join(', ') : '（无，只需标准内建 + Intl）'}`
  );
  if (record.nodeStubs.length) {
    console.log(`       ⚠️ 引擎路径依赖 Node 内置模块：${record.nodeStubs.join(', ')}`);
  }
  if (record.zeroShim?.error) {
    console.log(`       零垫片首个报错 → ${record.zeroShim.error.message.split('\n')[0].slice(0, 90)}`);
  }
}

/* ---------- 出生城市库：assets 与源文件是否一致 ---------- */
const cityAssetPath = path.join(ASSETS_DIR, CITY_ASSET_NAME);
const citySourcePath = cityLibraryPath();
const cityInSync =
  fs.existsSync(cityAssetPath) &&
  fs.readFileSync(cityAssetPath).equals(fs.readFileSync(citySourcePath));
console.log(
  `城市库 assets ${cityInSync ? '一致' : '过期（跑 --write-assets 刷新）'}（${(fs.statSync(citySourcePath).size / 1024).toFixed(0)}K）`,
);

/* ---------- 生成出来的资产（农历月表等）：是否与生成器一致 ---------- */
const generated = [
  { name: 'lunar-months.json', text: lunarTableJson() },
  { name: 'form-options.json', text: await formOptionsJson() },
  { name: 'astro-glyphs.json', text: astroGlyphsJson() },
  { name: 'licenses.json', text: licensesJson(MODULES.map((m) => path.join(OUT, `${m.id}.iife.js`))) },
];
const staleGenerated = generated.filter(({ name, text }) => {
  const file = path.join(ASSETS_DIR, name);
  return !fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text;
});
console.log(
  `生成资产 ${generated.map((g) => g.name).join('、')} ${staleGenerated.length ? '过期（跑 --write-assets 刷新）' : '一致'}`,
);

/* ---------- 写回安卓 assets（显式要求才做） ---------- */
if (writeAssets) {
  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  for (const mod of MODULES) {
    const src = path.join(OUT, `${mod.id}.iife.js`);
    const dest = path.join(ASSETS_DIR, `${mod.id}.iife.js`);
    fs.copyFileSync(src, dest);
    console.log(`已写入安卓 assets：${path.relative(REPO, dest)}（${fs.statSync(dest).size} 字节）`);
  }
  fs.copyFileSync(citySourcePath, cityAssetPath);
  for (const { name, text } of generated) {
    fs.writeFileSync(path.join(ASSETS_DIR, name), text, 'utf8');
    console.log(`已写入安卓 assets：apps/android/app/src/main/assets/${name}`);
  }
  console.log(`已写入安卓 assets：${path.relative(REPO, cityAssetPath)}（${fs.statSync(cityAssetPath).size} 字节）`);
}

const outFile = path.join(OUT, 'report.json');
fs.writeFileSync(outFile, `${JSON.stringify(results, null, 2)}\n`, 'utf8');
console.log(`\n报告已写入 ${path.relative(REPO, outFile)}`);

const failed = results.modules.filter((m) => !m.baseline?.ok);
const failedReal = results.modules.filter((m) => !m.real?.ok);
const staleAssets = results.modules.filter((m) => !m.assetsInSync);
if (failed.length) {
  console.error(`\n❌ ${failed.length} 个模块与黄金样例不一致：${failed.map((m) => m.id).join(', ')}`);
}
if (failedReal.length) {
  console.error(`\n❌ ${failedReal.length} 个模块的真实入口与黄金样例不一致：${failedReal.map((m) => m.id).join(', ')}`);
}
if (staleAssets.length) {
  console.error(`\n❌ 入库 assets 已过期：${staleAssets.map((m) => m.id).join(', ')}（跑 node tooling/scripts/android-engine/run.mjs --write-assets 刷新）`);
}
if (!cityInSync) {
  console.error(`\n❌ 入库的城市库已过期（跑 node tooling/scripts/android-engine/run.mjs --write-assets 刷新）`);
}
if (staleGenerated.length && !writeAssets) {
  console.error(`\n❌ 生成资产已过期：${staleGenerated.map((g) => g.name).join(', ')}（跑 node tooling/scripts/android-engine/run.mjs --write-assets 刷新）`);
}
if (failed.length || failedReal.length || staleAssets.length || !cityInSync || (staleGenerated.length && !writeAssets)) {
  process.exit(1);
}
console.log('✅ 五个模块全部与黄金样例逐字段一致（验证入口与真实入口）');
