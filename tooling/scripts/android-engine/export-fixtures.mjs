/**
 * 安卓端测试夹具导出（工单 08）。
 *
 * 两份夹具，都从「事实源」导出，不手写：
 * 1. `birthplace-search-fixtures.json` —— Web 端 `searchBirthplaces` 的查询词与期望结果；
 *    安卓的 `BirthplaceSearch` 跑同一批查询，结果必须逐条一致。
 * 2. `engine-input-fixtures.json` —— 黄金样例的输入；安卓的输入拼装器要产出同样的 JSON。
 *
 * 用法：
 *   node tooling/scripts/android-engine/export-fixtures.mjs           # 写入夹具
 *   node tooling/scripts/android-engine/export-fixtures.mjs --check   # 只校验（夹具过期即失败）
 */
import fs from 'node:fs';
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
