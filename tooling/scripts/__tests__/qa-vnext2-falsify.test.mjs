import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { computeCodeTreeOid, getChangedLineMap, initFeatureState, sha256, withIsolatedWorktree } from '../qa/core-git.mjs';
import { loadProjectRules, runCheck, runCommandCached, runDiffAstLint, runMutationGate } from '../qa/falsify.mjs';

const REPO_ROOT = path.resolve('.');

function runGit(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

async function setupMiniRepo(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-v2-fal-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  runGit(root, ['init', '-b', 'main']);
  runGit(root, ['config', 'user.email', 'qa@example.com']);
  runGit(root, ['config', 'user.name', 'QA']);
  await fs.mkdir(path.join(root, 'src'), { recursive: true });
  await fs.mkdir(path.join(root, 'packages/shared'), { recursive: true });
  await fs.writeFile(path.join(root, 'src/math.ts'), 'export function add(a: number, b: number) {\n  if (a === 0) return b;\n  return a + b;\n}\n');
  await fs.writeFile(path.join(root, 'src/math.test.ts'), 'import assert from "node:assert/strict";\nimport { add } from "./math.ts";\nassert.equal(add(0, 5), 5);\nassert.equal(add(2, 3), 5);\n');
  await fs.writeFile(path.join(root, 'packages/shared/index.ts'), 'export const VERSION = 1;\n');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'init']);
  return root;
}

test('Falsify-1: 通用 Diff-Scoped AST 拦截凭据、恒真/弱断言(B1-V1)、孤立导出(B1-C3)与脚本绕过，且支持无 TS 降级', async (t) => {
  const root = await setupMiniRepo(t);
  const changed = ['src/bad.ts', 'src/bad.test.ts', 'scripts/probe.mjs'];
  await fs.mkdir(path.join(root, 'scripts'), { recursive: true });
  await fs.writeFile(path.join(root, 'src/bad.ts'), 'export function orphanExportFn(x: number) { return x + 1; }\nconst api_key = "sk-live-secret1234567890abcd";\n');
  await fs.writeFile(path.join(root, 'src/bad.test.ts'), 'it("weak", () => {\n  const r = { ok: true };\n  expect(r).toBeDefined();\n  expect(true).toBe(true);\n});\n');
  await fs.writeFile(path.join(root, 'scripts/probe.mjs'), 'import { Pool } from "pg";\nlocalStorage.setItem("authToken", "x");\n');

  const res = await runDiffAstLint(root, {
    changedFiles: changed,
    changedLineMap: new Map([
      ['src/bad.ts', new Set([1, 2])],
      ['src/bad.test.ts', new Set([1, 2, 3, 4])],
      ['scripts/probe.mjs', new Set([1, 2])],
    ]),
    scopeFiles: [...changed, 'src/math.ts'],
  });
  const codes = new Set(res.errors.map((e) => e.code));
  assert.ok(codes.has('DEAD_EXPORT'), '应捕获孤立新增导出 B1-C3');
  assert.ok(codes.has('CREDENTIAL_LEAK'), '应捕获高熵凭据泄露');
  assert.ok(codes.has('WEAK_ASSERTION'), '应捕获零强断言 B1-V1');
  assert.ok(codes.has('PSEUDO_ASSERTION'), '应捕获恒真断言');
  assert.ok(codes.has('AUTH_BYPASS_IN_SCRIPT'), '应捕获脚本认证绕过');

  const fallback = await runDiffAstLint(root, {
    changedFiles: ['src/bad.ts'],
    changedLineMap: new Map([['src/bad.ts', new Set([2])]]),
    forceNoTs: true,
  });
  assert.equal(fallback.tsAvailable, false);
  assert.ok(fallback.errors.some((e) => e.code === 'CREDENTIAL_LEAK'));
});

test('Falsify-2: packages/** 触发 MUTATION_OUT_OF_SCOPE，纯 CSS 触发 UNCOVERED_BY_MUTATION，支持 qa-mutate-ignore', async (t) => {
  const root = await setupMiniRepo(t);
  await fs.mkdir(path.join(root, 'src/styles'), { recursive: true });
  await fs.writeFile(path.join(root, 'src/styles/panel.css'), '.panel { opacity: 1; }\n');
  await fs.writeFile(path.join(root, 'src/ignored.ts'), 'export const flag = true; // qa-mutate-ignore: 等价配置字面量\n');

  const mut = await runMutationGate(root, {
    changedFiles: ['packages/shared/index.ts', 'src/styles/panel.css', 'src/ignored.ts'],
    changedLineMap: new Map([['src/ignored.ts', new Set([1])]]),
    plugin: {
      mutationConfig: {
        inScope: ['src/'],
        workspacePackages: ['packages/'],
        packageRoot: '.',
        resolveTests: async (f) => (f === 'src/ignored.ts' ? ['src/math.test.ts'] : []),
        runner: async () => ({ exitCode: 1 }),
      },
    },
    codeTreeOid: '0'.repeat(40),
  });
  assert.equal(mut.outOfScopePackages[0].code, 'MUTATION_OUT_OF_SCOPE(workspace-pkg)');
  assert.equal(mut.uncoveredUiFiles.some((u) => u.file === 'src/styles/panel.css' && u.code === 'UNCOVERED_BY_MUTATION'), true);
  assert.equal(mut.uncoveredUiFiles.some((u) => u.file === 'src/ignored.ts' && u.code === 'UNCOVERED_BY_MUTATION'), true);
});

test('Falsify-3: 双槽 firstFail + latest 红绿链与多 worktree 缓存隔离及 --fresh-browser', async (t) => {
  const root = await setupMiniRepo(t);
  const featureDir = path.join(root, '.scratch', 'slot-demo');
  const state = await initFeatureState(root, featureDir, ['src']);
  const oid1 = await computeCodeTreeOid(root, state.scopes);

  const fail = await runCommandCached(root, featureDir, state, {
    label: 'unit',
    argv: [process.execPath, '-e', 'console.error("fail"); process.exit(1)'],
    codeTreeOid: oid1,
  });
  assert.equal(fail.exitCode, 1);
  assert.equal(state.commands.unit.firstFail.exitCode, 1);

  const pass = await runCommandCached(root, featureDir, state, {
    label: 'unit',
    argv: [process.execPath, '-e', 'console.log("ok")'],
    codeTreeOid: oid1,
  });
  assert.equal(pass.exitCode, 0);
  assert.equal(state.commands.unit.firstFail.exitCode, 1, 'firstFail 必须永久保留以构成红→绿证据链');
  assert.equal(state.commands.unit.latest.exitCode, 0);

  const browser1 = await runCommandCached(root, featureDir, state, {
    label: 'ui-probe',
    kind: 'browser',
    argv: [process.execPath, '-e', 'console.log("probe")'],
    codeTreeOid: oid1,
  });
  assert.equal(browser1.cacheHit, false);
  const browserHit = await runCommandCached(root, featureDir, state, {
    label: 'ui-probe',
    kind: 'browser',
    argv: [process.execPath, '-e', 'console.log("probe")'],
    codeTreeOid: oid1,
  });
  assert.equal(browserHit.cacheHit, true);
  const browserFresh = await runCommandCached(root, featureDir, state, {
    label: 'ui-probe',
    kind: 'browser',
    freshBrowser: true,
    argv: [process.execPath, '-e', 'console.log("probe")'],
    codeTreeOid: oid1,
  });
  assert.equal(browserFresh.cacheHit, false, '--fresh-browser 必须穿透缓存重跑');
});

test('Falsify-4(靶A回放): 自包含 C3/C7/C8 缺陷夹具精准拦截且修复后 0 误报', async (t) => {
  const plugin = await loadProjectRules(REPO_ROOT);
  assert.ok(plugin?.astRules, '应加载本仓 qa-rules.mjs');

  // 1) 自包含跨机器可移植夹具：复现 C3（无守卫全局 Esc）、C7（36px 按钮）、C8（p-1.5 按钮）
  const root = await setupMiniRepo(t);
  await fs.mkdir(path.join(root, 'src/ui'), { recursive: true });
  const buggyFiles = ['src/ui/chat.tsx', 'src/ui/history.tsx', 'src/ui/row.tsx'];
  await fs.writeFile(path.join(root, 'src/ui/chat.tsx'), [
    'export function ChatPane() {',
    '  window.addEventListener("keydown", (e) => { if (e.key === "Escape") clearSelection(); });',
    '  return null;',
    '}',
  ].join('\n'));
  await fs.writeFile(path.join(root, 'src/ui/history.tsx'), [
    'export function HistoryBar() {',
    '  document.addEventListener("keydown", (e) => { if (e.key === "Escape") exitBatch(); });',
    '  return <button className="h-9 px-3">切换视图</button>;',
    '}',
  ].join('\n'));
  await fs.writeFile(path.join(root, 'src/ui/row.tsx'), [
    'export function HistoryRow() {',
    '  return <button className="p-1.5 rounded">删除</button>;',
    '}',
  ].join('\n'));

  const buggyLint = await runDiffAstLint(root, {
    changedFiles: buggyFiles,
    changedLineMap: new Map([
      ['src/ui/chat.tsx', new Set([2])],
      ['src/ui/history.tsx', new Set([2, 3])],
      ['src/ui/row.tsx', new Set([2])],
    ]),
    plugin,
  });
  const buggyHits = buggyLint.errors.map((e) => `${path.posix.basename(e.file)}:${e.code}`);
  assert.ok(buggyHits.includes('chat.tsx:UNGUARDED_GLOBAL_ESC'));
  assert.ok(buggyHits.includes('history.tsx:UNGUARDED_GLOBAL_ESC'));
  assert.ok(buggyHits.includes('history.tsx:TOUCH_TARGET_LT_44'));
  assert.ok(buggyHits.includes('row.tsx:TOUCH_TARGET_LT_44'));
  assert.equal(buggyHits.length, 4);

  // 修复后应 0 误报
  await fs.writeFile(path.join(root, 'src/ui/chat.tsx'), [
    'export function ChatPane({ confirmOpen }: { confirmOpen: boolean }) {',
    '  window.addEventListener("keydown", (e) => { if (!confirmOpen && e.key === "Escape") clearSelection(); });',
    '  return null;',
    '}',
  ].join('\n'));
  await fs.writeFile(path.join(root, 'src/ui/history.tsx'), [
    'export function HistoryBar({ confirmOpen }: { confirmOpen: boolean }) {',
    '  document.addEventListener("keydown", (e) => { if (!confirmOpen && e.key === "Escape") exitBatch(); });',
    '  return <button className="h-9 min-h-[44px] px-3">切换视图</button>;',
    '}',
  ].join('\n'));
  await fs.writeFile(path.join(root, 'src/ui/row.tsx'), [
    'export function HistoryRow() {',
    '  return <button className="p-1.5 after:absolute after:-inset-2">删除</button>;',
    '}',
  ].join('\n'));
  const fixedLint = await runDiffAstLint(root, {
    changedFiles: buggyFiles,
    changedLineMap: new Map([
      ['src/ui/chat.tsx', new Set([2])],
      ['src/ui/history.tsx', new Set([2, 3])],
      ['src/ui/row.tsx', new Set([2])],
    ]),
    plugin,
  });
  assert.deepEqual(fixedLint.errors, []);

  // 2) 若本机存在私有历史夹具 ref，额外追加真实历史缺陷树回放
  const hasRef = spawnSync('git', ['rev-parse', '--verify', 'refs/qa-fixtures/chat-history-batch-delete/r1'], { cwd: REPO_ROOT }).status === 0;
  if (hasRef) {
    const baseTree = runGit(REPO_ROOT, ['rev-parse', 'refs/qa-fixtures/chat-history-batch-delete/base']).trim();
    const r1Tree = runGit(REPO_ROOT, ['rev-parse', 'refs/qa-fixtures/chat-history-batch-delete/r1']).trim();
    const lineMap = getChangedLineMap(REPO_ROOT, baseTree, r1Tree);
    const targetFiles = [
      'apps/web/src/app/chat/chat-workspace.tsx',
      'apps/web/src/app/history/history-workspace.tsx',
      'apps/web/src/components/history/history-list-row.tsx',
    ];
    const r1Lint = await withIsolatedWorktree(REPO_ROOT, r1Tree, async (wtDir) => (
      runDiffAstLint(wtDir, { changedFiles: targetFiles, changedLineMap: lineMap, plugin })
    ));
    assert.equal(r1Lint.errors.filter((e) => e.code === 'TOUCH_TARGET_LT_44' || e.code === 'UNGUARDED_GLOBAL_ESC').length, 6);
  }
});

test('Falsify-5(真实单包变异门禁): apps/web/src 批删单测 3 文件全击杀零逃逸、墙钟 ≤25s 且 .git/index 零污染', async () => {
  const plugin = await loadProjectRules(REPO_ROOT);
  const gitIndexPath = path.resolve(REPO_ROOT, runGit(REPO_ROOT, ['rev-parse', '--git-path', 'index']).trim());
  const indexBefore = sha256(await fs.readFile(gitIndexPath));
  const findLine = async (rel, needle) => {
    const lines = (await fs.readFile(path.join(REPO_ROOT, rel), 'utf8')).split('\n');
    const idx = lines.findIndex((l) => l.includes(needle));
    assert.ok(idx >= 0, `未找到目标行 ${rel}: ${needle}`);
    return idx + 1;
  };
  const mut = await runMutationGate(REPO_ROOT, {
    changedFiles: [
      'apps/web/src/stores/conversation-orchestrator.ts',
      'apps/web/src/app/history/history-workspace.tsx',
      'apps/web/src/app/chat/chat-workspace.tsx',
    ],
    changedLineMap: new Map([
      ['apps/web/src/stores/conversation-orchestrator.ts', new Set([await findLine('apps/web/src/stores/conversation-orchestrator.ts', "if (targetMode === 'compare')")])],
      ['apps/web/src/app/history/history-workspace.tsx', new Set([await findLine('apps/web/src/app/history/history-workspace.tsx', "if (event.key === 'Escape')")])],
      ['apps/web/src/app/chat/chat-workspace.tsx', new Set([await findLine('apps/web/src/app/chat/chat-workspace.tsx', "if (event.key === 'Escape')")])],
    ]),
    plugin,
    codeTreeOid: '0'.repeat(40),
  });
  const indexAfter = sha256(await fs.readFile(gitIndexPath));
  assert.equal(indexAfter, indexBefore, '.git/index 必须零污染');
  assert.equal(mut.summary.executed, true);
  assert.equal(mut.summary.survived, 0, `不得存在逃逸变异体：${JSON.stringify(mut.summary)}`);
  assert.ok(mut.summary.killed >= 3, `应真实击杀至少 3 个变异体：${JSON.stringify(mut.summary)}`);
  assert.ok(mut.summary.durationMs <= 25000, `变异门禁墙钟超预算：${mut.summary.durationMs}ms > 25000ms`);
});

test('Falsify-6(P0-4 & P0-7): --run browser-main 登记 kind=browser 且不得绕过失败插件命令', async (t) => {
  const root = await setupMiniRepo(t);
  const featureDir = path.join(root, '.scratch', 'browser-run');
  const state = await initFeatureState(root, featureDir, ['src']);
  await fs.writeFile(path.join(root, 'src/math.ts'), 'export function add(a: number, b: number) {\n  if (a === 0) return b + 1;\n  return a + b;\n}\n');

  let typecheckExit = 1;
  const plugin = {
    checkCommands: async () => [{
      label: 'typecheck',
      kind: 'check',
      argv: [process.execPath, '-e', `process.exit(${typecheckExit})`],
    }],
  };

  const first = await runCheck(root, featureDir, state, {
    plugin,
    skipMutation: true,
    runLabel: 'browser-main',
    runArgv: [process.execPath, '-e', 'console.log("ok")'],
  });
  assert.equal(state.commands['browser-main'].latest.kind, 'browser', '--run browser-main 必须识别为 kind=browser');
  assert.equal(first.passed, false, '存在失败的插件 typecheck 时不得通过');

  // 仅加一行注释改变 codeTreeOid，若 --run 仍执行时插件必选检查仍失败则 passed 必为 false
  await fs.writeFile(path.join(root, 'src/math.ts'), '// comment\nexport function add(a: number, b: number) {\n  if (a === 0) return b + 1;\n  return a + b;\n}\n');
  const second = await runCheck(root, featureDir, state, {
    plugin,
    skipMutation: true,
    runLabel: 'dummy',
    runArgv: [process.execPath, '-e', 'console.log("ok")'],
  });
  assert.equal(second.passed, false, 'check --run 不得绕过失败的 plugin.checkCommands');

  typecheckExit = 0;
  const third = await runCheck(root, featureDir, state, {
    plugin,
    skipMutation: true,
    runLabel: 'browser-main',
    runArgv: [process.execPath, '-e', 'console.log("ok")'],
  });
  assert.equal(third.passed, true);
});

test('Falsify-7(P1-4 & P1-6): 纯删除行 diff 零存量误报，DEAD_EXPORT 跨仓识别且抗注释/前缀绕过', async (t) => {
  const root = await setupMiniRepo(t);
  // 1) 模拟存量老文件仅有删除行（changedLineMap 为空 Set），不得退化全文件扫描误报老代码
  await fs.writeFile(path.join(root, 'src/legacy.ts'), 'const oldKey = "sk-live-secret1234567890abcd";\nexport const ok = 1;\n');
  await fs.writeFile(path.join(root, 'src/legacy.test.ts'), 'it("old", () => { expect(1).toBeDefined(); });\n');
  const delLint = await runDiffAstLint(root, {
    changedFiles: ['src/legacy.ts', 'src/legacy.test.ts'],
    changedLineMap: new Map([['src/legacy.ts', new Set()], ['src/legacy.test.ts', new Set()]]),
    scopeFiles: ['src/legacy.ts', 'src/legacy.test.ts'],
  });
  assert.deepEqual(delLint.errors, [], '纯删除行文件不应触发存量老代码误报');

  // 2) 单文件作用域导出：被作用域外 tracked 代码引用时不误报；仅在注释或相似前缀标识符出现时仍报 DEAD_EXPORT
  await fs.writeFile(path.join(root, 'src/exported.ts'), 'export function usedFn() { return 1; }\nexport function deadFn() { return 2; }\n');
  await fs.writeFile(path.join(root, 'src/consumer.ts'), 'import { usedFn } from "./exported.ts";\n// deadFn 只是注释提及\nexport const deadFnHelper = usedFn();\n');
  runGit(root, ['add', 'src/consumer.ts']);
  runGit(root, ['commit', '-m', 'add consumer']);

  const expLint = await runDiffAstLint(root, {
    changedFiles: ['src/exported.ts'],
    changedLineMap: new Map([['src/exported.ts', new Set([1, 2])]]),
    scopeFiles: ['src/exported.ts'],
  });
  const deadNames = expLint.errors.filter((e) => e.code === 'DEAD_EXPORT').map((e) => e.message);
  assert.equal(deadNames.length, 1);
  assert.match(deadNames[0], /deadFn/);
});

test('Falsify-8(P0-10): 拦截子路径绕过、同标识符伪断言、it.skip、脚本条件跳过与混合弱断言，放行 node:test assert', async (t) => {
  const root = await setupMiniRepo(t);
  await fs.mkdir(path.join(root, 'scripts'), { recursive: true });
  await fs.writeFile(path.join(root, 'scripts/subpath.mjs'), [
    'import { db } from "@repo/db/client";',
    'import { eq } from "drizzle-orm/pg-core";',
    'if (!process.env.RUN_ME) return;',
    'console.log(db, eq);',
  ].join('\n'));
  await fs.writeFile(path.join(root, 'src/sneaky.test.ts'), [
    'it("same-id", () => { const res = 1; expect(res).toBe(res); });',
    'it.each([1, 2])("weak-each", () => { expect(1).toBeDefined(); });',
    'it.skip("skipped", () => { expect(1).toBe(1); });',
    'it("mixed", () => { const x = { a: 1 }; expect(x.a).toBe(1); expect(x).toBeDefined(); });',
    'it("node-assert", () => { assert.equal(1 + 1, 2); });',
  ].join('\n'));

  const res = await runDiffAstLint(root, {
    changedFiles: ['scripts/subpath.mjs', 'src/sneaky.test.ts'],
    changedLineMap: new Map([
      ['scripts/subpath.mjs', new Set([1, 2, 3])],
      ['src/sneaky.test.ts', new Set([1, 2, 3, 4, 5])],
    ]),
    plugin: { extraDbPackages: ['@repo/db'] },
  });

  const authErrs = res.errors.filter((e) => e.code === 'AUTH_BYPASS_IN_SCRIPT');
  assert.equal(authErrs.length, 2, '应拦截 @repo/db/client 与 drizzle-orm/pg-core 子路径导入');
  assert.ok(res.errors.some((e) => e.code === 'CONDITIONAL_SKIP_IN_SCRIPT'));
  assert.ok(res.errors.some((e) => e.code === 'PSEUDO_ASSERTION' && e.line === 1));
  assert.ok(res.errors.some((e) => e.code === 'WEAK_ASSERTION' && e.line === 1));
  assert.ok(res.errors.some((e) => e.code === 'WEAK_ASSERTION' && e.line === 2));
  assert.ok(res.errors.some((e) => e.code === 'SKIPPED_TEST' && e.line === 3));
  assert.equal(res.errors.some((e) => e.line === 5), false, 'node:test assert.equal 不应被误判为缺少断言');
  assert.ok(res.warnings.some((w) => w.code === 'WEAK_ASSERTION_MIXED' && w.line === 4));
});

test('Falsify-9(P1-2 & P1-3): --worktree-mutate 诚实报错与完整树隔离执行，qa-rules 精确选测与生产反查', async (t) => {
  const root = await setupMiniRepo(t);
  await fs.writeFile(path.join(root, 'packages/shared/index.ts'), 'export const VERSION = 2;\n');

  // 1) 无 worktreeRunner 时 --worktree-mutate 必须显式报错
  await assert.rejects(
    () => runMutationGate(root, {
      changedFiles: ['packages/shared/index.ts'],
      changedLineMap: new Map([['packages/shared/index.ts', new Set([1])]]),
      plugin: { mutationConfig: { inScope: ['src/'], workspacePackages: ['packages/'] } },
      worktreeMutate: true,
    }),
    /WORKTREE_MUTATE_UNSUPPORTED/,
  );

  // 2) 有 worktreeRunner 且同时修改单包与 packages/ 时，两者都必须执行且 worktree 内含完整仓库基线与新文件内容
  let seenWtFiles = null;
  const mutBoth = await runMutationGate(root, {
    changedFiles: ['src/math.ts', 'packages/shared/index.ts'],
    changedLineMap: new Map([['src/math.ts', new Set([2])], ['packages/shared/index.ts', new Set([1])]]),
    plugin: {
      mutationConfig: {
        inScope: ['src/'],
        workspacePackages: ['packages/'],
        packageRoot: '.',
        resolveTests: async () => ['src/math.test.ts'],
        runner: async () => ({ exitCode: 1 }),
        worktreeRunner: async (wtDir) => {
          const pkgTxt = await fs.readFile(path.join(wtDir, 'packages/shared/index.ts'), 'utf8');
          const mathTxt = await fs.readFile(path.join(wtDir, 'src/math.ts'), 'utf8');
          seenWtFiles = { pkgTxt, mathTxt };
        },
      },
    },
    worktreeMutate: true,
  });
  assert.equal(mutBoth.summary.killed, 1);
  assert.equal(mutBoth.outOfScopePackages[0].routedTo, 'worktree');
  assert.match(seenWtFiles.pkgTxt, /VERSION = 2/);
  assert.match(seenWtFiles.mathTxt, /export function add/);

  // 3) qa-rules: page.tsx 不因泛化词误匹配无关测试；仅改生产源码也能反查 affected_tests
  const plugin = await loadProjectRules(REPO_ROOT);
  const pageTests = await plugin.mutationConfig.resolveTests('apps/web/src/app/page.tsx', REPO_ROOT);
  assert.equal(pageTests.some((p) => p.includes('delete-matrix')), false, '泛化文件名 page.tsx 不应误匹配无关测试');
  const cmds = await plugin.checkCommands({ root: REPO_ROOT, changedFiles: ['apps/web/src/stores/conversation-orchestrator.ts'] });
  const aff = cmds.find((c) => c.label === 'affected_tests');
  assert.ok(aff && aff.argv.some((a) => a.includes('conversation-orchestrator.test.ts')), '修改生产文件应反查关联单测');
});

test('Falsify-10(P2-3): 无插件 pnpm monorepo 仅识别真实本地包软链，不误判 .pnpm 第三方依赖', async (t) => {
  const root = await setupMiniRepo(t);
  await fs.mkdir(path.join(root, 'node_modules/.pnpm/zod@3.0.0/node_modules/zod'), { recursive: true });
  await fs.mkdir(path.join(root, 'node_modules/@acme'), { recursive: true });
  await fs.mkdir(path.join(root, 'libs/core'), { recursive: true });
  await fs.writeFile(path.join(root, 'libs/core/index.ts'), 'export const CORE = 1;\n');
  await fs.symlink(path.join(root, 'node_modules/.pnpm/zod@3.0.0/node_modules/zod'), path.join(root, 'node_modules/zod'), 'dir');
  await fs.symlink(path.join(root, 'libs/core'), path.join(root, 'node_modules/@acme/core'), 'dir');

  const mut = await runMutationGate(root, {
    changedFiles: ['libs/core/index.ts', 'src/math.ts'],
    changedLineMap: new Map(),
    plugin: null,
  });
  assert.deepEqual(mut.outOfScopePackages.map((p) => p.file), ['libs/core/index.ts']);
  assert.equal(mut.uncoveredUiFiles.some((u) => u.file === 'src/math.ts'), true);
});

test('Falsify-11: 浏览器探针 exit 0 但含 FAIL 或部分通过必须强拦截转红', async (t) => {
  const root = await setupMiniRepo(t);
  const featureDir = path.join(root, '.scratch', 'browser-silent-fail');
  const state = await initFeatureState(root, featureDir, ['src']);
  const oid = await computeCodeTreeOid(root, state.scopes);

  const silentFail = await runCommandCached(root, featureDir, state, {
    label: 'browser-e2e',
    kind: 'browser',
    argv: [process.execPath, '-e', 'console.log("PASS TC1\\nFAIL TC2: 16x16\\n=== 浏览器验收结果：1/2 通过 ===")' ],
    codeTreeOid: oid,
  });
  assert.equal(silentFail.exitCode, 1, 'exit 0 含 FAIL 必须被强拦截为 exitCode=1');
  const chk = await runCheck(root, featureDir, state, { plugin: null, skipMutation: true });
  assert.equal(chk.passed, false, '存在静默 FAIL 的浏览器探针时 runCheck 不得放行');
});

test('Falsify-12: sh -c 穿透计算 scriptSha 且同 cacheKey 转绿不覆写 firstFail 日志', async (t) => {
  const root = await setupMiniRepo(t);
  const featureDir = path.join(root, '.scratch', 'sh-sha');
  const state = await initFeatureState(root, featureDir, ['src']);
  const oid = await computeCodeTreeOid(root, state.scopes);
  const scriptPath = path.join(featureDir, 'probe.mjs');
  await fs.mkdir(featureDir, { recursive: true });

  await fs.writeFile(scriptPath, 'console.log("FAIL TC1"); process.exit(1);\n');
  const run1 = await runCommandCached(root, featureDir, state, {
    label: 'browser-sh',
    kind: 'browser',
    argv: ['sh', '-c', `${process.execPath} ${scriptPath}`],
    codeTreeOid: oid,
  });
  assert.equal(run1.exitCode, 1);
  const firstFailLogPath = path.join(featureDir, state.commands['browser-sh'].firstFail.log);

  // 修改脚本内容但不改 argv，必须命中新 cacheKey（穿透旧缓存），且不覆写 firstFail 磁盘日志
  await fs.writeFile(scriptPath, 'console.log("PASS TC1");\n');
  const run2 = await runCommandCached(root, featureDir, state, {
    label: 'browser-sh',
    kind: 'browser',
    argv: ['sh', '-c', `${process.execPath} ${scriptPath}`],
    codeTreeOid: oid,
  });
  assert.equal(run2.exitCode, 0);
  assert.equal(run2.cacheHit, false);
  assert.notEqual(run2.cacheKey, run1.cacheKey, 'sh -c 内脚本内容变更必须使 cacheKey 变化');
  const preservedFirstFail = await fs.readFile(firstFailLogPath, 'utf8');
  assert.match(preservedFirstFail, /# exit: 1/, 'firstFail 日志文件内容必须永久保留失败现场');
});

test('Falsify-13: --fresh-browser 仅穿透浏览器缓存、并发合并防覆写及 3D 关联脏文件越界拦截', async (t) => {
  const root = await setupMiniRepo(t);
  const featureDir = path.join(root, '.scratch', 'gate-3d');
  const state = await initFeatureState(root, featureDir, ['src/math.ts']);
  await fs.writeFile(path.join(root, 'src/math.ts'), 'export function add(a: number, b: number) {\n  if (a === 0) return b + 1;\n  return a + b;\n}\n');
  // 关联测试在 scopes 外被修改（模拟 TM 漏加关联测试）；另一个无关文件也被修改（模拟同目录并发会话）
  await fs.writeFile(path.join(root, 'src/math.test.ts'), 'import assert from "node:assert/strict";\nimport { add } from "./math.ts";\nassert.equal(add(0, 5), 6);\n');
  await fs.mkdir(path.join(root, 'other-feature'), { recursive: true });
  await fs.writeFile(path.join(root, 'other-feature/wip.ts'), 'export const other = 1;\n');

  const plugin = {
    checkCommands: async () => [
      { label: 'unit-check', kind: 'check', argv: [process.execPath, '-e', 'console.log("unit-ok")'] },
      { label: 'browser-ui', kind: 'browser', argv: [process.execPath, '-e', 'console.log("PASS ui")'] },
    ],
    mutationConfig: {
      inScope: ['src/'],
      workspacePackages: ['packages/'],
      packageRoot: '.',
      resolveTests: async (rel) => (rel === 'src/math.ts' ? ['src/math.test.ts'] : []),
      runner: async () => ({ exitCode: 1 }),
    },
  };

  // 1) 关联测试 src/math.test.ts 在 scopes 外且脏 -> 必须阻断；unrelated other-feature/wip.ts 绝不阻断且不删除
  const blocked = await runCheck(root, featureDir, state, { plugin, skipMutation: true });
  assert.equal(blocked.passed, false);
  assert.deepEqual(blocked.relatedDirtyOutsideScope, ['src/math.test.ts']);
  assert.equal(blocked.unrelatedDirtyOutsideScope.includes('other-feature/wip.ts'), true);
  assert.equal((await fs.readFile(path.join(root, 'other-feature/wip.ts'), 'utf8')).includes('other = 1'), true);

  // 2) 将 src/math.test.ts 纳入作用域后再跑：即使无关文件 other-feature/wip.ts 仍脏，也必须通过
  await initFeatureState(root, featureDir, ['src/math.test.ts'], { add: true });
  const updatedState = JSON.parse(await fs.readFile(path.join(featureDir, '_qa/state.json'), 'utf8'));
  const okRes = await runCheck(root, featureDir, updatedState, { plugin, skipMutation: true });
  assert.equal(okRes.passed, true);

  // 3) --fresh-browser 仅穿透 browser-ui，unit-check 必须命中缓存；且磁盘已有已封存 microReviews 不得被内存旧 state 覆写
  const diskBeforeFresh = JSON.parse(await fs.readFile(path.join(featureDir, '_qa/state.json'), 'utf8'));
  diskBeforeFresh.microReviews = { F9: { nonce: 'n', codeTreeOid: okRes.codeTreeOid, sealedAt: '2026-12-09T00:00:00.000Z', verdict: 'fixed' } };
  await fs.writeFile(path.join(featureDir, '_qa/state.json'), JSON.stringify(diskBeforeFresh, null, 2));
  // 必须在调用 runCheck 之前快照时间戳：runCheck 会原地改写传入的 state 对象，直接与它比较是恒真断言
  const unitAtBefore = diskBeforeFresh.commands['unit-check'].latest.at;
  const browserAtBefore = diskBeforeFresh.commands['browser-ui'].latest.at;
  await new Promise((r) => setTimeout(r, 15));
  const freshRes = await runCheck(root, featureDir, updatedState, { plugin, skipMutation: true, freshBrowser: true });
  assert.equal(freshRes.passed, true);
  const reloaded = JSON.parse(await fs.readFile(path.join(featureDir, '_qa/state.json'), 'utf8'));
  assert.equal(reloaded.commands['unit-check'].latest.at, unitAtBefore, '--fresh-browser 不得击穿非浏览器缓存');
  assert.notEqual(reloaded.commands['browser-ui'].latest.at, browserAtBefore, '--fresh-browser 必须穿透浏览器缓存');
  assert.equal(reloaded.microReviews?.F9?.sealedAt, '2026-12-09T00:00:00.000Z', 'runCheck 不得覆写磁盘已封存 microReviews');
});

test('Falsify-14: qa-rules 拦截 Checkbox/Switch/checkbox-input 小于 44px 触控热区且放行普通文本输入', async (t) => {
  const plugin = await loadProjectRules(REPO_ROOT);
  const root = await setupMiniRepo(t);
  await fs.mkdir(path.join(root, 'src/ui'), { recursive: true });
  await fs.writeFile(path.join(root, 'src/ui/controls.tsx'), [
    'export function Controls() {',
    '  return (<div>',
    '    <Checkbox className="h-4 w-4" />',
    '    <Switch className="h-6 w-10" />',
    '    <input type="checkbox" className="h-4 w-4" />',
    '    <input type="text" className="h-9 px-2" />',
    '  </div>);',
    '}',
  ].join('\n'));
  const res = await runDiffAstLint(root, {
    changedFiles: ['src/ui/controls.tsx'],
    changedLineMap: new Map([['src/ui/controls.tsx', new Set([3, 4, 5, 6])]]),
    plugin,
  });
  const touchLines = res.errors.filter((e) => e.code === 'TOUCH_TARGET_LT_44').map((e) => e.line);
  assert.deepEqual(touchLines, [3, 4, 5], '必须拦截 Checkbox/Switch/checkbox-input 并放行普通 text input');
});

test('Falsify-15: 安全 CoW 拷贝并行变异、survivors[] 精确行号与含测试哈希的跨 OID 缓存防漂移', async (t) => {
  const root = await setupMiniRepo(t);
  const featureDir = path.join(root, '.scratch', 'mut-cache');
  const cacheFile = path.join(featureDir, '_qa', 'mutation-cache.json');
  await fs.mkdir(path.join(root, '.next-qa-build'), { recursive: true });
  await fs.writeFile(path.join(root, '.next-qa-build', 'ignore.txt'), 'skip-me');
  await fs.writeFile(path.join(root, 'src/calc.ts'), [
    'export function evalLogic(a: number, ok: boolean, flag: boolean) {',
    '  if (a === 0) return 10;',
    '  if (ok || flag) return 20;',
    '  return 30;',
    '}',
  ].join('\n'));
  await fs.writeFile(path.join(root, 'src/helper.ts'), 'export function isPos(n: number) {\n  return n >= 0;\n}\n');
  // 初版 calc.test.mjs 仅测第 2 行，故意放过第 3 行 (ok || flag)
  await fs.writeFile(path.join(root, 'src/calc.test.mjs'), [
    'import assert from "node:assert/strict";',
    'import { evalLogic } from "./calc.ts";',
    'assert.equal(evalLogic(0, false, false), 10);',
  ].join('\n'));
  await fs.writeFile(path.join(root, 'src/helper.test.mjs'), [
    'import assert from "node:assert/strict";',
    'import { isPos } from "./helper.ts";',
    'assert.equal(isPos(0), true);',
    'assert.equal(isPos(-1), false);',
  ].join('\n'));

  const calcShaBefore = sha256(await fs.readFile(path.join(root, 'src/calc.ts')));
  let runnerCalls = 0;
  const plugin = {
    mutationConfig: {
      inScope: ['src/'],
      workspacePackages: ['packages/'],
      packageRoot: '.',
      resolveTests: async (rel) => (rel === 'src/calc.ts' ? ['src/calc.test.mjs'] : rel === 'src/helper.ts' ? ['src/helper.test.mjs'] : []),
      runner: async (sandboxDir, testArgs, runProc) => {
        runnerCalls += 1;
        return runProc(process.execPath, ['--experimental-strip-types', testArgs[0]], sandboxDir);
      },
    },
  };

  // 1) 冷跑：calc 应 1 杀 1 逃（第 3 行 || -> &&），helper 1 杀 0 逃
  const m1 = await runMutationGate(root, {
    changedFiles: ['src/calc.ts', 'src/helper.ts'],
    changedLineMap: new Map([['src/calc.ts', new Set([2, 3])], ['src/helper.ts', new Set([2])]]),
    plugin,
    codeTreeOid: 'a'.repeat(40),
    cacheFile,
  });
  assert.equal(m1.summary.killed, 2);
  assert.equal(m1.summary.survived, 1);
  const calcDetail1 = m1.summary.details.find((d) => d.file === 'src/calc.ts');
  assert.deepEqual(calcDetail1.survivors, [{ line: 3, from: ' || ', to: ' && ' }]);
  assert.equal(sha256(await fs.readFile(path.join(root, 'src/calc.ts'))), calcShaBefore, 'CoW 拷贝沙箱写入绝不得污染原文件');

  // 2) 同树同测试复跑：必须全部命中缓存（runnerCalls === 0）
  runnerCalls = 0;
  const m2 = await runMutationGate(root, {
    changedFiles: ['src/calc.ts', 'src/helper.ts'],
    changedLineMap: new Map([['src/calc.ts', new Set([2, 3])], ['src/helper.ts', new Set([2])]]),
    plugin,
    codeTreeOid: 'a'.repeat(40),
    cacheFile,
  });
  assert.equal(runnerCalls, 0, '同源码同测试复跑必须 100% 命中变异缓存');
  assert.equal(m2.summary.survived, 1);

  // 3) 保持 codeTreeOid 与 calc.ts 不变，仅修改关联测试 src/calc.test.mjs 补齐断言 -> calc 必穿透缓存、helper 仍命中缓存，最终 3 杀 0 逃
  await fs.writeFile(path.join(root, 'src/calc.test.mjs'), [
    'import assert from "node:assert/strict";',
    'import { evalLogic } from "./calc.ts";',
    'assert.equal(evalLogic(0, false, false), 10);',
    'assert.equal(evalLogic(1, true, false), 20);',
    'assert.equal(evalLogic(1, false, false), 30);',
  ].join('\n'));
  runnerCalls = 0;
  const m3 = await runMutationGate(root, {
    changedFiles: ['src/calc.ts', 'src/helper.ts'],
    changedLineMap: new Map([['src/calc.ts', new Set([2, 3])], ['src/helper.ts', new Set([2])]]),
    plugin,
    codeTreeOid: 'a'.repeat(40),
    cacheFile,
  });
  assert.equal(runnerCalls, 2, '仅 calc.ts 2 个变异重新执行，helper.ts 必须保持缓存命中');
  assert.equal(m3.summary.killed, 3);
  assert.equal(m3.summary.survived, 0);
});

test('Falsify-16(B1): extraRuns 登记的探针缺省按 browser 严格校验，静默 FAIL 必须转红', async (t) => {
  const root = await setupMiniRepo(t);
  const featureDir = path.join(root, '.scratch', 'and-run-guard');
  const state = await initFeatureState(root, featureDir, ['src']);
  await fs.writeFile(path.join(root, 'src/math.ts'), 'export function add(a: number, b: number) {\n  if (a === 0) return b + 1;\n  return a + b;\n}\n');

  const silentFail = [process.execPath, '-e', 'console.log("[TC-2] FAIL 触控热区 16x16\\n=== 浏览器验收结果：1/2 通过 ===")'];
  const blocked = await runCheck(root, featureDir, state, { plugin: null, skipMutation: true, extraRuns: [{ label: 'e2e-probe', argv: silentFail }] });
  assert.equal(blocked.passed, false, '--and-run 探针 exit 0 含 FAIL 必须被强拦截');
  assert.equal(state.commands['e2e-probe'].latest.kind, 'browser', '--and-run 缺省必须按 browser 严格校验（fail-closed）');
  assert.equal(state.commands['e2e-probe'].latest.exitCode, 1);

  const explicitCheck = await runCheck(root, featureDir, state, { plugin: null, skipMutation: true, extraRuns: [{ label: 'e2e-probe', kind: 'check', argv: silentFail }] });
  assert.equal(explicitCheck.passed, true, '显式 --kind check 时按普通命令登记，不套浏览器守卫');
  assert.equal(state.commands['e2e-probe'].latest.kind, 'check');
  assert.equal(state.commands['e2e-probe'].latest.exitCode, 0);
});

test('Falsify-17(B4): sh -c 含不可读 cd 路径时禁止复用旧 PASS 缓存（含部分解析与 URL 放行）', async (t) => {
  const root = await setupMiniRepo(t);
  const featureDir = path.join(root, '.scratch', 'sh-cd');
  const state = await initFeatureState(root, featureDir, ['src']);
  const oid = await computeCodeTreeOid(root, state.scopes);
  await fs.mkdir(path.join(root, '.scratch/sh-cd/scripts'), { recursive: true });
  await fs.mkdir(path.join(root, 'scripts'), { recursive: true });
  const prep = path.join(root, 'scripts/prep.mjs');
  const probe = path.join(root, '.scratch/sh-cd/scripts/probe.mjs');
  await fs.writeFile(prep, 'console.log("prep ok");\n');
  await fs.writeFile(probe, 'console.log("[TC-1] PASS 实测：ok");\n');
  const argv = ['sh', '-c', 'cd .scratch/sh-cd && node scripts/probe.mjs'];

  const r1 = await runCommandCached(root, featureDir, state, { label: 'browser-sh', kind: 'browser', argv, codeTreeOid: oid });
  assert.equal(r1.exitCode, 0);

  // 仅改脚本内容（argv 与 codeTreeOid 均不变），必须真实重跑并转红
  await fs.writeFile(probe, 'console.log("[TC-1] FAIL 严重回归");\nprocess.exit(1);\n');
  const r2 = await runCommandCached(root, featureDir, state, { label: 'browser-sh', kind: 'browser', argv, codeTreeOid: oid });
  assert.equal(r2.cacheHit, false, '解析不到任何脚本内容时禁止复用旧缓存');
  assert.equal(r2.exitCode, 1, '脚本改坏后必须真实重跑并转红');

  // R5 复合命令部分可解析（prep.mjs 可读 + cd 后 probe2.mjs 不可读）：存在未解析脚本时同样禁止复用缓存
  const probe2 = path.join(root, '.scratch/sh-cd/scripts/probe2.mjs');
  await fs.writeFile(probe2, 'console.log("[TC-1] PASS ok");\n');
  const mixedArgv = ['sh', '-c', 'node scripts/prep.mjs && cd .scratch/sh-cd && node scripts/probe2.mjs'];
  const m1 = await runCommandCached(root, featureDir, state, { label: 'browser-mixed', kind: 'browser', argv: mixedArgv, codeTreeOid: oid });
  assert.equal(m1.exitCode, 0);
  await fs.writeFile(probe2, 'console.log("[TC-1] FAIL 混合脚本回归");\nprocess.exit(1);\n');
  const m2 = await runCommandCached(root, featureDir, state, { label: 'browser-mixed', kind: 'browser', argv: mixedArgv, codeTreeOid: oid });
  assert.equal(m2.cacheHit, false, '存在未解析脚本 token 时禁止复用旧 PASS 缓存');
  assert.equal(m2.exitCode, 1);

  // 反向：含 http URL 的内联脚本不得被误判为 unresolved，第二次必须命中缓存
  const urlArgv = [process.execPath, '-e', 'console.log("PASS http://localhost:3000/app.js")'];
  const u1 = await runCommandCached(root, featureDir, state, { label: 'browser-url', kind: 'browser', argv: urlArgv, codeTreeOid: oid });
  assert.equal(u1.exitCode, 0);
  const u2 = await runCommandCached(root, featureDir, state, { label: 'browser-url', kind: 'browser', argv: urlArgv, codeTreeOid: oid });
  assert.equal(u2.cacheHit, true, 'http URL 中的 .js 后缀不得破坏内联脚本缓存');
});

test('Falsify-18(引擎豁免): nonProcessScriptPaths 严格按路径边界生效，不越界豁免同前缀过程脚本', async (t) => {
  const root = await setupMiniRepo(t);
  await fs.mkdir(path.join(root, 'tooling/scripts/qa'), { recursive: true });
  await fs.mkdir(path.join(root, 'scripts'), { recursive: true });
  const guard = 'export function guard(a) {\n  if (!a) return;\n  return a;\n}\n';
  await fs.writeFile(path.join(root, 'tooling/scripts/qa/engine.mjs'), guard);
  await fs.writeFile(path.join(root, 'tooling/scripts/qa-verify-billing.mjs'), guard);
  await fs.writeFile(path.join(root, 'scripts/probe.mjs'), guard);
  const lineMap = new Map([
    ['tooling/scripts/qa/engine.mjs', new Set([2])],
    ['tooling/scripts/qa-verify-billing.mjs', new Set([2])],
    ['scripts/probe.mjs', new Set([2])],
  ]);
  const countSkips = (res) => res.errors.filter((e) => e.code === 'CONDITIONAL_SKIP_IN_SCRIPT');

  // 正向：声明豁免目录后仅目录内引擎卫语句放行，同前缀 qa-verify-billing.mjs 与过程脚本均必须被拦截
  const exempt = await runDiffAstLint(root, {
    changedFiles: ['tooling/scripts/qa/engine.mjs', 'tooling/scripts/qa-verify-billing.mjs', 'scripts/probe.mjs'],
    changedLineMap: lineMap,
    plugin: { nonProcessScriptPaths: ['tooling/scripts/qa'] },
  });
  const exemptFiles = countSkips(exempt).map((e) => e.file).sort();
  assert.deepEqual(exemptFiles, ['scripts/probe.mjs', 'tooling/scripts/qa-verify-billing.mjs'], '同前缀 qa-verify-billing.mjs 不得被目录前缀越界豁免');

  // 校验本仓真实插件同样拦截自定义 qa-* 过程脚本
  const realPlugin = await loadProjectRules(REPO_ROOT);
  const realCheck = await runDiffAstLint(root, {
    changedFiles: ['tooling/scripts/qa-verify-billing.mjs'],
    changedLineMap: new Map([['tooling/scripts/qa-verify-billing.mjs', new Set([2])]]),
    plugin: realPlugin,
  });
  assert.equal(countSkips(realCheck).length, 1, '真实 qa-rules 插件必须拦截自定义 qa-* 过程脚本');

  // 反向一：未声明豁免时三条均被拦截，防止豁免退化为全局开关
  const noExempt = await runDiffAstLint(root, {
    changedFiles: ['tooling/scripts/qa/engine.mjs', 'tooling/scripts/qa-verify-billing.mjs', 'scripts/probe.mjs'],
    changedLineMap: lineMap,
    plugin: {},
  });
  assert.equal(countSkips(noExempt).length, 3, '未声明豁免时三条都必须被拦截');

  // 反向二：豁免前缀不得越界覆盖非 qa 家族的过程脚本
  const narrow = await runDiffAstLint(root, {
    changedFiles: ['scripts/probe.mjs'],
    changedLineMap: new Map([['scripts/probe.mjs', new Set([2])]]),
    plugin: { nonProcessScriptPaths: ['tooling/scripts/qa'] },
  });
  assert.equal(countSkips(narrow).length, 1, '豁免前缀不得越界覆盖过程脚本');
});

test('Falsify-19(M17): 同 cacheKey 强制重跑仍失败时不得覆写 firstFail 历史日志', async (t) => {
  const root = await setupMiniRepo(t);
  const featureDir = path.join(root, '.scratch', 'firstfail');
  const state = await initFeatureState(root, featureDir, ['src']);
  const oid = await computeCodeTreeOid(root, state.scopes);
  await fs.mkdir(featureDir, { recursive: true });
  const marker = path.join(featureDir, 'marker.txt');
  const probe = path.join(featureDir, 'probe.mjs');
  // marker.txt 不是脚本扩展名，不参与 scriptSha；改它可在同 cacheKey 下制造不同输出
  await fs.writeFile(probe, 'import fs from "node:fs";\nconsole.log("[TC-1] FAIL " + fs.readFileSync(process.argv[2], "utf8").trim());\nprocess.exit(1);\n');
  await fs.writeFile(marker, 'FIRST');
  const argv = [process.execPath, probe, marker];

  const r1 = await runCommandCached(root, featureDir, state, { label: 'browser-ff', kind: 'browser', argv, codeTreeOid: oid });
  assert.equal(r1.exitCode, 1);
  const firstFailLog = path.join(featureDir, state.commands['browser-ff'].firstFail.log);

  await fs.writeFile(marker, 'SECOND');
  const r2 = await runCommandCached(root, featureDir, state, { label: 'browser-ff', kind: 'browser', argv, codeTreeOid: oid, freshBrowser: true });
  assert.equal(r2.cacheHit, false, 'freshBrowser 必须真实重跑');
  assert.equal(r2.cacheKey, r1.cacheKey, 'argv 与脚本内容均未变时必须同 cacheKey');
  const preserved = await fs.readFile(firstFailLog, 'utf8');
  assert.match(preserved, /FIRST/, 'firstFail 历史日志必须保留首轮失败现场');
  assert.equal(/SECOND/.test(preserved), false, '同 cacheKey 的重跑不得覆写 firstFail 日志');
  assert.notEqual(state.commands['browser-ff'].latest.log, state.commands['browser-ff'].firstFail.log, '重跑日志必须落到独立文件');
});

test('Falsify-20(H6): 浏览器零 fail-open 必须拦截大写 FAIL 标记各形态与非零 failed 计数，且不误判真实通过态输出', async (t) => {
  const root = await setupMiniRepo(t);
  const featureDir = path.join(root, '.scratch', 'h6');
  const state = await initFeatureState(root, featureDir, ['src']);
  const oid = await computeCodeTreeOid(root, state.scopes);
  await fs.mkdir(featureDir, { recursive: true });
  const variants = [
    ['h6-line', '[TC-1] FAIL 断言失败'],
    ['h6-failed', 'FAILED: 断言失败'],
    ['h6-timestamp', '2026-12-09 12:00 FAIL 断言失败'],
    ['h6-symbol', '✗ FAIL 断言失败'],
    ['h6-case', 'fAIL 断言失败'],
    ['h6-count', 'Tests  68 passed | 12 failed'],
    ['h6-prefixed-partial', '[TC-1] PASS 首页校验通过\n[TC-2] 状态异常\n=== 浏览器验收结果：1/2 通过 ==='],
    ['h6-tongguo-before', '=== 验收：通过 1/2 ==='],
    ['h6-xiang-tongguo', '1/2 项通过'],
  ];
  for (const [label, text] of variants) {
    const r = await runCommandCached(root, featureDir, state, {
      label, kind: 'browser', argv: [process.execPath, '-e', `console.log(${JSON.stringify(text)})`], codeTreeOid: oid,
    });
    assert.equal(r.exitCode, 1, `${label} 形态的静默 FAIL 必须转红`);
  }
  // 反向：真实探针的通过态输出常含小写 failed 散文、0 failed 计数、非汇总分数或全通过汇总，一律不得误红
  const benign = [
    ['h6-benign-prose', 'Clicking on failed case item to expand trace...'],
    ['h6-benign-zero', 'Tests  70 passed | 0 failed'],
    ['h6-benign-cn', '上游限流 → failed、无附件，给出可读提示'],
    ['h6-benign-failopen', '[evaluator] 质检执行异常或超时，Fail-open 放行'],
    ['h6-benign-pass', '[TC-1] PASS 实测：页面无生成失败或错误重试提示'],
    ['h6-benign-progress', '[TC-1] PASS 实测：进度条 1/2 显示通过'],
    ['h6-benign-full-cn', '=== 验收：通过 2/2 ==='],
    ['h6-benign-full-tail', '[TC-1] PASS 全部 2/2 通过'],
  ];
  for (const [label, text] of benign) {
    const r = await runCommandCached(root, featureDir, state, {
      label, kind: 'browser', argv: [process.execPath, '-e', `console.log(${JSON.stringify(text)})`], codeTreeOid: oid,
    });
    assert.equal(r.exitCode, 0, `${label} 形态的通过态输出不得误判转红`);
  }
  const pass = await runCommandCached(root, featureDir, state, {
    label: 'h6-pass', kind: 'browser', argv: [process.execPath, '-e', 'console.log("[TC-1] PASS 全部通过")'], codeTreeOid: oid,
  });
  assert.equal(pass.exitCode, 0, '正常 PASS 日志不得误判');
});

test('Falsify-21(H2): 变异缓存键必须纳入测试的传递依赖，只改 helper 后不得命中旧缓存', async (t) => {
  const root = await setupMiniRepo(t);
  const featureDir = path.join(root, '.scratch', 'mut-transitive');
  const cacheFile = path.join(featureDir, '_qa', 'mutation-cache.json');
  await fs.writeFile(path.join(root, 'src/calc.ts'), 'export function evalLogic(n: number) {\n  if (n >= 10) return n * 3;\n  return n;\n}\n');
  await fs.writeFile(path.join(root, 'src/fixture.ts'), 'export const EXPECT = 33;\n');
  await fs.writeFile(path.join(root, 'src/calc.test.mjs'), [
    'import assert from "node:assert/strict";',
    'import { evalLogic } from "./calc.ts";',
    'import { EXPECT } from "./fixture.ts";',
    'assert.equal(evalLogic(11), EXPECT);',
  ].join('\n'));
  let runnerCalls = 0;
  const plugin = {
    mutationConfig: {
      inScope: ['src/'], workspacePackages: ['packages/'], packageRoot: '.',
      resolveTests: async (rel) => (rel === 'src/calc.ts' ? ['src/calc.test.mjs'] : []),
      runner: async (sandboxDir, testArgs, runProc) => { runnerCalls += 1; return runProc(process.execPath, ['--experimental-strip-types', testArgs[0]], sandboxDir); },
    },
  };
  const args = { changedFiles: ['src/calc.ts'], changedLineMap: new Map([['src/calc.ts', new Set([2])]]), plugin, codeTreeOid: 'b'.repeat(40), cacheFile };

  await runMutationGate(root, args);
  assert.equal(runnerCalls, 1, '冷跑必须真实执行');
  runnerCalls = 0;
  await runMutationGate(root, args);
  assert.equal(runnerCalls, 0, '同树同测试必须命中缓存');

  // 只改测试的传递依赖 fixture.ts：测试文件本身与目标文件均不变，旧实现会命中旧缓存
  await fs.writeFile(path.join(root, 'src/fixture.ts'), 'export const EXPECT = 99;\n');
  runnerCalls = 0;
  const m3 = await runMutationGate(root, args);
  assert.equal(runnerCalls, 1, '改测试的传递依赖后必须真实重跑');
  assert.notEqual(m3.summary.details[0].cacheHit, true, '不得命中旧缓存');

  // R7a：ESM TypeScript 常见的 ./fixture.js -> ./fixture.ts 扩展名映射同样不得漏过缓存失效
  await fs.writeFile(path.join(root, 'src/calc.esm.test.ts'), 'import assert from "node:assert/strict";\nimport { evalLogic } from "./calc.js";\nimport { EXPECT } from "./fixture.js";\nassert.equal(evalLogic(11), EXPECT);\n');
  const esmPlugin = {
    mutationConfig: {
      ...plugin.mutationConfig,
      resolveTests: async (rel) => (rel === 'src/calc.ts' ? ['src/calc.esm.test.ts'] : []),
    },
  };
  const esmArgs = { ...args, plugin: esmPlugin };
  runnerCalls = 0;
  await runMutationGate(root, esmArgs);
  assert.equal(runnerCalls, 1);
  await fs.writeFile(path.join(root, 'src/fixture.ts'), 'export const EXPECT = 123;\n');
  runnerCalls = 0;
  const m4 = await runMutationGate(root, esmArgs);
  assert.equal(runnerCalls, 1, 'ESM .js -> .ts 扩展名导入修改真实 .ts 文件后必须穿透变异缓存');
  assert.notEqual(m4.summary.details[0].cacheHit, true);
});

test('Falsify-22(H5): deliveryEnv 必须覆盖 npm/pnpm/turbo 各类 build 与 next 直呼，且排除 vitest 测试命令', async () => {
  const plugin = await loadProjectRules(REPO_ROOT);
  for (const cmd of ['pnpm build', 'pnpm turbo build', 'next build', 'npm run build', 'pnpm run build', 'turbo run build', 'turbo build', 'turbo build --filter=@repo/web', 'pnpm --filter @repo/web build', 'pnpm -F @repo/web build']) {
    assert.deepEqual(plugin.deliveryEnv({ command: cmd }), { NEXT_DIST_DIR: '.next-qa-build' }, `${cmd} 必须注入隔离构建目录`);
  }
  for (const cmd of ['pnpm test', 'pnpm lint', 'pnpm vitest run src/build.test.ts', 'node -e "console.log(1)"']) {
    assert.deepEqual(plugin.deliveryEnv({ command: cmd }), {}, `${cmd} 不得注入`);
  }
});
