/**
 * 结构化表格 (.xlsx / .csv) 解析与表头上下文注入器 (ADR-0029 / 工单 20)
 *
 * 核心设计契约：
 * 1. 多工作表分治：跳过空表，按有效工作表独立组织切块，headingPath 格式化为「工作簿 > 工作表」
 * 2. 表头上下文注入：每个切片均为独立合法的 Markdown 表格，首部注入工作簿、工作表、行列范围及完整表头
 * 3. 严格 RFC 4180 CSV 状态机：正确处理 UTF-8 BOM、双引号内逗号、字段内换行、"" 转义与 CRLF/LF，绝不错配行
 * 4. 宽表无静默裁剪：废除 15 列静默截断，最多收录 maxColumnsPerTable (64) 列；
 *    优先完整行紧凑表达保留在同切片；当单行超宽/超 chunkTargetTokens 需拆列时，
 *    每列段必须重复注入工作表名、原始行号（行 #N）、首列主键/关联键、筛选关键列与当前列区间表头
 * 5. 如实覆盖披露：返回结构化 DocumentParseCoverage，任何截断均置 status='partial'、fullTableExtremumSafe=false，
 *    并在 Markdown 明确提示「部分收录，未覆盖所有相关行前不得宣称全表极值」
 */

import * as XLSX from 'xlsx';
import {
  RAG_TABLE_CONFIG,
  estimateTokenCount,
  type DocumentParseCoverage,
  type SheetParseCoverage,
} from '@repo/shared';
import { segmentForIndex } from '@repo/text';
import { ParsedChunk, DocumentParseError } from './parser';

export interface TableParseResult {
  chunks: ParsedChunk[];
  fullMarkdown: string;
  coverage: DocumentParseCoverage;
}

const PARTIAL_EXTREMUM_WARNING =
  '部分收录，未覆盖所有相关行前不得宣称全表极值。';

/**
 * 清洗单元格文本，防止破坏 Markdown 表格的行列对齐
 */
function sanitizeCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  const str = String(val).trim();
  if (!str) return '';
  // 替换换行符为空格，转义管道符 |
  return str.replace(/\r?\n+/g, ' ').replace(/\|/g, '\\|');
}

/**
 * 格式化单行数组为 Markdown 表格行
 */
function toMarkdownRow(cells: string[]): string {
  return `| ${cells.join(' | ')} |`;
}

/**
 * 生成 Markdown 表头对齐分隔行
 */
function toSeparatorRow(columnCount: number): string {
  const seps = Array.from({ length: columnCount }, () => ':---');
  return `| ${seps.join(' | ')} |`;
}

/**
 * 严格遵循 RFC 4180 的 CSV 状态机解析器
 * 支持 UTF-8 BOM 剥离、双引号内逗号、字段内换行、"" 转义与 CRLF/LF/CR 换行符
 */
export function parseRfc4180Csv(csvContent: string): string[][] {
  const input = csvContent.startsWith('\uFEFF') ? csvContent.slice(1) : csvContent;
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;

    if (inQuotes) {
      if (ch === '"') {
        const next = input[i + 1];
        if (next === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"' && currentField.length === 0) {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentField);
      currentField = '';
    } else if (ch === '\r') {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
      if (input[i + 1] === '\n') {
        i++;
      }
    } else if (ch === '\n') {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  // 落盘最后一个字段与最后一行
  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  return rows;
}

/**
 * 判断表头列名是否为常见筛选关键列，用于在超宽拆列时重复保留同行的关键筛选上下文
 */
function isFilterKeyHeader(header: string): boolean {
  if (!header) return false;
  return /(状态|类型|类别|分类|部门|区域|地区|城市|标签|筛选|等级|阶段|status|type|category|region|filter|group)/i.test(
    header
  );
}

/**
 * 为超宽表规划拆列区间：每个区间固定保留行号列（由调用方拼入）+ 首列主键/关联键 + 筛选关键列（上限 2 列）
 */
function buildColumnSegments(
  headers: string[],
  rowKeyCount: number,
  sampleDataRows: string[][]
): { segments: number[][]; needsSplit: boolean } {
  const colCount = headers.length;
  const maxInline = RAG_TABLE_CONFIG.maxInlineColumns;

  // 若列数 <= 内联阈值，且单行估算 token 不超目标预算，保持完整行不拆列
  const maxSingleRowTokens = sampleDataRows.reduce(
    (max, r) => Math.max(max, estimateTokenCount(r.join(' '))),
    0
  );
  const needsSplit =
    colCount > maxInline &&
    maxSingleRowTokens > Math.max(120, Math.floor(RAG_TABLE_CONFIG.chunkTargetTokens * 0.45));

  if (!needsSplit) {
    return {
      segments: [Array.from({ length: colCount }, (_, i) => i)],
      needsSplit: false,
    };
  }

  const fixedKeyIndices: number[] = [];
  for (let i = 0; i < Math.min(rowKeyCount, colCount); i++) {
    fixedKeyIndices.push(i);
  }
  for (let i = rowKeyCount; i < colCount && fixedKeyIndices.length < rowKeyCount + 2; i++) {
    if (isFilterKeyHeader(headers[i] || '')) {
      fixedKeyIndices.push(i);
    }
  }
  const fixedSet = new Set(fixedKeyIndices);
  const remainingIndices: number[] = [];
  for (let i = 0; i < colCount; i++) {
    if (!fixedSet.has(i)) {
      remainingIndices.push(i);
    }
  }

  const payloadColumnsPerSegment = Math.max(4, maxInline - fixedKeyIndices.length - 1);
  const segments: number[][] = [];
  for (let offset = 0; offset < remainingIndices.length; offset += payloadColumnsPerSegment) {
    const slice = remainingIndices.slice(offset, offset + payloadColumnsPerSegment);
    segments.push([...fixedKeyIndices, ...slice]);
  }
  if (segments.length === 0) {
    segments.push([...fixedKeyIndices]);
  }
  return { segments, needsSplit: true };
}

/**
 * 格式化列区间定位标签（如 "C1-C16"）
 */
function formatColumnRange(colIndices: number[]): string {
  if (colIndices.length === 0) return '';
  const nonEmpty = colIndices.map((idx) => idx + 1).sort((a, b) => a - b);
  return `C${nonEmpty[0]}-C${nonEmpty[nonEmpty.length - 1]}`;
}

/**
 * 针对单个二维数据表进行自包含切块、宽表行身份保真与覆盖统计
 */
function processSingleSheetData(
  sheetName: string,
  rawRows: unknown[][],
  fileName: string,
  startChunkIndex: number,
  globalChunkCount: { count: number; omittedChunks: number }
): { chunks: ParsedChunk[]; sheetMarkdown: string; coverage: SheetParseCoverage } {
  // 1. 基础空表检查
  if (!rawRows || rawRows.length === 0) {
    return {
      chunks: [],
      sheetMarkdown: '',
      coverage: {
        name: sheetName,
        totalRows: 0,
        includedRows: 0,
        omittedRows: 0,
        totalColumns: 0,
        includedColumns: 0,
        omittedColumns: 0,
        columnSplit: false,
        reasons: [],
      },
    };
  }

  // 2. 清洗每一行、统计原始最大列数，并过滤全空行
  let rawMaxColumns = 0;
  const cleanedAllRows: string[][] = [];
  for (const row of rawRows) {
    if (!Array.isArray(row)) continue;
    const cleaned = row.map(sanitizeCell);
    if (cleaned.some((cell) => cell.length > 0)) {
      if (cleaned.length > rawMaxColumns) {
        rawMaxColumns = cleaned.length;
      }
      cleanedAllRows.push(cleaned);
    }
  }

  // 至少需要一行表头和一行数据
  if (cleanedAllRows.length <= 1) {
    return {
      chunks: [],
      sheetMarkdown: '',
      coverage: {
        name: sheetName,
        totalRows: 0,
        includedRows: 0,
        omittedRows: 0,
        totalColumns: rawMaxColumns,
        includedColumns: 0,
        omittedColumns: 0,
        columnSplit: false,
        reasons: [],
      },
    };
  }

  // 3. 列上限控制（maxColumnsPerTable，替代原 15 列静默裁剪）
  const maxCols = RAG_TABLE_CONFIG.maxColumnsPerTable;
  const totalColumns = Math.max(rawMaxColumns, cleanedAllRows[0]!.length);
  const effectiveColumnCount = Math.min(totalColumns, maxCols);
  const omittedColumns = Math.max(0, totalColumns - effectiveColumnCount);
  const isColumnTruncated = omittedColumns > 0;

  const padAndSlice = (row: string[]): string[] => {
    const out = row.slice(0, effectiveColumnCount);
    while (out.length < effectiveColumnCount) out.push('');
    return out;
  };

  const headers = padAndSlice(cleanedAllRows[0]!);
  const allDataRows = cleanedAllRows.slice(1).map(padAndSlice);
  const totalRows = allDataRows.length;

  // 4. 数据行截断防线（最大 500 行有效数据）
  let dataRows = allDataRows;
  let isRowTruncated = false;
  if (dataRows.length > RAG_TABLE_CONFIG.maxRowsPerSheet) {
    dataRows = dataRows.slice(0, RAG_TABLE_CONFIG.maxRowsPerSheet);
    isRowTruncated = true;
  }

  const reasons: string[] = [];
  if (isRowTruncated) {
    reasons.push(
      `工作表「${sheetName || fileName}」共 ${totalRows} 行有效数据，仅收录前 ${RAG_TABLE_CONFIG.maxRowsPerSheet} 行（遗漏 ${totalRows - dataRows.length} 行）`
    );
  }
  if (isColumnTruncated) {
    reasons.push(
      `工作表「${sheetName || fileName}」共 ${totalColumns} 列，超过上限 ${maxCols} 列（遗漏 ${omittedColumns} 列）`
    );
  }

  // 5. 组装当前工作表的完整 Markdown（供全文抽屉呈现）
  const separator = toSeparatorRow(effectiveColumnCount);
  const headerRowStr = toMarkdownRow(headers);
  const fullRowsMarkdown = [
    sheetName
      ? `### 表格: ${fileName} (工作表: ${sheetName})`
      : `### 表格: ${fileName}`,
    headerRowStr,
    separator,
    ...dataRows.map((r) => toMarkdownRow(r)),
  ];
  if (isRowTruncated) {
    fullRowsMarkdown.push(
      `\n> 提示: 该表格数据量已达上限，仅收录前 ${RAG_TABLE_CONFIG.maxRowsPerSheet} 行核心数据。${PARTIAL_EXTREMUM_WARNING}`
    );
  }
  if (isColumnTruncated) {
    fullRowsMarkdown.push(
      `\n> 提示: 该表格列数达 ${totalColumns} 列，超出上限 ${maxCols} 列（遗漏 ${omittedColumns} 列）。${PARTIAL_EXTREMUM_WARNING}`
    );
  }

  // 6. 规划列段（完整行优先，超宽且超预算时拆列并重复保留行号 + 主键 + 筛选关键列）
  const { segments, needsSplit } = buildColumnSegments(
    headers,
    RAG_TABLE_CONFIG.rowKeyColumns,
    dataRows
  );
  const headingPath = sheetName ? `${fileName} > ${sheetName}` : fileName;

  const chunks: ParsedChunk[] = [];
  const includedRowNumbers = new Set<number>();

  // 遍历每个列段组装独立切片
  for (let segIdx = 0; segIdx < segments.length; segIdx++) {
    const colIndices = segments[segIdx]!;
    const columnRange = formatColumnRange(colIndices);
    const segHeaders = needsSplit
      ? ['行号', ...colIndices.map((idx) => headers[idx] || `列${idx + 1}`)]
      : colIndices.map((idx) => headers[idx] || `列${idx + 1}`);
    const segHeaderRow = toMarkdownRow(segHeaders);
    const segSeparator = toSeparatorRow(segHeaders.length);

    let currentGroupRows: Array<{ rowNum: number; cells: string[] }> = [];
    let currentGroupTokens = 0;

    const flushGroup = (isLastGroupOfSheet: boolean) => {
      if (currentGroupRows.length === 0) return;

      if (globalChunkCount.count >= RAG_TABLE_CONFIG.maxChunksPerDocument) {
        globalChunkCount.omittedChunks++;
        currentGroupRows = [];
        currentGroupTokens = 0;
        return;
      }

      const startRowNum = currentGroupRows[0]!.rowNum;
      const endRowNum = currentGroupRows[currentGroupRows.length - 1]!.rowNum;
      const rowRange = startRowNum === endRowNum ? `${startRowNum}` : `${startRowNum}-${endRowNum}`;

      const contextParts = [
        `工作簿: ${fileName}`,
        ...(sheetName ? [`工作表: ${sheetName}`] : []),
        `记录 ${startRowNum}~${endRowNum}`,
        ...(needsSplit ? [`列段 ${columnRange} (${segIdx + 1}/${segments.length})`] : []),
      ];
      const contextPrefix = `> ${contextParts.join(' | ')}`;

      const tableLines = [
        contextPrefix,
        '',
        segHeaderRow,
        segSeparator,
        ...currentGroupRows.map((entry) => {
          const cells = needsSplit
            ? [`行 #${entry.rowNum}`, ...colIndices.map((idx) => entry.cells[idx] ?? '')]
            : colIndices.map((idx) => entry.cells[idx] ?? '');
          return toMarkdownRow(cells);
        }),
      ];

      if (isLastGroupOfSheet && (isRowTruncated || isColumnTruncated)) {
        const noticeParts: string[] = [];
        if (isRowTruncated) {
          noticeParts.push(`仅收录前 ${RAG_TABLE_CONFIG.maxRowsPerSheet} 行核心数据`);
        }
        if (isColumnTruncated) {
          noticeParts.push(`仅收录前 ${maxCols} 列（共 ${totalColumns} 列）`);
        }
        tableLines.push(
          '',
          `> 提示: 该表格数据量已达上限，${noticeParts.join('，')}。${PARTIAL_EXTREMUM_WARNING}`
        );
      }

      const chunkContent = tableLines.join('\n');
      chunks.push({
        chunkIndex: startChunkIndex + chunks.length,
        content: chunkContent,
        contentSegmented: segmentForIndex(chunkContent),
        headingPath,
        pageNumber: null,
        tokenCount: estimateTokenCount(chunkContent),
        sheetName: sheetName || undefined,
        rowRange,
        columnRange,
      });

      for (const entry of currentGroupRows) {
        includedRowNumbers.add(entry.rowNum);
      }
      globalChunkCount.count++;
      currentGroupRows = [];
      currentGroupTokens = 0;
    };

    for (let i = 0; i < dataRows.length; i++) {
      const row = dataRows[i]!;
      const rowNum = i + 1;
      const projectedCells = needsSplit
        ? [`行 #${rowNum}`, ...colIndices.map((idx) => row[idx] ?? '')]
        : colIndices.map((idx) => row[idx] ?? '');
      const rowTokens = estimateTokenCount(projectedCells.join(' '));

      if (
        currentGroupRows.length > 0 &&
        currentGroupTokens + rowTokens > RAG_TABLE_CONFIG.chunkTargetTokens
      ) {
        flushGroup(false);
      }

      currentGroupRows.push({ rowNum, cells: row });
      currentGroupTokens += rowTokens;
    }

    if (currentGroupRows.length > 0) {
      flushGroup(segIdx === segments.length - 1);
    }
  }

  const includedRows = includedRowNumbers.size;
  const omittedRows = Math.max(0, totalRows - includedRows);
  if (omittedRows > 0 && !isRowTruncated) {
    reasons.push(
      `工作表「${sheetName || fileName}」因单文档切片上限 ${RAG_TABLE_CONFIG.maxChunksPerDocument}，实际收录 ${includedRows}/${totalRows} 行（遗漏 ${omittedRows} 行）`
    );
  }
  if (globalChunkCount.omittedChunks > 0) {
    fullRowsMarkdown.push(
      `\n> 提示: 该表格生成切片数已达上限 ${RAG_TABLE_CONFIG.maxChunksPerDocument}（遗漏约 ${globalChunkCount.omittedChunks} 个切片）。${PARTIAL_EXTREMUM_WARNING}`
    );
  }

  return {
    chunks,
    sheetMarkdown: fullRowsMarkdown.join('\n'),
    coverage: {
      name: sheetName || fileName,
      totalRows,
      includedRows,
      omittedRows,
      totalColumns,
      includedColumns: effectiveColumnCount,
      omittedColumns,
      columnSplit: needsSplit,
      reasons,
    },
  };
}

/**
 * 汇总多工作表的文档级解析覆盖统计
 */
function buildTableCoverage(
  sheetCoverages: SheetParseCoverage[],
  generatedChunks: number,
  omittedChunks: number
): DocumentParseCoverage {
  const omissionReasons: string[] = [];
  let hasOmission = omittedChunks > 0;

  for (const sheet of sheetCoverages) {
    if (sheet.omittedRows > 0 || sheet.omittedColumns > 0) {
      hasOmission = true;
    }
    for (const reason of sheet.reasons) {
      omissionReasons.push(reason);
    }
  }

  if (omittedChunks > 0) {
    omissionReasons.push(
      `单文档切片总数已达上限 ${RAG_TABLE_CONFIG.maxChunksPerDocument}，另有约 ${omittedChunks} 个切片未收录`
    );
  }

  return {
    status: hasOmission ? 'partial' : 'full',
    sheets: sheetCoverages,
    chunks: {
      generated: generatedChunks,
      omitted: omittedChunks,
      maxChunksLimit: RAG_TABLE_CONFIG.maxChunksPerDocument,
    },
    omissionReasons,
    fullTableExtremumSafe: !hasOmission,
  };
}

/**
 * 解析 Excel (.xlsx) 缓冲区
 */
export async function parseTableBuffer(
  buffer: Buffer,
  fileName: string
): Promise<TableParseResult> {
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(buffer, {
      type: 'buffer',
      cellDates: true,
      dense: true,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new DocumentParseError(`Excel 文件损坏或格式不正确，无法解析: ${msg}`, true);
  }

  if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
    throw new DocumentParseError('Excel 文件未包含任何有效工作表', true);
  }

  const allChunks: ParsedChunk[] = [];
  const allSheetMarkdowns: string[] = [];
  const sheetCoverages: SheetParseCoverage[] = [];
  const globalChunkCount = { count: 0, omittedChunks: 0 };

  for (const sheetName of workbook.SheetNames) {
    const worksheet = workbook.Sheets[sheetName];
    if (!worksheet) continue;

    const rawRows = XLSX.utils.sheet_to_json<unknown[]>(worksheet, {
      header: 1,
      raw: false,
      defval: '',
    });

    if (globalChunkCount.count >= RAG_TABLE_CONFIG.maxChunksPerDocument) {
      const nonEmptyRows = rawRows.filter(
        (row) => Array.isArray(row) && row.some((cell) => sanitizeCell(cell).length > 0)
      );
      if (nonEmptyRows.length > 1) {
        const totalRows = nonEmptyRows.length - 1;
        const totalColumns = nonEmptyRows.reduce(
          (max, row) => Math.max(max, Array.isArray(row) ? row.length : 0),
          0
        );
        globalChunkCount.omittedChunks++;
        sheetCoverages.push({
          name: sheetName,
          totalRows,
          includedRows: 0,
          omittedRows: totalRows,
          totalColumns,
          includedColumns: 0,
          omittedColumns: totalColumns,
          columnSplit: false,
          reasons: [
            `因前序工作表已达单文档切片上限 ${RAG_TABLE_CONFIG.maxChunksPerDocument}，工作表「${sheetName}」整体未收录`,
          ],
        });
      }
      continue;
    }

    const { chunks, sheetMarkdown, coverage } = processSingleSheetData(
      sheetName,
      rawRows,
      fileName,
      allChunks.length,
      globalChunkCount
    );

    if (chunks.length > 0) {
      allChunks.push(...chunks);
      allSheetMarkdowns.push(sheetMarkdown);
      sheetCoverages.push(coverage);
    }
  }

  if (allChunks.length === 0) {
    throw new DocumentParseError('Excel 文档未提取到有效数据行', true);
  }

  const coverage = buildTableCoverage(
    sheetCoverages,
    allChunks.length,
    globalChunkCount.omittedChunks
  );
  const fullMarkdown = allSheetMarkdowns.join('\n\n---\n\n');

  return {
    chunks: allChunks,
    fullMarkdown,
    coverage,
  };
}

/**
 * 解析 CSV 字符串（使用严格 RFC 4180 状态机，杜绝引号/逗号/换行错配）
 */
export async function parseCsvString(
  csvContent: string,
  fileName: string
): Promise<TableParseResult> {
  const withoutBom = csvContent.startsWith('\uFEFF') ? csvContent.slice(1) : csvContent;
  if (!withoutBom.trim()) {
    throw new DocumentParseError('CSV 文件内容为空', true);
  }

  const rawRows = parseRfc4180Csv(withoutBom);
  if (rawRows.length === 0) {
    throw new DocumentParseError('CSV 文件未包含有效内容', true);
  }

  const globalChunkCount = { count: 0, omittedChunks: 0 };
  const { chunks, sheetMarkdown, coverage: sheetCoverage } = processSingleSheetData(
    '',
    rawRows,
    fileName,
    0,
    globalChunkCount
  );

  if (chunks.length === 0) {
    throw new DocumentParseError('CSV 文档未提取到有效数据行', true);
  }

  const coverage = buildTableCoverage(
    [sheetCoverage],
    chunks.length,
    globalChunkCount.omittedChunks
  );

  return {
    chunks,
    fullMarkdown: sheetMarkdown,
    coverage,
  };
}
