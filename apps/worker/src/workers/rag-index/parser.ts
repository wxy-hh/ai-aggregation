/**
 * RAG 文档解析、切块与应用层分词器
 *
 * 核心设计契约：
 * 1. 解析器选择：调用方按显式 SourceFormat 分流；fileName 只保留 Word/表格标题、工作簿上下文与错误语义
 * 2. PDF：提取各页文本并记录实际页码（pageNumber，1-based），若文件损坏抛出明确的致命中文异常
 * 3. Markdown：扫描标题结构并维护标题栈，产出 headingPath（例如「一级标题 > 二级标题」）
 * 4. TXT：按自然段落与语义切块
 * 5. 语义切块器：基于 RecursiveCharacterTextSplitter（500~800 tokens，约 10% 重叠）
 * 6. 应用层中文分词：统一由 @repo/text 的索引端入口提供，空格分隔写入 contentSegmented
 */

import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import { PDFParse } from 'pdf-parse';
import {
  RAG_CHUNK_CONFIG,
  estimateTokenCount,
  type DocumentOutline,
  type DocumentParseCoverage,
  type PagesParseCoverage,
  type SourceFormat,
} from '@repo/shared';
import { SegmentationUnavailableError, segmentForIndex } from '@repo/text';
import { parseDocxBuffer } from './docx-parser';
import { parseTableBuffer, parseCsvString } from './table-parser';
import { buildDocumentOutline } from './outline-extractor';

// 中英混合 Token 估算的唯一事实源已迁入 @repo/shared (C1)，此处转出口保持既有引用路径不变
export { estimateTokenCount };

/**
 * 文档解析可选增强参数（默认全关以保持 800/80 基线不变，工单 20）
 */
export interface ParseDocumentOptions {
  /** 开启时仅向 contentSegmented 词法索引追加文件名与 headingPath 分词，绝不改动 content 原文与向量化输入 */
  enhanceLexicalWithHeading?: boolean;
  /** 参与词法增强的可选文件名 */
  fileName?: string;
}

/**
 * 带有可选完整 Markdown 提纯快照、层级大纲树与覆盖统计的切片集合 (ADR-0036 / 工单 20)
 */
export type ParsedDocumentChunks = ParsedChunk[] & {
  fullMarkdown?: string;
  outline?: DocumentOutline;
  coverage?: DocumentParseCoverage;
};

/**
 * 文档解析与切块产生的切片结构
 */
export interface ParsedChunk {
  chunkIndex: number;
  content: string;
  contentSegmented: string;
  headingPath: string | null;
  pageNumber: number | null;
  tokenCount: number;
  /** 表格工作表名（表格文档可选） */
  sheetName?: string;
  /** 表格数据行区间（如 "1-20"） */
  rowRange?: string;
  /** 表格列区间（如 "C1-C16"） */
  columnRange?: string;
}

/**
 * 文档解析错误，isFatal 表示确定性不可重试的致命错误（如文件损坏、空内容）
 */
export class DocumentParseError extends Error {
  constructor(
    message: string,
    public readonly isFatal: boolean = true
  ) {
    super(message);
    this.name = 'DocumentParseError';
  }
}

/**
 * 解析 Markdown 围栏代码块开围栏标记（0-3 个前导空格，至少 3 个 ` 或 ~）
 */
function parseMarkdownFenceOpen(line: string): { char: '`' | '~'; length: number } | null {
  const match = line.match(/^ {0,3}(`{3,}|~{3,})/);
  if (!match) return null;
  const marker = match[1]!;
  return { char: marker[0] as '`' | '~', length: marker.length };
}

/**
 * 判断当前行是否闭合给定的围栏代码块（同字符且长度 >= 开围栏长度，后续仅空白）
 */
function isMarkdownFenceClose(line: string, fence: { char: '`' | '~'; length: number }): boolean {
  const match = line.match(/^ {0,3}(`{3,}|~{3,})\s*$/);
  if (!match) return false;
  const marker = match[1]!;
  return marker[0] === fence.char && marker.length >= fence.length;
}

/**
 * 构造词法索引文本；仅当显式开启 enhanceLexicalWithHeading 时才追加文件名与章节路径分词
 */
function buildLexicalSegmentedText(
  content: string,
  headingPath: string | null,
  options?: ParseDocumentOptions
): string {
  const base = segmentForIndex(content);
  if (!options?.enhanceLexicalWithHeading) {
    return base;
  }
  const extraParts: string[] = [];
  if (options.fileName?.trim()) {
    extraParts.push(options.fileName.trim());
  }
  if (headingPath?.trim()) {
    extraParts.push(headingPath.trim());
  }
  if (extraParts.length === 0) {
    return base;
  }
  const extraSeg = segmentForIndex(extraParts.join(' '));
  return extraSeg ? `${base} ${extraSeg}`.trim() : base;
}

/**
 * Markdown 章节扫描与标题层级提取（完整围栏状态机，代码围栏内 # 注释绝不成章节）
 */
export interface MarkdownSection {
  headingPath: string | null;
  text: string;
}

export function extractMarkdownSections(markdown: string): MarkdownSection[] {
  const lines = markdown.split(/\r?\n/);
  const sections: MarkdownSection[] = [];
  const headingStack: Array<{ level: number; text: string }> = [];
  let currentLines: string[] = [];
  let activeFence: { char: '`' | '~'; length: number } | null = null;

  function getHeadingPath(): string | null {
    if (headingStack.length === 0) return null;
    return headingStack.map((h) => h.text).join(' > ');
  }

  function flushCurrent() {
    const text = currentLines.join('\n').trim();
    if (text) {
      sections.push({
        headingPath: getHeadingPath(),
        text,
      });
    }
    currentLines = [];
  }

  for (const line of lines) {
    if (activeFence) {
      currentLines.push(line);
      if (isMarkdownFenceClose(line, activeFence)) {
        activeFence = null;
      }
      continue;
    }

    const openedFence = parseMarkdownFenceOpen(line);
    if (openedFence) {
      activeFence = openedFence;
      currentLines.push(line);
      continue;
    }

    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      flushCurrent();
      const level = headingMatch[1].length;
      const headingText = headingMatch[2].trim();
      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      headingStack.push({ level, text: headingText });
    } else {
      currentLines.push(line);
    }
  }

  flushCurrent();
  return sections;
}

/**
 * 默认文本切块器单例
 */
const textSplitter = new RecursiveCharacterTextSplitter({
  chunkSize: RAG_CHUNK_CONFIG.chunkSize, // 800
  chunkOverlap: RAG_CHUNK_CONFIG.chunkOverlap, // 80 (~10%)
  separators: ['\n\n', '\n', '。', '！', '？', '；', ' ', ''],
});

/**
 * 解析并切分 PDF 缓冲区（附带页面覆盖统计 coverage.pages）
 */
export async function parsePdfBuffer(
  buffer: Buffer
): Promise<ParsedChunk[] & { coverage?: DocumentParseCoverage }> {
  let result;
  try {
    const parser = new PDFParse({ data: buffer });
    result = await parser.getText();
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new DocumentParseError(`PDF 文件损坏或格式不正确，无法解析: ${msg}`, true);
  }

  if (!result || !result.pages || result.pages.length === 0) {
    throw new DocumentParseError('PDF 文件未包含任何有效页面', true);
  }

  const chunks: ParsedChunk[] = [];
  let chunkIndex = 0;
  const emptyPages: number[] = [];
  const includedPageNums: number[] = [];

  for (const page of result.pages) {
    const pageText = (page.text || '').trim();
    if (!pageText) {
      emptyPages.push(page.num);
      continue;
    }

    includedPageNums.push(page.num);
    // 对单页文本执行切块
    const splitTexts = await textSplitter.splitText(pageText);
    for (const piece of splitTexts) {
      const trimmed = piece.trim();
      if (!trimmed) continue;

      chunks.push({
        chunkIndex: chunkIndex++,
        content: trimmed,
        contentSegmented: segmentForIndex(trimmed),
        headingPath: null,
        pageNumber: page.num,
        tokenCount: estimateTokenCount(trimmed),
      });
    }
  }

  if (chunks.length === 0) {
    throw new DocumentParseError(
      'PDF 未包含有效文本内容（可能为纯图片扫描件，暂不支持 OCR）',
      true
    );
  }

  const reasons: string[] = [];
  if (emptyPages.length > 0) {
    reasons.push(`第 ${emptyPages.join('、')} 页未提取到有效文本（可能为空白页或扫描图片页）`);
  }
  const pagesCoverage: PagesParseCoverage = {
    totalPages: result.pages.length,
    includedPages: includedPageNums.length,
    emptyPages,
    omittedPages: [...emptyPages],
    reasons,
  };
  const coverage: DocumentParseCoverage = {
    status: emptyPages.length > 0 ? 'partial' : 'full',
    sheets: [],
    pages: pagesCoverage,
    chunks: {
      generated: chunks.length,
      omitted: 0,
      maxChunksLimit: 0,
    },
    omissionReasons: reasons,
    fullTableExtremumSafe: emptyPages.length === 0,
  };

  return Object.assign(chunks, { coverage });
}

/**
 * 解析并切分 Markdown 字符串（保留 800/80 基线，可选标题词法增强默认关闭）
 */
export async function parseMarkdownString(
  content: string,
  options?: ParseDocumentOptions
): Promise<ParsedChunk[]> {
  const trimmedAll = content.trim();
  if (!trimmedAll) {
    throw new DocumentParseError('Markdown 文档内容为空', true);
  }

  const sections = extractMarkdownSections(content);
  if (sections.length === 0) {
    throw new DocumentParseError('Markdown 文档未提取到有效内容', true);
  }

  const chunks: ParsedChunk[] = [];
  let chunkIndex = 0;

  for (const section of sections) {
    const splitTexts = await textSplitter.splitText(section.text);
    for (const piece of splitTexts) {
      const trimmed = piece.trim();
      if (!trimmed) continue;

      chunks.push({
        chunkIndex: chunkIndex++,
        content: trimmed,
        contentSegmented: buildLexicalSegmentedText(trimmed, section.headingPath, options),
        headingPath: section.headingPath,
        pageNumber: null,
        tokenCount: estimateTokenCount(trimmed),
      });
    }
  }

  if (chunks.length === 0) {
    throw new DocumentParseError('Markdown 文档切块后结果为空', true);
  }

  return chunks;
}

/**
 * 解析并切分 TXT 字符串
 */
export async function parseTxtString(content: string): Promise<ParsedChunk[]> {
  const trimmedAll = content.trim();
  if (!trimmedAll) {
    throw new DocumentParseError('TXT 文档内容为空', true);
  }

  const splitTexts = await textSplitter.splitText(content);
  const chunks: ParsedChunk[] = [];
  let chunkIndex = 0;

  for (const piece of splitTexts) {
    const trimmed = piece.trim();
    if (!trimmed) continue;

    chunks.push({
      chunkIndex: chunkIndex++,
      content: trimmed,
      contentSegmented: segmentForIndex(trimmed),
      headingPath: null,
      pageNumber: null,
      tokenCount: estimateTokenCount(trimmed),
    });
  }

  if (chunks.length === 0) {
    throw new DocumentParseError('TXT 文档切块后结果为空', true);
  }

  return chunks;
}

/**
 * 统一文档解析入口：只按显式 SourceFormat 分流到对应解析器。
 * fileName 仅作为 Word/表格的标题、工作簿上下文与错误语义，绝不参与解析器选择。
 */
export async function parseDocument(
  buffer: Buffer,
  fileName: string,
  sourceFormat: SourceFormat,
  options?: ParseDocumentOptions
): Promise<ParsedDocumentChunks> {
  try {
    switch (sourceFormat) {
      case 'pdf': {
        const chunks = await parsePdfBuffer(buffer);
        return Object.assign(chunks, {
          fullMarkdown: undefined,
          outline: undefined,
          coverage: chunks.coverage,
        });
      }

      case 'docx': {
        const { chunks, fullMarkdown } = await parseDocxBuffer(buffer, fileName);
        const outline = buildDocumentOutline(fullMarkdown, chunks);
        return Object.assign(chunks, { fullMarkdown, outline });
      }

      case 'xlsx': {
        const { chunks, fullMarkdown, coverage } = await parseTableBuffer(buffer, fileName);
        return Object.assign(chunks, { fullMarkdown, outline: undefined, coverage });
      }

      case 'csv': {
        const { chunks, fullMarkdown, coverage } = await parseCsvString(
          buffer.toString('utf-8'),
          fileName
        );
        return Object.assign(chunks, { fullMarkdown, outline: undefined, coverage });
      }

      case 'md': {
        const textContent = buffer.toString('utf-8');
        const chunks = await parseMarkdownString(textContent, {
          ...options,
          fileName: options?.fileName ?? fileName,
        });
        const outline = buildDocumentOutline(textContent, chunks);
        return Object.assign(chunks, { fullMarkdown: textContent, outline });
      }

      case 'txt': {
        const textContent = buffer.toString('utf-8');
        const chunks = await parseTxtString(textContent);
        return Object.assign(chunks, { fullMarkdown: textContent, outline: undefined });
      }

      case 'unknown':
        throw new DocumentParseError(
          `不支持的文件格式: ${fileName}，仅支持 PDF、Markdown、TXT、Word 与表格文件`,
          true
        );
    }
  } catch (error) {
    if (error instanceof SegmentationUnavailableError) {
      throw new DocumentParseError('中文分词不可用，文档索引终止', true);
    }
    throw error;
  }
}
