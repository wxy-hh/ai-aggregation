import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { computeCodeTreeOid, initFeatureState, sha256 } from '../qa/core-git.mjs';
import { runCheck, runCommandCached } from '../qa/falsify.mjs';
import {
  isMicroImpactUntouched,
  prepareReview,
  recordHumanDecision,
  sealMicroReview,
  sealReview,
  shipFeature,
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

test('ReviewShip-1: 不截断 >100KB Code-only Diff、消除全文重复内联、注入 ADR 约束与过程契约', async (t) => {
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
  assert.equal(pkg.adrCount, 1);

  const md = await fs.readFile(path.join(featureDir, '_qa', 'review-package.md'), 'utf8');
  assert.match(md, /严禁返回空对象绕过校验/, '应注入 spec 引用的 ADR 约束');
  assert.match(md, /工具调用上限/, '审查包必须注入过程契约');
  assert.ok(Buffer.byteLength(md, 'utf8') < pkg.diffBytes * 1.15, '不得重复全文内联已出现在 diff 中的源码');
  assert.doesNotMatch(md, /core\.test\.ts/, 'Code-only Diff 必须物理剔除测试文件');
});

test('ReviewShip-2: 拒绝 coverage.units/rereviews/错误 nonce 及禁止 r2 全量审查', async (t) => {
  const root = await setupReviewRepo(t);
  const featureDir = path.join(root, '.scratch', 'seal-guard');
  const state = await initFeatureState(root, featureDir, ['src']);
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n > 10) return n * 3;\n  return n;\n}\n');
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  const { nonce, codeTreeOid } = await prepareReview(root, featureDir);

  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 6, codeTreeOid, checkedScope: ['src/core.ts'], adrChecks: [], findings: [], coverage: { units: [] },
  }));
  await assert.rejects(() => sealReview(root, featureDir, { nonce: 'bad', host: 'tester' }), /NONCE_MISMATCH/);
  await assert.rejects(() => sealReview(root, featureDir, { nonce, host: 'tester' }), /SCHEMA6_FORBIDS_LEGACY_KEY/);

  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 6, codeTreeOid, checkedScope: ['src/core.ts'], adrChecks: ['ADR-0099: OK'], findings: [], optionalSuggestions: [],
  }));
  const sealed = await sealReview(root, featureDir, { nonce, host: 'tester' });
  assert.match(sealed.receiptLine, /^QA_REVIEW_RECEIPT:/);
  await assert.rejects(() => prepareReview(root, featureDir), /严格封顶 1 轮/);
});

test('ReviewShip-3: 拦截改注释假修复(P0-6)，完成定点微复核与防篡改人工裁决闭环', async (t) => {
  const root = await setupReviewRepo(t);
  const featureDir = path.join(root, '.scratch', 'tri-state');
  const state = await initFeatureState(root, featureDir, ['src']);
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：单测沙箱\n```bash\nnode -e "console.log(\'delivered\')"\n```\n');
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n > 10) return n * 3;\n  return n;\n}\n');
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  const { nonce, codeTreeOid } = await prepareReview(root, featureDir);

  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 6,
    codeTreeOid,
    checkedScope: ['src/core.ts'],
    adrChecks: [],
    findings: [
      { id: 'F1', severity: 'blocking', verificationMode: 'browser-probe', category: 'UI缺陷', path: 'src/core.ts', invariant: 'inv', evidence: 'ev' },
      { id: 'F2', severity: 'high-risk', verificationMode: 'targeted-micro-review', category: '语义缺陷', path: 'src/core.ts', invariant: 'inv2', evidence: 'ev2' },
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

  // 2) 真实改代码但仅跑普通 kind=check 命令 -> browser-probe 必须 FAILED（不可假绿），跑通 kind=browser 后才可继续微复核
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n >= 10) return n * 2;\n  return n;\n}\n');
  const oid2 = await computeCodeTreeOid(root, state.scopes);
  await runCommandCached(root, featureDir, state, { label: 'unit-only', kind: 'check', argv: [process.execPath, '-e', 'console.log("check-ok")'], codeTreeOid: oid2 });
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });

  const checkOnlyShip = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(checkOnlyShip.fixVerifications[0].status, 'FAILED', '仅有 kind=check 日志不得放行 browser-probe');

  await runCommandCached(root, featureDir, state, { label: 'browser-e2e', kind: 'browser', argv: [process.execPath, '-e', 'console.log("PASS F1: ok")'], codeTreeOid: oid2 });
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  const stepMicro = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(stepMicro.status, 'NEEDS_MICRO_REVIEW');
  assert.equal(stepMicro.microPending.length, 1);
  assert.equal(stepMicro.microPending[0].id, 'F2');

  // 3) 封存微复核为 unresolved -> ship 产出 NEEDS_HUMAN_DECISION -> 人类裁决升为 READY + 防篡改验签
  await sealMicroReview(root, featureDir, {
    id: 'F2',
    nonce: stepMicro.microPending[0].nonce,
    host: 'micro-reviewer',
    verdict: 'unresolved',
    reason: '需产品确认 >=10 边界',
  });
  const pendingHuman = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(pendingHuman.status, 'NEEDS_HUMAN_DECISION');
  assert.equal(verifyReceiptIntegrity(pendingHuman.receipt), true);

  const finalReceipt = await recordHumanDecision(featureDir, { id: 'F2', decision: 'accept', reason: '按 >=10 上线' });
  assert.equal(finalReceipt.verdict, 'READY');
  assert.equal(verifyReceiptIntegrity(finalReceipt), true);

  // 篡改后验签必须失败
  const tampered = { ...finalReceipt, verdict: 'BLOCKED' };
  assert.equal(verifyReceiptIntegrity(tampered), false);
});

test('ReviewShip-4(P0-1 & P1-6): 拦截伪造凭据、非法 ID 与同名后缀 hunk 误匹配', async (t) => {
  const root = await setupReviewRepo(t);
  const featureDir = path.join(root, '.scratch', 'forge-guard');
  const state = await initFeatureState(root, featureDir, ['src']);
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：单测沙箱\n```bash\nnode -e "console.log(1)"\n```\n');
  await fs.writeFile(path.join(root, 'src/core.ts.bak'), 'export const bak = 1;\n');
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n > 10) return n * 3;\n  return n;\n}\n');
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });

  // 1) 未走 qa review --seal 直接伪造 review.source.json -> 必须抛出 REVIEW_NOT_SEALED
  const oid1 = await computeCodeTreeOid(root, state.scopes);
  const forgedReview = JSON.stringify({
    schemaVersion: 6,
    codeTreeOid: oid1,
    checkedScope: ['src/core.ts'],
    adrChecks: [],
    findings: [{ id: 'F1', severity: 'high-risk', verificationMode: 'targeted-micro-review', category: '语义', path: 'src/core.ts', invariant: 'inv', evidence: 'ev' }],
  });
  await fs.writeFile(path.join(featureDir, 'review.json'), forgedReview);
  await fs.writeFile(path.join(featureDir, 'review.source.json'), JSON.stringify({ schemaVersion: 6, reviewSha256: sha256(forgedReview), codeTreeOid: oid1, nonce: 'forged' }));
  await assert.rejects(() => shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null }), /REVIEW_NOT_SEALED/);

  // 2) 非法 ID 路径穿越在 sealReview 阶段即拦截
  const { nonce, codeTreeOid } = await prepareReview(root, featureDir);
  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 6,
    codeTreeOid,
    checkedScope: ['src/core.ts'],
    adrChecks: [],
    findings: [{ id: '../evil', severity: 'high-risk', verificationMode: 'targeted-micro-review', category: '语义', path: 'src/core.ts', invariant: 'inv', evidence: 'ev' }],
  }));
  await assert.rejects(() => sealReview(root, featureDir, { nonce, host: 'reviewer' }), /FINDING_INVALID/);

  // 3) 合法封存后，同在 diff 中的 src/core.ts.bak 不得污染 src/core.ts 微复核任务单 hunk，且伪造微复核 .source.json 必被拦截
  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 6,
    codeTreeOid,
    checkedScope: ['src/core.ts'],
    adrChecks: [],
    findings: [{ id: 'F-HR', severity: 'high-risk', verificationMode: 'targeted-micro-review', category: '语义', path: 'src/core.ts', invariant: 'inv', evidence: 'ev' }],
  }));
  await sealReview(root, featureDir, { nonce, host: 'reviewer' });

  await fs.writeFile(path.join(root, 'src/core.ts.bak'), 'export const bak = 999;\n');
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n >= 10) return n * 2;\n  return n;\n}\n');
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });

  const microStep = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(microStep.status, 'NEEDS_MICRO_REVIEW');
  const microPacket = await fs.readFile(path.join(featureDir, '_qa', 'micro-reviews', 'F-HR.md'), 'utf8');
  assert.match(microPacket, /b\/src\/core\.ts\n/);
  assert.doesNotMatch(microPacket, /bak = 999/);

  const oid2 = await computeCodeTreeOid(root, state.scopes);
  await fs.writeFile(path.join(featureDir, '_qa', 'micro-reviews', 'F-HR.source.json'), JSON.stringify({
    schemaVersion: 6, id: 'F-HR', nonce: 'fake-nonce', codeTreeOid: oid2, verdict: 'fixed', host: 'forged', reason: 'fake',
  }));
  await assert.rejects(() => shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null }), /MICRO_REVIEW_TAMPERED/);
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
    schemaVersion: 6,
    codeTreeOid,
    checkedScope: ['src/a.ts', 'src/b.ts'],
    adrChecks: [],
    findings: [
      { id: 'F-A-DEL', severity: 'blocking', verificationMode: 'mutation', category: '死代码', path: 'src/a.ts', invariant: '删 deadFn', evidence: 'dead' },
      { id: 'F-B-UNMUT', severity: 'blocking', verificationMode: 'mutation', category: '逻辑', path: 'src/b.ts', invariant: '修 fnB', evidence: 'bug' },
    ],
  }));
  await sealReview(root, featureDir, { nonce, host: 'reviewer' });

  // src/a.ts 纯删除 deadFn() 必须视作有效代码变更并通过 mutation；src/b.ts 无单测未变异不得借 src/a.ts 放行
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
    schemaVersion: 6,
    codeTreeOid,
    checkedScope: ['src/core.ts'],
    adrChecks: [],
    findings: [{ id: 'F-HR', severity: 'high-risk', verificationMode: 'targeted-micro-review', category: '边界', path: 'src/core.ts', invariant: 'inv', evidence: 'ev' }],
  }));
  await sealReview(root, featureDir, { nonce, host: 'reviewer' });

  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n >= 10) return n * 2;\n  return n;\n}\n');
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  const micro = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  await sealMicroReview(root, featureDir, { id: 'F-HR', nonce: micro.microPending[0].nonce, host: 'micro', verdict: 'unresolved', reason: '需人确认' });

  // 1) 缺失 spec.md / 空交付命令 / 缺构建且无豁免均须阻断
  await assert.rejects(() => shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null }), /DELIVERY_SPEC_MISSING/);
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n');
  await assert.rejects(() => shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null }), /DELIVERY_COMMANDS_EMPTY/);
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n```bash\nnode -e "console.log(1)"\n```\n');
  await assert.rejects(() => shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null }), /DELIVERY_BUILD_REQUIRED/);

  // 2) 补齐有效构建豁免后放行至 NEEDS_HUMAN_DECISION
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：沙箱单测无编译产物\n```bash\nnode -e "console.log(1)"\n```\n');
  const waiting = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(waiting.status, 'NEEDS_HUMAN_DECISION');

  // 3) 非法 decision / 未知 id 均拦截，--decision reject 必须判 BLOCKED
  await assert.rejects(() => recordHumanDecision(featureDir, { id: 'F-HR', decision: 'bogus', reason: 'r' }), /INVALID_HUMAN_DECISION/);
  await assert.rejects(() => recordHumanDecision(featureDir, { id: 'NO-SUCH', decision: 'accept', reason: 'r' }), /UNKNOWN_UNRESOLVED_ID/);
  const rejected = await recordHumanDecision(featureDir, { id: 'F-HR', decision: 'reject', reason: '风险过高禁止合入' });
  assert.equal(rejected.verdict, 'BLOCKED');
});

test('ReviewShip-7: 禁覆写 dispatchedAt、禁封存重绑树(MICRO_TREE_DRIFTED)、6A 探针 ID 绑定与历史回执归档', async (t) => {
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
    schemaVersion: 6,
    codeTreeOid: rev1.codeTreeOid,
    checkedScope: ['src/core.ts'],
    adrChecks: [],
    findings: [
      { id: 'F1', severity: 'blocking', verificationMode: 'browser-probe', category: 'UI', path: 'src/core.ts', invariant: 'inv', evidence: 'ev' },
      { id: 'F2', severity: 'high-risk', verificationMode: 'targeted-micro-review', category: '边界', path: 'src/core.ts', invariant: 'inv2', evidence: 'ev2' },
    ],
  }));
  await sealReview(root, featureDir, { nonce: rev1.nonce, host: 'reviewer' });

  // 1) 修复并仅跑泛化无 F1 标识的浏览器探针 -> 6A 必须判 FAILED (BROWSER_PROBE_FINDING_UNBOUND)
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n >= 10) return n * 2;\n  return n;\n}\n');
  const oid2 = await computeCodeTreeOid(root, state.scopes);
  await runCommandCached(root, featureDir, state, { label: 'browser-generic', kind: 'browser', argv: [process.execPath, '-e', 'console.log("PASS unrelated-only")'], codeTreeOid: oid2 });
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  const microPending1 = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(microPending1.status, 'NEEDS_MICRO_REVIEW');
  assert.equal(microPending1.fixVerifications[0].status, 'FAILED');
  assert.match(microPending1.fixVerifications[0].detail, /BROWSER_PROBE_FINDING_UNBOUND/);

  // 2) 签发 F2 微复核后改代码使树漂移 -> sealMicroReview 必须抛 MICRO_TREE_DRIFTED
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n >= 10) return n * 2 + 1;\n  return n;\n}\n');
  await assert.rejects(
    () => sealMicroReview(root, featureDir, { id: 'F2', nonce: microPending1.microPending[0].nonce, host: 'micro', verdict: 'fixed', reason: 'ok' }),
    /MICRO_TREE_DRIFTED/,
  );

  // 3) 补齐带 F1 标识的通过探针与未漂移微复核，交付后验证新树 ship 会归档旧 ship-receipt
  const oid3 = await computeCodeTreeOid(root, state.scopes);
  await runCommandCached(root, featureDir, state, { label: 'browser-f1', kind: 'browser', argv: [process.execPath, '-e', 'console.log("PASS F1: elementFromPoint ok")'], codeTreeOid: oid3 });
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  const microPending2 = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  await sealMicroReview(root, featureDir, { id: 'F2', nonce: microPending2.microPending[0].nonce, host: 'micro', verdict: 'fixed', reason: 'ok' });
  const ship1 = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(ship1.status, 'READY');

  // 再改并重 ship（F2 若因影响域未变或重跑）验证旧 receipt 被归档
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n >= 10) return n * 2 + 2;\n  return n;\n}\n');
  const oid4 = await computeCodeTreeOid(root, state.scopes);
  await runCommandCached(root, featureDir, state, { label: 'browser-f1', kind: 'browser', argv: [process.execPath, '-e', 'console.log("PASS F1: elementFromPoint ok")'], codeTreeOid: oid4 });
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  const microPending3 = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  await sealMicroReview(root, featureDir, { id: 'F2', nonce: microPending3.microPending[0].nonce, host: 'micro', verdict: 'fixed', reason: 'ok2' });
  const ship2 = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(ship2.status, 'READY');
  const archived = JSON.parse(await fs.readFile(path.join(featureDir, `_qa/ship-receipt-${oid3.slice(0, 8)}.json`), 'utf8'));
  assert.equal(archived.finalCodeTreeOid, oid3);
});

test('ReviewShip-8: 跨阶段同 OID 复用检查证据、2B 自动非运行时免构建与 qa-rules NEXT_DIST_DIR 注入', async (t) => {
  const { loadProjectRules } = await import('../qa/falsify.mjs');
  const repoPlugin = await loadProjectRules(path.resolve('.'));
  assert.deepEqual(repoPlugin.deliveryEnv({ command: 'pnpm build' }), { NEXT_DIST_DIR: '.next-qa-build' });
  assert.deepEqual(repoPlugin.deliveryEnv({ command: 'pnpm turbo build --filter=@repo/web' }), { NEXT_DIST_DIR: '.next-qa-build' });
  assert.deepEqual(repoPlugin.deliveryEnv({ command: 'pnpm lint' }), {});
  assert.equal(repoPlugin.isNonRuntimeFile('tooling/scripts/qa/cli.mjs'), true);
  assert.equal(repoPlugin.isNonRuntimeFile('apps/web/src/app/page.tsx'), false);

  // 0) beforeDelivery 必须在隔离构建修改 tsconfig.json / next-env.d.ts 后原地恢复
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

  // 1) 同 OID 跨阶段复用 check 命令，不重复执行
  const root = await setupReviewRepo(t);
  const featureDir = path.join(root, '.scratch', 'reuse-2b');
  const state = await initFeatureState(root, featureDir, ['src', 'docs']);
  const counterFile = path.join(root, 'count.txt');
  const cmdScript = `node -e "const fs=require('fs');fs.appendFileSync('${counterFile.replaceAll('\\', '\\\\')}','1')"`;
  await fs.writeFile(path.join(featureDir, 'spec.md'), `# Spec\n## 交付命令\n\`\`\`bash\n${cmdScript}\n\`\`\`\n`);

  // 仅修改 docs/readme.md（纯文档非运行时改动），不提供构建步骤也不写构建豁免
  await fs.writeFile(path.join(root, 'docs/readme.md'), '# Doc only\n');
  const oidDoc = await computeCodeTreeOid(root, state.scopes);
  await runCommandCached(root, featureDir, state, {
    label: 'typecheck',
    kind: 'check',
    argv: ['sh', '-lc', cmdScript],
    codeTreeOid: oidDoc,
  });
  const mockPlugin = { deliveryEnv: repoPlugin.deliveryEnv, isNonRuntimeFile: repoPlugin.isNonRuntimeFile };
  await runCheck(root, featureDir, state, { plugin: mockPlugin, skipMutation: true });
  const { nonce } = await prepareReview(root, featureDir);
  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 6, codeTreeOid: oidDoc, checkedScope: ['docs/readme.md'], adrChecks: [], findings: [],
  }));
  await sealReview(root, featureDir, { nonce, host: 'reviewer' });

  const shipDoc = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: mockPlugin });
  assert.equal(shipDoc.status, 'READY');
  assert.equal(shipDoc.receipt.buildExemption, 'AUTO_NON_RUNTIME_ONLY');
  assert.equal(shipDoc.receipt.deliveries[0].reusedFromCheck, true, '同 OID 下已通过的交付命令必须跨阶段复用');
  assert.equal((await fs.readFile(counterFile, 'utf8')).length, 1, '复用命令不得二次执行');

  // 2) 若触及生产源码 src/core.ts 且无构建步骤，仍必须强阻断 DELIVERY_BUILD_REQUIRED
  const featureRuntime = path.join(root, '.scratch', 'runtime-2b');
  const stateRt = await initFeatureState(root, featureRuntime, ['src']);
  await fs.writeFile(path.join(featureRuntime, 'spec.md'), '# Spec\n## 交付命令\n```bash\nnode -e "console.log(1)"\n```\n');
  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n > 10) return n * 9;\n  return n;\n}\n');
  await runCheck(root, featureRuntime, stateRt, { plugin: null, skipMutation: true });
  const revRt = await prepareReview(root, featureRuntime);
  await fs.writeFile(path.join(featureRuntime, 'review.json'), JSON.stringify({
    schemaVersion: 6, codeTreeOid: revRt.codeTreeOid, checkedScope: ['src/core.ts'], adrChecks: [], findings: [],
  }));
  await sealReview(root, featureRuntime, { nonce: revRt.nonce, host: 'reviewer' });
  await assert.rejects(() => shipFeature(root, featureRuntime, { skipEnvProbe: true, plugin: mockPlugin }), /DELIVERY_BUILD_REQUIRED/);
});

test('ReviewShip-9: Co-Mutator 兄弟符号切片、1C 非生产逻辑免审而生产强拦、4B 微复核影响域增量复用', async (t) => {
  const root = await setupReviewRepo(t);
  await fs.writeFile(path.join(root, 'src/unrelated.ts'), 'export function uHelper() {\n  const val = 1;\n  return val;\n}\n');
  await fs.writeFile(path.join(root, 'src/consumer.ts'), 'import { calc } from "./core.ts";\nexport function run() {\n  return calc(1);\n}\n');
  const padding = Array.from({ length: 28 }, (_, i) => `const pad${i} = ${i};`).join('\n');
  await fs.writeFile(path.join(root, 'src/panel.tsx'), [
    'import { useState } from "react";',
    'export function unrelatedBigHelper() {',
    padding,
    '  return pad0;',
    '}',
    'export function Panel() {',
    '  const [items, setItems] = useState<string[]>([]);',
    '  const [stats, setStats] = useState<Record<string, number> | undefined>(undefined);',
    '  const loadItems = () => {',
    '    setItems(["a"]);',
    '  };',
    padding,
    '  const handleCreated = (item: string) => {',
    '    setItems((prev) => [item, ...prev]);',
    '  };',
    '  return { loadItems, handleCreated, items, stats };',
    '}',
  ].join('\n'));
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'add panel and consumer']);

  // 1) 1C：纯样式/测试/文档改动未跑 review 直接 ship 放行
  const fNonProd = path.join(root, '.scratch', 'non-prod-1c');
  const stNonProd = await initFeatureState(root, fNonProd, ['src']);
  await fs.writeFile(path.join(fNonProd, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：纯样式\n```bash\nnode -e "console.log(1)"\n```\n');
  await fs.writeFile(path.join(root, 'src/theme.css'), '.a { color: red; }\n');
  await runCheck(root, fNonProd, stNonProd, { plugin: null, skipMutation: true });
  const shipNonProd = await shipFeature(root, fNonProd, { skipEnvProbe: true, plugin: null });
  assert.equal(shipNonProd.status, 'READY');
  assert.equal(shipNonProd.receipt.reviewMode, 'skipped-non-production-logic');
  await fs.rm(path.join(root, 'src/theme.css'), { force: true });

  // 2) Co-Mutator 兄弟切片：仅改 loadItems 增加 setStats，未改远处的 handleCreated 必须被收入切片，而 unrelatedBigHelper 不应全文贴入
  const featureDir = path.join(root, '.scratch', 'co-mutator-4b');
  const state = await initFeatureState(root, featureDir, ['src']);
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：沙箱\n```bash\nnode -e "console.log(1)"\n```\n');
  const panelSrc = (await fs.readFile(path.join(root, 'src/panel.tsx'), 'utf8')).replace(
    '    setItems(["a"]);',
    '    setItems(["a"]);\n    setStats({ a: 1 });',
  );
  await fs.writeFile(path.join(root, 'src/panel.tsx'), panelSrc);
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });

  // 触及生产源码却未封存 review 时，1C 必须强拦 REVIEW_NOT_SEALED
  await assert.rejects(() => shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null }), /REVIEW_NOT_SEALED/);

  const { nonce, codeTreeOid } = await prepareReview(root, featureDir);
  const pkgMd = await fs.readFile(path.join(featureDir, '_qa', 'review-package.md'), 'utf8');
  assert.match(pkgMd, /handleCreated/, '共享 useState(items) 的未改动兄弟处理器 handleCreated 必须进入 Co-Mutator 切片');
  assert.doesNotMatch(pkgMd, /unrelatedBigHelper/, '无关未改函数不得重复内联');
  assert.match(pkgMd, /工具调用上限/, '审查包必须含过程契约');

  // 3) 4B 影响域增量复用：封存针对 src/core.ts 的微复核后，改无关 src/unrelated.ts 复用；改直接消费者 src/consumer.ts 则重派
  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 6,
    codeTreeOid,
    checkedScope: ['src/core.ts'],
    adrChecks: [],
    findings: [{ id: 'HR-4B', severity: 'high-risk', verificationMode: 'targeted-micro-review', category: '边界', path: 'src/core.ts', invariant: 'inv', evidence: 'ev' }],
  }));
  await sealReview(root, featureDir, { nonce, host: 'reviewer' });

  await fs.writeFile(path.join(root, 'src/core.ts'), 'export function calc(n: number) {\n  if (n >= 10) return n * 2;\n  return n;\n}\n');
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  const step1 = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  await sealMicroReview(root, featureDir, { id: 'HR-4B', nonce: step1.microPending[0].nonce, host: 'micro', verdict: 'fixed', reason: '已修' });

  // 改无关文件 src/unrelated.ts -> 必须复用已封存 fixed 直接 READY
  await fs.writeFile(path.join(root, 'src/unrelated.ts'), 'export function uHelper() {\n  const val = 2;\n  return val;\n}\n');
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  const reusedShip = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(reusedShip.status, 'READY', '无关文件变动不应触发重复微复核');
  assert.match(reusedShip.receipt.fixVerifications[0].detail, /影响域未受后续改动触及/);

  // 改直接消费者 src/consumer.ts -> 影响域受触及，必须失效重派 NEEDS_MICRO_REVIEW
  await fs.writeFile(path.join(root, 'src/consumer.ts'), 'import { calc } from "./core.ts";\nexport function run() {\n  return calc(99);\n}\n');
  await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  const invalidatedShip = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(invalidatedShip.status, 'NEEDS_MICRO_REVIEW', '直接依赖变动必须使既有微复核失效重派');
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
  const chk = await runCheck(root, featureDir, state, { plugin, skipMutation: true });
  assert.equal(chk.passed, true);
  assert.deepEqual(Object.keys(chk.relatedFileHashes), ['src/core.test.ts'], '关联测试摘要必须落盘供 ship 复核');

  const { nonce, codeTreeOid } = await prepareReview(root, featureDir);
  await fs.writeFile(path.join(featureDir, 'review.json'), JSON.stringify({
    schemaVersion: 6, codeTreeOid, checkedScope: ['src/core.ts'], adrChecks: [], findings: [],
  }));
  await sealReview(root, featureDir, { nonce, host: 'reviewer' });
  const ok = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(ok.status, 'READY', '关联文件未变时不得误阻断');

  // 交付前把作用域外关联测试改弱（codeTreeOid 不变，3D 脏文件门禁也看不见）
  await fs.writeFile(path.join(root, 'src/core.test.ts'), 'import assert from "node:assert/strict";\nimport { calc } from "./core.ts";\nassert.equal(calc(11), 999);\n');
  await assert.rejects(
    () => shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null }),
    /SHIP_BLOCKED_STALE_CHECK/,
  );
});

test('ReviewShip-11(B3): 作用域外生产改动必须击穿 1C 免审并强拦 REVIEW_NOT_SEALED', async (t) => {
  const root = await setupReviewRepo(t);
  await fs.writeFile(path.join(root, 'src/style.test.ts'), 'import assert from "node:assert/strict";\nassert.equal(1, 1);\n');
  await fs.writeFile(path.join(root, 'src/billing.ts'), 'export function charge(n: number) {\n  return n;\n}\n');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'add style test and billing']);

  const featureDir = path.join(root, '.scratch', 'non-prod-guard');
  const state = await initFeatureState(root, featureDir, ['src/style.test.ts']);
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：纯测试\n```bash\nnode -e "console.log(1)"\n```\n');
  // in-scope：只改测试
  await fs.writeFile(path.join(root, 'src/style.test.ts'), 'import assert from "node:assert/strict";\nassert.equal(1, 1);\nassert.equal(2, 2);\n');
  const chk = await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  assert.equal(chk.passed, true);
  const okShip = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null });
  assert.equal(okShip.status, 'READY', '纯测试改动且作用域外无生产改动时 1C 免审仍应放行');
  assert.equal(okShip.receipt.reviewMode, 'skipped-non-production-logic');

  // 作用域外生产改动（未被 in-scope 测试 import、未出现在 spec.md）
  await fs.writeFile(path.join(root, 'src/billing.ts'), 'export function charge(n: number) {\n  return n * 1000;\n}\n');
  const chk2 = await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  assert.equal(chk2.passed, true, '3D 判定为无关并发改动，不阻断 check');
  assert.equal(chk2.unrelatedDirtyOutsideScope.includes('src/billing.ts'), true);
  await assert.rejects(
    () => shipFeature(root, featureDir, { skipEnvProbe: true, plugin: null }),
    /REVIEW_NOT_SEALED/,
  );
});

test('ReviewShip-12(B2 残留): qa check 之后新增作用域外关联测试必须 SHIP_BLOCKED_STALE_CHECK', async (t) => {
  const root = await setupReviewRepo(t);
  const featureDir = path.join(root, '.scratch', 'added-related');
  const state = await initFeatureState(root, featureDir, ['src/core.ts']);
  await fs.writeFile(path.join(featureDir, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：沙箱\n```bash\nnode -e "console.log(1)"\n```\n');
  // resolveTests 直接扫盘，新增的 core 家族测试会被自动纳入，与真实 qa-rules.mjs 口径一致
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
    schemaVersion: 6, codeTreeOid, checkedScope: ['src/core.ts'], adrChecks: [], findings: [],
  }));
  await sealReview(root, featureDir, { nonce, host: 'reviewer' });
  const ok = await shipFeature(root, featureDir, { skipEnvProbe: true, plugin });
  assert.equal(ok.status, 'READY', '关联文件未变时不得误阻断');

  // 交付前新增一个同样覆盖 core.ts 的作用域外测试并提交：codeTreeOid 不变、已记录摘要不含它、且非脏文件
  await fs.writeFile(path.join(root, 'src/core.extra.test.ts'), 'import assert from "node:assert/strict";\nimport { calc } from "./core.ts";\nassert.equal(calc(11), 33);\n');
  runGit(root, ['add', 'src/core.extra.test.ts']);
  runGit(root, ['commit', '-m', 'add extra related test']);
  await assert.rejects(
    () => shipFeature(root, featureDir, { skipEnvProbe: true, plugin }),
    /SHIP_BLOCKED_STALE_CHECK/,
  );
});

test('ReviewShip-13(O2): 微复核影响域遇到已删除关联文件必须拒绝复用', async (t) => {
  const root = await setupReviewRepo(t);
  await fs.writeFile(path.join(root, 'src/target.ts'), 'export const A = 1;\n');
  await fs.writeFile(path.join(root, 'src/other.ts'), 'export const B = 2;\n');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'add target and other']);
  const microOid = await computeCodeTreeOid(root, ['src']);

  await fs.rm(path.join(root, 'src/other.ts'));
  const finalOid = await computeCodeTreeOid(root, ['src']);
  assert.equal(await isMicroImpactUntouched(root, microOid, finalOid, 'src/target.ts'), false, '删除关联文件必须拒绝复用');

  const noChangeOid = await computeCodeTreeOid(root, ['src']);
  assert.equal(await isMicroImpactUntouched(root, finalOid, noChangeOid, 'src/target.ts'), true, '无有效变更时仍应允许复用');

  await fs.rm(path.join(root, 'src/target.ts'));
  const targetGoneOid = await computeCodeTreeOid(root, ['src']);
  assert.equal(await isMicroImpactUntouched(root, noChangeOid, targetGoneOid, 'src/target.ts'), false, '目标文件被删除必须拒绝复用');

  // 目标文件在两棵树里都不存在：变更集为空，只有目标读取守卫能拦下
  assert.equal(await isMicroImpactUntouched(root, microOid, microOid, 'src/ghost.ts'), false, '目标文件不存在时必须拒绝复用');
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
    schemaVersion: 6, codeTreeOid, checkedScope: ['src/calc.ts'], adrChecks: [],
    findings: [{ id: 'M1', severity: 'blocking', verificationMode: 'mutation', category: '边界', path: 'src/calc.ts', invariant: '>=10', evidence: 'ev' }],
  }));
  await sealReview(root, featureDir, { nonce, host: 'reviewer' });

  await fs.writeFile(path.join(root, 'src/calc.ts'), 'export function calc(n: number) {\n  if (n >= 10) return n * 3;\n  return n + 0;\n}\n');
  const chk2 = await runCheck(root, featureDir, state, { plugin });
  assert.equal(chk2.passed, true);
  assert.equal('src/fixture.ts' in chk2.relatedFileHashes, true, '2 跳测试依赖必须纳入 relatedFileHashes');

  // 改弱测试第 2 跳依赖 src/fixture.ts（跳过边界 10，不再击杀 >= -> >）并提交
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
