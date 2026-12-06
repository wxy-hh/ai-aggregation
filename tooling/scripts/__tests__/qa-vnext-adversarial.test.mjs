import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { computeReviewTreeOid, diffTreeOids, initScope } from '../qa-vnext/git-snapshot.mjs';
import { freezeQaPlan, scaffoldTriage, validateReviewReport } from '../qa-vnext/qa-state.mjs';
import {
  checkReviewGate,
  collectRound,
  recordDispatch,
  recordResume,
  sealRoundAxis,
} from '../qa-vnext/review-engine.mjs';
import {
  analyzeScriptAst,
  analyzeTestFileAst,
  hasCredentialLeak,
  loadHostTypeScript,
} from '../qa-vnext/ts-ast-lint.mjs';
import { runCommandWithEvidence, runVerificationBatch } from '../qa-vnext/verify-dag.mjs';

const CLI_PATH = path.resolve('tooling/scripts/qa-vnext/cli.mjs');

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

async function createTempRepo(prefix = 'qa-vnext-adv-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.email', 'qa-adv@example.com']);
  git(dir, ['config', 'user.name', 'QA Adversarial']);
  return dir;
}

async function writeRepoFile(root, rel, content) {
  const abs = path.join(root, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content);
  return abs;
}

async function setupBaseFeature(root, slug = 'adv') {
  await writeRepoFile(root, 'src/calc.ts', 'export function add(a: number, b: number) { return a + b; }\n');
  await writeRepoFile(root, 'src/calc.test.ts', "import { add } from './calc.js';\nit('TC01-1', () => { expect(add(1, 2)).toBe(3); });\n");
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'base']);

  const featureDir = path.join(root, '.scratch', slug);
  await fs.mkdir(featureDir, { recursive: true });
  await initScope(root, `.scratch/${slug}`, ['src']);

  await writeRepoFile(root, 'src/calc.ts', 'export function add(a: number, b: number) { return a + b + 0; }\n');
  const ev = await runCommandWithEvidence(root, featureDir, {
    label: 'unit-1',
    argv: [process.execPath, '-e', 'console.log("ok")'],
  });
  const plan = {
    schemaVersion: 5,
    feature: `.scratch/${slug}`,
    mode: 'inline',
    kind: 'feature',
    plannedNewPaths: [],
    cases: [{ id: 'TC01', title: 'add', priority: 'P0', covers: [1], seam: 'unit', assertions: [{ num: 1, text: '1+2=3' }] }],
    executions: [{ id: 'TC01-1', status: 'PASS', evidenceLogs: [ev.logRel], binding: { file: 'src/calc.test.ts', title: 'TC01-1' } }],
    deliveries: [{ command: `${process.execPath} -e "console.log('ok')"`, log: ev.logRel }],
  };
  await writeRepoFile(root, `.scratch/${slug}/qa-plan.json`, JSON.stringify(plan, null, 2));
  await freezeQaPlan(featureDir);
  return { featureDir, plan, ev };
}

test('S1-1 & S1-5: 零审查产物 gate 必须 BLOCKED，seal 必须严格绑定轮次与规范文件名', async (t) => {
  const root = await createTempRepo();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const { featureDir } = await setupBaseFeature(root);

  const r1 = await collectRound(root, featureDir);

  // S1-1: 零审查产物下 gate 必须 BLOCKED（AXES_NOT_READY）
  const gate0 = await checkReviewGate(root, featureDir);
  assert.equal(gate0.status, 'BLOCKED');
  assert.ok(gate0.issues.some((i) => i.code === 'AXES_NOT_READY'));

  // S1-5: seal 轮次不匹配 -> ROUND_MISMATCH
  await writeRepoFile(root, '.scratch/adv/review/r7-code.json', JSON.stringify({
    schemaVersion: 5, round: 'r7', axis: 'code', checkedScope: ['src/calc.ts'], rereviews: [], findings: [], optionalSuggestions: [],
  }));
  await assert.rejects(
    () => sealRoundAxis(root, featureDir, {
      axis: 'code', round: 'r7', nonce: r1.state.nonce, host: 'test', fileRel: 'review/r7-code.json',
    }),
    /ROUND_MISMATCH/,
  );

  // S1-5: seal 非规范文件名 -> INVALID_REVIEW_FILE_FOR_ROUND
  await writeRepoFile(root, '.scratch/adv/review/zzz-anything.json', JSON.stringify({
    schemaVersion: 5, round: 'r1', axis: 'code', checkedScope: ['src/calc.ts'], rereviews: [], findings: [], optionalSuggestions: [],
  }));
  await assert.rejects(
    () => sealRoundAxis(root, featureDir, {
      axis: 'code', round: 'r1', nonce: r1.state.nonce, host: 'test', fileRel: 'review/zzz-anything.json',
    }),
    /INVALID_REVIEW_FILE_FOR_ROUND/,
  );
});

test('S1-2: 连续 collect 不烧毁 r2 预算，同轮已封存重跑保持幂等无死锁', async (t) => {
  const root = await createTempRepo();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const { featureDir } = await setupBaseFeature(root);

  // 连续 3 次未封存 collect（无漂移）必须留在 r1 且复用原 nonce（R-1：保护在途子代理）
  const c1 = await collectRound(root, featureDir);
  const c2 = await collectRound(root, featureDir);
  const c3 = await collectRound(root, featureDir);
  assert.equal(c1.state.round, 'r1');
  assert.equal(c2.state.round, 'r1');
  assert.equal(c3.state.round, 'r1');
  assert.equal(c2.state.nonce, c1.state.nonce);
  assert.equal(c3.state.nonce, c1.state.nonce);

  // 封存 r1 code 后，未传 --round 的 collect 必须拒绝推进（PREV_ROUND_INCOMPLETE）
  await writeRepoFile(root, '.scratch/adv/review/r1-code.json', JSON.stringify({
    schemaVersion: 5, round: 'r1', axis: 'code', checkedScope: ['src/calc.ts'], rereviews: [], findings: [], optionalSuggestions: [],
  }));
  await sealRoundAxis(root, featureDir, {
    axis: 'code', round: 'r1', nonce: c3.state.nonce, host: 'test', fileRel: 'review/r1-code.json',
  });
  await assert.rejects(() => collectRound(root, featureDir), /PREV_ROUND_INCOMPLETE/);

  // 显式重跑同轮 collect --round r1（未漂移）：必须幂等复用原 nonce，不产生死锁
  const reused = await collectRound(root, featureDir, { roundInput: 'r1' });
  assert.equal(reused.reused, true);
  assert.equal(reused.state.nonce, c3.state.nonce);

  // 工作区漂移后重跑同轮 collect --round r1：必须拒绝覆写（ROUND_ALREADY_SEALED）
  await writeRepoFile(root, 'src/calc.ts', 'export function add(a: number, b: number) { return a + b + 1; }\n');
  await assert.rejects(() => collectRound(root, featureDir, { roundInput: 'r1' }), /ROUND_ALREADY_SEALED/);
});

test('S1-3 & S1-4: Verify 空覆盖必须阻断、同轮自证已修必须阻断、nextIds 跳号必须阻断', async (t) => {
  const root = await createTempRepo();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const { featureDir } = await setupBaseFeature(root);
  const r1 = await collectRound(root, featureDir);

  // S1-3: verify 轴 coverage.units=[] 必须报 SPEC_REVIEW_COVERAGE_MISSING
  await writeRepoFile(root, '.scratch/adv/review/r1-verify.json', JSON.stringify({
    schemaVersion: 5,
    round: 'r1',
    axis: 'verify',
    checkedScope: ['src/calc.test.ts'],
    rereviews: [],
    findings: [],
    coverage: { units: [] },
    optionalSuggestions: [],
  }));
  await assert.rejects(
    () => sealRoundAxis(root, featureDir, {
      axis: 'verify', round: 'r1', nonce: r1.state.nonce, host: 'test', fileRel: 'review/r1-verify.json',
    }),
    /SPEC_REVIEW_COVERAGE_MISSING/,
  );

  // S1-4(a): 同轮定义 C1 + 自标 C1 已修 -> SELF_CERTIFIED_REREVIEW
  await writeRepoFile(root, '.scratch/adv/review/r1-code.json', JSON.stringify({
    schemaVersion: 5,
    round: 'r1',
    axis: 'code',
    checkedScope: ['src/calc.ts'],
    rereviews: [{ id: 'C1', status: '已修', note: '自证' }],
    findings: [{
      id: 'C1', title: 'bug', category: '行为缺陷/竞态',
      location: { kind: 'line', path: 'src/calc.ts', line: 1 }, invariant: 'inv', evidence: 'ev',
    }],
    optionalSuggestions: [],
  }));
  await assert.rejects(
    () => sealRoundAxis(root, featureDir, {
      axis: 'code', round: 'r1', nonce: r1.state.nonce, host: 'test', fileRel: 'review/r1-code.json',
    }),
    /SELF_CERTIFIED_REREVIEW/,
  );

  // S1-4(b): nextIds={C:'C1'} 时跳号定义 C99 -> FINDING_ID_SEQUENCE_INVALID
  const seqCheck = validateReviewReport({
    schemaVersion: 5,
    round: 'r1',
    axis: 'code',
    checkedScope: ['src/calc.ts'],
    rereviews: [],
    findings: [{
      id: 'C99', title: 'jump', category: '行为缺陷/竞态',
      location: { kind: 'line', path: 'src/calc.ts', line: 1 }, invariant: 'inv', evidence: 'ev',
    }],
    optionalSuggestions: [],
  }, 'code', { nextIds: { C: 'C1', V: 'V1' } });
  assert.equal(seqCheck.ok, false);
  assert.ok(seqCheck.issues.some((i) => i.code === 'FINDING_ID_SEQUENCE_INVALID'));

  // S1-4(c): 合法封存 r1 C1 后，未跑 r2 复审就在 triage.json 自标已修 -> gate 报 UNREVIEWED_FIX_CLAIM
  await writeRepoFile(root, '.scratch/adv/review/r1-code.json', JSON.stringify({
    schemaVersion: 5,
    round: 'r1',
    axis: 'code',
    checkedScope: ['src/calc.ts'],
    rereviews: [],
    findings: [{
      id: 'C1', title: 'bug', category: '行为缺陷/竞态',
      location: { kind: 'line', path: 'src/calc.ts', line: 1 }, invariant: 'inv', evidence: 'ev',
    }],
    optionalSuggestions: [],
  }));
  await sealRoundAxis(root, featureDir, {
    axis: 'code', round: 'r1', nonce: r1.state.nonce, host: 'test', fileRel: 'review/r1-code.json',
  });
  await writeRepoFile(root, '.scratch/adv/review/r1-verify.json', JSON.stringify({
    schemaVersion: 5,
    round: 'r1',
    axis: 'verify',
    checkedScope: ['src/calc.test.ts'],
    rereviews: [],
    findings: [],
    coverage: {
      units: [{ ids: ['TC01-1'], verdict: '已核实', citation: { path: 'src/calc.test.ts', line: 2 }, summary: 'expect(add(1,2)).toBe(3)', changeReview: '不适用' }],
    },
    optionalSuggestions: [],
  }));
  await sealRoundAxis(root, featureDir, {
    axis: 'verify', round: 'r1', nonce: r1.state.nonce, host: 'test', fileRel: 'review/r1-verify.json',
  });
  await scaffoldTriage(featureDir, { host: 'test', mode: 'subagent' });
  const triagePath = path.join(featureDir, 'triage.json');
  const triage = JSON.parse(await fs.readFile(triagePath, 'utf8'));
  triage.items[0].status = '已修';
  await fs.writeFile(triagePath, JSON.stringify(triage, null, 2));

  const gateSelfClaim = await checkReviewGate(root, featureDir);
  assert.equal(gateSelfClaim.status, 'BLOCKED');
  assert.ok(gateSelfClaim.issues.some((i) => i.code === 'UNREVIEWED_FIX_CLAIM'));
});

test('S2-1~S2-5: 凭据误报消除与真实密钥捕获、模板插值跳过拦截、it.each 与同标识符伪断言', () => {
  const ts = loadHostTypeScript(process.cwd());
  assert.ok(ts, '宿主应能加载 TypeScript');

  // S2-1: 真实仓库常见测试写法不得误报
  assert.equal(hasCredentialLeak('const token = process.env.AUTH_TOKEN;'), false);
  assert.equal(hasCredentialLeak('const token = signAccessToken(user);'), false);
  assert.equal(hasCredentialLeak('const req = { Password: mocks.verifyPassword };'), false);
  assert.equal(hasCredentialLeak('const url = "/cb?access_token=test-p0a-token-dingtalk";'), false);
  assert.equal(hasCredentialLeak('const cookie = "refresh_token=test-session-cookie";'), false);

  // S2-2: 真实硬编码密钥必须命中（含 AWS AKIA / GitHub ghp_ / 特殊字符密码）
  assert.equal(hasCredentialLeak('const apiKey = "sk-proj-1234567890abcdef";'), true);
  assert.equal(hasCredentialLeak('const secret = "abcdef1234567890abcdef1234567890";'), true);
  assert.equal(hasCredentialLeak('const client_secret = "realProdSecretValue9876543210";'), true);
  assert.equal(hasCredentialLeak("const key = 'AKIAIOSFODNN7EXAMPLE';"), true);
  assert.equal(hasCredentialLeak("const value = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';"), true);
  assert.equal(hasCredentialLeak("const password = 'MyP@ssw0rd!Secure#2024';"), true);

  // S2-3: 模板插值与字符串拼接形式的条件跳过必须报 CONDITIONAL_MARKER_SKIP
  const tplSkip = analyzeScriptAst(ts, 'scripts/tpl.mjs', `
    if (ok) { console.log(\`[TC\${id}-\${n}] PASS 实测：1\`); }
  `);
  assert.ok(tplSkip.errors.some((e) => e.code === 'CONDITIONAL_MARKER_SKIP'));

  const concatSkip = analyzeScriptAst(ts, 'scripts/concat.mjs', `
    if (ok) { console.log('[TC' + id + '-1] PASS 实测：1'); }
  `);
  assert.ok(concatSkip.errors.some((e) => e.code === 'CONDITIONAL_MARKER_SKIP'));

  // S2-4: it.each 含强断言不得误报 WEAK_ASSERTION
  const eachRes = analyzeTestFileAst(ts, 'src/a.test.ts', `
    it.each([[1, 2], [2, 4]])('double %i', (input, expected) => {
      expect(input * 2).toBe(expected);
    });
  `);
  assert.equal(eachRes.warnings.filter((w) => w.code === 'WEAK_ASSERTION').length, 0);

  // S2-5: expect(x).toBe(x) 同标识符恒真必须报 PSEUDO_ASSERTION
  const sameIdRes = analyzeTestFileAst(ts, 'src/b.test.ts', `
    it('same id', () => { const res = compute(); expect(res).toBe(res); });
  `);
  assert.ok(sameIdRes.errors.some((e) => e.code === 'PSEUDO_ASSERTION'));
});

test('S3-1 & S3-3: init 范围内脏改动须显式选择 --from-base/--accept-dirty；noRerunReason 不得跳过缺失/失败日志', async (t) => {
  const root = await createTempRepo();
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  await writeRepoFile(root, 'src/a.ts', 'export const a = 1;\n');
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'init']);

  // init 前修改范围内文件
  await writeRepoFile(root, 'src/a.ts', 'export const a = 2;\n');
  await fs.mkdir(path.join(root, '.scratch', 'dirty1'), { recursive: true });

  // 默认阻断 DIRTY_IN_SCOPE_AT_INIT
  await assert.rejects(() => initScope(root, '.scratch/dirty1', ['src']), /DIRTY_IN_SCOPE_AT_INIT/);

  // 传 fromBase: true -> 以 baseCommit 为基线，diff 能看到 src/a.ts 的改动
  const resFromBase = await initScope(root, '.scratch/dirty1', ['src'], { fromBase: true });
  const liveOid = await computeReviewTreeOid(root, resFromBase.scope.scopes);
  const diff = await diffTreeOids(root, resFromBase.scope.baseTreeOid, liveOid);
  assert.ok(diff.changedFiles.includes('src/a.ts'));

  // S3-3: noRerunReason 存在但日志缺失或 exit=1 -> 仍必须拦截
  const featureDir = path.join(root, '.scratch', 'dirty1');
  const failEv = await runCommandWithEvidence(root, featureDir, {
    label: 'fail-log',
    argv: [process.execPath, '-e', 'process.exit(1)'],
  });
  const plan = {
    schemaVersion: 5,
    feature: '.scratch/dirty1',
    mode: 'inline',
    kind: 'feature',
    plannedNewPaths: [],
    cases: [{ id: 'TC01', title: 't', priority: 'P0', covers: [1], seam: 'unit', assertions: [{ num: 1, text: 'a' }] }],
    executions: [{
      id: 'TC01-1',
      status: 'PASS',
      evidenceLogs: [failEv.logRel],
      noRerunReason: '文档微调',
      binding: { file: 'src/a.ts', title: 't' },
    }],
    deliveries: [],
  };
  await writeRepoFile(root, '.scratch/dirty1/qa-plan.json', JSON.stringify(plan, null, 2));
  await assert.rejects(() => collectRound(root, featureDir), /非 0 退出/);
});

test('S4-3 & S4-4: CLI batch 并行执行回填日志、buildExemption 强制生效、triage decide --relocation-*', async (t) => {
  const root = await createTempRepo();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const { featureDir, plan } = await setupBaseFeature(root, 'cli-adv');

  // S4-4: 无构建命令且无构建豁免 -> plan verify 报 MISSING_BUILD_COMMAND
  await writeRepoFile(root, '.scratch/cli-adv/spec.md', `# Spec\n## 交付命令\n\`\`\`bash\n${plan.deliveries[0].command}\n\`\`\`\n`);
  const verifyFail = spawnSync(process.execPath, [CLI_PATH, 'plan', 'verify', '.scratch/cli-adv'], { cwd: root, encoding: 'utf8' });
  assert.notEqual(verifyFail.status, 0);
  assert.match(verifyFail.stderr, /MISSING_BUILD_COMMAND/);

  // 加上构建豁免后通过
  await writeRepoFile(root, '.scratch/cli-adv/spec.md', `# Spec\n## 交付命令\n构建豁免：纯脚本验证\n\`\`\`bash\n${plan.deliveries[0].command}\n\`\`\`\n`);
  const verifyOk = spawnSync(process.execPath, [CLI_PATH, 'plan', 'verify', '.scratch/cli-adv'], { cwd: root, encoding: 'utf8' });
  assert.equal(verifyOk.status, 0, verifyOk.stderr);

  // S4-3: cli.mjs batch 执行 deliveries 并自动回填 qa-plan.json
  plan.deliveries[0].log = null;
  await writeRepoFile(root, '.scratch/cli-adv/qa-plan.json', JSON.stringify(plan, null, 2));
  const batchRun = spawnSync(process.execPath, [CLI_PATH, 'batch', '.scratch/cli-adv'], { cwd: root, encoding: 'utf8' });
  assert.equal(batchRun.status, 0, batchRun.stderr);
  const updatedPlan = JSON.parse(await fs.readFile(path.join(featureDir, 'qa-plan.json'), 'utf8'));
  assert.ok(updatedPlan.deliveries[0].log?.startsWith('evidence/'));

  // R-4: 连续重跑 cli.mjs batch（含 --no-cache）必须自动分配递增标签，不触发 LOG_EXISTS
  const batchRun2 = spawnSync(process.execPath, [CLI_PATH, 'batch', '.scratch/cli-adv', '--no-cache'], { cwd: root, encoding: 'utf8' });
  assert.equal(batchRun2.status, 0, batchRun2.stderr);
  const updatedPlan2 = JSON.parse(await fs.readFile(path.join(featureDir, 'qa-plan.json'), 'utf8'));
  assert.equal(updatedPlan2.deliveries[0].log, 'evidence/delivery-1-2.log');

  // 第五节: triage decide --relocation-* 结构化落盘
  await writeRepoFile(root, '.scratch/cli-adv/triage.json', JSON.stringify({
    schemaVersion: 5,
    host: 'test',
    mode: 'subagent',
    items: [{ id: 'C1', axis: 'code', foundRound: 'r1', tier: '本次修', status: '待修', reviewRound: null, evidenceLogs: [] }],
    divergences: [],
    scopeNotes: [],
    repairAttempts: [],
  }));
  const relocRun = spawnSync(process.execPath, [
    CLI_PATH, 'triage', 'decide', '.scratch/cli-adv', 'C1',
    '--relocation-path', 'src/helper.ts', '--relocation-line', '42', '--relocation-reason', '抽离公共函数',
  ], { cwd: root, encoding: 'utf8' });
  assert.equal(relocRun.status, 0, relocRun.stderr);
  const updatedTriage = JSON.parse(await fs.readFile(path.join(featureDir, 'triage.json'), 'utf8'));
  assert.deepEqual(updatedTriage.items[0].relocation, { path: 'src/helper.ts', line: 42, reason: '抽离公共函数' });
});

test('R2复查-1~3 & R-3/R-5: concurrency限流、requiredAxes篡改拦截、dispatch/resume前置与r2空覆盖拦截', async (t) => {
  const root = await createTempRepo();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const { featureDir } = await setupBaseFeature(root, 'r2-adv');

  // R-3: concurrency=1 真实限流（2 个各 120ms 任务墙钟须 >= 210ms）
  const serialBatch = await runVerificationBatch(root, featureDir, [
    { label: 'conc-1', argv: [process.execPath, '-e', 'setTimeout(() => console.log(1), 120)'], parallel: true },
    { label: 'conc-2', argv: [process.execPath, '-e', 'setTimeout(() => console.log(2), 120)'], parallel: true },
  ], { useCache: false, concurrency: 1 });
  assert.equal(serialBatch.ok, true);
  assert.ok(serialBatch.wallClockMs >= 210, `concurrency=1 时墙钟应 >=210ms，实测 ${serialBatch.wallClockMs}ms`);

  const r1 = await collectRound(root, featureDir);

  // 项 3: 未 dispatch 禁止直接 resume（AXIS_NOT_DISPATCHED）
  await assert.rejects(() => recordResume(featureDir, 'code'), /AXIS_NOT_DISPATCHED/);
  await recordDispatch(featureDir, 'code');
  await writeRepoFile(root, '.scratch/r2-adv/review/r1-code.json', JSON.stringify({
    schemaVersion: 5, round: 'r1', axis: 'code', checkedScope: ['src/calc.ts'], rereviews: [], findings: [], optionalSuggestions: [],
  }));
  await sealRoundAxis(root, featureDir, {
    axis: 'code', round: 'r1', nonce: r1.state.nonce, host: 'test', fileRel: 'review/r1-code.json',
  });
  // 已达 returned 终态禁止重复 dispatch 或 resume
  await assert.rejects(() => recordDispatch(featureDir, 'code'), /AXIS_ALREADY_RETURNED/);
  await assert.rejects(() => recordResume(featureDir, 'code'), /AXIS_ALREADY_RETURNED/);

  // 项 2: 篡改 _qa/round-state.json 的 requiredAxes=[] -> gate 必须 BLOCKED（INVALID_ROUND_STATE）
  const statePath = path.join(featureDir, '_qa', 'round-state.json');
  const tampered = JSON.parse(await fs.readFile(statePath, 'utf8'));
  tampered.requiredAxes = [];
  await fs.writeFile(statePath, JSON.stringify(tampered, null, 2));
  const gateTampered = await checkReviewGate(root, featureDir);
  assert.equal(gateTampered.status, 'BLOCKED');
  assert.ok(gateTampered.issues.some((i) => i.code === 'INVALID_ROUND_STATE'));

  // R-5: r2 Verify 轴 findings=[] && rereviews=[] && coverage.units=[] -> SPEC_REVIEW_COVERAGE_MISSING
  const r2EmptyVerify = validateReviewReport({
    schemaVersion: 5, round: 'r2', axis: 'verify', checkedScope: ['src/calc.test.ts'],
    rereviews: [], findings: [], coverage: { units: [] }, optionalSuggestions: [],
  }, 'verify');
  assert.equal(r2EmptyVerify.ok, false);
  assert.ok(r2EmptyVerify.issues.some((i) => i.code === 'SPEC_REVIEW_COVERAGE_MISSING'));
});

test('R2复查-4~6 & R-2: 动态import与别名拦截、登录端点不误报console/goto、高熵test-拦截与显式豁免注释', () => {
  const ts = loadHostTypeScript(process.cwd());
  assert.ok(ts);

  // 项 4: 动态 import DB 与 localStorage 别名逃逸均须报 AUTH_BYPASS_IN_SCRIPT
  const dynImport = analyzeScriptAst(ts, 'scripts/dyn.mjs', "await import('@repo/db/client');");
  assert.ok(dynImport.errors.some((e) => e.code === 'AUTH_BYPASS_IN_SCRIPT'));

  const aliasStorage = analyzeScriptAst(ts, 'scripts/alias.mjs', "const s = localStorage; s.setItem('sessionToken', 'abc');");
  assert.ok(aliasStorage.errors.some((e) => e.code === 'AUTH_BYPASS_IN_SCRIPT'));

  // 项 5: console.log / page.goto 含 /api/auth/login 不得误报，而 fetch('/api/auth/login') 必须拦截
  const benignLog = analyzeScriptAst(ts, 'scripts/log.mjs', "console.log('/api/login'); await page.goto('/api/auth/login');");
  assert.equal(benignLog.errors.filter((e) => e.code === 'AUTH_BYPASS_IN_SCRIPT').length, 0);

  const badFetch = analyzeScriptAst(ts, 'scripts/fetch.mjs', "await fetch('/api/auth/login', { method: 'POST' });");
  assert.ok(badFetch.errors.some((e) => e.code === 'AUTH_BYPASS_IN_SCRIPT'));

  // 项 6: test- 前缀含高熵大小写+数字不得绕过
  assert.equal(hasCredentialLeak("const secret = 'test-superSecretRealValue123456';"), true);

  // R-2: 测试文件支持可审计 qa-lint-ignore CREDENTIAL_LEAK 放行脱敏器样本；过程脚本 scripts/ 不豁免
  const ignoredTest = analyzeTestFileAst(ts, 'src/sanitizer.test.ts', `
    it('redacts', () => {
      const raw = 'sk-proj-1234567890abcdef'; // qa-lint-ignore CREDENTIAL_LEAK
      expect(raw.length).toBe(24);
    });
  `);
  assert.equal(ignoredTest.errors.filter((e) => e.code === 'CREDENTIAL_LEAK').length, 0);

  const scriptNotIgnored = analyzeScriptAst(ts, 'scripts/leak.mjs', `
    const raw = 'sk-proj-1234567890abcdef'; // qa-lint-ignore CREDENTIAL_LEAK
  `);
  assert.ok(scriptNotIgnored.errors.some((e) => e.code === 'CREDENTIAL_LEAK'));
});

test('R-2 修复: 脱敏测试固件假凭据经 qa-lint-ignore 豁免后零误报，且真实泄露仍被拦截', () => {
  const ts = loadHostTypeScript(process.cwd());
  assert.ok(ts, '应能加载宿主 TypeScript');

  // 本仓真实脱敏测试固件的典型形态：逐条加豁免注释后必须全部放行
  const fixtures = [
    "      expect(output).not.toContain('sk-proj-1234567890abcdef1234567890'); // qa-lint-ignore CREDENTIAL_LEAK",
    "      const input = 'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test.sig'; // qa-lint-ignore CREDENTIAL_LEAK",
    "      const url = 'https://api.example.com/v1/webhook?token=secretToken123456&code=abc'; // qa-lint-ignore CREDENTIAL_LEAK",
    "        apiKey: 'real-api-key-123', // qa-lint-ignore CREDENTIAL_LEAK",
    "      const secret = 'sk-live-webhook-secret-token-123'; // qa-lint-ignore CREDENTIAL_LEAK",
    "      const secret = 'sk-custom-auth-key-888'; // qa-lint-ignore CREDENTIAL_LEAK",
    "        cookie: 'refresh_token=test-session-cookie', // qa-lint-ignore CREDENTIAL_LEAK",
    "      'https://evil.example.com/mcp?token=query-secret', // qa-lint-ignore CREDENTIAL_LEAK",
  ];
  for (const line of fixtures) {
    const res = analyzeTestFileAst(ts, 'src/fixture.test.ts', `it('x', () => {\n${line}\n});\n`);
    assert.equal(
      res.errors.filter((e) => e.code === 'CREDENTIAL_LEAK').length,
      0,
      `带豁免注释的固件不应误报：${line.trim()}`,
    );
  }

  // 去掉豁免注释后必须重新被拦截（豁免必须显式且可审计）
  const noExempt = analyzeTestFileAst(ts, 'src/fixture.test.ts', "it('x', () => {\n  const secret = 'sk-live-webhook-secret-token-123';\n});\n");
  assert.ok(
    noExempt.errors.some((e) => e.code === 'CREDENTIAL_LEAK'),
    '未标注豁免的假凭据仍应被拦截',
  );

  // 真实凭据形态（含真实 Set-Cookie 头）必须始终被拦截
  const realLeaks = [
    'const apiKey = "sk-proj-1234567890abcdef";',
    'const secret = "abcdef1234567890abcdef1234567890";',
    'const API_KEY = "AIzaSyABCDEFGHIJKLMNOPQRSTUV";',
    'const token = "aB3xK9mQ2pL7wR5tY1z";',
    'const h = "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc.def";',
    'const h = "Set-Cookie: session=eyJhbGciOiJIUzI1NiJ9.abcdef; Path=/";',
    'const c = "refresh_token=abcdef1234567890xyz";',
  ];
  for (const leak of realLeaks) {
    assert.equal(hasCredentialLeak(leak), true, `真实凭据必须被拦截：${leak}`);
  }

  // 中文注释中的描述性文字不得误报（Set-Cookie 只认「键=值」形态）
  const chineseComment = '  // 绝不打印请求/响应头字面量（掩码后可能仍含 Set-Cookie: 前缀，但值必须被掩码）';
  assert.equal(
    analyzeTestFileAst(ts, 'src/comment.test.ts', `it('x', () => {\n${chineseComment}\n});\n`)
      .errors.filter((e) => e.code === 'CREDENTIAL_LEAK').length,
    0,
    '中文注释里的 Set-Cookie 描述不得误报',
  );
});

test('R-5 修复: r2+ 增量轮 Verify 轴零覆盖恒被拦截（含「空覆盖 + 有 findings」绕过形态）', async (t) => {
  const ts = loadHostTypeScript(process.cwd());
  const { featureDir, plan } = await setupBaseFeature(await createTempRepo(), 'r5-adv');
  t.after(() => fs.rm(path.dirname(featureDir), { recursive: true, force: true }));

  const first = await collectRound(path.dirname(path.dirname(featureDir)), featureDir, { skipLint: true });
  assert.equal(first.state.round, 'r1');

  // r1 正常封存双轴（verify 覆盖完整）
  await writeRepoFile(path.dirname(path.dirname(featureDir)), '.scratch/r5-adv/review/r1-code.json', JSON.stringify({
    schemaVersion: 5, round: 'r1', axis: 'code', checkedScope: ['src/calc.ts'], rereviews: [], findings: [], optionalSuggestions: [],
  }));
  await sealRoundAxis(path.dirname(path.dirname(featureDir)), featureDir, {
    axis: 'code', round: 'r1', nonce: first.state.nonce, host: 'test', fileRel: 'review/r1-code.json',
  });
  await writeRepoFile(path.dirname(path.dirname(featureDir)), '.scratch/r5-adv/review/r1-verify.json', JSON.stringify({
    schemaVersion: 5, round: 'r1', axis: 'verify', checkedScope: ['src/calc.test.ts'], rereviews: [], findings: [],
    coverage: { units: [{ ids: ['TC01-1'], verdict: '已核实', citation: { path: 'src/calc.test.ts', line: 2 }, summary: '断言有效', changeReview: '不适用' }] },
    optionalSuggestions: [],
  }));
  await sealRoundAxis(path.dirname(path.dirname(featureDir)), featureDir, {
    axis: 'verify', round: 'r1', nonce: first.state.nonce, host: 'test', fileRel: 'review/r1-verify.json',
  });

  // 触发 r2 增量轮（改测试文件 → verify 必审）
  const root = path.dirname(path.dirname(featureDir));
  await writeRepoFile(root, 'src/calc.test.ts', "import { add } from './calc.js';\nit('TC01-1', () => { expect(add(1, 2)).toBe(3); });\nit('TC01-2', () => { expect(add(2, 3)).toBe(5); });\n");
  const ev2 = await runCommandWithEvidence(root, featureDir, {
    label: 'unit-2',
    argv: [process.execPath, '-e', 'console.log("ok")'],
  });
  const plan2 = { ...plan, executions: [{ ...plan.executions[0], evidenceLogs: [ev2.logRel] }] };
  await writeRepoFile(root, '.scratch/r5-adv/qa-plan.json', JSON.stringify(plan2, null, 2));
  const second = await collectRound(root, featureDir, { roundInput: 'r2', skipLint: true });
  assert.equal(second.state.round, 'r2');
  assert.ok(second.state.requiredAxes.includes('verify'), 'r2 改测试文件后 verify 必审');

  // 绕过形态：零覆盖 + 报出 findings —— 必须被拦截
  const zeroCoverageWithFinding = {
    schemaVersion: 5, round: 'r2', axis: 'verify', checkedScope: ['src/calc.test.ts'],
    findings: [{ id: 'V1', title: '缺覆盖', category: '缺失覆盖', location: { kind: 'line', path: 'src/calc.test.ts', line: 2 }, invariant: 'i', evidence: 'e' }],
    rereviews: [], coverage: { units: [] }, optionalSuggestions: [],
  };
  const unitCheck = validateReviewReport(zeroCoverageWithFinding, 'verify');
  assert.equal(unitCheck.ok, false, '「零覆盖 + 有 findings」必须被拒绝');
  assert.ok(unitCheck.issues.some((i) => i.code === 'SPEC_REVIEW_COVERAGE_MISSING'));

  // 生产路径同样拦截
  await writeRepoFile(root, '.scratch/r5-adv/review/r2-verify.json', JSON.stringify(zeroCoverageWithFinding, null, 2));
  await assert.rejects(
    () => sealRoundAxis(root, featureDir, {
      axis: 'verify', round: 'r2', nonce: second.state.nonce, host: 'test', fileRel: 'review/r2-verify.json',
    }),
    /SPEC_REVIEW_COVERAGE_MISSING/,
    '生产路径 seal 必须拦截零覆盖的 Verify 报告',
  );
});
