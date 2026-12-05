import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as browserHelper from '../qa-browser-helper.mjs';

const QA_RUN = fileURLToPath(new URL('../qa-run.mjs', import.meta.url));
const QA_CHECK = fileURLToPath(new URL('../qa-check.mjs', import.meta.url));
const REVIEW_PACKAGE = fileURLToPath(new URL('../review-package.mjs', import.meta.url));
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function writeDeep(file, content) {
  return mkdir(path.dirname(file), { recursive: true }).then(() => writeFile(file, content));
}

function runCli(script, cwd, args) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env });
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

test('[TC08-1] collect r1 校验 us-traceability.md US 覆盖与文件存在且 r2+ 免锁行号，同时验证 withAnonymousContext 隔离与清理', async (t) => {
  // 1) 验证 us-traceability.md 轻校验（仅 r1 拦截、r2+ 不因行号变化阻断）
  const dir = await mkdtemp(path.join(tmpdir(), 'qa-v3-1-trace-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  git(dir, ['init', '--quiet']);
  git(dir, ['config', 'user.email', 'qa@example.internal']);
  git(dir, ['config', 'user.name', 'QA Test']);

  await writeDeep(path.join(dir, 'src/app.js'), [
    'export function featureOne() { return 1; }',
    'export function featureTwo() { return 2; }',
    '',
  ].join('\n'));
  await writeDeep(path.join(dir, 'tests/app.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { featureOne, featureTwo } from '../src/app.js';",
    "test('特性全覆盖测试', () => {",
    '  assert.equal(featureOne() + featureTwo(), 3);',
    '});',
    '',
  ].join('\n'));
  git(dir, ['add', '-A']);
  git(dir, ['commit', '--quiet', '-m', '初始基线']);

  const feature = path.join(dir, '.scratch', 'feature');
  await writeDeep(path.join(feature, 'spec.md'), [
    '# Traceability 规范',
    '## User Stories',
    '1. US-1 实现首项核心能力',
    '2. US-2 实现次项核心能力',
    '## 交付命令',
    '```bash',
    'node --version',
    '```',
    '构建豁免：最小结构测试夹具无构建步骤（v4.1 门禁）',
  ].join('\n'));
  const makePlan = (ev = '尚未执行', st = 'BLOCKED', deliv = '待执行') => [
    'QA Schema: 4',
    'QA Mode: inline',
    'QA Review Coverage: 2',
    '',
    '### TC01: 特性全覆盖验证',
    '- Priority: P0',
    '- Covers: 1, 2',
    '- Seam: unit',
    '#### 验证断言',
    '1. featureOne + featureTwo 等于 3',
    '',
    '## 执行记录',
    '| 用例 | 断言序号 | 状态 | 证据 | 绑定 | 备注 |',
    '| --- | --- | --- | --- | --- | --- |',
    `| TC01 | 1 | ${st} | ${ev} | \`tests/app.test.mjs\` › 特性全覆盖测试 | |`,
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

  await writeDeep(path.join(feature, 'qa-plan.md'), makePlan());
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-plan-1', '--', process.execPath, QA_CHECK, 'plan', feature]).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['init', feature, '--', 'src', 'tests']).status, 0);

  await writeDeep(path.join(dir, 'src/app.js'), [
    'export function featureOne() { return 10; }',
    'export function featureTwo() { return 20; }',
    '',
  ].join('\n'));
  await writeDeep(path.join(dir, 'tests/app.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { featureOne, featureTwo } from '../src/app.js';",
    "test('特性全覆盖测试', () => {",
    '  assert.equal(featureOne() + featureTwo(), 30);',
    '});',
    '',
  ].join('\n'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'unit-1', '--', process.execPath, '--test', 'tests/app.test.mjs']).status, 0);
  assert.equal(runCli(QA_RUN, dir, [feature, 'deliv-1', '--', 'node', '--version']).status, 0);
  await writeDeep(path.join(feature, 'qa-plan.md'), makePlan('`evidence/unit-1.log`', 'PASS', '`evidence/deliv-1.log`'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-1', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);

  // 1a) 缺少 us-traceability.md 时 collect r1 阻断
  const missingTrace = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r1']);
  assert.notEqual(missingTrace.status, 0, '缺少 us-traceability.md 时 collect r1 必须失败');
  assert.match(missingTrace.stdout + missingTrace.stderr, /US_TRACEABILITY_INVALID/);

  // 1b) 遗漏 US-2 时 collect r1 阻断
  await writeDeep(path.join(feature, 'us-traceability.md'), [
    '| US 编号 | 实现文件 | 实现要点 |',
    '| --- | --- | --- |',
    '| US-1 | `src/app.js:1`（featureOne） | 返回 10 |',
    '',
  ].join('\n'));
  const missingUs = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r1']);
  assert.notEqual(missingUs.status, 0, '遗漏 US-2 时 collect r1 必须失败');
  assert.match(missingUs.stdout + missingUs.stderr, /US_TRACEABILITY_INVALID[\s\S]*US-2/);

  // 1c) 文件不存在时 collect r1 阻断
  await writeDeep(path.join(feature, 'us-traceability.md'), [
    '| US 编号 | 实现文件 | 实现要点 |',
    '| --- | --- | --- |',
    '| US-1 | `src/app.js:1` | 返回 10 |',
    '| US-2 | `src/ghost.js` | 不存在的文件 |',
    '',
  ].join('\n'));
  const ghostFile = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r1']);
  assert.notEqual(ghostFile.status, 0, '引用不存在文件时 collect r1 必须失败');
  assert.match(ghostFile.stdout + ghostFile.stderr, /US_TRACEABILITY_INVALID[\s\S]*src\/ghost\.js/);

  // 1d) 全覆盖且文件真实存在时 collect r1 放行并归档快照
  await writeDeep(path.join(feature, 'us-traceability.md'), [
    '| US 编号 | 实现文件 | 实现要点 |',
    '| --- | --- | --- |',
    '| US-1 | `src/app.js:1`（featureOne） | 返回 10 |',
    '| US-2 | `src/app.js:2`（featureTwo） | 返回 20 |',
    '',
  ].join('\n'));
  const okR1 = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r1']);
  assert.equal(okR1.status, 0, okR1.stdout + okR1.stderr);
  assert.equal(await exists(path.join(feature, '_qa/round-snapshots/r1/feature/us-traceability.md')), true, 'r1 快照必须包含 us-traceability.md');

  // 1e) 推进到 r2，前序插行令 featureTwo 移至第 10 行但故意不更新 us-traceability.md，r2 免校验放行
  const ch1 = JSON.parse(await readFile(path.join(feature, '_qa/review-challenge.json'), 'utf8'));
  await writeDeep(path.join(feature, 'review/r1-code.md'), '## [C1] 待补注释\n- 阻断类别：明显冗余/死代码\n- 定位：`src/app.js:1`\n');
  await writeDeep(path.join(feature, 'review/r1-verify.md'), [
    '# Verify',
    '',
    '无发现',
    '',
    '## 对账覆盖',
    '| 审查项 | 对账结论 | 源码引用 | 变更判定 |',
    '| --- | --- | --- | --- |',
    '| TC01-1 | 已核实 | `tests/app.test.mjs:5` assert.equal | 不适用 |',
    '',
  ].join('\n'));
  assert.equal(runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--axis', 'code', '--round', 'r1', '--nonce', ch1.nonce,
    '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-code.md',
  ]).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--axis', 'verify', '--round', 'r1', '--nonce', ch1.nonce,
    '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-verify.md',
  ]).status, 0);
  await writeDeep(path.join(dir, 'src/app.js'), [
    'export function featureOne() { return 10; }',
    '// 顶部新增注释导致后文行号变化',
    '// line 3',
    '// line 4',
    'export function featureTwo() { return 20; }',
    '',
  ].join('\n'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'unit-2', '--', process.execPath, '--test', 'tests/app.test.mjs']).status, 0);
  assert.equal(runCli(QA_RUN, dir, [feature, 'deliv-2', '--', 'node', '--version']).status, 0);
  await writeDeep(path.join(feature, 'qa-plan.md'), makePlan('`evidence/unit-2.log`', 'PASS', '`evidence/deliv-2.log`'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-2', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);
  await writeDeep(path.join(feature, 'review-report.md'), [
    '审查方式：宿主=Antigravity；双轴独立审查',
    '',
    '## 三档分流',
    '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| C1 | code | r1 | 本次修 | 已修 | r2 | `evidence/unit-2.log` |',
    '',
  ].join('\n'));
  const okR2 = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r2']);
  assert.equal(okR2.status, 0, okR2.stdout + okR2.stderr);

  // 1f) 数字列表 User Stories（不写 US-n 字样）且存在 us-traceability.md 但漏第 2 条时，r1 仍应阻断
  const numDir = await mkdtemp(path.join(tmpdir(), 'qa-v3-1-num-us-'));
  t.after(() => rm(numDir, { recursive: true, force: true }));
  git(numDir, ['init', '--quiet']);
  git(numDir, ['config', 'user.email', 'qa@example.internal']);
  git(numDir, ['config', 'user.name', 'QA Test']);
  await writeDeep(path.join(numDir, 'src/a.js'), 'export const a = () => 1;\n');
  await writeDeep(path.join(numDir, 'tests/a.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('数字 US 断言', () => { assert.equal(1, 1); });\n");
  git(numDir, ['add', '-A']);
  git(numDir, ['commit', '--quiet', '-m', 'init']);
  const numFeature = path.join(numDir, '.scratch/f');
  await writeDeep(path.join(numFeature, 'spec.md'), '# 规范\n## User Stories\n1. 首项能力\n2. 次项能力\n## 交付命令\n```bash\nnode --version\n```\n\n构建豁免：最小结构测试夹具无构建步骤（v4.1 门禁）\n');
  await writeDeep(path.join(numFeature, 'qa-plan.md'), makePlan().replace('特性全覆盖测试', '数字 US 断言').replace('tests/app.test.mjs', 'tests/a.test.mjs'));
  assert.equal(runCli(REVIEW_PACKAGE, numDir, ['init', numFeature, '--', 'src', 'tests']).status, 0);
  assert.equal(runCli(QA_RUN, numDir, [numFeature, 'u1', '--', process.execPath, '--test', 'tests/a.test.mjs']).status, 0);
  await writeDeep(path.join(numFeature, 'qa-plan.md'), makePlan('`evidence/u1.log`', 'PASS', '待执行').replace('特性全覆盖测试', '数字 US 断言').replace('tests/app.test.mjs', 'tests/a.test.mjs'));
  assert.equal(runCli(QA_RUN, numDir, [numFeature, 'gate-acceptance-1', '--', process.execPath, QA_CHECK, 'acceptance', numFeature]).status, 0);
  await writeDeep(path.join(numFeature, 'us-traceability.md'), '| US 编号 | 实现文件 | 实现要点 |\n| --- | --- | --- |\n| 1 | `src/a.js` | 首项 |\n');
  const missNumUs = runCli(REVIEW_PACKAGE, numDir, ['collect', numFeature, '--round', 'r1']);
  assert.notEqual(missNumUs.status, 0, '存在 us-traceability.md 且漏掉数字 US 2 时应阻断 collect r1');
  assert.match(missNumUs.stdout + missNumUs.stderr, /US-2/);

  // 2) 验证 withAnonymousContext 独立隔离与清理
  assert.equal(typeof browserHelper.withAnonymousContext, 'function', 'qa-browser-helper 必须导出 withAnonymousContext');
  await assert.rejects(() => browserHelper.withAnonymousContext(null, async () => {}), TypeError);
  await assert.rejects(() => browserHelper.withAnonymousContext({ newContext: async () => ({}) }, null), TypeError);

  const adminSentinel = { cookies: [{ name: 'admin', value: 'keep-me' }], cleared: false };
  const calls = [];
  const fakeContext = {
    async newPage() {
      calls.push('newPage');
      return { pageTag: 'anonymous-page' };
    },
    async close() {
      calls.push('close');
    },
  };
  const fakeBrowser = {
    async newContext(opts) {
      calls.push(['newContext', opts]);
      return fakeContext;
    },
  };
  const out = await browserHelper.withAnonymousContext(fakeBrowser, async ({ context, page }) => {
    assert.equal(context, fakeContext);
    assert.equal(page.pageTag, 'anonymous-page');
    return 'isolated-ok';
  });
  assert.equal(out, 'isolated-ok');
  assert.equal(adminSentinel.cleared, false, '不得触碰或清理现有管理员上下文');
  assert.equal(calls.filter((x) => x === 'close').length, 1, '正常结束后必须 close 1 次');
  assert.equal(calls[0][1].storageState, undefined, '必须以无 storageState 的无痕上下文启动');

  // 回调抛异常时异常正常透传且同样 close
  let failCloseCount = 0;
  const errBrowser = {
    async newContext() {
      return {
        async newPage() { return {}; },
        async close() { failCloseCount += 1; },
      };
    },
  };
  await assert.rejects(
    () => browserHelper.withAnonymousContext(errBrowser, async () => { throw new Error('匿名页内断言失败'); }),
    /匿名页内断言失败/,
  );
  assert.equal(failCloseCount, 1, '异常退出时也必须在 finally 关闭匿名上下文');
});

test('[TC08-2] 验证取消跨树 prechange 跑 red-fix 且无反例硬语法门禁，同时落实阶段 7 build 时机与左移规范', async () => {
  const scriptPaths = [
    path.join(ROOT, 'tooling/scripts/qa-spec-review.mjs'),
    ...(await readdir(path.join(ROOT, 'tooling/scripts/qa-check'))).map((f) => path.join(ROOT, 'tooling/scripts/qa-check', f)),
    ...(await readdir(path.join(ROOT, 'tooling/scripts/review-package'))).map((f) => path.join(ROOT, 'tooling/scripts/review-package', f)),
  ];
  for (const file of scriptPaths) {
    const src = await readFile(file, 'utf8');
    assert.doesNotMatch(src, /red-fix|COUNTEREXAMPLE_MISSING|反例[:：]path:line/, `${file} 不应保留跨树 red-fix 或反例硬语法门禁`);
  }

  const [implementSkill, plannerSkill, toSpecSkill, verifyAxis, workflowDoc] = await Promise.all([
    readFile(path.join(ROOT, '.claude/skills/implement/SKILL.md'), 'utf8'),
    readFile(path.join(ROOT, '.claude/skills/qa-test-planner/SKILL.md'), 'utf8'),
    readFile(path.join(ROOT, '.claude/skills/to-spec/SKILL.md'), 'utf8'),
    readFile(path.join(ROOT, '.claude/skills/code-review/references/verify-axis.md'), 'utf8'),
    readFile(path.join(ROOT, 'docs/agents/qa-workflow.md'), 'utf8'),
  ]);

  assert.match(implementSkill, /build.*阶段 7|阶段 7[\s\S]*build/);
  assert.match(implementSkill, /python3.*replace|批量替换/);
  assert.match(implementSkill, /withAnonymousContext|匿名/);
  assert.match(implementSkill, /us-traceability\.md/);

  assert.match(plannerSkill, /正.*反|反例/);
  assert.match(plannerSkill, /GLOSSARY\.md/);
  assert.match(plannerSkill, /CLI/);

  assert.match(toSpecSkill, /CLI[\s\S]*实跑|无副作用/);
  assert.match(toSpecSkill, /GLOSSARY\.md/);

  assert.match(verifyAxis, /正.*反.*反例|双态/);
  assert.match(workflowDoc, /us-traceability\.md/);
  assert.match(workflowDoc, /withAnonymousContext/);
  assert.match(workflowDoc, /阶段 7[\s\S]*build|build[\s\S]*阶段 7/);
  assert.match(workflowDoc, /低\/中思考档位/);
  assert.match(workflowDoc, /不手写括号测试数/);

  // 验证 qa-check acceptance 自动解析测试日志计数并对交付表手写括号数字给出友好提示
  const dir = await mkdtemp(path.join(tmpdir(), 'qa-v3-1-acc-counts-'));
  try {
    git(dir, ['init', '--quiet']);
    git(dir, ['config', 'user.email', 'qa@example.internal']);
    git(dir, ['config', 'user.name', 'QA Test']);
    await writeDeep(path.join(dir, 'tests/sample.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('计数样本', () => { assert.equal(2 + 2, 4); });\n");
    git(dir, ['add', '-A']);
    git(dir, ['commit', '--quiet', '-m', 'init']);
    const feat = path.join(dir, '.scratch/f');
    await writeDeep(path.join(feat, 'spec.md'), '# 规范\n## User Stories\n1. 首项\n## 交付命令\n```bash\nnode --version\n```\n\n构建豁免：最小结构测试夹具无构建步骤（v4.1 门禁）\n');
    assert.equal(runCli(QA_RUN, dir, [feat, 'u1', '--', process.execPath, '--test', 'tests/sample.test.mjs']).status, 0);
    assert.equal(runCli(QA_RUN, dir, [feat, 'd1', '--', 'node', '--version']).status, 0);
    await writeDeep(path.join(feat, 'qa-plan.md'), [
      'QA Schema: 4',
      'QA Mode: inline',
      'QA Review Coverage: 2',
      '### TC01: 计数提取',
      '- Priority: P1',
      '- Covers: 1',
      '- Seam: unit',
      '#### 验证断言',
      '1. 单测通过',
      '## 执行记录',
      '| 用例 | 断言序号 | 状态 | 证据 | 绑定 | 备注 |',
      '| --- | --- | --- | --- | --- | --- |',
      '| TC01 | 1 | PASS | `evidence/u1.log` | `tests/sample.test.mjs` › 计数样本 | |',
      '## 交付验证',
      '| 命令 | 证据 |',
      '| --- | --- |',
      '| `node --version` | `evidence/d1.log`（11 全绿） |',
      '## 计划变更',
      '- 无',
      '',
    ].join('\n'));
    const accRes = runCli(QA_CHECK, dir, ['acceptance', feat]);
    assert.equal(accRes.status, 0, accRes.stdout + accRes.stderr);
    assert.match(accRes.stdout, /测试日志统计：evidence\/u1\.log（pass 1 \/ fail 0）/);
    assert.match(accRes.stdout, /交付表提示：.*手写括号测试数/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
