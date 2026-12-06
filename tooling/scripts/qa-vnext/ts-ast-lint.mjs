import { spawnSync } from 'node:child_process';
import { readFile, readdir, lstat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const DB_DRIVER_PATTERNS = [
  /^@repo\/(?:db|redis)(?:\/|$)/,
  /^(?:pg|postgres|drizzle-orm|prisma|@prisma\/client|ioredis|redis|mysql2?|mongodb|mongoose|better-sqlite3|sqlite3)(?:\/|$)/,
];
const AUTH_STORAGE_KEY_RE = /(?:token|auth|session)/i;
const LOGIN_ENDPOINT_RE = /\/api\/(?:auth\/)?(?:login|signin|sign-in|register)/i;
const TC_PASS_MARKER_RE = /\[TC\d+-\d+\]\s+PASS/;
const TC_FAIL_MARKER_RE = /\[TC\d+-\d+\]\s+FAIL/;

const WEAK_EXPECT_MATCHERS = new Set(['toBeDefined', 'toBeTruthy', 'toBeTypeOf']);
const IDENTICAL_LITERAL_MATCHERS = new Set(['toBe', 'toEqual', 'toStrictEqual']);
const NEXTJS_CONVENTION_EXPORTS = new Set([
  'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS',
  'default', 'metadata', 'generateMetadata', 'generateStaticParams',
  'dynamic', 'revalidate', 'runtime', 'viewport', 'config', 'middleware',
]);

const CREDENTIAL_PATTERNS = [
  // Set-Cookie 只认「键=值」形态的真实 Cookie 头，避免中文注释里的「Set-Cookie: 前缀」等描述性文字误报
  { label: 'Set-Cookie 响应头', pattern: /Set-Cookie:\s*[A-Za-z0-9._-]+=[^;\s]{8,}/i },
  { label: 'URL 查询串凭据', pattern: /[?&](?:access_token|refresh_token|token|api_key)=[A-Za-z0-9._/+=-]{12,}/i },
  { label: 'refresh_token 明文', pattern: /\brefresh_token\s*=\s*(?:['"][A-Za-z0-9._/+=-]{12,}['"]|[A-Za-z0-9._/+=-]{16,})/i },
  { label: 'Bearer 令牌', pattern: /Authorization:\s*Bearer\s+[A-Za-z0-9._/+=-]{20,}/i },
  { label: '云厂商与平台密钥前缀', pattern: /['"](?:sk-(?:proj-|live-|ant-|or-)?[A-Za-z0-9_-]{12,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,})['"]/ },
  { label: 'API Key / Secret 字面量赋值', pattern: /\b(?:api[_-]?key|client[_-]?secret|private[_-]?key|secret)\s*[:=]\s*['"][A-Za-z0-9._/+=-]{16,}['"]/i },
  { label: 'access_token 字面量赋值', pattern: /\baccess_token\s*[:=]\s*['"][A-Za-z0-9._/+=-]{16,}['"]/i },
  { label: 'password 字面量赋值', pattern: /\bpassword\s*[:=]\s*['"][^\s'"`]{16,}['"]/i },
  { label: '会话或令牌高熵字面量赋值', pattern: /\b(?:session|sid|token|auth|jwt)\s*[:=]\s*['"](?=[A-Za-z0-9._/+=-]*\d)[A-Za-z0-9._/+=-]{16,}['"]/i },
];
const CREDENTIAL_PLACEHOLDERS = ['***', 'REDACTED', 'mock-token'];
const TEST_PLACEHOLDER_PREFIX_RE = /^(?:\*+|REDACTED|mock[-_]|test[-_]|dummy[-_]|fake[-_]|example[-_]|sample[-_]|placeholder)/i;
const HIGH_ENTROPY_MIX_RE = /(?=[A-Za-z0-9._/+=-]*[A-Z])(?=[A-Za-z0-9._/+=-]*[a-z])(?=[A-Za-z0-9._/+=-]*\d)/;

function isCredentialPlaceholder(match) {
  const value = match.trim();
  const tail = value.split(/[=:]/).pop()?.trim().replace(/^['"]|['"]$/g, '') ?? '';
  if (CREDENTIAL_PLACEHOLDERS.some((p) => tail === p || value === `Set-Cookie: ${p}`)) return true;
  // 仅放行低熵占位符；含大写+小写+数字混合高熵串或 sk- 前缀一律拦截
  if (/^sk-/i.test(tail) || HIGH_ENTROPY_MIX_RE.test(tail)) return false;
  return TEST_PLACEHOLDER_PREFIX_RE.test(tail);
}

export function hasCredentialLeak(text) {
  const source = String(text ?? '');
  return CREDENTIAL_PATTERNS.some(({ pattern }) => {
    const matches = source.match(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`)) ?? [];
    return matches.some((m) => !isCredentialPlaceholder(m));
  });
}

/** 统一脱敏凭据片段（与 hasCredentialLeak 共用 CREDENTIAL_PATTERNS 单源） */
export function redactSensitiveText(text) {
  let output = String(text ?? '');
  for (const { pattern } of CREDENTIAL_PATTERNS) {
    output = output.replace(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`), (match) => (
      isCredentialPlaceholder(match) ? match : '[REDACTED]'
    ));
  }
  return output;
}

/**
 * 决策 1-B：自动探测宿主已安装的 typescript 编译器 API；
 * 在无 typescript 的非 TS 仓库返回 null，交由轻量文件级回退器处理。
 */
export function loadHostTypeScript(repoRoot, { forceNoTs = false } = {}) {
  if (forceNoTs) return null;
  const candidates = [];
  if (repoRoot) candidates.push(path.join(repoRoot, 'package.json'));
  candidates.push(import.meta.url);

  for (const anchor of candidates) {
    try {
      const req = createRequire(anchor);
      const ts = req('typescript');
      if (ts && typeof ts.createSourceFile === 'function') return ts;
    } catch {
      // 尝试下一个解析锚点
    }
  }
  return null;
}

function scriptKindFor(ts, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.tsx') return ts.ScriptKind.TSX;
  if (ext === '.jsx') return ts.ScriptKind.JSX;
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function lineOf(sf, node) {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function literalKey(ts, node) {
  if (!node) return null;
  if (node.kind === ts.SyntaxKind.TrueKeyword) return 'bool:true';
  if (node.kind === ts.SyntaxKind.FalseKeyword) return 'bool:false';
  if (node.kind === ts.SyntaxKind.NullKeyword) return 'null';
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return `str:${node.text}`;
  if (ts.isNumericLiteral(node)) return `num:${node.text}`;
  return null;
}

function isPseudoAssertionCall(ts, node) {
  if (!ts.isCallExpression(node)) return false;
  const expr = node.expression;
  const arg0 = node.arguments[0];

  // check(true) / assert(true) / verify(true) / mark*(true)
  if (ts.isIdentifier(expr) && /^(?:check|assert|verify|mark[A-Z]\w*)$/.test(expr.text)) {
    return arg0?.kind === ts.SyntaxKind.TrueKeyword;
  }
  // assert.ok(true)
  if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.expression) && expr.expression.text === 'assert' && expr.name.text === 'ok') {
    return arg0?.kind === ts.SyntaxKind.TrueKeyword;
  }
  // expect(<lit>).toBe(<same-lit>) 或 expect(<id>).toBe(<same-id>)
  if (
    ts.isPropertyAccessExpression(expr)
    && IDENTICAL_LITERAL_MATCHERS.has(expr.name.text)
    && ts.isCallExpression(expr.expression)
    && ts.isIdentifier(expr.expression.expression)
    && expr.expression.expression.text === 'expect'
  ) {
    const lhsNode = expr.expression.arguments[0];
    const lhs = literalKey(ts, lhsNode);
    const rhs = literalKey(ts, arg0);
    if (lhs !== null && lhs === rhs) return true;
    if (lhsNode && arg0 && ts.isIdentifier(lhsNode) && ts.isIdentifier(arg0) && lhsNode.text === arg0.text) {
      return true;
    }
  }
  return false;
}

/** 测试文件支持显式可审计豁免注释 `qa-lint-ignore CREDENTIAL_LEAK`（过程脚本 scripts/ 永不豁免） */
function stripIgnoredCredentialLines(source) {
  const lines = String(source ?? '').split(/\r?\n/);
  const kept = [];
  let skipNext = false;
  for (const line of lines) {
    if (skipNext) {
      skipNext = false;
      continue;
    }
    if (/qa-lint-ignore-next-line\s+CREDENTIAL_LEAK/.test(line)) {
      skipNext = true;
      continue;
    }
    if (/qa-lint-ignore\s+CREDENTIAL_LEAK/.test(line)) continue;
    kept.push(line);
  }
  return kept.join('\n');
}

/** 对测试文件（*.test.* / *.spec.*）执行 AST 伪断言（ERROR）与弱断言（WARN，左移 B1-V1）检查 */
export function analyzeTestFileAst(ts, relPath, source) {
  const sf = ts.createSourceFile(relPath, source, ts.ScriptTarget.Latest, true, scriptKindFor(ts, relPath));
  const errors = [];
  const warnings = [];

  if (hasCredentialLeak(stripIgnoredCredentialLines(source))) {
    errors.push({ code: 'CREDENTIAL_LEAK', level: 'ERROR', file: relPath, line: 1, message: '检测到疑似凭据或令牌明文泄露（若为脱敏器合成测试样本请标注 // qa-lint-ignore CREDENTIAL_LEAK）' });
  }

  function isTestBlockCall(node) {
    if (!ts.isCallExpression(node)) return false;
    const expr = node.expression;
    if (ts.isIdentifier(expr) && (expr.text === 'it' || expr.text === 'test')) return true;
    if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.expression) && (expr.expression.text === 'it' || expr.expression.text === 'test')) {
      return expr.name.text !== 'skip' && expr.name.text !== 'todo' && expr.name.text !== 'each';
    }
    // 支持 it.each(rows)('title', fn) / test.each(rows)('title', fn) / it.only.each(rows)(...)
    if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression) && expr.expression.name.text === 'each') {
      const target = expr.expression.expression;
      if (ts.isIdentifier(target) && (target.text === 'it' || target.text === 'test')) return true;
      if (ts.isPropertyAccessExpression(target) && ts.isIdentifier(target.expression) && (target.expression.text === 'it' || target.expression.text === 'test')) {
        return target.name.text !== 'skip' && target.name.text !== 'todo';
      }
    }
    return false;
  }

  function walk(node) {
    if (isPseudoAssertionCall(ts, node)) {
      errors.push({
        code: 'PSEUDO_ASSERTION',
        level: 'ERROR',
        file: relPath,
        line: lineOf(sf, node),
        message: `检测到字面恒真伪断言：${node.getText(sf)}`,
      });
    }

    if (isTestBlockCall(node)) {
      const titleNode = node.arguments[0];
      const title = (titleNode && (ts.isStringLiteral(titleNode) || ts.isNoSubstitutionTemplateLiteral(titleNode)))
        ? titleNode.text
        : '<unnamed>';
      const body = node.arguments[1];
      let totalAssertions = 0;
      let strongAssertions = 0;

      function scanBody(n) {
        if (ts.isCallExpression(n)) {
          const e = n.expression;
          // Vitest/Jest expect(...).matcher(...)
          if (ts.isPropertyAccessExpression(e)) {
            const matcher = e.name.text;
            let base = e.expression;
            // 支持 expect(x).not.toBe(...)
            if (ts.isPropertyAccessExpression(base) && (base.name.text === 'not' || base.name.text === 'resolves' || base.name.text === 'rejects')) {
              base = base.expression;
            }
            if (ts.isCallExpression(base) && ts.isIdentifier(base.expression) && base.expression.text === 'expect') {
              totalAssertions += 1;
              const a0 = base.arguments[0];
              const isArrayShapeOnly = a0 && ts.isCallExpression(a0)
                && a0.expression.getText(sf) === 'Array.isArray'
                && matcher === 'toBe';
              if (!WEAK_EXPECT_MATCHERS.has(matcher) && !isArrayShapeOnly) {
                strongAssertions += 1;
              }
            }
            // Node assert.*(...)
            if (ts.isIdentifier(e.expression) && e.expression.text === 'assert') {
              totalAssertions += 1;
              if (matcher !== 'ok' || n.arguments[0]?.kind !== ts.SyntaxKind.TrueKeyword) {
                strongAssertions += 1;
              }
            }
          }
        }
        ts.forEachChild(n, scanBody);
      }

      if (body) scanBody(body);
      if (totalAssertions === 0 || strongAssertions === 0) {
        warnings.push({
          code: 'WEAK_ASSERTION',
          level: 'WARN',
          file: relPath,
          line: lineOf(sf, node),
          title,
          totalAssertions,
          strongAssertions,
          message: `用例「${title}」缺少强行为断言（total=${totalAssertions}, strong=${strongAssertions}）`,
        });
      }
    }

    ts.forEachChild(node, walk);
  }

  walk(sf);
  return { errors, warnings };
}

function subtreeHasFailOrExit(ts, sf, node) {
  let found = false;
  function scan(n) {
    if (found) return;
    if (ts.isThrowStatement(n)) { found = true; return; }
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
      if (TC_FAIL_MARKER_RE.test(n.text)) { found = true; return; }
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)
      && ts.isIdentifier(n.expression.expression) && n.expression.expression.text === 'process'
      && n.expression.name.text === 'exit') {
      const arg = n.arguments[0];
      if (!arg || !(ts.isNumericLiteral(arg) && arg.text === '0')) { found = true; return; }
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken
      && n.left.getText(sf) === 'process.exitCode'
      && !(ts.isNumericLiteral(n.right) && n.right.text === '0')) {
      found = true;
      return;
    }
    ts.forEachChild(n, scan);
  }
  scan(node);
  return found;
}

const TC_PASS_DYNAMIC_RE = /\[TC[^\]]*\]\s+PASS/;

function flattenStringConcat(ts, node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return node.head.text + node.templateSpans.map((s) => `01${s.literal.text}`).join('');
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return `${flattenStringConcat(ts, node.left)}${flattenStringConcat(ts, node.right)}`;
  }
  return '01';
}

function subtreePrintsPassMarker(ts, node) {
  let found = false;
  function scan(n) {
    if (found) return;
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && TC_PASS_MARKER_RE.test(n.text)) {
      found = true;
      return;
    }
    if (ts.isTemplateExpression(n) && TC_PASS_DYNAMIC_RE.test(flattenStringConcat(ts, n))) {
      found = true;
      return;
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken && TC_PASS_DYNAMIC_RE.test(flattenStringConcat(ts, n))) {
      found = true;
      return;
    }
    ts.forEachChild(n, scan);
  }
  scan(node);
  return found;
}

/** 对过程脚本（scripts/*.mjs）执行 AST 认证绕过、条件跳过、伪断言与响应注入检查 */
export function analyzeScriptAst(ts, relPath, source) {
  const sf = ts.createSourceFile(relPath, source, ts.ScriptTarget.Latest, true, scriptKindFor(ts, relPath));
  const errors = [];
  const warnings = [];

  if (hasCredentialLeak(source)) {
    errors.push({ code: 'CREDENTIAL_LEAK', level: 'ERROR', file: relPath, line: 1, message: '过程脚本含疑似凭据或令牌明文' });
  }

  // 轻量单跳存储别名追踪（捕获 const s = localStorage; s.setItem('sessionToken', ...)）
  const storageAliases = new Set();

  function isNetworkRequestCall(expr) {
    if (ts.isIdentifier(expr) && expr.text === 'fetch') return true;
    if (ts.isPropertyAccessExpression(expr)) {
      const prop = expr.name.text;
      const objText = expr.expression.getText(sf);
      if (/^(?:window|globalThis)\.fetch$/.test(`${objText}.${prop}`)) return true;
      if (/(?:^|\.)(?:axios|request|apiClient|got|superagent)$/.test(objText) && /^(?:post|put|patch|get|fetch|delete|request)$/i.test(prop)) return true;
    }
    return false;
  }

  function walk(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const initText = node.initializer.getText(sf);
      if (/(?:^|\.)(?:localStorage|sessionStorage)$/.test(initText)) {
        storageAliases.add(node.name.text);
      }
    }

    if (isPseudoAssertionCall(ts, node)) {
      errors.push({
        code: 'PSEUDO_ASSERTION',
        level: 'ERROR',
        file: relPath,
        line: lineOf(sf, node),
        message: `检测到字面恒真伪断言：${node.getText(sf)}`,
      });
    }

    // 1. 静态 import 数据库/Redis 驱动
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      if (DB_DRIVER_PATTERNS.some((re) => re.test(spec))) {
        errors.push({
          code: 'AUTH_BYPASS_IN_SCRIPT',
          level: 'ERROR',
          file: relPath,
          line: lineOf(sf, node),
          message: `过程脚本禁止导入数据存储驱动：${spec}`,
        });
      }
    }

    // 2. 函数调用：动态 import / require DB / addCookies / localStorage.setItem / page.route / dispatchEvent
    if (ts.isCallExpression(node)) {
      const expr = node.expression;
      const arg0 = node.arguments[0];
      if (expr.kind === ts.SyntaxKind.ImportKeyword && arg0 && (ts.isStringLiteral(arg0) || ts.isNoSubstitutionTemplateLiteral(arg0))) {
        if (DB_DRIVER_PATTERNS.some((re) => re.test(arg0.text))) {
          errors.push({
            code: 'AUTH_BYPASS_IN_SCRIPT',
            level: 'ERROR',
            file: relPath,
            line: lineOf(sf, node),
            message: `过程脚本禁止动态导入数据存储驱动：${arg0.text}`,
          });
        }
      }
      if (ts.isIdentifier(expr) && expr.text === 'require' && arg0 && ts.isStringLiteral(arg0)) {
        if (DB_DRIVER_PATTERNS.some((re) => re.test(arg0.text))) {
          errors.push({
            code: 'AUTH_BYPASS_IN_SCRIPT',
            level: 'ERROR',
            file: relPath,
            line: lineOf(sf, node),
            message: `过程脚本禁止 require 数据存储驱动：${arg0.text}`,
          });
        }
      }
      if (ts.isPropertyAccessExpression(expr)) {
        const prop = expr.name.text;
        const objText = expr.expression.getText(sf);
        if (prop === 'addCookies' || prop === 'signInWithPassword' || /^__login/i.test(prop)) {
          errors.push({
            code: 'AUTH_BYPASS_IN_SCRIPT',
            level: 'ERROR',
            file: relPath,
            line: lineOf(sf, node),
            message: `过程脚本禁止注入 Cookie 或在脚本内登录：${prop}()`,
          });
        }
        const isStorageTarget = /(?:localStorage|sessionStorage)$/.test(objText) || storageAliases.has(objText);
        if (prop === 'setItem' && isStorageTarget && arg0 && ts.isStringLiteral(arg0) && AUTH_STORAGE_KEY_RE.test(arg0.text)) {
          errors.push({
            code: 'AUTH_BYPASS_IN_SCRIPT',
            level: 'ERROR',
            file: relPath,
            line: lineOf(sf, node),
            message: `过程脚本禁止写入认证存储键：${arg0.text}`,
          });
        }
        if (prop === 'route' && /(?:page|context)$/.test(objText)) {
          warnings.push({
            code: 'RESPONSE_INJECTION',
            level: 'WARN',
            file: relPath,
            line: lineOf(sf, node),
            message: `过程脚本使用网络路由拦截（${objText}.route），须标注响应注入`,
          });
        }
        if (prop === 'dispatchEvent') {
          warnings.push({
            code: 'SYNTHETIC_INPUT',
            level: 'WARN',
            file: relPath,
            line: lineOf(sf, node),
            message: '过程脚本使用页面内合成事件 dispatchEvent，仅可用于前置条件',
          });
        }
      }
      // 仅对真实网络请求调用拦截登录/注册接口（放行 console.log / page.goto 等非 API 调用）
      if (isNetworkRequestCall(expr) && arg0 && (ts.isStringLiteral(arg0) || ts.isNoSubstitutionTemplateLiteral(arg0)) && LOGIN_ENDPOINT_RE.test(arg0.text)) {
        errors.push({
          code: 'AUTH_BYPASS_IN_SCRIPT',
          level: 'ERROR',
          file: relPath,
          line: lineOf(sf, node),
          message: `过程脚本禁止调用登录/注册接口：${arg0.text}`,
        });
      }
    }

    // 3. document.cookie = ... / window.fetch = ...
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const leftText = node.left.getText(sf);
      if (leftText === 'document.cookie') {
        errors.push({
          code: 'AUTH_BYPASS_IN_SCRIPT',
          level: 'ERROR',
          file: relPath,
          line: lineOf(sf, node),
          message: '过程脚本禁止直接写 document.cookie',
        });
      }
      if (leftText === 'window.fetch' || leftText === 'globalThis.fetch') {
        warnings.push({
          code: 'RESPONSE_INJECTION',
          level: 'WARN',
          file: relPath,
          line: lineOf(sf, node),
          message: `过程脚本覆写 ${leftText}，须标注响应注入`,
        });
      }
    }

    // 4. 条件静默跳过：[TCxx-n] PASS 位于无失败/退出分支的 if 中
    if (ts.isIfStatement(node) && subtreePrintsPassMarker(ts, node.thenStatement)) {
      const hasFailBranch = node.elseStatement && subtreeHasFailOrExit(ts, sf, node.elseStatement);
      if (!hasFailBranch) {
        errors.push({
          code: 'CONDITIONAL_MARKER_SKIP',
          level: 'ERROR',
          file: relPath,
          line: lineOf(sf, node),
          message: 'PASS 标记位于无失败退出分支的 if 语句内，存在静默跳过风险',
        });
      }
    }

    ts.forEachChild(node, walk);
  }

  walk(sf);
  return { errors, warnings };
}

/** AST 孤立导出检测（左移 B1-C3 死代码）：扫描变更生产文件中全仓零外部引用的导出符号 */
export async function detectDeadExports(ts, root, prodFiles) {
  const warnings = [];
  for (const rel of prodFiles) {
    if (/(?:\.test|\.spec|\.d)\.[cm]?[jt]sx?$/.test(rel)) continue;
    if (/(?:^|\/)index\.[cm]?[jt]sx?$/.test(rel)) continue;
    const abs = path.join(root, rel);
    const source = await readFile(abs, 'utf8').catch(() => null);
    if (source === null) continue;
    const sf = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true, scriptKindFor(ts, rel));

    const exportedSymbols = [];
    for (const stmt of sf.statements) {
      const hasExport = Boolean(stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
      const hasDefault = Boolean(stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword));
      if (!hasExport || hasDefault) continue;

      if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) || ts.isEnumDeclaration(stmt)) && stmt.name) {
        exportedSymbols.push({ name: stmt.name.text, line: lineOf(sf, stmt) });
      } else if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) {
            exportedSymbols.push({ name: decl.name.text, line: lineOf(sf, decl) });
          }
        }
      }
    }

    for (const sym of exportedSymbols) {
      if (NEXTJS_CONVENTION_EXPORTS.has(sym.name)) continue;
      // 使用 --untracked 覆盖新建未暂存调用方，同时排除 .scratch/ 防止文档提及掩盖死代码
      const grep = spawnSync('git', ['grep', '-l', '-F', '-w', '--untracked', '--', sym.name], {
        cwd: root,
        encoding: 'utf8',
      });
      const hits = (grep.stdout ?? '')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((file) => file && file !== rel && !file.startsWith('.scratch/'));
      if (hits.length === 0) {
        warnings.push({
          code: 'DEAD_EXPORT',
          level: 'WARN',
          file: rel,
          line: sym.line,
          symbol: sym.name,
          message: `导出符号 ${sym.name} 在仓库中无任何外部引用（疑似死代码）`,
        });
      }
    }
  }
  return warnings;
}

/** AST 谓词行窗核验：取代 PREDICATE_KEYWORDS 正则，封堵 :1 敷衍引用 */
export function hasAstPredicateNearLine(ts, relPath, source, targetLine, radius = 5) {
  if (!Number.isInteger(targetLine) || targetLine < 1) return false;
  const sf = ts.createSourceFile(relPath, source, ts.ScriptTarget.Latest, true, scriptKindFor(ts, relPath));
  const minLine = targetLine === 1 ? 1 : Math.max(1, targetLine - radius);
  const maxLine = targetLine === 1 ? 1 : targetLine + radius;
  let found = false;

  function visit(node) {
    if (found) return;
    if (ts.isImportDeclaration(node)) return;
    const line = lineOf(sf, node);
    if (line >= minLine && line <= maxLine) {
      if (ts.isThrowStatement(node)) { found = true; return; }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
        && node.left.getText(sf) === 'process.exitCode'
        && !(ts.isNumericLiteral(node.right) && node.right.text === '0')) {
        found = true;
        return;
      }
      if (ts.isCallExpression(node)) {
        const expr = node.expression;
        const name = ts.isIdentifier(expr)
          ? expr.text
          : ts.isPropertyAccessExpression(expr)
            ? expr.name.text
            : '';
        if (/^(?:expect|assert|check|verify|strictEqual|deepStrictEqual|equal|notEqual|match|rejects|throws|toBe|toEqual|toMatch|toContain|toBeVisible|toHaveText|toHaveCount)$/.test(name)) {
          found = true;
          return;
        }
        if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.expression) && expr.expression.text === 'process' && expr.name.text === 'exit') {
          const arg = node.arguments[0];
          if (!arg || !(ts.isNumericLiteral(arg) && arg.text === '0')) { found = true; return; }
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return found;
}

/** 轻量无 TS 降级扫描器（~20 LOC）：仅做凭据泄露检测，绝不维护手写 JS 词法正则 */
async function runFallbackLint(featureDir, scriptFiles) {
  const errors = [];
  for (const rel of scriptFiles) {
    const abs = path.join(featureDir, rel);
    const source = await readFile(abs, 'utf8').catch(() => null);
    if (source !== null && hasCredentialLeak(source)) {
      errors.push({ code: 'CREDENTIAL_LEAK', level: 'ERROR', file: rel, line: 1, message: '检测到疑似凭据或令牌明文泄露' });
    }
  }
  return { mode: 'fallback', ok: errors.length === 0, errors, warnings: [] };
}

/** 统一运行阶段 4 静态左移检查（自动探测 TS AST，无 TS 时平滑降级） */
export async function runAstLint(
  root,
  featureDir,
  { prodFiles = [], testFiles = [], scriptFiles = null, forceNoTs = false } = {},
) {
  let scripts = scriptFiles;
  if (scripts === null) {
    const scriptsDir = path.join(featureDir, 'scripts');
    const entries = await readdir(scriptsDir, { recursive: true }).catch(() => []);
    scripts = [];
    for (const ent of entries) {
      const full = path.join(scriptsDir, ent);
      const info = await lstat(full).catch(() => null);
      if (info?.isFile() && /\.[cm]?[jt]sx?$/.test(ent)) {
        scripts.push(path.posix.join('scripts', ent.split(path.sep).join('/')));
      }
    }
  }

  const ts = loadHostTypeScript(root, { forceNoTs });
  if (!ts) {
    return runFallbackLint(featureDir, scripts);
  }

  const errors = [];
  const warnings = [];

  for (const rel of scripts) {
    const source = await readFile(path.join(featureDir, rel), 'utf8').catch(() => null);
    if (source === null) continue;
    const res = analyzeScriptAst(ts, rel, source);
    errors.push(...res.errors);
    warnings.push(...res.warnings);
  }

  for (const rel of testFiles) {
    const source = await readFile(path.join(root, rel), 'utf8').catch(() => null);
    if (source === null) continue;
    const res = analyzeTestFileAst(ts, rel, source);
    errors.push(...res.errors);
    warnings.push(...res.warnings);
  }

  if (prodFiles.length) {
    warnings.push(...await detectDeadExports(ts, root, prodFiles));
  }

  return {
    mode: 'ts-ast',
    ok: errors.length === 0,
    errors,
    warnings,
  };
}
