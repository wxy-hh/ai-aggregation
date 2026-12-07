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
    assert.equal(r1Lint.errors.filter((e) => e.code === 'TOUCH_TARGET_LT_44' || e.code === 'UNGUARDED_GLOBAL_ESC').length, 5);
  }
});

test('Falsify-5(真实单包变异门禁): apps/web/src 批删单测 3 文件全击杀零逃逸、墙钟 ≤25s 且 .git/index 零污染', async () => {
  const plugin = await loadProjectRules(REPO_ROOT);
  const indexBefore = sha256(await fs.readFile(path.join(REPO_ROOT, '.git/index')));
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
  const indexAfter = sha256(await fs.readFile(path.join(REPO_ROOT, '.git/index')));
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
