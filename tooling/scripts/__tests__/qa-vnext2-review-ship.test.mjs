import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { computeCodeTreeOid, initFeatureState, sha256 } from '../qa/core-git.mjs';
import { runCheck, runCommandCached } from '../qa/falsify.mjs';
import {
  foldDiffContextLossless,
  prepareReview,
  recordHumanDecision,
  sealReview,
  shipFeature,
  verifyProbeContract,
  verifyReceiptIntegrity,
} from '../qa/review-once.mjs';

function runGit(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

async function setupReviewRepo(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-v2-rev-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  runGit(root, ['init', '-b', 'main']);
  runGit(root, ['config', 'user.email', 'qa@example.com']);
  runGit(root, ['config', 'user.name', 'QA']);
  await fs.mkdir(path.join(root, 'src'), { recursive: true });
  await fs.mkdir(path.join(root, 'docs/adr'), { recursive: true });
  await fs.writeFile(path.join(root, 'docs/adr/0099-demo-invariant.md'), '# 0099. Demo\n\n## 核心不变量\n- 严禁返回空对象绕过校验\n');
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n > 10) return n * 2;\n  return n;\n}\n');
  await fs.writeFile(path.join(root, 'src/core.test.ts'), 'import assert from "node:assert/strict";\nimport { calc } from "./core.ts";\nassert.equal(calc(11), 22);\n');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'init']);
  return root;
}

test('ReviewShip-1: 单一自适应审查包（无损折叠上下文、去 ADR 正文内联、去测试 diff）', async (t) => {
  const root = await setupReviewRepo(t);
  const featureDir = path.join(root, '.scratch', 'big-diff');
  const state = await initFeatureState(root, featureDir, ['src']);
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n关联 ADR-0099。\n\n## 交付命令\n构建豁免：测试仓库无需构建\n```bash\nnode -e "console.log(1)"\n```\n');

  const bigCode = Array.from({ length: 2400 }, (_, i) => `const lineItem${i} = "payload_${i}_" + ${i};`).join('\n');
  await fs.writeFile(path.join(root, 'src/huge.ts'), `${bigCode}\nexport function hugeSummary() { return lineItem0; }\n`);
  await fs.writeFile(path.join(root, 'src/core.ts'), 'import { hugeSummary } from "./huge.ts";\nexport function calc(n: number) {\n  if (n > 10) return n * 2 + hugeSummary().length;\n  return n;\n}\n');
  await fs.writeFile(path.join(root, 'src/core.test.ts'), 'import assert from "node:assert/strict";\nassert.equal(1 + 1, 2);\n');
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });

  const pkg = await prepareReview(root, featureDir);
  assert.ok(pkg.diffBytes > 100 * 1024, `Code-only Diff 必须绝不截断（实测 ${pkg.diffBytes}B）`);
  assert.deepEqual(pkg.adrRefs, ['ADR-0099']);

  const md = await fs.readFile(path.join(featureDir, '_qa', 'review-package.md'), 'utf8');
  assert.match(md, /ADR-0099/, '应列出 spec 引用的 ADR 编号供按需读取');
  assert.doesNotMatch(md, /严禁返回空对象绕过校验/, '不应冗余内联 ADR 正文');
  assert.ok(Buffer.byteLength(md, 'utf8') < pkg.diffBytes * 1.15, '不得重复全文内联已出现在 diff 中的源码');
  assert.doesNotMatch(md, /diff --git .*core\.test\.ts/, 'Code-only Diff 必须物理剔除测试文件');
  assert.match(md, /测试 1 个（src\/core\.test\.ts）/, '摘要行必须展示测试文件名以便审查者察觉测试改弱');
});

test('ReviewShip-2: 拒绝 coverage/rereviews/错误 nonce 及禁止 r2 全量审查', async (t) => {
  const root = await setupReviewRepo(t);
  const featureDir = path.join(root, '.scratch', 'seal-guard');
  const state = await initFeatureState(root, featureDir, ['src']);
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n > 10) return n * 3;\n  return n;\n}\n');
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  const { nonce, codeTreeOid } = await prepareReview(root, featureDir);

  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 7, codeTreeOid, checkedScope: ['src/core.ts'], adrChecks: [], findings: [], coverage: { units: [] },
  }));
  await assert.rejects(() => sealReview(root, featureDir, { nonce: 'bad', host: 'tester' }), /NONCE_MISMATCH/);
  await assert.rejects(() => sealReview(root, featureDir, { nonce, host: 'tester' }), /SCHEMA7_FORBIDS_LEGACY_KEY/);

  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 7, codeTreeOid, checkedScope: ['src/core.ts'], adrChecks: ['ADR-0099: OK'], findings: [], optionalSuggestions: [],
  }));
  const sealed = await sealReview(root, featureDir, { nonce, host: 'tester' });
  assert.match(sealed.receiptLine, /^QA_REVIEW_RECEIPT:/);
  await assert.rejects(() => prepareReview(root, featureDir), /严格封顶 1 轮/);
});

test('ReviewShip-3: 拦截改注释假修复，完成结构化 probeContract 验证与 human-verify 防篡改人工裁决', async (t) => {
  const root = await setupReviewRepo(t);
  const featureDir = path.join(root, '.scratch', 'tri-state');
  const state = await initFeatureState(root, featureDir, ['src']);
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：单测沙箱\n```bash\nnode -e "console.log(\'delivered\')"\n```\n');
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n > 10) return n * 3;\n  return n;\n}\n');
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  const { nonce, codeTreeOid } = await prepareReview(root, featureDir);

  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 7,
    codeTreeOid,
    checkedScope: ['src/core.ts'],
    adrChecks: [],
    findings: [
      {
        id: 'F1', severity: 'blocking', verificationMode: 'browser-probe', category: 'UI缺陷', path: 'src/core.ts', invariant: 'inv', evidence: 'ev',
        probeContract: { requiredKeys: ['hitOk'], equals: { hitOk: true } },
      },
      { id: 'F2', severity: 'high-risk', verificationMode: 'human-verify', category: '语义缺陷', path: 'src/core.ts', invariant: 'inv2', evidence: 'ev2' },
    ],
    optionalSuggestions: [],
  }));
  await sealReview(root, featureDir, { nonce, host: 'reviewer' });

  // 1) 仅追加注释假修复 -> ship 必须拦截 FAKE_FIX_COMMENT_ONLY 并判 BLOCKED
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  // 只加一句注释假修复\n  if (n > 10) return n * 3;\n  return n;\n}\n');
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  const fakeShip = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(fakeShip.status, 'BLOCKED');
  assert.equal(fakeShip.receipt.fixVerifications[0].detail.includes('FAKE_FIX_COMMENT_ONLY'), true);
  assert.equal(fakeShip.receipt.fixVerifications[1].detail.includes('FAKE_FIX_COMMENT_ONLY'), true);

  // 2) 真实改代码但仅跑普通 kind=check 命令 -> browser-probe 必须 FAILED，跑通合规 QA_PROBE 后进入 NEEDS_HUMAN_DECISION
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n >= 10) return n * 2;\n  return n;\n}\n');
  const oid2 = await computeCodeTreeOid(root, state.scopes);
  await runCommandCached(root, featureDir, state, { label: 'unit-only', kind: 'check', argv: [process.execPath, '-e', 'console.log("check-ok")'], codeTreeOid: oid2 });
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });

  const checkOnlyShip = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(checkOnlyShip.receipt.fixVerifications[0].status, 'FAILED', '仅有 kind=check 日志不得放行 browser-probe');

  await runCommandCached(root, featureDir, state, {
    label: 'browser-e2e', kind: 'browser',
    argv: [process.execPath, '-e', 'console.log("QA_PROBE " + JSON.stringify({ finding: "F1", ok: true, observed: { hitOk: true } }))'],
    codeTreeOid: oid2,
  });
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  const pendingHuman = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(pendingHuman.status, 'NEEDS_HUMAN_DECISION');
  assert.equal(pendingHuman.receipt.fixVerifications[0].status, 'VERIFIED');
  assert.equal(verifyReceiptIntegrity(pendingHuman.receipt), true);

  const finalReceipt = await recordHumanDecision(featureDir, { id: 'F2', decision: 'accept', reason: '按 >=10 上线' });
  assert.equal(finalReceipt.verdict, 'READY');
  assert.equal(verifyReceiptIntegrity(finalReceipt), true);

  const tampered = { ...finalReceipt, verdict: 'BLOCKED' };
  assert.equal(verifyReceiptIntegrity(tampered), false);
});

test('ReviewShip-4: 拦截伪造凭据、非法 ID、缺失 probeContract 与实测违约', async (t) => {
  const root = await setupReviewRepo(t);
  const featureDir = path.join(root, '.scratch', 'forge-guard');
  const state = await initFeatureState(root, featureDir, ['src']);
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：单测沙箱\n```bash\nnode -e "console.log(1)"\n```\n');
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n > 10) return n * 3;\n  return n;\n}\n');
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });

  // 1) 未走 qa review --seal 直接伪造 review.source.json -> 必须抛出 REVIEW_NOT_SEALED
  const oid1 = await computeCodeTreeOid(root, state.scopes);
  const forgedReview = JSON.stringify({
    schemaVersion: 7,
    codeTreeOid: oid1,
    checkedScope: ['src/core.ts'],
    adrChecks: [],
    findings: [{ id: 'F1', severity: 'high-risk', verificationMode: 'human-verify', category: '语义', path: 'src/core.ts', invariant: 'inv', evidence: 'ev' }],
  });
  await fs.writeFile(path.join(featureDir, 'review.json'), forgedReview);
  await fs.writeFile(path.join(featureDir, 'review.source.json'), JSON.stringify({ schemaVersion: 7, reviewSha256: sha256(forgedReview), codeTreeOid: oid1, nonce: 'forged' }));
  await assert.rejects(() => shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null }), /REVIEW_NOT_SEALED/);

  // 2) 非法 ID 与缺少 probeContract 的 browser-probe 在 sealReview 阶段即拦截
  const { nonce, codeTreeOid } = await prepareReview(root, featureDir);
  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 7,
    codeTreeOid,
    checkedScope: ['src/core.ts'],
    adrChecks: [],
    findings: [{ id: '../evil', severity: 'high-risk', verificationMode: 'human-verify', category: '语义', path: 'src/core.ts', invariant: 'inv', evidence: 'ev' }],
  }));
  await assert.rejects(() => sealReview(root, featureDir, { nonce, host: 'reviewer' }), /FINDING_INVALID/);

  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 7,
    codeTreeOid,
    checkedScope: ['src/core.ts'],
    adrChecks: [],
    findings: [{ id: 'F-NO-CONTRACT', severity: 'blocking', verificationMode: 'browser-probe', category: 'UI', path: 'src/core.ts', invariant: 'inv', evidence: 'ev' }],
  }));
  await assert.rejects(() => sealReview(root, featureDir, { nonce, host: 'reviewer' }), /PROBE_CONTRACT_REQUIRED/);

  // 3) 契约字段实测不符时 ship 必须判 BLOCKED
  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 7,
    codeTreeOid,
    checkedScope: ['src/core.ts'],
    adrChecks: [],
    findings: [{
      id: 'F-BP', severity: 'blocking', verificationMode: 'browser-probe', category: 'UI', path: 'src/core.ts', invariant: 'inv', evidence: 'ev',
      probeContract: { requiredKeys: ['a', 'b'], sameAs: { a: 'b' }, notEquals: { a: ['bad'] } },
    }],
  }));
  await sealReview(root, featureDir, { nonce, host: 'reviewer' });
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n >= 10) return n * 2;\n  return n;\n}\n');
  const oid2 = await computeCodeTreeOid(root, state.scopes);
  await runCommandCached(root, featureDir, state, {
    label: 'browser-bp', kind: 'browser',
    argv: [process.execPath, '-e', 'console.log("QA_PROBE " + JSON.stringify({ finding: "F-BP", ok: true, observed: { a: "x", b: "y" } }))'],
    codeTreeOid: oid2,
  });
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  const badContractShip = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(badContractShip.status, 'BLOCKED');
  assert.match(badContractShip.receipt.fixVerifications[0].detail, /PROBE_CONTRACT_MISMATCH/);
});

test('ReviewShip-5(P0-2 & P0-3): 跨文件 mutation 严禁放行未变异文件，且纯删除代码修复放行', async (t) => {
  const root = await setupReviewRepo(t);
  const featureDir = path.join(root, '.scratch', 'mut-del');
  const state = await initFeatureState(root, featureDir, ['src']);
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：单测沙箱\n```bash\nnode -e "console.log(1)"\n```\n');
  await fs.writeFile(path.join(root, 'src/a.ts'), 'export function fnA(x: number) {\n  if (x === 1) return 10;\n  return 0;\n}\nfunction deadFn() { return 42; }\nexport const keepDead = () => deadFn;\n');
  await fs.writeFile(path.join(root, 'src/b.ts'), 'export function fnB(x: number) {\n  if (x === 2) return 20;\n  return 0;\n}\n');
  await fs.writeFile(path.join(root, 'src/core.ts'), 'import { fnA, keepDead } from "./a.ts";\nimport { fnB } from "./b.ts";\nexport function calc(n: number) {\n  if (n > 10) return fnA(n) + fnB(n) + keepDead()();\n  return n;\n}\n');

  const fakePlugin = {
    mutationConfig: {
      inScope: ['src/'],
      workspacePackages: [],
      packageRoot: '.',
      resolveTests: async (rel) => (rel === 'src/a.ts' ? ['src/core.test.ts'] : []),
      runner: async () => ({ exitCode: 1 }),
    },
  };
  await runCheck(root, featureDir, state, { plugin: fakePlugin });
  const { nonce, codeTreeOid } = await prepareReview(root, featureDir);

  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 7,
    codeTreeOid,
    checkedScope: ['src/a.ts', 'src/b.ts'],
    adrChecks: [],
    findings: [
      { id: 'F-A-DEL', severity: 'blocking', verificationMode: 'mutation', category: '死代码', path: 'src/a.ts', invariant: '删 deadFn', evidence: 'dead' },
      { id: 'F-B-UNMUT', severity: 'blocking', verificationMode: 'mutation', category: '逻辑', path: 'src/b.ts', invariant: '修 fnB', evidence: 'bug' },
    ],
  }));
  await sealReview(root, featureDir, { nonce, host: 'reviewer' });

  await fs.writeFile(path.join(root, 'src/a.ts'), 'export function fnA(x: number) {\n  if (x === 1) return 10;\n  return 0;\n}\nexport const keepDead = () => () => 0;\n');
  await fs.writeFile(path.join(root, 'src/b.ts'), 'export function fnB(x: number) {\n  if (x === 2) return 22;\n  return 0;\n}\n');
  await runCheck(root, featureDir, state, { plugin: fakePlugin });

  const shipRes = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(shipRes.status, 'BLOCKED');
  assert.equal(shipRes.receipt.fixVerifications[0].status, 'VERIFIED', '纯删除代码修复不应误报 FAKE_FIX_COMMENT_ONLY');
  assert.equal(shipRes.receipt.fixVerifications[1].status, 'FAILED');
  assert.match(shipRes.receipt.fixVerifications[1].detail, /MUTATION_FILE_UNVERIFIED/);
});

test('ReviewShip-6(P0-5 & P0-6): 强制校验交付命令与构建门禁，且 --decision reject 判 BLOCKED', async (t) => {
  const root = await setupReviewRepo(t);
  const featureDir = path.join(root, '.scratch', 'delivery-gate');
  const state = await initFeatureState(root, featureDir, ['src']);
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n > 10) return n * 3;\n  return n;\n}\n');
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  const { nonce, codeTreeOid } = await prepareReview(root, featureDir);
  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 7,
    codeTreeOid,
    checkedScope: ['src/core.ts'],
    adrChecks: [],
    findings: [{ id: 'F-HR', severity: 'high-risk', verificationMode: 'human-verify', category: '边界', path: 'src/core.ts', invariant: 'inv', evidence: 'ev' }],
  }));
  await sealReview(root, featureDir, { nonce, host: 'reviewer' });

  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n >= 10) return n * 2;\n  return n;\n}\n');
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });

  await assert.rejects(() => shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null }), /DELIVERY_SPEC_MISSING/);
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n');
  await assert.rejects(() => shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null }), /DELIVERY_COMMANDS_EMPTY/);
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n```bash\nnode -e "console.log(1)"\n```\n');
  await assert.rejects(() => shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null }), /DELIVERY_BUILD_REQUIRED/);

  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：沙箱单测无编译产物\n```bash\nnode -e "console.log(1)"\n```\n');
  const waiting = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(waiting.status, 'NEEDS_HUMAN_DECISION');

  await assert.rejects(() => recordHumanDecision(featureDir, { id: 'F-HR', decision: 'bogus', reason: 'r' }), /INVALID_HUMAN_DECISION/);
  await assert.rejects(() => recordHumanDecision(featureDir, { id: 'NO-SUCH', decision: 'accept', reason: 'r' }), /UNKNOWN_UNRESOLVED_ID/);
  const rejected = await recordHumanDecision(featureDir, { id: 'F-HR', decision: 'reject', reason: '风险过高禁止合入' });
  assert.equal(rejected.verdict, 'BLOCKED');
});

test('ReviewShip-7: 禁覆写 dispatchedAt、QA_PROBE 契约未绑定拦截与单调 sequence/events.jsonl 记录', async (t) => {
  const root = await setupReviewRepo(t);
  const featureDir = path.join(root, '.scratch', 'batch1-guards');
  const state = await initFeatureState(root, featureDir, ['src']);
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：沙箱\n```bash\nnode -e "console.log(1)"\n```\n');
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n > 10) return n * 3;\n  return n;\n}\n');
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });

  const rev1 = await prepareReview(root, featureDir);
  const stateAfterRev1 = JSON.parse(await fs.readFile(path.join(featureDir, '_qa/state.json'), 'utf8'));
  await new Promise((r) => setTimeout(r, 15));
  await prepareReview(root, featureDir);
  const stateAfterRev2 = JSON.parse(await fs.readFile(path.join(featureDir, '_qa/state.json'), 'utf8'));
  assert.equal(stateAfterRev2.review.dispatchedAt, stateAfterRev1.review.dispatchedAt, '同 OID 重调 review 不得覆写首次 dispatchedAt');

  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 7,
    codeTreeOid: rev1.codeTreeOid,
    checkedScope: ['src/core.ts'],
    adrChecks: [],
    findings: [
      {
        id: 'F1', severity: 'blocking', verificationMode: 'browser-probe', category: 'UI', path: 'src/core.ts', invariant: 'inv', evidence: 'ev',
        probeContract: { requiredKeys: ['hitOk'], equals: { hitOk: true } },
      },
    ],
  }));
  await sealReview(root, featureDir, { nonce: rev1.nonce, host: 'reviewer' });

  // 1) 修复并仅跑泛化无 F1 标识的 QA_PROBE -> 必须判 BLOCKED (BROWSER_PROBE_CONTRACT_UNMET)
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n >= 10) return n * 2;\n  return n;\n}\n');
  const oid2 = await computeCodeTreeOid(root, state.scopes);
  await runCommandCached(root, featureDir, state, {
    label: 'browser-generic', kind: 'browser',
    argv: [process.execPath, '-e', 'console.log("QA_PROBE " + JSON.stringify({ ok: true, observed: { hitOk: true } }))'],
    codeTreeOid: oid2,
  });
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  const unbound = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(unbound.status, 'BLOCKED');
  assert.equal(unbound.receipt.sequence, 1);
  assert.match(unbound.receipt.fixVerifications[0].detail, /BROWSER_PROBE_CONTRACT_UNMET/);

  // 2) 补齐带 finding: "F1" 的合规 QA_PROBE -> READY，sequence 递增为 2，events.jsonl 落盘
  await runCommandCached(root, featureDir, state, {
    label: 'browser-f1', kind: 'browser',
    argv: [process.execPath, '-e', 'console.log("QA_PROBE " + JSON.stringify({ finding: "F1", ok: true, observed: { hitOk: true } }))'],
    codeTreeOid: oid2,
  });
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  const ship2 = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(ship2.status, 'READY');
  assert.equal(ship2.receipt.sequence, 2);

  const events = (await fs.readFile(path.join(featureDir, '_qa/events.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(events.filter((e) => e.type === 'ship').length, 2);
});

test('ReviewShip-8: 跨阶段同 runtimeDepsOid 复用检查证据、2B 自动非运行时免构建与 qa-rules NEXT_DIST_DIR 注入', async (t) => {
  const { loadProjectRules } = await import('../qa/falsify.mjs');
  const repoPlugin = await loadProjectRules(path.resolve('.'));
  assert.deepEqual(repoPlugin.deliveryEnv({ command: 'pnpm build' }), { NEXT_DIST_DIR: '.next-qa-build' });
  assert.deepEqual(repoPlugin.deliveryEnv({ command: 'pnpm turbo build --filter=@repo/web' }), { NEXT_DIST_DIR: '.next-qa-build' });
  assert.deepEqual(repoPlugin.deliveryEnv({ command: 'pnpm lint' }), {});
  assert.equal(repoPlugin.isNonRuntimeFile('tooling/scripts/qa/cli.mjs'), true);
  assert.equal(repoPlugin.isNonRuntimeFile('apps/web/src/app/page.tsx'), false);

  const snapRoot = await setupReviewRepo(t);
  await fs.mkdir(path.join(snapRoot, 'apps/web'), { recursive: true });
  await fs.writeFile(path.join(snapRoot, 'apps/web/tsconfig.json'), '{"include":[".next/types/**/*.ts"]}\n');
  await fs.writeFile(path.join(snapRoot, 'apps/web/next-env.d.ts'), '/// <reference path="./.next/types/routes.d.ts" />\n');
  const restoreBuildFiles = await repoPlugin.beforeDelivery({ root: snapRoot, extraEnv: { NEXT_DIST_DIR: '.next-qa-build' } });
  await fs.writeFile(path.join(snapRoot, 'apps/web/tsconfig.json'), '{"include":[".next-qa-build/types/**/*.ts"]}\n');
  await fs.writeFile(path.join(snapRoot, 'apps/web/next-env.d.ts'), '/// <reference path="./.next-qa-build/types/routes.d.ts" />\n');
  await restoreBuildFiles();
  assert.match(await fs.readFile(path.join(snapRoot, 'apps/web/tsconfig.json'), 'utf8'), /\.next\/types/);
  assert.match(await fs.readFile(path.join(snapRoot, 'apps/web/next-env.d.ts'), 'utf8'), /\.next\/types/);

  const root = await setupReviewRepo(t);
  const featureDir = path.join(root, '.scratch', 'reuse-2b');
  const state = await initFeatureState(root, featureDir, ['src', 'docs']);
  const counterFile = path.join(root, 'count.txt');
  const cmdScript = `node -e "const fs=require('fs');fs.appendFileSync('${counterFile.replaceAll('\\', '\\\\')}','1')"`;
  await fs.writeFile(path.join(featureDir, 'spec.md'), `# Spec\n## 交付命令\n\`\`\`bash\n${cmdScript}\n\`\`\`\n`);

  await fs.writeFile(path.join(root, 'docs/readme.md'), '# Doc only\n');
  const mockPlugin = { deliveryEnv: repoPlugin.deliveryEnv, isNonRuntimeFile: repoPlugin.isNonRuntimeFile };
  await runCheck(root, featureDir, state, {
    plugin: mockPlugin, skipMutation: true,
    runLabel: 'typecheck', kind: 'check', runArgv: ['sh', '-lc', cmdScript],
  });
  const { nonce, codeTreeOid } = await prepareReview(root, featureDir, { plugin: mockPlugin });
  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 7, codeTreeOid, checkedScope: ['docs/readme.md'], adrChecks: [], findings: [],
  }));
  await sealReview(root, featureDir, { nonce, host: 'reviewer' });

  const shipDoc = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: mockPlugin });
  assert.equal(shipDoc.status, 'READY');
  assert.equal(shipDoc.receipt.buildExemption, 'AUTO_NON_RUNTIME_ONLY');
  assert.equal(shipDoc.receipt.deliveries[0].reusedFromCheck, true, '同 runtimeDepsOid 下已通过的交付命令必须跨阶段复用');
  assert.equal((await fs.readFile(counterFile, 'utf8')).length, 1, '复用命令不得二次执行');

  // 触及生产源码且无构建步骤时仍必须强阻断 DELIVERY_BUILD_REQUIRED
  const featureRuntime = path.join(root, '.scratch', 'runtime-2b');
  const stateRt = await initFeatureState(root, featureRuntime, ['src']);
  await fs.writeFile(path.join(featureRuntime, 'spec.md'), '# Spec\n## 交付命令\n```bash\nnode -e "console.log(1)"\n```\n');
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n > 10) return n * 9;\n  return n;\n}\n');
  await runCheck(root, featureRuntime, stateRt, { plugin: null, skipMutation: true });
  const revRt = await prepareReview(root, featureRuntime);
  await fs.writeFile(path.join(featureRuntime, 'review.json'), JSON.stringify({
    schemaVersion: 7, codeTreeOid: revRt.codeTreeOid, checkedScope: ['src/core.ts'], adrChecks: [], findings: [],
  }));
  await sealReview(root, featureRuntime, { nonce: revRt.nonce, host: 'reviewer' });
  await assert.rejects(() => shipFeature(root, featureRuntime, { skipEnvProbe: true, plugin: mockPlugin }), /DELIVERY_BUILD_REQUIRED/);
});

test('ReviewShip-9: AST 未覆盖调用点索引、无损折叠与全量封存必经校验', async (t) => {
  const root = await setupReviewRepo(t);
  const padding = Array.from({ length: 28 }, (_, i) => `const pad${i} = ${i};`).join('\n');
  await fs.writeFile(path.join(root, 'src/panel.tsx'), [
    'export function unrelatedBigHelper() {',
    padding,
    '  return pad0;',
    '}',
    'function loadItems() { return 1; }',
    'export function Panel() {',
    padding,
    '  const handleCreated = () => loadItems();',
    '  return { handleCreated };',
    '}',
  ].join('\n'));
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'add panel']);

  const featureDir = path.join(root, '.scratch', 'callsite-idx');
  const state = await initFeatureState(root, featureDir, ['src']);
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：沙箱\n```bash\nnode -e "console.log(1)"\n```\n');
  const panelSrc = (await fs.readFile(path.join(root, 'src/panel.tsx'), 'utf8')).replace(
    'function loadItems() { return 1; }',
    'function loadItems() { return 2; }',
  );
  await fs.writeFile(path.join(root, 'src/panel.tsx'), panelSrc);
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });

  // 未经 review --seal 时必须强拦 REVIEW_NOT_SEALED
  await assert.rejects(() => shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null }), /REVIEW_NOT_SEALED/);

  await prepareReview(root, featureDir);
  const pkgMd = await fs.readFile(path.join(featureDir, '_qa', 'review-package.md'), 'utf8');
  assert.match(pkgMd, /未覆盖调用点: loadItems/, 'Diff 外对被修改函数 loadItems 的调用点必须进入 AST 调用点索引');
  assert.doesNotMatch(pkgMd, /unrelatedBigHelper/, '无关未改函数不得重复内联');
  assert.match(pkgMd, /行未变上下文省略/, '无损上下文折叠应生效');
});

test('ReviewShip-10(B2): qa check 之后改弱作用域外关联测试必须 SHIP_BLOCKED_STALE_CHECK', async (t) => {
  const root = await setupReviewRepo(t);
  const featureDir = path.join(root, '.scratch', 'stale-check');
  const state = await initFeatureState(root, featureDir, ['src/core.ts']);
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：沙箱\n```bash\nnode -e "console.log(1)"\n```\n');
  const plugin = {
    mutationConfig: {
      inScope: ['src/'], workspacePackages: [], packageRoot: '.',
      resolveTests: async (rel) => (rel === 'src/core.ts' ? ['src/core.test.ts'] : []),
      runner: async () => ({ exitCode: 1 }),
    },
  };
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n > 10) return n * 3;\n  return n;\n}\n');
  await fs.writeFile(path.join(root, 'src/billing.ts'), 'export function charge(n: number) {\n  return n * 1000;\n}\n');
  const chk = await runCheck(root, featureDir, state, { plugin, skipMutation: true });
  assert.equal(chk.passed, true, '3D 无关并发文件不得阻断 check');
  assert.equal(chk.unrelatedDirtyOutsideScope.includes('src/billing.ts'), true, '作用域外无关脏文件必须如实记入 unrelatedDirtyOutsideScope');
  assert.deepEqual(Object.keys(chk.relatedFileHashes), ['src/core.test.ts'], '关联测试摘要必须落盘供 ship 复核');

  const { nonce, codeTreeOid } = await prepareReview(root, featureDir);
  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 7, codeTreeOid, checkedScope: ['src/core.ts'], adrChecks: [], findings: [],
  }));
  await sealReview(root, featureDir, { nonce, host: 'reviewer' });
  const ok = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(ok.status, 'READY', '关联文件未变时不得误阻断');

  await fs.writeFile(path.join(root, 'src/core.test.ts'), 'import assert from "node:assert/strict";\nimport { calc } from "./core.ts";\nassert.equal(calc(11), 999);\n');
  await assert.rejects(
    () => shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null }),
    /SHIP_BLOCKED_STALE_CHECK/,
  );
});

test('ReviewShip-11(Q1-A): 单文件 100% 变异被 qa-mutate-ignore 豁免时强制升级 NEEDS_HUMAN_DECISION 签章', async (t) => {
  const root = await setupReviewRepo(t);
  const featureDir = path.join(root, '.scratch', 'q1a-suppress');
  const state = await initFeatureState(root, featureDir, ['src/core.ts']);
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：沙箱\n```bash\nnode -e "console.log(1)"\n```\n');
  const plugin = {
    mutationConfig: {
      inScope: ['src/'], workspacePackages: [], packageRoot: '.',
      resolveTests: async (rel) => (rel === 'src/core.ts' ? ['src/core.test.ts'] : []),
      runner: async () => ({ exitCode: 1 }),
    },
  };
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n >= 10) return n * 2; // qa-mutate-ignore: 等价边界\n  return n;\n}\n');
  const chk = await runCheck(root, featureDir, state, { plugin });
  assert.equal(chk.passed, true);
  assert.equal(chk.uncoveredUiFiles[0].code, 'MUTATION_SUPPRESSED(1)');

  const { nonce, codeTreeOid } = await prepareReview(root, featureDir, { plugin });
  const pkgMd = await fs.readFile(path.join(featureDir, '_qa/review-package.md'), 'utf8');
  assert.match(pkgMd, /AST 豁免台账（1 条，必查）/);

  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 7, codeTreeOid, checkedScope: ['src/core.ts'], adrChecks: [], findings: [],
  }));
  await sealReview(root, featureDir, { nonce, host: 'reviewer' });

  const shipEscalated = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin });
  assert.equal(shipEscalated.status, 'NEEDS_HUMAN_DECISION');
  assert.equal(shipEscalated.receipt.unresolvedForHuman[0].id, 'SUPPRESS:src/core.ts');

  const finalReceipt = await recordHumanDecision(featureDir, {
    id: 'SUPPRESS:src/core.ts', decision: 'accept', reason: '确认为等价边界条件',
  });
  assert.equal(finalReceipt.verdict, 'READY');
});

test('ReviewShip-12(B2 残留): qa check 之后新增作用域外关联测试必须 SHIP_BLOCKED_STALE_CHECK', async (t) => {
  const root = await setupReviewRepo(t);
  const featureDir = path.join(root, '.scratch', 'added-related');
  const state = await initFeatureState(root, featureDir, ['src/core.ts']);
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：沙箱\n```bash\nnode -e "console.log(1)"\n```\n');
  const plugin = {
    mutationConfig: {
      inScope: ['src/'], workspacePackages: [], packageRoot: '.',
      resolveTests: async (rel) => (rel !== 'src/core.ts' ? [] : (await fs.readdir(path.join(root, 'src'))).filter((f) => f.startsWith('core') && f.includes('.test.')).map((f) => `src/${f}`)),
      runner: async () => ({ exitCode: 1 }),
    },
  };
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n > 10) return n * 3;\n  return n;\n}\n');
  const chk = await runCheck(root, featureDir, state, { plugin, skipMutation: true });
  assert.equal(chk.passed, true);

  const { nonce, codeTreeOid } = await prepareReview(root, featureDir);
  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 7, codeTreeOid, checkedScope: ['src/core.ts'], adrChecks: [], findings: [],
  }));
  await sealReview(root, featureDir, { nonce, host: 'reviewer' });
  const ok = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin });
  assert.equal(ok.status, 'READY');

  await fs.writeFile(path.join(root, 'src/core.extra.test.ts'), 'import assert from "node:assert/strict";\nimport { calc } from "./core.ts";\nassert.equal(calc(11), 33);\n');
  runGit(root, ['add', 'src/core.extra.test.ts']);
  runGit(root, ['commit', '-m', 'add extra related test']);
  await assert.rejects(
    () => shipFeature(root, featureDir, { skipEnvProbe: true, plugin }),
    /SHIP_BLOCKED_STALE_CHECK/,
  );
});

test('ReviewShip-13: Post-Review 范围守卫拦 0-finding 后偷改与 findings 外偷改，放行纯文档调整', async (t) => {
  const root = await setupReviewRepo(t);
  await fs.writeFile(path.join(root, 'src/other.ts'), 'export function otherVal() {\n  return 2;\n}\n');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'add other']);

  const featureDir = path.join(root, '.scratch', 'post-review-scope');
  const state = await initFeatureState(root, featureDir, ['src', 'docs']);
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：沙箱\n```bash\nnode -e "console.log(1)"\n```\n');
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n > 10) return n * 4;\n  return n;\n}\n');
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });

  const { nonce, codeTreeOid } = await prepareReview(root, featureDir);
  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 7, codeTreeOid, checkedScope: ['src/core.ts'], adrChecks: [],
    findings: [{ id: 'HR-1', severity: 'high-risk', verificationMode: 'human-verify', category: '边界', path: 'src/core.ts', invariant: 'inv', evidence: 'ev' }],
  }));
  await sealReview(root, featureDir, { nonce, host: 'reviewer' });

  // 修改 findings[] 之外的生产文件 src/other.ts -> 必须被 POST_REVIEW_UNREVIEWED_SCOPE 拦截
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n >= 10) return n * 4;\n  return n;\n}\n');
  await fs.writeFile(path.join(root, 'src/other.ts'), 'export function otherVal() {\n  return 999;\n}\n');
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  await assert.rejects(() => shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null }), /POST_REVIEW_UNREVIEWED_SCOPE/);

  // 确认折叠保留全部变更行、range 契约校验正反双态、且 0-finding 后纯文档微调放行
  const folded = foldDiffContextLossless(' a1\n a2\n a3\n+add\n-del\n b1\n b2\n b3');
  assert.match(folded, /\+add\n-del/);
  assert.match(folded, /省略/);
  assert.equal(verifyProbeContract('QA_PROBE {"finding":"F1","ok":true,"observed":{"x":5}}', 'F1', { requiredKeys: ['x'], range: { x: [1, 10] } }).ok, true);
  assert.equal(verifyProbeContract('QA_PROBE {"finding":"F1","ok":true,"observed":{"x":20}}', 'F1', { requiredKeys: ['x'], range: { x: [1, 10] } }).ok, false);

  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'clean before zeroDir']);
  const zeroDir = path.join(root, '.scratch', 'zero-finding-doc');
  const zeroState = await initFeatureState(root, zeroDir, ['src', 'docs']);
  await fs.writeFile(path.join(zeroDir, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：沙箱\n```bash\nnode -e "console.log(1)"\n```\n');
  await runCheck(root, zeroDir, zeroState, { plugin: null, skipMutation: true });
  const zRev = await prepareReview(root, zeroDir);
  await fs.writeFile(path.join(zeroDir, 'review.json'), JSON.stringify({ schemaVersion: 7, codeTreeOid: zRev.codeTreeOid, checkedScope: ['src/core.ts'], adrChecks: [], findings: [] }));
  await sealReview(root, zeroDir, { nonce: zRev.nonce, host: 'reviewer' });
  await fs.writeFile(path.join(root, 'docs/note.md'), '# Pure doc update\n');
  await runCheck(root, zeroDir, zeroState, { plugin: null, skipMutation: true });
  const docShip = await shipFeature(root, zeroDir, { skipEnvProbe: true, plugin: null });
  assert.equal(docShip.status, 'READY', '0-finding 封存后纯文档调整应放行');
});

test('ReviewShip-14(B2+H2 组合): check 之后改弱测试的传递依赖并提交，ship 必须 SHIP_BLOCKED_STALE_CHECK', async (t) => {
  const root = await setupReviewRepo(t);
  await fs.writeFile(path.join(root, 'src/calc.ts'), 'export function calc(n: number) {\n  if (n > 10) return n * 2;\n  return n;\n}\n');
  await fs.writeFile(path.join(root, 'src/fixture.ts'), 'export const INPUT = 10;\nexport const EXPECTED = 30;\n');
  await fs.writeFile(path.join(root, 'src/calc.test.mjs'), [
    'import assert from "node:assert/strict";',
    'import { calc } from "./calc.ts";',
    'import { INPUT, EXPECTED } from "./fixture.ts";',
    'assert.equal(calc(INPUT), EXPECTED);',
  ].join('\n'));
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'add calc, fixture and test']);

  const featureDir = path.join(root, '.scratch', 'stale-2nd-hop');
  const state = await initFeatureState(root, featureDir, ['src/calc.ts']);
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：沙箱\n```bash\nnode -e "console.log(1)"\n```\n');
  const plugin = {
    mutationConfig: {
      inScope: ['src/'], workspacePackages: [], packageRoot: '.',
      resolveTests: async (rel) => (rel === 'src/calc.ts' ? ['src/calc.test.mjs'] : []),
      runner: async (sandboxDir, testArgs, runProc) => runProc(process.execPath, ['--experimental-strip-types', testArgs[0]], sandboxDir),
    },
  };

  await fs.writeFile(path.join(root, 'src/calc.ts'), 'export function calc(n: number) {\n  if (n >= 10) return n * 3;\n  return n;\n}\n');
  await runCheck(root, featureDir, state, { plugin });
  const { nonce, codeTreeOid } = await prepareReview(root, featureDir);
  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 7, codeTreeOid, checkedScope: ['src/calc.ts'], adrChecks: [],
    findings: [{ id: 'M1', severity: 'blocking', verificationMode: 'mutation', category: '边界', path: 'src/calc.ts', invariant: '>=10', evidence: 'ev' }],
  }));
  await sealReview(root, featureDir, { nonce, host: 'reviewer' });

  await fs.writeFile(path.join(root, 'src/calc.ts'), 'export function calc(n: number) {\n  if (n >= 10) return n * 3;\n  return n + 0;\n}\n');
  const chk2 = await runCheck(root, featureDir, state, { plugin });
  assert.equal(chk2.passed, true);
  assert.equal('src/fixture.ts' in chk2.relatedFileHashes, true, '2 跳测试依赖必须纳入 relatedFileHashes');

  await fs.writeFile(path.join(root, 'src/fixture.ts'), 'export const INPUT = 11;\nexport const EXPECTED = 33;\n');
  runGit(root, ['add', 'src/fixture.ts']);
  runGit(root, ['commit', '-m', 'weaken 2nd-hop fixture']);
  await assert.rejects(
    () => shipFeature(root, featureDir, { skipEnvProbe: true, plugin }),
    /SHIP_BLOCKED_STALE_CHECK/,
  );
  const recheck = await runCheck(root, featureDir, state, { plugin });
  assert.equal(recheck.passed, false, '重跑 check 必须检出因第 2 跳依赖改弱导致的变异逃逸');
});

test('ReviewShip-15: 非作用域路径上的 human-verify 发现不误报 FAKE_FIX_COMMENT_ONLY，直接进入人工终审签章', async (t) => {
  const root = await setupReviewRepo(t);
  const featureDir = path.join(root, '.scratch', 'human-non-scope');
  const state = await initFeatureState(root, featureDir, ['src']);
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：沙箱单测无编译产物\n```bash\nnode -e "console.log(\'delivered\')"\n```\n');
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n > 10) return n * 3;\n  return n;\n}\n');
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });

  const { nonce, codeTreeOid } = await prepareReview(root, featureDir);
  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 7,
    codeTreeOid,
    checkedScope: ['src/core.ts'],
    adrChecks: [],
    findings: [
      {
        id: 'F-LOG',
        severity: 'high-risk',
        verificationMode: 'human-verify',
        category: 'probe-cleanup',
        path: '.scratch/human-non-scope/_qa/logs/browser-demo.log',
        invariant: '探测结束后须清理残留测试数据',
        evidence: '日志提示自动化清理被弹层遮挡，需人工复核清理结果',
      },
    ],
  }));
  await sealReview(root, featureDir, { nonce, host: 'reviewer' });

  // 未改动非作用域日志路径时，human-verify 不应误报 FAKE_FIX_COMMENT_ONLY，应进入人工终审
  const pending = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(pending.status, 'NEEDS_HUMAN_DECISION');
  assert.equal(pending.receipt.fixVerifications[0].status, 'UNRESOLVED');
  assert.equal(pending.receipt.unresolvedForHuman[0].id, 'F-LOG');
  assert.equal(pending.receipt.deliveries.length, 1);
  assert.equal(pending.receipt.deliveries[0].exitCode, 0);

  const accepted = await recordHumanDecision(featureDir, {
    id: 'F-LOG',
    decision: 'accept',
    reason: '已人工核实清理残留数据',
  });
  assert.equal(accepted.verdict, 'READY');
  assert.equal(verifyReceiptIntegrity(accepted), true);

  // 反态证伪：mutation 模式下非作用域路径缺少有效代码 delta 仍必须被 FAKE_FIX_COMMENT_ONLY 拦截
  runGit(root, ['add', 'src/core.ts']);
  runGit(root, ['commit', '-m', 'clean before mut-non-scope']);
  const mutDir = path.join(root, '.scratch', 'mut-non-scope');
  const mutState = await initFeatureState(root, mutDir, ['src']);
  await fs.writeFile(path.join(mutDir, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：沙箱单测无编译产物\n```bash\nnode -e "console.log(\'delivered\')"\n```\n');
  await runCheck(root, mutDir, mutState, { plugin: null, skipMutation: true });

  const mutRev = await prepareReview(root, mutDir);
  await fs.writeFile(path.join(mutDir, 'review.json'), JSON.stringify({
    schemaVersion: 7,
    codeTreeOid: mutRev.codeTreeOid,
    checkedScope: ['src/core.ts'],
    adrChecks: [],
    findings: [
      {
        id: 'F-MUT',
        severity: 'blocking',
        verificationMode: 'mutation',
        category: 'logic-bug',
        path: 'docs/outside-scope.md',
        invariant: 'mutation 发现须存在有效代码修复 delta',
        evidence: '非作用域路径无 delta 仍需阻断',
      },
    ],
  }));
  await sealReview(root, mutDir, { nonce: mutRev.nonce, host: 'reviewer' });

  const blocked = await shipFeature(root, mutDir, { skipEnvProbe: true, plugin: null });
  assert.equal(blocked.status, 'BLOCKED');
  assert.equal(blocked.receipt.fixVerifications[0].status, 'FAILED');
  assert.match(blocked.receipt.fixVerifications[0].detail, /FAKE_FIX_COMMENT_ONLY/);
});
