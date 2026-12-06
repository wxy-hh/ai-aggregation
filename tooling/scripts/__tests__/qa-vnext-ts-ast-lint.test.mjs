import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  analyzeScriptAst,
  analyzeTestFileAst,
  detectDeadExports,
  hasAstPredicateNearLine,
  loadHostTypeScript,
  runAstLint,
} from '../qa-vnext/ts-ast-lint.mjs';

const REPO_ROOT = path.resolve('.');
const CLI_PATH = path.resolve('tooling/scripts/qa-vnext/cli.mjs');

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

async function createTempRepo(prefix = 'qa-vnext-ast-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.email', 'qa-vnext@example.com']);
  git(dir, ['config', 'user.name', 'QA vNext AST Test']);
  return dir;
}

async function writeRepoFile(root, rel, content) {
  const abs = path.join(root, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content);
  return abs;
}

test('Phase3-1: loadHostTypeScript 自动探测宿主 TS 并在非 TS 仓平滑降级且保留凭据检测', async (t) => {
  const ts = loadHostTypeScript(REPO_ROOT);
  assert.ok(ts && typeof ts.createSourceFile === 'function', '应成功加载宿主 TypeScript Compiler API');

  // 模拟无 typescript 的非 TS 仓降级路径
  const root = await createTempRepo();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await writeRepoFile(root, '.scratch/demo/scripts/leak.mjs', 'console.log("Authorization: Bearer secret_token_1234567890abcdef");\n'); // qa-lint-ignore CREDENTIAL_LEAK
  git(root, ['add', '-f', '.scratch/demo/scripts/leak.mjs']);
  git(root, ['commit', '-m', 'init']);

  const report = await runAstLint(root, path.join(root, '.scratch/demo'), {
    scriptFiles: ['scripts/leak.mjs'],
    forceNoTs: true,
  });
  assert.equal(report.mode, 'fallback');
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => e.code === 'CREDENTIAL_LEAK'));
});

test('Phase3-2: AST 精准拦截 B1-V1 弱断言与恒真伪断言，对真实断言与注释零误报', () => {
  const ts = loadHostTypeScript(REPO_ROOT);
  const b1v1Mutated = `
    import { it, expect } from 'vitest';
    // expect(true).toBe(true); 注释中的伪断言不得误报
    it('TC07-1: 基准配置下前置规划节点被触发', async () => {
      const adapter = createRealAgentAdapter(BASELINE_ABLATION_CONFIG);
      const execution = await adapter.executeCase(PLANNING_CASE);
      expect(execution).toBeDefined();
      expect(Array.isArray(execution.traceEvents)).toBe(true);
    });
  `;
  const mutRes = analyzeTestFileAst(ts, 'real-adapter.test.ts', b1v1Mutated);
  assert.equal(mutRes.errors.length, 0);
  assert.equal(mutRes.warnings.length, 1);
  assert.equal(mutRes.warnings[0].code, 'WEAK_ASSERTION');
  assert.match(mutRes.warnings[0].title, /TC07-1/);

  const b1v1Clean = `
    import { it, expect } from 'vitest';
    it('TC07-1: 基准配置下前置规划节点被触发', async () => {
      const adapter = createRealAgentAdapter(BASELINE_ABLATION_CONFIG);
      await adapter.executeCase(PLANNING_CASE);
      expect(generateTextMock.mock.calls.length).toBeGreaterThanOrEqual(1);
      const planningCall = generateTextMock.mock.calls[0][0];
      expect(JSON.stringify(planningCall.messages)).toContain('请针对以下用户请求制定阶段执行计划');
    });
  `;
  const cleanRes = analyzeTestFileAst(ts, 'real-adapter.test.ts', b1v1Clean);
  assert.equal(cleanRes.errors.length, 0);
  assert.equal(cleanRes.warnings.length, 0);

  // 恒真伪断言必须 ERROR 级拦截
  const pseudo = `
    it('fake', () => {
      expect(true).toBe(true);
      check(true);
    });
  `;
  const pseudoRes = analyzeTestFileAst(ts, 'fake.test.ts', pseudo);
  assert.ok(pseudoRes.errors.filter((e) => e.code === 'PSEUDO_ASSERTION').length >= 2);
});

test('Phase3-3: AST 孤立导出检测左移捕获 B1-C3 死代码，不误报被引用符号与 Next.js 路由导出', async (t) => {
  const root = await createTempRepo();
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  await writeRepoFile(root, 'tooling/eval/ablation.ts', [
    'export function validateAblationGroups(groups: unknown[]) { return groups.length > 0; }',
    'export function estimateAblationLatencyBias(v: string) { return v === "a" ? 180 : -30; }',
  ].join('\n'));
  await writeRepoFile(root, 'tooling/eval/runner.ts', [
    "import { validateAblationGroups } from './ablation.js';",
    'console.log(validateAblationGroups([]));',
  ].join('\n'));
  await writeRepoFile(root, 'apps/web/src/app/api/demo/route.ts', [
    'export async function GET() { return new Response("ok"); }',
    'export default function handler() {}',
  ].join('\n'));
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'init']);

  const ts = loadHostTypeScript(REPO_ROOT);
  const dead = await detectDeadExports(ts, root, [
    'tooling/eval/ablation.ts',
    'apps/web/src/app/api/demo/route.ts',
  ]);
  assert.equal(dead.length, 1);
  assert.equal(dead[0].code, 'DEAD_EXPORT');
  assert.equal(dead[0].symbol, 'estimateAblationLatencyBias');
});

test('Phase3-4: 过程脚本 AST 扫描拦截认证绕过与条件跳过，放行注释与普通变量，标注响应注入', () => {
  const ts = loadHostTypeScript(REPO_ROOT);

  const badScript = `
    import { db } from '@repo/db';
    // const password = "not a leak in comment";
    const PASS_LABEL = 'PASS';
    await context.addCookies([{ name: 'sid', value: 'x' }]);
    await page.route('**/api/chat', (route) => route.fulfill({ status: 200 }));
    if (ready) {
      console.log('[TC01-1] PASS 实测：ok');
    }
  `;
  const res = analyzeScriptAst(ts, 'scripts/bad.mjs', badScript);
  assert.ok(res.errors.some((e) => e.code === 'AUTH_BYPASS_IN_SCRIPT' && /@repo\/db/.test(e.message)));
  assert.ok(res.errors.some((e) => e.code === 'AUTH_BYPASS_IN_SCRIPT' && /addCookies/.test(e.message)));
  assert.ok(res.errors.some((e) => e.code === 'CONDITIONAL_MARKER_SKIP'));
  assert.ok(res.warnings.some((w) => w.code === 'RESPONSE_INJECTION'));

  // 正常脚本零 ERROR
  const goodScript = `
    const PASS_LABEL = '通过';
    if (!ok) {
      console.error('[TC01-1] FAIL 未就绪');
      process.exit(1);
    }
    console.log('[TC01-1] PASS 实测：已渲染');
  `;
  const goodRes = analyzeScriptAst(ts, 'scripts/good.mjs', goodScript);
  assert.equal(goodRes.errors.length, 0, JSON.stringify(goodRes.errors));
  assert.equal(goodRes.warnings.length, 0);
});

test('Phase3-5: hasAstPredicateNearLine 封堵 :1 敷衍并验证 CLI lint 端到端退出码', async (t) => {
  const ts = loadHostTypeScript(REPO_ROOT);
  const src = [
    "import { expect, it } from 'vitest';",
    'const helper = 1;',
    'const helper2 = 2;',
    'const helper3 = 3;',
    'const helper4 = 4;',
    'const helper5 = 5;',
    'const helper6 = 6;',
    "it('real test', () => {",
    '  expect(helper + helper2).toBe(3);',
    '});',
  ].join('\n');

  // 第 1 行是 import，严禁借 ±5 行或敷衍通过
  assert.equal(hasAstPredicateNearLine(ts, 'a.test.ts', src, 1), false);
  // 第 9 行命中真实 expect 谓词
  assert.equal(hasAstPredicateNearLine(ts, 'a.test.ts', src, 9), true);

  // CLI lint 端到端测试
  const root = await createTempRepo();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await writeRepoFile(root, 'src/clean.ts', 'export const ok = 1;\n');
  await writeRepoFile(root, 'src/clean.test.ts', "import { ok } from './clean.js';\nit('ok', () => { expect(ok).toBe(1); });\n");
  await writeRepoFile(root, '.scratch/f1/scripts/bad.mjs', "import { db } from '@repo/db';\nconsole.log(db);\n");
  git(root, ['add', 'src/clean.ts', 'src/clean.test.ts']);
  git(root, ['commit', '-m', 'init']);

  // 先 init 建立 scope.json
  const initRes = spawnSync(process.execPath, [CLI_PATH, 'init', '.scratch/f1', '--', 'src'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(initRes.status, 0, initRes.stderr);

  // 运行 lint：因 scripts/bad.mjs 导入 @repo/db 应返回非 0 退出码
  const lintFail = spawnSync(process.execPath, [CLI_PATH, 'lint', '.scratch/f1', '--json'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(lintFail.status, 1);
  const parsedFail = JSON.parse(lintFail.stdout);
  assert.equal(parsedFail.ok, false);
  assert.ok(parsedFail.errors.some((e) => e.code === 'AUTH_BYPASS_IN_SCRIPT'));

  // 移除坏脚本后应返回 exit 0
  await fs.rm(path.join(root, '.scratch/f1/scripts/bad.mjs'));
  const lintPass = spawnSync(process.execPath, [CLI_PATH, 'lint', '.scratch/f1', '--json'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(lintPass.status, 0, lintPass.stderr);
  assert.equal(JSON.parse(lintPass.stdout).ok, true);
});
