import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { computeCodeTreeOid, diffTreeOids, getChangedLineMap, readState, sha256, writeState } from './core-git.mjs';
import { isTestFilePath, loadProjectRules, redactSensitiveText } from './falsify.mjs';

const INLINE_SOFT_BUDGET_BYTES = 90 * 1024;
const BLOCKED_SCHEMA5_KEYS = ['coverage', 'rereviews', 'round'];
const BUILD_CMD_RE = /\b(?:build|compile|tsc|webpack|vite|esbuild|rollup|typecheck)\b/i;
const DIFF_SPLIT_RE = /(?=^diff --git )/m;
const DIFF_HEADER_RE = /^diff --git a\/(.+?) b\/(.+)$/;
const ALLOWED_DECISIONS = new Set(['accept', 'waive', 'reject']);

function isSafeId(id) {
  return typeof id === 'string' && id.length > 0 && id.trim() === id && !id.includes('/') && !id.includes('\\') && !id.includes('..');
}

function findDiffChunkForPath(patch, targetPath) {
  if (!patch || !targetPath) return '';
  return patch.split(DIFF_SPLIT_RE).find((chunk) => {
    const firstLine = chunk.split('\n', 1)[0] ?? '';
    const m = firstLine.match(DIFF_HEADER_RE);
    return Boolean(m && (m[2] === targetPath || m[1] === targetPath));
  }) ?? '';
}

function stripTestDiff(patch) {
  if (!patch) return '';
  const chunks = patch.split(DIFF_SPLIT_RE);
  return chunks.filter((chunk) => {
    const firstLine = chunk.split('\n', 1)[0] ?? '';
    const m = firstLine.match(DIFF_HEADER_RE);
    if (!m) return true;
    return !isTestFilePath(m[1]) && !isTestFilePath(m[2]);
  }).join('');
}

function buildOutline(content, changedLines) {
  const lines = content.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const ln = i + 1;
    const raw = lines[i];
    const trimmed = raw.trim();
    const isSig = trimmed.startsWith('export ') || trimmed.startsWith('import ') || trimmed.startsWith('function ') || trimmed.startsWith('class ');
    const nearChanged = changedLines && [...changedLines].some((c) => Math.abs(c - ln) <= 2);
    if (isSig || nearChanged) out.push(`${ln}: ${raw}`);
  }
  return out.join('\n');
}

async function extractSpecAdrConstraints(root, specText) {
  const refs = new Set();
  for (const m of specText.matchAll(/\bADR[- ]?(\d{4})\b/gi)) refs.add(m[1]);
  if (!refs.size) return [];
  const adrDir = path.join(root, 'docs', 'adr');
  const files = await readdir(adrDir).catch(() => []);
  const blocks = [];
  for (const num of [...refs].sort()) {
    const match = files.find((f) => f.startsWith(`${num}-`) && f.endsWith('.md'));
    if (!match) continue;
    const raw = await readFile(path.join(adrDir, match), 'utf8').catch(() => '');
    if (!raw) continue;
    const lines = raw.split('\n');
    const picked = [];
    let keep = false;
    for (const ln of lines) {
      if (ln.startsWith('## ')) keep = ln.includes('决策') || ln.includes('约束') || ln.includes('红线') || ln.includes('不变量') || ln.includes('底线');
      if (keep || ln.startsWith('# ')) picked.push(ln);
      if (picked.length >= 45) break;
    }
    blocks.push({ adr: `ADR-${num}`, file: `docs/adr/${match}`, excerpt: (picked.length > 1 ? picked : lines.slice(0, 35)).join('\n') });
  }
  return blocks;
}

/** 从 spec.md 提取交付命令或正文行构建豁免 */
export function parseDeliveryCommands(specText) {
  const lines = String(specText ?? '').split('\n');
  let inSection = false;
  let inCode = false;
  const commands = [];
  let buildExemption = null;
  for (const line of lines) {
    if (line.startsWith('## ')) {
      inSection = line.trim().includes('交付命令');
      inCode = false;
      continue;
    }
    if (!inSection) continue;
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) { inCode = !inCode; continue; }
    if (inCode) {
      if (trimmed && !trimmed.startsWith('#')) commands.push(trimmed);
    } else if (trimmed.startsWith('构建豁免：') || trimmed.startsWith('构建豁免:')) {
      buildExemption = trimmed;
    }
  }
  return { commands, buildExemption };
}

/** 阶段 6：生成结构化裁剪审查包（不截断 Code-only Diff + ADR 约束注入 + 活跃日志白名单） */
export async function prepareReview(root, featureDir) {
  const state = await readState(featureDir);
  if (!state) throw new Error('尚未初始化 _qa/state.json，请先运行 init');
  if (state.review?.sealedAt) throw new Error('本特性已完成单轮全量独立审查（Schema 6 严格封顶 1 轮）；修复后请直接运行 ship');

  const codeTreeOid = await computeCodeTreeOid(root, state.scopes);
  if (!state.lastCheck || state.lastCheck.codeTreeOid !== codeTreeOid || !state.lastCheck.passed) {
    throw new Error('当前 codeTreeOid 下尚未通过 qa check 全绿前置检查，禁止进入独立审查');
  }

  const { files, patch } = diffTreeOids(root, state.baseTreeOid, codeTreeOid, { unified: 8 });
  const codeOnlyDiff = stripTestDiff(patch);
  await writeFile(path.join(featureDir, '_qa', 'code-only.diff'), codeOnlyDiff, 'utf8');

  const lineMap = getChangedLineMap(root, state.baseTreeOid, codeTreeOid);
  const specText = await readFile(path.join(featureDir, 'spec.md'), 'utf8').catch(() => '');
  const adrBlocks = await extractSpecAdrConstraints(root, specText);

  let usedBytes = 0;
  const sourceBlocks = [];
  for (const f of files.filter((x) => x.status !== 'D' && !isTestFilePath(x.path))) {
    const raw = await readFile(path.join(root, f.path), 'utf8').catch(() => null);
    if (raw === null) continue;
    const bytes = Buffer.byteLength(raw, 'utf8');
    if (usedBytes + bytes <= INLINE_SOFT_BUDGET_BYTES) {
      usedBytes += bytes;
      sourceBlocks.push({ path: f.path, mode: 'full', content: raw });
    } else {
      sourceBlocks.push({ path: f.path, mode: 'outline', content: buildOutline(raw, lineMap.get(f.path)) });
    }
  }

  const evidenceLogs = Object.values(state.commands ?? {}).flatMap((c) => [c.firstFail?.log, c.latest?.log].filter(Boolean));
  const nonce = state.review?.codeTreeOid === codeTreeOid && state.review?.nonce ? state.review.nonce : randomUUID();
  state.review = { nonce, codeTreeOid, dispatchedAt: new Date().toISOString(), completedAt: null, sealedAt: null };
  await writeState(featureDir, state);

  const md = [
    '# Schema 6 单轮独立审查包',
    '',
    `- codeTreeOid: \`${codeTreeOid}\``,
    `- nonce: \`${nonce}\``,
    `- 活跃 evidenceLogs 白名单（仅允许按此清单定点读取，禁止回扫无关目录）：${evidenceLogs.length ? evidenceLogs.map((l) => `\`${l}\``).join('、') : '（无）'}`,
    `- outOfScopePackages: ${state.lastCheck.outOfScopePackages?.length ? JSON.stringify(state.lastCheck.outOfScopePackages) : '（无）'}`,
    `- uncoveredUiFiles (UNCOVERED_BY_MUTATION 重点核查): ${state.lastCheck.uncoveredUiFiles?.length ? JSON.stringify(state.lastCheck.uncoveredUiFiles) : '（无）'}`,
    `- mutationSummary: ${JSON.stringify(state.lastCheck.mutationSummary)}`,
    '',
    '## 关联 ADR 约束自动注入（必查方向一致性）',
    ...(adrBlocks.length ? adrBlocks.flatMap((b) => [`### ${b.adr} (${b.file})`, '```markdown', b.excerpt, '```']) : ['（spec.md 未引用 ADR）']),
    '',
    '## 生产源码上下文（90 KB 软预算，超限自动转结构大纲）',
    ...sourceBlocks.flatMap((s) => [`### ${s.path} [${s.mode}]`, '```ts', s.content, '```']),
    '',
    '## Code-only Diff（完整未截断）',
    '```diff',
    codeOnlyDiff || '（无生产代码 Diff）',
    '```',
  ].join('\n');
  await writeFile(path.join(featureDir, '_qa', 'review-package.md'), md, 'utf8');
  return { nonce, codeTreeOid, evidenceLogs, adrCount: adrBlocks.length, diffBytes: Buffer.byteLength(codeOnlyDiff, 'utf8') };
}

/** 单轮独立审查 JSON 校验与封存（生成 review.source.json 防伪凭据） */
export async function sealReview(root, featureDir, { nonce, host, fileRel = 'review.json' } = {}) {
  const state = await readState(featureDir);
  if (!state?.review?.nonce) throw new Error('尚未生成审查包，请先运行 qa review');
  if (!nonce || nonce !== state.review.nonce) throw new Error('NONCE_MISMATCH：审查 nonce 不匹配');
  if (!host) throw new Error('缺少 --host 参数');

  const reviewPath = path.join(featureDir, fileRel);
  const raw = await readFile(reviewPath, 'utf8');
  const data = JSON.parse(raw);
  for (const bad of BLOCKED_SCHEMA5_KEYS) {
    if (Object.hasOwn(data, bad)) throw new Error(`SCHEMA6_FORBIDS_LEGACY_KEY：Schema 6 禁止旧字段「${bad}」`);
  }
  if (data.schemaVersion !== 6) throw new Error('SCHEMA_VERSION_INVALID：review.json 必须声明 schemaVersion: 6');
  if (data.codeTreeOid !== state.review.codeTreeOid) throw new Error('REVIEW_OID_MISMATCH：review.json 的 codeTreeOid 与审查包不一致');
  if (!Array.isArray(data.checkedScope) || !Array.isArray(data.adrChecks) || !Array.isArray(data.findings)) {
    throw new Error('REVIEW_SHAPE_INVALID：必须包含 checkedScope、adrChecks 与 findings 数组');
  }
  const modes = new Set(['mutation', 'browser-probe', 'targeted-micro-review']);
  const sevs = new Set(['blocking', 'high-risk']);
  for (const f of data.findings) {
    if (!isSafeId(f.id) || !sevs.has(f.severity) || !modes.has(f.verificationMode) || !f.path || !f.invariant || !f.evidence) {
      throw new Error(`FINDING_INVALID：发现条目 ${f.id || '<unknown>'} 缺少必填 Schema 6 字段或 ID 非法`);
    }
  }

  const reviewSha256 = sha256(raw);
  const sealedAt = new Date().toISOString();
  const sourceDoc = { schemaVersion: 6, nonce, host, codeTreeOid: state.review.codeTreeOid, reviewSha256, sealedAt };
  await writeFile(path.join(featureDir, 'review.source.json'), `${JSON.stringify(sourceDoc, null, 2)}\n`, 'utf8');
  state.review.completedAt = sealedAt;
  state.review.sealedAt = sealedAt;
  await writeState(featureDir, state);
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
  for (const f of files) {
    if (f.status === 'D') effective.add(f.path);
  }
  for (const chunk of patch.split(DIFF_SPLIT_RE)) {
    const lines = chunk.split('\n');
    const m = (lines[0] ?? '').match(DIFF_HEADER_RE);
    if (!m) continue;
    const [, oldPath, newPath] = m;
    const hasEffectiveLine = lines.slice(1).some((line) => {
      if ((line.startsWith('+') && !line.startsWith('+++ ')) || (line.startsWith('-') && !line.startsWith('--- '))) {
        return isEffectiveCodeLine(line.slice(1));
      }
      return false;
    });
    if (hasEffectiveLine) {
      effective.add(newPath);
      effective.add(oldPath);
    }
  }
  return effective;
}

/** 计算并校验防篡改摘要 */
export function computeReceiptDigest(receipt) {
  const clone = { ...receipt };
  delete clone.receiptSha256;
  return sha256(JSON.stringify(clone));
}

export function verifyReceiptIntegrity(receipt) {
  return Boolean(receipt?.receiptSha256) && computeReceiptDigest(receipt) === receipt.receiptSha256;
}

/** 封存定点微复核结果 */
export async function sealMicroReview(root, featureDir, { id, nonce, host, verdict, reason } = {}) {
  if (!isSafeId(id)) throw new Error('MICRO_ID_INVALID：微复核条目 ID 含非法路径字符');
  const state = await readState(featureDir);
  const slot = state?.microReviews?.[id];
  if (!slot?.nonce) throw new Error(`未找到条目 ${id} 的微复核派发记录`);
  if (nonce !== slot.nonce) throw new Error('MICRO_NONCE_MISMATCH：微复核 nonce 不匹配');
  if (!['fixed', 'unresolved'].includes(verdict)) throw new Error('verdict 必须是 fixed 或 unresolved');
  if (!host || !reason) throw new Error('微复核封存必须提供 --host 与 --reason');

  const currentOid = await computeCodeTreeOid(root, state.scopes);
  const source = { schemaVersion: 6, id, nonce, host, verdict, reason, codeTreeOid: currentOid, sealedAt: new Date().toISOString() };
  await writeFile(path.join(featureDir, '_qa', 'micro-reviews', `${id}.source.json`), `${JSON.stringify(source, null, 2)}\n`, 'utf8');
  slot.sealedAt = source.sealedAt;
  slot.verdict = verdict;
  slot.codeTreeOid = currentOid;
  await writeState(featureDir, state);
  return source;
}

function runShell(cmd, cwd) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn('sh', ['-lc', cmd], { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code) => resolve({ exitCode: code ?? 1, stdout, stderr, durationMs: Date.now() - started }));
  });
}

function renderShipReportMd(receipt) {
  return [
    '# Schema 6 最终交付核验报告',
    '',
    `- verdict: **${receipt.verdict}**`,
    `- finalCodeTreeOid: \`${receipt.finalCodeTreeOid}\``,
    `- reviewCodeTreeOid: \`${receipt.reviewCodeTreeOid}\``,
    `- receiptSha256: \`${receipt.receiptSha256}\``,
    '',
    '## 三态修复核验',
    ...(receipt.fixVerifications.length
      ? receipt.fixVerifications.map((v) => `- ${v.id} (${v.mode}): **${v.status}** — ${v.detail}`)
      : ['- （本次审查无阻断或高风险发现）']),
    '',
    '## 交付命令执行结果',
    ...(receipt.deliveries.length
      ? receipt.deliveries.map((d) => `- \`${d.command}\` → exit ${d.exitCode} (${d.durationMs}ms)`)
      : ['- （无交付命令）']),
    '',
    '## 待人类终审事项',
    ...(receipt.unresolvedForHuman.length
      ? receipt.unresolvedForHuman.map((u) => `- ${u.id}: ${u.reason}`)
      : ['- （无）']),
  ].join('\n');
}

/** 阶段 7：三态修复核验 + high-risk 定点微复核 + 环境探活 + 交付命令并发执行 */
export async function shipFeature(root, featureDir, { skipEnvProbe = false, plugin = undefined } = {}) {
  const state = await readState(featureDir);
  if (!state) throw new Error('尚未初始化 _qa/state.json');
  if (!state.review?.nonce || !state.review?.sealedAt) {
    throw new Error('REVIEW_NOT_SEALED：尚未经 qa review --seal 完成独立审查封存');
  }
  const reviewRaw = await readFile(path.join(featureDir, 'review.json'), 'utf8').catch(() => null);
  const sourceRaw = await readFile(path.join(featureDir, 'review.source.json'), 'utf8').catch(() => null);
  if (!reviewRaw || !sourceRaw) throw new Error('尚未完成单轮独立审查封存（缺少 review.json 或 review.source.json）');
  const review = JSON.parse(reviewRaw);
  const source = JSON.parse(sourceRaw);
  if (review.schemaVersion !== 6 || source.schemaVersion !== 6) {
    throw new Error('SCHEMA_VERSION_INVALID：review.json 与 review.source.json 必须声明 schemaVersion: 6');
  }
  if (sha256(reviewRaw) !== source.reviewSha256) throw new Error('REVIEW_TAMPERED：review.json 与 review.source.json 摘要不一致');
  if (source.nonce !== state.review.nonce) throw new Error('REVIEW_NONCE_MISMATCH：review.source.json nonce 与审查状态不一致');
  if (source.codeTreeOid !== review.codeTreeOid || source.codeTreeOid !== state.review.codeTreeOid) {
    throw new Error('REVIEW_OID_MISMATCH：review.source.json 的 codeTreeOid 与审查状态不一致');
  }

  const finalCodeTreeOid = await computeCodeTreeOid(root, state.scopes);
  if (!state.lastCheck || state.lastCheck.codeTreeOid !== finalCodeTreeOid || !state.lastCheck.passed) {
    throw new Error('SHIP_BLOCKED_UNCHECKED：代码在最终交付前未通过当前 tree 的 qa check');
  }

  const effectiveMap = await computeEffectiveChangedFiles(root, review.codeTreeOid, finalCodeTreeOid);
  const { patch: deltaPatch } = diffTreeOids(root, review.codeTreeOid, finalCodeTreeOid, { unified: 8 });
  const fixVerifications = [];
  const unresolvedForHuman = [];
  const microPending = [];

  for (const f of review.findings ?? []) {
    if (!isSafeId(f.id)) throw new Error(`FINDING_INVALID：发现条目 ID 非法（${f.id || '<empty>'}）`);
    const hasEffectiveDelta = effectiveMap.has(f.path);
    if (!hasEffectiveDelta) {
      fixVerifications.push({ id: f.id, mode: f.verificationMode, status: 'FAILED', detail: 'FAKE_FIX_COMMENT_ONLY：目标文件缺少有效代码 delta hunk（纯注释/空行或未修改）' });
      continue;
    }
    if (f.verificationMode === 'mutation') {
      const mut = state.lastCheck.mutationSummary ?? {};
      const isUncovered = (state.lastCheck.uncoveredUiFiles ?? []).some((u) => u.file === f.path)
        || (state.lastCheck.outOfScopePackages ?? []).some((p) => p.file === f.path);
      const fileMut = (mut.details ?? []).find((d) => d.file === f.path);
      const ok = Boolean(mut.executed && !isUncovered && fileMut && fileMut.killed > 0 && fileMut.survived === 0);
      fixVerifications.push({
        id: f.id,
        mode: 'mutation',
        status: ok ? 'VERIFIED' : 'FAILED',
        detail: ok ? `hunk 命中且 ${f.path} 变异击杀 ${fileMut.killed}/${fileMut.total}` : 'MUTATION_FILE_UNVERIFIED：目标文件未通过变异击杀或存在逃逸变异',
      });
    } else if (f.verificationMode === 'browser-probe') {
      const ok = Object.values(state.commands ?? {}).some((c) => c.latest?.kind === 'browser' && c.latest?.codeTreeOid === finalCodeTreeOid && c.latest?.exitCode === 0);
      fixVerifications.push({ id: f.id, mode: 'browser-probe', status: ok ? 'VERIFIED' : 'FAILED', detail: ok ? 'hunk 命中且当前树浏览器探针实测通过' : '缺少当前 codeTreeOid 下通过的浏览器探针日志' });
    } else {
      const microPath = path.join(featureDir, '_qa', 'micro-reviews', `${f.id}.source.json`);
      const microRaw = await readFile(microPath, 'utf8').catch(() => null);
      const micro = microRaw ? JSON.parse(microRaw) : null;
      const microSlot = state.microReviews?.[f.id];
      if (micro && micro.codeTreeOid === finalCodeTreeOid) {
        if (
          micro.schemaVersion !== 6
          || micro.id !== f.id
          || !microSlot?.nonce
          || !microSlot?.sealedAt
          || micro.nonce !== microSlot.nonce
          || microSlot.codeTreeOid !== finalCodeTreeOid
        ) {
          throw new Error(`MICRO_REVIEW_TAMPERED：微复核凭据 ${f.id} 未通过 nonce 或封存校验`);
        }
        if (micro.verdict === 'fixed') {
          fixVerifications.push({ id: f.id, mode: 'targeted-micro-review', status: 'VERIFIED', detail: `定点微复核通过（${micro.host}: ${micro.reason}）` });
        } else {
          fixVerifications.push({ id: f.id, mode: 'targeted-micro-review', status: 'UNRESOLVED', detail: micro.reason });
          unresolvedForHuman.push({ id: f.id, path: f.path, reason: micro.reason });
        }
      } else {
        const microNonce = state.microReviews?.[f.id]?.codeTreeOid === finalCodeTreeOid && state.microReviews?.[f.id]?.nonce
          ? state.microReviews[f.id].nonce : randomUUID();
        state.microReviews = state.microReviews ?? {};
        state.microReviews[f.id] = { nonce: microNonce, codeTreeOid: finalCodeTreeOid, issuedAt: new Date().toISOString() };
        const fileChunk = findDiffChunkForPath(deltaPatch, f.path);
        const microMd = [
          `# 定点微复核任务单：${f.id}`,
          `- codeTreeOid: \`${finalCodeTreeOid}\``,
          `- nonce: \`${microNonce}\``,
          `- invariant: ${f.invariant}`,
          `- evidence: ${f.evidence}`,
          '',
          '## 目标文件修复 Delta Hunk（严禁读取全量 diff）',
          '```diff',
          fileChunk || '（无 hunk）',
          '```',
        ].join('\n');
        const mDir = path.join(featureDir, '_qa', 'micro-reviews');
        await mkdir(mDir, { recursive: true });
        await writeFile(path.join(mDir, `${f.id}.md`), microMd, 'utf8');
        microPending.push({ id: f.id, nonce: microNonce, packet: `_qa/micro-reviews/${f.id}.md` });
        fixVerifications.push({ id: f.id, mode: 'targeted-micro-review', status: 'NEEDS_MICRO_REVIEW', detail: `已签发单条微复核任务单 _qa/micro-reviews/${f.id}.md` });
      }
    }
  }

  if (microPending.length) {
    await writeState(featureDir, state);
    return { status: 'NEEDS_MICRO_REVIEW', microPending, fixVerifications };
  }

  const loadedPlugin = plugin === undefined ? await loadProjectRules(root) : plugin;
  if (!skipEnvProbe && typeof loadedPlugin?.probeEnvironment === 'function') {
    const envRes = await loadedPlugin.probeEnvironment(root);
    if (!envRes.ok) throw new Error(`ENVIRONMENT_PROBE_FAILED：${JSON.stringify(envRes.checks)}`);
  }

  const specText = await readFile(path.join(featureDir, 'spec.md'), 'utf8').catch(() => null);
  if (specText === null) throw new Error('DELIVERY_SPEC_MISSING：缺少 spec.md，无法核验 ## 交付命令');
  const { commands, buildExemption } = parseDeliveryCommands(specText);
  if (!commands.length) throw new Error('DELIVERY_COMMANDS_EMPTY：spec.md 缺少可执行的 ## 交付命令');
  const hasBuildCmd = commands.some((cmd) => BUILD_CMD_RE.test(cmd));
  const exemptionReason = buildExemption ? buildExemption.replace(/^构建豁免[:：]\s*/, '').trim() : '';
  if (!hasBuildCmd && !exemptionReason) {
    throw new Error('DELIVERY_BUILD_REQUIRED：## 交付命令 必须包含构建步骤，或在代码块外正文行写明「构建豁免：<理由>」');
  }
  const deliveries = await Promise.all(commands.map(async (command, i) => {
    const res = await runShell(command, root);
    const logRel = path.posix.join('_qa', 'logs', `delivery-${i + 1}-${finalCodeTreeOid.slice(0, 8)}.log`);
    await mkdir(path.join(featureDir, '_qa', 'logs'), { recursive: true });
    await writeFile(path.join(featureDir, logRel), redactSensitiveText(`# cmd: ${command}\n# exit: ${res.exitCode}\n\n${res.stdout}\n${res.stderr}`), 'utf8');
    return { command, exitCode: res.exitCode, durationMs: res.durationMs, log: logRel };
  }));

  const anyFailed = fixVerifications.some((v) => v.status === 'FAILED') || deliveries.some((d) => d.exitCode !== 0);
  const verdict = anyFailed ? 'BLOCKED' : (unresolvedForHuman.length ? 'NEEDS_HUMAN_DECISION' : 'READY');
  const receipt = {
    schemaVersion: 6,
    finalCodeTreeOid,
    reviewCodeTreeOid: review.codeTreeOid,
    fixVerifications,
    deliveries,
    unresolvedForHuman,
    humanDecisions: [],
    verdict,
    shippedAt: new Date().toISOString(),
  };
  receipt.receiptSha256 = computeReceiptDigest(receipt);
  await writeFile(path.join(featureDir, 'ship-receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
  await writeFile(path.join(featureDir, 'report.md'), `${renderShipReportMd(receipt)}\n`, 'utf8');
  return { status: verdict, receipt };
}

/** 人类终审裁决落盘（防篡改重签 receiptSha256） */
export async function recordHumanDecision(featureDir, { id, decision, reason } = {}) {
  const receiptPath = path.join(featureDir, 'ship-receipt.json');
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
  if (!verifyReceiptIntegrity(receipt)) throw new Error('RECEIPT_TAMPERED：既有 ship-receipt.json 摘要校验失败');
  if (!id || !decision || !reason) throw new Error('必须提供 <id>、--decision 与 --reason');
  if (!ALLOWED_DECISIONS.has(decision)) throw new Error(`INVALID_HUMAN_DECISION：非法裁决「${decision}」（仅支持 accept|waive|reject）`);
  const knownIds = new Set((receipt.unresolvedForHuman ?? []).map((u) => u.id));
  if (!knownIds.has(id)) throw new Error(`UNKNOWN_UNRESOLVED_ID：条目「${id}」不在待人类终审清单中`);
  receipt.humanDecisions = [...(receipt.humanDecisions ?? []).filter((d) => d.id !== id), { id, decision, reason, recordedAt: new Date().toISOString(), receiptSha256: receipt.receiptSha256 }];
  const decidedIds = new Set(receipt.humanDecisions.map((d) => d.id));
  const pending = (receipt.unresolvedForHuman ?? []).filter((u) => !decidedIds.has(u.id));
  const hasReject = receipt.humanDecisions.some((d) => d.decision === 'reject');
  const hasVerifyOrDeliveryFailure = (receipt.fixVerifications ?? []).some((v) => v.status === 'FAILED')
    || (receipt.deliveries ?? []).some((d) => d.exitCode !== 0);
  if (hasReject || hasVerifyOrDeliveryFailure) {
    receipt.verdict = 'BLOCKED';
  } else if (pending.length === 0) {
    receipt.verdict = 'READY';
  } else {
    receipt.verdict = 'NEEDS_HUMAN_DECISION';
  }
  receipt.receiptSha256 = computeReceiptDigest(receipt);
  await writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
  await writeFile(path.join(featureDir, 'report.md'), `${renderShipReportMd(receipt)}\n`, 'utf8');
  return receipt;
}
