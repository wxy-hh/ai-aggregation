import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstat,
  readFile,
  readdir,
  readlink,
  realpath,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import {
  parseFindingDefinitions,
  parseFindingResponses,
  splitMarkdownRow,
  stripDeliverySection,
} from '../qa-spec-review.mjs';

export { stripDeliverySection };

export const MAX_TEXT_SIZE = 512 * 1024;
export const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.gz', '.tar',
  '.woff', '.woff2', '.ttf', '.otf', '.mp3', '.mp4', '.mov', '.avi', '.db', '.sqlite',
]);
export const UNKNOWN_HASH = Symbol('未知哈希');
export const MAX_AUTO_REVIEW_ROUND = 2;
export const ROUND_SNAPSHOTS_DIR = 'round-snapshots';
export const CONTRACT_DOCS = ['GLOSSARY.md', 'CLAUDE.md', 'DESIGN.md'];
export const BRIEF_MAX_BYTES = 2800;
export const SLICE_MAX_LINES = 120;
export const SYMBOL_INDEX_MAX_BYTES = 16 * 1024;
export const FINDING_PREFIXES = ['C', 'V'];
export const SUPPORTED_REVIEW_AXES = new Set(['code', 'verify']);
export const AXIS_FILE_SUFFIX = {
  code: 'code',
  verify: 'verify',
};

export function reviewReportFileName(roundNum, axis) {
  return `r${roundNum}-${AXIS_FILE_SUFFIX[axis]}.md`;
}

export const REVIEWER_EDITABLE_CODES = new Set([
  'REVIEW_RAW_UNNUMBERED',
  'FINDING_CATEGORY_INVALID',
  'FINDING_LOCATION_INVALID',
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
export const CONTEXT_BUNDLE_DIR = path.posix.join(QA_DIR, 'review-context');
export const ASSERTION_SLICES_FILE = path.posix.join(CONTEXT_BUNDLE_DIR, 'assertion-slices.md');
export const SYMBOL_INDEX_FILE = path.posix.join(CONTEXT_BUNDLE_DIR, 'symbol-index.md');
export const VERIFY_MACHINE_FACTS_FILE = path.posix.join(CONTEXT_BUNDLE_DIR, 'verify-machine-facts.md');
export const CODE_PACKET_FILE = path.posix.join(CONTEXT_BUNDLE_DIR, 'code-packet.md');
// 每轮审查的挑战与子代理自写原文的凭据；文件名与 code-review 的落盘约定一致
export const CHALLENGE_FILE = 'review-challenge.json';
export const RECEIPT_SUFFIX = '.source.json';
export const REVIEW_DIR = 'review';

/** 凭据行是生产端（seal）与检查端（qa-check）共用的协议格式 */
export const RECEIPT_LINE_PATTERN = /QA_REVIEW_RECEIPT:\s*`?([^\s`"']+)\|([0-9a-f]{64})\b/;

export function formatReceiptLine(nonce, hash) {
  return `QA_REVIEW_RECEIPT: ${nonce}|${hash}`;
}

export function git(repo, args, allowed = [0], encoding = 'utf8') {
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

export async function repoRoot(repo) {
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

export function normalizeScopes(scopes) {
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

export async function pathInfo(file) {
  try {
    return await lstat(file);
  } catch {
    return null;
  }
}

export async function fileExists(file) {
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

export async function hashFile(repo, relative) {
  const file = path.join(repo, relative);
  const info = await lstat(file);
  if (info.isSymbolicLink()) return sha256(`symlink:${await readlink(file)}`);
  if (!info.isFile()) return null;
  return sha256(await readFile(file));
}

export async function hashFileOrNull(repo, relative) {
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
export function featureRelative(root, feature) {
  return path.relative(root, feature).split(path.sep).join('/');
}

/** 轮次规范化为 r<n>；接受 r1 与 1 两种写法 */
export function normalizeRound(value) {
  const match = String(value ?? '').trim().match(/^(?:r)?(\d+)$/);
  if (!match || Number(match[1]) < 1) throw new Error(`非法轮次：${value}；使用 r1、r2 或 1、2`);
  return `r${Number(match[1])}`;
}

/** 未显式指定轮次时，按 review/ 已有原文的最大轮次推导下一轮 */
export async function nextReviewRound(feature) {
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

export async function readChallenge(feature) {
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
    const seenLines = new Set();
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
      seenLines.add(`${id}:${lineIndex}`);
      if (!records.has(id)) {
        records.set(id, { id, firstRound: file.round, axis: file.axis, firstLine: entry.line, occurrences: [entry] });
      } else {
        records.get(id).occurrences.push(entry);
      }
    }
    // 同步登记已定义编号在后续轮次列表项中的复审回应轨迹（不借此创建新发现或递增 nextIds）
    for (const resp of parseFindingResponses(text)) {
      const { id, line, lineIndex } = resp;
      if (!records.has(id) || seenLines.has(`${id}:${lineIndex}`)) continue;
      seenLines.add(`${id}:${lineIndex}`);
      records.get(id).occurrences.push({
        round: file.round,
        axis: file.axis,
        location: `${file.relative}:${lineIndex + 1}`,
        line,
      });
    }
  }
  const nextIds = Object.fromEntries(FINDING_PREFIXES.map((prefix) => [prefix, `${prefix}${(maxByPrefix[prefix] ?? 0) + 1}`]));
  return {
    allIds: [...records.keys()],
    records,
    nextIds,
  };
}

/** 扫描 < upToRound 历史轮次中已完成有效 seal 封存（.source.json 与原文 SHA-256 一致）的审查轴集合 */
export async function scanCompletedInitialAxes(featureDir, { upToRound = null } = {}) {
  const entries = await readdir(path.join(featureDir, REVIEW_DIR)).catch(() => []);
  const completed = new Set();
  for (const entry of entries) {
    const match = entry.match(/^r(\d+)-(code|verify)\.source\.json$/);
    if (!match) continue;
    const roundNum = Number(match[1]);
    const axis = match[2];
    if (roundNum < 1 || (upToRound !== null && roundNum >= upToRound)) continue;
    const receipt = await readFile(path.join(featureDir, REVIEW_DIR, entry), 'utf8').then(JSON.parse, () => null);
    if (!receipt || receipt.round !== `r${roundNum}` || receipt.axis !== axis) continue;
    if (typeof receipt.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(receipt.sha256)) continue;
    const actualHash = await sha256FileOrNull(path.join(featureDir, REVIEW_DIR, reviewReportFileName(roundNum, axis)));
    if (actualHash && actualHash === receipt.sha256) completed.add(axis);
  }
  return completed;
}

/** 构造带类型前缀的封存或打包错误，供调用方按错因精确分流 */
export function typedError(type, message) {
  return new Error(`${type}：${message}`);
}

export function observabilityErrorClass(error) {
  return String(error?.message ?? error).match(/^([A-Z][A-Z0-9_]+)：/)?.[1] ?? 'SEAL_FAILED';
}

export function computeWallClockMs(dispatchedAt, completedAt) {
  const startMs = Date.parse(dispatchedAt ?? '');
  const endMs = Date.parse(completedAt ?? '');
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return 0;
  return Math.max(0, endMs - startMs);
}

export async function writeAxisMetrics(feature, challenge, manifest, axis, values, reviewUnits = null) {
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

export function snapshotPath(snapshotRoot, relative) {
  const destination = path.join(snapshotRoot, relative);
  const relation = path.relative(snapshotRoot, destination);
  if (!relation || relation === '..' || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation)) {
    throw new Error('快照路径越界');
  }
  return destination;
}

/** 从 Markdown 指定章节抽取表格数据行，排除表头与分隔线 */
export function markdownTableRows(markdown, headingPattern, firstCellExcludes) {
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
