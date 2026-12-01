import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  ASSERTION_SLICES_FILE,
  CONTEXT_BUNDLE_DIR,
  SLICE_MAX_LINES,
  SYMBOL_INDEX_FILE,
  SYMBOL_INDEX_MAX_BYTES,
  fileExists,
  git,
  markdownTableRows,
  stripDeliverySection,
  typedError,
} from './core.mjs';
import { splitMarkdownRow } from '../qa-spec-review.mjs';

export const US_TRACEABILITY_FILE = 'us-traceability.md';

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
