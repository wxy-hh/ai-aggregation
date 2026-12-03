import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
/**
 * ⚠️ 仅 Claude Code 研究工具，不属于通用工作流。
 *
 * 本文件强耦合 Claude Code 宿主：会启动 `claude` CLI 派发独立审查子代理，并读取
 * `~/.claude/projects/**` 下的会话转录以解析 `api-request.params.output_config.effort`、
 * 轮数、输出 Token 与思维链字符。它仅用于离线消融实验的复现与取证，
 * **不装入 `.claude/skills/setup-qa-workflow/templates/`**，也不参与任何交付门禁。
 *
 * ⚠️ 本文件**保留实验期（2026-12-03 之前）的历史实现**，包括 `V2` 账本的「绑定精确定位」启发式
 * （`title.includes(rowId)` 子串兜底 + `findPredicateLineNear` 45 行谓词窗口）与「直接采信 / 禁止展开
 * `sampled`」指令。生产链路已按 ADR-0072 删除这些启发式与有害指令（见
 * `tooling/scripts/review-package/context-bundle.mjs`）；此处保留**仅为复现 29 次离线消融运行的
 * 历史现场**，**不得**据此回改生产代码。
 */
import path from 'node:path';
import {
  SPEC_REVIEW_CHECKLIST_FILE,
  parseRunLog,
  parseSpecReviewChecklist,
  stripDeliverySection,
} from './qa-spec-review.mjs';
import {
  QA_DIR,
  REVIEW_DIR,
  SYMBOL_INDEX_FILE,
  fileExists,
  markdownTableRows,
  normalizeRound,
} from './review-package/core.mjs';
import {
  US_TRACEABILITY_FILE,
  isTestCodePath,
  stripDiffPathPrefixes,
} from './review-package/context-bundle.mjs';

export const SUPPORTED_VARIANTS = ['G0', 'G1', 'G1v2', 'G2', 'G2v2', 'G5', 'G_combo'];

const PACKET_DIR = path.posix.join(QA_DIR, 'review-packet');
const MACHINE_VERIFY_FACTS_FILE = path.posix.join(QA_DIR, 'review-context', 'verify-machine-facts.md');
const STANDARD_BUDGET_PROFILE = {
  inlineBudgetBytes: 60 * 1024,
  singleFileFullLimitBytes: 20 * 1024,
  denseFileFullLimitBytes: 20 * 1024,
  mdDocFullLimitBytes: 12 * 1024,
  hunkContextLines: 35,
  mdHunkContextLines: 25,
  budgetLabel: '70 KB',
  includeMdToc: false,
  dedupeNewFiles: false,
  tocOnlyLargeMd: false,
  denseFullInline: false,
};
const PRIME_BUDGET_PROFILE = {
  inlineBudgetBytes: 90 * 1024,
  singleFileFullLimitBytes: 15 * 1024,
  denseFileFullLimitBytes: 70 * 1024,
  mdDocFullLimitBytes: 12 * 1024,
  hunkContextLines: 45,
  mdHunkContextLines: 35,
  budgetLabel: '90 KB',
  includeMdToc: true,
  dedupeNewFiles: true,
  tocOnlyLargeMd: true,
  denseFullInline: true,
};
const CALLEE_BUDGET_BYTES = 36 * 1024;
const CALLEE_MAX_SYMBOLS = 15;
const CALLEE_SYMBOL_MAX_LINES = 70;
const CODE_SYMBOL_INDEX_MAX_BYTES = 16 * 1024;
const LOCAL_TS_EXTS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '/index.ts', '/index.tsx', '/index.js', '/index.mjs'];

function isVerifyDiffPath(relPath) {
  const norm = String(relPath ?? '').replaceAll('\\', '/');
  return isTestCodePath(norm)
    || norm.startsWith('.scratch/')
    || /(?:^|\/)qa-plan\.md$/i.test(norm)
    || /(?:^|\/)scripts\//.test(norm);
}

/** 按 `diff --git` 将 unified diff 切分为逐文件补丁段，保留开头的提交说明注释 */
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
      const m = current.headerLine.match(/^diff --git\s+a\/(.+?)\s+b\/(.+)$/);
      if (m) filePath = m[2] !== '/dev/null' ? m[2] : m[1];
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

function mergeRanges(ranges) {
  if (!ranges.length) return [];
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const merged = [sorted[0]];
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr[0] <= prev[1] + 5) {
      prev[1] = Math.max(prev[1], curr[1]);
    } else {
      merged.push([...curr]);
    }
  }
  return merged;
}

/** 从大型 Markdown 提取前 N 条章节标题与行号，避免模型为摸结构反复分段翻页 */
function extractMarkdownToc(rawText, maxItems = 40) {
  const lines = String(rawText ?? '').split(/\r?\n/);
  const toc = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(/^(#{1,4})\s+(.+)$/);
    if (!m) continue;
    toc.push(`- L${i + 1}: ${m[1]} ${m[2].trim()}`);
    if (toc.length >= maxItems) break;
  }
  return toc;
}

/** 从大型 TS/JS 代码提取顶层导出与关键方法定义大纲，避免大文件仅凭局部窗口丢失结构视野 */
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

/** 从同文件定位 diff hunk 内调用到的本地辅助函数声明窗口（最多补充 4 个关联函数） */
function extractSameFileHelperRanges(rawText, patchText, totalLines, existingRanges) {
  const patchIds = extractDiffIdentifiers(patchText);
  if (!patchIds.size) return [];
  const lines = String(rawText ?? '').split(/\r?\n/);
  const helperRanges = [];
  const inExisting = (lineNo) => existingRanges.some(([s, e]) => lineNo >= s && lineNo <= e);

  for (let i = 0; i < lines.length; i += 1) {
    if (helperRanges.length >= 4) break;
    const m = lines[i].match(/^\s*(?:export\s+)?(?:async\s+)?(?:function\*?\s+([A-Za-z_$][A-Za-z0-9_$]*)|(?:const|let)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?\(|([A-Za-z_$][A-Za-z0-9_$]*)\s*:\s*(?:async\s*)?\([^)]*\)\s*=>)/);
    if (!m) continue;
    const name = m[1] || m[2] || m[3];
    if (!name || !patchIds.has(name) || inExisting(i + 1)) continue;
    helperRanges.push([Math.max(1, i + 1 - 5), Math.min(totalLines, i + 1 + 30)]);
  }
  return helperRanges;
}

async function buildInlineCodeSourcesSection({
  snapshotRepoDir,
  worktreeDir = null,
  codeSections,
  specRefs,
  budgetProfile = STANDARD_BUDGET_PROFILE,
}) {
  const candidates = [];
  const docSkipFiles = new Set(['CLAUDE.md', 'DESIGN.md', 'GLOSSARY.md']);
  for (const sec of codeSections) {
    if (!sec.path) continue;
    if (docSkipFiles.has(sec.path)) continue;
    let absPath = path.join(snapshotRepoDir, sec.path);
    let info = await stat(absPath).catch(() => null);
    if (!info?.isFile() && worktreeDir) {
      absPath = path.join(worktreeDir, sec.path);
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

  // 从小到大排序，优先将中小型核心源码完整内联；去重模式下优先省略新增文件与非规格大型清单正文
  candidates.sort((a, b) => a.size - b.size || a.relPath.localeCompare(b.relPath));

  let remainingBytes = budgetProfile.inlineBudgetBytes;
  const blocks = [`## 变更生产文件源码内联（来自只读快照，带精确行号，${budgetProfile.budgetLabel} 硬预算）`, ''];
  const summaryRows = [];
  const fullInlinedFiles = [];
  const windowInlinedFiles = [];
  const diffCoveredFiles = [];
  const skippedFiles = [];

  for (const item of candidates) {
    const raw = await readFile(item.absPath, 'utf8');
    const totalLines = raw.split(/\r?\n/).length;
    const isMarkdownDoc = item.relPath.toLowerCase().endsWith('.md');

    // 1. 新增文件全文已在上方 Code-only Diff 以 + 行完整呈现，避免同一内容双份贴入稀释注意力
    if (budgetProfile.dedupeNewFiles && item.isNewFile) {
      diffCoveredFiles.push(item.relPath);
      summaryRows.push(`- \`${item.relPath}\`（新增文件，全文 ${totalLines} 行已由上方 Code-only Diff 完整展示，按 +1 起算行号，不重复内联）`);
      continue;
    }

    // 2. 大型非规格 Markdown（如清单文档）：只输出章节行号 TOC，不贴 50-70KB 正文窗口
    if (isMarkdownDoc && budgetProfile.tocOnlyLargeMd && item.size > budgetProfile.mdDocFullLimitBytes) {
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

    const isHighDensityCode = !isMarkdownDoc && budgetProfile.denseFullInline && (item.changedLines >= 25 || item.hunks.length >= 3);
    const fullLimit = isMarkdownDoc
      ? budgetProfile.mdDocFullLimitBytes
      : (isHighDensityCode ? budgetProfile.denseFileFullLimitBytes : budgetProfile.singleFileFullLimitBytes);
    const contextRadius = isMarkdownDoc ? budgetProfile.mdHunkContextLines : budgetProfile.hunkContextLines;
    const canInlineFull = item.size <= fullLimit && item.size <= remainingBytes;

    if (canInlineFull) {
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
    const helperRanges = !isMarkdownDoc && budgetProfile.denseFullInline
      ? extractSameFileHelperRanges(raw, item.patch, totalLines, baseRanges)
      : [];
    const merged = mergeRanges([...baseRanges, ...helperRanges]);
    const inlinedRanges = [];
    const windowBlocks = [];
    if (isMarkdownDoc && budgetProfile.includeMdToc) {
      const toc = extractMarkdownToc(raw, 35);
      if (toc.length) {
        windowBlocks.push('#### 文档章节目录（完整行号索引）', ...toc, '');
      }
    } else if (!isMarkdownDoc && budgetProfile.denseFullInline) {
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
      if (remainingBytes <= 0 || excerptBytes > remainingBytes) {
        continue;
      }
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
      summaryRows.push(`- \`${item.relPath}\`（${budgetProfile.budgetLabel} 内联预算已满，已跳过源码内联，请直接看 Diff 与按需只读快照 ${targetLabel}，原文件 ${(item.size / 1024).toFixed(1)} KB）`);
      blocks.push(`### \`${item.relPath}\`（预算已满未内联，变动区间 ${targetLabel} / 共 ${totalLines} 行）`, '');
    }
  }

  if (specRefs?.adrPaths?.length) {
    blocks.push(
      '### Spec 引用 ADR 路径（跨文件规则仅在核对 Spec 条款时按需并行读取）',
      ...specRefs.adrPaths.map((p) => `- \`${p}\``),
      '',
    );
  }

  return {
    markdown: `${blocks[0]}\n\n${summaryRows.join('\n')}\n\n${blocks.slice(2).join('\n')}`,
    fullInlinedFiles,
    windowInlinedFiles,
    diffCoveredFiles,
    skippedFiles,
  };
}

function escapeRegExp(text) {
  return String(text ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isSourceCodeFile(relPath) {
  return /\.(?:ts|tsx|js|jsx|mjs|cjs)$/i.test(String(relPath ?? '')) && !isTestCodePath(relPath);
}

/** 提取 diff hunk 正文（排除 diff 头行）中的所有候选标识符，仅匹配被调符号 */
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
    for (const m of line.matchAll(/\b[A-Za-z_$][A-Za-z0-9_$]{3,}\b/g)) {
      ids.add(m[0]);
    }
  }
  return ids;
}

/** 解析 TS/JS 源码中的静态 import 声明（含默认、命名、别名与命名空间导入） */
function parseStaticImports(sourceText) {
  const specs = [];
  const importRe = /^\s*import\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]\s*;?/gm;
  for (const m of String(sourceText ?? '').matchAll(importRe)) {
    const clause = m[1].replace(/\s+/g, ' ').trim();
    const specifier = m[2].trim();
    const bindings = [];
    const nsMatch = clause.match(/\*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
    if (nsMatch) {
      bindings.push({ imported: '*', local: nsMatch[1], namespace: true });
    }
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

/** 从快照优先、工作树兜底读取文本文件 */
async function readRepoFilePreferred(snapshotRepoDir, worktreeDir, relPath) {
  for (const base of [snapshotRepoDir, worktreeDir].filter(Boolean)) {
    const content = await readFile(path.join(base, relPath), 'utf8').catch(() => null);
    if (content !== null) return content;
  }
  return null;
}

/** 解析本地相对路径、@/ 与 @repo/* 别名到仓内相对文件路径（排除测试文件） */
async function resolveLocalImportTarget(originFile, spec, snapshotRepoDir, worktreeDir) {
  let baseRel = null;
  if (spec.startsWith('./') || spec.startsWith('../')) {
    baseRel = path.posix.normalize(path.posix.join(path.posix.dirname(originFile), spec));
  } else if (spec.startsWith('@/')) {
    baseRel = path.posix.join('apps/web/src', spec.slice(2));
  } else {
    const pkgMatch = spec.match(/^@repo\/([a-z0-9-]+)(?:\/(.*))?$/);
    if (pkgMatch) {
      baseRel = pkgMatch[2]
        ? path.posix.join('packages', pkgMatch[1], 'src', pkgMatch[2])
        : path.posix.join('packages', pkgMatch[1], 'src', 'index.ts');
    }
  }
  if (!baseRel || baseRel.startsWith('..')) return null;

  for (const ext of LOCAL_TS_EXTS) {
    const candidate = `${baseRel}${ext}`;
    if (isTestCodePath(candidate)) continue;
    for (const base of [snapshotRepoDir, worktreeDir].filter(Boolean)) {
      const info = await stat(path.join(base, candidate)).catch(() => null);
      if (info?.isFile()) return candidate;
    }
  }
  return null;
}

/** 基于括号/花括号/分号扫描提取符号定义结束行，单符号上限 70 行 */
function findDeclarationBlockRange(lines, startIdx) {
  let depth = 0;
  let seenOpen = false;
  let quote = null;
  let escaped = false;
  let foundSemi = false;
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
        if (seenOpen && depth <= 0) {
          return { start: startIdx + 1, end: lineIdx + 1 };
        }
      } else if (ch === ';' && !seenOpen) {
        foundSemi = true;
        return {
          start: Math.max(1, startIdx - 1),
          end: Math.min(lines.length, lineIdx + 3),
        };
      }
    }
  }
  if (!foundSemi && !seenOpen) {
    return {
      start: Math.max(1, startIdx - 1),
      end: Math.min(lines.length, startIdx + 7),
    };
  }
  return { start: startIdx + 1, end: maxEndIdx + 1 };
}

/** 在目标文件内定位符号定义行，如命中 barrel re-export 则追踪一层 */
async function locateExportedSymbolInFile({
  targetRel,
  symbolName,
  snapshotRepoDir,
  worktreeDir,
  depth = 0,
}) {
  const raw = await readRepoFilePreferred(snapshotRepoDir, worktreeDir, targetRel);
  if (raw === null) return null;
  const lines = raw.split(/\r?\n/);

  const declRe = symbolName === 'default'
    ? /^\s*export\s+default\s+/
    : new RegExp(`^\\s*export\\s+(?:default\\s+)?(?:declare\\s+)?(?:async\\s+)?(?:function\\*?|const|let|var|class|interface|type|enum)\\s+${escapeRegExp(symbolName)}\\b`);
  let startIdx = lines.findIndex((ln) => declRe.test(ln));

  if (startIdx < 0 && symbolName !== 'default') {
    const localDeclRe = new RegExp(`^\\s*(?:declare\\s+)?(?:async\\s+)?(?:function\\*?|const|let|var|class|interface|type|enum)\\s+${escapeRegExp(symbolName)}\\b`);
    const reExportNamed = new RegExp(`\\bexport\\s*\\{[^}]*\\b${escapeRegExp(symbolName)}\\b`);
    if (lines.some((ln) => reExportNamed.test(ln))) {
      startIdx = lines.findIndex((ln) => localDeclRe.test(ln));
    }
  }

  if (startIdx >= 0) {
    const range = findDeclarationBlockRange(lines, startIdx);
    const excerpt = formatNumberedExcerpt(raw, range.start, range.end);
    return {
      filePath: targetRel,
      symbol: symbolName,
      startLine: excerpt.startLine,
      endLine: excerpt.endLine,
      content: excerpt.content,
    };
  }

  // 若目标是 barrel 文件，尝试追踪一层 re-export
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
          const subRel = await resolveLocalImportTarget(targetRel, namedFrom[2], snapshotRepoDir, worktreeDir);
          if (subRel) {
            const traced = await locateExportedSymbolInFile({
              targetRel: subRel,
              symbolName: nextSym,
              snapshotRepoDir,
              worktreeDir,
              depth: 1,
            });
            if (traced) return traced;
          }
        }
      }
      const starFrom = ln.match(/^\s*export\s+\*\s+from\s+['"]([^'"]+)['"]/);
      if (starFrom) {
        const subRel = await resolveLocalImportTarget(targetRel, starFrom[1], snapshotRepoDir, worktreeDir);
        if (subRel) {
          const traced = await locateExportedSymbolInFile({
            targetRel: subRel,
            symbolName,
            snapshotRepoDir,
            worktreeDir,
            depth: 1,
          });
          if (traced) return traced;
        }
      }
    }
  }
  return null;
}

/** 第三层 A：从快照与基线确定性摘录改动代码块调用到的 1 跳本地符号定义（≤36KB / ≤15 符号） */
async function buildOneHopCalleeContext({
  worktreeDir,
  snapshotRepoDir,
  codeSections,
  fullInlinedFiles = [],
}) {
  const fullInlinedSet = new Set(fullInlinedFiles);
  const seenKey = new Set();
  const excerpts = [];
  let remainingBytes = CALLEE_BUDGET_BYTES;

  for (const sec of codeSections) {
    if (!sec.path || !isSourceCodeFile(sec.path)) continue;
    const rawOrigin = await readRepoFilePreferred(snapshotRepoDir, worktreeDir, sec.path);
    if (!rawOrigin) continue;

    const diffIds = extractDiffIdentifiers(sec.patch);
    if (!diffIds.size) continue;

    const imports = parseStaticImports(rawOrigin);
    for (const imp of imports) {
      if (excerpts.length >= CALLEE_MAX_SYMBOLS || remainingBytes <= 512) break;
      const resolvedTarget = await resolveLocalImportTarget(sec.path, imp.specifier, snapshotRepoDir, worktreeDir);
      if (!resolvedTarget || fullInlinedSet.has(resolvedTarget)) continue;

      for (const b of imp.bindings) {
        if (excerpts.length >= CALLEE_MAX_SYMBOLS || remainingBytes <= 512) break;
        if (b.namespace) continue;
        if (!diffIds.has(b.local) && !diffIds.has(b.imported)) continue;
        const symbolLookup = b.imported === 'default' ? 'default' : b.imported;
        const dedup = `${resolvedTarget}#${symbolLookup === 'default' ? b.local : symbolLookup}`;
        if (seenKey.has(dedup)) continue;

        const located = await locateExportedSymbolInFile({
          targetRel: resolvedTarget,
          symbolName: symbolLookup,
          snapshotRepoDir,
          worktreeDir,
        });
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
        excerpts.push({
          symbol: b.local,
          filePath: located.filePath,
          startLine: located.startLine,
          endLine: located.endLine,
          blockText,
        });
      }
    }
  }

  const lines = [
    '## 1 跳直接被调依赖摘录（改动代码块调用到的本地符号定义，已从快照/基线自动提取）',
    '',
  ];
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

/** 第三层 B：净化 Code 包中的符号索引（物理移除测试命中行，并为跨文件生产 Caller 附加 ±3 行上下文微切片） */
async function buildCodeScopedSymbolIndex({
  worktreeDir,
  snapshotRepoDir,
  symbolIndexText,
}) {
  const raw = String(symbolIndexText ?? '').trim();
  if (!raw) return { markdown: '', callerSliceCount: 0 };

  const blocks = raw.split(/\n(?=## `)/);
  const header = blocks[0] ?? '# 符号引用索引（symbol-index · Code-only）';
  const bodyBlocks = blocks.slice(1);
  if (!bodyBlocks.length) {
    return { markdown: header, callerSliceCount: 0 };
  }

  const outLines = [
    '# 符号引用索引与 1 跳跨文件调用上下文（已物理屏蔽测试命中）',
    '',
    '> 已移除测试命中锚点以严守正交隔离；对每个改动导出符号的跨文件生产引用自动附带 `±3` 行调用微切片。',
    '',
  ];
  let totalBytes = Buffer.byteLength(outLines.join('\n'), 'utf8');
  let callerSliceCount = 0;

  for (const blk of bodyBlocks) {
    const cleanLines = blk
      .split(/\r?\n/)
      .filter((ln) => !ln.startsWith('- 测试代码命中：'));
    const prodLine = cleanLines.find((ln) => ln.startsWith('- 生产代码命中（跨文件）：')) ?? '';
    const anchors = [];
    for (const m of prodLine.matchAll(/`([^`:\n]+):(\d+)`/g)) {
      const fp = m[1];
      const lineNo = Number(m[2]);
      if (!fp || !Number.isFinite(lineNo) || isTestCodePath(fp) || fp.startsWith('.scratch/')) continue;
      anchors.push({ filePath: fp, lineNo });
      if (anchors.length >= 4) break;
    }

    const sliceParts = [];
    for (const anc of anchors) {
      const content = await readRepoFilePreferred(snapshotRepoDir, worktreeDir, anc.filePath);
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

/** 扫描 r2+ 待复核编号在上一轮报告或前序 Code 审查原文中的仓库定位文件，供 delta 之外只读补入 */
async function collectPendingCodeFiles({ featureDir, roundNum, pendingIds = [] }) {
  if (roundNum <= 1 || !pendingIds.length) return [];
  const reviewDirAbs = path.join(featureDir, REVIEW_DIR);
  const entries = await readdir(reviewDirAbs).catch(() => []);
  const pendingSet = new Set(pendingIds);
  const files = new Set();

  for (const name of entries.sort()) {
    if (!/^r\d+-code\.md$/.test(name)) continue;
    const text = await readFile(path.join(reviewDirAbs, name), 'utf8').catch(() => '');
    const lines = text.split(/\r?\n/);
    let currentMatch = false;
    for (const line of lines) {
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
        if (rel && !rel.startsWith('.scratch/') && !isTestCodePath(rel)) {
          files.add(rel);
        }
      }
    }
  }
  return [...files].sort();
}

async function collectSpecAdrsFromSnapshot(snapshotRepoDir, specText) {
  const adrPaths = [];
  for (const match of String(specText ?? '').matchAll(/docs\/adr\/[^\s`'")\]】}）>,，;；]+?\.md/g)) {
    const rel = path.posix.normalize(match[0].replaceAll('\\', '/'));
    if (await fileExists(path.join(snapshotRepoDir, rel))) {
      adrPaths.push(rel);
    }
  }
  return [...new Set(adrPaths)].sort();
}

function extractDispatchMeta(dispatchText) {
  const binding = dispatchText.match(/^QA_REVIEW_BINDING:\s*(.+)$/m)?.[1]?.trim() ?? '';
  const nonce = dispatchText.match(/^QA_REVIEW_NONCE:\s*(.+)$/m)?.[1]?.trim() ?? '';
  const sealBlock = dispatchText.match(/## seal 封存速查卡[\s\S]*$/)?.[0]?.trim() ?? '';
  const rulesSection = dispatchText.match(/## 判定准则与红线（必遵）[\s\S]*?(?=\n## )/)?.[0]?.trim() ?? '';
  const numberingSection = dispatchText.match(/## 编号约束、收敛规则与待复核任务[\s\S]*?(?=\n## )/)?.[0]?.trim() ?? '';
  const relocationSection = dispatchText.match(/## ⚠️ 锚点移位重点核对[\s\S]*?(?=\n## )/)?.[0]?.trim() ?? '';
  return { binding, nonce, sealBlock, rulesSection, numberingSection, relocationSection };
}

function rewriteDispatchToPushPacket({ dispatchText, axis, featureRel, round, packetRel, mode = 'standard', closureSummaryLines = [] }) {
  const meta = extractDispatchMeta(dispatchText);
  const rawRel = `${REVIEW_DIR}/${round}-${axis}.md`;
  const isPrime = mode === 'prime';
  const lines = [
    `# ${axis === 'code' ? 'Code' : 'Verify'} 轴独立审查派发包（${round} · ${isPrime ? 'V1_Balanced 去重闭合单文件包' : 'Push-First 单文件包'}）`,
    '',
    `QA_REVIEW_BINDING: ${meta.binding}`,
    `QA_REVIEW_NONCE: ${meta.nonce}`,
    '',
    '## 唯一权威入口（一步直达）',
    `1. **直接完整读取本轴单文件自包含审查包**：\`${featureRel}/${packetRel}\``,
    isPrime
      ? '   - 该文件已按去重控体积策略闭合组装：简报、Spec、Code-only Diff（含新增文件全文）、核心改动源码、大文件结构大纲与关联窗口、1 跳被调依赖定义、去测试化的 1 跳 Caller 微切片及输出骨架。'
      : '   - 该文件已完整内联简报、Spec、符号索引、Code-only Diff、预算内关键源码与骨架。',
    isPrime
      ? '   - **严格收敛作用域、防循环核验与守卫全字段审计**：① 严禁重读已内联源码或 Diff 已全展示的新增文件，亦无需手动跑 `diff -q`/`git status` 重验快照（`collect` 已做 SHA-256 锁定）；② 对 Spec 声明的 Out-of-Scope 条目与未改动层（未修改的 UI 组件或未触及的服务端目录），除非当前 Diff 直接修改其调用契约，否则不做全链路深挖，确需核对某条跨层背景前提时**每条最多合并并行查证 1 次、严禁反复多轮追查同一背景前提**；③ 核查每个契约/Spec 守卫与早期 `return` 分支时，须逐一核对条件本身**与返回对象所有字段取值（是否漏置 `null`/空值或意外回落）**；④ 核清改动文件与全部 US/不变量后立即收口落盘并从仓库根目录执行 `--dry-run` 与 `seal`。'
      : '   - **一跳有限探索边界**：优先基于本包完成审计；仅在核对改动函数的**直接调用方（1 跳）**或未内联函数签名时，合并并行读取 **≤ 3 批**快照文件，**严禁沿 2 跳以上调用链或未改动 UI 页面/路由展开开放式 grep 漫游**。',
    ...closureSummaryLines,
    `2. 核完全部 US 与不变量后立即将完整审查原文写入 \`${featureRel}/${rawRel}\`，并按下方速查卡先 \`--dry-run\` 预检再正式 \`seal\`。`,
    '',
  ];
  if (meta.rulesSection) lines.push(meta.rulesSection, '');
  if (meta.numberingSection) lines.push(meta.numberingSection, '');
  if (meta.relocationSection) lines.push(meta.relocationSection, '');
  if (meta.sealBlock) lines.push(meta.sealBlock, '');
  return lines.join('\n');
}

/** 变量 V1 / V1_Prime（仅作用于 Code 轴：物理剔除测试 diff + 预算内源码内联；Prime 模式下不切碎枢纽源码并补齐双向 1 跳闭合语义） */
async function applyV1PushPacket({ worktreeDir, featureRel, round, manifest, mode = 'standard' }) {
  const isPrime = mode === 'prime';
  const budgetProfile = isPrime ? PRIME_BUDGET_PROFILE : STANDARD_BUDGET_PROFILE;
  const featureDir = path.join(worktreeDir, featureRel);
  const roundNum = Number(round.slice(1));
  const initialAxes = new Set(manifest.initialReviewAxes ?? ['code', 'verify']);
  const useDeltaForCode = roundNum > 1 && !initialAxes.has('code') && manifest.deltaPackage;
  const pendingIds = Array.isArray(manifest.pendingCodeIds) ? manifest.pendingCodeIds : [];

  const snapFeatureDir = path.join(featureDir, QA_DIR, 'round-snapshots', round, 'feature');
  const snapRepoDir = path.join(featureDir, QA_DIR, 'round-snapshots', round, 'repo');

  const [
    briefText,
    specText,
    traceText,
    symbolIndexText,
    skeletonCodeText,
    fullDiffText,
    deltaDiffText,
    codeDispatchText,
  ] = await Promise.all([
    readFile(path.join(featureDir, QA_DIR, 'review-brief.md'), 'utf8').catch(() => ''),
    readFile(path.join(snapFeatureDir, 'spec.md'), 'utf8').catch(() => ''),
    readFile(path.join(snapFeatureDir, US_TRACEABILITY_FILE), 'utf8').catch(() => ''),
    readFile(path.join(featureDir, SYMBOL_INDEX_FILE), 'utf8').catch(() => ''),
    readFile(path.join(featureDir, QA_DIR, 'skeleton-code.md'), 'utf8').catch(() => ''),
    readFile(path.join(featureDir, QA_DIR, 'review-package.diff'), 'utf8').catch(() => ''),
    readFile(path.join(featureDir, QA_DIR, 'review-package-delta.diff'), 'utf8').catch(() => ''),
    readFile(path.join(featureDir, QA_DIR, 'review-dispatch', `${round}-code.md`), 'utf8').catch(() => ''),
  ]);

  const adrPaths = await collectSpecAdrsFromSnapshot(snapRepoDir, specText);
  const packetDirAbs = path.join(featureDir, PACKET_DIR);
  await mkdir(packetDirAbs, { recursive: true });

  // 生成 Code 轴单文件包（物理剔除全部测试与 QA 产物 diff）
  const codeDiffSource = useDeltaForCode ? deltaDiffText : fullDiffText;
  const parsedCodeDiff = splitUnifiedDiffByFile(codeDiffSource, worktreeDir);
  const codeSections = parsedCodeDiff.sections.filter((s) => !s.isVerify);
  const excludedTestFiles = parsedCodeDiff.sections.filter((s) => s.isVerify).map((s) => s.path).filter(Boolean);

  // Prime 模式在 r2+ 额外把待复核历史定位文件补入只读内联候选，避免为核旧位置跨包查找
  const extraPendingFiles = isPrime
    ? await collectPendingCodeFiles({ featureDir, roundNum, pendingIds })
    : [];
  const presentCodePaths = new Set(codeSections.map((s) => s.path).filter(Boolean));
  const mergedCodeCandidates = [
    ...codeSections,
    ...extraPendingFiles
      .filter((rel) => !presentCodePaths.has(rel))
      .map((rel) => ({ path: rel, patch: '', hunks: [], isVerify: false })),
  ];

  const inlineResult = await buildInlineCodeSourcesSection({
    snapshotRepoDir: snapRepoDir,
    worktreeDir: isPrime ? worktreeDir : null,
    codeSections: mergedCodeCandidates,
    specRefs: { adrPaths },
    budgetProfile,
  });

  const calleeContext = isPrime
    ? await buildOneHopCalleeContext({
        worktreeDir,
        snapshotRepoDir: snapRepoDir,
        codeSections,
        fullInlinedFiles: [...inlineResult.fullInlinedFiles, ...inlineResult.diffCoveredFiles],
      })
    : null;

  const scopedSymbol = isPrime
    ? await buildCodeScopedSymbolIndex({
        worktreeDir,
        snapshotRepoDir: snapRepoDir,
        symbolIndexText,
      })
    : { markdown: symbolIndexText.trim(), callerSliceCount: 0 };

  const closureSummaryLines = isPrime
    ? [
        '## 本包已预组装闭合清单',
        `- **已全文内联改动源码（禁止再次 \`Read\`/\`sed\`/\`grep\` 重读）**：${inlineResult.fullInlinedFiles.length ? inlineResult.fullInlinedFiles.map((f) => `\`${f}\``).join('、') : '无'}`,
        ...(inlineResult.diffCoveredFiles.length ? [`- **已由 Diff 展示全文的新增文件（不重复内联）**：${inlineResult.diffCoveredFiles.map((f) => `\`${f}\``).join('、')}`] : []),
        ...(inlineResult.windowInlinedFiles.length ? [`- **已按章节/结构大纲与窗口内联**：${inlineResult.windowInlinedFiles.map((f) => `\`${f}\``).join('、')}`] : []),
        `- **已自动摘录 1 跳直接被调依赖**：${calleeContext?.extractedCallees.length ? calleeContext.extractedCallees.map((c) => `\`${c}\``).join('、') : '无额外跨文件依赖'}`,
        `- **已附 ±3 行 Caller 调用上下文**：${scopedSymbol.callerSliceCount} 处跨文件生产命中（测试命中已物理屏蔽）`,
        `- **已物理剔除的 Verify 侧文件（严禁 Code 轴读取）**：${excludedTestFiles.length ? excludedTestFiles.map((f) => `\`${f}\``).join('、') : '无'}`,
        '- **守卫与早期 return 审计纪律**：核查每个契约/Spec 规则的条件守卫与早期 `return` 分支时，须逐字段核对返回值全部属性（如 `null` / 不可计算占位 / 错误字段）是否与 Spec 一致，禁止只看条件不看返回字段。',
        '- **操作与防循环护栏**：禁止对未改动子系统做全仓 grep 漫游；对 Spec 声明的 Out-of-Scope 条目与未改动层背景前提每条最多合并并查 1 次（严禁反复多轮追查同一前提），无需手动重验快照完整性；核清改动范围与全部 US/不变量后立即停止发散、落盘并从仓库根目录执行 `--dry-run` 与 `seal`。',
        '',
      ]
    : [];

  const codeMeta = extractDispatchMeta(codeDispatchText);
  const codePacketLines = [
    `# Code 轴单文件自包含审查包（${round}${isPrime ? ' · V1_Balanced 去重闭合' : ''}）`,
    '',
    `QA_REVIEW_BINDING: ${codeMeta.binding}`,
    `QA_REVIEW_NONCE: ${codeMeta.nonce}`,
    '',
    isPrime
      ? '> **去重控体积闭合契约（V1_Balanced）**：本包已去重预推送简报、Spec、Code-only Diff（含新增文件全文）、高改动密度核心源码（低密度大文件仅给结构大纲+变动窗口，大清单文档仅给目录）、1 跳被调依赖定义、去测试化的 1 跳 Caller 微切片与输出骨架。**严禁重复读取已内联/Diff 已全展示文件或手动重验快照，对 Out-of-Scope 与未改动层背景前提每条最多并查 1 次、严禁反复追查**；核查守卫/早期 return 时务必检查返回对象全部字段；核清改动范围与 US/不变量后立即落盘并从仓库根目录执行 `--dry-run` 与 `seal`。'
      : '> **合并读序与一跳有限探索契约**：本包已完整内联简报、Spec、符号索引、**已物理剔除全部测试文件的 Code-only Diff**、核心源码与输出骨架。请优先基于本包完成审计；仅在核对改动函数的**直接调用方（1 跳）**或未内联函数签名时，合并并行读取 **≤ 3 批**关键快照文件，**严禁沿 2 跳以上调用链或未改动 UI 页面/路由展开开放式 grep 漫游**。核完全部 US 与不变量后立即落盘并 `seal`。',
    '',
    ...closureSummaryLines,
    codeMeta.rulesSection,
    '',
    codeMeta.numberingSection,
    '',
    ...(codeMeta.relocationSection ? [codeMeta.relocationSection, ''] : []),
    '---',
    '',
    briefText.trim(),
    '',
    '---',
    '',
    '## 唯一事实源：spec.md（只读快照）',
    '',
    specText.trim(),
    '',
  ];
  if (traceText.trim()) {
    codePacketLines.push('---', '', '## US 实现映射：us-traceability.md', '', traceText.trim(), '');
  }
  if (scopedSymbol.markdown.trim()) {
    codePacketLines.push('---', '', scopedSymbol.markdown.trim(), '');
  }
  codePacketLines.push(
    '---',
    '',
    `## Code-only Diff（${useDeltaForCode ? '相邻快照增量' : '首审基线'}；已物理剔除 ${excludedTestFiles.length} 个测试/QA 文件）`,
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
    ...(calleeContext ? ['---', '', calleeContext.markdown.trim(), ''] : []),
    '---',
    '',
    '## 输出骨架（直接按此格式写入 `review/' + `${round}-code.md` + '`）',
    '',
    skeletonCodeText.trim(),
    '',
    '---',
    '',
    codeMeta.sealBlock,
    '',
  );

  const codePacketRel = path.posix.join(PACKET_DIR, `${round}-code.md`);
  await writeFile(path.join(featureDir, codePacketRel), `${codePacketLines.join('\n')}\n`);

  // 仅重写 Code 轴派发包指向单文件审查包（Verify 轴不再生成 PushPacket）
  if (codeDispatchText) {
    await writeFile(
      path.join(featureDir, QA_DIR, 'review-dispatch', `${round}-code.md`),
      rewriteDispatchToPushPacket({
        dispatchText: codeDispatchText,
        axis: 'code',
        featureRel,
        round,
        packetRel: codePacketRel,
        mode,
        closureSummaryLines,
      }),
    );
  }
}

/** 扫描测试文件或过程脚本中的所有测试/标记声明及其内部断言行号 */
function scanTestDeclarations(fileText) {
  const lines = String(fileText ?? '').split(/\r?\n/);
  const declarations = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const match = line.match(/^\s*(?:it|test)\s*(?:\.[A-Za-z]+)?\s*\(\s*(['"`])(.+?)\1/);
    if (match) {
      declarations.push({ title: match[2].trim(), lineNumber: i + 1 });
    }
  }
  return { totalTests: declarations.length, declarations, totalLines: lines.length };
}

function findPredicateLineNear(fileText, startLine, maxOffset = 45) {
  const lines = String(fileText ?? '').split(/\r?\n/);
  const end = Math.min(lines.length, startLine + maxOffset);
  for (let ln = startLine; ln <= end; ln += 1) {
    if (/\b(?:expect|assert|strictEqual|deepStrictEqual|throw)\b/.test(lines[ln - 1])) {
      return ln;
    }
  }
  return startLine;
}

/** 从 qa-plan.md 提取所有显式引用的 evidence/*.log 路径（排除交付验证段中的待执行行） */
function extractReferencedEvidenceLogs(planText) {
  const refs = new Set();
  for (const m of String(planText ?? '').matchAll(/`?(evidence\/[A-Za-z0-9._/-]+\.log)`?/g)) {
    refs.add(m[1]);
  }
  return [...refs].sort();
}

/** 变量 V2（Node.js <200ms 确定性核验账本 + 屏蔽未引用中间日志 + 隔离 sampled 展开） */
async function applyV2MachineVerifyFacts({ worktreeDir, featureRel, round, manifest }) {
  const featureDir = path.join(worktreeDir, featureRel);
  const snapFeatureDir = path.join(featureDir, QA_DIR, 'round-snapshots', round, 'feature');
  const snapRepoDir = path.join(featureDir, QA_DIR, 'round-snapshots', round, 'repo');

  const [planText, checklistRaw, verifyDispatchText] = await Promise.all([
    readFile(path.join(snapFeatureDir, 'qa-plan.md'), 'utf8').catch(() => ''),
    readFile(path.join(snapFeatureDir, SPEC_REVIEW_CHECKLIST_FILE), 'utf8').catch(() => null),
    readFile(path.join(featureDir, QA_DIR, 'review-dispatch', `${round}-verify.md`), 'utf8').catch(() => ''),
  ]);
  const checklist = checklistRaw ? parseSpecReviewChecklist(checklistRaw) : null;
  const expectedEvidenceTree = checklist?.evidenceTree ?? manifest.treeDigest ?? '';

  // 1. 统计 evidence/ 总数并仅核验 qa-plan 引用的活跃日志
  const allEvidenceFiles = await readdir(path.join(featureDir, 'evidence')).catch(() => []);
  const referencedLogs = extractReferencedEvidenceLogs(planText);
  const refSet = new Set(referencedLogs);
  const unreferencedCount = Math.max(0, allEvidenceFiles.length - refSet.size);

  const logRows = [];
  for (const rel of referencedLogs) {
    const abs = path.join(featureDir, rel);
    const raw = await readFile(abs, 'utf8').catch(() => null);
    if (raw === null) {
      logRows.push(`| \`${rel}\` | 缺失 | — | — | — | — |`);
      continue;
    }
    const parsed = parseRunLog(raw);
    const treeMatch = expectedEvidenceTree && parsed.tree === expectedEvidenceTree
      ? '同树一致'
      : (parsed.tree ? `异树(${parsed.tree.slice(0, 8)})` : '无树标记');
    const summaryText = parsed.testCounts
      ? `files=${parsed.testCounts.files ?? '-'} pass=${parsed.testCounts.passed ?? '-'} fail=${parsed.testCounts.failed ?? '-'}`
      : '非测试摘要日志';
    const cmdShort = String(parsed.command ?? '').replace(/\|/g, '\\|').slice(0, 60);
    logRows.push(`| \`${rel}\` | 存在 | ${parsed.exit ?? '未知'} | ${treeMatch} | ${summaryText} | \`${cmdShort}\` |`);
  }

  // 2. 扫描执行记录，核对 required 单元源码绑定精确行号与 it()/test() 总计数
  const execRows = markdownTableRows(stripDeliverySection(planText), /^## 执行记录\s*$/, ['用例']);
  const execByRowId = new Map();
  for (const cells of execRows) {
    if (cells.length >= 5) {
      execByRowId.set(`${cells[0]}-${cells[1]}`, {
        status: cells[2],
        evidence: cells[3],
        binding: cells[4],
      });
    }
  }

  const units = checklist?.reviewUnits ?? [];
  const requiredUnits = units.filter((u) => u.verificationStatus === 'required');
  const sampledUnits = units.filter((u) => u.verificationStatus === 'sampled');
  const inheritedUnits = units.filter((u) => u.verificationStatus === 'inherited');

  const sourceCache = new Map();
  const scanSource = async (relPath) => {
    if (sourceCache.has(relPath)) return sourceCache.get(relPath);
    const inFeature = await readFile(path.join(snapFeatureDir, relPath), 'utf8').catch(() => null);
    const inRepo = inFeature === null ? await readFile(path.join(snapRepoDir, relPath), 'utf8').catch(() => null) : null;
    const text = inFeature ?? inRepo ?? '';
    const info = text ? { text, ...scanTestDeclarations(text) } : { text: '', totalTests: 0, declarations: [], totalLines: 0 };
    sourceCache.set(relPath, info);
    return info;
  };

  const bindingCheckRows = [];
  const requiredFileCountRows = [];
  const seenFiles = new Set();

  for (const unit of requiredUnits) {
    const candidates = unit.sourceCandidates ?? [];
    for (const srcRel of candidates) {
      const scanned = await scanSource(srcRel);
      if (!seenFiles.has(srcRel)) {
        seenFiles.add(srcRel);
        requiredFileCountRows.push(`| \`${srcRel}\` | ${scanned.totalLines} | ${scanned.totalTests} |`);
      }
    }

    for (const rowId of unit.rowIds ?? []) {
      const exec = execByRowId.get(rowId);
      const bindMatch = String(exec?.binding ?? '').match(/^`([^`]+)`\s*›\s*(.+)$/);
      if (bindMatch) {
        const [, bFile, bTitle] = bindMatch;
        const scanned = await scanSource(bFile);
        const normTitle = bTitle.replace(/[`'"‘’“”]/g, '').replace(/\s+/g, ' ').trim();
        const found = scanned.declarations.find((d) => d.title.replace(/[`'"‘’“”]/g, '').replace(/\s+/g, ' ').trim() === normTitle)
          ?? scanned.declarations.find((d) => d.title.includes(rowId));
        if (found) {
          const predLine = findPredicateLineNear(scanned.text, found.lineNumber);
          bindingCheckRows.push(`| ${rowId} | 命中 | \`${bFile}:${found.lineNumber}\`（断言谓词 \`${bFile}:${predLine}\`） | ${exec?.evidence ?? '—'} |`);
        } else {
          bindingCheckRows.push(`| ${rowId} | 未命中标题 | \`${bFile}\` | ${exec?.evidence ?? '—'} |`);
        }
      } else {
        bindingCheckRows.push(`| ${rowId} | 过程脚本/非单测绑定 | ${candidates.map((c) => `\`${c}\``).join('、') || '—'} | ${exec?.evidence ?? '—'} |`);
      }
    }
  }

  const lines = [
    `# Verify 轴机器预核验账本（${round} · V2）`,
    '',
    '## 1. 快照与树摘要完整性（机器校验通过）',
    `- 快照目录：\`${QA_DIR}/round-snapshots/${round}\`（已通过 collect SHA-256 锁定，**禁止手跑 \`shasum\` / \`git diff\` 重验**）`,
    `- \`treeDigest\`：\`${manifest.treeDigest}\``,
    `- \`evidenceTree\`（行为证据基准树）：\`${expectedEvidenceTree || '无'}\``,
    `- \`qaArtifactsDigest\`：\`${manifest.qaArtifactsDigest}\``,
    '',
    `## 2. 活跃引用日志账本（共 ${referencedLogs.length} 份活跃日志；已屏蔽其余 ${unreferencedCount} 份未引用历史中间日志）`,
    '> 以下表格由脚本直接解析 `qa-plan.md` 实际引用的日志头与汇总数字。**严禁遍历或翻阅未被引用的中间过程日志**。',
    '| 日志路径 | 存在 | exitCode | 树新鲜度 | 测试计数摘要 | 命令摘要 |',
    '| --- | :---: | :---: | :---: | --- | --- |',
    ...(logRows.length ? logRows : ['| （无引用日志） | — | — | — | — | — |']),
    '',
    `## 3. 必审单元（required）源码规模与绑定精确定位（共 ${requiredUnits.length} 个单元）`,
    ...(requiredFileCountRows.length
      ? [
          '| 源码路径 | 总行数 | 源码 `it()/test()` 总数 |',
          '| --- | ---: | ---: |',
          ...requiredFileCountRows,
          '',
        ]
      : []),
    ...(bindingCheckRows.length
      ? [
          '| 断言编号 | 绑定定位 | 精确源码锚点与谓词行 | 执行记录证据 |',
          '| --- | :---: | --- | --- |',
          ...bindingCheckRows,
          '',
        ]
      : []),
    `## 4. 审查单元分层隔离声明（required=${requiredUnits.length}，sampled=${sampledUnits.length}，inherited=${inheritedUnits.length}）`,
    `- **须逐条写入 \`## 对账覆盖\`（\`required\`）**：${requiredUnits.map((u) => `\`${u.unitId ?? u.id}\`(${(u.rowIds ?? []).length}条)`).join('、') || '无'}`,
    `- **仅写入 \`## 抽检范围\` 单行汇总（\`sampled\`，禁止展开进 \`## 对账覆盖\`）**：${sampledUnits.map((u) => `\`${u.unitId ?? u.id}\`(${(u.rowIds ?? []).length}条)`).join('、') || '无'}`,
    ...(inheritedUnits.length ? [`- **免重填（\`inherited\`）**：${inheritedUnits.map((u) => `\`${u.unitId ?? u.id}\``).join('、')}`] : []),
    '',
  ];

  await mkdir(path.join(featureDir, QA_DIR, 'review-context'), { recursive: true });
  await writeFile(path.join(featureDir, MACHINE_VERIFY_FACTS_FILE), `${lines.join('\n')}\n`);

  // 仅更新 Verify 派发包，保留 Code 派发包原貌
  if (verifyDispatchText) {
    const updatedVerifyDispatch = verifyDispatchText.replace(
      '## 推荐读序（从轻量数据包起步）\n',
      [
        '## 推荐读序（从机器核验账本与轻量数据包起步）',
        `0. **Verify 机器预核验账本（必先读取，直接采信日志存在性、exitCode、树哈希与计数）**：\`${featureRel}/${MACHINE_VERIFY_FACTS_FILE}\``,
        '   - **禁止**遍历 `evidence/` 目录或手工统计已屏蔽的中间日志；`sampled` 单元禁止展开写入 `## 对账覆盖`；把精力集中在 `required` 单元断言谓词的可证伪性与假绿反证上。',
      ].join('\n') + '\n',
    );
    await writeFile(path.join(featureDir, QA_DIR, 'review-dispatch', `${round}-verify.md`), updatedVerifyDispatch);
  }
}

/** 变量 V5（r2+ 移除全量基线 diff 备查引导，聚焦 delta 与 pendingIds） */
async function applyV5FocusedR2({ worktreeDir, featureRel, round, manifest }) {
  const roundNum = Number(round.slice(1));
  if (roundNum <= 1) return;
  const initialAxes = new Set(manifest.initialReviewAxes ?? []);

  const featureDir = path.join(worktreeDir, featureRel);
  const briefPath = path.join(featureDir, QA_DIR, 'review-brief.md');
  const briefText = await readFile(briefPath, 'utf8').catch(() => null);
  if (briefText) {
    const cleanedBrief = briefText
      .replace(/；全量基线见\s*`_qa\/review-package\.diff`\s*按需查证/g, '（增量聚焦：禁回扫全量基线 diff）');
    await writeFile(briefPath, cleanedBrief);
  }

  for (const axis of ['code', 'verify']) {
    if (initialAxes.has(axis)) continue;
    for (const relTarget of [
      path.join(featureDir, QA_DIR, 'review-dispatch', `${round}-${axis}.md`),
      path.join(featureDir, PACKET_DIR, `${round}-${axis}.md`),
    ]) {
      const targetText = await readFile(relTarget, 'utf8').catch(() => null);
      if (!targetText) continue;

      let updated = targetText
        .replace(new RegExp(`；基线备查\\s*${featureRel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/_qa/review-package\\.diff`, 'g'), '（增量聚焦：禁止回扫全量基线 diff）')
        .replace(/；全量基线见\s*`_qa\/review-package\.diff`\s*按需查证/g, '（增量聚焦：禁止回扫全量基线 diff）')
        .replace(/；基线备查\s*[^\n]*review-package\.diff/g, '（增量聚焦：禁止回扫全量基线 diff）');

      const focusRule = '- **增量聚焦约束（V5）**：仅围绕 `_qa/review-package-delta.diff` 与本轮待复核编号（`pendingIds`）做精准增量审查，禁止回扫未变动的全量基线 diff；仅当审 delta 时自然撞见真实阻断缺陷，才允许起新号并标明 `来源：r1 漏检`。';
      if (!updated.includes('增量聚焦约束（V5）')) {
        updated = updated.replace(/(-\s*\*\*r2\+ 收敛规则\*\*：[^\n]*\n)/, `$1${focusRule}\n`);
      }
      await writeFile(relTarget, updated);
    }
  }
}

/** 根据消融实验组名或启用的开关列表改造当轮审查包（零修改生产代码） */
export async function applyReviewVariant({
  worktreeDir,
  featureRel,
  round,
  variant = 'G0',
  enabledVariants = null,
  manifest,
  challenge,
}) {
  const normalizedRound = normalizeRound(round);
  const active = new Set(enabledVariants ?? (
    variant === 'G0' ? []
      : (variant === 'G1' || variant === 'G1v2') ? ['V1']
        : (variant === 'G2' || variant === 'G2v2') ? ['V2']
          : variant === 'G5' ? ['V5']
            : variant === 'G_combo' ? ['V1_PRIME', 'V2', 'V5']
              : (() => { throw new Error(`未知变体：${variant}`); })()
  ));

  if (active.has('V2')) {
    await applyV2MachineVerifyFacts({ worktreeDir, featureRel, round: normalizedRound, manifest, challenge });
  }
  if (active.has('V1_PRIME')) {
    await applyV1PushPacket({ worktreeDir, featureRel, round: normalizedRound, manifest, challenge, mode: 'prime' });
  } else if (active.has('V1')) {
    await applyV1PushPacket({ worktreeDir, featureRel, round: normalizedRound, manifest, challenge, mode: 'standard' });
  }
  if (active.has('V5')) {
    await applyV5FocusedR2({ worktreeDir, featureRel, round: normalizedRound, manifest, challenge });
  }
}

export function isVariantUsingPushPacket(variant, enabledVariants = null, axis = null) {
  if (axis && axis !== 'code') return false;
  if (Array.isArray(enabledVariants)) {
    return enabledVariants.includes('V1') || enabledVariants.includes('V1_PRIME');
  }
  return variant === 'G1' || variant === 'G1v2' || variant === 'G_combo';
}
