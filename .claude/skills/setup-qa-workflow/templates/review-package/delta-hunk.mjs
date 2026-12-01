/**
 * 相邻快照 unified diff 的旧侧 Hunk 解析与定位核对模块（OPT-8 载体）。
 * 逐行跟踪 `-`/`+` 真实改动行号（不受 `-U8` 未改动上下文影响），实现 FIX_NOT_IN_DELTA 与移位高亮透传。
 */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { normalizeCitationPath, parseFindingDefinitions, parseStructuredFindings } from '../qa-spec-review.mjs';
import { REVIEW_DIR } from './core.mjs';

export const DEFAULT_HUNK_WINDOW = 20;

const RELOC_PATTERN = /移位[：:]\s*`?([^`:\s（(]+):(\d+)`?\s*[（(]([^）)]+)[）)]/;
const RELOC_PREFIX_STRIP_PATTERN = /移位[：:]\s*`?[^`:\s（(]+:\d+`?\s*[（(][^）)]+[）)]\s*[；;，,]?\s*/g;
const SNAPSHOT_PATH_PREFIX = /^(?:.*\/)?_qa\/round-snapshots\/r\d+\/(?:repo|feature)\//;

/**
 * 把审查原文与分流表中的锚点路径归一到 delta.diff 的文件键：仓库文件为仓库相对路径，
 * 特性目录文件为相对特性目录的路径（如 `scripts/tc01.mjs`）。
 * 兼容仓库内绝对路径、`<特性目录>/` 前缀与 `_qa/round-snapshots/r<n>/(repo|feature)/` 快照路径写法。
 */
function normalizeAnchorPath(rawPath, { root = null, featureRel = '' } = {}) {
  let clean = String(rawPath ?? '').trim().replaceAll('\\', '/');
  if (root && path.isAbsolute(clean)) {
    const relative = path.relative(root, clean).split(path.sep).join('/');
    if (relative && relative !== '..' && !relative.startsWith('../')) clean = relative;
  }
  clean = clean.replace(SNAPSHOT_PATH_PREFIX, '');
  return normalizeCitationPath(clean, featureRel);
}

function normalizeDiffRelPath(raw) {
  let clean = String(raw ?? '').trim().replaceAll('\\', '/');
  if (!clean || clean === '/dev/null') return null;
  if (clean.startsWith('a/') || clean.startsWith('b/')) clean = clean.slice(2);
  // 若经由快照绝对目录生成 diff 头，剥离 /round-snapshots/r<n>/(repo|feature)/ 前缀
  const snapMarker = clean.match(/\/_qa\/round-snapshots\/r\d+\/(?:repo|feature)\/(.+)$/);
  if (snapMarker) clean = snapMarker[1];
  clean = path.posix.normalize(clean).replace(/^\.\//, '');
  return clean && clean !== '.' ? clean : null;
}

function appendRangePoint(ranges, lineNum) {
  if (!Number.isInteger(lineNum) || lineNum < 1) return;
  const last = ranges.at(-1);
  if (last && lineNum <= last.end + 1) {
    last.end = Math.max(last.end, lineNum);
  } else {
    ranges.push({ start: lineNum, end: lineNum });
  }
}

/** 从 unified diff 提取每个文件实际 `-`/`+` 改动对应的旧侧与新侧行号区间（排除 `-U8` 纯上下文行） */
export function parseDiffHunksByFile(diffText) {
  const files = new Map();
  let currentPath = null;
  let inHunk = false;
  let oldCursor = 0;
  let newCursor = 0;
  let sawDeleteInRun = false;

  const ensureEntry = (filePath) => {
    if (!files.has(filePath)) files.set(filePath, { oldRanges: [], newRanges: [] });
    return files.get(filePath);
  };

  for (const line of String(diffText ?? '').split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      currentPath = null;
      inHunk = false;
      continue;
    }
    if (line.startsWith('--- ')) {
      inHunk = false;
      const candidate = normalizeDiffRelPath(line.slice(4));
      if (candidate) currentPath = candidate;
      continue;
    }
    if (line.startsWith('+++ ')) {
      inHunk = false;
      const target = normalizeDiffRelPath(line.slice(4));
      if (target) currentPath = target;
      if (currentPath) ensureEntry(currentPath);
      continue;
    }
    if (!currentPath) continue;

    if (line.startsWith('@@')) {
      const match = line.match(/^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/);
      if (!match) {
        inHunk = false;
        continue;
      }
      oldCursor = Number(match[1]);
      newCursor = Number(match[3]);
      inHunk = true;
      sawDeleteInRun = false;
      ensureEntry(currentPath);
      continue;
    }

    if (!inHunk) continue;
    if (line.startsWith('\\')) continue;
    const entry = ensureEntry(currentPath);
    if (line.startsWith('-')) {
      appendRangePoint(entry.oldRanges, oldCursor);
      oldCursor += 1;
      sawDeleteInRun = true;
    } else if (line.startsWith('+')) {
      appendRangePoint(entry.newRanges, newCursor);
      if (!sawDeleteInRun && oldCursor >= 1) {
        appendRangePoint(entry.oldRanges, oldCursor);
      }
      newCursor += 1;
    } else {
      sawDeleteInRun = false;
      oldCursor += 1;
      newCursor += 1;
    }
  }
  return files;
}

/** 判断改动区间列表是否命中目标行号的 ±window 窗口 */
export function hunkCoversLine(ranges, targetLine, window = DEFAULT_HUNK_WINDOW) {
  if (!Array.isArray(ranges) || !Number.isInteger(targetLine) || targetLine < 1) return false;
  return ranges.some((range) => range.end >= targetLine - window && range.start <= targetLine + window);
}

/** 解析分流表证据列中的「移位：<newPath:newLine>（原因）」声明 */
export function parseRelocationEvidence(evidenceText) {
  const match = String(evidenceText ?? '').match(RELOC_PATTERN);
  if (!match) return null;
  const relPath = path.posix.normalize(match[1].replaceAll('\\', '/')).replace(/^\.\//, '');
  const lineNum = Number(match[2]);
  const reason = match[3].trim();
  if (!relPath || relPath.startsWith(':') || (!relPath.includes('/') && !relPath.includes('.')) || !Number.isInteger(lineNum) || lineNum < 1 || !reason) {
    return null;
  }
  return { path: relPath, line: lineNum, reason };
}

/** 剥离证据列中的合法「移位：...（...）」前缀及分隔符，便于后续检查行为日志或静态理由 */
export function stripRelocationPrefix(evidenceText) {
  return String(evidenceText ?? '').replace(RELOC_PREFIX_STRIP_PATTERN, '').trim();
}

/** 读取历史审查原文（1..roundNum-1）并收集每个编号首次定义的结构化锚点与类别 */
async function loadPriorFindingAnchors(feature, roundNum) {
  const anchors = new Map();
  const entries = await readdir(path.join(feature, REVIEW_DIR)).catch(() => []);
  const targets = [];
  for (const name of entries) {
    const m = name.match(/^r(\d+)-(code|verify)\.md$/);
    if (!m) continue;
    const r = Number(m[1]);
    if (r >= 1 && r < roundNum) targets.push({ round: r, axis: m[2], file: path.join(feature, REVIEW_DIR, name) });
  }
  targets.sort((a, b) => a.round - b.round || a.axis.localeCompare(b.axis));
  const seenIds = new Set();
  for (const item of targets) {
    const text = await readFile(item.file, 'utf8').catch(() => '');
    for (const f of parseStructuredFindings(text, { knownIds: seenIds })) {
      if (!anchors.has(f.id) && f.anchor) {
        anchors.set(f.id, { axis: item.axis, category: f.category, anchor: f.anchor });
      }
    }
    for (const def of parseFindingDefinitions(text)) {
      seenIds.add(def.id);
    }
  }
  return anchors;
}

/**
 * OPT-8：核对 r2+ 上轮「本次修」条目是否在相邻快照 delta.diff 的旧侧 ±20 窗口内有真实改动或合法移位。
 * 传入仓库根 root 时，锚点路径先按原样匹配，未命中再归一（剥离绝对路径、特性目录前缀与快照前缀）后匹配。
 */
export async function validateFixesInDelta({ feature, roundNum, triageRows, deltaDiffText, pendingIds = null, root = null }) {
  if (roundNum <= 1 || !Array.isArray(triageRows) || !triageRows.length) {
    return { ok: true, problems: [], relocations: [] };
  }
  const anchorsById = await loadPriorFindingAnchors(feature, roundNum);
  const hunksByFile = parseDiffHunksByFile(deltaDiffText);
  const featureRel = root ? path.relative(root, feature).split(path.sep).join('/') : '';
  const hunksForPath = (rawPath) => hunksByFile.get(rawPath)
    ?? hunksByFile.get(normalizeAnchorPath(rawPath, { root, featureRel }));
  const pendingSet = pendingIds ? new Set(pendingIds) : null;
  const problems = [];
  const relocations = [];

  for (const row of triageRows) {
    if (row.tier !== '本次修') continue;
    if (pendingSet && !pendingSet.has(row.id)) continue;
    const meta = anchorsById.get(row.id);
    const ev = String(row.evidence ?? '').trim();

    if (/移位[：:]/.test(ev)) {
      const reloc = parseRelocationEvidence(ev);
      if (!reloc) {
        problems.push(`${row.id} 移位声明格式不合法；请按「移位：\`<新path:line>\`（原因）」填写非空原因与正整数行号`);
        continue;
      }
      const relocEntry = hunksForPath(reloc.path);
      const relocHit = Boolean(
        relocEntry && (hunkCoversLine(relocEntry.newRanges, reloc.line) || hunkCoversLine(relocEntry.oldRanges, reloc.line)),
      );
      if (!relocHit) {
        problems.push(`${row.id} 声明移位至 ${reloc.path}:${reloc.line}，但相邻快照 delta.diff 在该新锚点 ±${DEFAULT_HUNK_WINDOW} 行内无真实改动`);
        continue;
      }
      relocations.push({
        id: row.id,
        axis: meta?.axis ?? (row.id.startsWith('V') ? 'verify' : 'code'),
        oldAnchor: meta?.anchor?.raw ?? '（历史缺失锚点）',
        newAnchor: `${reloc.path}:${reloc.line}`,
        reason: reloc.reason,
      });
      continue;
    }

    if (!meta?.anchor) {
      problems.push(`${row.id} 在历史审查原文中缺少可核验的结构化定位锚点，无法执行旧侧 delta hunk 校验；请核对历史原文锚点或在证据列声明「移位：\`<新path:line>\`（原因）」`);
      continue;
    }
    const anchor = meta.anchor;

    const entry = hunksForPath(anchor.path);
    if (anchor.kind === 'missing') {
      const hit = Boolean(entry && (entry.newRanges.length > 0 || entry.oldRanges.length > 0));
      if (!hit) {
        problems.push(`${row.id} 原定位「${anchor.raw}」在 delta.diff 中没有任何新增或修改 hunk（静态理由不得绕过源码 delta 核验）`);
      }
      continue;
    }

    const hit = Boolean(entry && hunkCoversLine(entry.oldRanges, anchor.line, DEFAULT_HUNK_WINDOW));
    if (!hit) {
      const actualHint = entry?.oldRanges?.length
        ? `当前文件旧侧改动位于 ${entry.oldRanges.map((r) => `${r.start}-${r.end}`).join('、')}`
        : '当前文件在 delta.diff 中无改动';
      problems.push(`${row.id} 原定位「${anchor.raw}」旧侧 ±${DEFAULT_HUNK_WINDOW} 行窗口无真实改动（${actualHint}）；如系跨文件抽取移位，请写「移位：\`<新path:line>\`（原因）」`);
    }
  }

  return {
    ok: problems.length === 0,
    problems,
    relocations,
  };
}
