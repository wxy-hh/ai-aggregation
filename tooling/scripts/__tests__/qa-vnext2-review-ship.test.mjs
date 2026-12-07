import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { computeCodeTreeOid, initFeatureState, sha256 } from '../qa/core-git.mjs';
import { runCheck, runCommandCached } from '../qa/falsify.mjs';
import {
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

test('ReviewShip-1: 不截断 >100KB Code-only Diff、90KB 软预算大纲降级与 ADR 约束自动注入', async (t) => {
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
  assert.match(md, /src\/huge\.ts \[outline\]/, '超 90KB 文件应自动降级为结构大纲');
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

  await runCommandCached(root, featureDir, state, { label: 'browser-e2e', kind: 'browser', argv: [process.execPath, '-e', 'console.log("ok")'], codeTreeOid: oid2 });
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
