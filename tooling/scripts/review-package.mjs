#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { devNull } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  REREVIEW_STATUS_PATTERN,
  SPEC_REVIEW_CHECKLIST_FILE,
  SPEC_REVIEW_CHECKLIST_V2,
  SPEC_REVIEW_SKELETON_FILE,
  axisOfFinding,
  computeQaPlanDigest,
  computeRequiredAxesFromFacts,
  extractPlanVerifySignature,
  hasPredicateInText,
  isAcceptanceGateRunLog,
  isFreshAcceptanceGateLog,
  normalizeCoverageVerdict,
  parseFindingDefinitions,
  parseRunLog,
  parseSpecReviewChecklist,
  parseSpecReviewCoverage,
  parseTriageTable,
  splitMarkdownRow,
  stripDeliverySection,
  validateReviewReportForSeal,
} from './qa-spec-review.mjs';

export { stripDeliverySection };
import { formatPreflightReport, runPreflight } from './qa-preflight.mjs';

const MAX_TEXT_SIZE = 512 * 1024;
const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.gz', '.tar',
  '.woff', '.woff2', '.ttf', '.otf', '.mp3', '.mp4', '.mov', '.avi', '.db', '.sqlite',
]);
const UNKNOWN_HASH = Symbol('未知哈希');
const MAX_AUTO_REVIEW_ROUND = 2;
const ROUND_SNAPSHOTS_DIR = 'round-snapshots';
const CONTRACT_DOCS = ['GLOSSARY.md', 'CLAUDE.md', 'DESIGN.md'];
const BRIEF_MAX_BYTES = 2800;
const SLICE_MAX_LINES = 120;
const SYMBOL_INDEX_MAX_BYTES = 16 * 1024;
const FINDING_PREFIXES = ['C', 'V'];
const SUPPORTED_REVIEW_AXES = new Set(['code', 'verify']);
const AXIS_FILE_SUFFIX = {
  code: 'code',
  verify: 'verify',
};
function reviewReportFileName(roundNum, axis) {
  return `r${roundNum}-${AXIS_FILE_SUFFIX[axis]}.md`;
}
const REVIEWER_EDITABLE_CODES = new Set([
  'REVIEW_RAW_UNNUMBERED',
  'FINDING_NOT_REREVIEWED',
  'SPEC_REVIEW_COVERAGE_INVALID',
  'SPEC_REVIEW_COVERAGE_UNKNOWN',
  'SPEC_REVIEW_COVERAGE_DUPLICATE',
  'SPEC_REVIEW_BINDING_MISMATCH',
  'SPEC_REVIEW_INCOMPLETE',
  'SPEC_PLAN_CHANGE_REJECTED',
  'SPEC_PLAN_CHANGE_REVIEW_MISSING',
  'SPEC_REVIEW_SOURCE_INVALID',
  'SPEC_REVIEW_COVERAGE_MISSING',
  'SPEC_REVIEW_SAMPLING_MISSING',
]);
// 特性目录内的机器状态目录：基线、开工前快照、审查包与调试截图，禁止手改
export const QA_DIR = '_qa';
const CONTEXT_BUNDLE_DIR = path.posix.join(QA_DIR, 'review-context');
const ASSERTION_SLICES_FILE = path.posix.join(CONTEXT_BUNDLE_DIR, 'assertion-slices.md');
const SYMBOL_INDEX_FILE = path.posix.join(CONTEXT_BUNDLE_DIR, 'symbol-index.md');
// 每轮审查的挑战与子代理自写原文的凭据；文件名与 code-review 的落盘约定一致
const CHALLENGE_FILE = 'review-challenge.json';
const RECEIPT_SUFFIX = '.source.json';
const REVIEW_DIR = 'review';
/** 凭据行是生产端（seal）与检查端（qa-check）共用的协议格式 */
export const RECEIPT_LINE_PATTERN = /QA_REVIEW_RECEIPT:\s*`?([^\s`"']+)\|([0-9a-f]{64})\b/;
export function formatReceiptLine(nonce, hash) {
  return `QA_REVIEW_RECEIPT: ${nonce}|${hash}`;
}

function git(repo, args, allowed = [0], encoding = 'utf8') {
  const result = spawnSync('git', args, {
    cwd: repo,
    encoding,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (!allowed.includes(result.status)) {
    throw new Error(`Git 执行失败（${result.status}）：git ${args.join(' ')}\n${result.stderr}`);
  }
  return result;
}

async function repoRoot(repo) {
  return realpath(git(repo, ['rev-parse', '--show-toplevel']).stdout.trim());
}

export async function resolveFeature(repo, argument) {
  const root = await repoRoot(repo);
  const requested = path.resolve(repo, argument);
  let feature;
  try {
    feature = await realpath(requested);
  } catch {
    const parent = await realpath(path.dirname(requested));
    feature = path.join(parent, path.basename(requested));
  }
  const relative = path.relative(root, feature);
  if (!relative || relative.split(path.sep)[0] !== '.scratch') {
    throw new Error('特性目录必须位于当前仓库的 .scratch 内');
  }
  return { root, feature };
}

function normalizeScopes(scopes) {
  const normalized = scopes.filter((scope) => scope !== '--').map((scope) => {
    if (!scope || path.isAbsolute(scope) || scope.includes('\0')) {
      throw new Error(`非法审查路径：${scope}`);
    }
    const value = path.posix.normalize(scope.replaceAll(path.sep, '/').replace(/^\.\//, '').replace(/\/$/, ''));
    if (!value || value === '.' || value.startsWith('../') || value === '..') {
      throw new Error(`审查路径越界：${scope}`);
    }
    return value;
  });
  if (!normalized.length) throw new Error('必须提供至少一个审查路径白名单');
  return [...new Set(normalized)].sort();
}

export function listFiles(repo, scopes) {
  const output = git(repo, [
    '-c',
    'core.quotepath=false',
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
    '--',
    ...scopes,
  ]).stdout;
  return [...new Set(output.split('\0').filter(Boolean))].sort();
}

export function inScope(relative, scopes) {
  return scopes.some((scope) => relative === scope || relative.startsWith(`${scope}/`));
}

async function pathInfo(file) {
  try {
    return await lstat(file);
  } catch {
    return null;
  }
}

async function fileExists(file) {
  return (await pathInfo(file))?.isFile() ?? false;
}

/** 计算文本或字节缓冲区的 SHA-256 十六进制摘要 */
export function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

/** 读取指定绝对或相对路径文件并计算 SHA-256；文件不存在或不可读时返回 null */
export async function sha256FileOrNull(filePath) {
  try {
    return sha256(await readFile(filePath));
  } catch {
    return null;
  }
}

async function hashFile(repo, relative) {
  const file = path.join(repo, relative);
  const info = await lstat(file);
  if (info.isSymbolicLink()) return sha256(`symlink:${await readlink(file)}`);
  if (!info.isFile()) return null;
  return sha256(await readFile(file));
}

async function hashFileOrNull(repo, relative) {
  try {
    return await hashFile(repo, relative);
  } catch {
    return null;
  }
}

export async function computeTreeDigest(repo, scopes, { exclude } = {}) {
  const lines = [];
  for (const relative of listFiles(repo, scopes)) {
    if (exclude?.(relative)) continue;
    const info = await pathInfo(path.join(repo, relative));
    if (!info || (!info.isFile() && !info.isSymbolicLink())) continue;
    lines.push(`${relative}\0${await hashFile(repo, relative)}`);
  }
  return sha256(lines.join('\n'));
}

/**
 * 仅明确说明文档不影响行为证据新鲜度；其他 Markdown 默认计入，
 * 避免漏掉源码旁由业务、构建或测试运行时读取的内容。排除项仍接受双轴审查。
 */
export function isNonContractDoc(relative) {
  const value = relative.split(path.sep).join('/');
  if (!value.toLowerCase().endsWith('.md')) return false;
  if (value === 'CLAUDE.md' || value === 'AGENTS.md') return false;
  if (value.startsWith('.claude/') || value.startsWith('docs/agents/')) return false;
  return value === 'GLOSSARY.md'
    || value === 'CONTEXT.md'
    || value.split('/').pop() === 'README.md'
    || value.startsWith('docs/adr/')
    || value.startsWith('docs/features/');
}

/** 行为证据树：用于 qa-run 日志、STALE_EVIDENCE 与 STALE_VERIFICATION */
export function computeEvidenceTreeDigest(repo, scopes) {
  return computeTreeDigest(repo, scopes, { exclude: isNonContractDoc });
}

/** 计算特性目录内受审 QA 产物摘要（scripts/、screenshots/ 及剔除交付验证段的 qa-plan.md） */
export async function computeQaArtifactsDigest(featureDir) {
  const entries = [];
  const planText = await readFile(path.join(featureDir, 'qa-plan.md'), 'utf8').catch(() => '');
  entries.push(`qa-plan.md\0${sha256(stripDeliverySection(planText))}`);
  for (const subDir of ['scripts', 'screenshots']) {
    const absDir = path.join(featureDir, subDir);
    const files = await readdir(absDir, { recursive: true }).catch(() => []);
    for (const entry of [...files].sort()) {
      const fullPath = path.join(absDir, entry);
      const info = await pathInfo(fullPath);
      if (!info?.isFile()) continue;
      const rel = path.posix.join(subDir, entry.split(path.sep).join('/'));
      entries.push(`${rel}\0${sha256(await readFile(fullPath))}`);
    }
  }
  return sha256(entries.join('\n'));
}

export async function readScope(feature) {
  return JSON.parse(await readFile(path.join(feature, QA_DIR, 'scope.json'), 'utf8'));
}

/** 特性目录相对仓库根的路径，使用 posix 分隔符写入凭据 */
function featureRelative(root, feature) {
  return path.relative(root, feature).split(path.sep).join('/');
}

/** 轮次规范化为 r<n>；接受 r1 与 1 两种写法 */
function normalizeRound(value) {
  const match = String(value ?? '').trim().match(/^(?:r)?(\d+)$/);
  if (!match || Number(match[1]) < 1) throw new Error(`非法轮次：${value}；使用 r1、r2 或 1、2`);
  return `r${Number(match[1])}`;
}

/** 未显式指定轮次时，按 review/ 已有原文的最大轮次推导下一轮 */
async function nextReviewRound(feature) {
  let entries;
  try {
    entries = await readdir(path.join(feature, REVIEW_DIR));
  } catch {
    return 'r1';
  }
  let max = 0;
  for (const entry of entries) {
    const match = entry.match(/^r(\d+)-(?:code|verify)\.md$/);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `r${max + 1}`;
}

async function readChallenge(feature) {
  const file = path.join(feature, QA_DIR, CHALLENGE_FILE);
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    throw new Error(`缺少 ${QA_DIR}/${CHALLENGE_FILE}；请先运行 collect`);
  }
  let challenge;
  try {
    challenge = JSON.parse(text);
  } catch {
    throw new Error(`${QA_DIR}/${CHALLENGE_FILE} 无法解析；请重新运行 collect`);
  }
  if (!challenge || challenge.schemaVersion !== 1 || typeof challenge.nonce !== 'string' || !challenge.nonce) {
    throw new Error(`${QA_DIR}/${CHALLENGE_FILE} 缺少有效字段；请重新运行 collect`);
  }
  return challenge;
}

/** seal 的命名参数；不接受位置参数，避免把 Markdown 路径误当成范围 */
function parseSealFlags(args) {
  const flags = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith('--')) throw new Error(`seal 不接受位置参数：${arg}`);
    const name = arg.slice(2);
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`seal 参数 ${arg} 缺少值`);
    flags[name] = value;
    index += 1;
  }
  return flags;
}

function normalizePendingIds(value) {
  // 保留子代理实际收到的顺序，US 15 要求「原样写入」；只做去空与去重
  return [...new Set(String(value).split(/[\s,，]+/).map((item) => item.trim()).filter(Boolean))];
}

/** 扫描 review/ 目录内历史原文（可选限制 < upToRound），登记全量已占用编号与下一可用编号 */
export async function scanHistoricalFindingIds(featureDir, { upToRound = null } = {}) {
  const entries = await readdir(path.join(featureDir, REVIEW_DIR)).catch(() => []);
  const roundFiles = [];
  for (const entry of entries) {
    const match = entry.match(/^r(\d+)-(code|verify)\.md$/);
    if (!match) continue;
    const round = Number(match[1]);
    if (upToRound !== null && round >= upToRound) continue;
    const axis = match[2];
    roundFiles.push({ round, axis, relative: `${REVIEW_DIR}/${entry}` });
  }
  roundFiles.sort((left, right) => left.round - right.round || left.relative.localeCompare(right.relative));

  const records = new Map();
  const maxByPrefix = Object.fromEntries(FINDING_PREFIXES.map((prefix) => [prefix, 0]));
  for (const file of roundFiles) {
    const text = await readFile(path.join(featureDir, file.relative), 'utf8').catch(() => '');
    for (const finding of parseFindingDefinitions(text)) {
      const { id, line, lineIndex } = finding;
      const prefixMatch = id.match(/^([CV])(\d+)$/);
      if (prefixMatch) {
        maxByPrefix[prefixMatch[1]] = Math.max(maxByPrefix[prefixMatch[1]] ?? 0, Number(prefixMatch[2]));
      }
      const entry = {
        round: file.round,
        axis: file.axis,
        location: `${file.relative}:${lineIndex + 1}`,
        line,
      };
      if (!records.has(id)) {
        records.set(id, { id, firstRound: file.round, axis: file.axis, firstLine: entry.line, occurrences: [entry] });
      } else {
        records.get(id).occurrences.push(entry);
      }
    }
  }
  const nextIds = Object.fromEntries(FINDING_PREFIXES.map((prefix) => [prefix, `${prefix}${(maxByPrefix[prefix] ?? 0) + 1}`]));
  return {
    allIds: [...records.keys()],
    records,
    nextIds,
  };
}

/** 构造带类型前缀的封存或打包错误，供调用方按错因精确分流 */
function typedError(type, message) {
  return new Error(`${type}：${message}`);
}

function observabilityErrorClass(error) {
  return String(error?.message ?? error).match(/^([A-Z][A-Z0-9_]+)：/)?.[1] ?? 'SEAL_FAILED';
}

function computeWallClockMs(dispatchedAt, completedAt) {
  const startMs = Date.parse(dispatchedAt ?? '');
  const endMs = Date.parse(completedAt ?? '');
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return 0;
  return Math.max(0, endMs - startMs);
}

async function writeAxisMetrics(feature, challenge, manifest, axis, values, reviewUnits = null) {
  const current = {
    dispatchedAt: challenge.dispatchedAt ?? challenge.packagedAt,
    sealAttempts: 0,
    ...(challenge.axes?.[axis] ?? {}),
    ...values,
  };
  challenge.axes = { ...(challenge.axes ?? {}), [axis]: current };
  manifest.axes = { ...(manifest.axes ?? {}), [axis]: current };
  if (reviewUnits) manifest.reviewUnits = reviewUnits;
  await Promise.all([
    writeFile(path.join(feature, QA_DIR, CHALLENGE_FILE), `${JSON.stringify(challenge, null, 2)}\n`),
    writeFile(path.join(feature, QA_DIR, 'review-package.json'), `${JSON.stringify(manifest, null, 2)}\n`),
  ]);
  return current;
}

async function recordSealFailure(feature, args, error) {
  let flags;
  let axis;
  try {
    flags = parseSealFlags(args);
    axis = flags.axis;
  } catch {
    return;
  }
  if (!SUPPORTED_REVIEW_AXES.has(axis)) return;
  const [challenge, manifest] = await Promise.all([
    readFile(path.join(feature, QA_DIR, CHALLENGE_FILE), 'utf8').then(JSON.parse, () => null),
    readFile(path.join(feature, QA_DIR, 'review-package.json'), 'utf8').then(JSON.parse, () => null),
  ]);
  if (!challenge || !manifest) return;
  if (challenge.axes?.[axis]?.terminalState === 'returned') return;
  const round = normalizeRound(flags.round);
  const fileName = reviewReportFileName(Number(round.slice(1)), axis);
  const receipt = path.join(feature, REVIEW_DIR, fileName.replace(/\.md$/, RECEIPT_SUFFIX));
  if (await fileExists(receipt)) return;
  const completedAt = new Date().toISOString();
  const dispatchedAt = challenge.axes?.[axis]?.dispatchedAt ?? challenge.dispatchedAt ?? challenge.packagedAt;
  const wallClockMs = computeWallClockMs(dispatchedAt, completedAt);
  await writeAxisMetrics(feature, challenge, manifest, axis, {
    startedAt: challenge.axes?.[axis]?.startedAt ?? completedAt,
    completedAt,
    wallClockMs,
    terminalState: 'failed',
    errorClass: observabilityErrorClass(error),
  });
}

/** 子代理自写原文后封存：校验 challenge 并把最小凭据写到同名 .source.json */
async function sealReview(repo, argument, args) {
  const { root, feature } = await resolveFeature(repo, argument);
  const flags = parseSealFlags(args);
  const round = normalizeRound(flags.round);
  const roundNum = Number(round.slice(1));
  const axis = flags.axis;
  if (!SUPPORTED_REVIEW_AXES.has(axis)) {
    throw typedError('PACKAGE_INVALID', `seal 的 --axis 只能是 code 或 verify，当前为 ${axis ?? '空'}`);
  }
  const fileName = reviewReportFileName(roundNum, axis);
  const requested = path.posix.normalize(String(flags.file ?? '').replaceAll(path.sep, '/'));
  const reportPath = `${REVIEW_DIR}/${fileName}`;
  if (requested !== reportPath) {
    throw typedError('PACKAGE_INVALID', `seal 只接受本轮本轴原文路径：${reportPath}（收到 ${flags.file ?? '空'}）`);
  }
  const reviewerKind = flags['reviewer-kind'];
  if (reviewerKind !== 'subagent' && reviewerKind !== 'external-session') {
    throw typedError('PACKAGE_INVALID', 'seal 的 --reviewer-kind 只能是 subagent 或 external-session');
  }
  if (!flags.host?.trim()) throw typedError('PACKAGE_INVALID', 'seal 需要非空的 --host');

  const report = path.join(feature, reportPath);
  const info = await pathInfo(report);
  if (!info?.isFile() || info.size === 0) {
    throw typedError('REVIEWER_EDITABLE', `原文不存在或为空：${reportPath}；请先写入完整审查内容再 seal`);
  }
  let challenge;
  try {
    challenge = await readChallenge(feature);
  } catch (error) {
    throw typedError('PACKAGE_INVALID', error.message);
  }
  if (challenge.round !== round) {
    throw typedError('PACKAGE_INVALID', `challenge 的轮次是 ${challenge.round}，与 seal 的 ${round} 不一致；请用当前轮次或重新 collect`);
  }
  if (challenge.feature !== featureRelative(root, feature)) {
    throw typedError('PACKAGE_INVALID', `challenge 的特性路径 ${challenge.feature} 与当前特性不一致；请重新 collect`);
  }
  // challenge 必须与当前审查包 manifest 绑定，防止手改或跨轮次复用
  let manifest;
  try {
    manifest = JSON.parse(await readFile(path.join(feature, QA_DIR, 'review-package.json'), 'utf8'));
  } catch {
    throw typedError('PACKAGE_INVALID', `缺少 ${QA_DIR}/review-package.json；请先运行 collect`);
  }
  if (challenge.treeDigest !== manifest.treeDigest) {
    throw typedError('PACKAGE_INVALID', 'challenge 的 treeDigest 与当前审查包不一致；请重新 collect');
  }
  if (challenge.packagedAt !== manifest.packagedAt) {
    throw typedError('PACKAGE_INVALID', 'challenge 的 packagedAt 与当前审查包不一致；请重新 collect');
  }

  const receiptPath = `${REVIEW_DIR}/${fileName.replace(/\.md$/, RECEIPT_SUFFIX)}`;
  const absoluteReceipt = path.join(feature, receiptPath);
  if (await fileExists(absoluteReceipt)) {
    const existing = await readFile(absoluteReceipt, 'utf8').then(JSON.parse, () => null);
    const nonceNote = existing?.nonce && existing.nonce !== challenge.nonce ? '，且 nonce 与当前 challenge 不一致' : '';
    throw typedError('PACKAGE_INVALID', `凭据已存在：${receiptPath}${nonceNote}；seal 拒绝覆盖，需要修正请按新轮次重新审查`);
  }

  const startedAt = new Date().toISOString();
  const attempt = await writeAxisMetrics(feature, challenge, manifest, axis, {
    startedAt: challenge.axes?.[axis]?.startedAt ?? startedAt,
    terminalState: 'sealing',
    errorClass: null,
    sealAttempts: (challenge.axes?.[axis]?.sealAttempts ?? 0) + 1,
  });

  const content = await readFile(report);
  const markdownText = content.toString('utf8');
  const hash = sha256(content);
  const pendingIds = flags['pending-ids'] ? normalizePendingIds(flags['pending-ids']) : [];

  // 检查跨轮次编号碰撞：历史轮次已登记的编号不能在后续轮次作为新发现重新起号
  const historical = await scanHistoricalFindingIds(feature, { upToRound: roundNum });
  const collisions = [];
  for (const finding of parseFindingDefinitions(markdownText)) {
    if (historical.records.has(finding.id) && !REREVIEW_STATUS_PATTERN.test(finding.line)) {
      collisions.push(`${finding.id}（首次出现于 r${historical.records.get(finding.id).firstRound}）`);
    }
  }
  if (collisions.length) {
    const suggested = FINDING_PREFIXES.map((p) => `${p}→${challenge.nextIds?.[p] ?? historical.nextIds[p]}`).join('、');
    throw typedError(
      'REVIEWER_EDITABLE',
      `[FINDING_ID_COLLISION] 原文复用了历史轮次已登记编号且未标明复审状态：${[...new Set(collisions)].join('、')}；可用新起号起点：${suggested}`,
    );
  }

  // 解析当轮快照根目录（存在时 seal 仅针对快照核对源码谓词）
  const snapshotRel = challenge.snapshotDir ?? manifest.snapshotDir;
  const snapshotRoot = snapshotRel && (await pathInfo(path.join(feature, snapshotRel)))?.isDirectory()
    ? path.join(feature, snapshotRel)
    : null;

  let checklist = null;
  if ((axis === 'verify' || axis === 'spec') && manifest.specReviewChecklist) {
    try {
      const snapshotChecklistPath = snapshotRoot
        ? path.join(snapshotRoot, 'feature', SPEC_REVIEW_CHECKLIST_FILE)
        : null;
      const checklistRaw = snapshotChecklistPath && await fileExists(snapshotChecklistPath)
        ? await readFile(snapshotChecklistPath, 'utf8')
        : await readFile(path.join(feature, SPEC_REVIEW_CHECKLIST_FILE), 'utf8');
      checklist = parseSpecReviewChecklist(checklistRaw);
    } catch (error) {
      throw typedError('PACKAGE_INVALID', `封存前无法读取 Spec 审查清单：${error.message}`);
    }
  }
  const validation = await validateReviewReportForSeal({
    root,
    featureDir: feature,
    axis,
    markdown: markdownText,
    pendingIds,
    checklist,
    snapshotRoot,
  });
  if (!validation.ok) {
    const hasPackageIssue = validation.issues.some((item) => !REVIEWER_EDITABLE_CODES.has(item.code));
    const category = hasPackageIssue ? 'PACKAGE_INVALID' : 'REVIEWER_EDITABLE';
    const details = validation.issues
      .map((item) => `[${item.code}] ${item.message}${item.hint ? `（建议：${item.hint}）` : ''}`)
      .join('\n');
    throw typedError(
      category,
      `封存前审查原文校验未通过，拒绝生成 ${receiptPath}（可直接修正 ${reportPath} 后重新 seal）：\n${details}`,
    );
  }

  let reviewUnits = manifest.reviewUnits ?? { total: 0, inherited: 0, verified: 0 };
  if ((axis === 'verify' || axis === 'spec') && checklist?.reviewUnits) {
    const coverage = parseSpecReviewCoverage(markdownText, { version: SPEC_REVIEW_CHECKLIST_V2 });
    const verifiedIds = new Set(
      coverage.rows.filter((item) => normalizeCoverageVerdict(item.verdict) === '已核实' && item.change !== '变更不成立').flatMap((item) => item.ids),
    );
    const inherited = checklist.reviewUnits.filter((unit) => unit.verificationStatus === 'inherited').length;
    const verified = checklist.reviewUnits.filter((unit) =>
      unit.verificationStatus === 'inherited' || (unit.rowIds ?? []).every((id) => verifiedIds.has(id)),
    ).length;
    reviewUnits = { total: checklist.reviewUnits.length, inherited, verified };
  }
  const completedAt = new Date().toISOString();
  const wallClockMs = computeWallClockMs(attempt.dispatchedAt, completedAt);
  const receipt = {
    schemaVersion: 1,
    feature: featureRelative(root, feature),
    round,
    axis,
    nonce: challenge.nonce,
    reviewerKind,
    host: flags.host.trim(),
    reportPath,
    sha256: hash,
    // 该轴审查时的审查包摘要；供 qa-check 判断另一轴能否沿用同一 tree 的旧轮次
    treeDigest: challenge.treeDigest,
    snapshotHash: challenge.snapshotHash ?? manifest.snapshotHash,
    dispatchedAt: attempt.dispatchedAt,
    startedAt: attempt.startedAt,
    completedAt,
    wallClockMs,
    terminalState: 'returned',
    errorClass: null,
    sealAttempts: attempt.sealAttempts,
    diffBytes: manifest.diffBytes ?? 0,
    reviewUnits,
    repairAndWaitMs: manifest.repairAndWaitMs ?? 0,
  };
  if (pendingIds.length) receipt.pendingIds = pendingIds;
  await writeFile(absoluteReceipt, `${JSON.stringify(receipt, null, 2)}\n`, { flag: 'wx' });
  await writeAxisMetrics(feature, challenge, manifest, axis, {
    completedAt,
    wallClockMs,
    terminalState: 'returned',
    errorClass: null,
  }, reviewUnits);
  console.log(formatReceiptLine(challenge.nonce, hash));
}

function nameSkippedReason(relative) {
  const basename = path.posix.basename(relative);
  if (basename === '.env' || (basename.startsWith('.env.') && !/\.(example|sample|template)$/i.test(basename))) {
    return '敏感配置';
  }
  if (/\.(pem|key|p12|keystore|jks)$/i.test(basename) || /^(id_rsa|id_dsa|id_ecdsa|id_ed25519)(\.|$)/i.test(basename)) {
    return '密钥文件';
  }
  if (BINARY_EXTENSIONS.has(path.posix.extname(basename).toLowerCase())) return '二进制文件';
  return null;
}

async function skippedReason(repo, relative) {
  const file = path.join(repo, relative);
  const info = await lstat(file);
  if (info.isSymbolicLink()) return '符号链接';
  if (!info.isFile()) return '非常规文件';
  const namedReason = nameSkippedReason(relative);
  if (namedReason) return namedReason;
  if (info.size > MAX_TEXT_SIZE) return '超过 512KB 的文本';
  const content = await readFile(file);
  return content.includes(0) ? '二进制文件' : null;
}

function baseSkippedReason(relative, content) {
  const namedReason = nameSkippedReason(relative);
  if (namedReason) return namedReason;
  if (content.length > MAX_TEXT_SIZE) return '超过 512KB 的文本';
  return content.includes(0) ? '二进制文件' : null;
}

function snapshotPath(snapshotRoot, relative) {
  const destination = path.join(snapshotRoot, relative);
  const relation = path.relative(snapshotRoot, destination);
  if (!relation || relation === '..' || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation)) {
    throw new Error('快照路径越界');
  }
  return destination;
}

function statusPaths(status) {
  const fields = status.split('\0');
  const paths = [];
  for (let index = 0; index < fields.length; index += 1) {
    const entry = fields[index];
    if (!entry) continue;
    paths.push(entry.slice(3));
    if (/[RC]/.test(entry.slice(0, 2))) {
      index += 1;
      if (fields[index]) paths.push(fields[index]);
    }
  }
  return paths;
}

function isScratch(relative) {
  return relative === '.scratch' || relative.startsWith('.scratch/');
}

async function createDirtyAtInit(root, scopes, status) {
  const inScopePaths = [];
  const outOfScope = {};
  const paths = [...new Set(statusPaths(status).filter((relative) => !isScratch(relative)))].sort();
  for (const relative of paths) {
    if (inScope(relative, scopes)) inScopePaths.push(relative);
    else outOfScope[relative] = await hashFileOrNull(root, relative);
  }
  return { inScope: inScopePaths, outOfScope };
}

function plannedNewPaths(markdown) {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => /^## 计划新建路径\s*$/.test(line));
  if (start < 0) return new Set();
  const end = lines.findIndex((line, index) => index > start && /^##\s/.test(line));
  const values = lines.slice(start + 1, end < 0 ? lines.length : end).flatMap((line) => {
    const match = line.match(/^-\s+`([^`]+)`\s*$/);
    return match ? [match[1]] : [];
  });
  return new Set(values.length ? normalizeScopes(values) : []);
}

async function initReviewBase(repo, argument, scopesInput) {
  const { root, feature } = await resolveFeature(repo, argument);
  const scopePath = path.join(feature, QA_DIR, 'scope.json');
  if (await pathInfo(scopePath)) throw new Error('SCOPE_EXISTS：已有开工基线，禁止重置');
  const scopes = normalizeScopes(scopesInput);
  const base = git(root, ['rev-parse', 'HEAD']).stdout.trim();
  const planPath = path.join(feature, 'qa-plan.md');
  const planText = await readFile(planPath, 'utf8').catch(() => '');
  const schema4 = /^QA Schema:\s*4\s*$/m.test(planText);
  const plannedNew = plannedNewPaths(planText);
  if (schema4) {
    for (const relative of scopes) {
      if (await pathInfo(path.join(root, relative))) continue;
      if (baseTreeFiles(root, base, [relative]).length) continue;
      if (plannedNew.has(relative)) continue;
      throw new Error(`UNKNOWN_SCOPE_PATH：${relative} 当前与 base 均不存在，且未在 ## 计划新建路径 声明`);
    }
  }
  const status = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).stdout;
  const dirtyAtInit = await createDirtyAtInit(root, scopes, status);
  const snapshotRoot = path.join(feature, QA_DIR, 'prechange', 'files');
  const skipped = [];

  for (const relative of listFiles(root, scopes)) {
    if (!await pathInfo(path.join(root, relative)) && baseTreeFiles(root, base, [relative]).length) continue;
    const reason = await skippedReason(root, relative);
    if (reason) {
      skipped.push({ path: relative, reason, sha256: await hashFileOrNull(root, relative) });
      continue;
    }
    const destination = snapshotPath(snapshotRoot, relative);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(path.join(root, relative), destination);
  }

  const prechangeRoot = path.join(feature, QA_DIR, 'prechange');
  await mkdir(prechangeRoot, { recursive: true });
  const planFrozen = await fileExists(planPath);
  if (planFrozen) await copyFile(planPath, path.join(prechangeRoot, 'qa-plan.md'));
  await writeFile(path.join(prechangeRoot, 'status.txt'), status);
  const scope = {
    version: 2,
    base,
    createdAt: new Date().toISOString(),
    scopes,
    fromBase: [],
    skipped,
    dirtyAtInit,
  };
  await writeFile(scopePath, `${JSON.stringify(scope, null, 2)}\n`);
  console.log(`已记录开工前基线 ${base}，快照范围 ${scopes.length} 项，跳过 ${skipped.length} 项。`);
  console.log(planFrozen ? `计划已冻结：${QA_DIR}/prechange/qa-plan.md` : '未找到 qa-plan.md，计划未冻结');
  for (const relative of dirtyAtInit.inScope) console.log(`开工时范围内已有改动：${relative}`);
  if (dirtyAtInit.inScope.length) {
    console.log('若属于本任务（如阶段 1–2 写入的 ADR/GLOSSARY、流程工具修复），请运行：');
    console.log(`node tooling/scripts/review-package.mjs add ${argument} -- <路径...>`);
  }
}

function baseTreeFiles(root, base, scopes) {
  return git(root, ['ls-tree', '-r', '-z', '--name-only', base, '--', ...scopes]).stdout
    .split('\0')
    .filter(Boolean);
}

function baseSymlinkFiles(root, base, scopes) {
  return git(root, ['ls-tree', '-r', '-z', base, '--', ...scopes]).stdout
    .split('\0')
    .filter(Boolean)
    .flatMap((entry) => {
      const match = entry.match(/^120000 [^\t]+\t(.+)$/);
      return match ? [match[1]] : [];
    });
}

async function addReviewScopes(repo, argument, scopesInput) {
  const { root, feature } = await resolveFeature(repo, argument);
  const scopePath = path.join(feature, QA_DIR, 'scope.json');
  const scope = await readScope(feature);
  if (scope.version !== 2) throw new Error('add 需要 version 2 基线，请用当前版本 init 重新建立');
  const addedScopes = normalizeScopes(scopesInput);
  const previousScopes = new Set(scope.scopes);
  const files = new Set();
  const baseFiles = new Set();
  const baseSymlinks = new Set();
  for (const added of addedScopes) {
    for (const relative of baseTreeFiles(root, scope.base, [added])) {
      files.add(relative);
      baseFiles.add(relative);
    }
    for (const relative of baseSymlinkFiles(root, scope.base, [added])) baseSymlinks.add(relative);
    for (const relative of listFiles(root, [added])) files.add(relative);
  }

  const snapshotRoot = path.join(feature, QA_DIR, 'prechange', 'files');
  const skipped = new Map((scope.skipped ?? []).map((item) => [item.path, item]));
  for (const relative of [...files].sort()) {
    const baseContent = baseFiles.has(relative)
      ? git(root, ['show', `${scope.base}:${relative}`], [0], null).stdout
      : null;
    const currentPresent = Boolean(await pathInfo(path.join(root, relative)));
    const currentReason = currentPresent ? await skippedReason(root, relative) : null;
    const baseIsSymlink = baseSymlinks.has(relative);
    const baseReason = baseContent === null ? null : baseIsSymlink ? '符号链接' : baseSkippedReason(relative, baseContent);
    const reason = currentReason ?? baseReason;
    const destination = snapshotPath(snapshotRoot, relative);
    if (reason) {
      await rm(destination, { force: true });
      skipped.set(relative, {
        path: relative,
        reason,
        sha256: baseContent === null ? null : baseIsSymlink ? sha256(`symlink:${baseContent.toString()}`) : sha256(baseContent),
      });
      continue;
    }
    skipped.delete(relative);
    if (baseContent === null) {
      await rm(destination, { force: true });
    } else {
      await mkdir(path.dirname(destination), { recursive: true });
      await writeFile(destination, baseContent);
    }
  }

  scope.scopes = normalizeScopes([...scope.scopes, ...addedScopes]);
  scope.fromBase = normalizeScopes([...(scope.fromBase ?? []), ...addedScopes]);
  scope.skipped = [...skipped.values()].sort((left, right) => left.path.localeCompare(right.path));
  await writeFile(scopePath, `${JSON.stringify(scope, null, 2)}\n`);
  const newScopes = addedScopes.filter((added) => !previousScopes.has(added));
  const newFiles = [...files].filter((relative) => !baseFiles.has(relative)).length;
  console.log(`新增范围：${newScopes.join(', ') || '无'}；处理 ${files.size} 个文件，其中 base 不存在的新文件 ${newFiles} 个。`);
}

async function snapshotFiles(snapshotRoot) {
  if (!(await pathInfo(snapshotRoot))) return [];
  const entries = await readdir(snapshotRoot, { recursive: true });
  const files = [];
  for (const entry of entries) {
    if (await fileExists(path.join(snapshotRoot, entry))) files.push(entry.split(path.sep).join('/'));
  }
  return files.sort();
}

/** 剥离 diff 头部 a/ b/ 与绝对根路径前缀（兼容无前导斜杠与快照目录前缀） */
function stripDiffPathPrefixes(rawPath, prefixes = []) {
  let target = String(rawPath ?? '').trim().replaceAll(path.sep, '/');
  if (!target || target === '/dev/null') return null;
  if (target.startsWith('"') && target.endsWith('"')) target = target.slice(1, -1);
  if (target.startsWith('a/') || target.startsWith('b/')) target = target.slice(2);
  // 按前缀长度降序匹配，优先剥离嵌套较深的快照目录，避免被较短的工作区根路径提前截断
  const sortedNorms = prefixes
    .filter(Boolean)
    .map((p) => p.replaceAll(path.sep, '/').replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  for (const norm of sortedNorms) {
    for (const candidate of [`/${norm}/`, `${norm}/`]) {
      if (target.startsWith(candidate)) return target.slice(candidate.length);
    }
  }
  return target;
}

/** 从 unified diff（含修改、新增、删除与纯重命名）提取仓库相对变更路径列表 */
export function extractChangedFilesFromDiff(diffText, root, extraPrefixes = []) {
  const prefixes = [root, ...extraPrefixes].filter(Boolean);
  const files = new Set();
  let curFrom = null;
  let curTo = null;
  let curRenameTo = null;
  const flush = () => {
    if (curRenameTo) files.add(curRenameTo);
    else if (curTo) files.add(curTo);
    else if (curFrom) files.add(curFrom);
    curFrom = null;
    curTo = null;
    curRenameTo = null;
  };
  for (const line of String(diffText ?? '').split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      flush();
      continue;
    }
    if (line.startsWith('rename to ')) {
      const target = stripDiffPathPrefixes(line.slice('rename to '.length), prefixes);
      if (target) curRenameTo = target;
    } else if (line.startsWith('--- ')) {
      curFrom = stripDiffPathPrefixes(line.slice(4), prefixes);
    } else if (line.startsWith('+++ ')) {
      curTo = stripDiffPathPrefixes(line.slice(4), prefixes);
    }
  }
  flush();
  return [...files].sort();
}

/** 将 git diff --no-index 生成的绝对路径头部规范化为标准仓库相对路径 */
function normalizeNoIndexPatch(patch, fromRel, toRel) {
  if (!patch) return patch;
  const lines = String(patch).split(/\r?\n/);
  const leftLabel = fromRel ?? toRel;
  const rightLabel = toRel ?? fromRel;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith('@@')) break;
    if (line.startsWith('diff --git ') && leftLabel && rightLabel) {
      lines[i] = `diff --git a/${leftLabel} b/${rightLabel}`;
    } else if (line.startsWith('--- ')) {
      lines[i] = fromRel ? `--- a/${fromRel}` : '--- /dev/null';
    } else if (line.startsWith('+++ ')) {
      lines[i] = toRel ? `+++ b/${toRel}` : '+++ /dev/null';
    }
  }
  return lines.join('\n');
}

function diffNoIndex(repo, left, right) {
  return git(repo, ['diff', '--no-index', '-U8', '--', left, right], [0, 1]).stdout;
}

async function collectOutOfScope(root, scope, expectedScopes) {
  if (!scope.dirtyAtInit) return [];
  const outOfScope = new Map();
  const initial = scope.dirtyAtInit.outOfScope ?? {};
  const status = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).stdout;
  const currentPaths = [...new Set(statusPaths(status))].sort();
  for (const relative of currentPaths) {
    if (isScratch(relative) || inScope(relative, expectedScopes)) continue;
    const currentHash = await hashFileOrNull(root, relative);
    if (!Object.prototype.hasOwnProperty.call(initial, relative)) {
      outOfScope.set(relative, { path: relative, reason: '开工后新增改动' });
    } else if (initial[relative] !== currentHash) {
      outOfScope.set(relative, { path: relative, reason: '开工后继续修改' });
    }
  }

  const committed = git(root, ['diff', '--name-only', '-z', scope.base, 'HEAD']).stdout
    .split('\0')
    .filter(Boolean);
  for (const relative of committed) {
    if (!inScope(relative, expectedScopes) && !outOfScope.has(relative)) {
      outOfScope.set(relative, { path: relative, reason: '开工后已提交' });
    }
  }
  return [...outOfScope.values()];
}

/** 从 Markdown 指定章节抽取表格数据行，排除表头与分隔线 */
function markdownTableRows(markdown, headingPattern, firstCellExcludes) {
  const excluded = new Set(Array.isArray(firstCellExcludes) ? firstCellExcludes : [firstCellExcludes]);
  const lines = String(markdown ?? '').split(/\r?\n/);
  const start = lines.findIndex((line) => headingPattern.test(line));
  if (start < 0) return [];
  const end = lines.findIndex((line, idx) => idx > start && /^##\s/.test(line));
  const out = [];
  for (const line of lines.slice(start + 1, end < 0 ? lines.length : end)) {
    if (!line.trim().startsWith('|')) continue;
    const cells = splitMarkdownRow(line);
    if (!cells.length || excluded.has(cells[0]) || cells.every((c) => /^:?-{3,}:?$/.test(c))) continue;
    out.push(cells);
  }
  return out;
}

/** 按开始时间、结束时间与自然文件名升序比较两条门禁日志，确保末尾即为最新一条 */
function compareGateLogs(left, right) {
  const timeOf = (value) => {
    const ms = Date.parse(value ?? '');
    return Number.isFinite(ms) ? ms : -Infinity;
  };
  const startedDiff = timeOf(left.log.started) - timeOf(right.log.started);
  if (startedDiff !== 0) return startedDiff;
  const finishedDiff = timeOf(left.log.finished) - timeOf(right.log.finished);
  if (finishedDiff !== 0) return finishedDiff;
  return left.name.localeCompare(right.name, 'en', { numeric: true });
}

/** 轻量可封存性预检：2 秒内只读核对摘要与最新同树验收门禁，提前拦下缺失/失鲜产物或无谓词候选，归为 PACKAGE_INVALID */
async function checkSealability(root, featureDir, scope) {
  const planRaw = await readFile(path.join(featureDir, 'qa-plan.md'), 'utf8').catch(() => '');
  const coverageDeclared = /^QA Review Coverage:\s*(?:1|2)\s*$/m.test(planRaw);
  const checklistPath = path.join(featureDir, SPEC_REVIEW_CHECKLIST_FILE);
  const hasChecklist = await fileExists(checklistPath);
  if (!hasChecklist) {
    if (coverageDeclared) {
      throw typedError(
        'PACKAGE_INVALID',
        '计划声明了 QA Review Coverage，但缺少 _qa/spec-review-checklist.json；请先运行 qa-check acceptance 再 collect',
      );
    }
    return;
  }
  let checklist;
  try {
    checklist = parseSpecReviewChecklist(await readFile(checklistPath, 'utf8'));
  } catch (error) {
    throw typedError('PACKAGE_INVALID', `Spec 审查清单不可用，collect 已阻断：${error.message}`);
  }

  // 只读新鲜度预检：校验清单中的 evidenceTree、qaPlanDigest 与最新一条同树 gate-acceptance-*.log
  const expectedEvidenceTree = scope ? await computeEvidenceTreeDigest(root, scope.scopes) : null;
  const expectedPlanDigest = computeQaPlanDigest(planRaw);
  if (!checklist.evidenceTree || !checklist.qaPlanDigest) {
    throw typedError(
      'PACKAGE_INVALID',
      'Spec 审查清单缺少新鲜度摘要（evidenceTree / qaPlanDigest）；请先重跑 qa-check acceptance 再 collect',
    );
  }
  if (expectedEvidenceTree && checklist.evidenceTree !== expectedEvidenceTree) {
    throw typedError(
      'PACKAGE_INVALID',
      'Spec 审查清单的 evidenceTree 与当前代码不一致；请先重跑 qa-check acceptance 再 collect',
    );
  }
  if (checklist.qaPlanDigest !== expectedPlanDigest) {
    throw typedError(
      'PACKAGE_INVALID',
      'Spec 审查清单的 qaPlanDigest 与当前 qa-plan.md（非交付验证段）不一致；请先重跑 qa-check acceptance 再 collect',
    );
  }
  const evidenceEntries = await readdir(path.join(featureDir, 'evidence')).catch(() => []);
  const gateFiles = evidenceEntries.filter((name) => /^gate-acceptance-.*\.log$/.test(name));
  const checkTree = expectedEvidenceTree || checklist.evidenceTree;
  const acceptanceLogs = [];
  for (const name of gateFiles) {
    const logText = await readFile(path.join(featureDir, 'evidence', name), 'utf8').catch(() => '');
    const parsedLog = parseRunLog(logText);
    if (isAcceptanceGateRunLog(parsedLog)) {
      acceptanceLogs.push({ name, log: parsedLog });
    }
  }
  acceptanceLogs.sort(compareGateLogs);
  const latestGate = acceptanceLogs.at(-1)?.log ?? null;
  if (!latestGate || !isFreshAcceptanceGateLog(latestGate, checkTree)) {
    throw typedError(
      'PACKAGE_INVALID',
      '最新 gate-acceptance-*.log 缺失、已过期或验收未通过；请先重新运行 qa-check acceptance 再 collect',
    );
  }

  // 若已生成对账表，预检 qa-plan 执行记录、对账表与审查清单状态是否同步，提前拦下失鲜产物
  const recPath = path.join(featureDir, QA_DIR, 'reconciliation.md');
  if (await fileExists(recPath)) {
    const planText = stripDeliverySection(await readFile(path.join(featureDir, 'qa-plan.md'), 'utf8').catch(() => ''));
    const recText = await readFile(recPath, 'utf8');
    const planMap = new Map();
    for (const cells of markdownTableRows(planText, /^## 执行记录\s*$/, ['用例'])) {
      if (cells.length >= 3) planMap.set(`${cells[0]}-${cells[1]}`, cells[2]);
    }
    const recMap = new Map();
    for (const cells of markdownTableRows(recText, /^# (?:验收)?对账表/, ['断言', '用例-断言'])) {
      if (cells.length >= 2) recMap.set(cells[0], cells[1]);
    }
    const stale = checklist.rows.length !== planMap.size
      || checklist.rows.length !== recMap.size
      || checklist.rows.some((row) => planMap.get(row.id) !== row.status || recMap.get(row.id) !== row.status);
    if (stale) {
      throw typedError(
        'PACKAGE_INVALID',
        '关键 QA 产物（qa-plan 执行记录 / _qa/reconciliation.md / _qa/spec-review-checklist.json）已失鲜，请先重跑 qa-check acceptance 再 collect',
      );
    }
  }

  const cache = new Map();
  for (const row of checklist.rows) {
    if (row.seam === 'static' || row.status !== 'PASS') continue;
    if (checklist.version === SPEC_REVIEW_CHECKLIST_V2 && !row.required) continue;
    if (!row.sourceCandidates.length) {
      throw typedError(
        'PACKAGE_INVALID',
        `${row.id}（${row.seam}）缺少 sourceCandidates 候选源码，必然无法通过 seal，请先补齐绑定或过程脚本`,
      );
    }
    const base = row.seam === 'browser' || row.seam === 'api' ? featureDir : root;
    let hasPredicateCandidate = false;
    for (const candidate of row.sourceCandidates) {
      const candidatePath = path.resolve(base, candidate);
      if (!await fileExists(candidatePath)) continue;
      if (!cache.has(candidatePath)) {
        cache.set(candidatePath, await readFile(candidatePath, 'utf8'));
      }
      if (hasPredicateInText(cache.get(candidatePath))) {
        hasPredicateCandidate = true;
        break;
      }
    }
    if (!hasPredicateCandidate) {
      throw typedError(
        'PACKAGE_INVALID',
        `${row.id}（${row.seam}）的候选源码 ${row.sourceCandidates.join('、')} 不存在或不含有效断言谓词；请先修复脚本/绑定再 collect，否则必然 seal 失败`,
      );
    }
  }
}

/** 标准化行集用于跨目录重命名配对 */
function nonEmptyLines(text) {
  return String(text ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

/** 基于行集合计算两份文本的 Jaccard-like 相似度（0~1） */
function lineSimilarity(textA, textB) {
  const linesA = nonEmptyLines(textA);
  const linesB = nonEmptyLines(textB);
  if (!linesA.length && !linesB.length) return 1;
  if (!linesA.length || !linesB.length) return 0;
  const countsB = new Map();
  for (const line of linesB) countsB.set(line, (countsB.get(line) ?? 0) + 1);
  let matched = 0;
  for (const line of linesA) {
    const remaining = countsB.get(line) ?? 0;
    if (remaining > 0) {
      matched += 1;
      countsB.set(line, remaining - 1);
    }
  }
  return (2 * matched) / (linesA.length + linesB.length);
}

/** 从 git diff --no-index 输出中剥离路径头只保留 @@ 差异 hunk */
function formatRenamePatch(fromRel, toRel, similarityPct, rawPatch) {
  const lines = [
    `diff --git a/${fromRel} b/${toRel}`,
    `similarity index ${similarityPct}%`,
    `rename from ${fromRel}`,
    `rename to ${toRel}`,
  ];
  if (rawPatch) {
    const rawLines = rawPatch.split(/\r?\n/);
    const hunkStart = rawLines.findIndex((line) => line.startsWith('@@'));
    if (hunkStart >= 0) {
      lines.push(`--- a/${fromRel}`, `+++ b/${toRel}`, ...rawLines.slice(hunkStart));
    }
  }
  return lines.join('\n');
}

/** 对两组可比文件列表生成 diff 与 rename 折叠结果，避免同内容迁移撑爆 Diff */
async function buildTreeDiff({ repo, leftDir, leftFiles, rightDir, rightFiles }) {
  const patches = [];
  const changedFiles = [];
  const renames = [];
  const leftSet = new Set(leftFiles);
  const rightSet = new Set(rightFiles);
  const removed = [];
  const added = [];

  for (const relative of [...new Set([...leftFiles, ...rightFiles])].sort()) {
    const inLeft = leftSet.has(relative);
    const inRight = rightSet.has(relative);
    if (inLeft && !inRight) {
      removed.push(relative);
      continue;
    }
    if (!inLeft && inRight) {
      added.push(relative);
      continue;
    }
    const leftAbs = path.join(leftDir, relative);
    const rightAbs = path.join(rightDir, relative);
    const leftBuf = await readFile(leftAbs);
    const rightBuf = await readFile(rightAbs);
    if (leftBuf.equals(rightBuf)) continue;
    const patch = normalizeNoIndexPatch(diffNoIndex(repo, leftAbs, rightAbs), relative, relative);
    if (patch) {
      patches.push(patch);
      changedFiles.push(relative);
    }
  }

  // 先做高频纯重命名 / 高相似迁移配对（同文件名优先，其次高行相似度）
  const usedAdded = new Set();
  const unmatchedRemoved = [];
  const removedTexts = new Map();
  const addedTexts = new Map();
  for (const rel of removed) removedTexts.set(rel, await readFile(path.join(leftDir, rel), 'utf8').catch(() => ''));
  for (const rel of added) addedTexts.set(rel, await readFile(path.join(rightDir, rel), 'utf8').catch(() => ''));

  for (const oldRel of removed) {
    const oldText = removedTexts.get(oldRel);
    const oldBase = path.posix.basename(oldRel);
    let best = null;
    for (const newRel of added) {
      if (usedAdded.has(newRel)) continue;
      const newText = addedTexts.get(newRel);
      const sim = oldText === newText ? 1 : lineSimilarity(oldText, newText);
      const bonus = path.posix.basename(newRel) === oldBase ? 0.05 : 0;
      if (sim >= 0.55 && (!best || sim + bonus > best.score)) {
        best = { newRel, sim, score: sim + bonus };
      }
    }
    if (best) {
      usedAdded.add(best.newRel);
      const rawPatch = best.sim === 1
        ? ''
        : diffNoIndex(repo, path.join(leftDir, oldRel), path.join(rightDir, best.newRel));
      const pct = Math.round(best.sim * 100);
      patches.push(formatRenamePatch(oldRel, best.newRel, pct, rawPatch));
      changedFiles.push(best.newRel);
      renames.push({ from: oldRel, to: best.newRel, similarity: pct, identical: best.sim === 1 });
    } else {
      unmatchedRemoved.push(oldRel);
    }
  }

  for (const oldRel of unmatchedRemoved) {
    const patch = normalizeNoIndexPatch(diffNoIndex(repo, path.join(leftDir, oldRel), devNull), oldRel, null);
    if (patch) {
      patches.push(patch);
      changedFiles.push(oldRel);
    }
  }
  for (const newRel of added) {
    if (usedAdded.has(newRel)) continue;
    const patch = normalizeNoIndexPatch(diffNoIndex(repo, devNull, path.join(rightDir, newRel)), null, newRel);
    if (patch) {
      patches.push(patch);
      changedFiles.push(newRel);
    }
  }

  return { patches, changedFiles: [...new Set(changedFiles)].sort(), renames };
}

/** 为当轮审查生成不可变轻量快照目录 _qa/round-snapshots/r<n>/ */
async function createRoundSnapshot({ root, feature, round, expectedScopes, treeDigest, qaArtifactsDigest }) {
  const snapshotDirRel = path.posix.join(QA_DIR, ROUND_SNAPSHOTS_DIR, round);
  const snapshotAbs = path.join(feature, snapshotDirRel);
  await rm(snapshotAbs, { recursive: true, force: true });
  await mkdir(path.join(snapshotAbs, 'repo'), { recursive: true });
  await mkdir(path.join(snapshotAbs, 'feature'), { recursive: true });

  const files = {};
  const checklistCandidates = [];
  const checklistRaw = await readFile(path.join(feature, SPEC_REVIEW_CHECKLIST_FILE), 'utf8').catch(() => null);
  if (checklistRaw) {
    try {
      const parsedChecklist = parseSpecReviewChecklist(checklistRaw);
      for (const row of parsedChecklist.rows) {
        if (row.seam === 'browser' || row.seam === 'api') continue;
        for (const cand of row.sourceCandidates) checklistCandidates.push(cand);
      }
    } catch {
      // 清单解析失败交由后续校验阶段报错，快照仍继续采集范围内文件
    }
  }
  const repoPaths = [...new Set([...listFiles(root, expectedScopes), ...CONTRACT_DOCS, ...checklistCandidates])].sort();
  for (const relative of repoPaths) {
    const source = path.join(root, relative);
    const info = await pathInfo(source);
    if (!info?.isFile()) continue;
    const dest = snapshotPath(path.join(snapshotAbs, 'repo'), relative);
    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(source, dest);
    files[relative] = sha256(await readFile(source));
  }

  const featureFiles = {};
  const directFeatureFiles = [
    'spec.md',
    'qa-plan.md',
    SPEC_REVIEW_CHECKLIST_FILE,
    SPEC_REVIEW_SKELETON_FILE,
    ASSERTION_SLICES_FILE,
    SYMBOL_INDEX_FILE,
  ];
  for (const relative of directFeatureFiles) {
    const source = path.join(feature, relative);
    if (!await fileExists(source)) continue;
    const dest = snapshotPath(path.join(snapshotAbs, 'feature'), relative);
    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(source, dest);
    featureFiles[relative] = sha256(await readFile(source));
  }
  for (const subDir of ['scripts', 'screenshots']) {
    const absDir = path.join(feature, subDir);
    const entries = await readdir(absDir, { recursive: true }).catch(() => []);
    for (const entry of [...entries].sort()) {
      const source = path.join(absDir, entry);
      if (!await fileExists(source)) continue;
      const rel = path.posix.join(subDir, entry.split(path.sep).join('/'));
      const dest = snapshotPath(path.join(snapshotAbs, 'feature'), rel);
      await mkdir(path.dirname(dest), { recursive: true });
      await copyFile(source, dest);
      featureFiles[rel] = sha256(await readFile(source));
    }
  }

  const manifestData = {
    schemaVersion: 1,
    round,
    createdAt: new Date().toISOString(),
    treeDigest,
    qaArtifactsDigest,
    specSha256: await hashFileOrNull(feature, 'spec.md'),
    files,
    featureFiles,
  };
  const manifestRel = path.posix.join(snapshotDirRel, 'manifest.json');
  const serialized = `${JSON.stringify(manifestData, null, 2)}\n`;
  await writeFile(path.join(feature, manifestRel), serialized);
  return { snapshotDirRel, manifestRel, manifestData, snapshotHash: sha256(serialized) };
}

const COMMON_SYMBOL_STOPWORDS = new Set([
  'data', 'item', 'list', 'type', 'name', 'value', 'state', 'props', 'args', 'opts', 'config',
  'result', 'error', 'index', 'main', 'test', 'spec', 'mock', 'init', 'setup', 'reset',
  'handle', 'handler', 'render', 'update', 'create', 'delete', 'remove', 'fetch', 'load', 'save',
  'parse', 'format', 'check', 'verify', 'default', 'export', 'import', 'return', 'const',
  'function', 'class', 'async', 'await', 'true', 'false', 'null', 'undefined',
]);

function normalizeLeafTitleForSlice(text) {
  return String(text ?? '').replace(/[`'"‘’“”]/g, '').replace(/\s+/g, ' ').trim();
}

function parsePlanExecutionMeta(planText) {
  const byRowId = new Map();
  const body = stripDeliverySection(planText ?? '');
  for (const cells of markdownTableRows(body, /^## 执行记录\s*$/, ['用例'])) {
    if (cells.length < 5) continue;
    const rowId = `${cells[0]}-${cells[1]}`;
    const images = [...String(cells[3] ?? '').matchAll(/`([^`]+)`/g)]
      .map((m) => m[1].trim())
      .filter((rel) => /\.(?:png|jpe?g|webp|gif)$/i.test(rel));
    const bindMatch = String(cells[4] ?? '').trim().match(/^`([^`]+)`\s*›\s*(.+)$/);
    byRowId.set(rowId, {
      images,
      bindingFile: bindMatch ? bindMatch[1].trim() : null,
      bindingTitle: bindMatch ? bindMatch[2].trim() : null,
    });
  }
  return byRowId;
}

function findBraceParenBlockRange(lines, startIdx) {
  let depth = 0;
  let seenOpen = false;
  let quote = null;
  let escaped = false;
  for (let lineIdx = startIdx; lineIdx < lines.length; lineIdx += 1) {
    const line = lines[lineIdx];
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      const next = line[i + 1] ?? '';
      if (quote) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === '/' && next === '/') break;
      if (ch === "'" || ch === '"' || ch === '`') {
        quote = ch;
        continue;
      }
      if (ch === '(' || ch === '{') {
        depth += 1;
        seenOpen = true;
      } else if (ch === ')' || ch === '}') {
        depth -= 1;
        if (seenOpen && depth <= 0) {
          return { start: startIdx + 1, end: lineIdx + 1 };
        }
      }
    }
  }
  return { start: startIdx + 1, end: lines.length };
}

function extractUnitLeafSlice(lines, bindingTitles) {
  const ranges = [];
  for (const rawTitle of bindingTitles) {
    const target = normalizeLeafTitleForSlice(rawTitle);
    if (!target) continue;
    let startIdx = lines.findIndex(
      (line) => /\b(?:it|test|describe)\s*(?:\.[A-Za-z]+)?\s*\(/.test(line) && normalizeLeafTitleForSlice(line).includes(target),
    );
    if (startIdx < 0) {
      startIdx = lines.findIndex((line) => normalizeLeafTitleForSlice(line).includes(target));
    }
    if (startIdx >= 0) {
      ranges.push(findBraceParenBlockRange(lines, startIdx));
    }
  }
  if (!ranges.length) {
    const total = lines.length;
    const end = Math.min(total, SLICE_MAX_LINES);
    return {
      start: 1,
      end,
      totalLines: total,
      truncated: total > SLICE_MAX_LINES,
      fallback: true,
      excerpt: lines.slice(0, end),
    };
  }
  ranges.sort((a, b) => a.start - b.start);
  const first = ranges[0];
  const fullLen = first.end - first.start + 1;
  const truncated = fullLen > SLICE_MAX_LINES;
  const clippedEnd = truncated ? first.start + SLICE_MAX_LINES - 1 : first.end;
  return {
    start: first.start,
    end: clippedEnd,
    totalLines: fullLen,
    truncated,
    fallback: false,
    excerpt: lines.slice(first.start - 1, clippedEnd),
  };
}

function extractScriptMarkerSlices(lines, rowIds) {
  const tags = rowIds.map((id) => `[${id}]`);
  const windows = [];
  lines.forEach((line, index) => {
    if (tags.some((tag) => line.includes(tag))) {
      windows.push({
        start: Math.max(1, index + 1 - 20),
        end: Math.min(lines.length, index + 1 + 20),
      });
    }
  });
  if (!windows.length) {
    const total = lines.length;
    const end = Math.min(total, SLICE_MAX_LINES);
    return [{
      start: 1,
      end,
      totalLines: total,
      truncated: total > SLICE_MAX_LINES,
      excerpt: lines.slice(0, end),
    }];
  }
  // 合并重叠区间后截取总计不超过 SLICE_MAX_LINES 行
  const merged = [];
  for (const win of windows.sort((a, b) => a.start - b.start)) {
    const prev = merged.at(-1);
    if (prev && win.start <= prev.end + 1) prev.end = Math.max(prev.end, win.end);
    else merged.push({ ...win });
  }
  let remaining = SLICE_MAX_LINES;
  const output = [];
  for (const seg of merged) {
    if (remaining <= 0) break;
    const len = seg.end - seg.start + 1;
    const take = Math.min(len, remaining);
    const truncated = len > take;
    const end = seg.start + take - 1;
    output.push({
      start: seg.start,
      end,
      totalLines: len,
      truncated,
      excerpt: lines.slice(seg.start - 1, end),
    });
    remaining -= take;
  }
  return output;
}

/** 确定性生成 _qa/review-context/assertion-slices.md：仅覆盖 required 未继承单元 */
async function buildAssertionSlices({ root, feature, checklist, planText }) {
  const lines = [
    '# 断言切片上下文数据包（assertion-slices）',
    '',
    '由 `review-package collect` 确定性生成；仅包含本轮待核实（`required` 且未继承）单元的冻结断言、源码切片与截图机器元数据。',
    '',
  ];
  if (!checklist) {
    lines.push('- 本特性未启用 Spec 审查清单（无 `_qa/spec-review-checklist.json`），请直接参考 diff 与 `qa-plan.md`。', '');
    await mkdir(path.join(feature, CONTEXT_BUNDLE_DIR), { recursive: true });
    await writeFile(path.join(feature, ASSERTION_SLICES_FILE), lines.join('\n'));
    return ASSERTION_SLICES_FILE;
  }

  const rowMap = new Map((checklist.rows ?? []).map((row) => [row.id, row]));
  const units = Array.isArray(checklist.reviewUnits) && checklist.reviewUnits.length
    ? checklist.reviewUnits.filter((unit) => unit.verificationStatus === 'required')
    : (checklist.rows ?? [])
        .filter((row) => row.required !== false)
        .map((row) => ({
          unitId: `${row.seam}:${row.sourceCandidates[0] ?? row.id}`,
          rowIds: [row.id],
          sourceCandidates: row.sourceCandidates ?? [],
          riskReason: '必审断言',
        }));

  if (!units.length) {
    lines.push('- 本轮所有必审单元均已安全继承或免逐行核对（无待重审的 `required` 单元）。', '');
    await mkdir(path.join(feature, CONTEXT_BUNDLE_DIR), { recursive: true });
    await writeFile(path.join(feature, ASSERTION_SLICES_FILE), lines.join('\n'));
    return ASSERTION_SLICES_FILE;
  }

  const execMeta = parsePlanExecutionMeta(planText);
  const fileCache = new Map();
  const readLines = async (baseDir, relPath) => {
    const abs = path.resolve(baseDir, relPath);
    if (!fileCache.has(abs)) {
      const content = await readFile(abs, 'utf8').catch(() => null);
      fileCache.set(abs, content === null ? null : content.split(/\r?\n/));
    }
    return fileCache.get(abs);
  };

  for (const unit of units) {
    const unitRows = (unit.rowIds ?? []).map((id) => rowMap.get(id)).filter(Boolean);
    const firstRow = unitRows[0];
    lines.push(`## 单元 \`${unit.unitId}\`（${unit.riskReason ?? '必审'}）`, '');
    lines.push('### 冻结断言与实测', '');
    for (const row of unitRows) {
      lines.push(`- **${row.id}** [${row.status} | seam=${row.seam}]：${row.assertion}`);
      if (row.actual) lines.push(`  - 实测/绑定：${row.actual}`);
    }
    lines.push('');

    const isScripted = unitRows.some((r) => r.seam === 'browser' || r.seam === 'api');
    const isStatic = unitRows.every((r) => r.seam === 'static');
    const candidates = unit.sourceCandidates?.length
      ? unit.sourceCandidates
      : [...new Set(unitRows.flatMap((r) => r.sourceCandidates ?? []))];

    if (!isStatic && candidates.length) {
      lines.push('### 源码切片', '');
      for (const relPath of candidates) {
        const baseDir = isScripted ? feature : root;
        const sourceLines = await readLines(baseDir, relPath);
        if (!sourceLines) {
          lines.push(`- 代码切片：\`${relPath}\`（无法读取文件）`, '');
          continue;
        }
        if (isScripted) {
          const segs = extractScriptMarkerSlices(sourceLines, unit.rowIds ?? []);
          for (const seg of segs) {
            const note = seg.truncated ? `（已截断，原文共 ${seg.totalLines} 行，单切片上限 ${SLICE_MAX_LINES} 行）` : '';
            lines.push(`- 代码切片：\`${relPath}:${seg.start}-${seg.end}\`${note}`, '```js', ...seg.excerpt, '```', '');
          }
        } else {
          const titles = (unit.rowIds ?? []).map((id) => execMeta.get(id)?.bindingTitle).filter(Boolean);
          const slice = extractUnitLeafSlice(sourceLines, titles);
          const notes = [];
          if (slice.truncated) notes.push(`已截断，原文共 ${slice.totalLines} 行，单切片上限 ${SLICE_MAX_LINES} 行`);
          if (slice.fallback) notes.push('未精确定位到叶子标题，展示文件前部');
          const suffix = notes.length ? `（${notes.join('；')}）` : '';
          lines.push(`- 代码切片：\`${relPath}:${slice.start}-${slice.end}\`${suffix}`, '```js', ...slice.excerpt, '```', '');
        }
      }
    } else if (firstRow?.seam === 'static') {
      lines.push('- 静态命令单元无测试源码切片，请核对对应 `evidence/*.log` 命令输出。', '');
    }

    const imagePaths = [...new Set((unit.rowIds ?? []).flatMap((id) => execMeta.get(id)?.images ?? []))];
    if (imagePaths.length) {
      lines.push('### 截图机器元数据', '', '| 截图路径 | 尺寸 | 空白判定 | 亮度方差 | SHA-256（前12位） |', '| --- | --- | --- | --- | --- |');
      for (const imgRel of imagePaths) {
        const meta = checklist.screenshots?.[imgRel];
        if (!meta) {
          lines.push(`| \`${imgRel}\` | 未知 | 未知 | 未知 | 未知 |`);
        } else {
          const dims = meta.width && meta.height ? `${meta.width}×${meta.height}` : meta.format ?? '未知';
          const blankText = meta.blank ? '空白（FAIL）' : '非空白';
          const varianceText = typeof meta.variance === 'number' ? String(Number(meta.variance.toFixed(2))) : '未知';
          const hashText = meta.sha256 ? `\`${meta.sha256.slice(0, 12)}\`` : '未知';
          lines.push(`| \`${imgRel}\` | ${dims} | ${blankText} | ${varianceText} | ${hashText} |`);
        }
      }
      lines.push('');
    }
  }

  await mkdir(path.join(feature, CONTEXT_BUNDLE_DIR), { recursive: true });
  await writeFile(path.join(feature, ASSERTION_SLICES_FILE), lines.join('\n'));
  return ASSERTION_SLICES_FILE;
}

function isTestCodePath(relPath) {
  return /(?:^|\/)__tests__\/|\.(?:test|spec)\.[A-Za-z0-9]+$/i.test(relPath);
}

function extractCandidateSymbolsFromDiff(root, diffText) {
  const symbols = new Map();
  let currentRel = null;
  for (const rawLine of String(diffText ?? '').split(/\r?\n/)) {
    if (rawLine.startsWith('+++ ')) {
      const target = stripDiffPathPrefixes(rawLine.slice(4), [root]);
      if (!target) {
        currentRel = null;
        continue;
      }
      const validSource = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/i.test(target)
        && !target.startsWith('.scratch/')
        && !isTestCodePath(target);
      currentRel = validSource ? target : null;
      continue;
    }
    if (!currentRel || !rawLine.startsWith('+') || rawLine.startsWith('+++')) continue;
    const added = rawLine.slice(1);
    const decl = added.match(/^\s*(?:export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|enum|interface|type)\s+|(?:async\s+)?function\*?\s+|class\s+)([A-Za-z_$][A-Za-z0-9_$]*)/);
    if (!decl) continue;
    const sym = decl[1];
    if (sym.length < 4 || COMMON_SYMBOL_STOPWORDS.has(sym.toLowerCase())) continue;
    if (!symbols.has(sym)) symbols.set(sym, currentRel);
    if (symbols.size >= 30) break;
  }
  return symbols;
}

/** 确定性生成 _qa/review-context/symbol-index.md：基于 git grep 的高信噪比词法引用索引 */
async function buildSymbolIndex({ root, feature, diffText }) {
  const headerLines = [
    '# 符号引用索引（symbol-index）',
    '',
    '> 注意：本文件由 `git grep -w -F` 生成，属词法引用索引（非 AST 类型解析），用于辅助审查者快速定位生产与测试命中及发现孤立符号线索。',
    '',
  ];
  const symbols = extractCandidateSymbolsFromDiff(root, diffText);
  const blocks = [];

  for (const [symbol, originFile] of symbols.entries()) {
    const res = git(root, ['grep', '-n', '-w', '-F', '--', symbol], [0, 1]);
    const prodHits = [];
    const testHits = [];
    for (const line of res.stdout.split(/\r?\n/)) {
      if (!line) continue;
      const firstColon = line.indexOf(':');
      const secondColon = firstColon > 0 ? line.indexOf(':', firstColon + 1) : -1;
      if (secondColon < 0) continue;
      const filePath = line.slice(0, firstColon);
      const lineNumber = line.slice(firstColon + 1, secondColon);
      if (
        filePath.startsWith('.scratch/')
        || filePath.startsWith('node_modules/')
        || filePath === 'pnpm-lock.yaml'
      ) continue;
      const loc = `${filePath}:${lineNumber}`;
      if (isTestCodePath(filePath)) testHits.push(loc);
      else prodHits.push(loc);
    }
    const blockLines = [
      `## \`${symbol}\`（改动来源：\`${originFile}\`）`,
      `- 生产代码命中：${prodHits.length} 处${prodHits.length ? `（${prodHits.slice(0, 5).map((l) => `\`${l}\``).join('、')}${prodHits.length > 5 ? ' 等' : ''}）` : '（无其他生产引用）'}`,
      `- 测试代码命中：${testHits.length} 处${testHits.length ? `（${testHits.slice(0, 5).map((l) => `\`${l}\``).join('、')}${testHits.length > 5 ? ' 等' : ''}）` : '（无测试命中）'}`,
      '',
    ];
    blocks.push(blockLines.join('\n'));
  }

  let output = headerLines.join('\n');
  if (!blocks.length) {
    output += '- 本轮改动范围未提取到需检索的新增/修改导出生产符号。\n';
  } else {
    const reserveNoticeBytes = 128;
    for (let i = 0; i < blocks.length; i += 1) {
      const candidate = `${output}${blocks[i]}`;
      if (Buffer.byteLength(candidate, 'utf8') > SYMBOL_INDEX_MAX_BYTES - reserveNoticeBytes) {
        output += `\n> [已达 16KB 符号索引上限，剩余 ${blocks.length - i} 个符号已截断]\n`;
        break;
      }
      output = candidate;
    }
  }

  await mkdir(path.join(feature, CONTEXT_BUNDLE_DIR), { recursive: true });
  await writeFile(path.join(feature, SYMBOL_INDEX_FILE), output);
  return SYMBOL_INDEX_FILE;
}

/** 比对当前特性目录的验证产物（scripts/、screenshots/ 及剔除日志名的 qa-plan 语义）是否相对上一轮快照发生变化 */
export async function inspectVerifyArtifactsChanged(feature, prevSnapRootDir) {
  if (!prevSnapRootDir) return true;
  const prevFeatureDir = path.join(prevSnapRootDir, 'feature');
  const prevPlanText = await readFile(path.join(prevFeatureDir, 'qa-plan.md'), 'utf8').catch(() => '');
  const currPlanText = await readFile(path.join(feature, 'qa-plan.md'), 'utf8').catch(() => '');
  if (extractPlanVerifySignature(prevPlanText) !== extractPlanVerifySignature(currPlanText)) {
    return true;
  }
  const dirHashes = async (baseDir) => {
    const map = new Map();
    for (const subDir of ['scripts', 'screenshots']) {
      const absDir = path.join(baseDir, subDir);
      const entries = await readdir(absDir, { recursive: true }).catch(() => []);
      for (const entry of [...entries].sort()) {
        const full = path.join(absDir, entry);
        if (!await fileExists(full)) continue;
        const rel = path.posix.join(subDir, entry.split(path.sep).join('/'));
        map.set(rel, sha256(await readFile(full)));
      }
    }
    return map;
  };
  const [prevMap, currMap] = await Promise.all([dirHashes(prevFeatureDir), dirHashes(feature)]);
  if (prevMap.size !== currMap.size) return true;
  for (const [rel, digest] of currMap.entries()) {
    if (prevMap.get(rel) !== digest) return true;
  }
  return false;
}

/** 从历史记录与分流表计算指定目标轮次需要执行的审查轴（r2+ 精确单轴/双轴路由，供 collect 与 review 共用） */
export async function computeRequiredAxesForFeature({
  root,
  feature,
  roundNum,
  prevSnapRootDir = null,
  deltaChangedFiles = [],
  triage = null,
  historical = null,
}) {
  if (roundNum <= 1 || !prevSnapRootDir) {
    return { requiredAxes: ['code', 'verify'], pendingCodeIds: [], pendingVerifyIds: [], hasCodeDelta: true, hasVerifyDelta: true };
  }
  const hist = historical ?? await scanHistoricalFindingIds(feature, { upToRound: roundNum });
  const triageText = triage ? null : await readFile(path.join(feature, 'review-report.md'), 'utf8').catch(() => '');
  const parsedTriage = triage ?? (triageText ? parseTriageTable(triageText) : null);
  const rowById = new Map((parsedTriage?.rows ?? []).map((row) => [row.id, row]));

  const pendingCodeIds = [];
  const pendingVerifyIds = [];
  for (const record of hist.records.values()) {
    if (record.firstRound >= roundNum) continue;
    const row = rowById.get(record.id);
    // 已被历史更高轮（< roundNum）确认已修/改档成立且当前不再标为待复审的条目不再触发复审
    const settledBefore = record.occurrences.some(
      (occ) => occ.round > record.firstRound && occ.round < roundNum && /(?:^|\s|\])(?:已修|改档成立)\b/.test(occ.line),
    );
    if (settledBefore && (!row || /^(?:已修|改档成立|转专项|驳回)$/.test(row.final))) continue;
    const needsCheck = !row
      || row.tier === '本次修'
      || row.final === '改档不成立'
      || !row.reviewRound
      || row.reviewRound === '—'
      || row.reviewRound === `r${roundNum}`;
    if (!needsCheck) continue;
    const axis = axisOfFinding(record.id);
    if (axis === 'code') pendingCodeIds.push(record.id);
    else if (axis === 'verify') pendingVerifyIds.push(record.id);
  }

  const prevSnapManifest = await readFile(path.join(prevSnapRootDir, 'manifest.json'), 'utf8').then(JSON.parse, () => null);
  const currSpecHash = await hashFileOrNull(feature, 'spec.md');
  const specChanged = Boolean(prevSnapManifest?.specSha256 && currSpecHash && prevSnapManifest.specSha256 !== currSpecHash);
  const hasCodeDelta = deltaChangedFiles.some((rel) => !isTestCodePath(rel)) || specChanged;
  const hasVerifyDelta = deltaChangedFiles.some((rel) => isTestCodePath(rel))
    || await inspectVerifyArtifactsChanged(feature, prevSnapRootDir);

  return {
    requiredAxes: computeRequiredAxesFromFacts({
      roundNum,
      pendingCodeIds,
      pendingVerifyIds,
      hasCodeDelta,
      hasVerifyDelta,
    }),
    pendingCodeIds,
    pendingVerifyIds,
    hasCodeDelta,
    hasVerifyDelta,
  };
}

/** r2+ collect 打包前校验 v3 结构化分流表：拦截未填修复证据的「本次修」或缺少理由依据的「转专项/驳回」 */
async function validatePreviousTriageForCollect(feature, roundNum, historical) {
  if (roundNum <= 1) return;
  const entries = await readdir(path.join(feature, REVIEW_DIR)).catch(() => []);
  const hasV3Files = entries.some((name) => /^r\d+-(?:code|verify)\.md$/.test(name));
  const hasCVIds = [...historical.records.keys()].some((id) => /^[CV]\d+$/.test(id));
  const reportText = await readFile(path.join(feature, 'review-report.md'), 'utf8').catch(() => null);
  const triage = reportText ? parseTriageTable(reportText) : null;
  if (!hasV3Files && !hasCVIds && !triage?.structured) return;

  const priorCVIds = [...historical.records.keys()].filter((id) => /^[CV]\d+$/.test(id));
  if (priorCVIds.length && (!triage || !triage.rows.length)) {
    throw typedError(
      'INCOMPLETE_TRIAGE',
      `上一轮存在阻断发现（${priorCVIds.join('、')}），但缺少有效的 ## 三档分流 表；请先完成全部「本次修」修复与分流填报再 collect`,
    );
  }
  if (!triage) return;

  const presentIds = new Set(triage.rows.map((r) => r.id));
  const missingFromTable = priorCVIds.filter((id) => !presentIds.has(id));
  if (missingFromTable.length) {
    throw typedError(
      'INCOMPLETE_TRIAGE',
      `## 三档分流 缺少历史阻断编号：${missingFromTable.join('、')}；请补齐处理结论后再 collect`,
    );
  }

  const problems = [];
  for (const row of triage.rows) {
    if (!['本次修', '转专项', '驳回'].includes(row.tier)) {
      problems.push(`${row.id || '未知'}（档位“${row.tier || '空'}”无效）`);
      continue;
    }
    if (row.tier === '本次修') {
      if (!row.final || ['—', '待修', '未修', '修错', '改档不成立'].includes(row.final)) {
        problems.push(`${row.id}（档位为本次修，但当前状态仍为“${row.final || '空'}”）`);
        continue;
      }
      const ev = String(row.evidence ?? '').trim();
      if (/^静态[：:]\s*\S+/.test(ev)) continue;
      const paths = [...ev.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim()).filter(Boolean);
      if (!paths.length) {
        problems.push(`${row.id}（本次修已标“${row.final}”，但缺少有效验证证据路径或「静态：<理由>」）`);
        continue;
      }
      for (const ref of paths) {
        const normalized = path.posix.normalize(ref.replaceAll('\\', '/'));
        if (!/^(?:evidence|screenshots)\//.test(normalized) || normalized.startsWith('..')) {
          problems.push(`${row.id}（验证证据越出 evidence/ 或 screenshots/：${ref}）`);
          break;
        }
        const abs = path.join(feature, normalized);
        const info = await pathInfo(abs);
        if (!info?.isFile() || info.size === 0) {
          problems.push(`${row.id}（验证证据不存在或为空：${normalized}）`);
          break;
        }
        if (normalized.endsWith('.log')) {
          const parsed = parseRunLog(await readFile(abs, 'utf8').catch(() => ''));
          if (!parsed?.complete || parsed.exit !== 0) {
            problems.push(`${row.id}（验证日志无效或退出码非 0：${normalized}）`);
            break;
          }
        }
      }
    } else {
      const reason = String(row.reason ?? '').trim();
      if (!reason || /^[-—无暂无]+$/.test(reason)) {
        problems.push(`${row.id}（${row.tier} 缺少依据与理由说明）`);
      }
    }
  }
  if (problems.length) {
    throw typedError(
      'INCOMPLETE_TRIAGE',
      `r${roundNum} 打包前发现未闭环的分流项，已拒绝送审：\n- ${problems.join('\n- ')}`,
    );
  }
}

/** 构造控制在 3KB 内的结构化审查简报，指向权威产物而非内联冗余正文 */
function buildReviewBrief({ round, treeDigest, manifest, deltaDiffRel, reservedIds }) {
  const lines = [
    '# 本轮审查简报（review-brief）',
    '',
    `- 轮次：${round} | tree：${treeDigest.slice(0, 12)} | 快照：\`${manifest.snapshotDir}\``,
    `- 变更规模：${manifest.changedFiles.length} 个文件（Rename 折叠 ${manifest.renames?.length ?? 0} 个），范围外 ${manifest.outOfScope.length} 个`,
    deltaDiffRel
      ? `- Diff 入口：优先看 \`${deltaDiffRel}\`（相邻快照增量，-U8）；全量基线见 \`${QA_DIR}/review-package.diff\` 按需查证`
      : `- Diff 入口：\`${QA_DIR}/review-package.diff\`（首轮基线，-U8）`,
  ];
  if (Array.isArray(manifest.requiredAxes) && manifest.requiredAxes.length) {
    const skipped = ['code', 'verify'].filter((axis) => !manifest.requiredAxes.includes(axis));
    lines.push(skipped.length
      ? `- 本轮必审轴（requiredAxes）：${manifest.requiredAxes.join('、')}（${skipped.join('、')} 自动沿用上轮已封存结果）`
      : `- 本轮必审轴（requiredAxes）：${manifest.requiredAxes.join('、')}`);
  }
  if (manifest.contextBundle) {
    lines.push(`- 预组装数据包：断言切片 \`${manifest.contextBundle.assertionSlices}\` | 符号引用索引 \`${manifest.contextBundle.symbolIndex}\``);
  }
  if (manifest.specReviewChecklist) {
    lines.push(`- Spec 清单：\`${manifest.specReviewChecklist.path}\`${manifest.specReviewChecklist.skeleton ? `（骨架 \`${manifest.specReviewChecklist.skeleton}\`）` : ''}`);
  }
  if (reservedIds.length) {
    const shown = reservedIds.slice(0, 30).join('、');
    const suffix = reservedIds.length > 30 ? ` 等共 ${reservedIds.length} 条` : '';
    lines.push(`- 历史已占用编号：${shown}${suffix}`);
  }
  lines.push('');
  let text = lines.join('\n');
  while (Buffer.byteLength(text, 'utf8') > BRIEF_MAX_BYTES && lines.length > 4) {
    lines.splice(lines.length - 2, 1);
    text = lines.join('\n');
  }
  return text;
}

async function collectReviewPackage(
  repo,
  argument,
  scopesInput,
  roundInput,
  { skipPreflight = false, allowManualRound = false } = {},
) {
  const { root, feature } = await resolveFeature(repo, argument);
  const round = roundInput ? normalizeRound(roundInput) : await nextReviewRound(feature);
  const roundNum = Number(round.slice(1));
  if (roundNum > MAX_AUTO_REVIEW_ROUND && !allowManualRound) {
    throw typedError(
      'WAITING_HUMAN',
      `当前推导出或请求的轮次为 ${round}，已超过自动复审上限（r1 首审 + r2 增量复审，上限 ${MAX_AUTO_REVIEW_ROUND} 轮）；已停止自动循环，等待人工裁决。若人工明确授权追加轮次，请传 --allow-manual-round。`,
    );
  }
  const scope = await readScope(feature);
  if (scope.version !== 2) throw new Error('collect 需要 version 2 基线，请用当前版本 init 重新建立');
  if (skipPreflight) {
    console.log('[qa-preflight] 已通过 --skip-preflight 跳过静态预检（应急模式，请人工确认）。');
  } else {
    const preflight = await runPreflight(root, feature);
    if (preflight.warns.length || !preflight.ok) {
      console.log(formatPreflightReport(preflight));
    }
    if (!preflight.ok) {
      throw new Error('PREFLIGHT_FAILED：静态预检命中 ERROR，collect 已阻断；请先修复或按需传入 --skip-preflight 应急跳过。');
    }
  }
  // 可封存性 2 秒只读预检始终运行，避免打包出旧验收或必然在 seal 失败的审查包
  await checkSealability(root, feature, scope);

  const snapshotRoot = path.join(feature, QA_DIR, 'prechange', 'files');
  const beforeFiles = await snapshotFiles(snapshotRoot);
  const skipped = new Map((scope.skipped ?? []).map((item) => [item.path, item]));
  const narrowed = [...new Set([...beforeFiles, ...skipped.keys()])]
    .filter((relative) => !inScope(relative, scope.scopes));
  if (narrowed.length) {
    throw new Error(`SCOPE_NARROWED：审查范围被收窄：${narrowed.join(', ')}；不要修改 ${QA_DIR}/scope.json；扩大范围请用 add`);
  }

  const expectedScopes = normalizeScopes(scope.scopes);
  const requestedScopes = scopesInput.filter((item) => item !== '--');
  if (requestedScopes.length && normalizeScopes(requestedScopes).join('\n') !== expectedScopes.join('\n')) {
    throw new Error('SCOPE_MISMATCH：审查范围不得在执行中静默扩大');
  }

  git(root, ['cat-file', '-e', `${scope.base}^{commit}`]);
  if (git(root, ['merge-base', 'HEAD', scope.base]).stdout.trim() !== scope.base) {
    throw new Error('BASE_NOT_ANCESTOR：review-base 已不是当前 HEAD 的祖先');
  }

  const currentFiles = listFiles(root, expectedScopes);
  const allFiles = [...new Set([...beforeFiles, ...currentFiles, ...skipped.keys()])].sort();
  const unreviewed = [];
  const comparableBefore = [];
  const comparableCurrent = [];

  for (const relative of allFiles) {
    const before = snapshotPath(snapshotRoot, relative);
    const currentInfo = await pathInfo(path.join(root, relative));
    const currentReason = currentInfo ? await skippedReason(root, relative) : null;
    const skippedItem = skipped.get(relative);
    if (currentReason || skippedItem) {
      const beforeHash = skippedItem && Object.prototype.hasOwnProperty.call(skippedItem, 'sha256')
        ? skippedItem.sha256
        : UNKNOWN_HASH;
      const currentHash = currentInfo && (currentInfo.isFile() || currentInfo.isSymbolicLink())
        ? await hashFile(root, relative)
        : null;
      if (beforeHash !== UNKNOWN_HASH && beforeHash === currentHash) continue;
      unreviewed.push({
        path: relative,
        reason: currentReason ?? skippedItem?.reason ?? '无法比较的文件',
      });
      continue;
    }

    if (await fileExists(before)) comparableBefore.push(relative);
    if (currentInfo?.isFile()) comparableCurrent.push(relative);
  }

  const diffResult = await buildTreeDiff({
    repo: root,
    leftDir: snapshotRoot,
    leftFiles: comparableBefore,
    rightDir: root,
    rightFiles: comparableCurrent,
  });
  const changedFiles = diffResult.changedFiles;
  const patches = diffResult.patches;
  const renames = diffResult.renames;

  const outOfScope = await collectOutOfScope(root, scope, expectedScopes);
  const fromBase = scope.fromBase ?? [];
  const preexisting = (scope.dirtyAtInit?.inScope ?? []).filter((relative) => !inScope(relative, fromBase));
  const treeDigest = await computeTreeDigest(root, expectedScopes);
  const qaArtifactsDigest = await computeQaArtifactsDigest(feature);
  const manifestPath = path.join(feature, QA_DIR, 'review-package.json');
  const previous = await readFile(manifestPath, 'utf8').then(JSON.parse, () => null);
  // 双指纹（代码 tree 与 QA 产物摘要）均未变时沿用首次打包时间，重复 collect 不会让已有原文过期
  const packagedAt = previous?.treeDigest === treeDigest
    && previous?.qaArtifactsDigest === qaArtifactsDigest
    && typeof previous.packagedAt === 'string'
    ? previous.packagedAt
    : new Date().toISOString();
  // 白名单内被开工后的提交改过的文件，diff 里可能混有他人改动，在包头标注供审查者识别
  const committedInScope = git(root, ['diff', '--name-only', '-z', scope.base, 'HEAD']).stdout
    .split('\0')
    .filter((relative) => relative && changedFiles.includes(relative));
  const header = committedInScope.length
    ? `# 以下文件含开工后的提交（来源见 git log ${scope.base.slice(0, 7)}..HEAD），其中的改动可能不属于本任务：${committedInScope.join('、')}\n`
    : '';
  await mkdir(path.join(feature, QA_DIR), { recursive: true });
  const diffText = header + patches.join('\n');
  await writeFile(path.join(feature, QA_DIR, 'review-package.diff'), diffText);

  // 若存在上一轮快照且轮次 >= 2，先行校验漏修分流并计算相邻快照 delta.diff 与 requiredAxes
  const historical = await scanHistoricalFindingIds(feature, { upToRound: roundNum });
  await validatePreviousTriageForCollect(feature, roundNum, historical);

  let deltaDiffRel = null;
  let deltaDiffText = '';
  let deltaChangedFiles = [];
  let prevSnapRootDir = null;
  if (roundNum > 1) {
    for (let prevRound = roundNum - 1; prevRound >= 1; prevRound -= 1) {
      const candidate = path.join(feature, QA_DIR, ROUND_SNAPSHOTS_DIR, `r${prevRound}`, 'repo');
      if ((await pathInfo(candidate))?.isDirectory()) {
        prevSnapRootDir = path.join(feature, QA_DIR, ROUND_SNAPSHOTS_DIR, `r${prevRound}`);
        const prevSnapFiles = (await snapshotFiles(candidate)).filter((rel) => inScope(rel, expectedScopes));
        const deltaResult = await buildTreeDiff({
          repo: root,
          leftDir: candidate,
          leftFiles: prevSnapFiles,
          rightDir: root,
          rightFiles: comparableCurrent,
        });
        deltaDiffRel = `${QA_DIR}/review-package-delta.diff`;
        deltaDiffText = deltaResult.patches.join('\n');
        deltaChangedFiles = deltaResult.changedFiles;
        await writeFile(path.join(feature, deltaDiffRel), deltaDiffText);
        break;
      }
    }
  }

  const planText = await readFile(path.join(feature, 'qa-plan.md'), 'utf8').catch(() => '');
  const checklistRaw = await readFile(path.join(feature, SPEC_REVIEW_CHECKLIST_FILE), 'utf8').catch(() => null);
  let parsedChecklist = null;
  if (checklistRaw) {
    try {
      parsedChecklist = parseSpecReviewChecklist(checklistRaw);
    } catch {
      parsedChecklist = null;
    }
  }

  // 在生成当轮不可变快照前构建两件套上下文数据包，使其哈希自动锁定进快照 manifest
  const assertionSlicesRel = await buildAssertionSlices({ root, feature, checklist: parsedChecklist, planText });
  const symbolIndexRel = await buildSymbolIndex({
    root,
    feature,
    diffText: deltaDiffText || diffText,
  });

  // 生成当轮不可变快照（覆盖代码与两件套数据包）
  const snapshot = await createRoundSnapshot({
    root,
    feature,
    round,
    expectedScopes,
    treeDigest,
    qaArtifactsDigest,
  });

  const axesPlan = await computeRequiredAxesForFeature({
    root,
    feature,
    roundNum,
    prevSnapRootDir,
    deltaChangedFiles,
    historical,
  });
  const units = parsedChecklist?.reviewUnits ?? [];
  const inheritedUnits = units.filter((unit) => unit.verificationStatus === 'inherited').length;
  const reviewUnits = { total: units.length, inherited: inheritedUnits, verified: inheritedUnits };
  const nonce = randomUUID();
  const dispatchedAt = new Date().toISOString();
  const previousCompleted = Object.values(previous?.axes ?? {})
    .map((item) => Date.parse(item?.completedAt ?? ''))
    .filter(Number.isFinite);
  const repairAndWaitMs = previous?.round === round && Number.isInteger(previous.repairAndWaitMs)
    ? previous.repairAndWaitMs
    : previousCompleted.length
      ? Math.max(0, Date.parse(packagedAt) - Math.max(...previousCompleted))
      : 0;
  const manifest = {
    version: 2,
    base: scope.base,
    scope: expectedScopes,
    fromBase,
    changedFiles,
    renames,
    unreviewed,
    outOfScope,
    preexisting,
    treeDigest,
    qaArtifactsDigest,
    packagedAt,
    package: `${QA_DIR}/review-package.diff`,
    ...(deltaDiffRel ? { deltaPackage: deltaDiffRel } : {}),
    requiredAxes: axesPlan.requiredAxes,
    contextBundle: {
      assertionSlices: assertionSlicesRel,
      symbolIndex: symbolIndexRel,
    },
    snapshotDir: snapshot.snapshotDirRel,
    snapshotManifest: snapshot.manifestRel,
    nonce,
    round,
    snapshotHash: snapshot.snapshotHash,
    dispatchedAt,
    diffBytes: Buffer.byteLength(diffText),
    reviewUnits,
    repairAndWaitMs,
    terminalState: 'collected',
    errorClass: null,
    axes: {},
  };
  const coverageMatch = planText.match(/^QA Review Coverage:\s*(1|2)\s*$/m);
  if (coverageMatch) {
    const coverageVersion = Number(coverageMatch[1]);
    if (!await fileExists(path.join(feature, SPEC_REVIEW_CHECKLIST_FILE))) {
      throw new Error(`MISSING_SPEC_REVIEW_CHECKLIST：计划声明 QA Review Coverage: ${coverageVersion}，但缺少 ${SPEC_REVIEW_CHECKLIST_FILE}；请先经 qa-check acceptance 生成`);
    }
    manifest.specReviewChecklist = {
      version: coverageVersion,
      path: SPEC_REVIEW_CHECKLIST_FILE,
      ...(coverageVersion === SPEC_REVIEW_CHECKLIST_V2 ? { skeleton: SPEC_REVIEW_SKELETON_FILE } : {}),
    };
  }
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  await writeFile(
    path.join(feature, QA_DIR, 'review-brief.md'),
    buildReviewBrief({ round, treeDigest, manifest, deltaDiffRel, reservedIds: historical.allIds }),
  );
  // 每轮审查发放一次性 challenge；再次 collect 会换 nonce，旧凭据不能用于新轮次
  const challenge = {
    schemaVersion: 1,
    feature: featureRelative(root, feature),
    round,
    nonce,
    treeDigest,
    qaArtifactsDigest,
    packagedAt,
    snapshotDir: snapshot.snapshotDirRel,
    snapshotHash: snapshot.snapshotHash,
    dispatchedAt,
    diffBytes: manifest.diffBytes,
    requiredAxes: axesPlan.requiredAxes,
    reviewUnits,
    repairAndWaitMs,
    axes: {},
    reservedIds: historical.allIds,
    nextIds: historical.nextIds,
  };
  await writeFile(path.join(feature, QA_DIR, CHALLENGE_FILE), `${JSON.stringify(challenge, null, 2)}\n`);

  console.log(`审查包已生成：${changedFiles.length} 个变更文件（Rename 折叠 ${renames.length} 个），${unreviewed.length} 个未审查文件，${outOfScope.length} 个范围外改动，${preexisting.length} 个开工前已有改动；tree ${treeDigest.slice(0, 12)}。`);
  console.log(`审查 challenge 已生成：${round}，nonce ${challenge.nonce}；快照 ${snapshot.snapshotDirRel}；子代理写原文后用 review-package seal 封存。`);
  for (const item of outOfScope) console.log(`范围外改动：${item.path}（${item.reason}）`);
  if (outOfScope.length) {
    console.log(`属于本任务 → add 后重新 collect；不属于本任务（用户或其他进程的改动）→ 在 review-report 的 ## 范围说明 逐个写明来源；不要修改 ${QA_DIR}/scope.json`);
  }
  for (const item of unreviewed) console.log(`未审查文件：${item.path}（${item.reason}）`);
  for (const relative of preexisting) console.log(`开工时范围内已有改动且未 add：${relative}`);
}

/** 根据 review/ 下全部原文自动生成无漏项结构化 7 列三档分流表 */
async function scaffoldReport(repo, argument, args) {
  const { feature } = await resolveFeature(repo, argument);
  let host = 'Claude Code';
  let overwrite = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--overwrite') {
      overwrite = true;
    } else if (arg === '--host') {
      const val = args[i + 1];
      if (!val || val.startsWith('--')) throw new Error('scaffold-report 的 --host 缺少值');
      host = val.trim();
      i += 1;
    } else {
      throw new Error(`scaffold-report 不支持的参数：${arg}`);
    }
  }
  const reportPath = path.join(feature, 'review-report.md');
  if (!overwrite && await fileExists(reportPath)) {
    throw new Error('review-report.md 已存在；如需覆盖请传 --overwrite');
  }
  const historical = await scanHistoricalFindingIds(feature);

  const triageRows = [];
  for (const record of historical.records.values()) {
    const lastOcc = record.occurrences.at(-1);
    const statusMatch = lastOcc.round > record.firstRound
      ? lastOcc.line.match(REREVIEW_STATUS_PATTERN)
      : null;
    const status = statusMatch ? statusMatch[0] : '待修';
    const reviewRound = lastOcc.round > record.firstRound ? `r${lastOcc.round}` : '—';
    triageRows.push(`| ${record.id} | ${record.axis} | r${record.firstRound} | 本次修 | ${status} | ${reviewRound} | |`);
  }
  const lines = [
    `审查方式：宿主=${host}；Code/Verify 双轴独立审查`,
    '',
    '## 三档分流',
    '> 档位合法值：本次修、转专项、驳回',
    '> 状态合法值：待修、已修、未修、修错、改档成立、改档不成立（改档时必须写明理由；「本次修」标「已修」须在「证据与理由」填反引号证据路径或「静态：<理由>」）',
  ];
  if (triageRows.length) {
    lines.push(
      '| 编号 | 轴 | 发现轮 | 档位 | 状态 | 复核轮 | 证据与理由 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      ...triageRows,
    );
  } else {
    lines.push('无发现');
  }
  const hasCode = [...historical.records.keys()].some((id) => id.startsWith('C'));
  const hasVerify = [...historical.records.keys()].some((id) => id.startsWith('V'));
  if (hasCode && hasVerify) {
    lines.push(
      '',
      '## 双轴分歧对照',
      '> 两轴对同一问题结论或前提冲突时，用下表并列呈现两轴依据与待人工裁决问题；无分歧时写「无」',
      '无',
    );
  }
  lines.push('');
  await writeFile(reportPath, lines.join('\n'));
  console.log(`已生成分流骨架：review-report.md（共 ${triageRows.length} 条阻断发现）`);
}

async function printDigest(repo, argument) {
  const { root, feature } = await resolveFeature(repo, argument);
  const scope = await readScope(feature);
  console.log(`tree: ${await computeTreeDigest(root, scope.scopes)}`);
}

/** collect 从参数中取出可选的 --round、--skip-preflight 与 --allow-manual-round；其余参数仍交给范围解析 */
function splitCollectFlags(args) {
  const paths = [];
  let round;
  let skipPreflight = false;
  let allowManualRound = false;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--round') {
      const value = args[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error('collect 的 --round 缺少值');
      round = value;
      index += 1;
    } else if (args[index] === '--skip-preflight') {
      skipPreflight = true;
    } else if (args[index] === '--allow-manual-round') {
      allowManualRound = true;
    } else {
      paths.push(args[index]);
    }
  }
  return { round, skipPreflight, allowManualRound, paths };
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--') args.shift();
  const [command, feature, ...rest] = args;
  const usage = '用法: review-package <init|add|collect|digest|seal|scaffold-report> <feature-dir> [--round r<n>] [--skip-preflight] [--allow-manual-round] [-- <path...>]';
  if (command === '--help' || command === 'help' || !command) {
    console.log(usage);
    return;
  }
  if (!feature || !['init', 'add', 'collect', 'digest', 'seal', 'scaffold-report'].includes(command)) {
    console.error(usage);
    process.exitCode = 1;
    return;
  }

  try {
    const repo = process.cwd();
    if (command === 'init') await initReviewBase(repo, feature, rest);
    else if (command === 'add') await addReviewScopes(repo, feature, rest);
    else if (command === 'collect') {
      const { round, skipPreflight, allowManualRound, paths } = splitCollectFlags(rest);
      await collectReviewPackage(repo, feature, paths, round, { skipPreflight, allowManualRound });
    } else if (command === 'seal') await sealReview(repo, feature, rest);
    else if (command === 'scaffold-report') await scaffoldReport(repo, feature, rest);
    else await printDigest(repo, feature);
  } catch (error) {
    if (command === 'seal') await recordSealFailure(path.resolve(process.cwd(), feature), rest, error).catch(() => {});
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
