import { spawnSync } from 'node:child_process';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';

/**
 * 本仓（AI-Aggregation）项目级 QA 规则插件（Schema 7）。
 * 收纳所有本仓特定规则、单包变异作用域、引擎自检路由与环境探活，不计入通用引擎预算。
 */

/** QA 引擎源码路径前缀（用于混改拦截与自检路由） */
export const enginePaths = ['tooling/scripts/qa', '.claude/skills/setup-qa-workflow/templates/scripts/qa'];

const INTERACTIVE_TAGS = new Set(['button', 'a', 'Button', 'Checkbox', 'Switch', 'input']);
const INTERACTIVE_INPUT_TYPES = new Set(['checkbox', 'radio', 'button', 'submit']);
const INTERACTIVE_ROLES = new Set(['button', 'checkbox', 'switch']);
const GENERIC_STEMS = new Set(['index', 'page', 'route', 'layout', 'loading', 'error', 'types', 'utils', 'constants']);
const SMALL_SIZE_RE = /\b(?:min-h-\[(?:[1-3]\d|[1-9])px\]|h-(?:[1-9]|10)\b|w-(?:[1-9]|10)\b|p-1(?:\.5)?\b|py-1(?:\.5)?\b)/;
const SAFE_TOUCH_RE = /\b(?:min-h-\[(?:4[4-9]|[5-9]\d)px\]|min-h-1[1-9]|h-1[1-9]|after:-inset-|min-w-\[(?:4[4-9]|[5-9]\d)px\])/;
const ESC_GUARD_RE = /(?:role=["']dialog["']|dialog|modal|confirmOpen|isOpen|defaultPrevented|Dialog)/;

const TEST_TEXT_CACHE = new Map();

/** 带 mtimeMs 校验的进程内测试文本缓存，消除 O(F×T) 重复读盘开销 */
async function readCachedTestText(root, relPath) {
  const full = path.join(root, relPath);
  const st = await stat(full).catch(() => null);
  if (!st?.isFile()) return '';
  const key = full;
  const cached = TEST_TEXT_CACHE.get(key);
  if (cached && cached.mtimeMs === st.mtimeMs) return cached.content;
  const content = await readFile(full, 'utf8').catch(() => '');
  TEST_TEXT_CACHE.set(key, { mtimeMs: st.mtimeMs, content });
  return content;
}

async function collectTestsUnder(root, relDir) {
  const results = [];
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === 'dist' || e.name === '.next') continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(e.name)) {
        results.push(path.posix.relative(root, full));
      }
    }
  }
  await walk(path.join(root, relDir));
  return results;
}

async function collectWebTests(root) {
  return collectTestsUnder(root, 'apps/web/src');
}

export const extraDbPackages = ['@repo/db', '@repo/redis'];

/**
 * 非过程脚本路径前缀：QA 引擎自身与项目插件的正常卫语句不适用「过程脚本禁止静默跳过」规则。
 * 规则本意是拦截验证与探针脚本用条件跳过验证步骤；引擎模块的控制流不属于验证步骤。
 * 仅豁免 CONDITIONAL_SKIP_IN_SCRIPT，AUTH_BYPASS_IN_SCRIPT 与 DEAD_EXPORT、变异门禁口径保持不变。
 */
export const nonProcessScriptPaths = [
  'tooling/scripts/qa',
  'tooling/scripts/qa-rules.mjs',
  'tooling/scripts/qa-browser-helper.mjs',
  'tooling/scripts/qa-worktree.mjs',
  '.claude/skills/setup-qa-workflow/templates/scripts/qa',
  '.claude/skills/setup-qa-workflow/templates/scripts/qa-browser-helper.mjs',
  '.claude/skills/setup-qa-workflow/templates/scripts/qa-worktree.mjs',
];

/** 标签 → 交付命令等价映射（供 `qa ship` 跨阶段复用 check 结论，核心引擎保持零私货） */
export const reuseCommandAliases = { typecheck: 'pnpm typecheck', lint: 'pnpm lint' };

export const mutationConfig = {
  inScope: ['apps/web/src/'],
  workspacePackages: ['packages/'],
  packageRoot: 'apps/web',
  // 变异沙箱克隆时跳过的本仓构建产物目录（核心引擎不再硬编码任何宿主特定目录名）
  sandboxSkip: ['.next', '.next-qa-build', '.turbo'],
  async resolveTests(relPath, root) {
    const isWeb = relPath.startsWith('apps/web/src/');
    // 非 Web 包（packages/*/src、apps/worker/src）在所属包 src 内反查；Web 保持全量 Web 测试反查口径
    const pkgMatch = relPath.match(/^(apps\/worker|packages\/[^/]+)\//);
    const searchDir = pkgMatch ? `${pkgMatch[1]}/src` : 'apps/web/src';
    const allTests = await collectTestsUnder(root, searchDir);
    const stem = path.posix.basename(relPath).replace(/\.[cm]?[jt]sx?$/, '');
    const dir = path.posix.dirname(relPath);
    const moduleRel = relPath.slice(relPath.indexOf('src/') + 4).replace(/\.[cm]?[jt]sx?$/, '');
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
      const hasAliasImport = isWeb && (txt.includes(`@/${moduleRel}'`) || txt.includes(`@/${moduleRel}"`) || txt.includes(`@/${moduleRel}/`));
      const hasStemImport = !GENERIC_STEMS.has(stem) && (txt.includes(`/${stem}'`) || txt.includes(`/${stem}"`));
      if (hasAliasImport || hasStemImport) tier3.push(t);
    }
    return [...new Set([...tier1, ...tier2, ...tier3])].slice(0, 6);
  },
  async runner(sandboxPkgDir, testArgs, runProcess) {
    const vitestBin = path.join(sandboxPkgDir, 'node_modules', '.bin', 'vitest');
    return runProcess(vitestBin, ['run', '--bail=1', ...testArgs], sandboxPkgDir);
  },
};

export async function checkCommands({ root, changedFiles }) {
  const cmds = [
    { label: 'typecheck', kind: 'check', argv: ['pnpm', 'typecheck'] },
    { label: 'lint', kind: 'check', argv: ['pnpm', 'lint'] },
  ];
  const affected = new Set(changedFiles.filter((f) => f.startsWith('apps/web/src/') && /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(f)));
  if (root) {
    for (const f of changedFiles) {
      if (!f.startsWith('apps/web/src/') || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(f) || !/\.[cm]?[jt]sx?$/.test(f)) continue;
      for (const t of await mutationConfig.resolveTests(f, root)) affected.add(t);
    }
  }
  if (affected.size) {
    cmds.push({
      label: 'affected_tests',
      kind: 'check',
      argv: ['./apps/web/node_modules/.bin/vitest', 'run', '--root', 'apps/web', ...[...affected].map((f) => f.replace(/^apps\/web\//, ''))],
    });
  }
  // 非 Web 目录（apps/worker/src、packages/*/src）的受影响测试按所属包目录各自执行
  const affectedByDir = new Map();
  const addNonWebTest = (t) => {
    const m = t.match(/^(apps\/worker|packages\/[^/]+)\//);
    if (!m) return;
    if (!affectedByDir.has(m[1])) affectedByDir.set(m[1], []);
    affectedByDir.get(m[1]).push(t.replace(`${m[1]}/`, ''));
  };
  for (const f of changedFiles) {
    if (!/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(f)) continue;
    addNonWebTest(f);
  }
  if (root) {
    for (const f of changedFiles) {
      if (!/^(apps\/worker\/src|packages\/[^/]+\/src)\//.test(f) || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(f) || !/\.[cm]?[jt]sx?$/.test(f)) continue;
      for (const t of await mutationConfig.resolveTests(f, root)) addNonWebTest(t);
    }
  }
  for (const [pkgDir, targets] of [...affectedByDir.entries()].sort()) {
    cmds.push({
      label: `affected_tests:${pkgDir}`,
      kind: 'check',
      argv: ['pnpm', '--dir', pkgDir, 'exec', 'vitest', 'run', ...[...new Set(targets)].sort()],
    });
  }
  const touchesQaTooling = changedFiles.some((f) => f.startsWith('tooling/scripts/') || f.startsWith('.claude/skills/setup-qa-workflow/templates/scripts/'));
  if (root && touchesQaTooling) {
    const qaTestFiles = (await readdir(path.join(root, 'tooling/scripts/__tests__')).catch(() => []))
      .filter((n) => (n.startsWith('qa-') || n === 'eval-blind-vnext2.test.mjs') && n.endsWith('.test.mjs'))
      .sort()
      .map((n) => `tooling/scripts/__tests__/${n}`);
    if (qaTestFiles.length) {
      cmds.push({ label: 'qa_engine_tests', kind: 'check', argv: [process.execPath, '--test', ...qaTestFiles] });
    }
  }
  return cmds;
}

function openingHasInteractiveRole(opening, sf) {
  const attrs = opening?.attributes?.properties ?? [];
  return attrs.some((a) => a.name?.text === 'role' && [...INTERACTIVE_ROLES].some((r) => a.getText(sf).includes(r)));
}

function isInteractiveTag(tag, opening, sf) {
  if (tag !== 'input') return INTERACTIVE_TAGS.has(tag);
  const attrs = opening?.attributes?.properties ?? [];
  return attrs.some((a) => a.name?.text === 'type' && [...INTERACTIVE_INPUT_TYPES].some((t) => a.getText(sf).includes(t)));
}

/** 本仓 Diff-Scoped 特定 AST 规则（仅扫描变更行，零存量误报） */
export function astRules({ ts, sf, filePath, changedLines, isTest, lineOf }) {
  if (isTest || !changedLines?.size) return [];
  const findings = [];
  const seenKeys = new Set();

  function pushFinding(item) {
    const key = `${item.code}:${item.line}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    findings.push(item);
  }

  function walk(node) {
    const ln = lineOf(node);

    // 规则 1：C7/C8 触控热区 <44px（JSX 交互元素变更行显式设置小尺寸且无 >=44px 或扩区伪元素）
    if (ts.isJsxAttribute(node) && node.name.text === 'className') {
      const startLn = ln;
      const endLn = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
      const touchesAttr = [...changedLines].some((l) => l >= startLn && l <= endLn);
      if (touchesAttr) {
        const opening = node.parent?.parent;
        const tag = ts.isJsxOpeningLikeElement(opening) ? opening.tagName.getText(sf) : '';
        const txt = node.getText(sf);
        const hasInteractive = isInteractiveTag(tag, opening, sf) || openingHasInteractiveRole(opening, sf);
        if (hasInteractive && SMALL_SIZE_RE.test(txt) && !SAFE_TOUCH_RE.test(txt)) {
          pushFinding({
            code: 'TOUCH_TARGET_LT_44',
            level: 'ERROR',
            file: filePath,
            line: startLn,
            message: `交互控件 ${tag || 'element'} 在变更行设置了低于 44px 的触控尺寸且缺少 >=44px/伪元素扩区`,
          });
        }
      }
    }

    // 规则 2：C3 无弹层守卫的全局 Esc 监听（window/document keydown Escape 分支缺弹窗守卫）
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'addEventListener') {
      const obj = node.expression.expression.getText(sf);
      const evt = node.arguments[0];
      const endLn = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
      const touchesCall = [...changedLines].some((l) => l >= ln && l <= endLn);
      if (touchesCall && (obj === 'window' || obj === 'document') && evt && ts.isStringLiteral(evt) && evt.text === 'keydown') {
        // 向前同块寻找句柄函数正文（包含声明于 addEventListener 之上的 handleKeyDown）
        let block = node.parent;
        while (block && !ts.isBlock(block)) block = block.parent;
        const scopeText = block ? block.getText(sf) : node.getText(sf);
        if ((scopeText.includes("'Escape'") || scopeText.includes('"Escape"')) && !ESC_GUARD_RE.test(scopeText)) {
          pushFinding({
            code: 'UNGUARDED_GLOBAL_ESC',
            level: 'ERROR',
            file: filePath,
            line: ln,
            message: `全局 ${obj}.addEventListener('keydown') 的 Escape 分支缺少确认弹窗/对话框打开态守卫`,
          });
        }
      }
    }
    ts.forEachChild(node, walk);
  }

  walk(sf);
  return findings;
}

function checkTcpPort(host, port, timeoutMs = 500) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    const done = (ok) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.on('connect', () => done(true));
    socket.on('error', () => done(false));
  });
}

/** 本仓环境探活：Postgres 5432 + dev-port.mjs --probe */
export async function probeEnvironment(root) {
  const pgOk = await checkTcpPort('127.0.0.1', 5432);
  const devRes = spawnSync(process.execPath, [path.join(root, 'tooling/scripts/dev-port.mjs'), '--probe'], {
    cwd: root,
    encoding: 'utf8',
  });
  const devOk = devRes.status === 0;
  return {
    ok: pgOk && devOk,
    checks: [
      { name: 'postgres:5432', ok: pgOk },
      { name: 'dev-port', ok: devOk, detail: (devRes.stdout || devRes.stderr || '').trim().split('\n')[0] || '' },
    ],
  };
}

/** 交付构建环境变量注入：隔离到 .next-qa-build，避免覆写开发服务器的 .next */
export function deliveryEnv({ command } = {}) {
  const cmd = String(command ?? '');
  if (/\b(?:vitest|jest)\b/.test(cmd)) return {};
  // 覆盖 npm、pnpm、yarn、bun 与 turbo 各类 build 写法以及 next build 直呼；漏注入会让隔离构建失效并写坏开发服务器的 .next
  if (/\b(?:npm|pnpm|yarn|bun|turbo)\b[^\n|;&]*\bbuild\b|\bnext\s+build\b/.test(cmd)) {
    return { NEXT_DIST_DIR: '.next-qa-build' };
  }
  return {};
}

/** 隔离构建前快照 Next.js 自动改写的类型配置文件，构建后原地恢复以防止污染工作树 */
export async function beforeDelivery({ root, extraEnv } = {}) {
  if (!extraEnv?.NEXT_DIST_DIR || !root) return null;
  const targets = ['apps/web/tsconfig.json', 'apps/web/next-env.d.ts'].map((r) => path.join(root, r));
  const snapshots = await Promise.all(targets.map(async (p) => [p, await readFile(p).catch(() => null)]));
  return async () => {
    for (const [p, prev] of snapshots) {
      if (!prev) continue;
      const cur = await readFile(p).catch(() => null);
      if (!cur || !cur.equals(prev)) await writeFile(p, prev);
    }
  };
}

/** 判定路径是否属于非运行时文件（仅测试、文档、技能或 tooling 脚本） */
export function isNonRuntimeFile(relPath) {
  const rel = String(relPath ?? '').replaceAll('\\', '/');
  return rel.startsWith('tooling/')
    || rel.startsWith('docs/')
    || rel.startsWith('.claude/')
    || rel.endsWith('.md')
    || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(rel);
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
