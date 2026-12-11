/**
 * QA 工作流（Schema 7 · vNext³）执行期证伪核心引擎：
 * Diff-Scoped AST、精确源码变异算子、跨包依赖闭合缓存、结构化浏览器探针守卫与引擎混改拦截。
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, readlink, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  appendEvent, classifyFile, computeCodeTreeOid, computeRuntimeDepsOid, diffTreeOids,
  findRelatedDirtyOutsideScopes, getChangedLineMap, git, listDirtyFiles, listScopeFiles, readState, sha256, writeStateMerged,
} from './core-git.mjs';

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
const SCRIPT_EXTS = ['.mjs', '.cjs', '.ts', '.mts', '.tsx', '.jsx', '.js'];
const CONVENTION_EXPORTS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'default', 'metadata', 'generateMetadata', 'generateStaticParams', 'dynamic', 'revalidate', 'runtime', 'viewport', 'config', 'middleware']);
const AUTH_KEY_RE = /(?:token|auth|session)/i;
const DB_PKG_MARKERS = ['pg', 'postgres', 'drizzle-orm', 'prisma', 'ioredis', 'redis', 'mysql', 'mongodb', 'mongoose', 'sqlite'];
const IMPORT_SPEC_RE = /(?:from\s+|import\s*\(?\s*|require\s*\(\s*)['"]([^'"]+)['"]/g;
const ERR_ANCHOR_RE = /\bFAIL\b|AssertionError|TypeError|ReferenceError|Failed Tests|\berror\b|FATAL/i;
const ANSI_ESC = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

function isPlaceholder(match) {
  const tail = match.trim().split(/[=:]/).pop()?.trim().replace(/^['"]|['"]$/g, '') ?? '';
  if (tail === '***' || tail === 'REDACTED' || tail === 'mock-token') return true;
  if (tail.toLowerCase().startsWith('sk-') || HIGH_ENTROPY_RE.test(tail)) return false;
  return PLACEHOLDER_RE.test(tail);
}

/** 检测文本是否包含未脱敏凭据 */
export function hasCredentialLeak(text) {
  const src = String(text ?? '');
  return CREDENTIAL_PATTERNS.some(({ re }) => {
    const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
    return (src.match(new RegExp(re.source, flags)) ?? []).some((m) => !isPlaceholder(m));
  });
}

/** 将文本中的疑似明文凭据掩码为 [REDACTED] */
export function redactSensitiveText(text) {
  let out = String(text ?? '');
  for (const { re } of CREDENTIAL_PATTERNS) {
    const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
    out = out.replace(new RegExp(re.source, flags), (m) => (isPlaceholder(m) ? m : '[REDACTED]'));
  }
  return out;
}

/** 动态解析宿主仓库安装的 TypeScript 编译器；缺失时自动降级 */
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

/** 加载项目级 QA 规则插件（带 mtime 破缓存） */
export async function loadProjectRules(root) {
  const pluginPath = path.join(root, 'tooling', 'scripts', 'qa-rules.mjs');
  const st = await stat(pluginPath).catch(() => null);
  if (!st?.isFile()) return null;
  return import(`${pathToFileURL(pluginPath).href}?t=${Math.trunc(st.mtimeMs)}`);
}

/** 判断路径是否属于测试文件 */
export function isTestFilePath(relPath) {
  return classifyFile(relPath) === 'test';
}

function isScriptPath(relPath) {
  return relPath.includes('scripts/') && CODE_EXT_RE.test(relPath);
}

function scriptKindFor(ts, relPath) {
  const lower = relPath.toLowerCase();
  if (lower.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (lower.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function lineOf(sf, node) {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

/** 用 TS 词法扫描器收集文件内全部非注释标识符集合 */
function collectIdentifierTokens(ts, content) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, content);
  const ids = new Set();
  for (let tok = scanner.scan(); tok !== ts.SyntaxKind.EndOfFileToken; tok = scanner.scan()) {
    if (tok === ts.SyntaxKind.Identifier) ids.add(scanner.getTokenValue());
  }
  return ids;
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
    if (ts.isReturnStatement(n) && (!n.expression || [ts.SyntaxKind.UndefinedKeyword, ts.SyntaxKind.NullKeyword, ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(n.expression.kind))) {
      hasEarlyReturnOrExit0 = true;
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
  for (const ln of hasLineScope ? changedLines : lines.map((_, i) => i + 1)) {
    const txt = lines[ln - 1] ?? '';
    if (!txt.includes('qa-lint-ignore CREDENTIAL_LEAK') && hasCredentialLeak(txt)) {
      errors.push({ code: 'CREDENTIAL_LEAK', file: relPath, line: ln, message: '检测到疑似凭据或令牌明文泄露' });
    }
  }
  const isTest = isTestFilePath(relPath);
  const isScript = isScriptPath(relPath);
  const silentSkipExempt = (plugin?.nonProcessScriptPaths ?? []).some((p) => {
    const n = p.endsWith('/') ? p.slice(0, -1) : p;
    return relPath === n || relPath.startsWith(`${n}/`);
  });
  const walk = (node) => {
    const ln = lineOf(sf, node);
    if (ts.isCallExpression(node) && inChanged(ln)) {
      const expr = node.expression;
      const a0 = node.arguments[0];
      const txt = expr.getText(sf);
      if ((['check', 'assert', 'verify'].includes(txt) || txt === 'assert.ok') && a0?.kind === ts.SyntaxKind.TrueKeyword) {
        errors.push({ code: 'PSEUDO_ASSERTION', file: relPath, line: ln, message: `检测到恒真伪断言：${node.getText(sf)}` });
      }
      if (isTest && ts.isPropertyAccessExpression(expr) && ts.isCallExpression(expr.expression) && expr.expression.expression.getText(sf) === 'expect'
        && SAME_VALUE_MATCHERS.has(expr.name.text) && isSameExpectValue(ts, sf, expr.expression.arguments[0], a0)) {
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
      if (hasSilentEarlyExit(ts, node.thenStatement, sf)) errors.push({ code: 'CONDITIONAL_SKIP_IN_SCRIPT', file: relPath, line: ln, message: '过程脚本禁止通过条件判断静默跳过' });
    }
    const testCall = isTest ? classifyTestCall(ts, node) : null;
    if (testCall?.kind === 'skip' && inChanged(ln) && !lines[ln - 1]?.includes('qa-lint-ignore SKIPPED_TEST')) {
      errors.push({ code: 'SKIPPED_TEST', file: relPath, line: ln, message: '变更行禁止新增无豁免的跳过测试' });
    }
    if (testCall?.kind === 'test') {
      const endLn = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
      if ((!hasLineScope || [...changedLines].some((l) => l >= ln && l <= endLn)) && testCall.body) {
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
            } else if (ts.isIdentifier(n.expression.expression) && n.expression.expression.text === 'assert'
              && (NODE_ASSERT_METHODS.has(matcher) || (matcher === 'ok' && n.arguments[0]?.kind !== ts.SyntaxKind.TrueKeyword))) {
              total += 1;
              strong += 1;
            }
          }
          ts.forEachChild(n, scan);
        };
        scan(testCall.body);
        if (total === 0 || strong === 0) errors.push({ code: 'WEAK_ASSERTION', file: relPath, line: ln, message: `测试块缺少强断言（total=${total}, strong=${strong}）` });
        else for (const wln of weakLines) if (inChanged(wln) && !lines[wln - 1]?.includes('qa-lint-ignore')) warnings.push({ code: 'WEAK_ASSERTION_MIXED', level: 'WARN', file: relPath, line: wln, message: '强断言旁夹带弱断言' });
      }
    }
    ts.forEachChild(node, walk);
  };
  walk(sf);
  if (typeof plugin?.astRules === 'function') {
    for (const item of plugin.astRules({ ts, sf, filePath: relPath, content, changedLines, isTest, lineOf: (n) => lineOf(sf, n) }) ?? []) {
      (item.level === 'WARN' ? warnings : errors).push(item);
    }
  }
  return { sf, errors, warnings };
}

/** 对变更文件执行 Diff-Scoped AST 静态证伪 */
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
        if (!line.includes('qa-lint-ignore CREDENTIAL_LEAK') && hasCredentialLeak(line)) errors.push({ code: 'CREDENTIAL_LEAK', file: rel, line: ln, message: '检测到疑似凭据或令牌明文泄露' });
      }
      continue;
    }
    const res = analyzeFileAst(ts, rel, content, linesSet, plugin);
    errors.push(...res.errors);
    warnings.push(...res.warnings);
    if (!isTestFilePath(rel) && !isScriptPath(rel)) {
      for (const exp of collectExportedNames(ts, res.sf)) if (!linesSet || linesSet.has(exp.line)) candidateExports.push({ ...exp, file: rel });
    }
  }
  if (candidateExports.length && scopeFiles.length && ts) {
    const trackedOut = git(root, ['ls-files', '-z'], { allowFail: true });
    const tracked = trackedOut.status === 0 ? trackedOut.stdout.split('\0').filter((f) => f && !f.startsWith('.scratch/') && !isTestFilePath(f) && !isScriptPath(f)) : [];
    const searchFiles = [...new Set([...scopeFiles, ...tracked])].filter((f) => CODE_EXT_RE.test(f));
    const tokenSets = await Promise.all(searchFiles.map(async (f) => ({ f, ids: collectIdentifierTokens(ts, await readFile(path.join(root, f), 'utf8').catch(() => '')) })));
    for (const exp of candidateExports) {
      if (!tokenSets.some(({ f, ids }) => f !== exp.file && ids.has(exp.name))) {
        errors.push({ code: 'DEAD_EXPORT', file: exp.file, line: exp.line, message: `新增导出符号「${exp.name}」在作用域内零引用` });
      }
    }
  }
  return { errors, warnings, tsAvailable: Boolean(ts) };
}

/** AST 精确变异算子生成 + 全量豁免台账（绝不误伤 JSX 属性字面量与类型节点） */
export function generateAstMutations(ts, relPath, content, changedLines, maxMutants = 8) {
  const lines = content.split('\n');
  const suppressions = [];
  const suppressedLines = new Set();
  const targetLines = changedLines?.size ? [...changedLines].sort((a, b) => a - b) : lines.map((_, i) => i + 1);
  for (const ln of targetLines) {
    const raw = lines[ln - 1] ?? '';
    const m = raw.match(/qa-(mutate|lint)-ignore(?::\s*(.+?))?(?:\*\/|\*\/\})?\s*$/);
    if (m) {
      suppressedLines.add(ln);
      suppressions.push({ file: relPath, line: ln, directive: `qa-${m[1]}-ignore`, reason: (m[2] ?? '').replace(/\*\/\}?$/, '').trim() || '（未填理由）', snippet: raw.trim().slice(0, 100) });
    }
  }
  if (!ts) return { mutants: [], suppressions, statusTag: suppressions.some((s) => s.directive === 'qa-mutate-ignore') ? `MUTATION_SUPPRESSED(${suppressions.length})` : 'NO_MUTABLE_OP' };
  const sf = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, scriptKindFor(ts, relPath));
  const BIN_SWAP = new Map([
    [ts.SyntaxKind.EqualsEqualsEqualsToken, '!=='],
    [ts.SyntaxKind.ExclamationEqualsEqualsToken, '==='],
    [ts.SyntaxKind.GreaterThanEqualsToken, '>'],
    [ts.SyntaxKind.LessThanEqualsToken, '<'],
    [ts.SyntaxKind.GreaterThanToken, '>='],
    [ts.SyntaxKind.LessThanToken, '<='],
    [ts.SyntaxKind.EqualsEqualsToken, '!='],
    [ts.SyntaxKind.ExclamationEqualsToken, '=='],
    [ts.SyntaxKind.AmpersandAmpersandToken, '||'],
    [ts.SyntaxKind.BarBarToken, '&&'],
    [ts.SyntaxKind.QuestionQuestionToken, '||'],
  ]);
  const mutants = [];
  const seenOps = new Set();
  const inTypeCtx = (n) => {
    for (let c = n.parent; c; c = c.parent) if (ts.isTypeNode(c) || ts.isInterfaceDeclaration(c) || ts.isTypeAliasDeclaration(c)) return true;
    return false;
  };
  const visit = (node) => {
    if (mutants.length >= maxMutants) return;
    const ln = lineOf(sf, node);
    const allowed = (!changedLines?.size || changedLines.has(ln)) && !suppressedLines.has(ln);
    if (allowed && !inTypeCtx(node)) {
      if (ts.isBinaryExpression(node) && BIN_SWAP.has(node.operatorToken.kind)) {
        const opKey = `${ln}:${node.operatorToken.kind}`;
        if (!seenOps.has(opKey)) {
          const s = node.operatorToken.getStart(sf);
          const e = node.operatorToken.getEnd();
          const from = content.slice(s, e);
          const to = BIN_SWAP.get(node.operatorToken.kind);
          mutants.push({ line: ln, from: ` ${from} `, to: ` ${to} `, mutated: `${content.slice(0, s)}${to}${content.slice(e)}` });
          seenOps.add(opKey);
        }
      } else if ((node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) && !ts.isJsxAttribute(node.parent) && !ts.isJsxExpression(node.parent?.parent)) {
        const opKey = `${ln}:${node.kind}`;
        if (!seenOps.has(opKey)) {
          const s = node.getStart(sf);
          const e = node.getEnd();
          const from = content.slice(s, e);
          const to = from === 'true' ? 'false' : 'true';
          mutants.push({ line: ln, from, to, mutated: `${content.slice(0, s)}${to}${content.slice(e)}` });
          seenOps.add(opKey);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  const mutSups = suppressions.filter((s) => s.directive === 'qa-mutate-ignore');
  const statusTag = !mutants.length && mutSups.length ? `MUTATION_SUPPRESSED(${mutSups.length})` : (!mutants.length ? 'NO_MUTABLE_OP' : 'MUTABLE');
  return { mutants, suppressions, statusTag };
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

/** 自动发现工作区软链包名与相对路径映射（兼容根与子包依赖目录，0 宿主硬编码） */
async function detectWorkspaceInfo(root, pkgRoot = '.') {
  const rootReal = await realpath(root).catch(() => path.resolve(root));
  const dirs = new Set();
  const pkgMap = new Map();
  const inspectLink = async (pkgName, linkPath) => {
    const target = await realpath(linkPath).catch(() => null);
    if (!target || !target.startsWith(`${rootReal}${path.sep}`)) return;
    const rel = path.relative(rootReal, target).replaceAll('\\', '/');
    if (!rel || rel.startsWith('node_modules') || rel.startsWith('..')) return;
    dirs.add(rel.endsWith('/') ? rel : `${rel}/`);
    pkgMap.set(pkgName, rel);
  };
  const nmDirs = [...new Set([path.join(root, 'node_modules'), path.join(root, pkgRoot, 'node_modules')])];
  for (const nm of nmDirs) {
    for (const e of await readdir(nm, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(nm, e.name);
      if (e.name.startsWith('@') && e.isDirectory()) {
        for (const sub of await readdir(full, { withFileTypes: true }).catch(() => [])) {
          if (sub.isSymbolicLink()) await inspectLink(`${e.name}/${sub.name}`, path.join(full, sub.name));
        }
      } else if (e.isSymbolicLink()) await inspectLink(e.name, full);
    }
  }
  return { dirs: [...dirs].sort(), pkgMap };
}

async function cloneDirSafe(src, dst, skipNames, isRoot = true) {
  await mkdir(dst, { recursive: true, mode: 0o700 });
  await Promise.all((await readdir(src, { withFileTypes: true })).map(async (e) => {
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

async function writeSandboxFileSafely(targetFile, content) {
  await rm(targetFile, { force: true }).catch(() => {});
  await writeFile(targetFile, content, 'utf8');
}

/** 安全 CoW 并行单包源码变异门禁 */
export async function runMutationGate(root, { changedFiles, changedLineMap, plugin = null, skipMutation = false, cacheFile = null, wsInfo = null } = {}) {
  const ts = loadHostTypeScript(root);
  const info = wsInfo ?? await detectWorkspaceInfo(root, plugin?.mutationConfig?.packageRoot ?? '.');
  const cfg = plugin?.mutationConfig ?? { inScope: ['src/'], workspacePackages: info.dirs, packageRoot: '.', runner: null, resolveTests: null };
  const outOfScopePackages = [];
  const uncoveredUiFiles = [];
  const targets = [];
  const allSuppressions = [];

  for (const rel of changedFiles ?? []) {
    const fKind = classifyFile(rel, plugin);
    if (fKind === 'test' || fKind === 'doc' || fKind === 'tooling') continue;
    if ((cfg.workspacePackages ?? []).some((p) => rel.startsWith(p))) {
      outOfScopePackages.push({ file: rel, code: 'MUTATION_OUT_OF_SCOPE(workspace-pkg)', routedTo: 'review' });
      continue;
    }
    const inSinglePkg = (cfg.inScope ?? []).some((p) => rel.startsWith(p));
    if (!inSinglePkg || !CODE_EXT_RE.test(rel) || typeof cfg.resolveTests !== 'function' || typeof cfg.runner !== 'function') {
      uncoveredUiFiles.push({ file: rel, code: 'UNCOVERED_BY_MUTATION', reason: inSinglePkg ? '无关联单测配置' : '非单包逻辑代码' });
      continue;
    }
    const tests = await cfg.resolveTests(rel, root);
    if (!tests?.length) {
      uncoveredUiFiles.push({ file: rel, code: 'UNCOVERED_BY_MUTATION', reason: '无关联单测覆盖' });
      continue;
    }
    const content = await readFile(path.join(root, rel), 'utf8').catch(() => null);
    const linesSet = changedLineMap?.get(rel);
    const astMut = content ? generateAstMutations(ts, rel, content, linesSet) : { mutants: [], suppressions: [], statusTag: 'NO_MUTABLE_OP' };
    allSuppressions.push(...astMut.suppressions);
    if (!astMut.mutants.length) {
      const mutSupCount = astMut.suppressions.filter((s) => s.directive === 'qa-mutate-ignore').length;
      uncoveredUiFiles.push({
        file: rel,
        code: mutSupCount ? astMut.statusTag : 'UNCOVERED_BY_MUTATION',
        reason: mutSupCount ? `变更行全部被 qa-mutate-ignore 豁免（${mutSupCount} 处）` : '变更行无有效变异算子（纯排版/样式/类型）',
      });
      continue;
    }
    targets.push({ file: rel, content, tests, mutants: astMut.mutants, linesSet });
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
      const depSet = await expandLocalDeps(root, target.tests, 3, info.pkgMap);
      const testHashes = await Promise.all([...depSet].sort().map(async (t) => `${t}:${sha256(await readFile(path.join(root, t), 'utf8').catch(() => ''))}`));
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
            if (res.exitCode === 0 && job.testArgs.length > 1) res = await cfg.runner(sandbox, job.testArgs.slice(1), runProcess);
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
    for (const d of summary.details) if (d._fKey) {
      const key = d._fKey;
      delete d._fKey;
      summary.killed += d.killed;
      summary.survived += d.survived;
      if (mutCache) mutCache[key] = { file: d.file, tests: d.tests, total: d.total, killed: d.killed, survived: d.survived, survivors: d.survivors };
    }
    if (cacheFile && mutCache) {
      await mkdir(path.dirname(cacheFile), { recursive: true });
      await writeFile(cacheFile, `${JSON.stringify(Object.fromEntries(Object.entries(mutCache).slice(-200)))}\n`, 'utf8');
    }
    summary.durationMs = Date.now() - started;
  }
  return { summary, outOfScopePackages, uncoveredUiFiles, suppressions: allSuppressions };
}

/** 结构化浏览器探针守卫：要求含合法 QA_PROBE JSON 行且全部 ok === true */
function evaluateStructuredBrowserOutput(stdout, stderr, exitCode) {
  if (exitCode !== 0) return { effectiveExit: exitCode, reason: null, probes: [] };
  const clean = `${stdout}\n${stderr}`.replaceAll(ANSI_ESC, '');
  if (!clean.trim()) return { effectiveExit: 1, reason: 'BROWSER_EMPTY_OUTPUT', probes: [] };
  const probes = [];
  for (const line of clean.split('\n')) {
    const idx = line.indexOf('QA_PROBE ');
    if (idx < 0) continue;
    try {
      const obj = JSON.parse(line.slice(idx + 9).trim());
      if (obj && typeof obj === 'object') probes.push(obj);
    } catch { return { effectiveExit: 1, reason: 'BROWSER_MALFORMED_PROBE', probes }; }
  }
  if (!probes.length) return { effectiveExit: 1, reason: 'BROWSER_NO_STRUCTURED_PROBE', probes };
  if (probes.some((p) => p.ok !== true)) return { effectiveExit: 1, reason: 'BROWSER_PROBE_ASSERTION_FAILED', probes };
  return { effectiveExit: 0, reason: null, probes };
}

/** 展平 sh -c 识别 --root/--cwd/-C 相对路径基目录，并补齐 .tsx/.jsx 扩展名 */
export async function computeCommandScriptSha(root, argv) {
  const hits = new Map();
  let hasUnresolved = false;
  let cmdBase = root;
  const flat = [];
  for (const arg of argv ?? []) flat.push(...String(arg).replaceAll('<', ' ').replaceAll('>', ' ').replaceAll('"', ' ').replaceAll("'", ' ').replaceAll(';', ' ').split(/\s+/).filter(Boolean));
  for (let i = 0; i < flat.length - 1; i += 1) {
    if (['--root', '--cwd', '-C'].includes(flat[i]) && flat[i + 1] && !flat[i + 1].startsWith('-')) {
      cmdBase = path.isAbsolute(flat[i + 1]) ? flat[i + 1] : path.resolve(root, flat[i + 1]);
      break;
    }
  }
  const extOk = (s) => SCRIPT_EXTS.some((e) => s.endsWith(e));
  for (const tok of flat) {
    if (tok.startsWith('-') || tok.includes('http:') || tok.includes('https:') || !extOk(tok)) continue;
    const c1 = path.isAbsolute(tok) ? tok : path.resolve(root, tok);
    const c2 = path.isAbsolute(tok) ? tok : path.resolve(cmdBase, tok);
    let raw = await readFile(c1).catch(() => null);
    let used = c1;
    if (!raw && c2 !== c1) { raw = await readFile(c2).catch(() => null); used = c2; }
    if (raw) hits.set(path.relative(root, used), sha256(raw));
    else hasUnresolved = true;
  }
  if (hasUnresolved) return 'unresolved';
  if (!hits.size) return 'none';
  return sha256([...hits.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([p, h]) => `${p}:${h}`).join('\n')).slice(0, 16);
}

/** 使用 TS AST 提取静态/动态 import、export from 与 require（无 TS 时降级正则） */
function extractImportSpecs(ts, rel, txt) {
  if (!ts) return [...txt.matchAll(IMPORT_SPEC_RE)].map((m) => m[1]);
  const sf = ts.createSourceFile(rel, txt, ts.ScriptTarget.Latest, false, scriptKindFor(ts, rel));
  const specs = [];
  const walk = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      specs.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.arguments.length >= 1 && ts.isStringLiteralLike(node.arguments[0])
      && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      specs.push(node.arguments[0].text);
    }
    ts.forEachChild(node, walk);
  };
  walk(sf);
  return specs;
}

/** 解析单文件本地及跨工作区包导入（自动发现 pkgMap，0 宿主私货） */
async function resolveLocalImports(root, rel, txt, pkgMap = null, ts = null) {
  if (!CODE_EXT_RE.test(rel)) return [];
  const out = [];
  const segs = rel.split('/');
  const srcRoot = segs.indexOf('src') >= 0 ? segs.slice(0, segs.indexOf('src') + 1).join('/') : '';
  for (const spec of extractImportSpecs(ts, rel, txt)) {
    let baseRel = null;
    if (spec.startsWith('./') || spec.startsWith('..')) baseRel = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
    else if (spec.startsWith('@/') && srcRoot) baseRel = path.posix.join(srcRoot, spec.slice(2));
    else if (pkgMap) {
      for (const [pkg, dir] of pkgMap) {
        if (spec === pkg || spec.startsWith(`${pkg}/`)) {
          const sub = spec === pkg ? 'src/index' : path.posix.join('src', spec.slice(pkg.length + 1));
          baseRel = path.posix.join(dir, sub);
          break;
        }
      }
    }
    if (!baseRel) continue;
    const stripped = baseRel.replace(/\.[cm]?js$/, '');
    const stems = stripped !== baseRel ? [baseRel, stripped] : [baseRel];
    const cands = [...stems.flatMap((b) => ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.mts', '.cts'].map((x) => `${b}${x}`)), path.posix.join(baseRel, 'index.ts'), path.posix.join(baseRel, 'index.tsx'), path.posix.join(path.posix.dirname(baseRel), 'index.ts')];
    for (const cand of cands) if ((await stat(path.join(root, cand)).catch(() => null))?.isFile()) { out.push(cand); break; }
  }
  return out;
}

async function expandLocalDeps(root, seeds, maxHops = 3, pkgMap = null) {
  const ts = loadHostTypeScript(root);
  const depSet = new Set(seeds);
  for (let frontier = [...seeds], hop = 0; hop < maxHops && frontier.length; hop += 1) {
    const next = [];
    for (const rel of frontier) {
      for (const d of await resolveLocalImports(root, rel, await readFile(path.join(root, rel), 'utf8').catch(() => ''), pkgMap, ts)) {
        if (!depSet.has(d)) { depSet.add(d); next.push(d); }
      }
    }
    frontier = next;
  }
  return depSet;
}

/** 收集变更源码的关联测试、传递依赖闭包及交付脚本 */
export async function collectDirectRelatedFiles(root, featureDir, changedFiles, plugin, wsInfo = null) {
  const info = wsInfo ?? await detectWorkspaceInfo(root, plugin?.mutationConfig?.packageRoot ?? '.');
  const related = new Set();
  const changedSet = new Set(changedFiles ?? []);
  const prodAndTestSeeds = [...changedSet];
  const resolveTests = plugin?.mutationConfig?.resolveTests;
  for (const rel of changedFiles ?? []) {
    if (!isTestFilePath(rel) && CODE_EXT_RE.test(rel) && typeof resolveTests === 'function') {
      for (const t of (await resolveTests(rel, root)) ?? []) { related.add(t); prodAndTestSeeds.push(t); }
    }
  }
  for (const d of await expandLocalDeps(root, prodAndTestSeeds, 3, info.pkgMap)) if (!changedSet.has(d)) related.add(d);
  const specTxt = await readFile(path.join(featureDir, 'spec.md'), 'utf8').catch(() => '');
  for (const tok of specTxt.split(/\s+/)) {
    const clean = tok.replace(/^[`'"]+|[`'",;)]+$/g, '');
    if (clean.includes('/') && ['.ts', '.mts', '.mjs', '.js', '.sh'].some((ext) => clean.endsWith(ext))) {
      if ((await stat(path.join(root, clean)).catch(() => null))?.isFile()) related.add(clean);
    }
  }
  return [...related];
}

function formatCompactLog(rawOut, effectiveExit) {
  const clean = rawOut.replaceAll(ANSI_ESC, '');
  const lines = clean.split('\n');
  if (effectiveExit === 0) {
    const tail = lines.slice(-80);
    const tailSet = new Set(tail);
    const extraProbes = [...new Set(lines.filter((l) => l.includes('QA_PROBE ') && !tailSet.has(l)))];
    return extraProbes.length ? [...extraProbes, '...', ...tail].join('\n') : tail.join('\n');
  }
  const errIdx = [];
  const probeIdx = [];
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i];
    if (l.includes('QA_PROBE ')) probeIdx.push(i);
    if (ERR_ANCHOR_RE.test(l) && !(l.includes('QA_PROBE ') && l.includes('"ok":true'))) errIdx.push(i);
  }
  const cappedErr = errIdx.length > 50 ? [...errIdx.slice(0, 30), ...errIdx.slice(-20)] : errIdx;
  const keep = new Set();
  for (let i = 0; i < Math.min(5, lines.length); i += 1) keep.add(i);
  for (let i = Math.max(0, lines.length - 40); i < lines.length; i += 1) keep.add(i);
  for (const i of cappedErr) for (let d = -2; d <= 2; d += 1) if (i + d >= 0 && i + d < lines.length) keep.add(i + d);
  for (const i of probeIdx) keep.add(i);
  const sorted = [...keep].sort((a, b) => a - b);
  const body = [];
  for (let k = 0; k < sorted.length; k += 1) {
    if (k > 0 && sorted[k] > sorted[k - 1] + 1) body.push('...');
    body.push(lines[sorted[k]]);
  }
  const sigAnchor = errIdx.length ? lines[errIdx[errIdx.length - 1]] : (probeIdx.map((i) => lines[i]).find((l) => !l.includes('"ok":true')) ?? lines.find((l) => l.trim()) ?? '');
  return { body: body.join('\n'), failSignature: sigAnchor.trim().slice(0, 140) };
}

/** 并发安全且带双槽红→绿证据链及失败签名去重的缓存命令执行器 */
export async function runCommandCached(root, featureDir, state, { label, argv, kind = 'check', fresh = false, freshBrowser = false, codeTreeOid }) {
  const worktreeScope = (kind === 'browser' || kind === 'build') ? state.worktreeId : 'shared';
  const scriptSha = await computeCommandScriptSha(root, argv);
  const cacheKey = sha256(JSON.stringify([worktreeScope, argv, scriptSha, codeTreeOid]));
  const prev = state.commands?.[label];
  const bypass = fresh || (kind === 'browser' && freshBrowser);
  if (scriptSha !== 'unresolved' && !bypass && prev?.latest?.cacheKey === cacheKey) {
    if (prev.latest.exitCode === 0) return { ...prev.latest, cacheHit: true };
    if (kind !== 'browser' && prev.latest.failSignature) return { ...prev.latest, cacheHit: true, dedupedFail: true };
  }
  const res = await runProcess(argv[0], argv.slice(1), root);
  const evalRes = kind === 'browser' ? evaluateStructuredBrowserOutput(res.stdout, res.stderr, res.exitCode) : { effectiveExit: res.exitCode, reason: null };
  let logRel = path.posix.join('_qa', 'logs', `${label}-${cacheKey.slice(0, 8)}.log`);
  if (prev?.firstFail?.log === logRel) logRel = path.posix.join('_qa', 'logs', `${label}-${cacheKey.slice(0, 8)}-${evalRes.effectiveExit === 0 ? 'pass' : 'retry'}.log`);
  const logAbs = path.join(featureDir, logRel);
  await mkdir(path.dirname(logAbs), { recursive: true });
  const compacted = formatCompactLog(`${res.stdout}\n${res.stderr}`, evalRes.effectiveExit);
  const logBody = typeof compacted === 'string' ? compacted : compacted.body;
  const failSig = typeof compacted === 'string' ? null : compacted.failSignature;
  const header = `# qa-run v7\n# label: ${label}\n# kind: ${kind}\n# runtimeDepsOid: ${codeTreeOid}\n# worktreeId: ${state.worktreeId}\n# exit: ${evalRes.effectiveExit}\n# rawExit: ${res.exitCode}\n${evalRes.reason ? `# failOpenBlocked: ${evalRes.reason}\n` : ''}# argv: ${JSON.stringify(argv)}\n\n`;
  await writeFile(logAbs, redactSensitiveText(`${header}${logBody}`), 'utf8');
  const cmdText = (argv[0] === 'sh' && (argv[1] === '-lc' || argv[1] === '-c') && argv.length === 3) ? argv[2] : argv.join(' ');
  const slot = { kind, exitCode: evalRes.effectiveExit, cmd: cmdText, codeTreeOid, worktreeId: state.worktreeId, cacheKey, log: logRel, durationMs: res.durationMs, at: new Date().toISOString(), ...(failSig ? { failSignature: failSig } : {}) };
  const entry = prev ?? {};
  if (evalRes.effectiveExit !== 0 && !entry.firstFail) entry.firstFail = slot;
  entry.latest = slot;
  state.commands[label] = entry;
  await appendEvent(featureDir, { type: 'cmd', label, kind, exitCode: evalRes.effectiveExit, durationMs: res.durationMs, codeTreeOid, ...(failSig ? { failSignature: failSig } : {}) });
  return { ...slot, cacheHit: false };
}

/** 执行 qa check 完整阶段：混改拦截、双树计算、并发命令、Diff AST 与单包变异 */
export async function runCheck(root, featureDir, state, opts = {}) {
  const fullTreeOid = await computeCodeTreeOid(root, state.scopes);
  const { files } = diffTreeOids(root, state.baseTreeOid, fullTreeOid);
  const changedFiles = files.filter((f) => f.status !== 'D').map((f) => f.path);
  const changedLineMap = getChangedLineMap(root, state.baseTreeOid, fullTreeOid);
  const plugin = opts.plugin === undefined ? await loadProjectRules(root) : opts.plugin;

  const enginePaths = plugin?.enginePaths ?? ['tooling/scripts/qa'];
  const companionPaths = plugin?.engineCompanionPaths ?? ['.claude/skills', ...enginePaths.map((p) => path.posix.dirname(p)).filter((d) => d && d !== '.')];
  const isUnder = (f, prefixes) => prefixes.some((p) => f === p || f.startsWith(`${p}/`));
  const mixCandidates = [...new Set([...changedFiles, ...listDirtyFiles(root)])];
  const touchesEngine = mixCandidates.some((f) => isUnder(f, enginePaths));
  const touchesFeature = mixCandidates.some((f) => !isUnder(f, enginePaths) && !isUnder(f, companionPaths) && f !== 'package.json' && classifyFile(f, plugin) !== 'doc');
  if (touchesEngine && touchesFeature && !opts.allowEngineMix) {
    throw new Error('ENGINE_FEATURE_MIXED_COMMIT：禁止在同一特性变更中混改 QA 引擎与业务代码/样式/测试（独立变更请传 --allow-engine-mix）');
  }

  const wsInfo = await detectWorkspaceInfo(root, plugin?.mutationConfig?.packageRoot ?? '.');
  const relatedFiles = await collectDirectRelatedFiles(root, featureDir, changedFiles, plugin, wsInfo);
  const runtimeDepsOid = await computeRuntimeDepsOid(root, state.scopes, relatedFiles, plugin);

  const ranLabels = new Set();
  const commandCacheHits = {};
  const explicitRuns = [...(opts.runLabel && opts.runArgv?.length ? [{ label: opts.runLabel, argv: opts.runArgv, kind: opts.kind }] : []), ...(opts.extraRuns ?? []).map((r) => ({ ...r, kind: r.kind ?? 'browser' }))];
  for (const run of explicitRuns) {
    const kind = run.kind || ((run.label.toLowerCase().includes('browser') || run.argv.join(' ').toLowerCase().includes('browser')) ? 'browser' : 'check');
    const r = await runCommandCached(root, featureDir, state, { label: run.label, argv: run.argv, kind, fresh: opts.fresh, freshBrowser: opts.freshBrowser, codeTreeOid: runtimeDepsOid });
    commandCacheHits[run.label] = Boolean(r.cacheHit);
    ranLabels.add(run.label);
  }
  const requiredLabels = [];
  if (plugin?.checkCommands) {
    const cmds = await plugin.checkCommands({ root, changedFiles });
    for (const c of cmds) requiredLabels.push(c.label);
    const pending = cmds.filter((c) => !ranLabels.has(c.label));
    if (pending.length) for (const [lbl, r] of await Promise.all(pending.map(async (c) => [c.label, await runCommandCached(root, featureDir, state, { ...c, fresh: opts.fresh, freshBrowser: opts.freshBrowser, codeTreeOid: runtimeDepsOid })]))) commandCacheHits[lbl] = Boolean(r.cacheHit);
  }

  const scopeFiles = listScopeFiles(root, state.scopes);
  const ast = await runDiffAstLint(root, { changedFiles, changedLineMap, scopeFiles, plugin, forceNoTs: opts.forceNoTs });
  const mut = await runMutationGate(root, { changedFiles, changedLineMap, plugin, skipMutation: opts.skipMutation, cacheFile: path.join(featureDir, '_qa', 'mutation-cache.json'), wsInfo });
  const relatedFileHashes = Object.fromEntries(await Promise.all([...relatedFiles].sort().map(async (t) => [t, sha256(await readFile(path.join(root, t), 'utf8').catch(() => ''))])));
  const { relatedOutside, unrelatedOutside } = findRelatedDirtyOutsideScopes(root, state.scopes, relatedFiles);
  const cmdFailures = Object.entries(state.commands ?? {}).filter(([, v]) => v.latest?.codeTreeOid === runtimeDepsOid && v.latest.exitCode !== 0);
  const missingRequired = requiredLabels.filter((lbl) => { const l = state.commands?.[lbl]?.latest; return !l || l.codeTreeOid !== runtimeDepsOid || l.exitCode !== 0; });
  const passed = ast.errors.length === 0 && mut.summary.survived === 0 && cmdFailures.length === 0 && missingRequired.length === 0 && relatedOutside.length === 0;
  state.lastCheck = { codeTreeOid: fullTreeOid, runtimeDepsOid, passed, commandCacheHits, astFindings: ast.errors, astWarnings: ast.warnings, mutationSummary: mut.summary, suppressions: mut.suppressions, outOfScopePackages: mut.outOfScopePackages, uncoveredUiFiles: mut.uncoveredUiFiles, relatedDirtyOutsideScope: relatedOutside, unrelatedDirtyOutsideScope: unrelatedOutside, relatedFileHashes, checkedAt: new Date().toISOString() };
  await writeStateMerged(featureDir, state);
  await appendEvent(featureDir, { type: 'check', passed, fullTreeOid, runtimeDepsOid, suppressions: mut.suppressions.length, cacheHits: Object.values(commandCacheHits).filter(Boolean).length });
  return state.lastCheck;
}
