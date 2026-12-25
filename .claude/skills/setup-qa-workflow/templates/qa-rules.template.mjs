import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * 项目级 QA 规则插件（由 /setup-qa-workflow 生成，Schema 7）。
 * 按项目结构定义并发预检命令、单包变异作用域与可选领域 AST / 环境探活规则。
 */

/** QA 引擎源码路径前缀（用于混改拦截与自检路由） */
export const enginePaths = ['tooling/scripts/qa', '.claude/skills/setup-qa-workflow/templates/scripts/qa'];

const SCOPE_DIRS = __IN_SCOPE__;
const PKG_ROOT = '__PACKAGE_ROOT__';
const WORKSPACE_PKGS = __WORKSPACE_PACKAGES__;
const BASE_CHECK_COMMANDS = __CHECK_COMMANDS__;
const GENERIC_STEMS = new Set(['index', 'page', 'route', 'layout', 'loading', 'error', 'types', 'utils', 'constants']);

const TEST_TEXT_CACHE = new Map();

/** 带 mtimeMs 校验的进程内测试文本缓存，消除重复读盘开销 */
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

async function collectTests(root) {
  const results = [];
  for (const dirRel of SCOPE_DIRS) {
    const startDir = path.join(root, dirRel);
    const walk = async (dir) => {
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== 'node_modules' && e.name !== 'dist' && e.name !== '.next') await walk(full);
        } else if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(e.name)) {
          results.push(path.posix.relative(root.replaceAll('\\', '/'), full.replaceAll('\\', '/')));
        }
      }
    };
    await walk(startDir);
  }
  return results;
}

export const extraDbPackages = [];

/**
 * 非过程脚本路径前缀：QA 引擎自身与本插件的正常卫语句不适用「过程脚本禁止静默跳过」规则。
 * 规则本意是拦截验证与探针脚本用条件跳过验证步骤；引擎模块的控制流不属于验证步骤。
 * 仅豁免 CONDITIONAL_SKIP_IN_SCRIPT，AUTH_BYPASS_IN_SCRIPT 与 DEAD_EXPORT、变异门禁口径保持不变。
 */
export const nonProcessScriptPaths = [
  'tooling/scripts/qa',
  'tooling/scripts/qa-rules.mjs',
  'tooling/scripts/qa-browser-helper.mjs',
  'tooling/scripts/qa-worktree.mjs',
];

export const reuseCommandAliases = {};

export const mutationConfig = {
  inScope: SCOPE_DIRS,
  workspacePackages: WORKSPACE_PKGS,
  packageRoot: PKG_ROOT,
  async resolveTests(relPath, root) {
    const allTests = await collectTests(root);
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
  __MUTATION_RUNNER__
};

export async function checkCommands({ root, changedFiles }) {
  const cmds = BASE_CHECK_COMMANDS.map((c) => ({ ...c, kind: 'check' }));
  const affected = new Set(
    changedFiles.filter((f) => SCOPE_DIRS.some((d) => f.startsWith(d)) && /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(f)),
  );
  if (root) {
    for (const f of changedFiles) {
      if (!SCOPE_DIRS.some((d) => f.startsWith(d)) || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(f) || !/\.[cm]?[jt]sx?$/.test(f)) continue;
      for (const t of await mutationConfig.resolveTests(f, root)) affected.add(t);
    }
  }
  const testArgvPrefix = __AFFECTED_TEST_ARGV__;
  if (affected.size && Array.isArray(testArgvPrefix) && testArgvPrefix.length) {
    const relTargets = PKG_ROOT === '.' ? [...affected] : [...affected].map((f) => path.posix.relative(PKG_ROOT, f));
    cmds.push({ label: 'affected_tests', kind: 'check', argv: [...testArgvPrefix, ...relTargets] });
  }
  return cmds;
}

/** 项目级 Diff-Scoped AST 扩展规则（可按需补充领域红线） */
export function astRules() {
  return [];
}

/** 项目级环境探活（可按需检测本地数据库或开发服务端口） */
export async function probeEnvironment() {
  return { ok: true, checks: [] };
}

/** 读取工作区包名 → 相对目录映射（优先 pnpm-workspace.yaml，回退 package.json workspaces），供构建互斥锁解析 --filter */
export async function readWorkspacePackageMap(root) {
  const map = {};
  const patterns = [];
  const yamlRaw = await readFile(path.join(root, 'pnpm-workspace.yaml'), 'utf8').catch(() => null);
  if (yamlRaw) {
    for (const line of yamlRaw.split('\n')) {
      const m = line.match(/^\s*-\s*['"]?([^'"\s#]+)['"]?/);
      if (m && !m[1].startsWith('!')) patterns.push(m[1].replace(/\/+$/, ''));
    }
  }
  if (!patterns.length) {
    const rootPkgRaw = await readFile(path.join(root, 'package.json'), 'utf8').catch(() => null);
    const ws = rootPkgRaw ? JSON.parse(rootPkgRaw).workspaces : null;
    if (Array.isArray(ws)) patterns.push(...ws);
    else if (ws?.packages) patterns.push(...ws.packages);
  }
  for (const pattern of patterns) {
    if (pattern.includes('**')) continue;
    const dirPattern = pattern.replace(/^\.\//, '');
    let matchedDirs = [];
    if (dirPattern.includes('*')) {
      const parent = dirPattern.replace(/\/?\*[^/]*$/, '') || '.';
      const entries = await readdir(path.join(root, parent), { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        if (e.isDirectory() && !e.name.startsWith('.')) matchedDirs.push(parent === '.' ? e.name : `${parent}/${e.name}`);
      }
    } else {
      matchedDirs = [dirPattern];
    }
    for (const relDir of matchedDirs) {
      const pkgRaw = await readFile(path.join(root, relDir, 'package.json'), 'utf8').catch(() => null);
      if (!pkgRaw) continue;
      const name = JSON.parse(pkgRaw).name;
      if (name) map[name] = relDir;
    }
  }
  return map;
}
