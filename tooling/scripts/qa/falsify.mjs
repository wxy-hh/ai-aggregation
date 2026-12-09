import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, readlink, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { computeCodeTreeOid, diffTreeOids, findRelatedDirtyOutsideScopes, getChangedLineMap, git, listScopeFiles, readState, sha256, withIsolatedWorktree, writeStateMerged } from './core-git.mjs';

const CREDENTIAL_PATTERNS = [
  { label: 'Set-Cookie 响应头', re: /Set-Cookie:\s*[A-Za-z0-9._-]+=[^;\s]{8,}/i },
  { label: 'URL 查询串凭据', re: /[?&](?:access_token|refresh_token|token|api_key)=[A-Za-z0-9._/+=-]{12,}/i },
  { label: 'Bearer 或密钥前缀', re: /(?:Authorization:\s*Bearer\s+[A-Za-z0-9._/+=-]{20,}|['"](?:sk-(?:proj-|live-|ant-|or-)?[A-Za-z0-9_-]{12,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,})['"])/ },
  { label: '高熵凭据赋值', re: /\b(?:api[_-]?key|client[_-]?secret|private[_-]?key|secret|access_token|refresh_token|password|session|sid|token|auth|jwt)\s*[:=]\s*['"][^\s'"`]{16,}['"]/i },
];
const PLACEHOLDER_RE = /^(?:\*+|REDACTED|mock[-_]|test[-_]|dummy[-_]|fake[-_]|example[-_]|sample[-_]|placeholder)/i;
const HIGH_ENTROPY_RE = /(?=[A-Za-z0-9._/+=-]*[A-Z])(?=[A-Za-z0-9._/+=-]*[a-z])(?=[A-Za-z0-9._/+=-]*\d)/;
const WEAK_MATCHERS = new Set(['toBeDefined', 'toBeTruthy', 'toBeTypeOf']);
const SAME_VALUE_MATCHERS = new Set(['toBe', 'toEqual', 'toStrictEqual']);
const NODE_ASSERT_METHODS = new Set(['equal', 'strictEqual', 'deepEqual', 'deepStrictEqual', 'notEqual', 'notStrictEqual', 'match', 'doesNotMatch', 'throws', 'rejects']);
const CODE_EXT_RE = /\.[cm]?[jt]sx?$/;
const CONVENTION_EXPORTS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'default', 'metadata', 'generateMetadata', 'generateStaticParams', 'dynamic', 'revalidate', 'runtime', 'viewport', 'config', 'middleware']);
const AUTH_KEY_RE = /(?:token|auth|session)/i;
const DB_PKG_MARKERS = ['pg', 'postgres', 'drizzle-orm', 'prisma', 'ioredis', 'redis', 'mysql', 'mongodb', 'mongoose', 'sqlite'];
const IMPORT_SPEC_RE = /(?:from|import|require\()\s*['"]([^'"]+)['"]/g;

function isPlaceholder(match) {
  const tail = match.trim().split(/[=:]/).pop()?.trim().replace(/^['"]|['"]$/g, '') ?? '';
  if (tail === '***' || tail === 'REDACTED' || tail === 'mock-token') return true;
  if (tail.toLowerCase().startsWith('sk-') || HIGH_ENTROPY_RE.test(tail)) return false;
  return PLACEHOLDER_RE.test(tail);
}

/** 扫描文本是否包含真实凭据明文泄露 */
export function hasCredentialLeak(text) {
  const src = String(text ?? '');
  return CREDENTIAL_PATTERNS.some(({ re }) => {
    const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
    return (src.match(new RegExp(re.source, flags)) ?? []).some((m) => !isPlaceholder(m));
  });
}

/** 统一脱敏凭据片段（与 hasCredentialLeak 共用规则） */
export function redactSensitiveText(text) {
  let out = String(text ?? '');
  for (const { re } of CREDENTIAL_PATTERNS) {
    const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
    out = out.replace(new RegExp(re.source, flags), (m) => (isPlaceholder(m) ? m : '[REDACTED]'));
  }
  return out;
}

/** 自动探测宿主仓库 typescript 编译器；非 TS 仓返回 null 降级基础检查 */
export function loadHostTypeScript(root, { forceNoTs = false } = {}) {
  if (forceNoTs) return null;
  for (const anchor of [root ? path.join(root, 'package.json') : null, import.meta.url].filter(Boolean)) {
    try {
      const ts = createRequire(anchor)('typescript');
      if (ts && typeof ts.createSourceFile === 'function') return ts;
    } catch { /* 继续下一解析点 */ }
  }
  return null;
}

/** 加载项目根配置规则插件（不存在时静默返回 null） */
export async function loadProjectRules(root) {
  const pluginPath = path.join(root, 'tooling', 'scripts', 'qa-rules.mjs');
  const st = await stat(pluginPath).catch(() => null);
  if (!st?.isFile()) return null;
  return import(`${pathToFileURL(pluginPath).href}?t=${Math.trunc(st.mtimeMs)}`);
}

export function isTestFilePath(relPath) {
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(relPath) || relPath.includes('__tests__');
}

function isScriptPath(relPath) {
  return relPath.includes('scripts' + '/') && CODE_EXT_RE.test(relPath);
}

function lineOf(sf, node) {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function collectExportedNames(ts, sf) {
  const list = [];
  const lines = sf.getFullText().split('\n');
  for (const st of sf.statements) {
    const isExp = st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const ln = lineOf(sf, st);
    if (!isExp || lines[ln - 1]?.includes('qa-lint-ignore')) continue;
    if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) list.push({ name: st.name.text, line: ln });
    if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) list.push({ name: d.name.text, line: ln });
      }
    }
  }
  return list.filter((x) => !CONVENTION_EXPORTS.has(x.name));
}

function isIdentCharCode(code) {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 95 || code === 36;
}

function stripJsComments(src) {
  let out = '';
  let i = 0;
  let quote = '';
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < src.length) { out += next; i += 2; continue; }
      if (ch === quote) quote = '';
      i += 1;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') { quote = ch; out += ch; i += 1; continue; }
    if (ch.charCodeAt(0) === 47 && next?.charCodeAt(0) === 47) {
      while (i < src.length && src[i] !== '\n') i += 1;
      out += ' ';
      continue;
    }
    if (ch.charCodeAt(0) === 47 && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1]?.charCodeAt(0) === 47)) i += 1;
      i += 2;
      out += ' ';
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function hasIdentifierRef(strippedSrc, name) {
  let pos = 0;
  while ((pos = strippedSrc.indexOf(name, pos)) >= 0) {
    const prevOk = pos === 0 || !isIdentCharCode(strippedSrc.charCodeAt(pos - 1));
    const end = pos + name.length;
    const nextOk = end >= strippedSrc.length || !isIdentCharCode(strippedSrc.charCodeAt(end));
    if (prevOk && nextOk) return true;
    pos = end;
  }
  return false;
}

function scriptKindFor(ts, relPath) {
  const lower = relPath.toLowerCase();
  if (lower.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (lower.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function classifyTestCall(ts, node) {
  if (!ts.isCallExpression(node)) return null;
  const expr = node.expression;
  const isRootName = (n) => ts.isIdentifier(n) && (n.text === 'it' || n.text === 'test');
  if (isRootName(expr)) return { kind: 'test', body: node.arguments[1] };
  if (ts.isPropertyAccessExpression(expr) && isRootName(expr.expression)) {
    if (expr.name.text === 'skip') return { kind: 'skip' };
    if (expr.name.text === 'only') return { kind: 'test', body: node.arguments[1] };
  }
  if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression) && expr.expression.name.text === 'each') {
    const target = expr.expression.expression;
    if (isRootName(target)) return { kind: 'test', body: node.arguments[1] };
    if (ts.isPropertyAccessExpression(target) && isRootName(target.expression)) {
      if (target.name.text === 'skip') return { kind: 'skip' };
      if (target.name.text === 'only') return { kind: 'test', body: node.arguments[1] };
    }
  }
  return null;
}

function hasSilentEarlyExit(ts, stmt, sf) {
  let hasThrowOrFail = false;
  let hasEarlyReturnOrExit0 = false;
  const scan = (n) => {
    if (ts.isFunctionLike(n)) return;
    if (ts.isThrowStatement(n)) hasThrowOrFail = true;
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.expression.getText(sf) === 'process' && n.expression.name.text === 'exit') {
      const arg = n.arguments[0];
      if (!arg || (ts.isNumericLiteral(arg) && arg.text === '0')) hasEarlyReturnOrExit0 = true;
      else hasThrowOrFail = true;
    }
    if (ts.isReturnStatement(n)) {
      if (!n.expression || n.expression.kind === ts.SyntaxKind.UndefinedKeyword || n.expression.kind === ts.SyntaxKind.NullKeyword || n.expression.kind === ts.SyntaxKind.TrueKeyword || n.expression.kind === ts.SyntaxKind.FalseKeyword) {
        hasEarlyReturnOrExit0 = true;
      }
    }
    ts.forEachChild(n, scan);
  };
  scan(stmt);
  return hasEarlyReturnOrExit0 && !hasThrowOrFail;
}

function isSameExpectValue(ts, sf, lhs, rhs) {
  return Boolean(lhs && rhs && !ts.isCallExpression(lhs) && lhs.getText(sf).trim() === rhs.getText(sf).trim());
}

function analyzeFileAst(ts, relPath, content, changedLines, plugin) {
  const sf = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, scriptKindFor(ts, relPath));
  const errors = [];
  const warnings = [];
  const lines = content.split('\n');
  const hasLineScope = changedLines instanceof Set;
  const inChanged = (ln) => (!hasLineScope ? true : changedLines.has(ln));
  const dbMarkers = [...DB_PKG_MARKERS, ...(plugin?.extraDbPackages ?? [])];
  const pluginAstRules = plugin?.astRules;

  for (const ln of hasLineScope ? changedLines : lines.map((_, i) => i + 1)) {
    const txt = lines[ln - 1] ?? '';
    if (!txt.includes('qa-lint-ignore CREDENTIAL_LEAK') && hasCredentialLeak(txt)) {
      errors.push({ code: 'CREDENTIAL_LEAK', file: relPath, line: ln, message: '检测到疑似凭据或令牌明文泄露' });
    }
  }

  const isTest = isTestFilePath(relPath);
  const isScript = isScriptPath(relPath);
  // 引擎自身不是过程脚本：静默跳过规则只针对验证与探针脚本，豁免路径由项目插件声明（核心保持零私货）
  const silentSkipExempt = (plugin?.nonProcessScriptPaths ?? []).some((p) => { const n = p.endsWith(path.posix.sep) ? p.slice(0, -1) : p; return relPath === n || relPath.startsWith(`${n}${path.posix.sep}`); });
  const walk = (node) => {
    const ln = lineOf(sf, node);
    if (ts.isCallExpression(node) && inChanged(ln)) {
      const expr = node.expression;
      const a0 = node.arguments[0];
      const txt = expr.getText(sf);
      if ((['check', 'assert', 'verify'].includes(txt) || txt === 'assert.ok') && a0?.kind === ts.SyntaxKind.TrueKeyword) {
        errors.push({ code: 'PSEUDO_ASSERTION', file: relPath, line: ln, message: `检测到恒真伪断言：${node.getText(sf)}` });
      }
      if (isTest && ts.isPropertyAccessExpression(expr) && ts.isCallExpression(expr.expression)
        && expr.expression.expression.getText(sf) === 'expect'
        && SAME_VALUE_MATCHERS.has(expr.name.text)
        && isSameExpectValue(ts, sf, expr.expression.arguments[0], a0)) {
        errors.push({ code: 'PSEUDO_ASSERTION', file: relPath, line: ln, message: `检测到恒真伪断言：${node.getText(sf)}` });
      }
      if (isScript && (txt === 'require' || expr.kind === ts.SyntaxKind.ImportKeyword) && a0 && ts.isStringLiteral(a0)
        && dbMarkers.some((p) => a0.text === p || a0.text.startsWith(`${p}/`))) {
        errors.push({ code: 'AUTH_BYPASS_IN_SCRIPT', file: relPath, line: ln, message: `过程脚本禁止加载存储驱动：${a0.text}` });
      }
      if (isScript && (txt.endsWith('.setItem') || txt.endsWith('.addCookies')) && a0 && ts.isStringLiteral(a0) && AUTH_KEY_RE.test(a0.text)) {
        errors.push({ code: 'AUTH_BYPASS_IN_SCRIPT', file: relPath, line: ln, message: `过程脚本禁止伪造认证存储键：${a0.text}` });
      }
    }
    if (isScript && ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && inChanged(ln)) {
      const spec = node.moduleSpecifier.text;
      if (dbMarkers.some((p) => spec === p || spec.startsWith(`${p}/`))) {
        errors.push({ code: 'AUTH_BYPASS_IN_SCRIPT', file: relPath, line: ln, message: `过程脚本禁止导入存储驱动：${spec}` });
      }
    }
    if (isScript && !silentSkipExempt && ts.isIfStatement(node) && inChanged(ln) && !lines[ln - 1]?.includes('qa-lint-ignore CONDITIONAL_SKIP_IN_SCRIPT')) {
      if (hasSilentEarlyExit(ts, node.thenStatement, sf)) {
        errors.push({ code: 'CONDITIONAL_SKIP_IN_SCRIPT', file: relPath, line: ln, message: '过程脚本禁止通过条件判断静默跳过' });
      }
    }
    const testCall = isTest ? classifyTestCall(ts, node) : null;
    if (testCall?.kind === 'skip' && inChanged(ln) && !lines[ln - 1]?.includes('qa-lint-ignore SKIPPED_TEST')) {
      errors.push({ code: 'SKIPPED_TEST', file: relPath, line: ln, message: '变更行禁止新增无豁免的跳过测试' });
    }
    if (testCall?.kind === 'test') {
      const endLn = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
      const touchesBlock = !hasLineScope || [...changedLines].some((l) => l >= ln && l <= endLn);
      if (touchesBlock && testCall.body) {
        let total = 0;
        let strong = 0;
        const weakLines = [];
        const scan = (n) => {
          if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
            const matcher = n.expression.name.text;
            let base = n.expression.expression;
            if (ts.isPropertyAccessExpression(base) && ['not', 'resolves', 'rejects'].includes(base.name.text)) base = base.expression;
            if (ts.isCallExpression(base) && base.expression.getText(sf) === 'expect') {
              total += 1;
              const a0 = base.arguments[0];
              const isPseudo = SAME_VALUE_MATCHERS.has(matcher) && isSameExpectValue(ts, sf, a0, n.arguments[0]);
              const isArr = a0 && ts.isCallExpression(a0) && a0.expression.getText(sf) === 'Array.isArray' && matcher === 'toBe';
              if (WEAK_MATCHERS.has(matcher) || isArr) weakLines.push(lineOf(sf, n));
              else if (!isPseudo) strong += 1;
            } else if (ts.isIdentifier(n.expression.expression) && n.expression.expression.text === 'assert') {
              if (NODE_ASSERT_METHODS.has(matcher) || (matcher === 'ok' && n.arguments[0]?.kind !== ts.SyntaxKind.TrueKeyword)) {
                total += 1;
                strong += 1;
              }
            }
          }
          ts.forEachChild(n, scan);
        };
        scan(testCall.body);
        if (total === 0 || strong === 0) {
          errors.push({ code: 'WEAK_ASSERTION', file: relPath, line: ln, message: `测试块缺少强断言（total=${total}, strong=${strong}）` });
        } else {
          for (const wln of weakLines) {
            if (inChanged(wln) && !lines[wln - 1]?.includes('qa-lint-ignore')) {
              warnings.push({ code: 'WEAK_ASSERTION_MIXED', level: 'WARN', file: relPath, line: wln, message: '强断言旁夹带弱断言，请核实是否掩盖未验证行为' });
            }
          }
        }
      }
    }
    ts.forEachChild(node, walk);
  };
  walk(sf);

  if (typeof pluginAstRules === 'function') {
    const extra = pluginAstRules({ ts, sf, filePath: relPath, content, changedLines, isTest, lineOf: (n) => lineOf(sf, n) }) ?? [];
    for (const item of extra) {
      if (item.level === 'WARN') warnings.push(item);
      else errors.push(item);
    }
  }
  return { sf, errors, warnings };
}

/** Diff-Scoped AST 静态预检（只检查变更行与新增导出，存量老代码 0 误报） */
export async function runDiffAstLint(root, { changedFiles, changedLineMap, scopeFiles = [], plugin = null, forceNoTs = false } = {}) {
  const ts = loadHostTypeScript(root, { forceNoTs });
  const errors = [];
  const warnings = [];
  const candidateExports = [];

  for (const rel of changedFiles ?? []) {
    if (!CODE_EXT_RE.test(rel)) continue;
    const content = await readFile(path.join(root, rel), 'utf8').catch(() => null);
    if (content === null) continue;
    const linesSet = changedLineMap ? (changedLineMap.get(rel) ?? new Set()) : null;
    if (!ts) {
      const allLines = content.split('\n');
      for (const ln of linesSet ? linesSet : allLines.map((_, i) => i + 1)) {
        const line = allLines[ln - 1] ?? '';
        if (!line.includes('qa-lint-ignore CREDENTIAL_LEAK') && hasCredentialLeak(line)) {
          errors.push({ code: 'CREDENTIAL_LEAK', file: rel, line: ln, message: '检测到疑似凭据或令牌明文泄露' });
        }
      }
      continue;
    }
    const res = analyzeFileAst(ts, rel, content, linesSet, plugin);
    errors.push(...res.errors);
    warnings.push(...res.warnings);
    if (!isTestFilePath(rel) && !isScriptPath(rel)) {
      for (const exp of collectExportedNames(ts, res.sf)) {
        if (!linesSet || linesSet.has(exp.line)) candidateExports.push({ ...exp, file: rel });
      }
    }
  }

  if (candidateExports.length && scopeFiles.length) {
    const trackedOut = git(root, ['ls-files', '-z'], { allowFail: true });
    const tracked = trackedOut.status === 0
      ? trackedOut.stdout.split('\0').filter((f) => f && !f.startsWith('.scratch/') && !isTestFilePath(f) && !isScriptPath(f))
      : [];
    const searchFiles = [...new Set([...scopeFiles, ...tracked])].filter((f) => CODE_EXT_RE.test(f));
    const contents = await Promise.all(
      searchFiles.map(async (f) => ({ f, txt: stripJsComments(await readFile(path.join(root, f), 'utf8').catch(() => '')) })),
    );
    for (const exp of candidateExports) {
      const refs = contents.filter(({ f, txt }) => f !== exp.file && hasIdentifierRef(txt, exp.name));
      if (refs.length === 0) {
        errors.push({ code: 'DEAD_EXPORT', file: exp.file, line: exp.line, message: `新增导出符号「${exp.name}」在作用域内零引用` });
      }
    }
  }
  return { errors, warnings, tsAvailable: Boolean(ts) };
}

function generateLineMutations(content, changedLines, maxMutants = 8) {
  const lines = content.split('\n');
  const ops = [
    [' === ', ' !== '], [' !== ', ' === '], [' >= ', ' > '], [' <= ', ' < '],
    [' && ', ' || '], [' || ', ' && '], ['true', 'false'], ['false', 'true'],
  ];
  const mutants = [];
  for (let i = 0; i < lines.length && mutants.length < maxMutants; i += 1) {
    const ln = i + 1;
    if (changedLines?.size && !changedLines.has(ln)) continue;
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('/' + '/') || trimmed.startsWith('/*') || trimmed.startsWith('*') || trimmed.includes('qa-mutate-ignore')) continue;
    for (const [from, to] of ops) {
      const col = raw.indexOf(from);
      if (col < 0) continue;
      const next = [...lines];
      next[i] = `${raw.slice(0, col)}${to}${raw.slice(col + from.length)}`;
      mutants.push({ line: ln, from, to, mutated: next.join('\n') });
      break;
    }
  }
  return mutants;
}

function runProcess(cmd, args, cwd) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (err) => resolve({ exitCode: 1, stdout, stderr: `${stderr}\n${err.message}`, durationMs: Date.now() - started }));
    child.on('close', (code) => resolve({ exitCode: code ?? 1, stdout, stderr, durationMs: Date.now() - started }));
  });
}

async function detectWorkspacePackages(root) {
  const nm = path.join(root, 'node_modules');
  const rootReal = await realpath(root).catch(() => path.resolve(root));
  const found = [];
  const inspectLink = async (linkPath) => {
    const target = await realpath(linkPath).catch(() => null);
    if (!target || !target.startsWith(`${rootReal}${path.sep}`)) return;
    const rel = path.relative(rootReal, target).replaceAll('\\', '/');
    if (!rel || rel.startsWith('node_modules' + '/') || rel.startsWith('..')) return;
    found.push(rel.endsWith('/') ? rel : `${rel}/`);
  };
  const entries = await readdir(nm, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    const full = path.join(nm, e.name);
    if (e.name.startsWith('@') && e.isDirectory()) {
      for (const sub of await readdir(full, { withFileTypes: true }).catch(() => [])) {
        if (sub.isSymbolicLink()) await inspectLink(path.join(full, sub.name));
      }
    } else if (e.isSymbolicLink()) {
      await inspectLink(full);
    }
  }
  return [...new Set(found)].sort();
}

/** 安全 CoW 克隆包目录（优先 COPYFILE_FICLONE 零拷贝且不改源文件 ctime，绝不对源码用符号链接防测试解析穿透） */
async function cloneDirSafe(src, dst, skipNames, isRoot = true) {
  await mkdir(dst, { recursive: true, mode: 0o700 });
  const entries = await readdir(src, { withFileTypes: true });
  await Promise.all(entries.map(async (e) => {
    if (isRoot && skipNames.has(e.name)) return;
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) await cloneDirSafe(s, d, skipNames, false);
    else if (e.isSymbolicLink()) await symlink(await readlink(s), d);
    else if (e.isFile()) await copyFile(s, d, constants.COPYFILE_FICLONE).catch(() => copyFile(s, d));
  }));
}

async function createSafeWorkerSandbox(root, packageRoot, wid, skipNames) {
  const base = path.join(os.tmpdir(), `qa-mut-${process.pid}-${wid}-${Math.random().toString(36).slice(2, 7)}`);
  const srcPkg = path.join(root, packageRoot);
  await cloneDirSafe(srcPkg, base, skipNames, true);
  const pkgNm = path.join(srcPkg, 'node_modules');
  const fallbackNm = path.join(root, 'node_modules');
  const nmTarget = (await lstat(pkgNm).catch(() => null)) ? pkgNm : ((await lstat(fallbackNm).catch(() => null)) ? fallbackNm : null);
  if (nmTarget) await symlink(nmTarget, path.join(base, 'node_modules'), 'dir').catch(() => {});
  return base;
}

/** 写变异前先移除目标确保独立 inode，绝不污染原仓库文件 */
async function writeSandboxFileSafely(targetFile, content) {
  await rm(targetFile, { force: true }).catch(() => {});
  await writeFile(targetFile, content, 'utf8');
}

/** 单包防穿透并行源码变异门禁（含测试内容哈希缓存与 survivors[] 精确行号） */
export async function runMutationGate(root, { changedFiles, changedLineMap, plugin = null, codeTreeOid, worktreeMutate = false, skipMutation = false, cacheFile = null } = {}) {
  const cfg = plugin?.mutationConfig ?? {
    inScope: ['src/'],
    workspacePackages: await detectWorkspacePackages(root),
    packageRoot: '.',
    runner: null,
    resolveTests: null,
  };
  const outOfScopePackages = [];
  const uncoveredUiFiles = [];
  const targets = [];

  const hasWorktreeRunner = typeof cfg.worktreeRunner === 'function';
  for (const rel of changedFiles ?? []) {
    if (isTestFilePath(rel) || isScriptPath(rel) || rel.endsWith('.md')) continue;
    if ((cfg.workspacePackages ?? []).some((p) => rel.startsWith(p))) {
      outOfScopePackages.push({ file: rel, code: 'MUTATION_OUT_OF_SCOPE(workspace-pkg)', routedTo: (worktreeMutate && hasWorktreeRunner) ? 'worktree' : 'review' });
      continue;
    }
    const inSinglePkg = (cfg.inScope ?? []).some((p) => rel.startsWith(p));
    if (!inSinglePkg || !CODE_EXT_RE.test(rel) || typeof cfg.resolveTests !== 'function' || typeof cfg.runner !== 'function') {
      uncoveredUiFiles.push({ file: rel, code: 'UNCOVERED_BY_MUTATION', reason: inSinglePkg ? '无关联单测配置' : '非单包逻辑代码' });
      continue;
    }
    const tests = await cfg.resolveTests(rel, root);
    if (!tests?.length) {
      uncoveredUiFiles.push({ file: rel, code: 'UNCOVERED_BY_MUTATION', reason: '无关联单测覆盖（路由至浏览器探针或独立审查）' });
      continue;
    }
    const content = await readFile(path.join(root, rel), 'utf8').catch(() => null);
    const linesSet = changedLineMap?.get(rel);
    const mutants = content ? generateLineMutations(content, linesSet) : [];
    if (!mutants.length) {
      uncoveredUiFiles.push({ file: rel, code: 'UNCOVERED_BY_MUTATION', reason: '变更行无有效变异算子（纯排版或样式或类型）' });
      continue;
    }
    targets.push({ file: rel, content, tests, mutants, linesSet });
  }

  if (worktreeMutate && outOfScopePackages.length && !hasWorktreeRunner) {
    throw new Error('WORKTREE_MUTATE_UNSUPPORTED：当前项目未配置 worktreeRunner，无法执行 --worktree-mutate');
  }

  const summary = { executed: false, killed: 0, survived: 0, durationMs: 0, details: [] };
  if (!skipMutation && targets.length) {
    const started = Date.now();
    const pkgRoot = cfg.packageRoot ?? '.';
    const mutCache = cacheFile ? await readFile(cacheFile, 'utf8').then((r) => JSON.parse(r)).catch(() => ({})) : null;
    const jobs = [];
    const origByRelInPkg = new Map();
    summary.executed = true;

    for (const target of targets) {
      // 缓存键必须纳入测试的传递依赖（最多 3 跳）：只哈希测试文件本身时，改测试的 helper 仍会命中旧缓存
      const depSet = await expandLocalDeps(root, target.tests, 3);
      const testHashes = await Promise.all(
        [...depSet].sort().map(async (t) => `${t}:${sha256(await readFile(path.join(root, t), 'utf8').catch(() => ''))}`),
      );
      const linesKey = [...(target.linesSet ?? [])].sort((a, b) => a - b).join(',');
      const fKey = sha256(JSON.stringify([pkgRoot, target.file, sha256(target.content), linesKey, testHashes]));
      if (mutCache?.[fKey]) {
        const hit = mutCache[fKey];
        summary.killed += hit.killed;
        summary.survived += hit.survived;
        summary.details.push({ ...hit, cacheHit: true });
        continue;
      }
      const entry = { file: target.file, tests: target.tests, total: target.mutants.length, killed: 0, survived: 0, survivors: [], _fKey: fKey };
      summary.details.push(entry);
      const relInPkg = pkgRoot === '.' ? target.file : path.posix.relative(pkgRoot, target.file);
      const testArgs = target.tests.map((t) => (pkgRoot === '.' ? t : path.posix.relative(pkgRoot, t)));
      origByRelInPkg.set(relInPkg, target.content);
      for (const m of target.mutants) jobs.push({ entry, relInPkg, testArgs, m });
    }

    if (jobs.length) {
      const workerCount = Math.min(6, os.cpus().length || 2, jobs.length);
      const skipNames = new Set(['node_modules', 'dist', ...(cfg.sandboxSkip ?? [])]);
      const sandboxes = await Promise.all(Array.from({ length: workerCount }, (_, i) => createSafeWorkerSandbox(root, pkgRoot, i, skipNames)));
      try {
        let cursor = 0;
        await Promise.all(sandboxes.map(async (sandbox) => {
          while (true) {
            const idx = cursor++;
            if (idx >= jobs.length) break;
            const job = jobs[idx];
            const sandboxFile = path.join(sandbox, job.relInPkg);
            await writeSandboxFileSafely(sandboxFile, job.m.mutated);
            let res = await cfg.runner(sandbox, [job.testArgs[0]], runProcess);
            if (res.exitCode === 0 && job.testArgs.length > 1) {
              res = await cfg.runner(sandbox, job.testArgs.slice(1), runProcess);
            }
            await writeSandboxFileSafely(sandboxFile, origByRelInPkg.get(job.relInPkg));
            if (res.exitCode !== 0) job.entry.killed += 1;
            else {
              job.entry.survived += 1;
              job.entry.survivors.push({ line: job.m.line, from: job.m.from, to: job.m.to });
            }
          }
        }));
      } finally {
        await Promise.all(sandboxes.map((s) => rm(s, { recursive: true, force: true }).catch(() => {})));
      }
    }

    for (const d of summary.details) {
      if (d._fKey) {
        const key = d._fKey;
        delete d._fKey;
        summary.killed += d.killed;
        summary.survived += d.survived;
        if (mutCache) mutCache[key] = { file: d.file, tests: d.tests, total: d.total, killed: d.killed, survived: d.survived, survivors: d.survivors };
      }
    }
    if (cacheFile && mutCache) {
      const entries = Object.entries(mutCache).slice(-200);
      await mkdir(path.dirname(cacheFile), { recursive: true });
      await writeFile(cacheFile, `${JSON.stringify(Object.fromEntries(entries))}\n`, 'utf8');
    }
    summary.durationMs = Date.now() - started;
  }
  if (!skipMutation && worktreeMutate && outOfScopePackages.length && hasWorktreeRunner) {
    await withIsolatedWorktree(root, 'HEAD', async (wtDir) => {
      for (const item of outOfScopePackages) {
        const raw = await readFile(path.join(root, item.file)).catch(() => null);
        if (raw !== null) {
          await mkdir(path.dirname(path.join(wtDir, item.file)), { recursive: true });
          await writeFile(path.join(wtDir, item.file), raw);
        }
      }
      await cfg.worktreeRunner(wtDir, outOfScopePackages);
    });
  }
  return { summary, outOfScopePackages, uncoveredUiFiles };
}

/** 浏览器探针零 fail-open 校验：拦截 exit 0 但含大写 FAIL 标记、非零 failed 计数、失败项或部分通过（小写 failed 散文与 0 failed 计数不拦，避免误红） */
function evaluateBrowserOutput(stdout, stderr, exitCode) {
  if (exitCode !== 0) return { effectiveExit: exitCode, reason: null };
  const esc = String.fromCharCode(27);
  const clean = `${stdout}\n${stderr}`.replaceAll(new RegExp(`${esc}\\[[0-9;]*m`, 'g'), '');
  if (!clean.trim()) return { effectiveExit: 1, reason: 'BROWSER_EMPTY_OUTPUT' };
  if (/\b[fF]AIL(?:ED|URE)?\b|\b[1-9]\d*\s+failed\b/.test(clean) || clean.includes('失败项：') || clean.includes('失败项:')) {
    return { effectiveExit: 1, reason: 'BROWSER_SILENT_FAIL_OPEN' };
  }
  const partialRe = new RegExp('(?:(\\d+)\\s*\\x2f\\s*(\\d+)\\s*(?:项|条)?\\s*通过|通过\\s*[:：]?\\s*(\\d+)\\s*\\x2f\\s*(\\d+))', 'g');
  for (const m of clean.matchAll(partialRe)) {
    if (Number(m[1] ?? m[3]) < Number(m[2] ?? m[4])) return { effectiveExit: 1, reason: 'BROWSER_PARTIAL_PASS_FAIL_OPEN' };
  }
  return { effectiveExit: 0, reason: null };
}

/** 穿透 sh -c 复合命令串提取全部可读脚本内容并计算联合哈希 */
async function computeCommandScriptSha(root, argv) {
  const hits = new Map();
  let hasUnresolved = false;
  const extOk = (s) => ['.mjs', '.cjs', '.ts', '.mts', '.js'].some((e) => s.endsWith(e));
  for (const arg of argv ?? []) {
    const parts = String(arg).replaceAll('<', ' ').replaceAll('>', ' ').replaceAll('"', ' ').replaceAll("'", ' ').replaceAll(';', ' ').split(/\s+/).filter(Boolean);
    for (const tok of parts) {
      if (tok.startsWith('-') || tok.includes('http:') || tok.includes('https:') || !extOk(tok)) continue;
      const abs = path.isAbsolute(tok) ? tok : path.resolve(root, tok);
      const raw = await readFile(abs).catch(() => null);
      if (raw) hits.set(path.relative(root, abs), sha256(raw));
      else hasUnresolved = true;
    }
  }
  // 任一脚本路径解析失败（如 sh -c 内含 cd）即禁止复用缓存；完全无脚本 token（如内联脚本）时 argv 已完整覆盖内容
  if (hasUnresolved) return 'unresolved';
  if (!hits.size) return 'none';
  const joined = [...hits.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([p, h]) => `${p}:${h}`).join('\n');
  return sha256(joined).slice(0, 16);
}

/** 解析单文件本地导入（相对路径与别名），供关联文件收集与变异缓存传递依赖共用 */
async function resolveLocalImports(root, rel, txt) {
  const out = [];
  const segs = rel.split('/');
  const srcRoot = segs.indexOf('src') >= 0 ? segs.slice(0, segs.indexOf('src') + 1).join('/') : '';
  for (const m of txt.matchAll(IMPORT_SPEC_RE)) {
    const spec = m[1];
    const baseRel = spec.startsWith('./') || spec.startsWith('..') ? path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec))
      : (spec.startsWith('@/') && srcRoot ? path.posix.join(srcRoot, spec.slice(2)) : null);
    if (!baseRel) continue;
    const stripped = baseRel.replace(/\.[cm]?js$/, '');
    const stems = stripped !== baseRel ? [baseRel, stripped] : [baseRel];
    const cands = [...stems.flatMap((b) => ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.mts', '.cts'].map((x) => `${b}${x}`)), path.posix.join(baseRel, 'index.ts'), path.posix.join(baseRel, 'index.tsx')];
    for (const cand of cands) { if ((await stat(path.join(root, cand)).catch(() => null))?.isFile()) { out.push(cand); break; } }
  }
  return out;
}

/** 从起始文件集展开本地导入传递闭包（供变异缓存与交付陈旧复核统一依赖深度口径） */
async function expandLocalDeps(root, seeds, maxHops = 3) {
  const depSet = new Set(seeds);
  for (let frontier = [...seeds], hop = 0; hop < maxHops && frontier.length; hop += 1) {
    const next = [];
    for (const rel of frontier) for (const d of await resolveLocalImports(root, rel, await readFile(path.join(root, rel), 'utf8').catch(() => ''))) if (!depSet.has(d)) { depSet.add(d); next.push(d); }
    frontier = next;
  }
  return depSet;
}

/** 收集本特性直接依赖的测试、本地导入与交付脚本路径（供关联越界检测与 ship 阶段新增关联复核） */
export async function collectDirectRelatedFiles(root, featureDir, changedFiles, plugin) {
  const related = new Set();
  const changedSet = new Set(changedFiles ?? []);
  const testSeeds = [];
  const resolveTests = plugin?.mutationConfig?.resolveTests;
  for (const rel of changedFiles ?? []) {
    if (!isTestFilePath(rel) && CODE_EXT_RE.test(rel) && typeof resolveTests === 'function') {
      for (const t of (await resolveTests(rel, root)) ?? []) { related.add(t); testSeeds.push(t); }
    }
    if (!CODE_EXT_RE.test(rel)) continue;
    for (const dep of await resolveLocalImports(root, rel, await readFile(path.join(root, rel), 'utf8').catch(() => ''))) related.add(dep);
  }
  for (const d of await expandLocalDeps(root, testSeeds, 3)) if (!changedSet.has(d)) related.add(d);
  const specTxt = await readFile(path.join(featureDir, 'spec.md'), 'utf8').catch(() => '');
  const tokens = specTxt.split(/\s+/);
  for (const tok of tokens) {
    const clean = tok.replace(/^[`'"]+|[`'",;)]+$/g, '');
    const hasSlash = clean.includes('/');
    if (hasSlash && ['.ts', '.mts', '.mjs', '.js', '.sh'].some((ext) => clean.endsWith(ext))) {
      const st = await stat(path.join(root, clean)).catch(() => null);
      if (st?.isFile()) related.add(clean);
    }
  }
  return [...related];
}

/** 双槽并发执行器（保留 firstFail + latest 红绿证据链、浏览器零 fail-open 与 worktree 缓存隔离） */
export async function runCommandCached(root, featureDir, state, { label, argv, kind = 'check', freshBrowser = false, codeTreeOid }) {
  const worktreeScope = (kind === 'browser' || kind === 'build') ? state.worktreeId : 'shared';
  const scriptSha = await computeCommandScriptSha(root, argv);
  const cacheKey = sha256(JSON.stringify([worktreeScope, argv, scriptSha, codeTreeOid]));
  const prev = state.commands?.[label];
  // 存在脚本路径却全部解析失败时（sh -c 内含 cd 与变量等），禁止复用旧缓存，防止改脚本后仍命中旧 PASS
  const scriptKnown = scriptSha !== 'unresolved';
  if (scriptKnown && !freshBrowser && prev?.latest?.cacheKey === cacheKey && prev.latest.exitCode === 0) {
    return { ...prev.latest, cacheHit: true };
  }
  const res = await runProcess(argv[0], argv.slice(1), root);
  const { effectiveExit, reason } = kind === 'browser'
    ? evaluateBrowserOutput(res.stdout, res.stderr, res.exitCode)
    : { effectiveExit: res.exitCode, reason: null };

  let logRel = path.posix.join('_qa', 'logs', `${label}-${cacheKey.slice(0, 8)}.log`);
  if (prev?.firstFail?.log === logRel) {
    logRel = path.posix.join('_qa', 'logs', `${label}-${cacheKey.slice(0, 8)}-${effectiveExit === 0 ? 'pass' : 'retry'}.log`);
  }
  const logAbs = path.join(featureDir, logRel);
  await mkdir(path.dirname(logAbs), { recursive: true });
  const extraHead = reason ? `# failOpenBlocked: ${reason}\n` : '';
  const header = `# qa-run v6\n# label: ${label}\n# kind: ${kind}\n# codeTreeOid: ${codeTreeOid}\n# worktreeId: ${state.worktreeId}\n# exit: ${effectiveExit}\n# rawExit: ${res.exitCode}\n${extraHead}# argv: ${JSON.stringify(argv)}\n\n`;
  await writeFile(logAbs, redactSensitiveText(`${header}${res.stdout}\n${res.stderr}`), 'utf8');

  const cmdText = (argv[0] === 'sh' && (argv[1] === '-lc' || argv[1] === '-c') && argv.length === 3) ? argv[2] : argv.join(' ');
  const slot = { kind, exitCode: effectiveExit, cmd: cmdText, codeTreeOid, worktreeId: state.worktreeId, cacheKey, log: logRel, durationMs: res.durationMs, at: new Date().toISOString() };
  const entry = prev ?? {};
  if (effectiveExit !== 0 && !entry.firstFail) entry.firstFail = slot;
  entry.latest = slot;
  state.commands[label] = entry;
  return { ...slot, cacheHit: false };
}

/** `qa check` 完整执行入口 */
export async function runCheck(root, featureDir, state, opts = {}) {
  const diskState = await readState(featureDir);
  if (diskState) {
    state.review = diskState.review ?? state.review ?? null;
    if (diskState.microReviews) state.microReviews = diskState.microReviews;
    const mergedCmds = { ...(diskState.commands ?? {}) };
    for (const [k, v] of Object.entries(state.commands ?? {})) {
      if (!mergedCmds[k] || (v?.latest?.at ?? '') >= (mergedCmds[k]?.latest?.at ?? '')) mergedCmds[k] = v;
    }
    state.commands = mergedCmds;
  }
  const codeTreeOid = await computeCodeTreeOid(root, state.scopes);
  const { files } = diffTreeOids(root, state.baseTreeOid, codeTreeOid);
  const changedFiles = files.filter((f) => f.status !== 'D').map((f) => f.path);
  const changedLineMap = getChangedLineMap(root, state.baseTreeOid, codeTreeOid);
  const plugin = opts.plugin === undefined ? await loadProjectRules(root) : opts.plugin;

  const ranLabels = new Set();
  // --and-run 登记的多探针缺省按浏览器严格校验（fail-closed）；非浏览器命令须显式 --kind check
  const explicitRuns = [...(opts.runLabel && opts.runArgv?.length ? [{ label: opts.runLabel, argv: opts.runArgv, kind: opts.kind }] : []), ...(opts.extraRuns ?? []).map((r) => ({ ...r, kind: r.kind ?? 'browser' }))];
  for (const run of explicitRuns) {
    const kind = run.kind || ((run.label.toLowerCase().includes('browser') || run.argv.join(' ').toLowerCase().includes('browser')) ? 'browser' : 'check');
    await runCommandCached(root, featureDir, state, { label: run.label, argv: run.argv, kind, freshBrowser: kind === 'browser' ? opts.freshBrowser : false, codeTreeOid });
    ranLabels.add(run.label);
  }
  const requiredLabels = [];
  if (plugin?.checkCommands) {
    const cmds = await plugin.checkCommands({ root, changedFiles });
    for (const c of cmds) requiredLabels.push(c.label);
    const pendingCmds = cmds.filter((c) => !ranLabels.has(c.label));
    if (pendingCmds.length) await Promise.all(pendingCmds.map((c) => runCommandCached(root, featureDir, state, { ...c, freshBrowser: c.kind === 'browser' ? opts.freshBrowser : false, codeTreeOid })));
  }

  const scopeFiles = listScopeFiles(root, state.scopes);
  const ast = await runDiffAstLint(root, { changedFiles, changedLineMap, scopeFiles, plugin, forceNoTs: opts.forceNoTs });
  const mut = await runMutationGate(root, { changedFiles, changedLineMap, plugin, codeTreeOid, worktreeMutate: opts.worktreeMutate, skipMutation: opts.skipMutation, cacheFile: path.join(featureDir, '_qa', 'mutation-cache.json') });
  const relatedFiles = await collectDirectRelatedFiles(root, featureDir, changedFiles, plugin);
  // 记录关联文件内容摘要，供 ship 阶段识别 check 之后被改弱或删除的关联测试（codeTreeOid 只覆盖 scopes）
  const relatedFileHashes = Object.fromEntries(await Promise.all([...relatedFiles].sort().map(async (t) => [t, sha256(await readFile(path.join(root, t), 'utf8').catch(() => ''))])));
  const { relatedOutside, unrelatedOutside } = findRelatedDirtyOutsideScopes(root, state.scopes, relatedFiles);

  const cmdFailures = Object.entries(state.commands ?? {}).filter(([, v]) => v.latest?.codeTreeOid === codeTreeOid && v.latest.exitCode !== 0);
  const missingRequired = requiredLabels.filter((lbl) => { const l = state.commands?.[lbl]?.latest; return !l || l.codeTreeOid !== codeTreeOid || l.exitCode !== 0; });
  const passed = ast.errors.length === 0 && mut.summary.survived === 0 && cmdFailures.length === 0 && missingRequired.length === 0 && relatedOutside.length === 0;
  state.lastCheck = { codeTreeOid, passed, astFindings: ast.errors, astWarnings: ast.warnings, mutationSummary: mut.summary, outOfScopePackages: mut.outOfScopePackages, uncoveredUiFiles: mut.uncoveredUiFiles, relatedDirtyOutsideScope: relatedOutside, unrelatedDirtyOutsideScope: unrelatedOutside, relatedFileHashes, checkedAt: new Date().toISOString() };
  await writeStateMerged(featureDir, (disk) => ({ ...state, ...(disk.microReviews ? { microReviews: { ...disk.microReviews, ...(state.microReviews ?? {}) } } : {}) }));
  return state.lastCheck;
}
