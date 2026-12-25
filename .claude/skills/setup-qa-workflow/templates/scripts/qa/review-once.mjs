/**
 * QA 工作流（Schema 7 · vNext³）单轮独立审查打包、封存与三态核验交付引擎。
 * 废除独立微复核（Q2-A），严格升级全文件变异豁免至人工签章（Q1-A），强制声明式探针契约（Q3-A）。
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  appendEvent, classifyFile, computeCodeTreeOid, computeRuntimeDepsOid, diffTreeOids,
  findRelatedDirtyOutsideScopes, git, isPathInScopes, readState, sha256, writeStateMerged,
} from './core-git.mjs';
import { collectDirectRelatedFiles, loadHostTypeScript, loadProjectRules, redactSensitiveText } from './falsify.mjs';

const BLOCKED_SCHEMA5_KEYS = ['coverage', 'rereviews', 'round'];
const BUILD_CMD_RE = /\b(?:build|compile|tsc|webpack|vite|esbuild|rollup|typecheck)\b/i;
const DIFF_SPLIT_RE = /(?=^diff --git )/m;
const DIFF_HEADER_RE = /^diff --git a\/(.+?) b\/(.+)$/;
const ALLOWED_DECISIONS = new Set(['accept', 'waive', 'reject']);

function isSafeId(id) {
  return typeof id === 'string' && id.length > 0 && id.trim() === id && !id.includes('/') && !id.includes('\\') && !id.includes('..');
}

function parseDiffCoveredLineMap(patch) {
  const covered = new Map();
  const changed = new Map();
  const deleted = new Map();
  let cur = null;
  let newLn = 0;
  for (const line of String(patch ?? '').split('\n')) {
    if (line.startsWith('+++ b/')) { cur = line.slice(6).trim(); if (!covered.has(cur)) { covered.set(cur, new Set()); changed.set(cur, new Set()); deleted.set(cur, new Set()); } }
    else if (line.startsWith('+++ ')) cur = null;
    else if (cur && line.startsWith('@@ ')) {
      const m = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
      if (m) newLn = Number(m[1]);
    } else if (cur && line.startsWith('+')) { covered.get(cur).add(newLn); changed.get(cur).add(newLn); newLn += 1; }
    else if (cur && line.startsWith(' ')) { covered.get(cur).add(newLn); newLn += 1; }
    else if (cur && line.startsWith('-') && !line.startsWith('--- ') && newLn > 0) deleted.get(cur).add(newLn);
  }
  return { covered, changed, deleted };
}

/** 无损折叠 Diff 未变上下文行（保留 keep=1 锚点行）并做变更行逐行签名自检 */
export function foldDiffContextLossless(diffText, keepAround = 1) {
  const lines = String(diffText ?? '').split('\n');
  const isChange = lines.map((l) => (l.startsWith('+') && !l.startsWith('+++ ')) || (l.startsWith('-') && !l.startsWith('--- ')));
  const keep = lines.map((l, i) => {
    if (!l.startsWith(' ')) return true;
    for (let d = -keepAround; d <= keepAround; d += 1) if (isChange[i + d]) return true;
    return false;
  });
  const out = [];
  let run = 0;
  const flush = () => { if (run) { out.push(`[…${run} 行未变上下文省略…]`); run = 0; } };
  for (let i = 0; i < lines.length; i += 1) {
    if (!keep[i]) run += 1;
    else { flush(); out.push(lines[i]); }
  }
  flush();
  const compact = out.join('\n');
  const sig = (s) => s.split('\n').filter((l) => !l.startsWith(' ') && !l.startsWith('[…')).join('\n');
  if (sig(compact) !== sig(diffText)) throw new Error('DIFF_FOLD_LOSSY：折叠过程丢失变更行');
  return compact;
}

/** AST 未覆盖调用点索引：定位在 diff 中被修改的函数，输出同文件落在 diff 外的全部调用点 ±3 行微切片 */
export function buildUncoveredCallsiteIndex(ts, relPath, content, diffCoveredLines, changedLines = diffCoveredLines, deletedLines = null) {
  const lower = relPath.toLowerCase();
  if (!ts || !['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'].some((e) => lower.endsWith(e))) return [];
  const kind = lower.endsWith('.tsx') ? ts.ScriptKind.TSX : lower.endsWith('.jsx') ? ts.ScriptKind.JSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, kind);
  const lines = content.split('\n');
  const lineOf = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const modifiedFuncs = new Set();
  const collectFuncs = (node) => {
    let fnName = null;
    let bodyNode = null;
    if (ts.isFunctionDeclaration(node) && node.name && node.body) { fnName = node.name.text; bodyNode = node; }
    else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) { fnName = node.name.text; bodyNode = node.initializer; }
    else if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name) && node.body) { fnName = node.name.text; bodyNode = node; }
    if (fnName && bodyNode && fnName.length >= 4) {
      const sLn = lineOf(bodyNode.getStart(sf));
      const eLn = lineOf(bodyNode.getEnd());
      for (let l = sLn; l <= eLn; l += 1) if (changedLines?.has(l) || (l > sLn && deletedLines?.has(l))) { modifiedFuncs.add(fnName); break; }
    }
    ts.forEachChild(node, collectFuncs);
  };
  collectFuncs(sf);
  if (!modifiedFuncs.size) return [];
  const slices = [];
  const emitted = new Set();
  const findCalls = (node) => {
    if (ts.isCallExpression(node)) {
      const expr = node.expression;
      const callee = ts.isIdentifier(expr) ? expr.text : (ts.isPropertyAccessExpression(expr) ? expr.name.text : null);
      if (callee && modifiedFuncs.has(callee)) {
        const callLn = lineOf(node.getStart(sf));
        if (!diffCoveredLines?.has(callLn) && !emitted.has(callLn)) {
          emitted.add(callLn);
          const from = Math.max(1, callLn - 3);
          const to = Math.min(lines.length, callLn + 5);
          slices.push(`// ${relPath}:${from}-${to} (未覆盖调用点: ${callee})\n${lines.slice(from - 1, to).map((l, idx) => `${from + idx}: ${l}`).join('\n')}`);
        }
      }
    }
    ts.forEachChild(node, findCalls);
  };
  findCalls(sf);
  return slices;
}

const isPlainObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isSafeKey = (k) => typeof k === 'string' && k.length > 0 && !(k in Object.prototype);

/** 校验声明式探针契约结构（支持 requiredKeys / equals / notEquals / sameAs / range 五个零 eval 原语） */
export function validateProbeContract(contract) {
  if (!isPlainObj(contract)) return false;
  if (!Array.isArray(contract.requiredKeys) || !contract.requiredKeys.length || !contract.requiredKeys.every(isSafeKey)) return false;
  if (contract.equals !== undefined) {
    if (!isPlainObj(contract.equals)) return false;
    for (const [k, v] of Object.entries(contract.equals)) {
      if (!isSafeKey(k) || (v !== null && !['string', 'number', 'boolean'].includes(typeof v)) || (typeof v === 'number' && !Number.isFinite(v))) return false;
    }
  }
  if (contract.notEquals !== undefined) {
    if (!isPlainObj(contract.notEquals)) return false;
    for (const [k, v] of Object.entries(contract.notEquals)) {
      if (!isSafeKey(k) || !Array.isArray(v) || !v.length) return false;
    }
  }
  if (contract.sameAs !== undefined) {
    if (!isPlainObj(contract.sameAs)) return false;
    for (const [k, v] of Object.entries(contract.sameAs)) {
      if (!isSafeKey(k) || !isSafeKey(v)) return false;
    }
  }
  if (contract.range !== undefined) {
    if (!isPlainObj(contract.range)) return false;
    for (const [k, r] of Object.entries(contract.range)) {
      if (!isSafeKey(k) || !Array.isArray(r) || r.length !== 2 || typeof r[0] !== 'number' || typeof r[1] !== 'number' || !Number.isFinite(r[0]) || !Number.isFinite(r[1]) || r[0] > r[1]) return false;
    }
  }
  return true;
}

/** 校验日志中的 QA_PROBE JSON 行是否满足 finding.probeContract */
export function verifyProbeContract(logBody, findingId, contract) {
  if (!validateProbeContract(contract)) return { ok: false, detail: `PROBE_CONTRACT_INVALID：${findingId} 缺少有效声明式契约` };
  for (const line of String(logBody ?? '').split('\n')) {
    const idx = line.indexOf('QA_PROBE ');
    if (idx < 0) continue;
    let entry;
    try { entry = JSON.parse(line.slice(idx + 9).trim()); } catch { continue; }
    if (!entry || entry.finding !== findingId || entry.ok !== true || !isPlainObj(entry.observed)) continue;
    const obs = entry.observed;
    const missing = contract.requiredKeys.find((k) => !Object.hasOwn(obs, k));
    if (missing) return { ok: false, detail: `PROBE_CONTRACT_MISSING_KEY：${findingId} 实测对象缺少字段 ${missing}` };
    for (const [k, val] of Object.entries(contract.equals ?? {})) if (!Object.hasOwn(obs, k) || obs[k] !== val) return { ok: false, detail: `PROBE_CONTRACT_EQUALS_FAIL：${k}` };
    for (const [k, badList] of Object.entries(contract.notEquals ?? {})) if (!Object.hasOwn(obs, k) || badList.includes(obs[k])) return { ok: false, detail: `PROBE_CONTRACT_FORBIDDEN_VAL：${k}=${obs[k]}` };
    for (const [k, targetKey] of Object.entries(contract.sameAs ?? {})) if (!Object.hasOwn(obs, k) || !Object.hasOwn(obs, targetKey) || obs[k] !== obs[targetKey]) return { ok: false, detail: `PROBE_CONTRACT_MISMATCH：${k}!=${targetKey}` };
    for (const [k, r] of Object.entries(contract.range ?? {})) {
      if (!Object.hasOwn(obs, k) || typeof obs[k] !== 'number' || !Number.isFinite(obs[k]) || obs[k] < r[0] || obs[k] > r[1]) return { ok: false, detail: `PROBE_CONTRACT_RANGE_FAIL：${k}=${obs[k]}` };
    }
    return { ok: true, detail: `声明式契约校验通过（${findingId}）` };
  }
  return { ok: false, detail: `BROWSER_PROBE_CONTRACT_UNMET：未找到绑定 ${findingId} 且满足 probeContract 的 QA_PROBE 通过记录` };
}

/** 解析 spec.md 中 ## 交付命令 的可执行命令与构建豁免声明 */
export function parseDeliveryCommands(specText) {
  const lines = String(specText ?? '').split('\n');
  let inSection = false;
  let inCode = false;
  let buildExemption = null;
  const commands = [];
  for (const line of lines) {
    if (line.startsWith('## ')) { inSection = line.trim().includes('交付命令'); inCode = false; continue; }
    if (!inSection) continue;
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) { inCode = !inCode; continue; }
    if (inCode) { if (trimmed && !trimmed.startsWith('#')) commands.push(trimmed); }
    else if (trimmed.startsWith('构建豁免：') || trimmed.startsWith('构建豁免:')) buildExemption = trimmed;
  }
  return { commands, buildExemption };
}

/** 阶段 6：生成唯一自适应审查包（去 ADR 正文、去测试/.md diff、置顶豁免台账、未覆盖调用点索引、无损折叠上下文） */
export async function prepareReview(root, featureDir, { plugin = undefined } = {}) {
  const state = await readState(featureDir);
  if (!state) throw new Error('尚未初始化 _qa/state.json，请先运行 init');
  const prevSource = await readFile(path.join(featureDir, 'review.source.json'), 'utf8').then((t) => JSON.parse(t)).catch(() => null);
  if (state.review?.sealedAt || prevSource?.sealedAt) throw new Error('本特性已完成单轮全量独立审查（严格封顶 1 轮）；修复后请直接运行 ship');
  const fullTreeOid = await computeCodeTreeOid(root, state.scopes);
  if (!state.lastCheck || state.lastCheck.codeTreeOid !== fullTreeOid || !state.lastCheck.passed) {
    throw new Error('当前 codeTreeOid 下尚未通过 qa check 全绿前置检查，禁止进入独立审查');
  }
  const loadedPlugin = plugin === undefined ? await loadProjectRules(root) : plugin;
  const { files } = diffTreeOids(root, state.baseTreeOid, fullTreeOid, { unified: 0 });
  const docFiles = [];
  const testFiles = [];
  const codePaths = [];
  for (const f of files) {
    const kind = classifyFile(f.path, loadedPlugin);
    if (kind === 'doc') docFiles.push(f.path);
    else if (kind === 'test') testFiles.push(f.path);
    else codePaths.push(f.path);
  }
  const rawCodeDiff = codePaths.length ? diffTreeOids(root, state.baseTreeOid, fullTreeOid, { unified: 8, paths: codePaths }).patch : '';
  const foldedDiff = foldDiffContextLossless(rawCodeDiff, 1);
  const { covered: diffCoveredMap, changed: diffChangedMap, deleted: diffDeletedMap } = parseDiffCoveredLineMap(rawCodeDiff);
  const ts = loadHostTypeScript(root);
  const callsiteSlices = [];
  for (const f of files.filter((x) => x.status !== 'D' && codePaths.includes(x.path))) {
    const raw = await readFile(path.join(root, f.path), 'utf8').catch(() => null);
    if (raw) callsiteSlices.push(...buildUncoveredCallsiteIndex(ts, f.path, raw, diffCoveredMap.get(f.path), diffChangedMap.get(f.path), diffDeletedMap.get(f.path)));
  }
  const specText = await readFile(path.join(featureDir, 'spec.md'), 'utf8').catch(() => '');
  const adrRefs = [...new Set([...specText.matchAll(/\bADR[- ]?(\d{4})\b/gi)].map((m) => `ADR-${m[1]}`))].sort();
  const evidenceLogs = Object.values(state.commands ?? {}).flatMap((c) => [c.firstFail?.log, c.latest?.log].filter(Boolean));
  const suppressions = state.lastCheck.suppressions ?? [];
  const sameTree = state.review?.codeTreeOid === fullTreeOid;
  const nonce = sameTree && state.review?.nonce ? state.review.nonce : randomUUID();
  const dispatchedAt = sameTree && state.review?.dispatchedAt ? state.review.dispatchedAt : new Date().toISOString();
  await writeStateMerged(featureDir, (disk) => ({ ...disk, review: { nonce, codeTreeOid: fullTreeOid, runtimeDepsOid: state.lastCheck.runtimeDepsOid, dispatchedAt, completedAt: null, sealedAt: null } }));

  const md = [
    '# Schema 7 单一独立审查包（无损折叠 + AST 调用点索引）',
    `- codeTreeOid: \`${fullTreeOid}\`（仅 scopes 作用域快照树）`,
    `- runtimeDepsOid: \`${state.lastCheck.runtimeDepsOid}\`（作用域非文档文件 + 跨包依赖闭包；命令缓存与日志以此为准）`,
    `- nonce: \`${nonce}\``,
    `- 活跃 evidenceLogs 白名单：${evidenceLogs.length ? evidenceLogs.map((l) => `\`${l}\``).join('、') : '（无）'}`,
    `- 关联 ADR 引用（正文见 docs/adr/ 按需读取）：${adrRefs.length ? adrRefs.join('、') : '（无）'}`,
    `- 文档与测试摘要：文档 ${docFiles.length} 个（${docFiles.join('、') || '无'}）；测试 ${testFiles.length} 个（${testFiles.join('、') || '无'}）`,
    `- uncoveredUiFiles: ${state.lastCheck.uncoveredUiFiles?.length ? JSON.stringify(state.lastCheck.uncoveredUiFiles) : '（无）'}`,
    `- outOfScopePackages: ${state.lastCheck.outOfScopePackages?.length ? JSON.stringify(state.lastCheck.outOfScopePackages) : '（无）'}`,
    `- mutationSummary: ${JSON.stringify(state.lastCheck.mutationSummary)}`,
    `- **AST 豁免台账（${suppressions.length} 条，必查）**：${suppressions.length ? `\n${suppressions.map((s) => `  - \`${s.file}:${s.line}\` [${s.directive}] ${s.reason}`).join('\n')}` : '（无）'}`,
    '',
    '## 未在 Diff 内的同文件修改函数调用点索引（±3 行）',
    ...(callsiteSlices.length ? callsiteSlices.map((s) => `\`\`\`ts\n${s}\n\`\`\``) : ['（全部被修改函数的同文件调用点已在 Diff 内可见）']),
    '',
    '## 自适应无损 Code-only Diff（变更行 100% 完整，未变上下文已折叠）',
    '```diff',
    foldedDiff || '（无生产/样式/工具代码 Diff）',
    '```',
  ].join('\n');
  await writeFile(path.join(featureDir, '_qa', 'review-package.md'), md, 'utf8');
  await appendEvent(featureDir, { type: 'review_prepare', codeTreeOid: fullTreeOid, packageBytes: Buffer.byteLength(md, 'utf8'), callsites: callsiteSlices.length });
  return { nonce, codeTreeOid: fullTreeOid, evidenceLogs, adrRefs, diffBytes: Buffer.byteLength(foldedDiff, 'utf8') };
}

/** 校验并正式封存 review.json，生成防篡改凭据 review.source.json */
export async function sealReview(root, featureDir, { nonce, host, fileRel = 'review.json' } = {}) {
  const state = await readState(featureDir);
  if (!state?.review?.nonce) throw new Error('尚未生成审查包，请先运行 qa review');
  const sourcePath = path.join(featureDir, 'review.source.json');
  const prevSource = await readFile(sourcePath, 'utf8').then((t) => JSON.parse(t)).catch(() => null);
  if (state.review.sealedAt || prevSource?.sealedAt) throw new Error('REVIEW_ALREADY_SEALED：本特性已完成单轮封存，禁止重复封存或覆盖凭据');
  if (!nonce || nonce !== state.review.nonce) throw new Error('NONCE_MISMATCH：审查 nonce 不匹配');
  if (!host) throw new Error('缺少 --host 参数');
  const raw = await readFile(path.join(featureDir, fileRel), 'utf8');
  const data = JSON.parse(raw);
  for (const bad of BLOCKED_SCHEMA5_KEYS) if (Object.hasOwn(data, bad)) throw new Error(`SCHEMA7_FORBIDS_LEGACY_KEY：禁止旧字段「${bad}」`);
  if ((data.schemaVersion !== 6 && data.schemaVersion !== 7) || data.codeTreeOid !== state.review.codeTreeOid) throw new Error('REVIEW_OID_OR_SCHEMA_INVALID');
  if (!Array.isArray(data.checkedScope) || !Array.isArray(data.adrChecks) || !Array.isArray(data.findings)) throw new Error('REVIEW_SHAPE_INVALID');
  const modes = new Set(['mutation', 'browser-probe', 'human-verify']);
  const sevs = new Set(['blocking', 'high-risk']);
  for (const f of data.findings) {
    if (!isSafeId(f.id) || !sevs.has(f.severity) || !modes.has(f.verificationMode) || typeof f.category !== 'string' || !f.category.trim() || !f.path || !f.invariant || !f.evidence) throw new Error(`FINDING_INVALID：${f.id}`);
    if (f.verificationMode === 'browser-probe' && !validateProbeContract(f.probeContract)) throw new Error(`PROBE_CONTRACT_REQUIRED：browser-probe 条目 ${f.id} 必须提供含 requiredKeys 的 probeContract`);
  }
  const reviewSha256 = sha256(raw);
  const sealedAt = new Date().toISOString();
  const sourceDoc = { schemaVersion: 7, nonce, host, codeTreeOid: state.review.codeTreeOid, runtimeDepsOid: state.review.runtimeDepsOid ?? state.lastCheck?.runtimeDepsOid ?? null, reviewSha256, sealedAt };
  await writeFile(sourcePath, `${JSON.stringify(sourceDoc, null, 2)}\n`, 'utf8');
  await writeStateMerged(featureDir, (disk) => ({ ...disk, review: { ...(disk.review ?? state.review), completedAt: sealedAt, sealedAt } }));
  await appendEvent(featureDir, { type: 'review_seal', host, findings: data.findings.length, reviewSha256 });
  return { receiptLine: `QA_REVIEW_RECEIPT:${state.review.codeTreeOid}:${reviewSha256.slice(0, 12)}`, sourceDoc };
}

function isEffectiveCodeLine(lineText) {
  const t = lineText.trim();
  return Boolean(t) && !t.startsWith('//') && !t.startsWith('/*') && !t.startsWith('*') && t !== '*/';
}

async function computeEffectiveChangedFiles(root, baseOid, headOid) {
  const effective = new Set();
  if (baseOid === headOid) return effective;
  const { files, patch } = diffTreeOids(root, baseOid, headOid, { unified: 0 });
  for (const f of files) if (f.status === 'D') effective.add(f.path);
  for (const chunk of patch.split(DIFF_SPLIT_RE)) {
    const lines = chunk.split('\n');
    const m = (lines[0] ?? '').match(DIFF_HEADER_RE);
    if (!m) continue;
    if (lines.slice(1).some((ln) => ((ln.startsWith('+') && !ln.startsWith('+++ ')) || (ln.startsWith('-') && !ln.startsWith('--- '))) && isEffectiveCodeLine(ln.slice(1)))) {
      effective.add(m[2]);
      effective.add(m[1]);
    }
  }
  return effective;
}

/** Post-Review 范围守卫：禁止 0-finding 后偷改生产/样式文件，仅放行纯文档与测试微调 */
export async function verifyPostReviewScope(root, review, finalTreeOid, plugin = null, { reviewRuntimeDepsOid = null, finalRuntimeDepsOid = null, scopes = null, baseCommit = null } = {}) {
  const changed = review?.codeTreeOid && review.codeTreeOid !== finalTreeOid ? await computeEffectiveChangedFiles(root, review.codeTreeOid, finalTreeOid) : new Set();
  if (reviewRuntimeDepsOid && finalRuntimeDepsOid && reviewRuntimeDepsOid !== finalRuntimeDepsOid) {
    const rtEff = await computeEffectiveChangedFiles(root, reviewRuntimeDepsOid, finalRuntimeDepsOid);
    const oidOf = (args) => git(root, args, { allowFail: true }).stdout.trim();
    for (const f of diffTreeOids(root, reviewRuntimeDepsOid, finalRuntimeDepsOid, { unified: 0 }).files) {
      if (f.status === 'R' && f.oldPath && (!scopes || !isPathInScopes(f.oldPath, scopes)) && oidOf(['hash-object', '--', f.oldPath]) !== oidOf(['rev-parse', '--verify', `${reviewRuntimeDepsOid}:${f.oldPath}`])) changed.add(f.oldPath);
      if (scopes && isPathInScopes(f.path, scopes)) continue;
      if ((f.status === 'M' || f.status === 'T') && rtEff.has(f.path)) changed.add(f.path);
      else if (f.status === 'D' && oidOf(['hash-object', '--', f.path]) !== oidOf(['rev-parse', '--verify', `${reviewRuntimeDepsOid}:${f.path}`])) changed.add(f.path);
      else if ((f.status === 'A' || f.status === 'C' || f.status === 'R') && baseCommit && oidOf(['hash-object', '--', f.path]) !== oidOf(['rev-parse', '--verify', `${baseCommit}:${f.path}`])) changed.add(f.path);
    }
  }
  if (!changed.size) return { ok: true };
  const findings = review.findings ?? [];
  if (!findings.length) {
    const bad = [...changed].filter((p) => !['doc', 'test'].includes(classifyFile(p, plugin)));
    if (bad.length) return { ok: false, code: 'POST_REVIEW_UNREVIEWED_CODE', reason: `0-finding 封存后修改了未审生产/样式文件：${bad.join('、')}` };
    return { ok: true };
  }
  const findingPaths = new Set(findings.map((f) => f.path));
  const extra = [...changed].filter((p) => !['doc', 'test'].includes(classifyFile(p, plugin)) && !findingPaths.has(p));
  if (extra.length) return { ok: false, code: 'POST_REVIEW_UNREVIEWED_SCOPE', reason: `审查后修改了 findings[] 之外的生产/样式文件：${extra.join('、')}` };
  return { ok: true };
}

/** 计算交付回执摘要 */
export function computeReceiptDigest(receipt) {
  const clone = { ...receipt };
  delete clone.receiptSha256;
  return sha256(JSON.stringify(clone));
}

/** 校验交付回执完整性（防篡改 SHA-256 验签） */
export function verifyReceiptIntegrity(receipt) {
  return Boolean(receipt?.receiptSha256) && computeReceiptDigest(receipt) === receipt.receiptSha256;
}

/** 归一化包目录 key（去除 ./ 与前导/尾随斜杠） */
function normalizeBuildDirKey(rawDir) {
  const s = String(rawDir ?? '').trim().replace(/^\.\//, '').replace(/\\/g, '/');
  if (!s || s === '.') return '.';
  const clean = s.replace(/\/+$/, '');
  return path.posix.normalize(clean) || '.';
}

/** 从命令中提取 --filter 参数值（支持 --filter <v> 与 --filter=<v>） */
function extractFilterTokens(command) {
  const tokens = String(command).match(/(?:--filter(?:=|\s+))(?:"([^"]+)"|'([^']+)'|([^\s&|;]+))/g) ?? [];
  return tokens.map((tok) => {
    const m = tok.match(/^--filter(?:=|\s+)(.*)$/);
    return (m ? m[1] : '').replace(/^["']|["']$/g, '');
  });
}

/**
 * 计算交付命令的构建互斥 key：
 * - 非构建/类型检查命令返回 null（不参与互斥，保持并发）；
 * - 明确目录（--dir / -C / cd）或命中工作区包名映射的 --filter 返回对应包目录 key；
 * - 未指定子目录（如根目录 pnpm build / turbo build）或无法解析的 --filter 返回 ['@all'] 通配 key，
 *   与所有具体目录互斥，防止根级全量构建并发清理子包 .next / dist。
 */
export function resolveBuildLockKeys(command, pkgMap = {}) {
  if (!BUILD_CMD_RE.test(command)) return null;
  const allDirs = [...new Set(Object.values(pkgMap).map(normalizeBuildDirKey))];

  // 1. --filter 定向（pnpm/turbo 语义中若同时带 --dir 也以 --filter 指向的 workspace 包为准）
  const filters = extractFilterTokens(command);
  if (filters.length) {
    const resolved = new Set();
    for (const f of filters) {
      const cleanFilter = f.replace(/^\.\.\.\/?/, '').replace(/\/\.\.\.$/, '').replace(/^\//, '').replace(/\/$/, '');
      let mapped = pkgMap[f] ?? pkgMap[cleanFilter];
      if (!mapped) {
        // 支持 --filter ./apps/web 或 --filter apps/web 这类按目录过滤的写法
        if (cleanFilter && !cleanFilter.startsWith('@') && allDirs.includes(normalizeBuildDirKey(cleanFilter))) {
          mapped = normalizeBuildDirKey(cleanFilter);
        }
      }
      if (mapped) resolved.add(normalizeBuildDirKey(mapped));
    }
    // 任一 --filter 未解析成功时保守归入 '@all'，避免部分未命中导致跨包并发互踩
    if (!resolved.size || resolved.size !== filters.length) return ['@all'];
    return [...resolved];
  }

  // 2. --dir / --cwd / -C 显式目录参数（取最后一个出现的值，与 CLI 覆盖语义一致）
  const dirRe = /(?:--dir|--cwd|-C)(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s&|;]+))/g;
  let dirMatch = null;
  let m;
  while ((m = dirRe.exec(command)) !== null) dirMatch = m[1] ?? m[2] ?? m[3];
  if (dirMatch) return [normalizeBuildDirKey(dirMatch)];

  // 3. cd <dir> && ... 形式
  const cdMatch = command.match(/\bcd\s+(?:"([^"]+)"|'([^']+)'|([^\s&|;]+))\s*(?:&&|$)/);
  if (cdMatch) return [normalizeBuildDirKey(cdMatch[1] ?? cdMatch[2] ?? cdMatch[3])];

  // 4. 无明确子目录：按根目录构建处理，用 '@all' 与所有子包构建互斥
  return ['@all'];
}

/** 判断两组互斥 key 是否冲突（同 key 冲突，或任一方为 '@all' 通配） */
function buildKeysConflict(keysA, keysB) {
  if (!keysA || !keysB) return false;
  if (keysA.includes('@all') || keysB.includes('@all')) return true;
  const setB = new Set(keysB);
  return keysA.some((k) => setB.has(k));
}

/**
 * 并发执行交付命令：非构建命令全并发；构建/类型检查命令仅在互斥 key 冲突时串行等待。
 * 返回结果保持输入命令顺序不变。
 */
export async function runDeliveriesWithBuildLocks(commands, runOne, { resolveKeys = (cmd) => resolveBuildLockKeys(cmd), ...opts } = {}) {
  const tailByTask = new Map(); // index -> 完成 Promise
  const active = []; // { index, keys, done }

  return Promise.all(commands.map(async (command, index) => {
    const keys = resolveKeys(command, opts.pkgMap);
    // 找出所有已排队的、与本任务互斥的前序任务
    const blockers = keys
      ? active.filter((a) => buildKeysConflict(keys, a.keys)).map((a) => tailByTask.get(a.index))
      : [];
    active.push({ index, keys });

    let releaseCurrent;
    const currentDone = new Promise((r) => { releaseCurrent = r; });
    tailByTask.set(index, currentDone);

    try {
      if (blockers.length) await Promise.all(blockers);
      return await runOne(command, index);
    } finally {
      releaseCurrent();
    }
  }));
}

/** 读取工作区包名 → 相对目录映射（优先 pnpm-workspace.yaml，回退 package.json workspaces），供 --filter 对齐互斥 key */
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
      const pkgAbs = path.join(root, relDir, 'package.json');
      const pkgRaw = await readFile(pkgAbs, 'utf8').catch(() => null);
      if (!pkgRaw) continue;
      const name = JSON.parse(pkgRaw).name;
      if (name) map[name] = relDir;
    }
  }
  return map;
}

function runShell(cmd, cwd, extraEnv = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn('sh', ['-lc', cmd], { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...extraEnv } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code) => resolve({ exitCode: code ?? 1, stdout, stderr, durationMs: Date.now() - started }));
  });
}

function extractTestRunSpec(cmdText) {
  const s = String(cmdText ?? '').trim();
  if (!s || ['&&', '||', ';', '|'].some((op) => s.includes(op))) return null;
  const m = s.match(/(?:vitest\s+run|test\s+--)\s+(.+)$/);
  if (!m) return null;
  const toks = m[1].trim().split(/\s+/).filter(Boolean);
  const dirFlags = new Set(['--root', '--cwd', '-C']);
  const valFlags = new Set(['--config', '-c', '--dir', '--project', '--reporter', '--filter', '-F', '--bail', '-t', '--testNamePattern', '--grep']);
  const filterFlags = new Set(['-t', '--testNamePattern', '--grep']);
  let baseDir = '';
  let filtered = false;
  const rawTargets = [];
  for (let i = 0; i < toks.length; i += 1) {
    const t = toks[i];
    if (filterFlags.has(t) || t.startsWith('--testNamePattern=') || t.startsWith('--grep=')) filtered = true;
    if (dirFlags.has(t)) { baseDir = toks[i + 1] ?? ''; i += 1; continue; }
    if (t.startsWith('--root=') || t.startsWith('--cwd=')) { baseDir = t.split('=')[1] ?? ''; continue; }
    if (valFlags.has(t)) { i += 1; continue; }
    if (t.startsWith('-')) continue;
    rawTargets.push(t);
  }
  const targets = rawTargets.map((t) => (baseDir && !t.startsWith('/') && !t.startsWith(`${baseDir}/`) ? path.posix.join(baseDir, t) : t));
  return { baseDir, targets, filtered };
}

/** 交付复用（含标签等价映射与测试命令目标子集复用） */
export async function findReusableCheckSlot(featureDir, state, runtimeDepsOid, command, aliases = {}) {
  for (const [lbl, entry] of Object.entries(state.commands ?? {})) {
    const s = entry?.latest;
    if (!s || s.codeTreeOid !== runtimeDepsOid || s.exitCode !== 0 || !s.log) continue;
    if (s.cmd === command || aliases[lbl] === command) {
      if (await readFile(path.join(featureDir, s.log), 'utf8').catch(() => null)) return { command, exitCode: 0, durationMs: 0, log: s.log, reusedFromCheck: true };
    }
  }
  const aff = state.commands?.affected_tests?.latest;
  if (aff?.exitCode === 0 && aff.codeTreeOid === runtimeDepsOid && aff.log) {
    const req = extractTestRunSpec(command);
    const cov = extractTestRunSpec(aff.cmd);
    if (req && cov && !cov.filtered && !req.filtered && req.targets.length && cov.targets.length) {
      const ok = req.targets.every((reqT) => (
        req.baseDir ? cov.targets.includes(reqT) : cov.targets.some((c) => c === reqT || c.endsWith(`/${reqT}`))
      ));
      if (ok && await readFile(path.join(featureDir, aff.log), 'utf8').catch(() => null)) {
        return { command, exitCode: 0, durationMs: 0, log: aff.log, reusedFromCheck: true };
      }
    }
  }
  return null;
}

function buildDeliveryReport({ seq, verdict, finalCodeTreeOid, finalRuntimeDepsOid, receiptSha256, deliveries, suppressions, unresolvedForHuman, featureDir }) {
  const lines = [
    `# 交付核验 #${seq} (${verdict})`,
    `- finalCodeTreeOid: \`${finalCodeTreeOid}\``,
    `- finalRuntimeDepsOid: \`${finalRuntimeDepsOid}\``,
    `- receiptSha256: \`${receiptSha256}\``,
    '',
    '## 交付命令摘要',
    ...(deliveries.length ? deliveries.map((d) => `- [${d.exitCode === 0 ? 'PASS' : 'FAIL'}] \`${d.command}\` (${d.reusedFromCheck ? '复用 check 结论' : `${d.durationMs}ms`})`) : ['（修复核验失败，早退未执行）']),
  ];
  if (suppressions.length) {
    lines.push('', '## AST 豁免记录', ...suppressions.map((s) => `- \`${s.file}:${s.line}\` [${s.directive}] ${s.reason}`));
  }
  if (unresolvedForHuman.length) {
    lines.push('', '## 待人工终审事项（NEEDS_HUMAN_DECISION）');
    for (const u of unresolvedForHuman) {
      lines.push(`- \`${u.id}\` (${u.path})：${u.reason}`, `  - 签章命令：\`node tooling/scripts/qa/cli.mjs ship ${featureDir} --accept-human ${u.id} --decision accept --reason "<依据>"\``);
    }
  }
  return `${lines.join('\n')}\n`;
}

/** 阶段 7：三态核验、全文件豁免升级、环境探活与交付命令执行 */
export async function shipFeature(root, featureDir, { skipEnvProbe = false, plugin = undefined } = {}) {
  const state = await readState(featureDir);
  if (!state) throw new Error('尚未初始化 _qa/state.json');
  const finalCodeTreeOid = await computeCodeTreeOid(root, state.scopes);
  if (!state.lastCheck || state.lastCheck.codeTreeOid !== finalCodeTreeOid || !state.lastCheck.passed) {
    throw new Error('SHIP_BLOCKED_UNCHECKED：当前代码树未通过 qa check');
  }
  const loadedPlugin = plugin === undefined ? await loadProjectRules(root) : plugin;
  const baseDiff = diffTreeOids(root, state.baseTreeOid, finalCodeTreeOid).files;
  const freshRelated = await collectDirectRelatedFiles(root, featureDir, baseDiff.filter((f) => f.status !== 'D').map((f) => f.path), loadedPlugin);
  const relatedHashes = state.lastCheck.relatedFileHashes ?? {};
  const added = freshRelated.filter((p) => !(p in relatedHashes));
  const drifted = (await Promise.all(Object.entries(relatedHashes).map(async ([p, h]) => [p, sha256(await readFile(path.join(root, p), 'utf8').catch(() => '')) !== h]))).filter(([, b]) => b).map(([p]) => p);
  const allRelated = [...new Set([...Object.keys(relatedHashes), ...freshRelated])];
  const { relatedOutside } = findRelatedDirtyOutsideScopes(root, state.scopes, allRelated);
  const finalRuntimeDepsOid = await computeRuntimeDepsOid(root, state.scopes, allRelated, loadedPlugin);
  if (drifted.length || relatedOutside.length || added.length || (state.lastCheck.runtimeDepsOid && finalRuntimeDepsOid !== state.lastCheck.runtimeDepsOid)) {
    throw new Error(`SHIP_BLOCKED_STALE_CHECK：关联或跨包依赖在 check 后发生变更（${[...new Set([...drifted, ...relatedOutside, ...added])].join('、') || '跨包依赖漂移'}）`);
  }

  if (!state.review?.nonce || !state.review?.sealedAt) throw new Error('REVIEW_NOT_SEALED：尚未经 qa review --seal 完成独立审查封存');
  const reviewRaw = await readFile(path.join(featureDir, 'review.json'), 'utf8').catch(() => null);
  const sourceRaw = await readFile(path.join(featureDir, 'review.source.json'), 'utf8').catch(() => null);
  if (!reviewRaw || !sourceRaw) throw new Error('缺少 review.json 或 review.source.json');
  const review = JSON.parse(reviewRaw);
  const source = JSON.parse(sourceRaw);
  if (sha256(reviewRaw) !== source.reviewSha256 || source.nonce !== state.review.nonce || source.codeTreeOid !== review.codeTreeOid || source.codeTreeOid !== state.review.codeTreeOid || (source.sealedAt !== state.review.sealedAt) || (source.runtimeDepsOid && state.review.runtimeDepsOid && source.runtimeDepsOid !== state.review.runtimeDepsOid)) {
    throw new Error('REVIEW_INTEGRITY_FAILED：审查凭据校验失败');
  }
  const scopeGuard = await verifyPostReviewScope(root, review, finalCodeTreeOid, loadedPlugin, { reviewRuntimeDepsOid: source.runtimeDepsOid ?? state.review.runtimeDepsOid, finalRuntimeDepsOid, scopes: state.scopes, baseCommit: state.baseCommit });
  if (!scopeGuard.ok) throw new Error(`${scopeGuard.code}：${scopeGuard.reason}`);

  const effectiveMap = await computeEffectiveChangedFiles(root, review.codeTreeOid, finalCodeTreeOid);
  const fixVerifications = [];
  const unresolvedForHuman = [];
  const browserLogs = await Promise.all(
    Object.values(state.commands ?? {}).filter((c) => c.latest?.kind === 'browser' && c.latest?.codeTreeOid === finalRuntimeDepsOid && c.latest?.exitCode === 0 && c.latest?.log)
      .map(async (c) => readFile(path.join(featureDir, c.latest.log), 'utf8').catch(() => '')),
  );

  for (const f of review.findings ?? []) {
    if (!isSafeId(f.id)) throw new Error(`FINDING_INVALID：${f.id}`);
    const inScopes = isPathInScopes(f.path, state.scopes);
    const hasDelta = effectiveMap.has(f.path);
    if (f.verificationMode === 'browser-probe') {
      if (inScopes && !hasDelta) { fixVerifications.push({ id: f.id, mode: 'browser-probe', status: 'FAILED', detail: 'FAKE_FIX_COMMENT_ONLY：生产文件缺少有效代码 delta' }); continue; }
      let probeRes = { ok: false, detail: '缺少当前树下通过的浏览器日志' };
      for (const body of browserLogs) { probeRes = verifyProbeContract(body, f.id, f.probeContract); if (probeRes.ok) break; }
      fixVerifications.push({ id: f.id, mode: 'browser-probe', status: probeRes.ok ? 'VERIFIED' : 'FAILED', detail: probeRes.detail });
      continue;
    }
    if ((f.verificationMode === 'mutation' || inScopes) && !hasDelta) { fixVerifications.push({ id: f.id, mode: f.verificationMode, status: 'FAILED', detail: 'FAKE_FIX_COMMENT_ONLY：目标文件缺少有效代码 delta hunk' }); continue; }
    if (f.verificationMode === 'mutation') {
      const mut = state.lastCheck.mutationSummary ?? {};
      const fileMut = (mut.details ?? []).find((d) => d.file === f.path);
      const ok = Boolean(mut.executed && fileMut && fileMut.killed > 0 && fileMut.survived === 0);
      fixVerifications.push({ id: f.id, mode: 'mutation', status: ok ? 'VERIFIED' : 'FAILED', detail: ok ? `变异击杀 ${fileMut.killed}/${fileMut.total}` : 'MUTATION_FILE_UNVERIFIED' });
    } else {
      fixVerifications.push({ id: f.id, mode: f.verificationMode, status: 'UNRESOLVED', detail: '需人工终审确认（已废除独立微复核）' });
      unresolvedForHuman.push({ id: f.id, path: f.path, reason: f.invariant });
    }
  }

  // Q1-A：单文件 100% 变异被 qa-mutate-ignore 豁免时自动升级强制人工终审签章
  for (const u of state.lastCheck.uncoveredUiFiles ?? []) {
    if (!String(u?.code ?? '').startsWith('MUTATION_SUPPRESSED(')) continue;
    const supId = `SUPPRESS:${u.file}`;
    if (!unresolvedForHuman.some((x) => x.id === supId)) {
      unresolvedForHuman.push({ id: supId, path: u.file, reason: u.reason || `全文件变异被 qa-mutate-ignore 豁免（${u.code}）` });
    }
  }

  // H-6：--accept-dirty 吸收了未提交基线代码且后续无可审查代码 delta 时，升级强制人工终审签章
  const dirtyCodeBaseline = (state.dirtyBaselineFiles ?? []).filter((p) => !['doc', 'test'].includes(classifyFile(p, loadedPlugin)));
  const hasReviewableDelta = baseDiff.some((f) => !['doc', 'test'].includes(classifyFile(f.path, loadedPlugin)));
  if (state.acceptDirty && dirtyCodeBaseline.length && !hasReviewableDelta && !unresolvedForHuman.some((x) => x.id === 'ACCEPT_DIRTY_BASELINE')) {
    unresolvedForHuman.push({
      id: 'ACCEPT_DIRTY_BASELINE',
      path: dirtyCodeBaseline.join('、'),
      reason: `init --accept-dirty 吸收了 ${dirtyCodeBaseline.length} 个未提交代码基线文件且后续无可审查改动，须人工复核签章`,
    });
  }

  // 修复核验未通过时前置早退，绝不空跑耗时的构建命令
  if (fixVerifications.some((v) => v.status === 'FAILED')) {
    const seq = (state.shipSequence ?? 0) + 1;
    await writeStateMerged(featureDir, (disk) => ({ ...disk, shipSequence: seq }));
    const receipt = { schemaVersion: 7, sequence: seq, finalCodeTreeOid, finalRuntimeDepsOid, reviewCodeTreeOid: review.codeTreeOid, fixVerifications, deliveries: [], unresolvedForHuman, humanDecisions: [], verdict: 'BLOCKED', shippedAt: new Date().toISOString() };
    receipt.receiptSha256 = computeReceiptDigest(receipt);
    await writeFile(path.join(featureDir, 'ship-receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
    await appendEvent(featureDir, { type: 'ship', sequence: seq, verdict: 'BLOCKED', earlyExit: true });
    return { status: 'BLOCKED', receipt };
  }

  if (!skipEnvProbe && typeof loadedPlugin?.probeEnvironment === 'function') {
    const envRes = await loadedPlugin.probeEnvironment(root);
    if (!envRes.ok) throw new Error(`ENVIRONMENT_PROBE_FAILED：${JSON.stringify(envRes.checks)}`);
  }
  const specText = await readFile(path.join(featureDir, 'spec.md'), 'utf8').catch(() => null);
  if (specText === null) throw new Error('DELIVERY_SPEC_MISSING');
  const { commands, buildExemption } = parseDeliveryCommands(specText);
  if (!commands.length) throw new Error('DELIVERY_COMMANDS_EMPTY');
  const exemptionReason = buildExemption ? buildExemption.replace(/^构建豁免[:：]\s*/, '').trim() : '';
  let autoBuildExemption = null;
  if (!commands.some((cmd) => BUILD_CMD_RE.test(cmd)) && !exemptionReason) {
    if (!baseDiff.length || !baseDiff.every((f) => ['test', 'doc', 'tooling'].includes(classifyFile(f.path, loadedPlugin)))) throw new Error('DELIVERY_BUILD_REQUIRED');
    autoBuildExemption = 'AUTO_NON_RUNTIME_ONLY';
  }
  // 构建/类型检查命令仅在共享产物目录（互斥 key）冲突时串行，其余交付命令仍并发执行
  const pkgMap = await readWorkspacePackageMap(root);
  const deliveries = await runDeliveriesWithBuildLocks(commands, async (command, i) => {
    const reused = await findReusableCheckSlot(featureDir, state, finalRuntimeDepsOid, command, loadedPlugin?.reuseCommandAliases);
    if (reused) return reused;
    const extraEnv = (await loadedPlugin?.deliveryEnv?.({ command, root })) ?? {};
    const afterDelivery = await loadedPlugin?.beforeDelivery?.({ command, root, extraEnv });
    let res;
    try { res = await runShell(command, root, extraEnv); } finally { await afterDelivery?.(); }
    const logRel = path.posix.join('_qa', 'logs', `delivery-${i + 1}-${finalRuntimeDepsOid.slice(0, 8)}.log`);
    await mkdir(path.join(featureDir, '_qa', 'logs'), { recursive: true });
    await writeFile(path.join(featureDir, logRel), redactSensitiveText(`# cmd: ${command}\n# exit: ${res.exitCode}\n\n${res.stdout}\n${res.stderr}`), 'utf8');
    return { command, exitCode: res.exitCode, durationMs: res.durationMs, log: logRel };
  }, { resolveKeys: (cmd) => resolveBuildLockKeys(cmd, pkgMap) });

  const anyFailed = deliveries.some((d) => d.exitCode !== 0);
  const verdict = anyFailed ? 'BLOCKED' : (unresolvedForHuman.length ? 'NEEDS_HUMAN_DECISION' : 'READY');
  const seq = (state.shipSequence ?? 0) + 1;
  await writeStateMerged(featureDir, (disk) => ({ ...disk, shipSequence: seq }));
  const receipt = { schemaVersion: 7, sequence: seq, finalCodeTreeOid, finalRuntimeDepsOid, reviewCodeTreeOid: review.codeTreeOid, fixVerifications, deliveries, ...(autoBuildExemption ? { buildExemption: autoBuildExemption } : {}), unresolvedForHuman, humanDecisions: [], verdict, shippedAt: new Date().toISOString() };
  receipt.receiptSha256 = computeReceiptDigest(receipt);
  await writeFile(path.join(featureDir, 'ship-receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
  await writeFile(path.join(featureDir, 'report.md'), buildDeliveryReport({
    seq, verdict, finalCodeTreeOid, finalRuntimeDepsOid, receiptSha256: receipt.receiptSha256,
    deliveries, suppressions: state.lastCheck.suppressions ?? [], unresolvedForHuman,
    featureDir: path.relative(root, featureDir) || '.scratch/<feature>',
  }), 'utf8');
  await appendEvent(featureDir, { type: 'ship', sequence: seq, verdict, deliveries: deliveries.length, reused: deliveries.filter((d) => d.reusedFromCheck).length });
  return { status: verdict, receipt };
}

/** 记录人类终审裁决，更新 verdict 并重算防篡改 SHA-256 */
export async function recordHumanDecision(featureDir, { id, decision, reason } = {}) {
  const receiptPath = path.join(featureDir, 'ship-receipt.json');
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
  if (!verifyReceiptIntegrity(receipt)) throw new Error('RECEIPT_TAMPERED');
  if (!id || !decision || !reason || !ALLOWED_DECISIONS.has(decision)) throw new Error('INVALID_HUMAN_DECISION');
  if (!(receipt.unresolvedForHuman ?? []).some((u) => u.id === id)) throw new Error('UNKNOWN_UNRESOLVED_ID');
  receipt.humanDecisions = [...(receipt.humanDecisions ?? []).filter((d) => d.id !== id), { id, decision, reason, recordedAt: new Date().toISOString(), receiptSha256: receipt.receiptSha256 }];
  const decidedIds = new Set(receipt.humanDecisions.map((d) => d.id));
  const pending = (receipt.unresolvedForHuman ?? []).filter((u) => !decidedIds.has(u.id));
  const hasReject = receipt.humanDecisions.some((d) => d.decision === 'reject') || (receipt.fixVerifications ?? []).some((v) => v.status === 'FAILED') || (receipt.deliveries ?? []).some((d) => d.exitCode !== 0);
  receipt.verdict = hasReject ? 'BLOCKED' : (!pending.length ? 'READY' : 'NEEDS_HUMAN_DECISION');
  receipt.receiptSha256 = computeReceiptDigest(receipt);
  await writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
  await appendEvent(featureDir, { type: 'human_decision', id, decision, verdict: receipt.verdict });
  return receipt;
}
