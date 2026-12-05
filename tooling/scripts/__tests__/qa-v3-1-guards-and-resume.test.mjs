import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const QA_RUN = fileURLToPath(new URL('../qa-run.mjs', import.meta.url));
const QA_CHECK = fileURLToPath(new URL('../qa-check.mjs', import.meta.url));
const REVIEW_PACKAGE = fileURLToPath(new URL('../review-package.mjs', import.meta.url));
const PROVENANCE = fileURLToPath(new URL('../qa-check/provenance.mjs', import.meta.url));

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function writeDeep(file, content) {
  return mkdir(path.dirname(file), { recursive: true }).then(() => writeFile(file, content));
}

function runCli(script, cwd, args) {
  return spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function setupReviewRepo(t, prefix = 'qa-v3-1-guard-') {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  git(dir, ['init', '--quiet']);
  git(dir, ['config', 'user.email', 'qa@example.internal']);
  git(dir, ['config', 'user.name', 'QA Test']);

  await writeDeep(path.join(dir, 'src/app.js'), 'export function calcTotal(n) { return n + 1; }\n');
  await writeDeep(path.join(dir, 'tests/app.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { calcTotal } from '../src/app.js';",
    "test('计算总和正确', () => {",
    '  assert.equal(calcTotal(1), 2);',
    '});',
    '',
  ].join('\n'));
  git(dir, ['add', '-A']);
  git(dir, ['commit', '--quiet', '-m', '初始基线']);

  const feature = path.join(dir, '.scratch', 'feature');
  await writeDeep(path.join(feature, 'spec.md'), [
    '# 守卫与续传特性',
    '## User Stories',
    '1. 核心守卫能力',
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
    '### TC01: 核心守卫验证',
    '- Priority: P0',
    '- Covers: 1',
    '- Seam: unit',
    '#### 验证断言',
    '1. calcTotal 返回递增数值',
    '',
    '## 执行记录',
    '| 用例 | 断言序号 | 状态 | 证据 | 绑定 | 备注 |',
    '| --- | --- | --- | --- | --- | --- |',
    `| TC01 | 1 | ${st} | ${ev} | \`tests/app.test.mjs\` › 计算总和正确 | |`,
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

  await writeDeep(path.join(dir, 'src/app.js'), 'export function calcTotal(n) { return n + 2; }\n');
  await writeDeep(path.join(dir, 'tests/app.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { calcTotal } from '../src/app.js';",
    "test('计算总和正确', () => {",
    '  assert.equal(calcTotal(1), 3);',
    '});',
    '',
  ].join('\n'));

  assert.equal(runCli(QA_RUN, dir, [feature, 'unit-1', '--', process.execPath, '--test', 'tests/app.test.mjs']).status, 0);
  assert.equal(runCli(QA_RUN, dir, [feature, 'deliv-1', '--', 'node', '--version']).status, 0);
  await writeDeep(path.join(feature, 'qa-plan.md'), makePlan('`evidence/unit-1.log`', 'PASS', '`evidence/deliv-1.log`'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-1', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);

  const collected = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r1']);
  assert.equal(collected.status, 0, collected.stdout + collected.stderr);
  const challenge = JSON.parse(await readFile(path.join(feature, '_qa/review-challenge.json'), 'utf8'));
  return { dir, feature, challenge };
}

function makeNoFindingRaw(axisLabel) {
  if (axisLabel === 'Code') {
    return '# Code 轴审查报告(Round 1)\n\n无发现\n\n已核对 `tests/app.test.mjs` 与 `src/app.js` 的本轮改动范围。\n';
  }
  return [
    '# Verify 轴审查报告(Round 1)',
    '',
    '无发现',
    '',
    '## 对账覆盖',
    '| 审查项 | 对账结论 | 源码引用 | 变更判定 |',
    '| --- | --- | --- | --- |',
    '| TC01-1 | 已核实 | `tests/app.test.mjs:5` assert.equal(calcTotal(1), 3) | 不适用 |',
    '',
  ].join('\n');
}

test('[TC02-1] 瞬时全轴屏障：requiredAxes 单轴或 nonce 不匹配时 check-ready 与 scaffold-report 拒绝，双轴齐备后放行', async (t) => {
  const { dir, feature, challenge } = await setupReviewRepo(t);

  // 未封存任何轴时 check-ready 与 scaffold-report 均拒绝
  const ready0 = runCli(REVIEW_PACKAGE, dir, ['check-ready', feature]);
  assert.notEqual(ready0.status, 0, '双轴未封存时 check-ready 必须失败');
  assert.match(ready0.stdout + ready0.stderr, /AXES_NOT_READY/);

  const scaffold0 = runCli(REVIEW_PACKAGE, dir, ['scaffold-report', feature]);
  assert.notEqual(scaffold0.status, 0, '双轴未封存时 scaffold-report 必须拒绝');
  assert.match(scaffold0.stdout + scaffold0.stderr, /AXES_NOT_READY/);

  // 仅封存 code 轴，仍缺 verify 轴
  await writeDeep(path.join(feature, 'review/r1-code.md'), makeNoFindingRaw('Code'));
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['seal', feature, '--axis', 'code', '--round', 'r1', '--nonce', challenge.nonce, '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-code.md']).status, 0);

  const ready1 = runCli(REVIEW_PACKAGE, dir, ['check-ready', feature]);
  assert.notEqual(ready1.status, 0, '仅有单轴完成 seal 时 check-ready 必须失败');
  assert.match(ready1.stdout + ready1.stderr, /verify/);

  const scaffold1 = runCli(REVIEW_PACKAGE, dir, ['scaffold-report', feature]);
  assert.notEqual(scaffold1.status, 0, '仅有单轴完成 seal 时 scaffold-report 必须拒绝');

  // 伪造旧 nonce 的 verify 凭据（先临时写 verify 原文测试防错）
  await writeDeep(path.join(feature, 'review/r1-verify.md'), makeNoFindingRaw('Verify'));
  await writeDeep(path.join(feature, 'review/r1-verify.source.json'), JSON.stringify({
    round: 'r1',
    axis: 'verify',
    nonce: 'stale-nonce',
    rawFile: 'review/r1-verify.md',
    sha256: '0'.repeat(64),
    treeDigest: challenge.treeDigest,
    reviewerKind: 'subagent',
    host: 'Antigravity',
    completedAt: new Date().toISOString(),
  }, null, 2));
  const readyStale = runCli(REVIEW_PACKAGE, dir, ['check-ready', feature]);
  assert.notEqual(readyStale.status, 0, 'nonce 不匹配时 check-ready 必须拒绝');

  // 删除伪造凭据，完成 verify 正常 seal 后两命令放行
  await rm(path.join(feature, 'review/r1-verify.source.json'), { force: true });
  const sealV = runCli(REVIEW_PACKAGE, dir, ['seal', feature, '--axis', 'verify', '--round', 'r1', '--nonce', challenge.nonce, '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-verify.md']);
  assert.equal(sealV.status, 0, sealV.stdout + sealV.stderr);

  const ready2 = runCli(REVIEW_PACKAGE, dir, ['check-ready', feature, '--round', 'r1']);
  assert.equal(ready2.status, 0, ready2.stdout + ready2.stderr);

  // check-ready --round 传入非当前轮次时拒绝放行
  const wrongRoundReady = runCli(REVIEW_PACKAGE, dir, ['check-ready', feature, '--round', 'r2']);
  assert.notEqual(wrongRoundReady.status, 0, 'check-ready --round 与当前 challenge 不匹配时必须拒绝');
  assert.match(wrongRoundReady.stdout + wrongRoundReady.stderr, /AXES_NOT_READY/);

  const scaffold2 = runCli(REVIEW_PACKAGE, dir, ['scaffold-report', feature]);
  assert.equal(scaffold2.status, 0, scaffold2.stdout + scaffold2.stderr);
  assert.equal(await exists(path.join(feature, 'review-report.md')), true);
});

test('[TC02-2] seal 期间 live 工作区漂移时写入 liveDriftDetected 并使 qa-check review 判定 SUPERSEDED 阻塞', async (t) => {
  const { dir, feature, challenge } = await setupReviewRepo(t);
  await writeDeep(path.join(feature, 'review/r1-code.md'), makeNoFindingRaw('Code'));
  await writeDeep(path.join(feature, 'review/r1-verify.md'), makeNoFindingRaw('Verify'));

  // 在审查封存期间修改白名单内源码，模拟主代理抢跑改码
  await writeDeep(path.join(dir, 'src/app.js'), 'export function calcTotal(n) { return n + 99; }\n');

  const sealCode = runCli(REVIEW_PACKAGE, dir, ['seal', feature, '--axis', 'code', '--round', 'r1', '--nonce', challenge.nonce, '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-code.md']);
  assert.equal(sealCode.status, 0, sealCode.stdout + sealCode.stderr);
  const sealV = runCli(REVIEW_PACKAGE, dir, ['seal', feature, '--axis', 'verify', '--round', 'r1', '--nonce', challenge.nonce, '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-verify.md']);
  assert.equal(sealV.status, 0, sealV.stdout + sealV.stderr);

  const codeReceipt = JSON.parse(await readFile(path.join(feature, 'review/r1-code.source.json'), 'utf8'));
  assert.equal(codeReceipt.liveDriftDetected, true, 'live 工作区漂移后 .source.json 必须记录 liveDriftDetected: true');

  // 模拟封存后回滚代码并刷新交付验证时间线，验证仅凭 liveDriftDetected 仍能强制阻断在 BLOCKED / SUPERSEDED
  await writeDeep(path.join(dir, 'src/app.js'), 'export function calcTotal(n) { return n + 2; }\n');
  assert.equal(runCli(QA_RUN, dir, [feature, 'deliv-2', '--', 'node', '--version']).status, 0);
  const currentPlan = await readFile(path.join(feature, 'qa-plan.md'), 'utf8');
  await writeFile(path.join(feature, 'qa-plan.md'), currentPlan.replace('`evidence/deliv-1.log`', '`evidence/deliv-2.log`'));

  const scaffold = runCli(REVIEW_PACKAGE, dir, ['scaffold-report', feature]);
  assert.equal(scaffold.status, 0, scaffold.stdout + scaffold.stderr);

  const reviewCheck = runCli(QA_CHECK, dir, ['review', feature]);
  assert.notEqual(reviewCheck.status, 0);
  assert.match(reviewCheck.stdout + reviewCheck.stderr, /REVIEW_SUPERSEDED/);
  assert.match(reviewCheck.stdout + reviewCheck.stderr, /结果: BLOCKED/);
  assert.match(reviewCheck.stdout + reviewCheck.stderr, /暂停终态: SUPERSEDED/);
});

test('[TC03-1] record-dispatch 记录多次尝试并让 seal 输出剔除前序废尝试的 effectiveWallClockMs', async (t) => {
  const { dir, feature, challenge } = await setupReviewRepo(t);

  // 第 1 次派发并回写较早时间（模拟 60 秒前的作废尝试）
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['record-dispatch', feature, '--axis', 'code', '--round', 'r1']).status, 0);
  const challengePath = path.join(feature, '_qa/review-challenge.json');
  const ch1 = JSON.parse(await readFile(challengePath, 'utf8'));
  const oldIso = new Date(Date.now() - 60000).toISOString();
  ch1.axes.code.dispatchedAt = oldIso;
  ch1.axes.code.attempts[0].dispatchedAt = oldIso;
  await writeFile(challengePath, `${JSON.stringify(ch1, null, 2)}\n`);

  // 第 2 次有效重新派发（刚刚派发）
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['record-dispatch', feature, '--axis', 'code', '--round', 'r1']).status, 0);
  const ch2 = JSON.parse(await readFile(challengePath, 'utf8'));
  assert.equal(ch2.axes.code.attempts.length, 2, 'attempts 应记录两次派发');
  assert.ok(ch2.axes.code.lastDispatchedAt, '应写入末次有效派发时间 lastDispatchedAt');

  await writeDeep(path.join(feature, 'review/r1-code.md'), makeNoFindingRaw('Code'));
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['seal', feature, '--axis', 'code', '--round', 'r1', '--nonce', challenge.nonce, '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-code.md']).status, 0);

  const receipt = JSON.parse(await readFile(path.join(feature, 'review/r1-code.source.json'), 'utf8'));
  assert.equal(typeof receipt.wallClockMs, 'number');
  assert.equal(typeof receipt.effectiveWallClockMs, 'number');
  assert.ok(receipt.wallClockMs >= 55000, `总跨度 wallClockMs 应包含首轮旧派发耗时: ${receipt.wallClockMs}`);
  assert.ok(receipt.effectiveWallClockMs < 15000, `有效耗时 effectiveWallClockMs 应仅计末次派发到封存: ${receipt.effectiveWallClockMs}`);
});

test('[TC03-2] record-resume 硬上限 1 次，覆盖未落盘与已写未封存场景并全宿主统一输出 NOTE 而不解析 Claude 私有转录', async (t) => {
  const { dir, feature, challenge } = await setupReviewRepo(t);

  // 场景 A：code 轴完全未落盘时第 1 次 resume 成功，第 2 次被拒
  const resCode1 = runCli(REVIEW_PACKAGE, dir, ['record-resume', feature, '--axis', 'code', '--round', 'r1']);
  assert.equal(resCode1.status, 0, resCode1.stdout + resCode1.stderr);
  const resCode2 = runCli(REVIEW_PACKAGE, dir, ['record-resume', feature, '--axis', 'code', '--round', 'r1']);
  assert.notEqual(resCode2.status, 0, '第 2 次 resume 必须被硬上限拒绝');

  // 场景 B：verify 轴已写原文但未 seal 时第 1 次 resume 成功，第 2 次被拒
  await writeDeep(path.join(feature, 'review/r1-verify.md'), makeNoFindingRaw('Verify'));
  const resVerify1 = runCli(REVIEW_PACKAGE, dir, ['record-resume', feature, '--axis', 'verify', '--round', 'r1']);
  assert.equal(resVerify1.status, 0, resVerify1.stdout + resVerify1.stderr);
  const resVerify2 = runCli(REVIEW_PACKAGE, dir, ['record-resume', feature, '--axis', 'verify', '--round', 'r1']);
  assert.notEqual(resVerify2.status, 0, '已写原文未 seal 的 verify 轴第 2 次 resume 同样必须拒绝');

  // 补写 code 原文并完成双轴 seal
  await writeDeep(path.join(feature, 'review/r1-code.md'), makeNoFindingRaw('Code'));
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['seal', feature, '--axis', 'code', '--round', 'r1', '--nonce', challenge.nonce, '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-code.md']).status, 0);
  const sealV = runCli(REVIEW_PACKAGE, dir, ['seal', feature, '--axis', 'verify', '--round', 'r1', '--nonce', challenge.nonce, '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-verify.md']);
  assert.equal(sealV.status, 0, sealV.stdout + sealV.stderr);

  const codeReceipt = JSON.parse(await readFile(path.join(feature, 'review/r1-code.source.json'), 'utf8'));
  const verifyReceipt = JSON.parse(await readFile(path.join(feature, 'review/r1-verify.source.json'), 'utf8'));
  assert.ok(codeReceipt.resumedAt, '.source.json 必须继承 resumedAt');
  assert.equal(codeReceipt.resumeCount, 1);
  assert.ok(verifyReceipt.resumedAt, 'verify 轴 .source.json 同样必须继承 resumedAt');

  assert.equal(runCli(REVIEW_PACKAGE, dir, ['scaffold-report', feature]).status, 0);
  const reviewCheck = runCli(QA_CHECK, dir, ['review', feature]);
  assert.equal(reviewCheck.status, 0, reviewCheck.stdout + reviewCheck.stderr);
  assert.match(reviewCheck.stdout, /\[NOTE\].*续传/);

  // 验证 provenance.mjs 未新增任何 Claude 私有 resume JSONL 转录解析字段
  const provenanceSource = await readFile(PROVENANCE, 'utf8');
  assert.doesNotMatch(provenanceSource, /resumeCount.*jsonl|jsonl.*resumedAt/i);
});

test('[TC04-1] collect 生成宿主无关派发包、续传模板与双轴独立骨架', async (t) => {
  const { feature, challenge } = await setupReviewRepo(t);
  const codeDispatch = await readFile(path.join(feature, '_qa/review-dispatch/r1-code.md'), 'utf8');
  const verifyDispatch = await readFile(path.join(feature, '_qa/review-dispatch/r1-verify.md'), 'utf8');
  const codeResume = await readFile(path.join(feature, '_qa/review-dispatch/r1-code-resume.md'), 'utf8');
  const verifyResume = await readFile(path.join(feature, '_qa/review-dispatch/r1-verify-resume.md'), 'utf8');
  const codeSkeleton = await readFile(path.join(feature, '_qa/skeleton-code.md'), 'utf8');
  const verifySkeleton = await readFile(path.join(feature, '_qa/skeleton-verify.md'), 'utf8');

  for (const [label, doc] of [['codeDispatch', codeDispatch], ['verifyDispatch', verifyDispatch]]) {
    assert.match(doc, /QA_REVIEW_BINDING:\s*\S+\|r1\|(?:code|verify)/, `${label} 必须含标准 QA_REVIEW_BINDING 行`);
    assert.match(doc, new RegExp(`QA_REVIEW_NONCE:\\s*${challenge.nonce}`), `${label} 必须含标准 QA_REVIEW_NONCE 行`);
    assert.match(doc, /round-snapshots\/r1\//, `${label} 必须锁定快照只读路径`);
    assert.match(doc, /内置判定准则表/, `${label} 必须含内置判定准则表`);
    assert.match(doc, /tooling\/scripts\//, `${label} 必须含禁翻工具源码指引`);
    assert.match(doc, /\.claude\/rules\//, `${label} 必须含按需读取规则指引`);
    assert.match(doc, /seal[\s\S]*--dry-run/, `${label} 必须含 seal 速查卡与 --dry-run`);
  }
  assert.match(codeDispatch, /skeleton-code\.md/);
  assert.match(verifyDispatch, /skeleton-verify\.md/);
  assert.match(codeResume, /review\/r1-code\.md/);
  assert.match(codeResume, new RegExp(challenge.nonce));
  assert.match(verifyResume, /review\/r1-verify\.md/);
  assert.match(codeSkeleton, /\[C1\]/);
  assert.match(verifySkeleton, /\[V1\]/);
  assert.match(verifySkeleton, /\| 审查项 \| 结论 \| 源码位置与谓词摘要 \| 计划变更复核 \|/);
  assert.match(verifySkeleton, /`tests\/app\.test\.mjs:\d+`/, 'Verify 骨架应复用机器预锚真实行号而非占位符');
});

test('[TC04-2] seal --dry-run 校验格式并不污染 sealAttempts 与 .source.json', async (t) => {
  const { dir, feature, challenge } = await setupReviewRepo(t);

  // 格式错误原文 dry-run 返回非零且不增加 sealAttempts
  await writeDeep(path.join(feature, 'review/r1-code.md'), '这里没有编号也没有无发现声明\n');
  const dryFail = runCli(REVIEW_PACKAGE, dir, ['seal', feature, '--axis', 'code', '--round', 'r1', '--nonce', challenge.nonce, '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-code.md', '--dry-run']);
  assert.notEqual(dryFail.status, 0, '非法原文 dry-run 必须返回非零');
  assert.equal(await exists(path.join(feature, 'review/r1-code.source.json')), false, 'dry-run 不得写出 .source.json');

  const chAfterFail = JSON.parse(await readFile(path.join(feature, '_qa/review-challenge.json'), 'utf8'));
  assert.equal(chAfterFail.axes.code?.sealAttempts ?? 0, 0, 'dry-run 失败不得递增 sealAttempts');

  // 合规原文 dry-run 返回 0 且仍不写 .source.json 或递增 sealAttempts
  await writeDeep(path.join(feature, 'review/r1-code.md'), makeNoFindingRaw('Code'));
  const dryOk = runCli(REVIEW_PACKAGE, dir, ['seal', feature, '--axis', 'code', '--round', 'r1', '--nonce', challenge.nonce, '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-code.md', '--dry-run']);
  assert.equal(dryOk.status, 0, dryOk.stdout + dryOk.stderr);
  assert.equal(await exists(path.join(feature, 'review/r1-code.source.json')), false, '合规 dry-run 也不得写出 .source.json');

  const chAfterOk = JSON.parse(await readFile(path.join(feature, '_qa/review-challenge.json'), 'utf8'));
  assert.equal(chAfterOk.axes.code?.sealAttempts ?? 0, 0, 'dry-run 成功不得递增 sealAttempts');
});

test('[TC02-3] seal 强制校验 --nonce：缺失或与 challenge 不匹配均报 PACKAGE_INVALID', async (t) => {
  const { dir, feature } = await setupReviewRepo(t, 'qa-v3-1-nonce-');
  await writeDeep(path.join(feature, 'review/r1-code.md'), makeNoFindingRaw('Code'));

  const missingNonce = runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--axis', 'code', '--round', 'r1',
    '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-code.md',
  ]);
  assert.notEqual(missingNonce.status, 0, '缺少 --nonce 必须拒绝封存');
  assert.match(missingNonce.stdout + missingNonce.stderr, /PACKAGE_INVALID[\s\S]*--nonce/);
  assert.equal(await exists(path.join(feature, 'review/r1-code.source.json')), false);

  const mismatchNonce = runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--axis', 'code', '--round', 'r1', '--nonce', 'stale-nonce-from-old-collect',
    '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-code.md',
  ]);
  assert.notEqual(mismatchNonce.status, 0, '过期或不匹配的 --nonce 必须拒绝封存');
  assert.match(mismatchNonce.stdout + mismatchNonce.stderr, /PACKAGE_INVALID[\s\S]*不一致/);
  assert.equal(await exists(path.join(feature, 'review/r1-code.source.json')), false);
});

test('[TC02-4] 按轴首审判定：r1 仅封存 verify 时 r2 强制纳入 code 走全量基线首审并拦截漏首审', async (t) => {
  const { dir, feature, challenge } = await setupReviewRepo(t, 'qa-v3-1-initaxis-');
  await writeDeep(path.join(feature, 'review/r1-verify.md'), makeNoFindingRaw('Verify'));
  assert.equal(runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--axis', 'verify', '--round', 'r1', '--nonce', challenge.nonce,
    '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r1-verify.md',
  ]).status, 0);

  // r2 仅改动测试文件，不改生产代码，正常情况下增量会仅选 verify；但因 code 从未首审，必须强制纳入 code 并走全量首审
  await writeDeep(path.join(dir, 'tests/app.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { calcTotal } from '../src/app.js';",
    "test('计算总和正确', () => {",
    '  assert.equal(calcTotal(1), 3);',
    '  assert.equal(calcTotal(2), 4);',
    '});',
    '',
  ].join('\n'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'unit-r2', '--', process.execPath, '--test', 'tests/app.test.mjs']).status, 0);
  assert.equal(runCli(QA_RUN, dir, [feature, 'deliv-r2', '--', 'node', '--version']).status, 0);
  const planText = (await readFile(path.join(feature, 'qa-plan.md'), 'utf8'))
    .replace('`evidence/unit-1.log`', '`evidence/unit-r2.log`')
    .replace('`evidence/deliv-1.log`', '`evidence/deliv-r2.log`');
  await writeFile(path.join(feature, 'qa-plan.md'), planText);
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-2', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);

  const collectR2 = runCli(REVIEW_PACKAGE, dir, ['collect', feature]);
  assert.equal(collectR2.status, 0, collectR2.stdout + collectR2.stderr);

  const r2Challenge = JSON.parse(await readFile(path.join(feature, '_qa/review-challenge.json'), 'utf8'));
  const r2Manifest = JSON.parse(await readFile(path.join(feature, '_qa/review-package.json'), 'utf8'));
  assert.equal(r2Challenge.round, 'r2');
  assert.deepEqual(r2Manifest.initialReviewAxes, ['code']);
  assert.ok(r2Manifest.requiredAxes.includes('code'), '从未完成首审的 code 轴必须强制纳入 requiredAxes');

  const r2CodeDispatch = await readFile(path.join(feature, '_qa/review-dispatch/r2-code.md'), 'utf8');
  assert.match(r2CodeDispatch, /review-package\.diff（-U8 全量首审基线）/, '未首审轴派发包必须指向全量 diff');
  assert.match(r2CodeDispatch, /首审全量模式（r2）/);
  assert.doesNotMatch(r2CodeDispatch, /r2\+ 收敛规则/);

  const r2VerifyDispatch = await readFile(path.join(feature, '_qa/review-dispatch/r2-verify.md'), 'utf8');
  assert.match(r2VerifyDispatch, /r2\+ 收敛规则/, '已完成首审的 verify 轴仍保持增量收敛规则');

  // 验证伪造或退化 manifest（清空 initialReviewAxes）并在 r2 仅凭增量名义封存时，qa-check review 必报 INITIAL_REVIEW_MISSING
  await writeDeep(path.join(feature, 'review/r2-code.md'), makeNoFindingRaw('Code'));
  await writeDeep(path.join(feature, 'review/r2-verify.md'), [
    '# Verify 轴审查报告(r2)',
    '',
    '无发现',
    '',
    '## 对账覆盖',
    '| 审查项 | 结论 | 源码位置与谓词摘要 | 计划变更复核 |',
    '| --- | --- | --- | --- |',
    '| TC01-1 | 已核实 | `tests/app.test.mjs:5` assert.equal(calcTotal(1), 3) | 不适用 |',
    '',
  ].join('\n'));
  assert.equal(runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--axis', 'code', '--round', 'r2', '--nonce', r2Challenge.nonce,
    '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r2-code.md',
  ]).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, [
    'seal', feature, '--axis', 'verify', '--round', 'r2', '--nonce', r2Challenge.nonce,
    '--host', 'Antigravity', '--reviewer-kind', 'subagent', '--file', 'review/r2-verify.md',
  ]).status, 0);
  assert.equal(runCli(REVIEW_PACKAGE, dir, ['scaffold-report', feature]).status, 0);

  const manifestPath = path.join(feature, '_qa/review-package.json');
  const savedManifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  await writeFile(manifestPath, `${JSON.stringify({ ...savedManifest, initialReviewAxes: [] }, null, 2)}\n`);
  const blockedCheck = runCli(QA_CHECK, dir, ['review', feature]);
  assert.notEqual(blockedCheck.status, 0);
  assert.match(blockedCheck.stdout, /INITIAL_REVIEW_MISSING/);

  // 恢复完整 initialReviewAxes 后通过
  await writeFile(manifestPath, `${JSON.stringify(savedManifest, null, 2)}\n`);
  const okCheck = runCli(QA_CHECK, dir, ['review', feature]);
  assert.equal(okCheck.status, 0, okCheck.stdout + okCheck.stderr);
});

test('[TC04-3] 派发包与 review-brief 自动包含只读快照 spec.md、GLOSSARY.md 与真实存在的引用 ADR', async (t) => {
  const { dir, feature } = await setupReviewRepo(t, 'qa-v3-1-spec-refs-');
  await writeDeep(path.join(dir, 'GLOSSARY.md'), '# 术语表\n');
  await writeDeep(path.join(dir, 'docs/adr/0001-demo-contract.md'), '# ADR 0001\n');
  await writeDeep(path.join(feature, 'spec.md'), [
    '# 带契约引用的规格',
    '- ADR: `docs/adr/0001-demo-contract.md`, `docs/adr/9999-not-exists.md`',
    '## User Stories',
    '1. **US-1**：核心守卫能力',
    '## 交付命令',
    '```bash',
    'node --version',
    '```',
    '构建豁免：最小结构测试夹具无构建步骤（v4.1 门禁）',
  ].join('\n'));
  await writeDeep(path.join(feature, 'us-traceability.md'), [
    '| US | 实现路径 | 关键说明 |',
    '| --- | --- | --- |',
    '| US-1 | `src/app.js` | 核心守卫实现 |',
  ].join('\n'));
  assert.equal(runCli(QA_RUN, dir, [feature, 'gate-acceptance-2', '--', process.execPath, QA_CHECK, 'acceptance', feature]).status, 0);
  const reCollect = runCli(REVIEW_PACKAGE, dir, ['collect', feature, '--round', 'r1']);
  assert.equal(reCollect.status, 0, reCollect.stdout + reCollect.stderr);

  const codeDispatch = await readFile(path.join(feature, '_qa/review-dispatch/r1-code.md'), 'utf8');
  const verifyDispatch = await readFile(path.join(feature, '_qa/review-dispatch/r1-verify.md'), 'utf8');
  const brief = await readFile(path.join(feature, '_qa/review-brief.md'), 'utf8');

  for (const text of [codeDispatch, verifyDispatch, brief]) {
    assert.match(text, /round-snapshots\/r1\/feature\/spec\.md/);
    assert.match(text, /GLOSSARY\.md/);
    assert.match(text, /docs\/adr\/0001-demo-contract\.md/);
    assert.doesNotMatch(text, /9999-not-exists\.md/);
  }
});
