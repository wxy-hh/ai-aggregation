import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { extractChangedFilesFromDiff } from '../review-package.mjs';

const QA_RUN = fileURLToPath(new URL('../qa-run.mjs', import.meta.url));
const QA_CHECK = fileURLToPath(new URL('../qa-check.mjs', import.meta.url));
const REVIEW_PACKAGE = fileURLToPath(new URL('../review-package.mjs', import.meta.url));

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function writeDeep(file, content) {
  return mkdir(path.dirname(file), { recursive: true }).then(() => writeFile(file, content));
}

function runCli(script, cwd, args) {
  return spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });
}

function makeSyntheticPng(width, height) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])) >>> 0, 0);
    return Buffer.concat([len, t, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    raw.fill(240, rowStart + 1, rowStart + 1 + stride);
  }
  raw[1] = 10;
  raw[2] = 20;
  raw[3] = 30;
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function buildPlan({ cases, rows }) {
  return [
    'QA Schema: 4',
    'QA Mode: inline',
    'QA Review Coverage: 2',
    '',
    ...cases,
    '',
    '## 执行记录',
    '| 用例 | 断言序号 | 状态 | 证据 | 绑定 | 备注 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
    '## 交付验证',
    '| 命令 | 证据 |',
    '| --- | --- |',
    '| `node --version` | 待执行 |',
    '',
    '## 计划变更',
    '- 无',
    '',
  ].join('\n');
}

async function setupBundleRepo(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'qa-v3-bundle-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  git(dir, ['init', '--quiet']);
  git(dir, ['config', 'user.email', 'qa@example.internal']);
  git(dir, ['config', 'user.name', 'QA Test']);

  const padLines = Array.from({ length: 14 }, (_, i) => `const contextPadLine${i + 1} = ${i + 1};`);
  await writeDeep(path.join(dir, 'src/core.js'), [
    ...padLines.slice(0, 7),
    'export function buildStreamMetricsSnapshot(count) {',
    '  return { count, ok: true };',
    '}',
    ...padLines.slice(7),
    'export function computeExtraContextValue(n) { return n + 1; }',
    '',
  ].join('\n'));

  await writeDeep(path.join(dir, 'src/untouched.js'), [
    'export function untouchedHelper(x) { return x * 2; }',
    '',
  ].join('\n'));

  await writeDeep(path.join(dir, 'tests/core.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { buildStreamMetricsSnapshot } from '../src/core.js';",
    "test('核心快照统计断言', () => {",
    '  const snap = buildStreamMetricsSnapshot(3);',
    '  assert.equal(snap.count, 3);',
    '  assert.equal(snap.ok, true);',
    '});',
    '',
  ].join('\n'));

  const longLines = Array.from({ length: 145 }, (_, idx) => `  const fillerStep${idx + 1} = ${idx + 1};`);
  await writeDeep(path.join(dir, 'tests/long-case.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { computeExtraContextValue } from '../src/core.js';",
    "test('超长切片截断验证用例', () => {",
    ...longLines,
    '  assert.equal(computeExtraContextValue(4), 5);',
    '});',
    '',
  ].join('\n'));

  await writeDeep(path.join(dir, 'tests/untouched.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { untouchedHelper } from '../src/untouched.js';",
    "test('未改动存量常规用例', () => {",
    '  assert.equal(untouchedHelper(2), 4);',
    '});',
    '',
  ].join('\n'));

  git(dir, ['add', '-A']);
  git(dir, ['commit', '--quiet', '-m', '初始基线']);

  const feature = path.join(dir, '.scratch', 'feature');
  await writeDeep(path.join(feature, 'spec.md'), [
    '# 上下文数据包验证',
    '## User Stories',
    '1. 核心快照统计、超长切片与页面回归',
    '2. 存量常规回归',
    '## 交付命令',
    '```bash',
    'node --version',
    '```',
  ].join('\n'));

  const cases = [
    '### TC01: 核心快照统计',
    '- Priority: P0',
    '- Covers: 1',
    '- Seam: unit',
    '#### 验证断言',
    '1. buildStreamMetricsSnapshot 返回预期字段',
    '### TC02: 超长用例切片截断',
    '- Priority: P0',
    '- Covers: 1',
    '- Seam: unit',
    '#### 验证断言',
    '1. computeExtraContextValue 返回递增结果',
    '### TC03: 页面脚本与截图验证',
    '- Priority: P0',
    '- Covers: 1',
    '- Seam: browser',
    '#### 验证断言',
    '1. 移动视口渲染正常',
    '### TC04: 存量常规逻辑',
    '- Priority: P1',
    '- Covers: 2',
    '- Seam: unit',
    '#### 验证断言',
    '1. untouchedHelper 保持通过',
  ];
  const blockedRows = [
    '| TC01 | 1 | BLOCKED | 尚未执行 | | |',
    '| TC02 | 1 | BLOCKED | 尚未执行 | | |',
    '| TC03 | 1 | BLOCKED | 尚未执行 | | |',
    '| TC04 | 1 | BLOCKED | 尚未执行 | | |',
  ];
  await writeFile(path.join(feature, 'qa-plan.md'), buildPlan({ cases, rows: blockedRows }));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-plan-01', '--', process.execPath, QA_CHECK, 'plan', feature]).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['init', feature, '--', 'src/core.js', 'tests/core.test.mjs', 'tests/long-case.test.mjs']).status, 0);
  return { dir, feature, cases, padLines };
}

test('v3-T03-1&2&3 两件套上下文数据包、-U8 diff 与 wallClockMs 全链路验证', async (t) => {
  const { dir, feature, cases, padLines } = await setupBundleRepo(t);

  // 改动 src/core.js：新增导出符号 computeStreamBundleDigest（长名称，避免被短词过滤）及很多其它导出符号测试 symbol-index 截断上限
  const manyExports = Array.from({ length: 35 }, (_, i) => `export function batchGeneratedSymbolForOverflowCheckNumber${i + 1}(v) { return v; }`);
  await writeFile(path.join(dir, 'src/core.js'), [
    ...padLines.slice(0, 7),
    'export function buildStreamMetricsSnapshot(count) {',
    '  return { count: count + 1, ok: true };',
    '}',
    ...padLines.slice(7),
    'export function computeExtraContextValue(n) { return n + 1; }',
    'export function computeStreamBundleDigest(input) { return String(input).trim(); }',
    ...manyExports,
    '',
  ].join('\n'));
  await writeFile(path.join(dir, 'tests/core.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { buildStreamMetricsSnapshot, computeStreamBundleDigest } from '../src/core.js';",
    "test('核心快照统计断言', () => {",
    '  const snap = buildStreamMetricsSnapshot(3);',
    '  assert.equal(snap.count, 4);',
    '  assert.equal(snap.ok, true);',
    "  assert.equal(computeStreamBundleDigest(' ok '), 'ok');",
    '});',
    '',
  ].join('\n'));
  await writeDeep(path.join(feature, 'scripts/browser-check.mjs'), [
    'const ok = true;',
    'if (!ok) process.exit(1);',
    'console.log("[TC03-1] PASS 实测：移动视口渲染正常");',
  ].join('\n'));
  await writeDeep(path.join(feature, 'screenshots/mobile.png'), makeSyntheticPng(390, 844));

  const r1Rows = [
    '| TC01 | 1 | PASS | `evidence/unit-r1.log` | `tests/core.test.mjs` › 核心快照统计断言 | |',
    '| TC02 | 1 | PASS | `evidence/unit-r1.log` | `tests/long-case.test.mjs` › 超长切片截断验证用例 | |',
    '| TC03 | 1 | PASS | `evidence/browser-r1.log`、`screenshots/mobile.png` | 实测：390×844 | |',
    '| TC04 | 1 | PASS | `evidence/unit-r1.log` | `tests/untouched.test.mjs` › 未改动存量常规用例 | |',
  ];
  assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r1', '--', process.execPath, '--test', 'tests/core.test.mjs', 'tests/long-case.test.mjs', 'tests/untouched.test.mjs']).status, 0);
  assert.equal(runCli(QA_RUN, dir, [feature, 'browser-r1', '--', process.execPath, path.join(feature, 'scripts/browser-check.mjs')]).status, 0);
  await writeFile(path.join(feature, 'qa-plan.md'), buildPlan({ cases, rows: r1Rows }));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-r1', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);

  const collectRes = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r1']);
  assert.equal(collectRes.status, 0, collectRes.stdout + collectRes.stderr);

  // 验证 -U8 diff 与不生成 changed-functions.md
  const diffText = await readFile(path.join(feature, '_qa/review-package.diff'), 'utf8');
  assert.match(diffText, /contextPadLine1/, 'diff 上下文放宽至 -U8，应包含改动前第 7 行 contextPadLine1');
  assert.match(diffText, /contextPadLine14/, 'diff 上下文放宽至 -U8，应包含改动后第 7 行 contextPadLine14');
  await assert.rejects(stat(path.join(feature, '_qa/review-context/changed-functions.md')));

  // 验证 assertion-slices.md 内容、精确起止行号、截图元数据、超 120 行截断、跳过 sampled TC04
  const slicesPath = path.join(feature, '_qa/review-context/assertion-slices.md');
  const slicesText = await readFile(slicesPath, 'utf8');
  assert.match(slicesText, /TC01-1/);
  assert.match(slicesText, /tests\/core\.test\.mjs:4-9/);
  assert.match(slicesText, /tests\/long-case\.test\.mjs:4-\d+.*截断/);
  assert.match(slicesText, /scripts\/browser-check\.mjs:\d+-\d+/);
  assert.match(slicesText, /390×844|390x844/);
  assert.doesNotMatch(slicesText, /TC04-1/, 'sampled 用例不应进入 assertion-slices.md');

  // 验证 symbol-index.md 内容、词法标注、生产 vs 测试命中、字节上限 16KB
  const symbolIndexPath = path.join(feature, '_qa/review-context/symbol-index.md');
  const symbolIndexBuf = await readFile(symbolIndexPath);
  const symbolIndexText = symbolIndexBuf.toString('utf8');
  assert.ok(symbolIndexBuf.byteLength <= 16384, `symbol-index.md 不得超过 16KB，实际 ${symbolIndexBuf.byteLength}`);
  assert.match(symbolIndexText, /词法引用索引/);
  assert.match(symbolIndexText, /computeStreamBundleDigest/);
  assert.match(symbolIndexText, /生产代码命中|生产命中/);
  assert.match(symbolIndexText, /测试代码命中|测试命中/);

  // 验证纳入不可变快照、manifest 与 review-brief.md（<= 3072B）
  const manifest = JSON.parse(await readFile(path.join(feature, '_qa/review-package.json'), 'utf8'));
  assert.equal(manifest.contextBundle?.assertionSlices, '_qa/review-context/assertion-slices.md');
  assert.equal(manifest.contextBundle?.symbolIndex, '_qa/review-context/symbol-index.md');
  const snapManifest = JSON.parse(await readFile(path.join(feature, manifest.snapshotManifest), 'utf8'));
  assert.ok(snapManifest.featureFiles['_qa/review-context/assertion-slices.md']);
  assert.ok(snapManifest.featureFiles['_qa/review-context/symbol-index.md']);
  await stat(path.join(feature, manifest.snapshotDir, 'feature/_qa/review-context/assertion-slices.md'));
  await stat(path.join(feature, manifest.snapshotDir, 'feature/_qa/review-context/symbol-index.md'));

  const briefBuf = await readFile(path.join(feature, '_qa/review-brief.md'));
  assert.ok(briefBuf.byteLength <= 3072, `review-brief.md 超 3KB：${briefBuf.byteLength}`);
  assert.match(briefBuf.toString('utf8'), /assertion-slices\.md/);
  assert.match(briefBuf.toString('utf8'), /symbol-index\.md/);

  // 验证 wallClockMs：等待 35ms 后触发 seal 失败再成功，检查 failed 与 returned 均记录准确 wallClockMs
  await new Promise((resolve) => setTimeout(resolve, 35));
  await writeDeep(path.join(feature, 'review/r1-code.md'), '没有规范编号的无效原文\n');
  const failSeal = runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--round', 'r1', '--axis', 'code', '--file', 'review/r1-code.md',
    '--reviewer-kind', 'subagent', '--host', 'Antigravity',
  ]);
  assert.equal(failSeal.status, 1);
  const failedChallenge = JSON.parse(await readFile(path.join(feature, '_qa/review-challenge.json'), 'utf8'));
  assert.equal(failedChallenge.axes.code.terminalState, 'failed');
  assert.ok(Number.isInteger(failedChallenge.axes.code.wallClockMs) && failedChallenge.axes.code.wallClockMs >= 20);

  await writeFile(path.join(feature, 'review/r1-code.md'), '[C1] 示例发现（仅验证封存字段）\n');
  const okSeal = runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--round', 'r1', '--axis', 'code', '--file', 'review/r1-code.md',
    '--reviewer-kind', 'subagent', '--host', 'Antigravity',
  ]);
  assert.equal(okSeal.status, 0, okSeal.stdout + okSeal.stderr);
  const receipt = JSON.parse(await readFile(path.join(feature, 'review/r1-code.source.json'), 'utf8'));
  assert.ok(Number.isInteger(receipt.wallClockMs) && receipt.wallClockMs >= 20, JSON.stringify(receipt));

  // 验证 r2 相邻快照 delta.diff 同样采用 -U8
  await writeFile(path.join(feature, 'review/r1-verify.md'), [
    '无发现',
    '',
    '## 对账覆盖',
    '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
    '| --- | --- | --- | --- |',
    '| TC01-1 | 已核实 | `tests/core.test.mjs:6` `assert.equal(snap.count, 4)` | 不适用 |',
    '| TC02-1 | 已核实 | `tests/long-case.test.mjs:150` `assert.equal(computeExtraContextValue(4), 5)` | 不适用 |',
    '| TC03-1 | 已核实 | `scripts/browser-check.mjs:2` `if (!ok) process.exit(1)` | 不适用 |',
    '',
    '## 抽检范围',
    '- 已抽检 `tests/untouched.test.mjs`，无发现',
    '',
  ].join('\n'));
  const specSeal = runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--round', 'r1', '--axis', 'verify', '--file', 'review/r1-verify.md',
    '--reviewer-kind', 'subagent', '--host', 'Antigravity',
  ]);
  assert.equal(specSeal.status, 0, specSeal.stdout + specSeal.stderr);

  // 在 r2 修改第 9 行（computeExtraContextValue 上下文），验证 delta.diff 带入上下 8 行
  await writeFile(path.join(dir, 'src/core.js'), [
    ...padLines.slice(0, 7),
    'export function buildStreamMetricsSnapshot(count) {',
    '  return { count: count + 1, ok: true }; // r2 注释变更',
    '}',
    ...padLines.slice(7),
    'export function computeExtraContextValue(n) { return n + 1; }',
    'export function computeStreamBundleDigest(input) { return String(input).trim(); }',
    ...manyExports,
    '',
  ].join('\n'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r2-ok', '--', process.execPath, '--test', 'tests/core.test.mjs', 'tests/long-case.test.mjs', 'tests/untouched.test.mjs']).status, 0);
  assert.equal(runCli(QA_RUN, dir, [feature, 'browser-r2-ok', '--', process.execPath, path.join(feature, 'scripts/browser-check.mjs')]).status, 0);
  await writeFile(path.join(feature, 'qa-plan.md'), buildPlan({
    cases,
    rows: r1Rows.map((line) => line.replace('unit-r1', 'unit-r2-ok').replace('browser-r1', 'browser-r2-ok')),
  }));
  const gateAccR2 = runCli(QA_RUN, dir, [feature, 'gate-acceptance-r2', '--', process.execPath, QA_CHECK, 'acceptance', feature]);
  assert.equal(gateAccR2.status, 0, gateAccR2.stdout + gateAccR2.stderr);

  await writeDeep(path.join(feature, 'review-report.md'), [
    '## 范围说明',
    '- 仅范围内文件',
    '',
    '## 三档分流',
    '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| C1 | Code | r1 | 本次修 | 已修 | r2 | 静态：已处理 |',
    '',
  ].join('\n'));
  const collectR2 = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r2']);
  assert.equal(collectR2.status, 0, collectR2.stdout + collectR2.stderr);
  const deltaDiff = await readFile(path.join(feature, '_qa/review-package-delta.diff'), 'utf8');
  assert.match(deltaDiff, /contextPadLine1/, 'delta.diff 同样应使用 -U8 包含 contextPadLine1');
  assert.match(deltaDiff, /contextPadLine14/, 'delta.diff 同样应使用 -U8 包含 contextPadLine14');
  assert.ok(!deltaDiff.includes(`${dir}/`), 'norm后的 delta.diff 头不应泄露本地绝对根路径');
});

test('v3-C2-回归：extractChangedFilesFromDiff 正确解析删除、纯重命名及无前导斜杠路径，且 symbol-index 不泄露根路径并过滤 .scratch', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'qa-v3-c2-sym-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const syntheticDiff = [
    'diff --git a/Users/demo/repo/src/a.mjs b/Users/demo/repo/src/a.mjs',
    '--- a/Users/demo/repo/src/a.mjs',
    '+++ b/Users/demo/repo/src/a.mjs',
    '@@ -1 +1 @@',
    '-old',
    '+new',
    'diff --git a/Users/demo/repo/.scratch/f/_qa/round-snapshots/r1/repo/src/deleted.mjs b//dev/null',
    '--- a/Users/demo/repo/.scratch/f/_qa/round-snapshots/r1/repo/src/deleted.mjs',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-bye',
    'diff --git a/src/old-name.mjs b/src/new-name.mjs',
    'similarity index 100%',
    'rename from src/old-name.mjs',
    'rename to src/new-name.mjs',
    '',
  ].join('\n');
  const parsed = extractChangedFilesFromDiff(syntheticDiff, '/Users/demo/repo', ['/Users/demo/repo/.scratch/f/_qa/round-snapshots/r1/repo']);
  assert.deepEqual(parsed, ['src/a.mjs', 'src/deleted.mjs', 'src/new-name.mjs']);

  await writeDeep(path.join(dir, 'src/keep.mjs'), 'export function sampleAlphaSymbol() { return 1; }\n');
  git(dir, ['init']);
  git(dir, ['config', 'user.email', 'qa@example.com']);
  git(dir, ['config', 'user.name', 'QA']);
  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'init']);

  const feature = path.join(dir, '.scratch/demo');
  await writeDeep(path.join(feature, 'spec.md'), [
    '# 符号索引路径规范',
    '## User Stories',
    '1. 新增导出符号并屏蔽 .scratch',
    '## 交付命令',
    '```bash',
    'node --version',
    '```',
  ].join('\n'));
  const planCases = [
    '### TC01: 符号索引路径验证',
    '- Priority: P0',
    '- Covers: 1',
    '- Seam: static',
    '#### 验证断言',
    '1. 验证导出符号正确记录相对路径',
  ];
  const makeSymPlan = (ev = '尚未执行', st = 'BLOCKED', deliv = '待执行') => [
    'QA Schema: 4',
    'QA Mode: inline',
    'QA Review Coverage: 1',
    '',
    ...planCases,
    '',
    '## 执行记录',
    '| 用例 | 断言序号 | 状态 | 证据 | 绑定 | 备注 |',
    '| --- | --- | --- | --- | --- | --- |',
    `| TC01 | 1 | ${st} | ${ev} | | |`,
    '',
    '## 交付验证',
    '| 命令 | 证据 |',
    '| --- | --- |',
    `| \`node --version\` | ${deliv} |`,
    '',
    '## 计划变更',
    '- `src/added.mjs`：新增符号文件',
    '',
  ].join('\n');
  await writeDeep(path.join(feature, 'qa-plan.md'), makeSymPlan());
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-plan', '--', process.execPath, QA_CHECK, 'plan', feature]).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['init', feature, '--', 'src']).status, 0);
  await writeDeep(path.join(dir, 'src/added.mjs'), 'export function freshlyAddedVisibleSymbol() { return 2; }\n');
  await writeDeep(path.join(feature, 'helper.mjs'), 'export function scratchInternalSecretSymbol() { return 3; }\n');
  assert.equal(runCli(QA_RUN, dir, [feature, 'static-1', '--', 'node', '--version']).status, 0);
  assert.equal(runCli(QA_RUN, dir, [feature, 'deliv-1', '--', 'node', '--version']).status, 0);
  await writeDeep(path.join(feature, 'qa-plan.md'), makeSymPlan('`evidence/static-1.log`', 'PASS', '`evidence/deliv-1.log`'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-1', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);
  const collectRes = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--skip-preflight']);
  assert.equal(collectRes.status, 0, collectRes.stdout + collectRes.stderr);
  const symbolIndex = await readFile(path.join(feature, '_qa/review-context/symbol-index.md'), 'utf8');
  assert.match(symbolIndex, /freshlyAddedVisibleSymbol/);
  assert.match(symbolIndex, /改动来源：`src\/added\.mjs`/);
  assert.doesNotMatch(symbolIndex, /scratchInternalSecretSymbol/, '必须过滤 .scratch 目录下的符号');
  assert.equal(symbolIndex.includes(dir.replace(/^\//, '')), false, 'symbol-index 不得泄露剥离失败的绝对路径前缀');
});
