import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractFailedTestsFromLog } from '../qa-check/plan.mjs';

const QA_RUN = fileURLToPath(new URL('../qa-run.mjs', import.meta.url));
const QA_CHECK = fileURLToPath(new URL('../qa-check.mjs', import.meta.url));
const REVIEW_PACKAGE = fileURLToPath(new URL('../review-package.mjs', import.meta.url));
const REPO_ROOT = path.resolve(process.cwd());

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function writeDeep(file, content) {
  return mkdir(path.dirname(file), { recursive: true }).then(() => writeFile(file, content));
}

function runCli(script, cwd, args) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [script, ...args], { cwd, env, encoding: 'utf8' });
}

/** 创建覆盖 V1_Balanced、V2 与 V5 的可移植测试仓库 */
async function setupV4Repo(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'qa-v4-pack-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  git(dir, ['init', '--quiet']);
  git(dir, ['config', 'user.email', 'qa@example.internal']);
  git(dir, ['config', 'user.name', 'QA Test']);

  await writeDeep(path.join(dir, 'apps/demo/src/helpers/math-core.ts'), [
    'export function computeNormalizedRatio(raw: number, total: number): number | null {',
    '  if (total <= 0) return null;',
    '  return Math.round((raw / total) * 1000) / 1000;',
    '}',
    '',
  ].join('\n'));

  // 制造 >16 KB 的低密度大型生产文件，验证结构大纲 + 变动窗口 + 同文件辅助函数提取
  const padFuncs = Array.from({ length: 420 }, (_, idx) => (
    `function generatedHelperPadLine${idx + 1}(v: number) { return v + ${idx + 1}; }`
  ));
  await writeDeep(path.join(dir, 'apps/demo/src/store/large-store.ts'), [
    "import { computeNormalizedRatio } from '@/helpers/math-core';",
    'function localSanitizeMetric(v: number) {',
    '  return Number.isFinite(v) ? v : 0;',
    '}',
    ...padFuncs,
    'export function updateStoreMetric(raw: number, total: number) {',
    '  const safe = localSanitizeMetric(raw);',
    '  return computeNormalizedRatio(safe, total);',
    '}',
    '',
  ].join('\n'));

  await writeDeep(path.join(dir, 'apps/demo/src/caller/dashboard.ts'), [
    "import { updateStoreMetric } from '../store/large-store';",
    'export function readDashboardScore() {',
    '  return updateStoreMetric(3, 10);',
    '}',
    '',
  ].join('\n'));

  // 制造 >12 KB 非规格大清单文档
  const longChecklistLines = Array.from({ length: 180 }, (_, idx) => (
    `### 候选-${idx + 1}: 记录条目 ${idx + 1}\n${'细节说明文本 '.repeat(8)}\n`
  ));
  await writeDeep(path.join(dir, 'docs/plans/big-checklist.md'), [
    '# 优化候选总清单',
    '## 目录索引',
    ...longChecklistLines,
    '',
  ].join('\n'));

  await writeDeep(path.join(dir, 'tests/store.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { computeNormalizedRatio } from '../apps/demo/src/helpers/math-core.ts';",
    "test('必需单元主断言', () => {",
    '  assert.equal(computeNormalizedRatio(2, 4), 0.5);',
    '});',
    '',
  ].join('\n'));

  await writeDeep(path.join(dir, 'tests/sampled.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('常规抽检不展开项', () => {",
    '  assert.equal(1 + 1, 2);',
    '});',
    '',
  ].join('\n'));

  git(dir, ['add', '-A']);
  git(dir, ['commit', '--quiet', '-m', '初始基线']);

  const feature = path.join(dir, '.scratch/v4-demo');
  await writeDeep(path.join(feature, 'spec.md'), [
    '# v4 审查数据包验证',
    '## User Stories',
    '1. **US-1**：低密度大文件仅内联变动窗口与 1 跳依赖，并自动输出 Verify 预核验账本',
    '## Out of Scope',
    '- 历史审计日志保留归档',
    '## 交付命令',
    '```bash',
    'node --version',
    '```',
    '构建豁免：最小结构测试夹具无构建步骤（v4.1 门禁）',
  ].join('\n'));
  await writeDeep(path.join(feature, 'us-traceability.md'), [
    '| US 编号 | 实现文件 | 实现要点 |',
    '| --- | --- | --- |',
    '| US-1 | `apps/demo/src/store/large-store.ts` | 修复空总计分母边界 |',
    '',
  ].join('\n'));

  const makePlan = ({ rows, deliv = '待执行' }) => [
    'QA Schema: 4',
    'QA Mode: inline',
    'QA Review Coverage: 2',
    '',
    '### TC01: 必需单测断言',
    '- Priority: P0',
    '- Covers: 1',
    '- Seam: unit',
    '#### 验证断言',
    '1. updateStoreMetric 在非法输入下返回预期结果',
    '### TC02: 常规抽检项',
    '- Priority: P1',
    '- Covers: 1',
    '- Seam: unit',
    '#### 验证断言',
    '1. 基础加法恒等式',
    '',
    '## 执行记录',
    '| 用例 | 断言序号 | 状态 | 证据 | 绑定 | 备注 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
    '## 交付验证',
    '| 命令 | 证据 |',
    '| --- | --- |',
    `| \`node --version\` | ${deliv} |`,
    '',
    '## 计划变更',
    '- 无',
    '',
  ].join('\n');

  const blockedRows = [
    '| TC01 | 1 | BLOCKED | 尚未执行 | `tests/store.test.mjs` › 必需单元主断言 | |',
    '| TC02 | 1 | BLOCKED | 尚未执行 | `tests/sampled.test.mjs` › 常规抽检不展开项 | |',
  ];
  await writeDeep(path.join(feature, 'qa-plan.md'), makePlan({ rows: blockedRows }));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-plan-1', '--', process.execPath, QA_CHECK, 'plan', feature]).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, [
    'init', feature, '--',
    'apps/demo/src',
    'docs/plans/big-checklist.md',
    'tests',
  ]).status, 0);

  return { dir, feature, padFuncs, makePlan };
}

test('[V4-TC01&TC02&TC03] collect 原生生成 V1_Balanced code-packet、V2 verify-machine-facts 与 V5 r2 增量聚焦，并正确处理未首审轴', async (t) => {
  const { dir, feature, padFuncs, makePlan } = await setupV4Repo(t);

  // 修改 large-store、big-checklist、新增文件与测试文件
  await writeFile(path.join(dir, 'apps/demo/src/store/large-store.ts'), [
    "import { computeNormalizedRatio } from '@/helpers/math-core';",
    'function localSanitizeMetric(v: number) {',
    '  return Number.isFinite(v) && v >= 0 ? v : 0;',
    '}',
    ...padFuncs,
    'export function updateStoreMetric(raw: number, total: number) {',
    '  const safe = localSanitizeMetric(raw);',
    '  return computeNormalizedRatio(safe, total);',
    '}',
    '',
  ].join('\n'));
  await writeDeep(path.join(dir, 'apps/demo/src/store/fresh-guard.ts'), [
    'export function isPositiveTotal(total: number): boolean {',
    '  return Number.isFinite(total) && total > 0;',
    '}',
    '',
  ].join('\n'));
  const checklistOrig = await readFile(path.join(dir, 'docs/plans/big-checklist.md'), 'utf8');
  await writeFile(path.join(dir, 'docs/plans/big-checklist.md'), checklistOrig.replace('候选-1: 记录条目 1', '候选-1: 已实施完成'));
  await writeFile(path.join(dir, 'tests/store.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { computeNormalizedRatio } from '../apps/demo/src/helpers/math-core.ts';",
    "test('必需单元主断言', () => {",
    '  assert.equal(computeNormalizedRatio(-1, 0), null);',
    '  assert.equal(computeNormalizedRatio(2, 4), 0.5);',
    '});',
    '',
  ].join('\n'));

  // 制造未被引用的历史中间日志，验证 V2 自动屏蔽
  assert.equal(runCli(QA_RUN, dir, [feature, 'unused-old-temp', '--', 'node', '-e', 'console.log("unused")']).status, 0);
  // 跑真实 node --test 活跃日志
  assert.equal(runCli(QA_RUN, dir, [feature, 'unit-active', '--', process.execPath, '--test', 'tests/store.test.mjs', 'tests/sampled.test.mjs']).status, 0);

  const r1Rows = [
    '| TC01 | 1 | PASS | `evidence/unit-active.log` | `tests/store.test.mjs` › 必需单元主断言 | |',
    '| TC02 | 1 | PASS | `evidence/unit-active.log` | `tests/sampled.test.mjs` › 常规抽检不展开项 | |',
  ];
  await writeFile(path.join(feature, 'qa-plan.md'), makePlan({ rows: r1Rows }));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-1', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);

  const collectR1 = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r1']);
  assert.equal(collectR1.status, 0, collectR1.stdout + collectR1.stderr);

  // [V4-TC01] 验证 code-packet.md 与 r1-code.md 派发包
  const codePacket = await readFile(path.join(feature, '_qa/review-context/code-packet.md'), 'utf8');
  const codeDispatch = await readFile(path.join(feature, '_qa/review-dispatch/r1-code.md'), 'utf8');
  assert.match(codeDispatch, /_qa\/review-context\/code-packet\.md/);
  assert.match(codeDispatch, /V1_Balanced/);
  assert.match(codePacket, /## 本包已预组装闭合清单/);
  assert.match(codePacket, /`apps\/demo\/src\/store\/fresh-guard\.ts`（新增文件，全文/);
  assert.match(codePacket, /`docs\/plans\/big-checklist\.md`（大型清单文档/);
  assert.match(codePacket, /### `apps\/demo\/src\/store\/large-store\.ts`（变动窗口/);
  assert.match(codePacket, /#### 源码顶层结构大纲/);
  assert.match(codePacket, /`computeNormalizedRatio`（定义位于 `apps\/demo\/src\/helpers\/math-core\.ts:/);
  assert.match(codePacket, /apps\/demo\/src\/caller\/dashboard\.ts:/);
  assert.match(codePacket, /每条最多合并并查 1 次/);
  assert.ok(!/^diff --git a\/.*store\.test\.mjs\b/m.test(codePacket), 'Code Diff 必须物理剔除测试文件');
  assert.ok(!codePacket.includes('- 测试代码命中：'), 'Code symbol-index 必须物理屏蔽测试命中');

  // [V4-TC02] 验证 verify-machine-facts.md 与 r1-verify.md 派发包
  const facts = await readFile(path.join(feature, '_qa/review-context/verify-machine-facts.md'), 'utf8');
  const verifyDispatch = await readFile(path.join(feature, '_qa/review-dispatch/r1-verify.md'), 'utf8');
  assert.match(verifyDispatch, /0\.\s+\*\*Verify 活跃证据摘要与单元分层.*verify-machine-facts\.md/);
  assert.match(facts, /活跃引用日志账本（共 1 份活跃日志；已屏蔽其余 \d+ 份未引用历史中间日志）/);
  assert.match(facts, /`evidence\/unit-active\.log`\s*\|\s*存在\s*\|\s*0\s*\|\s*同树一致\s*\|\s*pass 2 \/ fail 0/);
  // §3 已整节删除：账本只保留必审单元源码规模与分层名单，不再输出谓词锚点或推测行号
  assert.match(facts, /必审单元（required）源码规模/);
  assert.doesNotMatch(facts, /断言谓词 `tests\/store\.test\.mjs:\d+`/, '账本不得再输出断言谓词锚点');
  assert.doesNotMatch(facts, /TC01-1\s*\|\s*命中\s*\|/, '账本不得再输出绑定定位行');
  assert.match(facts, /unit:tests\/store\.test\.mjs/);
  assert.match(facts, /required=\d+/, '账本须保留单元分层计数');
  assert.ok(!facts.includes('`undefined`('), '单元 ID 不得退化为 undefined');

  // 验证 manifest 与快照纳入四件套上下文文件
  const manifestR1 = JSON.parse(await readFile(path.join(feature, '_qa/review-package.json'), 'utf8'));
  assert.equal(manifestR1.contextBundle.verifyMachineFacts, '_qa/review-context/verify-machine-facts.md');
  assert.equal(manifestR1.contextBundle.codePacket, '_qa/review-context/code-packet.md');
  const snapManifestR1 = JSON.parse(await readFile(path.join(feature, manifestR1.snapshotManifest), 'utf8'));
  assert.ok(snapManifestR1.featureFiles['_qa/review-context/verify-machine-facts.md']);
  assert.ok(snapManifestR1.featureFiles['_qa/review-context/code-packet.md']);

  // [V4-TC03] 验证未完成首审 vs 已完成首审下的 V5 表现：
  // 场景 A：r1 仅封存 verify（未封存 code），r2 修改 large-store 并 collect → code 必须全量首审模式、verify 走 V5 增量聚焦
  const chR1 = JSON.parse(await readFile(path.join(feature, '_qa/review-challenge.json'), 'utf8'));
  await writeDeep(path.join(feature, 'review/r1-verify.md'), [
    '# Verify(r1)',
    '',
    '无发现',
    '',
    '## 对账覆盖',
    '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
    '| --- | --- | --- | --- |',
    '| TC01-1 | 已核实 | `tests/store.test.mjs:5` assert.equal(computeNormalizedRatio(-1, 0), null) | 不适用 |',
    '',
    '## 抽检范围',
    '- 抽检 `tests/sampled.test.mjs` — 无异常',
    '',
  ].join('\n'));
  assert.equal(runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--round', 'r1', '--axis', 'verify', '--nonce', chR1.nonce,
    '--host', 'TestHost', '--reviewer-kind', 'subagent', '--file', 'review/r1-verify.md',
  ]).status, 0);

  await writeFile(
    path.join(dir, 'apps/demo/src/store/fresh-guard.ts'),
    'export function isPositiveTotal(total: number): boolean {\n  return Number.isFinite(total) && total >= 1;\n}\n',
  );
  assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r2', '--', process.execPath, '--test', 'tests/store.test.mjs', 'tests/sampled.test.mjs']).status, 0);
  await writeFile(path.join(feature, 'qa-plan.md'), makePlan({
    rows: r1Rows.map((line) => line.replace('unit-active', 'unit-r2')),
  }));
  const acc2 = runCli(QA_RUN, dir, [feature, 'gate-acceptance-2', '--', process.execPath, QA_CHECK, 'acceptance', feature]);
  assert.equal(acc2.status, 0, acc2.stdout + acc2.stderr);
  await writeDeep(path.join(feature, 'review-report.md'), '审查方式：宿主=TestHost；双轴独立审查\n\n## 三档分流\n无发现\n');
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r2']).status, 0);

  const r2BriefA = await readFile(path.join(feature, '_qa/review-brief.md'), 'utf8');
  const r2CodeDispA = await readFile(path.join(feature, '_qa/review-dispatch/r2-code.md'), 'utf8');
  const r2VerifyDispA = await readFile(path.join(feature, '_qa/review-dispatch/r2-verify.md'), 'utf8');
  const r2PacketA = await readFile(path.join(feature, '_qa/review-context/code-packet.md'), 'utf8');
  assert.match(r2BriefA, /未首审轴（code）按全量基线/, '存在未首审轴时 brief 须明示全量基线入口');
  assert.match(r2CodeDispA, /review-package\.diff（-U8 全量首审基线）/, '从未首审的 code 轴 r2 仍走全量首审 diff');
  assert.match(r2CodeDispA, /首审全量模式（r2）/);
  assert.match(r2PacketA, /全量首审基线/);
  assert.ok(!r2VerifyDispA.includes('基线备查'), '已完成首审的 verify 轴必须移除全量基线备查');
  assert.match(r2VerifyDispA, /增量聚焦约束（V5）/);

  // 场景 B：r2 双轴均封存（含一个 [C1]），进入 r3 常规复审时（双轴均已首审）所有文件全面切换 V5 增量聚焦
  const chR2 = JSON.parse(await readFile(path.join(feature, '_qa/review-challenge.json'), 'utf8'));
  await writeDeep(path.join(feature, 'review/r2-code.md'), [
    '# Code(r2)',
    '',
    '## [C1] `isPositiveTotal` 示例边界提醒',
    '- 阻断类别：行为缺陷/竞态',
    '- 定位：`apps/demo/src/store/fresh-guard.ts:2`',
    '- 不变量：正数校验口径须统一',
    '- 证据：测试覆盖测试边界差异',
    '',
  ].join('\n'));
  await writeDeep(path.join(feature, 'review/r2-verify.md'), [
    '# Verify(r2)',
    '',
    '无发现',
    '',
    '## 对账覆盖',
    '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
    '| --- | --- | --- | --- |',
    '| TC01-1 | 已核实 | `tests/store.test.mjs:5` assert.equal(computeNormalizedRatio(-1, 0), null) | 不适用 |',
    '',
    '## 抽检范围',
    '- 抽检 `tests/sampled.test.mjs` — 无异常',
    '',
  ].join('\n'));
  assert.deepEqual(chR2.requiredAxes, ['code']);
  const sealR2Code = runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--round', 'r2', '--axis', 'code', '--nonce', chR2.nonce,
    '--host', 'TestHost', '--reviewer-kind', 'subagent', '--file', 'review/r2-code.md',
  ]);
  assert.equal(sealR2Code.status, 0, sealR2Code.stdout + sealR2Code.stderr);
  await writeFile(
    path.join(dir, 'apps/demo/src/store/fresh-guard.ts'),
    'export function isPositiveTotal(total: number): boolean {\n  return Number.isFinite(total) && total > 0;\n}\n',
  );
  assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r3', '--', process.execPath, '--test', 'tests/store.test.mjs', 'tests/sampled.test.mjs']).status, 0);
  await writeFile(path.join(feature, 'qa-plan.md'), makePlan({
    rows: r1Rows.map((line) => line.replace('unit-active', 'unit-r3')),
  }));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-3', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);
  await writeDeep(path.join(feature, 'review-report.md'), [
    '审查方式：宿主=TestHost；双轴独立审查',
    '',
    '## 三档分流',
    '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| C1 | Code | r2 | 本次修 | 已修 | r3 | `evidence/unit-r3.log` |',
    '',
  ].join('\n'));
  const collectR3 = runCli(REVIEW_PACKAGE, dir, [
    'collect', feature, '--round', 'r3', '--allow-manual-round', '--human-approval', '测试人工授权验证 V5 增量聚焦',
  ]);
  assert.equal(collectR3.status, 0, collectR3.stdout + collectR3.stderr);

  const r3BriefB = await readFile(path.join(feature, '_qa/review-brief.md'), 'utf8');
  const r3CodeDispB = await readFile(path.join(feature, '_qa/review-dispatch/r3-code.md'), 'utf8');
  const r3PacketB = await readFile(path.join(feature, '_qa/review-context/code-packet.md'), 'utf8');
  assert.ok(!r3BriefB.includes('review-package.diff'), '双轴已首审的 r3 review-brief 禁止引用全量 baseline diff');
  assert.ok(!r3CodeDispB.includes('基线备查'), 'V5 r3 Code dispatch 禁止出现基线备查');
  assert.match(r3CodeDispB, /增量聚焦约束（V5）/);
  assert.ok(!r3PacketB.includes('_qa/review-package.diff'), 'V5 r3 code-packet 禁止出现全量 baseline diff');
  assert.match(r3PacketB, /增量聚焦约束（V5）/);
});

test('[V4-TC04] 交付命令非零退出一律阻断：基线豁免机制已撤除，任何登记都不得放行', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'qa-v4-baseline-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  git(dir, ['init', '--quiet']);
  git(dir, ['config', 'user.email', 'qa@example.internal']);
  git(dir, ['config', 'user.name', 'QA Test']);

  await writeDeep(path.join(dir, 'src/mod.mjs'), 'export const val = 1;\n');
  await writeDeep(path.join(dir, 'tests/legacy.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('存量已知失败用例Alpha', () => { assert.equal(1, 2); });",
    "test('正常通过用例Beta', () => { assert.equal(2, 2); });",
    '',
  ].join('\n'));
  await writeDeep(path.join(dir, 'tests/feature.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { val } from '../src/mod.mjs';",
    "test('新功能主用例', () => { assert.equal(val, 1); });",
    '',
  ].join('\n'));
  git(dir, ['add', '-A']);
  git(dir, ['commit', '--quiet', '-m', 'init']);

  const feature = path.join(dir, '.scratch/baseline-check');
  await writeDeep(path.join(feature, 'spec.md'), [
    '# 基线既有失败锁定测试',
    '## User Stories',
    '1. **US-1**：核验新功能正常且存量既有失败受基线锁定约束',
    '## 交付命令',
    '```bash',
    'node --test tests/legacy.test.mjs tests/feature.test.mjs',
    '```',
    '构建豁免：最小结构测试夹具无构建步骤（v4.1 门禁）',
  ].join('\n'));
  await writeDeep(path.join(feature, 'us-traceability.md'), [
    '| US | 实现路径 | 要点 |',
    '| --- | --- | --- |',
    '| US-1 | `src/mod.mjs` | 核心模块 |',
  ].join('\n'));

  // 基线时真实运行交付命令获取基线红灯日志（qa-run exit 1，预期非零）
  const baseSuiteCmd = 'node --test tests/legacy.test.mjs tests/feature.test.mjs';
  const baseRun = runCli(QA_RUN, dir, [feature, 'baseline-suite', '--', 'node', '--test', 'tests/legacy.test.mjs', 'tests/feature.test.mjs']);
  assert.notEqual(baseRun.status, 0);

  const buildFeaturePlan = ({
    delivEv = '待执行',
    failureCell = '`存量已知失败用例Alpha`',
    baselineExtra = [],
    planChange = '- 无',
    tcEv = '尚未执行',
    tcStatus = 'BLOCKED',
  }) => [
    'QA Schema: 4',
    'QA Mode: inline',
    'QA Review Coverage: 2',
    '',
    '### TC01: 新功能核心通过',
    '- Priority: P0',
    '- Covers: 1',
    '- Seam: unit',
    '#### 验证断言',
    '1. val 等于预期数值',
    '',
    '## 执行记录',
    '| 用例 | 断言序号 | 状态 | 证据 | 绑定 | 备注 |',
    '| --- | --- | --- | --- | --- | --- |',
    `| TC01 | 1 | ${tcStatus} | ${tcEv} | \`tests/feature.test.mjs\` › 新功能主用例 | |`,
    '',
    '## 已知既有失败（基线锁定）',
    '| 命令 | 失败测试项 | 基线证据 | 追踪说明 |',
    '| --- | --- | --- | --- |',
    `| \`${baseSuiteCmd}\` | ${failureCell} | \`evidence/baseline-suite.log\` | 存量无关失败 |`,
    ...baselineExtra,
    '',
    '## 交付验证',
    '| 命令 | 证据 |',
    '| --- | --- |',
    `| \`${baseSuiteCmd}\` | ${delivEv} |`,
    '',
    '## 计划变更',
    planChange,
    '',
  ].join('\n');

  await writeDeep(path.join(feature, 'qa-plan.md'), buildFeaturePlan({}));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-plan-1', '--', process.execPath, QA_CHECK, 'plan', feature]).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['init', feature, '--', 'src/mod.mjs', 'tests/feature.test.mjs']).status, 0);

  // 改动 src/mod.mjs，跑通 TC01 与交付全集（交付日志仍因存量用例失败退出 1）
  await writeFile(path.join(dir, 'src/mod.mjs'), 'export const val = 2;\n');
  await writeFile(path.join(dir, 'tests/feature.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { val } from '../src/mod.mjs';",
    "test('新功能主用例', () => { assert.equal(val, 2); });",
    '',
  ].join('\n'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'tc01-pass', '--', 'node', '--test', 'tests/feature.test.mjs']).status, 0);
  await writeFile(path.join(feature, 'qa-plan.md'), buildFeaturePlan({ tcStatus: 'PASS', tcEv: '`evidence/tc01-pass.log`' }));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-1', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r1']).status, 0);

  const chR1 = JSON.parse(await readFile(path.join(feature, '_qa/review-challenge.json'), 'utf8'));
  await writeDeep(path.join(feature, 'review/r1-code.md'), '# Code(r1)\n\n无发现\n\n已核对 `tests/p0.test.mjs` 的本轮改动范围。\n');
  await writeDeep(path.join(feature, 'review/r1-verify.md'), [
    '# Verify(r1)',
    '',
    '无发现',
    '',
    '## 对账覆盖',
    '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
    '| --- | --- | --- | --- |',
    '| TC01-1 | 已核实 | `tests/feature.test.mjs:4` assert.equal(val, 2) | 不适用 |',
    '',
  ].join('\n'));
  assert.equal(runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--round', 'r1', '--axis', 'code', '--nonce', chR1.nonce,
    '--host', 'TestHost', '--reviewer-kind', 'subagent', '--file', 'review/r1-code.md',
  ]).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--round', 'r1', '--axis', 'verify', '--nonce', chR1.nonce,
    '--host', 'TestHost', '--reviewer-kind', 'subagent', '--file', 'review/r1-verify.md',
  ]).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['scaffold-report', feature]).status, 0);
  const reportText = (await readFile(path.join(feature, 'review-report.md'), 'utf8'))
    .replace('审查方式：宿主=<填写实际宿主名>；', '审查方式：宿主=TestHost；');
  await writeFile(path.join(feature, 'review-report.md'), reportText);

  // 1) 核心：交付命令非零退出**一律** VERIFICATION_FAILED 阻断——即使 qa-plan.md 登记了「已知既有失败（基线锁定）」
  // 交付命令真实非零退出（存量用例失败），证据路径与冻结计划保持一致，避免快照失效类阻塞项掩盖交付验证结论
  runCli(QA_RUN, dir, [feature, 'deliv-matched', '--', 'node', '--test', 'tests/legacy.test.mjs', 'tests/feature.test.mjs']);
  await writeFile(path.join(feature, 'qa-plan.md'), buildFeaturePlan({
    tcStatus: 'PASS',
    tcEv: '`evidence/tc01-pass.log`',
    delivEv: '`evidence/deliv-matched.log`',
  }));
  const reviewOk = runCli(QA_CHECK, dir, ['review', feature]);
  assert.notEqual(reviewOk.status, 0, '交付命令非零退出必须阻断');
  assert.match(reviewOk.stdout, /VERIFICATION_FAILED/);
  assert.doesNotMatch(reviewOk.stdout, /\[基线既有失败豁免\]/, '基线豁免机制已撤除，不得再输出豁免笔记');
  assert.doesNotMatch(reviewOk.stdout, /基线豁免未通过/, '基线豁免机制已撤除，不得再出现豁免评估措辞');

  // 2) 负向：崩溃导致无法解析失败项 → 仍 fail-closed 阻断，且不出现任何豁免措辞
  assert.deepEqual(extractFailedTestsFromLog('FATAL ERROR: heap out of memory\nAborted (core dumped)'), {
    parsed: false,
    failures: [],
  });
  await writeFile(path.join(dir, 'tests/legacy.test.mjs'), 'this is invalid javascript syntax (((\n');
  runCli(QA_RUN, dir, [feature, 'deliv-crash', '--', 'node', '--test', 'tests/legacy.test.mjs', 'tests/feature.test.mjs']);
  const reviewCrash = runCli(QA_CHECK, dir, ['review', feature]);
  assert.notEqual(reviewCrash.status, 0);
  assert.doesNotMatch(reviewCrash.stdout, /\[基线既有失败豁免\]/, '基线豁免机制已撤除');
  assert.doesNotMatch(reviewCrash.stdout, /基线豁免未通过/, '基线豁免机制已撤除');
});

test('[V4-TC05] ADR-0072、文档与全模板保持零业务私货与规范一致，且核心模块图无环', async () => {
  const [adr, guide, workflow, workflowTpl, readme, codeAxis, verifyAxis, qaProto] = await Promise.all([
    readFile(path.join(REPO_ROOT, 'docs/adr/0072-qa-workflow-v4-review-context-and-machine-facts.md'), 'utf8'),
    readFile(path.join(REPO_ROOT, 'docs/agents/qa-workflow-guide.md'), 'utf8'),
    readFile(path.join(REPO_ROOT, 'docs/agents/qa-workflow.md'), 'utf8'),
    readFile(path.join(REPO_ROOT, '.claude/skills/setup-qa-workflow/templates/qa-workflow.md'), 'utf8'),
    readFile(path.join(REPO_ROOT, 'tooling/scripts/README.md'), 'utf8'),
    readFile(path.join(REPO_ROOT, '.claude/skills/code-review/references/code-axis.md'), 'utf8'),
    readFile(path.join(REPO_ROOT, '.claude/skills/code-review/references/verify-axis.md'), 'utf8'),
    readFile(path.join(REPO_ROOT, '.claude/skills/code-review/references/qa-protocol.md'), 'utf8'),
  ]);

  for (const token of ['V1_Balanced', 'V2', 'V5', 'Case-B1', '效果证据口径', 'output_config.effort', 'K = 1']) {
    assert.match(adr, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `ADR-0072 缺少 ${token}`);
  }
  assert.match(guide, /output_config\.effort/);
  assert.match(guide, /~\/\.claude\/settings\.json/);
  assert.match(guide, /red-falsify-\*\.log/);
  assert.match(guide, /不设任何既有失败豁免|交付命令非零退出/);
  assert.match(workflow, /code-packet\.md/);
  assert.match(workflow, /verify-machine-facts\.md/);
  assert.match(workflowTpl, /code-packet\.md/);
  assert.match(workflowTpl, /verify-machine-facts\.md/);
  assert.match(readme, /extractFailedTestsFromLog/);
  assert.match(readme, /summarizeLogTestCounts/);
  assert.match(codeAxis, /code-packet\.md/);
  assert.match(verifyAxis, /verify-machine-facts\.md/);
  assert.match(qaProto, /code-packet\.md[\s\S]*verify-machine-facts\.md/);

  // 验证生产脚本无本仓业务私货泄漏
  const [ctxBundle, dispBundle, tplWorkflow] = await Promise.all([
    readFile(path.join(REPO_ROOT, 'tooling/scripts/review-package/context-bundle.mjs'), 'utf8'),
    readFile(path.join(REPO_ROOT, 'tooling/scripts/review-package/dispatch-bundle.mjs'), 'utf8'),
    readFile(path.join(REPO_ROOT, '.claude/skills/setup-qa-workflow/templates/qa-workflow.md'), 'utf8'),
  ]);
  for (const content of [ctxBundle, dispBundle, tplWorkflow]) {
    assert.doesNotMatch(content, /@repo\/web|apps\/web\/src|_lib\/agent\/|test_user|AI 聚合平台/);
  }
  const st = await stat(path.join(REPO_ROOT, '.agents/skills'));
  assert.ok(st);
});
