import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initFeatureState, readState } from '../qa/core-git.mjs';
import { computeCommandScriptSha, generateAstMutations, runCheck, runCommandCached } from '../qa/falsify.mjs';
import { findReusableCheckSlot, foldDiffContextLossless, prepareReview, recordHumanDecision, sealReview, shipFeature, verifyPostReviewScope, verifyProbeContract } from '../qa/review-once.mjs';

const require = createRequire(path.resolve('package.json'));
const ts = require('typescript');

function runGit(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

async function makeTempMonorepo(t, prefix) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  runGit(dir, ['init', '-b', 'main']);
  runGit(dir, ['config', 'user.email', 'qa@example.com']);
  runGit(dir, ['config', 'user.name', 'QA']);
  await fs.mkdir(path.join(dir, 'apps/web/src'), { recursive: true });
  await fs.mkdir(path.join(dir, 'packages/shared/src'), { recursive: true });
  await fs.mkdir(path.join(dir, 'packages/other/src'), { recursive: true });
  await fs.mkdir(path.join(dir, 'docs/prd'), { recursive: true });
  await fs.mkdir(path.join(dir, 'node_modules/@repo'), { recursive: true });
  await fs.symlink(path.join(dir, 'packages/shared'), path.join(dir, 'node_modules/@repo/shared'), 'dir');
  await fs.symlink(path.join(dir, 'packages/other'), path.join(dir, 'node_modules/@repo/other'), 'dir');
  await fs.mkdir(path.join(dir, '.scratch/demo/_qa/logs'), { recursive: true });
  await fs.writeFile(path.join(dir, 'packages/shared/src/index.ts'), 'export const gate = (a: number, b: number) => a === b;\n', 'utf8');
  await fs.writeFile(path.join(dir, 'packages/other/src/index.ts'), 'export const other = 1;\n', 'utf8');
  await fs.writeFile(path.join(dir, 'apps/web/src/a.ts'), 'import { gate } from "@repo/shared";\nexport function keep(x: number) { return gate(x, 1); }\n', 'utf8');
  await fs.writeFile(path.join(dir, 'apps/web/src/b.ts'), 'import { keep } from "./a";\nconsole.log(keep(1));\n', 'utf8');
  await fs.writeFile(path.join(dir, 'apps/web/src/unrelated.ts'), 'export const u = 1;\n', 'utf8');
  await fs.writeFile(path.join(dir, 'DESIGN.md'), '# Design\nline 1\n', 'utf8');
  await fs.writeFile(path.join(dir, 'docs/prd/06-prd.md'), '# PRD\n', 'utf8');
  await fs.writeFile(path.join(dir, '.scratch/demo/spec.md'), '# Spec\n## 交付命令\n```bash\necho ok\n```\n构建豁免：测试\n', 'utf8');
  runGit(dir, ['add', 'apps', 'packages', 'DESIGN.md', 'docs']);
  runGit(dir, ['commit', '-m', 'init']);
  return dir;
}

test('vNext3-Union-1(Neon FO-1): init --accept-dirty 后新建文件 --add 保留 diff 并拦截 CREDENTIAL_LEAK', async (t) => {
  const dir = await makeTempMonorepo(t, 'qa-u-fo1-');
  const fd = path.join(dir, '.scratch/demo');
  await fs.writeFile(path.join(dir, 'apps/web/src/a.ts'), 'import { gate } from "@repo/shared";\nexport function keep(x: number) { return gate(x, 2); }\n', 'utf8');
  await initFeatureState(dir, fd, ['apps/web/src/a.ts', 'apps/web/src/b.ts'], { acceptDirty: true });
  await fs.writeFile(path.join(dir, 'apps/web/src/feishu-digest.ts'), 'const apiKey = "sk-live-RealSecretToken1234567890";\nexport function d(ok: boolean) { return ok === true ? apiKey : ""; }\n', 'utf8');
  const st = await initFeatureState(dir, fd, ['apps/web/src/feishu-digest.ts'], { add: true });
  const chk = await runCheck(dir, fd, st, { plugin: null, skipMutation: true });
  assert.equal(chk.passed, false);
  assert.equal(chk.astFindings.some((e) => e.code === 'CREDENTIAL_LEAK' && e.file === 'apps/web/src/feishu-digest.ts'), true);
});

test('vNext3-Union-2(Neon FO-2 + 双树): 0-finding 后偷改生产拦截；改 DESIGN.md 放行且 runtimeDepsOid 零漂移', async (t) => {
  const dir = await makeTempMonorepo(t, 'qa-u-fo2-');
  const fd = path.join(dir, '.scratch/demo');
  await initFeatureState(dir, fd, ['apps/web/src/a.ts', 'apps/web/src/b.ts', 'DESIGN.md']);
  await fs.writeFile(path.join(dir, 'apps/web/src/a.ts'), 'import { gate } from "@repo/shared";\nexport function keep(x: number) { return gate(x, 3); }\n', 'utf8');
  let st = await readState(fd);
  const chk1 = await runCheck(dir, fd, st, { plugin: null, skipMutation: true });
  assert.equal(chk1.passed, true);
  const pkg = await prepareReview(dir, fd, { plugin: null });
  await fs.writeFile(path.join(fd, 'review.json'), JSON.stringify({ schemaVersion: 7, codeTreeOid: pkg.codeTreeOid, checkedScope: ['apps/web/src/a.ts'], adrChecks: [], findings: [] }), 'utf8');
  await sealReview(dir, fd, { nonce: pkg.nonce, host: 'test' });

  await fs.writeFile(path.join(dir, 'apps/web/src/a.ts'), 'import { gate } from "@repo/shared";\nexport function keep(x: number) { return gate(x, 999); }\n', 'utf8');
  st = await readState(fd);
  await runCheck(dir, fd, st, { plugin: null, skipMutation: true });
  await assert.rejects(() => shipFeature(dir, fd, { skipEnvProbe: true, plugin: null }), /POST_REVIEW_UNREVIEWED_CODE/);

  await fs.writeFile(path.join(dir, 'apps/web/src/a.ts'), 'import { gate } from "@repo/shared";\nexport function keep(x: number) { return gate(x, 3); }\n', 'utf8');
  await fs.writeFile(path.join(dir, 'DESIGN.md'), '# Design\nline 1 revised\n', 'utf8');
  st = await readState(fd);
  const chkDoc = await runCheck(dir, fd, st, { plugin: null, skipMutation: true });
  assert.equal(chkDoc.runtimeDepsOid, chk1.runtimeDepsOid, '修改 DESIGN.md 不得改变 runtimeDepsOid');
  const shipDoc = await shipFeature(dir, fd, { skipEnvProbe: true, plugin: null });
  assert.equal(shipDoc.status, 'READY');
  assert.equal(shipDoc.receipt.sequence, 1);
});

test('vNext3-Union-3(Neon FO-3/FO-6 + Q1-A): 全文件豁免升级人工签章，JSX 属性零误变异', async (t) => {
  const srcIgnore = [
    'export function buildInput(agent: boolean, ctx: any) {',
    '  if (!agent || !ctx) return undefined; // qa-mutate-ignore: 防御校验',
    '  if (ctx.workspaceOpen !== true) return undefined; // qa-mutate-ignore: 防御校验',
    '  return { ok: true };',
    '}',
  ].join('\n');
  const r3 = generateAstMutations(ts, 'src/handler.ts', srcIgnore, new Set([2, 3]));
  assert.equal(r3.mutants.length, 0);
  assert.equal(r3.suppressions.length, 2);
  assert.equal(r3.statusTag, 'MUTATION_SUPPRESSED(2)');

  const srcJsx = 'export function Card({ show, a, b }: { show: boolean; a: number; b?: number }) { const x = (b ?? 0) > a && show === true; return x ? <i aria-hidden="true" /> : null; }\n';
  const r6 = generateAstMutations(ts, 'src/card.tsx', srcJsx, new Set([1]));
  assert.equal(r6.mutants.some((m) => m.from.trim() === '>'), true, '应支持 > 算子变异');
  assert.equal(r6.mutants.some((m) => m.from.trim() === '??'), true, '应支持 ?? 算子变异');
  assert.equal(r6.mutants.some((m) => m.from.trim() === '==='), true, '同行多个不同算子应各自生成变异体');
  assert.equal(r6.mutants.every((m) => !m.mutated.includes('aria-hidden="false"')), true, 'JSX 属性布尔值绝不得误变异');

  const dir = await makeTempMonorepo(t, 'qa-u-q1a-');
  const fd = path.join(dir, '.scratch/demo');
  await fs.writeFile(path.join(dir, 'apps/web/src/a.test.ts'), 'import { keep } from "./a"; if (!keep(1)) throw new Error("fail");\n', 'utf8');
  runGit(dir, ['add', 'apps/web/src/a.test.ts']);
  runGit(dir, ['commit', '-m', 'add a.test.ts']);
  await initFeatureState(dir, fd, ['apps/web/src/a.ts', 'apps/web/src/a.test.ts']);
  await fs.writeFile(path.join(dir, 'apps/web/src/a.ts'), 'import { gate } from "@repo/shared";\nexport function keep(x: number) { return x === 1 ? gate(x, 1) : false; } // qa-mutate-ignore: 仅做等值透传\n', 'utf8');
  const mockPlugin = {
    mutationConfig: {
      inScope: ['apps/web/src/'], workspacePackages: ['packages/'], packageRoot: 'apps/web',
      resolveTests: async () => ['apps/web/src/a.test.ts'],
      runner: async () => ({ exitCode: 1 }),
    },
  };
  let st = await readState(fd);
  const chk = await runCheck(dir, fd, st, { plugin: mockPlugin });
  assert.equal(chk.uncoveredUiFiles[0].code, 'MUTATION_SUPPRESSED(1)');
  const pkg = await prepareReview(dir, fd, { plugin: mockPlugin });
  await fs.writeFile(path.join(fd, 'review.json'), JSON.stringify({ schemaVersion: 7, codeTreeOid: pkg.codeTreeOid, checkedScope: ['apps/web/src/a.ts'], adrChecks: [], findings: [] }), 'utf8');
  await sealReview(dir, fd, { nonce: pkg.nonce, host: 'test' });
  const escalated = await shipFeature(dir, fd, { skipEnvProbe: true, plugin: mockPlugin });
  assert.equal(escalated.status, 'NEEDS_HUMAN_DECISION');
  assert.equal(escalated.receipt.unresolvedForHuman[0].id, 'SUPPRESS:apps/web/src/a.ts');
  const final = await recordHumanDecision(fd, { id: 'SUPPRESS:apps/web/src/a.ts', decision: 'accept', reason: '人工复核等价' });
  assert.equal(final.verdict, 'READY');
});

test('vNext3-Union-4(hy4 FO-1 + Neon FO-4 + 长日志防截断): 结构化探针与长日志头部 QA_PROBE 保留', async (t) => {
  const dir = await makeTempMonorepo(t, 'qa-u-hy4fo1-');
  const fd = path.join(dir, '.scratch/demo');
  await initFeatureState(dir, fd, ['apps/web/src/a.ts', 'apps/web/src/b.ts']);
  await fs.writeFile(path.join(dir, 'apps/web/src/a.ts'), 'import { gate } from "@repo/shared";\nexport function keep(x: number) { return gate(x, 4); }\n', 'utf8');
  let st = await readState(fd);
  const probeContract = {
    requiredKeys: ['navArtifactId', 'focusedArtifactId', 'workspaceExpanded', 'inConversationPool'],
    equals: { workspaceExpanded: true, inConversationPool: true },
    notEquals: { focusedArtifactId: ['test-artifact', ''] },
    sameAs: { navArtifactId: 'focusedArtifactId' },
  };

  // 1) 自由文本 PASS 拦截
  const badTextProbe = 'console.log("[TC01-3] PASS F2 {\\"artifactId\\":\\"test-artifact\\"}");';
  await runCheck(dir, fd, st, { plugin: null, skipMutation: true, runLabel: 'browser-e2e', kind: 'browser', runArgv: [process.execPath, '-e', badTextProbe] });
  st = await readState(fd);
  assert.equal(st.commands['browser-e2e'].latest.exitCode, 1);

  // 2) 字段假修复收窄拦截并早退不跑构建
  const narrowJson = JSON.stringify({ finding: 'F2', ok: true, observed: { note: 'fixed', focusedArtifactId: 'test-artifact' } });
  await runCheck(dir, fd, st, { plugin: null, skipMutation: true, freshBrowser: true, runLabel: 'browser-e2e', kind: 'browser', runArgv: [process.execPath, '-e', `console.log('QA_PROBE ' + '${narrowJson}')`] });
  const pkg = await prepareReview(dir, fd, { plugin: null });
  await fs.writeFile(path.join(fd, 'review.json'), JSON.stringify({
    schemaVersion: 7, codeTreeOid: pkg.codeTreeOid, checkedScope: ['apps/web/src/a.ts'], adrChecks: [],
    findings: [{ id: 'F2', severity: 'high-risk', verificationMode: 'browser-probe', path: '.scratch/demo/scripts/tc.mjs', invariant: '聚焦目标产物', evidence: 'ev', probeContract }],
  }), 'utf8');
  await sealReview(dir, fd, { nonce: pkg.nonce, host: 'test' });
  const shipBad = await shipFeature(dir, fd, { skipEnvProbe: true, plugin: null });
  assert.equal(shipBad.status, 'BLOCKED');
  assert.equal(shipBad.receipt.deliveries.length, 0, '失败早退不得浪费交付命令');

  // 3) 超过 120 行的长日志且 QA_PROBE 在头部时仍必须保留并 READY
  const goodJson = JSON.stringify({ finding: 'F2', ok: true, observed: { navArtifactId: 'art-1', focusedArtifactId: 'art-1', workspaceExpanded: true, inConversationPool: true } });
  const longScript = `console.log('QA_PROBE ' + '${goodJson}'); for (let i = 0; i < 120; i++) console.log('tail line ' + i);`;
  st = await readState(fd);
  await runCheck(dir, fd, st, { plugin: null, skipMutation: true, freshBrowser: true, runLabel: 'browser-e2e', kind: 'browser', runArgv: [process.execPath, '-e', longScript] });
  const shipOk = await shipFeature(dir, fd, { skipEnvProbe: true, plugin: null });
  assert.equal(shipOk.status, 'READY', '长日志头部 QA_PROBE 必须被完整保留而非截断丢失');
});

test('vNext3-Union-5(hy4 FO-2 + 3D 零误报): @repo/shared 篡改必拦，3D 无关并发脏文件 0 误杀', async (t) => {
  const dir = await makeTempMonorepo(t, 'qa-u-hy4fo2-');
  const fd = path.join(dir, '.scratch/demo');
  await initFeatureState(dir, fd, ['apps/web/src/a.ts', 'apps/web/src/b.ts']);
  await fs.writeFile(path.join(dir, 'apps/web/src/a.ts'), 'import { gate } from "@repo/shared";\nexport function keep(x: number) { return gate(x, 5); }\n', 'utf8');
  const st = await readState(fd);
  const chk1 = await runCheck(dir, fd, st, { plugin: null, skipMutation: true });
  assert.equal(chk1.passed, true);
  const pkg = await prepareReview(dir, fd, { plugin: null });
  await fs.writeFile(path.join(fd, 'review.json'), JSON.stringify({ schemaVersion: 7, codeTreeOid: pkg.codeTreeOid, checkedScope: ['apps/web/src/a.ts'], adrChecks: [], findings: [] }), 'utf8');
  await sealReview(dir, fd, { nonce: pkg.nonce, host: 'test' });

  await fs.writeFile(path.join(dir, 'docs/prd/06-prd.md'), '# PRD concurrent edit\n', 'utf8');
  await fs.writeFile(path.join(dir, 'apps/web/src/unrelated.ts'), 'export const u = 999;\n', 'utf8');
  await fs.writeFile(path.join(dir, 'packages/other/src/index.ts'), 'export const other = 999;\n', 'utf8');
  const ship3d = await shipFeature(dir, fd, { skipEnvProbe: true, plugin: null });
  assert.equal(ship3d.status, 'READY', '3D 无关并发脏文件不得误杀 ship');

  await fs.writeFile(path.join(dir, 'packages/shared/src/index.ts'), 'export const gate = (a: number, b: number) => a !== b;\n', 'utf8');
  await assert.rejects(() => shipFeature(dir, fd, { skipEnvProbe: true, plugin: null }), /SHIP_BLOCKED_STALE_CHECK/);
});

test('vNext3-Union-6(Neon FO-5 + 混改隔离 + 失败签名去重 + 无损折叠): 复合工程守卫全绿', async (t) => {
  const dir = await makeTempMonorepo(t, 'qa-u-fo5-');
  await fs.writeFile(path.join(dir, 'apps/web/src/a.test.tsx'), 'test("1",()=>{});\n', 'utf8');
  const argv = ['sh', '-c', 'vitest run --root apps/web src/a.test.tsx'];
  const s1 = await computeCommandScriptSha(dir, argv);
  assert.notEqual(s1, 'unresolved');
  assert.notEqual(s1, 'none');
  await fs.writeFile(path.join(dir, 'apps/web/src/a.test.tsx'), 'test("2",()=>{});\n', 'utf8');
  const s2 = await computeCommandScriptSha(dir, argv);
  assert.notEqual(s1, s2);

  // 引擎与业务混改拦截及 --allow-engine-mix 放行
  await fs.mkdir(path.join(dir, 'tooling/scripts/qa'), { recursive: true });
  await fs.writeFile(path.join(dir, 'tooling/scripts/qa/review-once.mjs'), '// v1\n', 'utf8');
  runGit(dir, ['add', 'tooling']);
  runGit(dir, ['commit', '-m', 'add qa']);
  const fd = path.join(dir, '.scratch/demo');
  await initFeatureState(dir, fd, ['apps/web/src/a.ts', 'tooling/scripts/qa/review-once.mjs']);
  await fs.writeFile(path.join(dir, 'apps/web/src/a.ts'), 'import { gate } from "@repo/shared";\nexport function keep(x: number) { return gate(x, 99); }\n', 'utf8');
  await fs.writeFile(path.join(dir, 'tooling/scripts/qa/review-once.mjs'), '// v2\n', 'utf8');
  const st = await readState(fd);
  await assert.rejects(() => runCheck(dir, fd, st, { plugin: null, skipMutation: true }), /ENGINE_FEATURE_MIXED_COMMIT/);
  const allowed = await runCheck(dir, fd, st, { plugin: null, skipMutation: true, allowEngineMix: true });
  assert.equal(allowed.passed, true);

  // 同 OID 失败签名去重
  const oid = allowed.codeTreeOid;
  const failCmd = [process.execPath, '-e', 'console.error("FAIL: boom"); process.exit(1)'];
  const f1 = await runCommandCached(dir, fd, st, { label: 'dedup', kind: 'check', argv: failCmd, codeTreeOid: oid });
  assert.equal(f1.cacheHit, false);
  const f2 = await runCommandCached(dir, fd, st, { label: 'dedup', kind: 'check', argv: failCmd, codeTreeOid: oid });
  assert.equal(f2.cacheHit, true);
  assert.equal(f2.dedupedFail, true);

  // 无损上下文折叠保留全部变更行
  const rawDiff = ['--- a/x.ts', '+++ b/x.ts', '@@ -1,6 +1,6 @@', ' ctx1', ' ctx2', ' ctx3', '-old', '+new', ' ctx4', ' ctx5', ' ctx6'].join('\n');
  const folded = foldDiffContextLossless(rawDiff, 1);
  assert.match(folded, /-old\n\+new/);
  assert.match(folded, /\[…2 行未变上下文省略…\]/);
});

test('vNext3-Union-7(hy4 审查全量回归): 契约强校验、动态 import、失败根因保留、范围口径与子集复用', async (t) => {
  // B-1：畸形 probeContract 与原型链键零容忍且绝不崩溃
  const goodLog = 'QA_PROBE {"finding":"F1","ok":true,"observed":{"x":5}}';
  const badContracts = [
    { requiredKeys: ['x'], range: { x: 5 } },
    { requiredKeys: ['x'], range: { x: [1] } },
    { requiredKeys: ['x'], range: { x: ['1', '10'] } },
    { requiredKeys: ['x'], range: { x: [10, 1] } },
    { requiredKeys: ['x'], notEquals: { x: 'bad' } },
    { requiredKeys: ['constructor'] },
    { requiredKeys: ['x'], equals: { x: { a: 1 } } },
  ];
  for (const c of badContracts) {
    assert.equal(verifyProbeContract(goodLog, 'F1', c).ok, false);
  }

  // B-2：失败日志前期出现通过 QA_PROBE 时仍保留尾部真正 AssertionError 并锁死 failSignature
  const dir = await makeTempMonorepo(t, 'qa-u-hy4reg-');
  const fd = path.join(dir, '.scratch/demo');
  await initFeatureState(dir, fd, ['apps/web/src/a.ts', 'apps/web/src/b.ts']);
  await fs.writeFile(path.join(dir, 'apps/web/src/a.ts'), 'export async function dyn(n: number) { const m = await import(/* webpack */ "@repo/shared"); return n < 10 ? m.gate(n, 1) : false; }\n// import("@repo/other");\n', 'utf8');
  let st = await readState(fd);
  const failScript = path.join(dir, 'long-fail.mjs');
  await fs.writeFile(failScript, [
    'console.log(\'QA_PROBE {"finding":"F1","ok":true,"observed":{"x":1}}\');',
    'for (let i = 0; i < 260; i++) console.log("noise-" + i);',
    'console.log("AssertionError: REAL ROOT CAUSE mismatch");',
    'process.exit(1);',
  ].join('\n'), 'utf8');
  const failRes = await runCommandCached(dir, fd, st, { label: 'b2-fail', argv: [process.execPath, failScript], kind: 'check', codeTreeOid: 'x'.repeat(40) });
  const failLog = await fs.readFile(path.join(fd, failRes.log), 'utf8');
  assert.equal(failLog.includes('QA_PROBE '), true);
  assert.equal(failLog.includes('AssertionError: REAL ROOT CAUSE'), true);
  assert.match(failRes.failSignature, /AssertionError: REAL ROOT CAUSE/);

  // B-3 + H-1 + H-3：动态 import() 进入 runtimeDepsOid；CSS 被 Post-Review 范围守卫拦截；摘要列测试名
  const dir2 = await makeTempMonorepo(t, 'qa-u-hy4reg2-');
  await fs.writeFile(path.join(dir2, 'apps/web/src/a.test.ts'), 'console.log(1);\n', 'utf8');
  await fs.writeFile(path.join(dir2, 'apps/web/src/view.css'), '.a { color: red; }\n', 'utf8');
  runGit(dir2, ['add', 'apps']);
  runGit(dir2, ['commit', '-m', 'add test and css']);
  const fd2 = path.join(dir2, '.scratch/b3');
  await fs.mkdir(fd2, { recursive: true });
  await fs.writeFile(path.join(fd2, 'spec.md'), '# Spec\n## 交付命令\n构建豁免：测试\n```bash\necho ok\n```\n', 'utf8');
  await initFeatureState(dir2, fd2, ['apps/web/src/a.ts', 'apps/web/src/a.test.ts', 'apps/web/src/view.css']);
  await fs.writeFile(path.join(dir2, 'apps/web/src/a.ts'), 'export async function keep(x: number) { const m = await import(/* webpack */ "@repo/shared"); return x <= 10 ? m.gate(x, 2) : false; }\n// import("@repo/other");\n', 'utf8');
  await fs.writeFile(path.join(dir2, 'apps/web/src/a.test.ts'), 'import { keep } from "./a"; console.log(keep(1));\n', 'utf8');
  st = await readState(fd2);
  const chk = await runCheck(dir2, fd2, st, { plugin: null, skipMutation: true });
  assert.equal(chk.passed, true, `qa check 应全绿：${JSON.stringify(chk.astFindings)}`);
  assert.equal('packages/shared/src/index.ts' in chk.relatedFileHashes, true, '动态 import(@repo/shared) 必须进入跨包依赖追踪');
  assert.equal('packages/other/src/index.ts' in chk.relatedFileHashes, false, '注释里的 import 不得误纳入依赖');

  const pkg = await prepareReview(dir2, fd2, { plugin: null });
  const pkgMd = await fs.readFile(path.join(fd2, '_qa/review-package.md'), 'utf8');
  assert.match(pkgMd, /测试 1 个（apps\/web\/src\/a\.test\.ts）/);

  // 畸形契约在 sealReview 阶段立即拦截
  await fs.writeFile(path.join(fd2, 'review.json'), JSON.stringify({
    schemaVersion: 7, codeTreeOid: pkg.codeTreeOid, checkedScope: ['apps/web/src/a.ts'], adrChecks: [],
    findings: [{ id: 'F1', severity: 'blocking', verificationMode: 'browser-probe', path: 'apps/web/src/a.ts', invariant: 'inv', evidence: 'ev', probeContract: { requiredKeys: ['constructor'], range: { x: 5 } } }],
  }), 'utf8');
  await assert.rejects(() => sealReview(dir2, fd2, { nonce: pkg.nonce, host: 'test' }), /PROBE_CONTRACT_REQUIRED/);

  // 合法封存后：先验证 B-3（篡改 @repo/shared 必拦 SHIP_BLOCKED_STALE_CHECK），再验证 H-1（改 findings 外 CSS 必拦）
  await fs.writeFile(path.join(fd2, 'review.json'), JSON.stringify({
    schemaVersion: 7, codeTreeOid: pkg.codeTreeOid, checkedScope: ['apps/web/src/a.ts'], adrChecks: [],
    findings: [{ id: 'F1', severity: 'high-risk', verificationMode: 'human-verify', path: 'apps/web/src/a.ts', invariant: 'inv', evidence: 'ev' }],
  }), 'utf8');
  await sealReview(dir2, fd2, { nonce: pkg.nonce, host: 'test' });
  await fs.writeFile(path.join(dir2, 'packages/shared/src/index.ts'), 'export const gate = () => false;\n', 'utf8');
  await assert.rejects(() => shipFeature(dir2, fd2, { skipEnvProbe: true, plugin: null }), /SHIP_BLOCKED_STALE_CHECK/);

  await fs.writeFile(path.join(dir2, 'apps/web/src/view.css'), '.a { color: blue; }\n', 'utf8');
  const scopeGuard = await verifyPostReviewScope(dir2, { codeTreeOid: pkg.codeTreeOid, findings: [{ path: 'apps/web/src/a.ts' }] }, await (await import('../qa/core-git.mjs')).computeCodeTreeOid(dir2, st.scopes), null);
  assert.equal(scopeGuard.ok, false);
  assert.equal(scopeGuard.code, 'POST_REVIEW_UNREVIEWED_SCOPE');

  // H-2：带 --root 的 affected_tests 子集复用命中，跨包目录与 shell 串接符拒绝复用
  await fs.mkdir(path.join(fd2, '_qa/logs'), { recursive: true });
  await fs.writeFile(path.join(fd2, '_qa/logs/aff.log'), 'PASS\n', 'utf8');
  const oid = 'b'.repeat(40);
  const slotState = { commands: { affected_tests: { latest: { exitCode: 0, codeTreeOid: oid, log: '_qa/logs/aff.log', cmd: './apps/web/node_modules/.bin/vitest run --root apps/web src/a.test.ts src/b.test.ts' } } } };
  const hit = await findReusableCheckSlot(fd2, slotState, oid, 'pnpm vitest run --root apps/web src/a.test.ts');
  assert.equal(hit?.reusedFromCheck, true);
  assert.equal(await findReusableCheckSlot(fd2, slotState, oid, 'vitest run --root packages/other src/a.test.ts'), null);
  assert.equal(await findReusableCheckSlot(fd2, slotState, oid, 'vitest run --root apps/web src/a.test.ts && rm -rf /tmp/x'), null);
});

test('vNext3-Union-8(H-6 + H-4 策略收紧回归): --accept-dirty 真空升级人工签章，全仓引擎混改拦 CSS/测试/scope外且放行伴随文档', async (t) => {
  // 1) H-6：--accept-dirty 吸收未提交基线代码且后续无可审查代码 delta 时升级 NEEDS_HUMAN_DECISION
  const dir1 = await makeTempMonorepo(t, 'qa-u-h6a-');
  const fd1 = path.join(dir1, '.scratch/demo');
  await fs.writeFile(path.join(dir1, 'apps/web/src/a.ts'), 'import { gate } from "@repo/shared";\nexport function keep(x: number) { return gate(x, 88); }\n', 'utf8');
  await initFeatureState(dir1, fd1, ['apps/web/src/a.ts', 'apps/web/src/b.ts'], { acceptDirty: true });
  let st1 = await readState(fd1);
  await runCheck(dir1, fd1, st1, { plugin: null, skipMutation: true });
  const pkg1 = await prepareReview(dir1, fd1, { plugin: null });
  await fs.writeFile(path.join(fd1, 'review.json'), JSON.stringify({ schemaVersion: 7, codeTreeOid: pkg1.codeTreeOid, checkedScope: ['apps/web/src/a.ts'], adrChecks: [], findings: [] }), 'utf8');
  await sealReview(dir1, fd1, { nonce: pkg1.nonce, host: 'test' });
  const escalated = await shipFeature(dir1, fd1, { skipEnvProbe: true, plugin: null });
  assert.equal(escalated.status, 'NEEDS_HUMAN_DECISION');
  assert.equal(escalated.receipt.unresolvedForHuman[0].id, 'ACCEPT_DIRTY_BASELINE');
  const accepted = await recordHumanDecision(fd1, { id: 'ACCEPT_DIRTY_BASELINE', decision: 'accept', reason: '已人工核验既有基线改动' });
  assert.equal(accepted.verdict, 'READY');

  // --accept-dirty 后若继续做了实质性代码改动并走完 check/review，则正常 READY 不误升级
  const fd1b = path.join(dir1, '.scratch/demo-b');
  await fs.mkdir(fd1b, { recursive: true });
  await fs.writeFile(path.join(fd1b, 'spec.md'), '# Spec\n## 交付命令\n```bash\necho ok\n```\n构建豁免：测试\n', 'utf8');
  await initFeatureState(dir1, fd1b, ['apps/web/src/a.ts', 'apps/web/src/b.ts'], { acceptDirty: true });
  await fs.writeFile(path.join(dir1, 'apps/web/src/b.ts'), 'import { keep } from "./a";\nconsole.log(keep(2));\n', 'utf8');
  const st1b = await readState(fd1b);
  await runCheck(dir1, fd1b, st1b, { plugin: null, skipMutation: true });
  const pkg1b = await prepareReview(dir1, fd1b, { plugin: null });
  await fs.writeFile(path.join(fd1b, 'review.json'), JSON.stringify({ schemaVersion: 7, codeTreeOid: pkg1b.codeTreeOid, checkedScope: ['apps/web/src/b.ts'], adrChecks: [], findings: [] }), 'utf8');
  await sealReview(dir1, fd1b, { nonce: pkg1b.nonce, host: 'test' });
  const normalShip = await shipFeature(dir1, fd1b, { skipEnvProbe: true, plugin: null });
  assert.equal(normalShip.status, 'READY');

  // 2) H-4：全仓混改拦截引擎 + CSS / 业务测试 / scope 外引擎，但放行引擎伴随单测/技能/文档
  const dir2 = await makeTempMonorepo(t, 'qa-u-h4a-');
  await fs.mkdir(path.join(dir2, 'tooling/scripts/qa'), { recursive: true });
  await fs.mkdir(path.join(dir2, 'tooling/scripts/__tests__'), { recursive: true });
  await fs.mkdir(path.join(dir2, '.claude/skills/demo'), { recursive: true });
  await fs.writeFile(path.join(dir2, 'tooling/scripts/qa/cli.mjs'), 'export const v = 1;\n', 'utf8');
  await fs.writeFile(path.join(dir2, 'apps/web/src/view.css'), '.a { color: red; }\n', 'utf8');
  await fs.writeFile(path.join(dir2, 'apps/web/src/a.test.ts'), 'console.log(1);\n', 'utf8');
  runGit(dir2, ['add', '.']);
  runGit(dir2, ['commit', '-m', 'add engine and assets']);

  const enginePlugin = { enginePaths: ['tooling/scripts/qa', '.claude/skills/setup-qa-workflow/templates/scripts/qa'] };
  const fdEng = path.join(dir2, '.scratch/eng');
  await initFeatureState(dir2, fdEng, ['tooling/scripts/qa', 'tooling/scripts/__tests__', '.claude/skills', 'docs']);
  await fs.writeFile(path.join(dir2, 'tooling/scripts/qa/cli.mjs'), 'export const v = 2;\n', 'utf8');
  await fs.writeFile(path.join(dir2, 'tooling/scripts/__tests__/qa-demo.test.mjs'), 'console.log("ok");\n', 'utf8');
  await fs.writeFile(path.join(dir2, '.claude/skills/demo/SKILL.md'), '# Demo\n', 'utf8');
  await fs.writeFile(path.join(dir2, 'docs/prd/06-prd.md'), '# Updated PRD\n', 'utf8');
  const stEng = await readState(fdEng);
  const pureEngineChk = await runCheck(dir2, fdEng, stEng, { plugin: enginePlugin, skipMutation: true });
  assert.equal(pureEngineChk.passed, true, '纯引擎 + 引擎单测 + 技能 + 文档不得误报混改');

  // 引擎改动位于 scope 外 + scope 内仅改业务 .ts -> 必拦
  const fdBiz = path.join(dir2, '.scratch/biz');
  await initFeatureState(dir2, fdBiz, ['apps/web/src']);
  await fs.writeFile(path.join(dir2, 'apps/web/src/b.ts'), 'import { keep } from "./a";\nconsole.log(keep(9));\n', 'utf8');
  const stBiz = await readState(fdBiz);
  await assert.rejects(() => runCheck(dir2, fdBiz, stBiz, { plugin: enginePlugin, skipMutation: true }), /ENGINE_FEATURE_MIXED_COMMIT/);

  // 仅留 CSS 或 业务 test 混改 -> 必拦
  runGit(dir2, ['checkout', '--', 'apps/web/src/b.ts']);
  await fs.writeFile(path.join(dir2, 'apps/web/src/view.css'), '.a { color: blue; }\n', 'utf8');
  await assert.rejects(() => runCheck(dir2, fdBiz, stBiz, { plugin: enginePlugin, skipMutation: true }), /ENGINE_FEATURE_MIXED_COMMIT/);
  runGit(dir2, ['checkout', '--', 'apps/web/src/view.css']);
  await fs.writeFile(path.join(dir2, 'apps/web/src/a.test.ts'), 'console.log(2);\n', 'utf8');
  await assert.rejects(() => runCheck(dir2, fdBiz, stBiz, { plugin: enginePlugin, skipMutation: true }), /ENGINE_FEATURE_MIXED_COMMIT/);
});
