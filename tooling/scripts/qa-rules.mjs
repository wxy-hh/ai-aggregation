import { spawnSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';

/**
 * 本仓（AI-Aggregation）项目级 QA 规则插件（ADR-0077 Q3-B）。
 * 收纳所有本仓特定规则、单包变异作用域与环境探活，不计入通用引擎预算。
 */

const INTERACTIVE_TAGS = new Set(['button', 'a', 'Button']);
const GENERIC_STEMS = new Set(['index', 'page', 'route', 'layout', 'loading', 'error', 'types', 'utils', 'constants']);
const SMALL_SIZE_RE = /\b(?:min-h-\[(?:[1-3]\d|[1-9])px\]|h-(?:[1-9]|10)\b|w-(?:[1-9]|10)\b|p-1(?:\.5)?\b|py-1(?:\.5)?\b)/;
const SAFE_TOUCH_RE = /\b(?:min-h-\[(?:4[4-9]|[5-9]\d)px\]|min-h-1[1-9]|h-1[1-9]|after:-inset-|min-w-\[(?:4[4-9]|[5-9]\d)px\])/;
const ESC_GUARD_RE = /(?:role=["']dialog["']|dialog|modal|confirmOpen|isOpen|defaultPrevented|Dialog)/;

async function collectWebTests(root) {
  const testsDir = path.join(root, 'apps/web/src');
  const results = [];
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(e.name)) {
        results.push(path.posix.relative(root, full));
      }
    }
  }
  await walk(testsDir);
  return results;
}

export const extraDbPackages = ['@repo/db', '@repo/redis'];

export const mutationConfig = {
  inScope: ['apps/web/src/'],
  workspacePackages: ['packages/'],
  packageRoot: 'apps/web',
  async resolveTests(relPath, root) {
    const allTests = await collectWebTests(root);
    const stem = path.posix.basename(relPath).replace(/\.[cm]?[jt]sx?$/, '');
    const dir = path.posix.dirname(relPath);
    const moduleRel = relPath.replace(/^apps\/web\/src\//, '').replace(/\.[cm]?[jt]sx?$/, '');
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
      const txt = await readFile(path.join(root, t), 'utf8').catch(() => '');
      if (!txt) continue;
      if (t.startsWith(`${dir}/`) && (txt.includes(`'./${stem}'`) || txt.includes(`"./${stem}"`) || txt.includes(`./${stem}.`))) {
        tier2.push(t);
        continue;
      }
      const hasAliasImport = txt.includes(`@/${moduleRel}'`) || txt.includes(`@/${moduleRel}"`) || txt.includes(`@/${moduleRel}/`);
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
  return cmds;
}

function openingHasRoleButton(opening, sf) {
  const attrs = opening?.attributes?.properties ?? [];
  return attrs.some((a) => a.name?.text === 'role' && a.getText(sf).includes('button'));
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
        const hasInteractive = INTERACTIVE_TAGS.has(tag) || openingHasRoleButton(opening, sf);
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
