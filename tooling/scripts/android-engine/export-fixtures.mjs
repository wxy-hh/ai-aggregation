/**
 * 安卓端测试夹具导出（工单 08）。
 *
 * 夹具都从「事实源」导出，不手写：
 * 1. `birthplace-search-fixtures.json` —— Web 端 `searchBirthplaces` 的查询词与期望结果；
 *    安卓的 `BirthplaceSearch` 跑同一批查询，结果必须逐条一致。
 * 3. `*-payload-fixture.json` —— 安卓 assets 里的 bundle 在固定时刻算出的真实结果，
 *    供 Kotlin 解析器单测用。
 * 2. `engine-input-fixtures.json` —— 黄金样例的输入；安卓的输入拼装器要产出同样的 JSON。
 *
 * 用法：
 *   node tooling/scripts/android-engine/export-fixtures.mjs           # 写入夹具
 *   node tooling/scripts/android-engine/export-fixtures.mjs --check   # 只校验（夹具过期即失败）
 */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const TMP = path.join(REPO, '.scratch/android-app-shell/tmp');
const TEST_RESOURCES = path.join(REPO, 'apps/android/app/src/test/resources');

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

/** 城市搜索的查询词（覆盖 Web 端测试里的全部回归点 + 若干边界） */
const SEARCH_CASES = [
  { query: '浙江杭州' },
  { query: '杭州' },
  { query: 'beijing' },
  { query: '' },
  { query: '北京', limit: 3 },
  { query: '纽约' },
  { query: '纽约', scope: 'all' },
  { query: '不存在的地方xyz' },
  { query: '北京东城' },
  { query: '北京 东城' },
  { query: '东城' },
  { query: '杭州西湖' },
  { query: '上海浦东' },
  { query: '北京东城区' },
  { query: '京东' },
  { query: '杭州市' },
  { query: 'sh' },
  { query: '深圳南山区' },
  { query: '北' },
  { query: '乌鲁木齐' },
];

/** 把一个 TS 源文件打成内存里的 ESM 再 import（Node 不能直接 import 带路径别名的 TS） */
async function importTypeScript(entry, outName) {
  fs.mkdirSync(TMP, { recursive: true });
  const result = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    write: false,
    loader: { '.json': 'json' },
    absWorkingDir: REPO,
    logLevel: 'warning',
  });
  const outFile = path.join(TMP, `${outName}.mjs`);
  fs.writeFileSync(outFile, result.outputFiles[0].text);
  return import(pathToFileURL(outFile).href);
}

/** 安卓 assets 里的某个 bundle 在固定时刻的真实结果（八字、紫微与定稿样例同一组输入） */
function payloadOf(module, input) {
  const context = vm.createContext({ Intl, TextEncoder, TextDecoder, WebAssembly });
  const assets = path.join(REPO, 'apps/android/app/src/main/assets');
  if (module === 'astrology') {
    context.__SPIKE_EPHEMERA_WASM__ = { '1as-chiron': new Uint8Array(fs.readFileSync(path.join(assets, 'ephemeris-1as-chiron.wasm'))) };
  }
  vm.runInContext(fs.readFileSync(path.join(assets, `${module}.iife.js`), 'utf8'), context);
  const referenceMs = Date.parse('2026-09-16T12:00:00.000Z');
  const result = JSON.parse(
    vm.runInContext(`JSON.stringify(globalThis.__mingli.chart(${JSON.stringify(JSON.stringify(input))}, ${referenceMs}))`, context),
  );
  if (!result.ok) throw new Error(`${module} 样例出盘失败：${result.error?.message}`);
  return result.payload;
}

const SAMPLE_BIRTH = {
  name: '陈默',
  gender: 'male',
  calendarType: 'solar',
  birthDate: { year: 1993, month: 10, day: 13 },
  birthTime: { hour: '09', minute: '20' },
  location: { name: '新疆维吾尔自治区乌鲁木齐市天山区', lat: 43.79, lon: 87.63, timezone: 'Asia/Shanghai' },
};

const SAMPLE_PAIR = {
  self: SAMPLE_BIRTH,
  partner: { ...SAMPLE_BIRTH, name: '林晚', gender: 'female', birthDate: { year: 1995, month: 1, day: 16 }, birthTime: { hour: '19', minute: '40' } },
  relationType: 'romance',
  focusTags: ['如何靠近'],
};

/** 星座样例：准确档与未知时辰档 */
const astrologyForm = (timePrecision) => ({
  name: '周屿',
  birthDate: { year: 1994, month: 1, day: 10 },
  timePrecision,
  birthTime: timePrecision === 'accurate' ? { hour: '10', minute: '30' } : { hour: '', minute: '' },
  approximateSlot: '',
  location: { name: '北京市北京城区东城区', lat: 39.928353, lon: 116.416357, timezone: 'Asia/Shanghai' },
  localTimeDisambiguation: null,
  topic: 'self',
});

async function main() {
  const check = process.argv.includes('--check');

  const birthplace = await importTypeScript(
    path.join(REPO, 'packages/shared/src/birthplace/index.ts'),
    'birthplace',
  );
  const golden = await importTypeScript(
    path.join(REPO, 'apps/web/src/__tests__/golden/inputs.ts'),
    'golden-inputs',
  );

  const searchFixtures = SEARCH_CASES.map((item) => {
    const scope = item.scope ?? 'china';
    const limit = item.limit ?? 20;
    const expected = birthplace
      .searchBirthplaces(item.query, { scope, limit })
      .map((place) => place.fullName);
    return { query: item.query, scope, limit, expected };
  });

  const inputFixtures = {
    bazi: golden.BAZI_CASES.map((c) => ({ id: c.id, input: c.input })),
    ziwei: golden.ZIWEI_CASES.map((c) => ({ id: c.id, input: c.input })),
    qimen: golden.QIMEN_CASES.map((c) => ({ id: c.id, input: c.input })),
    astrology: golden.ASTROLOGY_CASES.map((c) => ({ id: c.id, input: c.input })),
    compatibility: golden.COMPATIBILITY_CASES.map((c) => ({
      id: c.id,
      self: c.self,
      partner: c.partner,
    })),
  };

  const files = [
    { name: 'bazi-payload-fixture.json', content: payloadOf('bazi', SAMPLE_BIRTH) },
    { name: 'ziwei-payload-fixture.json', content: payloadOf('ziwei', SAMPLE_BIRTH) },
    { name: 'compatibility-payload-fixture.json', content: payloadOf('compatibility', SAMPLE_PAIR) },
    { name: 'astrology-payload-fixture.json', content: payloadOf('astrology', astrologyForm('accurate')) },
    { name: 'astrology-unknown-payload-fixture.json', content: payloadOf('astrology', astrologyForm('unknown')) },
    {
      name: 'qimen-payload-fixture.json',
      content: payloadOf('qimen', {
        datetime: '2026-09-16 20:00', longitude: 116.416357, timezone: 'Asia/Shanghai',
        juMethod: 'chaibu', category: 'career', outputLength: 'detailed',
      }),
    },
    { name: 'birthplace-search-fixtures.json', content: searchFixtures },
    { name: 'engine-input-fixtures.json', content: inputFixtures },
  ];

  let stale = false;
  for (const file of files) {
    const target = path.join(TEST_RESOURCES, file.name);
    const text = `${JSON.stringify(file.content, null, 2)}\n`;
    if (check) {
      const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
      if (current !== text) {
        console.error(`❌ 夹具已过期：${path.relative(REPO, target)}`);
        stale = true;
      } else {
        console.log(`✅ 夹具是最新的：${path.relative(REPO, target)}`);
      }
      continue;
    }
    fs.mkdirSync(TEST_RESOURCES, { recursive: true });
    fs.writeFileSync(target, text, 'utf8');
    console.log(`已写出 ${path.relative(REPO, target)}`);
  }

  if (check && stale) {
    console.error('（跑 node tooling/scripts/android-engine/export-fixtures.mjs 刷新）');
    process.exit(1);
  }
}

await main();
