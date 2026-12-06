import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initScope } from '../qa-vnext/git-snapshot.mjs';
import { decideTriage, freezeQaPlan, scaffoldTriage, sealReviewJson } from '../qa-vnext/qa-state.mjs';
import {
  checkReady,
  checkReviewGate,
  collectRound,
  recordDispatch,
  recordResume,
} from '../qa-vnext/review-engine.mjs';
import {
  parseRunLogV5,
  runCommandWithEvidence,
  runVerificationBatch,
} from '../qa-vnext/verify-dag.mjs';

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

async function createTempRepo(prefix = 'qa-vnext-p4-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.email', 'qa-vnext@example.com']);
  git(dir, ['config', 'user.name', 'QA vNext Phase4']);
  return dir;
}

async function writeRepoFile(root, rel, content) {
  const abs = path.join(root, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content);
  return abs;
}

test('Phase4-1: verify-dag 同树内容寻址缓存命中与独立检查并发加速', async (t) => {
  const root = await createTempRepo();
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  await writeRepoFile(root, 'src/a.ts', 'export const a = 1;\n');
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'init']);

  const featureDir = path.join(root, '.scratch', 'dag-demo');
  await fs.mkdir(featureDir, { recursive: true });
  await initScope(root, '.scratch/dag-demo', ['src']);

  // 第一次运行：真实执行并落盘 v5 日志
  const run1 = await runCommandWithEvidence(root, featureDir, {
    label: 'unit-1',
    argv: [process.execPath, '-e', 'console.log("ok-1")'],
  });
  assert.equal(run1.cached, false);
  assert.equal(run1.exit, 0);
  const parsed = parseRunLogV5(await fs.readFile(path.join(featureDir, run1.logRel), 'utf8'));
  assert.equal(parsed.complete, true);
  assert.match(parsed.codeTreeOid, /^[0-9a-f]{40}$/);

  // 同树相同 argv 第二次运行：直接命中内容寻址缓存
  const run2 = await runCommandWithEvidence(root, featureDir, {
    label: 'unit-2',
    argv: [process.execPath, '-e', 'console.log("ok-1")'],
  });
  assert.equal(run2.cached, true);
  assert.equal(run2.logRel, 'evidence/unit-1.log');

  // 修改源码后 codeTreeOid 变化：必须重新执行（缓存不误命中）
  await writeRepoFile(root, 'src/a.ts', 'export const a = 2;\n');
  const run3 = await runCommandWithEvidence(root, featureDir, {
    label: 'unit-3',
    argv: [process.execPath, '-e', 'console.log("ok-1")'],
  });
  assert.equal(run3.cached, false);
  assert.notEqual(run3.codeTreeOid, run1.codeTreeOid);

  // 并发批执行：3 个各睡 120ms 的独立只读任务并行总墙钟应显著小于串行 360ms
  const batch = await runVerificationBatch(root, featureDir, [
    { label: 'p-1', argv: [process.execPath, '-e', 'setTimeout(() => console.log("p1"), 120)'], parallel: true },
    { label: 'p-2', argv: [process.execPath, '-e', 'setTimeout(() => console.log("p2"), 120)'], parallel: true },
    { label: 'p-3', argv: [process.execPath, '-e', 'setTimeout(() => console.log("p3"), 120)'], parallel: true },
  ], { useCache: false });
  assert.equal(batch.ok, true);
  assert.ok(batch.parallelSavedMs > 100, `期望并行节省 >100ms，实测 ${batch.parallelSavedMs}ms`);
});

test('Phase4-2: review-engine 严守阶段 5→6 冻结屏障、Code-only Diff、受控续传与 r2 单轴路由闭环', async (t) => {
  const root = await createTempRepo();
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  await writeRepoFile(root, 'src/calc.ts', 'export function add(a: number, b: number) { return a + b; }\n');
  await writeRepoFile(root, 'src/calc.test.ts', "import { add } from './calc.js';\nit('TC01-1', () => { expect(add(1, 2)).toBe(3); });\n");
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'base']);

  const featureDir = path.join(root, '.scratch', 'rev-demo');
  await fs.mkdir(featureDir, { recursive: true });
  await initScope(root, '.scratch/rev-demo', ['src']);

  // 修改生产代码与测试代码
  await writeRepoFile(root, 'src/calc.ts', 'export function add(a: number, b: number) { return a + b + 0; }\n');
  await writeRepoFile(root, 'src/calc.test.ts', "import { add } from './calc.js';\nit('TC01-1', () => { expect(add(2, 3)).toBe(5); });\n");

  // 写入带 FAIL 执行记录的 qa-plan.json -> 严守阶段 5→6 串行门禁，collect 必须阻断（决策 4-B）
  const plan = {
    schemaVersion: 5,
    feature: '.scratch/rev-demo',
    mode: 'inline',
    kind: 'feature',
    plannedNewPaths: [],
    cases: [{ id: 'TC01', title: 'add', priority: 'P0', covers: [1], seam: 'unit', assertions: [{ num: 1, text: '2+3=5' }] }],
    executions: [{ id: 'TC01-1', status: 'FAIL', evidenceLogs: [], binding: { file: 'src/calc.test.ts', title: 'TC01-1' } }],
    deliveries: [{ command: `${process.execPath} -e "console.log('ok')"`, log: null }],
  };
  await writeRepoFile(root, '.scratch/rev-demo/qa-plan.json', JSON.stringify(plan, null, 2));
  await freezeQaPlan(featureDir);

  await assert.rejects(() => collectRound(root, featureDir), /PACKAGE_INVALID/);

  // 跑真证据使阶段 5 PASS，随后 collect r1 必须放行
  const ev = await runCommandWithEvidence(root, featureDir, {
    label: 'unit-pass',
    argv: [process.execPath, '-e', 'console.log("ok")'],
  });
  plan.executions[0].status = 'PASS';
  plan.executions[0].evidenceLogs = [ev.logRel];
  plan.cases[0].assertions[0].frozenText = '2+3=5';
  await writeRepoFile(root, '.scratch/rev-demo/qa-plan.json', JSON.stringify(plan, null, 2));

  const r1 = await collectRound(root, featureDir);
  assert.equal(r1.state.round, 'r1');
  assert.deepEqual(r1.state.requiredAxes, ['code', 'verify']);

  // Code-only Diff 物理剔除测试文件
  const codeOnlyDiff = await fs.readFile(path.join(featureDir, '_qa/code-only.diff'), 'utf8');
  assert.match(codeOnlyDiff, /src\/calc\.ts/);
  assert.ok(!codeOnlyDiff.includes('src/calc.test.ts'));

  // 派发 + 受控单次续传上限验证
  await recordDispatch(featureDir, 'code');
  await recordDispatch(featureDir, 'verify');
  await recordResume(featureDir, 'code');
  await assert.rejects(() => recordResume(featureDir, 'code'), /RESUME_LIMIT_EXCEEDED/);

  // 仅封存 code 轴时 checkReady 必须报 AXES_NOT_READY（双轴终态屏障）
  await writeRepoFile(root, '.scratch/rev-demo/review/r1-code.json', JSON.stringify({
    schemaVersion: 5,
    round: 'r1',
    axis: 'code',
    checkedScope: ['src/calc.ts'],
    rereviews: [],
    findings: [{
      id: 'C1',
      title: '冗余 +0',
      category: '明显冗余/死代码',
      location: { kind: 'line', path: 'src/calc.ts', line: 1 },
      invariant: '保持简洁',
      evidence: 'src/calc.ts:1 含 + 0',
    }],
    optionalSuggestions: [],
  }, null, 2));
  await sealReviewJson(featureDir, {
    axis: 'code',
    round: 'r1',
    nonce: r1.state.nonce,
    host: 'claude-code',
    fileRel: 'review/r1-code.json',
    codeTreeOid: r1.state.codeTreeOid,
    qaTreeOid: r1.state.qaTreeOid,
  });
  await assert.rejects(() => checkReady(root, featureDir), /AXES_NOT_READY/);

  // 封存 verify 轴后 checkReady 通过
  await writeRepoFile(root, '.scratch/rev-demo/review/r1-verify.json', JSON.stringify({
    schemaVersion: 5,
    round: 'r1',
    axis: 'verify',
    checkedScope: ['src/calc.test.ts'],
    rereviews: [],
    findings: [],
    coverage: {
      units: [{ ids: ['TC01-1'], verdict: '已核实', citation: { path: 'src/calc.test.ts', line: 2 }, summary: '断言 2+3=5', changeReview: '不适用' }],
    },
    optionalSuggestions: [],
  }, null, 2));
  await sealReviewJson(featureDir, {
    axis: 'verify',
    round: 'r1',
    nonce: r1.state.nonce,
    host: 'claude-code',
    fileRel: 'review/r1-verify.json',
    codeTreeOid: r1.state.codeTreeOid,
    qaTreeOid: r1.state.qaTreeOid,
  });
  const ready1 = await checkReady(root, featureDir);
  assert.equal(ready1.ready, true);
  assert.equal(ready1.converged, false);

  // 分流并仅修改生产源码 src/calc.ts（未改测试与 qa-plan）-> r2 应精确单轴路由至 ['code']！
  await scaffoldTriage(featureDir, { host: 'claude-code', mode: 'subagent' });
  await writeRepoFile(root, 'src/calc.ts', 'export function add(a: number, b: number) { return a + b; }\n');
  const ev2 = await runCommandWithEvidence(root, featureDir, {
    label: 'unit-r2',
    argv: [process.execPath, '-e', 'console.log("ok")'],
  });
  plan.executions[0].evidenceLogs = [ev2.logRel];
  plan.deliveries[0].log = ev2.logRel;
  await writeRepoFile(root, '.scratch/rev-demo/qa-plan.json', JSON.stringify(plan, null, 2));
  await decideTriage(featureDir, 'C1', { status: '已修', evidenceLogs: [ev2.logRel] });

  const r2 = await collectRound(root, featureDir, { roundInput: 'r2' });
  assert.equal(r2.state.round, 'r2');
  assert.deepEqual(r2.state.requiredAxes, ['code']);
  // 非必审轴 verify 派发必须被硬拦截
  await assert.rejects(() => recordDispatch(featureDir, 'verify'), /AXIS_NOT_REQUIRED/);

  // 封存 r2-code 已修 -> checkReady 报 REVIEW_CONVERGED，且最终阶段 7 门禁 PASS！
  await recordDispatch(featureDir, 'code');
  await writeRepoFile(root, '.scratch/rev-demo/review/r2-code.json', JSON.stringify({
    schemaVersion: 5,
    round: 'r2',
    axis: 'code',
    checkedScope: ['src/calc.ts'],
    rereviews: [{ id: 'C1', status: '已修', note: '已移除 +0' }],
    findings: [],
    optionalSuggestions: [],
  }, null, 2));
  await sealReviewJson(featureDir, {
    axis: 'code',
    round: 'r2',
    nonce: r2.state.nonce,
    host: 'claude-code',
    fileRel: 'review/r2-code.json',
    knownIds: r2.state.reservedIds,
    pendingIds: r2.state.pendingIds.code,
    codeTreeOid: r2.state.codeTreeOid,
    qaTreeOid: r2.state.qaTreeOid,
  });
  await scaffoldTriage(featureDir, { host: 'claude-code', mode: 'subagent' });

  const ready2 = await checkReady(root, featureDir);
  assert.equal(ready2.ready, true);
  assert.equal(ready2.converged, true);

  const gate = await checkReviewGate(root, featureDir);
  assert.equal(gate.status, 'PASS', JSON.stringify(gate.issues));

  // r3 自动上限拦截：无授权报 WAITING_HUMAN，缺审批摘要报 HUMAN_APPROVAL_REQUIRED
  await assert.rejects(() => collectRound(root, featureDir, { roundInput: 'r3' }), /WAITING_HUMAN/);
  await assert.rejects(
    () => collectRound(root, featureDir, { roundInput: 'r3', allowManualRound: true }),
    /HUMAN_APPROVAL_REQUIRED/,
  );
});
