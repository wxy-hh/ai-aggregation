import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  ASSERTION_SLICES_FILE,
  CODE_PACKET_FILE,
  CONTEXT_BUNDLE_DIR,
  QA_DIR,
  REVIEW_DIR,
  SLICE_MAX_LINES,
  SYMBOL_INDEX_FILE,
  SYMBOL_INDEX_MAX_BYTES,
  VERIFY_MACHINE_FACTS_FILE,
  fileExists,
  git,
  markdownTableRows,
  stripDeliverySection,
  typedError,
} from './core.mjs';
import {
  SPEC_REVIEW_CHECKLIST_FILE,
  parseRunLog,
  parseSpecReviewChecklist,
  splitMarkdownRow,
  summarizeLogTestCounts,
} from '../qa-spec-review.mjs';

export const US_TRACEABILITY_FILE = 'us-traceability.md';

const CODE_PACKET_BUDGET = {
  inlineBudgetBytes: 90 * 1024,
  singleFileFullLimitBytes: 15 * 1024,
  denseFileFullLimitBytes: 70 * 1024,
  mdDocFullLimitBytes: 12 * 1024,
  hunkContextLines: 45,
  mdHunkContextLines: 35,
  budgetLabel: '90 KB',
};
const CALLEE_BUDGET_BYTES = 36 * 1024;
const CALLEE_MAX_SYMBOLS = 15;
const CALLEE_SYMBOL_MAX_LINES = 70;
const CODE_SYMBOL_INDEX_MAX_BYTES = 16 * 1024;
const LOCAL_TS_EXTS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '/index.ts', '/index.tsx', '/index.js', '/index.mjs'];

/** 剥离 diff 头部 a/ b/ 与绝对根路径前缀（兼容无前导斜杠与快照目录前缀） */
export function stripDiffPathPrefixes(rawPath, prefixes = []) {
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

const FILE_SLICES_MAX_LINES = 240;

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
      fallback: true,
      segments: [{
        start: 1,
        end,
        totalLines: total,
        truncated: total > SLICE_MAX_LINES,
        excerpt: lines.slice(0, end),
      }],
    };
  }
  // 排序并合并重叠或相邻（间距 <= 2 行）的命中区间，完整保留全部命中断言
  const merged = [];
  for (const win of ranges.sort((a, b) => a.start - b.start)) {
    const prev = merged.at(-1);
    if (prev && win.start <= prev.end + 2) prev.end = Math.max(prev.end, win.end);
    else merged.push({ ...win });
  }
  const segments = [];
  let remaining = FILE_SLICES_MAX_LINES;
  for (const seg of merged) {
    if (remaining <= 0) break;
    const fullLen = seg.end - seg.start + 1;
    const maxForSeg = Math.min(SLICE_MAX_LINES, remaining);
    const take = Math.min(fullLen, maxForSeg);
    const clippedEnd = seg.start + take - 1;
    segments.push({
      start: seg.start,
      end: clippedEnd,
      totalLines: fullLen,
      truncated: fullLen > take,
      excerpt: lines.slice(seg.start - 1, clippedEnd),
    });
    remaining -= take;
  }
  return { fallback: false, segments };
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
export async function buildAssertionSlices({ root, feature, checklist, planText, roundNum = 1, newFiles = new Set() }) {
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
        } else if (roundNum === 1 && newFiles.has(relPath)) {
          lines.push(
            '- 代码锚点（首轮新文件完整内容已在 diff 中呈现，此处仅列紧凑行号锚点）：',
            '| 断言 | 源码锚点 |',
            '| --- | --- |',
          );
          for (const row of unitRows) {
            const title = execMeta.get(row.id)?.bindingTitle;
            const seg = extractUnitLeafSlice(sourceLines, title ? [title] : []).segments[0];
            lines.push(`| ${row.id} | \`${relPath}:${seg.start}-${seg.end}\` |`);
          }
          lines.push('');
        } else {
          const titles = (unit.rowIds ?? []).map((id) => execMeta.get(id)?.bindingTitle).filter(Boolean);
          const slice = extractUnitLeafSlice(sourceLines, titles);
          for (const seg of slice.segments) {
            const notes = [];
            if (seg.truncated) notes.push(`已截断，原文共 ${seg.totalLines} 行，单切片上限 ${SLICE_MAX_LINES} 行`);
            if (slice.fallback) notes.push('未精确定位到叶子标题，展示文件前部');
            const suffix = notes.length ? `（${notes.join('；')}）` : '';
            lines.push(`- 代码切片：\`${relPath}:${seg.start}-${seg.end}\`${suffix}`, '```js', ...seg.excerpt, '```', '');
          }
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

export function isTestCodePath(relPath) {
  return /(?:^|\/)__tests__\/|\.(?:test|spec)\.[A-Za-z0-9]+$/i.test(relPath);
}

const EXPORT_DECL_RE = /^\s*(?:export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|enum|interface|type)\s+|(?:async\s+)?function\*?\s+|class\s+)([A-Za-z_$][A-Za-z0-9_$]*)/;

function isEligibleSourcePath(relPath) {
  return /\.(?:ts|tsx|js|jsx|mjs|cjs)$/i.test(relPath)
    && !relPath.startsWith('.scratch/')
    && !relPath.startsWith('.claude/skills/setup-qa-workflow/templates/')
    && !isTestCodePath(relPath);
}

function collectExportSymbol(symbols, line, originFile) {
  const decl = line.match(EXPORT_DECL_RE);
  if (!decl) return;
  const sym = decl[1];
  if (sym.length < 4 || COMMON_SYMBOL_STOPWORDS.has(sym.toLowerCase())) return;
  if (!symbols.has(sym)) symbols.set(sym, originFile);
}

function extractCandidateSymbolsFromDiff(root, diffText) {
  const exportedSymbols = new Map();
  const internalSymbols = new Map();
  let currentRel = null;
  for (const rawLine of String(diffText ?? '').split(/\r?\n/)) {
    if (rawLine.startsWith('+++ ')) {
      const target = stripDiffPathPrefixes(rawLine.slice(4), [root]);
      currentRel = target && isEligibleSourcePath(target) ? target : null;
      continue;
    }
    if (!currentRel || !rawLine.startsWith('+') || rawLine.startsWith('+++')) continue;
    const codeLine = rawLine.slice(1);
    if (/^\s*export\b/.test(codeLine)) {
      collectExportSymbol(exportedSymbols, codeLine, currentRel);
      if (exportedSymbols.size >= 30) break;
    } else if (internalSymbols.size < 30) {
      collectExportSymbol(internalSymbols, codeLine, currentRel);
    }
  }
  const symbols = new Map(exportedSymbols);
  for (const [sym, origin] of internalSymbols.entries()) {
    if (symbols.size >= 30) break;
    if (!symbols.has(sym)) symbols.set(sym, origin);
  }
  return symbols;
}

/** 确定性生成 _qa/review-context/symbol-index.md：基于 git grep --untracked 的词法引用索引 */
export async function buildSymbolIndex({ root, feature, diffText, deltaChangedFiles = [] }) {
  const headerLines = [
    '# 符号引用索引（symbol-index）',
    '',
    '> 注意：本文件由 `git grep --untracked -w -F` 生成，属词法引用索引（非 AST 类型解析），用于辅助审查者快速定位生产与测试命中及发现孤立符号线索。',
    '',
  ];
  const symbols = extractCandidateSymbolsFromDiff(root, diffText);
  // 若 diff 仅修改函数体未命中新声明，兜底扫描变更生产文件当前内容中的导出声明
  for (const relPath of deltaChangedFiles) {
    if (symbols.size >= 30) break;
    if (!isEligibleSourcePath(relPath)) continue;
    const text = await readFile(path.join(root, relPath), 'utf8').catch(() => null);
    if (!text) continue;
    for (const line of text.split(/\r?\n/)) {
      if (!/^\s*export\b/.test(line)) continue;
      collectExportSymbol(symbols, line, relPath);
      if (symbols.size >= 30) break;
    }
  }
  const blocks = [];

  for (const [symbol, originFile] of symbols.entries()) {
    const res = git(root, ['grep', '--untracked', '-n', '-w', '-F', '--', symbol], [0, 1]);
    const crossFileProdHits = [];
    const sameFileProdHits = [];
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
        || filePath.startsWith('.claude/skills/setup-qa-workflow/templates/')
        || filePath.startsWith('node_modules/')
        || filePath === 'pnpm-lock.yaml'
      ) continue;
      const loc = `${filePath}:${lineNumber}`;
      if (isTestCodePath(filePath)) testHits.push(loc);
      else if (filePath === originFile) sameFileProdHits.push(loc);
      else crossFileProdHits.push(loc);
    }
    const crossSummary = crossFileProdHits.length
      ? `${crossFileProdHits.length} 处（${crossFileProdHits.slice(0, 5).map((l) => `\`${l}\``).join('、')}${crossFileProdHits.length > 5 ? ' 等' : ''}；同文件命中 ${sameFileProdHits.length} 处）`
      : `0 处跨文件引用（同文件命中 ${sameFileProdHits.length} 处）`;
    const blockLines = [
      `## \`${symbol}\`（改动来源：\`${originFile}\`）`,
      `- 生产代码命中（跨文件）：${crossSummary}`,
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

function extractUserStoriesSegment(specText) {
  const lines = String(specText ?? '').split(/\r?\n/);
  const start = lines.findIndex((line) => /^##\s+User Stories\s*$/i.test(line));
  if (start < 0) return String(specText ?? '');
  const end = lines.findIndex((line, idx) => idx > start && /^##\s/.test(line));
  return lines.slice(start + 1, end < 0 ? lines.length : end).join('\n');
}

function extractExplicitUsIds(specText) {
  const segment = extractUserStoriesSegment(specText);
  const ids = new Set();
  for (const m of segment.matchAll(/\bUS[-_ ]?(\d+)\b/gi)) {
    ids.add(`US-${Number(m[1])}`);
  }
  return [...ids];
}

function extractNumberedUsIds(specText) {
  const lines = String(specText ?? '').split(/\r?\n/);
  const start = lines.findIndex((line) => /^##\s+User Stories\s*$/i.test(line));
  if (start < 0) return [];
  const end = lines.findIndex((line, idx) => idx > start && /^##\s/.test(line));
  const ids = new Set();
  for (const line of lines.slice(start + 1, end < 0 ? lines.length : end)) {
    const m = line.match(/^\s*(\d+)\.\s+\S+/);
    if (m) ids.add(`US-${Number(m[1])}`);
  }
  return [...ids];
}

function parseTraceabilityUsCell(cell) {
  const ids = new Set();
  for (const m of String(cell ?? '').matchAll(/\bUS[-_ ]?(\d+)\b/gi)) {
    ids.add(`US-${Number(m[1])}`);
  }
  if (!ids.size) {
    for (const part of String(cell ?? '').split(/[、,，/;；\s]+/)) {
      if (/^\d+$/.test(part.trim())) ids.add(`US-${Number(part.trim())}`);
    }
  }
  return [...ids];
}

function extractTraceabilityFilePaths(cell) {
  const raw = String(cell ?? '').trim();
  if (!raw) return [];
  const backticked = [...raw.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim()).filter(Boolean);
  const segments = backticked.length ? backticked : raw.split(/[,，、;；]+/).map((s) => s.trim()).filter(Boolean);
  const paths = [];
  for (const seg of segments) {
    let cleaned = seg
      .replace(/[（(][^）)]*[）)]/g, '')
      .replace(/:\d+(?:-\d+)?\s*$/, '')
      .trim()
      .replaceAll('\\', '/');
    if (!cleaned || /^[-—无暂无]+$/.test(cleaned)) continue;
    cleaned = path.posix.normalize(cleaned).replace(/^\.\//, '');
    if (cleaned && cleaned !== '.' && !cleaned.startsWith('..')) {
      paths.push(cleaned);
    }
  }
  return [...new Set(paths)];
}

/** OPT-11：r1 collect 轻校验特性根目录 us-traceability.md（US 全覆盖与文件存在），r2+ 免锁行号 */
export async function validateUsTraceability({ root, feature, roundNum }) {
  const traceAbs = path.join(feature, US_TRACEABILITY_FILE);
  const traceExists = await fileExists(traceAbs);
  if (roundNum > 1) return { checked: false, present: traceExists };

  const specText = await readFile(path.join(feature, 'spec.md'), 'utf8').catch(() => '');
  const explicitUsIds = extractExplicitUsIds(specText);
  const numberedUsIds = extractNumberedUsIds(specText);
  const requiredUsIds = explicitUsIds.length ? explicitUsIds : (traceExists ? numberedUsIds : []);
  if (!explicitUsIds.length && !traceExists) {
    if (numberedUsIds.length) {
      console.log(`[INFO] spec.md 含 ${numberedUsIds.length} 条编号 User Stories，建议补充根目录 ${US_TRACEABILITY_FILE} 供 Code 轴核对。`);
    }
    return { checked: false, present: false };
  }
  if (!traceExists) {
    throw typedError(
      'US_TRACEABILITY_INVALID',
      `spec.md 声明了 ${explicitUsIds.join('、')}，但特性根目录缺少 ${US_TRACEABILITY_FILE}；请在 collect r1 前补充 US 实现映射表。`,
    );
  }

  const traceText = await readFile(traceAbs, 'utf8').catch(() => '');
  const dataRows = [];
  for (const line of traceText.split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) continue;
    const cells = splitMarkdownRow(line);
    if (!cells.length || cells.every((c) => /^:?-{3,}:?$/.test(c.replaceAll(' ', '')))) continue;
    if (/^US(?:\s*编号)?$/i.test(cells[0]) || cells[0] === '编号') continue;
    dataRows.push(cells);
  }
  if (!dataRows.length) {
    throw typedError(
      'US_TRACEABILITY_INVALID',
      `${US_TRACEABILITY_FILE} 缺少有效的 Markdown 映射表数据行（格式：| US 编号 | 实现文件 | 实现要点 |）。`,
    );
  }

  const coveredUs = new Set();
  const missingFiles = [];
  let rowMissingFile = false;
  for (const cells of dataRows) {
    for (const id of parseTraceabilityUsCell(cells[0])) coveredUs.add(id);
    const fileRefs = extractTraceabilityFilePaths(cells[1] ?? '');
    if (!fileRefs.length) {
      rowMissingFile = true;
      continue;
    }
    for (const rel of fileRefs) {
      const existsInRoot = await fileExists(path.resolve(root, rel));
      if (!existsInRoot) missingFiles.push(rel);
    }
  }

  const problems = [];
  const uncovered = requiredUsIds.filter((id) => !coveredUs.has(id));
  if (uncovered.length) problems.push(`未覆盖的 US 编号：${uncovered.join('、')}`);
  if (rowMissingFile) problems.push('存在未填写有效实现文件路径的映射行');
  if (missingFiles.length) problems.push(`映射路径在工作区不存在：${[...new Set(missingFiles)].join('、')}`);
  if (problems.length) {
    throw typedError(
      'US_TRACEABILITY_INVALID',
      `${US_TRACEABILITY_FILE} 校验未通过：${problems.join('；')}。`,
    );
  }
  return { checked: true, present: true };
}

function isVerifyDiffPath(relPath) {
  const norm = String(relPath ?? '').replaceAll('\\', '/');
  // 特性目录下的全部产物（含 `.scratch/<feature>/scripts/` 过程脚本）归 Verify 侧；
  // 仓库内**生产**代码目录（如 `tooling/scripts/`、`scripts/`）不得按目录名误判为 Verify 侧，
  // 否则 Code 轴会物理剔除自己的审查对象，导致生产实现完全不可见。
  return isTestCodePath(norm)
    || norm.startsWith('.scratch/')
    || /(?:^|\/)qa-plan\.md$/i.test(norm);
}

/** 按 `diff --git` 将 unified diff 切分为逐文件补丁段，保留头部提交说明并标记 Verify 侧路径 */
export function splitUnifiedDiffByFile(diffText, repoRoot) {
  const lines = String(diffText ?? '').split(/\r?\n/);
  const headerComments = [];
  const sections = [];
  let current = null;

  const flush = () => {
    if (!current) return;
    const raw = current.lines.join('\n');
    let filePath = current.toPath || current.fromPath || current.headerPath || null;
    if (!filePath && current.headerLine) {
      const match = current.headerLine.match(/^diff --git\s+a\/(.+?)\s+b\/(.+)$/);
      if (match) filePath = match[2] !== '/dev/null' ? match[2] : match[1];
    }
    const hunks = [];
    for (const ln of current.lines) {
      const hm = ln.match(/^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/);
      if (hm) {
        hunks.push({
          oldStart: Number(hm[1]),
          oldCount: hm[2] ? Number(hm[2]) : 1,
          newStart: Number(hm[3]),
          newCount: hm[4] ? Number(hm[4]) : 1,
        });
      }
    }
    const isNewFile = current.fromPath === null || /^---\s+\/dev\/null\s*$/m.test(raw);
    const changedLines = current.lines.filter(
      (ln) => (ln.startsWith('+') && !ln.startsWith('+++')) || (ln.startsWith('-') && !ln.startsWith('---')),
    ).length;
    sections.push({
      path: filePath,
      patch: raw,
      hunks,
      isNewFile,
      changedLines,
      isVerify: filePath ? isVerifyDiffPath(filePath) : false,
    });
    current = null;
  };

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      flush();
      const match = line.match(/^diff --git\s+(\S+)\s+(\S+)$/);
      const hdr = match ? stripDiffPathPrefixes(match[2], [repoRoot]) : null;
      current = { headerLine: line, headerPath: hdr, fromPath: null, toPath: null, lines: [line] };
      continue;
    }
    if (!current) {
      if (line.startsWith('#')) headerComments.push(line);
      continue;
    }
    current.lines.push(line);
    if (line.startsWith('--- ')) {
      current.fromPath = stripDiffPathPrefixes(line.slice(4), [repoRoot]);
    } else if (line.startsWith('+++ ')) {
      current.toPath = stripDiffPathPrefixes(line.slice(4), [repoRoot]);
    }
  }
  flush();

  return { headerComments, sections };
}

function escapeRegExpLocal(text) {
  return String(text ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatNumberedExcerpt(text, startLine = 1, endLine = null) {
  const allLines = String(text ?? '').split(/\r?\n/);
  const s = Math.max(1, startLine);
  const e = Math.min(allLines.length, endLine ?? allLines.length);
  const out = [];
  for (let lineNo = s; lineNo <= e; lineNo += 1) {
    out.push(`${String(lineNo).padStart(4, ' ')}: ${allLines[lineNo - 1]}`);
  }
  return { content: out.join('\n'), totalLines: allLines.length, startLine: s, endLine: e };
}

function mergeLineRanges(ranges) {
  if (!ranges.length) return [];
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const merged = [sorted[0]];
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr[0] <= prev[1] + 5) prev[1] = Math.max(prev[1], curr[1]);
    else merged.push([...curr]);
  }
  return merged;
}

/** 提取大型 Markdown 的章节行号目录（≤35 条），避免大清单正文反复翻页与占用预算 */
function extractMarkdownToc(rawText, maxItems = 35) {
  const lines = String(rawText ?? '').split(/\r?\n/);
  const toc = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^(#{1,4})\s+(.+)$/);
    if (!match) continue;
    toc.push(`- L${i + 1}: ${match[1]} ${match[2].trim()}`);
    if (toc.length >= maxItems) break;
  }
  return toc;
}

/** 提取大型源码文件的顶层声明行号大纲（≤45 条），为改动窗口补齐全局结构视野 */
function extractCodeOutline(rawText, maxItems = 45) {
  const lines = String(rawText ?? '').split(/\r?\n/);
  const outline = [];
  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i];
    if (/^\s*(?:\/\/|\*|\/\*|return\b|if\b|for\b|while\b|switch\b|catch\b)/.test(ln)) continue;
    const isDecl = /^\s*(?:export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|interface|type|enum)\s+[A-Za-z_$][A-Za-z0-9_$]*|(?:async\s+)?function\*?\s+[A-Za-z_$][A-Za-z0-9_$]*|[A-Za-z_$][A-Za-z0-9_$]*\s*:\s*(?:async\s*)?\([^)]*\)\s*(?::[^=>{]+)?=>)/.test(ln);
    if (!isDecl) continue;
    outline.push(`- L${i + 1}: \`${ln.trim().slice(0, 96)}\``);
    if (outline.length >= maxItems) break;
  }
  return outline;
}

/** 提取 unified diff 正文中的候选标识符（过滤头部元信息行） */
function extractDiffIdentifiers(patchText) {
  const ids = new Set();
  for (const line of String(patchText ?? '').split(/\r?\n/)) {
    if (
      line.startsWith('diff --git ')
      || line.startsWith('index ')
      || line.startsWith('--- ')
      || line.startsWith('+++ ')
      || line.startsWith('@@')
    ) continue;
    for (const match of line.matchAll(/\b[A-Za-z_$][A-Za-z0-9_$]{3,}\b/g)) {
      ids.add(match[0]);
    }
  }
  return ids;
}

/** 定位大文件内被本次 diff hunk 直接调用到的同文件局部辅助函数（最多 4 个） */
function extractSameFileHelperRanges(rawText, patchText, totalLines, existingRanges) {
  const patchIds = extractDiffIdentifiers(patchText);
  if (!patchIds.size) return [];
  const lines = String(rawText ?? '').split(/\r?\n/);
  const helperRanges = [];
  const inExisting = (lineNo) => existingRanges.some(([s, e]) => lineNo >= s && lineNo <= e);

  for (let i = 0; i < lines.length; i += 1) {
    if (helperRanges.length >= 4) break;
    const match = lines[i].match(/^\s*(?:export\s+)?(?:async\s+)?(?:function\*?\s+([A-Za-z_$][A-Za-z0-9_$]*)|(?:const|let)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?\(|([A-Za-z_$][A-Za-z0-9_$]*)\s*:\s*(?:async\s*)?\([^)]*\)\s*=>)/);
    if (!match) continue;
    const name = match[1] || match[2] || match[3];
    if (!name || !patchIds.has(name) || inExisting(i + 1)) continue;
    helperRanges.push([Math.max(1, i + 1 - 5), Math.min(totalLines, i + 1 + 30)]);
  }
  return helperRanges;
}

async function readPreferredRepoFile(snapshotRepoDir, rootDir, relPath) {
  for (const base of [snapshotRepoDir, rootDir].filter(Boolean)) {
    const content = await readFile(path.join(base, relPath), 'utf8').catch(() => null);
    if (content !== null) return content;
  }
  return null;
}

/** 按去重控体积预算组装改动生产文件源码段（新增文件与大清单文档不重复内联正文） */
async function buildInlineCodeSourcesSection({
  snapshotRepoDir,
  rootDir,
  codeSections,
  specRefs,
}) {
  const candidates = [];
  const docSkipFiles = new Set(['CLAUDE.md', 'DESIGN.md', 'GLOSSARY.md']);
  for (const sec of codeSections) {
    if (!sec.path || docSkipFiles.has(sec.path)) continue;
    let absPath = path.join(snapshotRepoDir, sec.path);
    let info = await stat(absPath).catch(() => null);
    if (!info?.isFile() && rootDir) {
      absPath = path.join(rootDir, sec.path);
      info = await stat(absPath).catch(() => null);
    }
    if (!info?.isFile()) continue;
    candidates.push({
      relPath: sec.path,
      absPath,
      size: info.size,
      hunks: sec.hunks ?? [],
      isNewFile: Boolean(sec.isNewFile),
      changedLines: Number(sec.changedLines ?? 0),
      patch: String(sec.patch ?? ''),
    });
  }

  candidates.sort((a, b) => a.size - b.size || a.relPath.localeCompare(b.relPath));

  let remainingBytes = CODE_PACKET_BUDGET.inlineBudgetBytes;
  const blocks = [`## 变更生产文件源码内联（来自只读快照，带精确行号，${CODE_PACKET_BUDGET.budgetLabel} 软预算：超出即降级为结构大纲与变动窗口，不截断 Code-only Diff）`, ''];
  const summaryRows = [];
  const fullInlinedFiles = [];
  const windowInlinedFiles = [];
  const diffCoveredFiles = [];
  const skippedFiles = [];

  for (const item of candidates) {
    const raw = await readFile(item.absPath, 'utf8');
    const totalLines = raw.split(/\r?\n/).length;
    const isMarkdownDoc = item.relPath.toLowerCase().endsWith('.md');

    // 新增文件全文已在上方 Code-only Diff 以 + 行完整呈现，不再双份内联
    if (item.isNewFile) {
      diffCoveredFiles.push(item.relPath);
      summaryRows.push(`- \`${item.relPath}\`（新增文件，全文 ${totalLines} 行已由上方 Code-only Diff 完整展示，按 +1 起算行号，不重复内联）`);
      continue;
    }

    // 大型非规格 Markdown（如清单文档）只附章节行号 TOC
    if (isMarkdownDoc && item.size > CODE_PACKET_BUDGET.mdDocFullLimitBytes) {
      const toc = extractMarkdownToc(raw, 35);
      summaryRows.push(`- \`${item.relPath}\`（大型清单文档 ${(item.size / 1024).toFixed(1)} KB：变动细则见上方 Diff，仅附章节行号目录，不重复贴正文窗口）`);
      if (toc.length) {
        const tocText = [`### \`${item.relPath}\`（文档章节目录 / 原文件共 ${totalLines} 行）`, ...toc, ''].join('\n');
        const tocBytes = Buffer.byteLength(tocText, 'utf8');
        if (tocBytes <= remainingBytes) remainingBytes -= tocBytes;
        blocks.push(tocText);
      }
      windowInlinedFiles.push(`${item.relPath}(TOC)`);
      continue;
    }

    const isHighDensityCode = !isMarkdownDoc && (item.changedLines >= 25 || item.hunks.length >= 3);
    const fullLimit = isMarkdownDoc
      ? CODE_PACKET_BUDGET.mdDocFullLimitBytes
      : (isHighDensityCode ? CODE_PACKET_BUDGET.denseFileFullLimitBytes : CODE_PACKET_BUDGET.singleFileFullLimitBytes);
    const contextRadius = isMarkdownDoc ? CODE_PACKET_BUDGET.mdHunkContextLines : CODE_PACKET_BUDGET.hunkContextLines;

    if (item.size <= fullLimit && item.size <= remainingBytes) {
      const formatted = formatNumberedExcerpt(raw, 1, totalLines);
      const formattedBytes = Buffer.byteLength(formatted.content, 'utf8');
      if (formattedBytes <= remainingBytes) {
        remainingBytes -= formattedBytes;
        fullInlinedFiles.push(item.relPath);
        summaryRows.push(`- \`${item.relPath}\`（完整内联，共 ${totalLines} 行，${(item.size / 1024).toFixed(1)} KB）`);
        blocks.push(`### \`${item.relPath}\`（L1-${totalLines} / 共 ${totalLines} 行）`, '```text', formatted.content, '```', '');
        continue;
      }
    }

    const baseRanges = item.hunks.length
      ? item.hunks.map((h) => [Math.max(1, h.newStart - contextRadius), Math.min(totalLines, h.newStart + Math.max(1, h.newCount) + contextRadius)])
      : [[1, Math.min(totalLines, contextRadius * 2)]];
    const helperRanges = !isMarkdownDoc ? extractSameFileHelperRanges(raw, item.patch, totalLines, baseRanges) : [];
    const merged = mergeLineRanges([...baseRanges, ...helperRanges]);
    const inlinedRanges = [];
    const windowBlocks = [];

    if (isMarkdownDoc) {
      const toc = extractMarkdownToc(raw, 35);
      if (toc.length) windowBlocks.push('#### 文档章节目录（完整行号索引）', ...toc, '');
    } else {
      const codeOutline = extractCodeOutline(raw, 45);
      if (codeOutline.length) {
        const outlineBlock = ['#### 源码顶层结构大纲（行号索引）', ...codeOutline, ''].join('\n');
        const outlineBytes = Buffer.byteLength(outlineBlock, 'utf8');
        if (outlineBytes <= remainingBytes) {
          remainingBytes -= outlineBytes;
          windowBlocks.push(outlineBlock);
        }
      }
    }

    for (const [s, e] of merged) {
      const excerpt = formatNumberedExcerpt(raw, s, e);
      const excerptBytes = Buffer.byteLength(excerpt.content, 'utf8');
      if (remainingBytes <= 0 || excerptBytes > remainingBytes) continue;
      remainingBytes -= excerptBytes;
      inlinedRanges.push(`L${s}-${e}`);
      windowBlocks.push(`- 片段 \`${item.relPath}:${s}-${e}\``, '```text', excerpt.content, '```');
    }

    const targetLabel = merged.map(([s, e]) => `L${s}-${e}`).join(', ');
    if (inlinedRanges.length) {
      windowInlinedFiles.push(`${item.relPath}(${inlinedRanges.join(',')})`);
      summaryRows.push(`- \`${item.relPath}\`（窗口内联 ${inlinedRanges.join(', ')}，原文件共 ${totalLines} 行，${(item.size / 1024).toFixed(1)} KB）`);
      blocks.push(`### \`${item.relPath}\`（变动窗口 ${inlinedRanges.join(', ')} / 原文件共 ${totalLines} 行）`, ...windowBlocks, '');
    } else {
      skippedFiles.push(item.relPath);
      summaryRows.push(`- \`${item.relPath}\`（${CODE_PACKET_BUDGET.budgetLabel} 软预算已用尽，已降级为结构大纲与变动窗口、未全文内联，请直接看 Diff 与按需只读快照 ${targetLabel}，原文件 ${(item.size / 1024).toFixed(1)} KB）`);
      blocks.push(`### \`${item.relPath}\`（软预算已用尽未内联，变动区间 ${targetLabel} / 共 ${totalLines} 行）`, '');
    }
  }

  if (specRefs?.adrPaths?.length) {
    blocks.push(
      '### Spec 引用 ADR 路径（跨文件规则仅在核对 Spec 条款时按需并行读取）',
      ...specRefs.adrPaths.map((p) => `- \`${p}\``),
      '',
    );
  }

  const summaryBlock = summaryRows.length ? summaryRows.join('\n') : '- 本轮 Code 轴无新增/修改生产文件源码需要内联。';
  return {
    markdown: `${blocks[0]}\n\n${summaryBlock}\n\n${blocks.slice(2).join('\n')}`,
    fullInlinedFiles,
    windowInlinedFiles,
    diffCoveredFiles,
    skippedFiles,
  };
}

function parseStaticImportsForContext(sourceText) {
  const specs = [];
  const importRe = /^\s*import\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]\s*;?/gm;
  for (const match of String(sourceText ?? '').matchAll(importRe)) {
    const clause = match[1].replace(/\s+/g, ' ').trim();
    const specifier = match[2].trim();
    const bindings = [];
    const nsMatch = clause.match(/\*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
    if (nsMatch) bindings.push({ imported: '*', local: nsMatch[1], namespace: true });
    const braceMatch = clause.match(/\{([^}]*)\}/);
    if (braceMatch) {
      for (const rawPart of braceMatch[1].split(',')) {
        const cleaned = rawPart.replace(/^\s*type\s+/, '').trim();
        if (!cleaned) continue;
        const asMatch = cleaned.match(/^([A-Za-z_$][A-Za-z0-9_$]*)\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)$/);
        if (asMatch) bindings.push({ imported: asMatch[1], local: asMatch[2], namespace: false });
        else bindings.push({ imported: cleaned, local: cleaned, namespace: false });
      }
    }
    const preBrace = clause.replace(/\{[^}]*\}/, '').replace(/\*\s+as\s+[A-Za-z_$][A-Za-z0-9_$]*/, '').replace(/,/g, '').trim();
    if (preBrace && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(preBrace)) {
      bindings.push({ imported: 'default', local: preBrace, namespace: false });
    }
    if (bindings.length) specs.push({ specifier, bindings });
  }
  return specs;
}

/** 可移植解析相对路径、`@/`（由当前文件所在 src 根推导）与 workspace scoped 包目标（排除测试文件） */
async function resolvePortableImportTarget(originFile, spec, snapshotRepoDir, rootDir) {
  const baseCandidates = [];
  if (spec.startsWith('./') || spec.startsWith('../')) {
    baseCandidates.push(path.posix.normalize(path.posix.join(path.posix.dirname(originFile), spec)));
  } else if (spec.startsWith('@/')) {
    const srcRootMatch = String(originFile ?? '').match(/^(.+?\/src)\//);
    if (srcRootMatch) baseCandidates.push(path.posix.join(srcRootMatch[1], spec.slice(2)));
    baseCandidates.push(path.posix.join('src', spec.slice(2)));
  } else {
    const pkgMatch = spec.match(/^@[^/]+\/([a-z0-9-]+)(?:\/(.*))?$/);
    if (pkgMatch) {
      if (pkgMatch[2]) {
        baseCandidates.push(path.posix.join('packages', pkgMatch[1], 'src', pkgMatch[2]));
        baseCandidates.push(path.posix.join('packages', pkgMatch[1], pkgMatch[2]));
      } else {
        baseCandidates.push(path.posix.join('packages', pkgMatch[1], 'src', 'index.ts'));
      }
    }
  }

  for (const baseRel of baseCandidates) {
    if (!baseRel || baseRel.startsWith('..')) continue;
    for (const ext of LOCAL_TS_EXTS) {
      const candidate = `${baseRel}${ext}`;
      if (isTestCodePath(candidate)) continue;
      for (const dir of [snapshotRepoDir, rootDir].filter(Boolean)) {
        const info = await stat(path.join(dir, candidate)).catch(() => null);
        if (info?.isFile()) return candidate;
      }
    }
  }
  return null;
}

function findDeclarationBlockRange(lines, startIdx) {
  let depth = 0;
  let seenOpen = false;
  let quote = null;
  let escaped = false;
  const maxEndIdx = Math.min(lines.length - 1, startIdx + CALLEE_SYMBOL_MAX_LINES - 1);

  for (let lineIdx = startIdx; lineIdx <= maxEndIdx; lineIdx += 1) {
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
        if (seenOpen && depth <= 0) return { start: startIdx + 1, end: lineIdx + 1 };
      } else if (ch === ';' && !seenOpen) {
        return { start: Math.max(1, startIdx - 1), end: Math.min(lines.length, lineIdx + 3) };
      }
    }
  }
  if (!seenOpen) {
    return { start: Math.max(1, startIdx - 1), end: Math.min(lines.length, startIdx + 7) };
  }
  return { start: startIdx + 1, end: maxEndIdx + 1 };
}

async function locateExportedSymbolInFile({ targetRel, symbolName, snapshotRepoDir, rootDir, depth = 0 }) {
  const raw = await readPreferredRepoFile(snapshotRepoDir, rootDir, targetRel);
  if (raw === null) return null;
  const lines = raw.split(/\r?\n/);

  const declRe = symbolName === 'default'
    ? /^\s*export\s+default\s+/
    : new RegExp(`^\\s*export\\s+(?:default\\s+)?(?:declare\\s+)?(?:async\\s+)?(?:function\\*?|const|let|var|class|interface|type|enum)\\s+${escapeRegExpLocal(symbolName)}\\b`);
  let startIdx = lines.findIndex((ln) => declRe.test(ln));

  if (startIdx < 0 && symbolName !== 'default') {
    const localDeclRe = new RegExp(`^\\s*(?:declare\\s+)?(?:async\\s+)?(?:function\\*?|const|let|var|class|interface|type|enum)\\s+${escapeRegExpLocal(symbolName)}\\b`);
    const reExportNamed = new RegExp(`\\bexport\\s*\\{[^}]*\\b${escapeRegExpLocal(symbolName)}\\b`);
    if (lines.some((ln) => reExportNamed.test(ln))) {
      startIdx = lines.findIndex((ln) => localDeclRe.test(ln));
    }
  }

  if (startIdx >= 0) {
    const range = findDeclarationBlockRange(lines, startIdx);
    const excerpt = formatNumberedExcerpt(raw, range.start, range.end);
    return { filePath: targetRel, symbol: symbolName, startLine: excerpt.startLine, endLine: excerpt.endLine, content: excerpt.content };
  }

  if (depth === 0 && symbolName !== 'default') {
    for (const ln of lines) {
      const namedFrom = ln.match(/^\s*export\s+(?:type\s+)?\{([^}]*)\}\s+from\s+['"]([^'"]+)['"]/);
      if (namedFrom) {
        const names = namedFrom[1].split(',').map((s) => s.replace(/^\s*type\s+/, '').trim());
        const hit = names.find((item) => {
          const asM = item.match(/^([A-Za-z_$][A-Za-z0-9_$]*)\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)$/);
          return asM ? asM[2] === symbolName : item === symbolName;
        });
        if (hit) {
          const asM = hit.match(/^([A-Za-z_$][A-Za-z0-9_$]*)\s+as\s+/);
          const nextSym = asM ? asM[1] : symbolName;
          const subRel = await resolvePortableImportTarget(targetRel, namedFrom[2], snapshotRepoDir, rootDir);
          if (subRel) {
            const traced = await locateExportedSymbolInFile({ targetRel: subRel, symbolName: nextSym, snapshotRepoDir, rootDir, depth: 1 });
            if (traced) return traced;
          }
        }
      }
      const starFrom = ln.match(/^\s*export\s+\*\s+from\s+['"]([^'"]+)['"]/);
      if (starFrom) {
        const subRel = await resolvePortableImportTarget(targetRel, starFrom[1], snapshotRepoDir, rootDir);
        if (subRel) {
          const traced = await locateExportedSymbolInFile({ targetRel: subRel, symbolName, snapshotRepoDir, rootDir, depth: 1 });
          if (traced) return traced;
        }
      }
    }
  }
  return null;
}

/** 自动摘录改动代码块调用到的 1 跳本地符号定义（≤36 KB / ≤15 符号），跳过已内联或 Diff 全文展示的新文件 */
async function buildOneHopCalleeContext({ rootDir, snapshotRepoDir, codeSections, coveredFiles = [] }) {
  const coveredSet = new Set(coveredFiles);
  const seenKey = new Set();
  const excerpts = [];
  let remainingBytes = CALLEE_BUDGET_BYTES;

  for (const sec of codeSections) {
    if (!sec.path || !isEligibleSourcePath(sec.path)) continue;
    const rawOrigin = await readPreferredRepoFile(snapshotRepoDir, rootDir, sec.path);
    if (!rawOrigin) continue;

    const diffIds = extractDiffIdentifiers(sec.patch);
    if (!diffIds.size) continue;

    for (const imp of parseStaticImportsForContext(rawOrigin)) {
      if (excerpts.length >= CALLEE_MAX_SYMBOLS || remainingBytes <= 512) break;
      const resolvedTarget = await resolvePortableImportTarget(sec.path, imp.specifier, snapshotRepoDir, rootDir);
      if (!resolvedTarget || coveredSet.has(resolvedTarget)) continue;

      for (const b of imp.bindings) {
        if (excerpts.length >= CALLEE_MAX_SYMBOLS || remainingBytes <= 512) break;
        if (b.namespace || (!diffIds.has(b.local) && !diffIds.has(b.imported))) continue;
        const symbolLookup = b.imported === 'default' ? 'default' : b.imported;
        const dedup = `${resolvedTarget}#${symbolLookup === 'default' ? b.local : symbolLookup}`;
        if (seenKey.has(dedup)) continue;

        const located = await locateExportedSymbolInFile({ targetRel: resolvedTarget, symbolName: symbolLookup, snapshotRepoDir, rootDir });
        if (!located) continue;

        const blockText = [
          `### \`${b.local}\`（定义位于 \`${located.filePath}:${located.startLine}-${located.endLine}\`，被 \`${sec.path}\` 直接调用）`,
          '```text',
          located.content,
          '```',
          '',
        ].join('\n');
        const blockBytes = Buffer.byteLength(blockText, 'utf8');
        if (blockBytes > remainingBytes) continue;

        seenKey.add(dedup);
        remainingBytes -= blockBytes;
        excerpts.push({ symbol: b.local, filePath: located.filePath, startLine: located.startLine, endLine: located.endLine, blockText });
      }
    }
  }

  const lines = ['## 1 跳直接被调依赖摘录（改动代码块调用到的本地符号定义，已从快照/基线自动提取）', ''];
  if (!excerpts.length) {
    lines.push('- 本轮改动代码块调用的本地符号均已在改动源码内，或无额外需摘录的跨文件被调定义。', '');
  } else {
    for (const item of excerpts) lines.push(item.blockText);
  }
  return {
    markdown: lines.join('\n'),
    extractedCallees: excerpts.map((e) => `${e.symbol}@${e.filePath}:${e.startLine}-${e.endLine}`),
  };
}

/** 物理移除 symbol-index 中的测试命中，并为跨文件生产 Caller 附加 ±3 行上下文微切片 */
async function buildCodeScopedSymbolIndex({ rootDir, snapshotRepoDir, symbolIndexText }) {
  const raw = String(symbolIndexText ?? '').trim();
  if (!raw) return { markdown: '', callerSliceCount: 0 };

  const blocks = raw.split(/\n(?=## `)/);
  const header = blocks[0] ?? '# 符号引用索引（symbol-index · Code-only）';
  const bodyBlocks = blocks.slice(1);
  if (!bodyBlocks.length) return { markdown: header, callerSliceCount: 0 };

  const outLines = [
    '# 符号引用索引与 1 跳跨文件调用上下文（已物理屏蔽测试命中）',
    '',
    '> 已移除测试命中锚点以严守正交隔离；对每个改动导出符号的跨文件生产引用自动附带 `±3` 行调用微切片。',
    '',
  ];
  let totalBytes = Buffer.byteLength(outLines.join('\n'), 'utf8');
  let callerSliceCount = 0;

  for (const blk of bodyBlocks) {
    const cleanLines = blk.split(/\r?\n/).filter((ln) => !ln.startsWith('- 测试代码命中：'));
    const prodLine = cleanLines.find((ln) => ln.startsWith('- 生产代码命中（跨文件）：')) ?? '';
    const anchors = [];
    for (const match of prodLine.matchAll(/`([^`:\n]+):(\d+)`/g)) {
      const fp = match[1];
      const lineNo = Number(match[2]);
      if (!fp || !Number.isFinite(lineNo) || isTestCodePath(fp) || fp.startsWith('.scratch/')) continue;
      anchors.push({ filePath: fp, lineNo });
      if (anchors.length >= 4) break;
    }

    const sliceParts = [];
    for (const anc of anchors) {
      const content = await readPreferredRepoFile(snapshotRepoDir, rootDir, anc.filePath);
      if (!content) continue;
      const total = content.split(/\r?\n/).length;
      const excerpt = formatNumberedExcerpt(content, Math.max(1, anc.lineNo - 3), Math.min(total, anc.lineNo + 3));
      const candidateSlice = [
        `  - 调用上下文 \`${anc.filePath}:${excerpt.startLine}-${excerpt.endLine}\`：`,
        '  ```text',
        excerpt.content,
        '  ```',
      ].join('\n');
      if (totalBytes + Buffer.byteLength(candidateSlice, 'utf8') > CODE_SYMBOL_INDEX_MAX_BYTES - 512) break;
      sliceParts.push(candidateSlice);
      callerSliceCount += 1;
    }

    const blockText = [...cleanLines, ...sliceParts, ''].join('\n');
    const blockBytes = Buffer.byteLength(blockText, 'utf8');
    if (totalBytes + blockBytes > CODE_SYMBOL_INDEX_MAX_BYTES) {
      outLines.push('> [已达 16 KB 符号与调用上下文索引上限，后续条目从简省略]');
      break;
    }
    totalBytes += blockBytes;
    outLines.push(blockText);
  }

  return { markdown: outLines.join('\n'), callerSliceCount };
}

/** 扫描 r2+ 待复核编号在历史 Code 原文中的仓库定位文件，供 delta 之外只读补入 */
async function collectPendingCodeFiles({ featureDir, roundNum, pendingIds = [] }) {
  if (roundNum <= 1 || !pendingIds.length) return [];
  const reviewDirAbs = path.join(featureDir, REVIEW_DIR);
  const entries = await readdir(reviewDirAbs).catch(() => []);
  const pendingSet = new Set(pendingIds);
  const files = new Set();

  for (const name of entries.sort()) {
    if (!/^r\d+-code\.md$/.test(name)) continue;
    const text = await readFile(path.join(reviewDirAbs, name), 'utf8').catch(() => '');
    let currentMatch = false;
    for (const line of text.split(/\r?\n/)) {
      const hdr = line.match(/^##\s+\[(C\d+)\]/);
      if (hdr) {
        currentMatch = pendingSet.has(hdr[1]);
        continue;
      }
      if (/^##\s/.test(line)) {
        currentMatch = false;
        continue;
      }
      if (currentMatch && /^- 定位：/.test(line)) {
        const loc = line.match(/`([^`\n:]+?)(?::\d+(?:-\d+)?)?`/);
        const rel = loc?.[1]?.trim();
        if (rel && !rel.startsWith('.scratch/') && !isTestCodePath(rel)) files.add(rel);
      }
    }
  }
  return [...files].sort();
}

/** 生成 _qa/review-context/code-packet.md（V1_Balanced 去重闭合单文件自包含 Code 审查包） */
export async function buildCodePushPacket({
  root,
  feature,
  round,
  roundNum = 1,
  isInitialReview = roundNum === 1,
  briefText = '',
  specText = '',
  traceText = '',
  symbolIndexText = '',
  codeSkeletonText = '',
  fullDiffText = '',
  deltaDiffText = '',
  dispatchMeta = {},
  specRefs = null,
  pendingCodeIds = [],
  snapRepoDir = root,
}) {
  const useDeltaForCode = roundNum > 1 && !isInitialReview && Boolean(deltaDiffText);
  const codeDiffSource = useDeltaForCode ? deltaDiffText : fullDiffText;
  const parsedCodeDiff = splitUnifiedDiffByFile(codeDiffSource, root);
  const codeSections = parsedCodeDiff.sections.filter((s) => !s.isVerify);
  const excludedTestFiles = parsedCodeDiff.sections.filter((s) => s.isVerify).map((s) => s.path).filter(Boolean);

  const extraPendingFiles = await collectPendingCodeFiles({ featureDir: feature, roundNum, pendingIds: pendingCodeIds });
  const presentCodePaths = new Set(codeSections.map((s) => s.path).filter(Boolean));
  const mergedCodeCandidates = [
    ...codeSections,
    ...extraPendingFiles
      .filter((rel) => !presentCodePaths.has(rel))
      .map((rel) => ({ path: rel, patch: '', hunks: [], isNewFile: false, changedLines: 0 })),
  ];

  const inlineResult = await buildInlineCodeSourcesSection({
    snapshotRepoDir: snapRepoDir,
    rootDir: root,
    codeSections: mergedCodeCandidates,
    specRefs,
  });

  const calleeContext = await buildOneHopCalleeContext({
    rootDir: root,
    snapshotRepoDir: snapRepoDir,
    codeSections,
    coveredFiles: [...inlineResult.fullInlinedFiles, ...inlineResult.diffCoveredFiles],
  });

  const scopedSymbol = await buildCodeScopedSymbolIndex({
    rootDir: root,
    snapshotRepoDir: snapRepoDir,
    symbolIndexText,
  });

  const closureSummaryLines = [
    '## 本包已预组装闭合清单',
    `- **已全文内联改动源码（禁止再次 \`Read\`/\`sed\`/\`grep\` 重读）**：${inlineResult.fullInlinedFiles.length ? inlineResult.fullInlinedFiles.map((f) => `\`${f}\``).join('、') : '无'}`,
    ...(inlineResult.diffCoveredFiles.length ? [`- **已由 Diff 展示全文的新增文件（不重复内联）**：${inlineResult.diffCoveredFiles.map((f) => `\`${f}\``).join('、')}`] : []),
    ...(inlineResult.windowInlinedFiles.length ? [`- **已按章节/结构大纲与窗口内联**：${inlineResult.windowInlinedFiles.map((f) => `\`${f}\``).join('、')}`] : []),
    `- **已自动摘录 1 跳直接被调依赖**：${calleeContext.extractedCallees.length ? calleeContext.extractedCallees.map((c) => `\`${c}\``).join('、') : '无额外跨文件依赖'}`,
    `- **已附 ±3 行 Caller 调用上下文**：${scopedSymbol.callerSliceCount} 处跨文件生产命中（测试命中已物理屏蔽）`,
    `- **已物理剔除的 Verify 侧文件（严禁 Code 轴读取）**：${excludedTestFiles.length ? excludedTestFiles.map((f) => `\`${f}\``).join('、') : '无'}`,
    '- **守卫与早期 return 审计纪律**：核查每个契约/Spec 规则的条件守卫与早期 `return` 分支时，须逐字段核对返回值全部属性（如 `null` / 不可计算占位 / 错误字段）是否与 Spec 一致，禁止只看条件不看返回字段。',
    '- **操作与防循环护栏**：禁止对未改动子系统做全仓 grep 漫游；对 Spec 声明的 Out-of-Scope 条目与未改动层背景前提每条最多合并并查 1 次（严禁反复多轮追查同一前提），无需手动重验快照完整性；核清改动范围与全部 US/不变量后立即停止发散、落盘并从仓库根目录执行 `--dry-run` 与 `seal`。',
    '',
  ];

  const packetLines = [
    `# Code 轴单文件自包含审查包（${round} · V1_Balanced 去重闭合）`,
    '',
    `QA_REVIEW_BINDING: ${dispatchMeta.binding ?? ''}`,
    `QA_REVIEW_NONCE: ${dispatchMeta.nonce ?? ''}`,
    '',
    '> **去重控体积闭合契约（V1_Balanced）**：本包已去重预推送简报、Spec、Code-only Diff（含新增文件全文）、高改动密度核心源码（低密度大文件仅给结构大纲+变动窗口，大清单文档仅给目录）、1 跳被调依赖定义、去测试化的 1 跳 Caller 微切片与输出骨架。**严禁重复读取已内联/Diff 已全展示文件或手动重验快照，对 Out-of-Scope 与未改动层背景前提每条最多并查 1 次、严禁反复追查**；核查守卫/早期 return 时务必检查返回对象全部字段；核清改动范围与 US/不变量后立即落盘并从仓库根目录执行 `--dry-run` 与 `seal`。',
    '',
    ...closureSummaryLines,
  ];
  if (dispatchMeta.rulesSection) packetLines.push(dispatchMeta.rulesSection, '');
  if (dispatchMeta.numberingSection) packetLines.push(dispatchMeta.numberingSection, '');
  if (dispatchMeta.relocationSection) packetLines.push(dispatchMeta.relocationSection, '');

  packetLines.push('---', '', briefText.trim(), '');
  if (specText.trim()) {
    packetLines.push('---', '', '## 唯一事实源：spec.md（只读快照）', '', specText.trim(), '');
  }
  if (traceText.trim()) {
    packetLines.push('---', '', '## US 实现映射：us-traceability.md', '', traceText.trim(), '');
  }
  if (scopedSymbol.markdown.trim()) {
    packetLines.push('---', '', scopedSymbol.markdown.trim(), '');
  }
  const diffModeLabel = useDeltaForCode ? '相邻快照增量' : (isInitialReview && roundNum > 1 ? '全量首审基线' : '首审基线');
  packetLines.push(
    '---',
    '',
    `## Code-only Diff（${diffModeLabel}；已物理剔除 ${excludedTestFiles.length} 个测试/QA 文件）`,
    excludedTestFiles.length ? `> 已物理隔离的 Verify 侧文件（严禁 Code 轴读取）：${excludedTestFiles.map((f) => `\`${f}\``).join('、')}` : '> 无测试/QA 文件变更。',
    '',
    '```diff',
    ...[...parsedCodeDiff.headerComments, ...codeSections.map((s) => s.patch)],
    '```',
    '',
    '---',
    '',
    inlineResult.markdown.trim(),
    '',
    '---',
    '',
    calleeContext.markdown.trim(),
    '',
    '---',
    '',
    `## 输出骨架（直接按此格式写入 \`${REVIEW_DIR}/${round}-code.md\`）`,
    '',
    codeSkeletonText.trim(),
    '',
  );
  if (dispatchMeta.sealBlock) packetLines.push('---', '', dispatchMeta.sealBlock, '');

  const serialized = `${packetLines.join('\n')}\n`;
  await mkdir(path.join(feature, CONTEXT_BUNDLE_DIR), { recursive: true });
  await writeFile(path.join(feature, CODE_PACKET_FILE), serialized);
  return {
    packetRel: CODE_PACKET_FILE,
    closureSummaryLines,
    excludedTestFiles,
    packetBytes: Buffer.byteLength(serialized, 'utf8'),
  };
}

function extractReferencedEvidenceLogs(planText) {
  const refs = new Set();
  for (const match of String(planText ?? '').matchAll(/`?(evidence\/[A-Za-z0-9._/-]+\.log)`?/g)) {
    refs.add(match[1]);
  }
  return [...refs].sort();
}

/** 确定性生成 _qa/review-context/verify-machine-facts.md（V2 Verify 机器预核验账本） */
export async function buildVerifyMachineFacts({
  root,
  feature,
  round = 'r1',
  treeDigest = '',
  evidenceTree = '',
  qaArtifactsDigest = '',
  checklist = null,
  planText = '',
}) {
  const expectedEvidenceTree = checklist?.evidenceTree ?? evidenceTree ?? treeDigest ?? '';
  const allEvidenceFiles = await readdir(path.join(feature, 'evidence')).catch(() => []);
  const referencedLogs = extractReferencedEvidenceLogs(planText);
  const refSet = new Set(referencedLogs);
  const actualLogs = allEvidenceFiles.filter((name) => name.endsWith('.log'));
  const unreferencedCount = actualLogs.filter((name) => !refSet.has(`evidence/${name}`)).length;

  const logRows = [];
  for (const rel of referencedLogs) {
    const raw = await readFile(path.join(feature, rel), 'utf8').catch(() => null);
    if (raw === null) {
      logRows.push(`| \`${rel}\` | 缺失 | — | — | — | — |`);
      continue;
    }
    const parsed = parseRunLog(raw);
    const treeMatch = expectedEvidenceTree && parsed?.tree === expectedEvidenceTree
      ? '同树一致'
      : (parsed?.tree ? `异树(${parsed.tree.slice(0, 8)})` : '无树标记');
    const summaryText = parsed ? (summarizeLogTestCounts(parsed.body) ?? '非测试摘要日志') : '无法解析日志';
    const cmdShort = String(parsed?.command ?? '').replace(/\|/g, '\\|').slice(0, 60);
    logRows.push(`| \`${rel}\` | 存在 | ${parsed?.exit ?? '未知'} | ${treeMatch} | ${summaryText} | \`${cmdShort}\` |`);
  }


  const parsedChecklist = checklist ?? await readFile(path.join(feature, SPEC_REVIEW_CHECKLIST_FILE), 'utf8')
    .then(parseSpecReviewChecklist, () => null);
  const units = parsedChecklist?.reviewUnits ?? [];
  const requiredUnits = units.filter((u) => u.verificationStatus === 'required');
  const sampledUnits = units.filter((u) => u.verificationStatus === 'sampled');
  const inheritedUnits = units.filter((u) => u.verificationStatus === 'inherited');

  // 仅统计必审单元涉及的源码规模；不断言谓词行号——断言真实性由审查者对 assertion-slices.md 自核
  const requiredFileCountRows = [];
  const seenFiles = new Set();
  for (const unit of requiredUnits) {
    for (const srcRel of unit.sourceCandidates ?? []) {
      if (seenFiles.has(srcRel)) continue;
      seenFiles.add(srcRel);
      const inFeature = await readFile(path.join(feature, srcRel), 'utf8').catch(() => null);
      const inRepo = inFeature === null && root ? await readFile(path.join(root, srcRel), 'utf8').catch(() => null) : null;
      const sourceText = inFeature ?? inRepo ?? '';
      const totalLines = sourceText ? sourceText.split(/\r?\n/).length : 0;
      requiredFileCountRows.push(`| \`${srcRel}\` | ${totalLines} | ${sourceText ? '（须自行核对断言谓词，见 assertion-slices.md）' : '（未找到源码）'} |`);
    }
  }

  const lines = [
    `# Verify 轴活跃证据摘要与单元分层（${round} · V2）`,
    '',
    '## 1. 快照与树摘要基线（收集时摘要，由 `createRoundSnapshot` 随后锁定）',
    `- 快照目录：\`${QA_DIR}/round-snapshots/${round}\`（已通过 collect SHA-256 锁定，**禁止手跑 \`shasum\` / \`git diff\` 重验**）`,
    `- \`treeDigest\`：\`${treeDigest}\``,
    `- \`evidenceTree\`（行为证据基准树）：\`${expectedEvidenceTree || '无'}\``,
    `- \`qaArtifactsDigest\`：\`${qaArtifactsDigest}\``,
    '',
    `## 2. 活跃引用日志账本（共 ${referencedLogs.length} 份活跃日志；已屏蔽其余 ${unreferencedCount} 份未引用历史中间日志）`,
    '> 以下表格由脚本直接解析 `qa-plan.md` 实际引用的日志头与测试计数摘要。**严禁遍历或翻阅未被引用的中间过程日志**。',
    '| 日志路径 | 存在 | exitCode | 树新鲜度 | 测试计数摘要 | 命令摘要 |',
    '| --- | :---: | :---: | :---: | --- | --- |',
    ...(logRows.length ? logRows : ['| （无引用日志） | — | — | — | — | — |']),
    '',
    `## 3. 必审单元（required）源码规模（共 ${requiredUnits.length} 个单元）`,
    '> 本表只统计源码规模与是否存在，**不推测断言谓词行号**；断言真实性须由审查者对 `_qa/review-context/assertion-slices.md` 逐条自核。',
    ...(requiredFileCountRows.length
      ? ['| 源码路径 | 总行数 | 断言谓词定位 |', '| --- | ---: | --- |', ...requiredFileCountRows, '']
      : []),
    `## 4. 审查单元分层隔离声明（required=${requiredUnits.length}，sampled=${sampledUnits.length}，inherited=${inheritedUnits.length}）`,
    `- **须逐条写入 \`## 对账覆盖\`（\`required\`，仅限清单内 \`TCxx-n\` 行）**：${requiredUnits.map((u) => `\`${u.unitId ?? u.id}\`(${(u.rowIds ?? []).length}条)`).join('、') || '无'}`,
    `- **\`sampled\` 单元**：${sampledUnits.map((u) => `\`${u.unitId ?? u.id}\`(${(u.rowIds ?? []).length}条)`).join('、') || '无'}——在 \`## 抽检范围\` 写明抽检文件名与结果；其中与本次变更逻辑紧密耦合的核心文件，仍须做关键断言真实性抽查（不要机械全量重核，也不要整体跳过）`,
    ...(inheritedUnits.length ? [`- **免重填（\`inherited\`）**：${inheritedUnits.map((u) => `\`${u.unitId ?? u.id}\``).join('、')}`] : []),
    '',
  ];

  await mkdir(path.join(feature, CONTEXT_BUNDLE_DIR), { recursive: true });
  await writeFile(path.join(feature, VERIFY_MACHINE_FACTS_FILE), `${lines.join('\n')}\n`);
  return VERIFY_MACHINE_FACTS_FILE;
}
