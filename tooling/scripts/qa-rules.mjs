import { readFile, stat } from 'node:fs/promises';
import { readdirSync, existsSync } from 'node:fs';
import path from 'node:path';

/**
 * 项目级 QA 规则插件（AI-Aggregation pnpm Monorepo，Schema 7）。
 * 定义并发预检命令、受影响测试分组与单包 vitest 沙箱变异运行器。
 */

/** QA 引擎源码路径前缀（用于混改拦截与自检路由） */
export const enginePaths = ['tooling/scripts/qa', '.claude/skills/setup-qa-workflow/templates/scripts/qa'];

/** 单包源码变异作用域：Web 应用核心源码 */
const SCOPE_DIRS = ['apps/web/src', 'apps/worker/src', 'packages/shared/src', 'packages/db/src', 'packages/queue/src', 'packages/redis/src'];
const PKG_ROOT = 'apps/web';
const WORKSPACE_PKGS = ['packages/shared/', 'packages/db/', 'packages/queue/', 'packages/redis/', 'packages/logger/'];
const GENERIC_STEMS = new Set(['index', 'page', 'route', 'layout', 'loading', 'error', 'types', 'utils', 'constants']);

const TEST_TEXT_CACHE = new Map();

async function readCachedTestText(root, relPath) {
  const full = path.join(root, relPath);
  const st = await stat(full).catch(() => null);
  if (!st?.isFile()) return '';
  const cached = TEST_TEXT_CACHE.get(full);
  if (cached && cached.mtimeMs === st.mtimeMs) return cached.content;
  const content = await readFile(full, 'utf8').catch(() => '');
  TEST_TEXT_CACHE.set(full, { mtimeMs: st.mtimeMs, content });
  return content;
}

/** 各测试文件所属包目录（决定运行 vitest 时的 cwd） */
function packageOfTest(relPath) {
  const m = relPath.match(/^(apps\/(?:web|worker)|packages\/(?:shared|db|queue|redis))\/(.+)$/);
  return m ? { pkgDir: m[1], relInPkg: m[2] } : null;
}

/** 收集主仓包内全部单测文件 */
function collectTestsSync(root) {
  const results = [];
  const dirs = SCOPE_DIRS.filter((d) => existsSync(path.join(root, d)));
  for (const dirRel of dirs) {
    const stack = [dirRel];
    while (stack.length) {
      const cur = stack.pop();
      for (const e of readdirSync(path.join(root, cur), { withFileTypes: true })) {
        const rel = `${cur}/${e.name}`;
        if (e.isDirectory()) {
          if (!['node_modules', 'dist', '.next'].includes(e.name)) stack.push(rel);
        } else if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(e.name)) {
          results.push(rel);
        }
      }
    }
  }
  return results.sort();
}

/** 在沙箱或主仓中解析可用的 vitest 入口脚本 */
function resolveVitestBin(cwdAbs, rootAbs) {
  for (const candidate of [
    path.join(cwdAbs, 'node_modules/vitest/vitest.mjs'),
    path.join(rootAbs, 'node_modules/vitest/vitest.mjs'),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  const storeDirs = [path.join(cwdAbs, '../../node_modules/.pnpm'), path.join(rootAbs, 'node_modules/.pnpm')];
  for (const store of storeDirs) {
    if (!existsSync(store)) continue;
    for (const name of readdirSync(store)) {
      if (name.startsWith('vitest@')) {
        const entry = path.join(store, name, 'node_modules/vitest/vitest.mjs');
        if (existsSync(entry)) return entry;
      }
    }
  }
  return null;
}

export const extraDbPackages = [];

export const nonProcessScriptPaths = [
  'tooling/scripts/qa',
  'tooling/scripts/qa-rules.mjs',
  'tooling/scripts/qa-browser-helper.mjs',
  'tooling/scripts/qa-worktree.mjs',
  '.scratch/',
];

export const reuseCommandAliases = {};

export const mutationConfig = {
  inScope: SCOPE_DIRS,
  workspacePackages: WORKSPACE_PKGS,
  packageRoot: '.',
  sandboxSkip: ['node_modules', 'dist', '.next', '.turbo', 'coverage', '.git', '.claude', '.oil-ui', 'docs'],
  async resolveTests(relPath, root) {
    const pkg = packageOfTest(relPath);
    if (!pkg) return [];
    const allTests = collectTestsSync(root).filter((t) => t.startsWith(`${pkg.pkgDir}/`));
    const stem = path.posix.basename(relPath).replace(/\.[cm]?[jt]sx?$/, '');
    const dir = path.posix.dirname(relPath);
    const tier1 = [];
    const tier2 = [];
    const tier3 = [];
    for (const t of allTests) {
      const base = path.posix.basename(t);
      if (t.startsWith(`${dir}/`) && (base.startsWith(`${stem}.test.`) || base.startsWith(`${stem}.spec.`))) {
        tier1.unshift(t);
        continue;
      }
      if (t.startsWith(`${dir}/`) && base.startsWith(`${stem}.`)) {
        tier1.push(t);
        continue;
      }
      const txt = await readCachedTestText(root, t);
      if (!txt) continue;
      if (t.startsWith(`${dir}/`) && (txt.includes(`'./${stem}'`) || txt.includes(`"./${stem}"`) || txt.includes(`./${stem}.`))) {
        tier2.push(t);
        continue;
      }
      if (!GENERIC_STEMS.has(stem) && (txt.includes(`/${stem}'`) || txt.includes(`/${stem}"`))) {
        tier3.push(t);
      }
    }
    return [...new Set([...tier1, ...tier2, ...tier3])].slice(0, 6);
  },
  async runner(sandboxAbs, testRelPaths, runProcess) {
    const grouped = new Map();
    for (const rel of testRelPaths) {
      const p = packageOfTest(rel);
      if (!p) continue;
      const cwdAbs = path.join(sandboxAbs, p.pkgDir);
      if (!grouped.has(cwdAbs)) grouped.set(cwdAbs, []);
      grouped.get(cwdAbs).push(p.relInPkg);
    }
    for (const [cwdAbs, relTargets] of grouped) {
      const bin = resolveVitestBin(cwdAbs, sandboxAbs);
      if (!bin) return { exitCode: 1, stdout: '', stderr: `vitest 入口未找到（cwd=${cwdAbs}）`, durationMs: 0 };
      const res = await runProcess(process.execPath, [bin, 'run', ...relTargets], cwdAbs);
      if (res.exitCode !== 0) return res;
    }
    return { exitCode: 0, stdout: '', stderr: '', durationMs: 0 };
  },
};

export async function checkCommands({ root, changedFiles }) {
  const cmds = [];
  const typechecks = new Set();
  for (const f of changedFiles) {
    if (f.startsWith('apps/web/')) typechecks.add('apps/web');
    else if (f.startsWith('apps/worker/')) typechecks.add('apps/worker');
    else if (f.startsWith('packages/db/')) typechecks.add('packages/db');
    else if (f.startsWith('packages/shared/')) typechecks.add('packages/shared');
  }
  for (const pkgDir of [...typechecks].sort()) {
    cmds.push({ label: `typecheck:${pkgDir}`, kind: 'check', argv: ['pnpm', '--dir', pkgDir, 'typecheck'] });
  }

  const affectedByPkg = new Map();
  const addTest = (t) => {
    const p = packageOfTest(t);
    if (!p || !existsSync(path.join(root, t))) return;
    if (!affectedByPkg.has(p.pkgDir)) affectedByPkg.set(p.pkgDir, new Set());
    affectedByPkg.get(p.pkgDir).add(p.relInPkg);
  };
  for (const f of changedFiles) {
    if (SCOPE_DIRS.some((d) => f.startsWith(d)) && /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(f)) addTest(f);
  }
  for (const f of changedFiles) {
    if (!SCOPE_DIRS.some((d) => f.startsWith(d)) || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(f) || !/\.[cm]?[jt]sx?$/.test(f)) continue;
    for (const t of await mutationConfig.resolveTests(f, root)) addTest(t);
  }
  for (const [pkgDir, targets] of [...affectedByPkg.entries()].sort()) {
    cmds.push({ label: `affected_tests:${pkgDir}`, kind: 'check', argv: ['pnpm', '--dir', pkgDir, 'exec', 'vitest', 'run', ...[...targets].sort()] });
  }
  return cmds;
}

export function astRules() {
  return [];
}

export async function probeEnvironment() {
  return { ok: true, checks: [] };
}
