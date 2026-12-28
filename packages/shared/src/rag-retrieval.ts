/**
 * RAG 知识检索传输与视图契约 (ADR-0030 / ARCH-CK-01)
 *
 * 规范服务端向客户端、Agent 工具及调试台透出的标准数据结构：
 * 1. 规范来源物理锚点 CitationAnchor；
 * 2. 规范检索融合切片 RetrievedChunk 与耗时指标 RetrievalStats；
 * 3. 规范两路召回明细展示投影（去除存储层私有字段，词法明细同时输出名次与原始分）；
 * 4. 彻底阻断客户端越过 Transport Seam 对服务器内部实现类型的直接依赖。
 */

/**
 * 引用最小定位可核验状态 (ADR-0106)
 * - verifiable：具备文档标识、合法正整数版本及可用位置信息，可联网核验
 * - unverifiable：缺少必要标识、合法正整数版本或可用位置信息，不得以同名文档替代
 */
export type CitationLocatorStatus = 'verifiable' | 'unverifiable';

/**
 * 结构化引用来源物理锚点 (ADR-0025 / ADR-0106)
 */
export interface CitationAnchor {
  /** 知识库唯一标识（可选，历史消息可能缺失） */
  knowledgeBaseId?: string;
  /** 文档唯一标识 */
  documentId: string;
  /** 文档名称 */
  documentName: string;
  /** 文档版本号 */
  documentVersion: number;
  /** 页码（PDF/扫描件有效，无则为 null） */
  pageNumber: number | null;
  /** 章节层级路径（Markdown 标题路径，无则为 null） */
  headingPath: string | null;
  /** 切片在文档中的全局序号 (0-based) */
  chunkIndex: number;
  /** 超长切片拆分后的子段序号（0-based，工单 10） */
  subSegmentIndex?: number;
  /** 超长切片拆分后的子段总数（工单 10） */
  subSegmentCount?: number;
  /** 命中或复用该证据的工具调用 ID 列表（工单 10） */
  callIds?: string[];
  /** 表格工作表名称（工单 10） */
  sheetName?: string;
  /** 表格行范围（工单 10，如 "2-15"） */
  rowRange?: string;
  /** 表格列范围（工单 10，如 "A-H"） */
  columnRange?: string;
  /** 定位可核验状态（ADR-0106） */
  locatorStatus?: CitationLocatorStatus;
  /** 已废弃：切片摘要快照，仅作存量类型兼容；经剥离工具处理后会彻底移除 (ADR-0106) */
  snippet?: string;
}

/** 实际引用文档去重摘要（工单 10） */
export interface CitedDocumentSummary {
  /** 文档唯一标识 */
  documentId: string;
  /** 文档名称 */
  documentName: string;
  /** 文档版本号 */
  documentVersion: number;
}

/** 实际引用文档统计结果（工单 10） */
export interface CitedDocumentsStats {
  /** 去重后的实际引用文档篇数（按文档 ID + 版本号去重） */
  documentCount: number;
  /** 正文中实际映射到有效文档来源的唯一引用编号数 */
  citationCount: number;
  /** 去重后的实际引用文档清单 */
  documents: CitedDocumentSummary[];
}

/** 禁止出现在持久化、流事件、运行审计与快照中的引用原文副本字段清单 */
const CITATION_SNAPSHOT_FIELDS: ReadonlySet<string> = new Set([
  'content',
  'snippet',
  'text',
  'rawText',
  'fallbackSnippet',
  'excerpt',
  'quote',
]);

/** 判断文档版本是否为合法正整数 */
function isValidDocumentVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/** 判断引用锚点是否具备可核验的最小位置信息 */
function hasUsableLocation(anchor: {
  chunkIndex: number;
  pageNumber: number | null;
  headingPath: string | null;
}): boolean {
  const hasChunkIndex = Number.isInteger(anchor.chunkIndex) && anchor.chunkIndex >= 0;
  const hasPageNumber = typeof anchor.pageNumber === 'number' && Number.isInteger(anchor.pageNumber) && anchor.pageNumber > 0;
  const hasHeadingPath = typeof anchor.headingPath === 'string' && anchor.headingPath.trim().length > 0;
  return hasChunkIndex || hasPageNumber || hasHeadingPath;
}

/**
 * 清理单条引用锚点：仅保留最小必要定位字段，显式移除一切原文副本字段 (ADR-0106)
 */
export function sanitizeCitationAnchor(anchor: unknown): CitationAnchor {
  const raw = (anchor && typeof anchor === 'object' ? anchor : {}) as Record<string, unknown>;
  const knowledgeBaseId =
    typeof raw.knowledgeBaseId === 'string' && raw.knowledgeBaseId.trim()
      ? raw.knowledgeBaseId
      : undefined;
  const documentId = typeof raw.documentId === 'string' ? raw.documentId : '';
  const documentName = typeof raw.documentName === 'string' ? raw.documentName : '';
  const documentVersion = typeof raw.documentVersion === 'number' ? raw.documentVersion : 0;
  const chunkIndex =
    typeof raw.chunkIndex === 'number' && Number.isInteger(raw.chunkIndex) ? raw.chunkIndex : -1;
  const pageNumber =
    typeof raw.pageNumber === 'number' && Number.isFinite(raw.pageNumber) ? raw.pageNumber : null;
  const headingPath = typeof raw.headingPath === 'string' ? raw.headingPath : null;

  const subSegmentIndex =
    typeof raw.subSegmentIndex === 'number' &&
    Number.isInteger(raw.subSegmentIndex) &&
    raw.subSegmentIndex >= 0
      ? raw.subSegmentIndex
      : undefined;
  const subSegmentCount =
    typeof raw.subSegmentCount === 'number' &&
    Number.isInteger(raw.subSegmentCount) &&
    raw.subSegmentCount > 0
      ? raw.subSegmentCount
      : undefined;
  const callIds = Array.isArray(raw.callIds)
    ? Array.from(
        new Set(
          raw.callIds
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.trim())
            .filter(Boolean)
        )
      )
    : [];
  const sheetName =
    typeof raw.sheetName === 'string' && raw.sheetName.trim() ? raw.sheetName.trim() : undefined;
  const rowRange =
    typeof raw.rowRange === 'string' && raw.rowRange.trim() ? raw.rowRange.trim() : undefined;
  const columnRange =
    typeof raw.columnRange === 'string' && raw.columnRange.trim()
      ? raw.columnRange.trim()
      : undefined;

  const isVerifiable =
    raw.locatorStatus !== 'unverifiable' &&
    documentId.trim().length > 0 &&
    isValidDocumentVersion(documentVersion) &&
    hasUsableLocation({ chunkIndex, pageNumber, headingPath });

  return {
    ...(knowledgeBaseId ? { knowledgeBaseId } : {}),
    documentId,
    documentName,
    documentVersion,
    chunkIndex,
    pageNumber,
    headingPath,
    ...(subSegmentIndex !== undefined ? { subSegmentIndex } : {}),
    ...(subSegmentCount !== undefined ? { subSegmentCount } : {}),
    ...(callIds.length > 0 ? { callIds } : {}),
    ...(sheetName ? { sheetName } : {}),
    ...(rowRange ? { rowRange } : {}),
    ...(columnRange ? { columnRange } : {}),
    locatorStatus: isVerifiable ? 'verifiable' : 'unverifiable',
  };
}

/**
 * 生成跨调用稳定的证据规范唯一键（工单 10）
 * 区分知识库、文档 ID、文档版本号、切片序号与子段序号（默认 0）
 */
export function buildEvidenceCanonicalKey(
  anchor: Pick<
    CitationAnchor,
    'knowledgeBaseId' | 'documentId' | 'documentVersion' | 'chunkIndex' | 'subSegmentIndex'
  >
): string {
  const kbId = anchor.knowledgeBaseId?.trim() ?? '';
  const subIdx =
    typeof anchor.subSegmentIndex === 'number' &&
    Number.isInteger(anchor.subSegmentIndex) &&
    anchor.subSegmentIndex >= 0
      ? anchor.subSegmentIndex
      : 0;
  return `${kbId}|${anchor.documentId}|${anchor.documentVersion}|${anchor.chunkIndex}|${subIdx}`;
}

/** 提取正文中的去重正整数引用编号（保持首次出现顺序） */
function extractUniqueCitationNumbers(text: string): number[] {
  const pattern = /\[\^(\d+)\]/g;
  const seen = new Set<number>();
  const result: number[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const num = Number.parseInt(match[1], 10);
    if (Number.isInteger(num) && num > 0 && !seen.has(num)) {
      seen.add(num);
      result.push(num);
    }
  }
  return result;
}

/** 判断引用锚点是否属于可计入统计的有效文档引用（排除 FAQ、记忆与无效占位） */
function isValidDocumentCitation(anchor: CitationAnchor | undefined): anchor is CitationAnchor {
  if (!anchor || typeof anchor !== 'object') return false;
  if (anchor.locatorStatus === 'unverifiable') return false;
  if (!anchor.documentId || !anchor.documentId.trim()) return false;
  if (!isValidDocumentVersion(anchor.documentVersion)) return false;
  return true;
}

/**
 * 统计实际引用的有效文档篇数与版本清单（工单 10）
 * 传入回答正文时，仅统计正文中实际引用且映射成功的文档引用，自动排除未用候选、FAQ 与记忆。
 */
export function summarizeCitedDocuments(
  citations: Record<number, CitationAnchor> | undefined | null,
  text?: string
): CitedDocumentsStats {
  if (!citations || typeof citations !== 'object') {
    return { documentCount: 0, citationCount: 0, documents: [] };
  }

  const orderedIndices =
    text !== undefined
      ? extractUniqueCitationNumbers(text)
      : Object.keys(citations)
          .map((key) => Number(key))
          .filter((idx) => Number.isInteger(idx) && idx > 0)
          .sort((a, b) => a - b);

  const seenDocs = new Set<string>();
  const documents: CitedDocumentSummary[] = [];
  let citationCount = 0;

  for (const idx of orderedIndices) {
    const anchor = citations[idx];
    if (!isValidDocumentCitation(anchor)) continue;
    citationCount += 1;
    const docKey = `${anchor.documentId}|${anchor.documentVersion}`;
    if (!seenDocs.has(docKey)) {
      seenDocs.add(docKey);
      documents.push({
        documentId: anchor.documentId,
        documentName: anchor.documentName,
        documentVersion: anchor.documentVersion,
      });
    }
  }

  return {
    documentCount: documents.length,
    citationCount,
    documents,
  };
}

/**
 * 批量清理消息级或事件级引用字典（不可变，不修改原对象）
 */
export function sanitizeCitationRecord<T extends Record<string | number, unknown>>(
  record: T | undefined | null
): Record<number, CitationAnchor> | undefined {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return undefined;
  }
  const result: Record<number, CitationAnchor> = {};
  let hasEntry = false;
  for (const [key, value] of Object.entries(record)) {
    const idx = Number(key);
    if (!Number.isInteger(idx) || idx < 0 || !value || typeof value !== 'object') {
      continue;
    }
    result[idx] = sanitizeCitationAnchor(value);
    hasEntry = true;
  }
  return hasEntry ? result : undefined;
}

/** 判断未知值是否为引用快照相关的对象 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** 递归不可变剥离任意对象中的引用快照原文字段 */
function stripNestedCitationValue(value: unknown, insideCitationContext: boolean): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripNestedCitationValue(item, insideCitationContext));
  }
  if (!isPlainObject(value)) {
    return value;
  }

  const next: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'citations') {
      const sanitized = isPlainObject(entry) ? sanitizeCitationRecord(entry) : undefined;
      if (sanitized) {
        next[key] = sanitized;
      }
      continue;
    }

    if (key === 'chunks' && Array.isArray(entry)) {
      next[key] = entry.map((chunk) => stripNestedCitationValue(chunk, true));
      continue;
    }

    if (key === 'citationAnchor' && isPlainObject(entry)) {
      next[key] = sanitizeCitationAnchor(entry);
      continue;
    }

    if (insideCitationContext && CITATION_SNAPSHOT_FIELDS.has(key)) {
      continue;
    }

    if (key === 'resultSummary' && isPlainObject(entry)) {
      next[key] = stripNestedCitationValue(entry, true);
      continue;
    }

    next[key] = stripNestedCitationValue(entry, insideCitationContext);
  }
  return next;
}

/**
 * 不可变递归清理工具调用记录列表中的一切引用原文副本，仅保留最小定位信息 (ADR-0106)
 */
export function stripToolCallCitationSnapshots<T>(toolCalls: T): T {
  if (!Array.isArray(toolCalls)) {
    return toolCalls;
  }
  return toolCalls.map((call) => stripNestedCitationValue(call, false)) as unknown as T;
}

/**
 * 混合检索融合切片展示契约
 */
export interface RetrievedChunk {
  /** 切片唯一标识 */
  chunkId: string;
  /** 所属文档 ID */
  documentId: string;
  /** 所属文档名称 */
  documentName: string;
  /** 所属文档版本号 */
  documentVersion: number;
  /** 切片纯文本内容 */
  content: string;
  /** 预分词切片文本（jieba 切分，供词法与高亮复用） */
  contentSegmented: string;
  /** 最终综合排序得分（开启 Rerank 时为精排得分，降级或未开启时为 RRF 融合分） */
  score: number;
  /** 稠密向量路召回名次 (1-based，未在向量路命中为 null) */
  denseRank: number | null;
  /** 词法全文路召回名次 (1-based，未在词法路命中为 null) */
  lexicalRank: number | null;
  /** 稠密向量余弦相似度得分 [0, 1] */
  similarity?: number;
  /** 词法检索 PostgreSQL ts_rank 原始匹配分 */
  lexicalScore?: number;
  /** Cross-Encoder 二次语义精排置信度得分 [0, 1] */
  rerankScore?: number;
  /** 倒数排名融合 (RRF) 综合得分 */
  rrfScore?: number;
  /** 结构化切片物理来源锚点 */
  citationAnchor: CitationAnchor;
}

/**
 * 各检索阶段执行耗时统计
 */
export interface RetrievalStats {
  /** 查询词向量化耗时 (ms) */
  embeddingDurationMs: number;
  /** pgvector 稠密向量检索耗时 (ms) */
  denseDurationMs: number;
  /** 词法全文检索耗时 (ms) */
  lexicalDurationMs: number;
  /** RRF 倒数排名融合计算耗时 (ms) */
  fusionDurationMs: number;
  /** Cross-Encoder 二次语义精排耗时 (ms，未开启时为 0 或 undefined) */
  rerankDurationMs?: number;
  /** 混合检索管道全链路总耗时 (ms) */
  totalDurationMs: number;
}

/**
 * 稠密向量路切片召回明细展示投影（剥离数据库存储私有字段）
 */
export interface DocumentChunkDenseMatchView {
  id: string;
  documentId: string;
  documentName: string;
  documentVersion: number;
  chunkIndex: number;
  content: string;
  contentSegmented?: string;
  headingPath: string | null;
  pageNumber: number | null;
  similarity: number;
  rank: number;
}

/**
 * 词法全文路切片召回明细展示投影（剥离数据库存储私有字段，保留名次与原始分）
 */
export interface DocumentChunkLexicalMatchView {
  id: string;
  documentId: string;
  documentName: string;
  documentVersion: number;
  chunkIndex: number;
  content: string;
  contentSegmented?: string;
  headingPath: string | null;
  pageNumber: number | null;
  rank: number;
  rankScore?: number;
}

/**
 * 传输层通用元数据过滤器宽松类型定义（解耦对 @repo/db 内部模型的依赖）
 */
export type MetadataFilterLoose = Record<string, unknown>;

/**
 * 混合检索完整结果集契约
 */
export interface HybridRetrievalResult {
  /** 原始检索查询词 */
  query: string;
  /** 经结巴分词预处理后的词法检索查询串 */
  preparedLexicalQuery: string;
  /** 实际请求与采纳的目标召回数量 */
  topK: number;
  /** 经过 RRF 融合与可选 Cross-Encoder 精排后的切片列表 */
  chunks: RetrievedChunk[];
  /** 稠密向量检索路 Top 命中明细 */
  denseMatches: DocumentChunkDenseMatchView[];
  /** 词法全文检索路 Top 命中明细 */
  lexicalMatches: DocumentChunkLexicalMatchView[];
  /** 全流程总耗时 (ms) */
  durationMs: number;
  /** 各阶段细分耗时指标 */
  stats: RetrievalStats;
  /** 是否真实执行了 Cross-Encoder 精排 */
  isReranked?: boolean;
  /** 是否因异常、超时或不可信响应平滑降级为原 RRF 排名 */
  isDegraded?: boolean;
  /** 因低于最低安全阈值 (0.20) 而被剔除的低置信度切片总数 */
  filteredLowScoreCount?: number;
  /** 是否因前置标签零命中而触发自动放宽兜底召回 */
  isFilterRelaxed?: boolean;
  /** 实际生效的过滤条件（放宽后为 undefined） */
  appliedFilter?: MetadataFilterLoose;
}
