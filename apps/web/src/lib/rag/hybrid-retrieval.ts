/**
 * RAG 混合检索深模块 (Hybrid Retrieval Deep Module)
 *
 * 核心设计契约：
 * 1. 双路并行检索：
 *    - 稠密向量路 (Dense)：基于余弦距离 (<=>) Top-20 召回
 *    - 词法全文路 (Lexical)：基于应用层分词与 ts_rank_cd Top-20 召回
 * 2. 倒数排名融合 (RRF)：
 *    - 调用手写自研标准 RRF 算法 (k=60)，绝不跨路比较原始分数，依据位次确定性融合。
 * 3. 结构化输出：
 *    - 每条检索切片必须统一携带来源锚点 (CitationAnchor)：文档 ID、文档名称、版本号、页码/标题路径、切片序号。
 * 4. 可观测性：
 *    - 统计并输出各阶段耗时（向量化耗时、向量检索耗时、全文检索耗时、融合耗时、总耗时）。
 * 5. 失败策略：
 *    - 查询端分词不可用时跳过词法路并退化为纯向量，不以正则词法查询同一索引。
 * 6. 依赖注入：
 *    - 支持注入 mock 的向量化函数、查询分词函数与检索访问层，供单元测试 100% 独立于真实数据库与外部 API 执行。
 */

import {
  searchDocumentChunksDense,
  searchDocumentChunksLexical,
  getSequentialChapterChunks,
  getSequentialChapterWindow,
  type DocumentChunkDenseMatch,
  type DocumentChunkLexicalMatch,
  type MetadataFilter,
  type SequentialChapterWindowResult,
} from '@repo/db';
import {
  RAG_RETRIEVAL_CONFIG,
  type CitationAnchor,
  type RetrievedChunk,
  type RetrievalStats,
  type HybridRetrievalResult,
  type DocumentChunkDenseMatchView,
  type DocumentChunkLexicalMatchView,
  type MetadataFilterLoose,
} from '@repo/shared';
import { logger } from '@repo/logger';
import { embedText, segmentForQuery } from '@repo/text';
import { reciprocalRankFusion } from './rrf';
import type { RerankProvider } from '@repo/providers';
import { applyCrossEncoderRerank } from './rerank-policy';
import {
  supplementMissingSourcesFromFusionPool,
  type RetrievalEnhancementFlags,
  type SubTargetCoverageReport,
} from './retrieval-enhancements';

// 导出共享传输契约类型供平滑迁移过渡
export type {
  CitationAnchor,
  RetrievedChunk,
  RetrievalStats,
  HybridRetrievalResult,
  DocumentChunkDenseMatchView,
  DocumentChunkLexicalMatchView,
};

/**
 * 混合检索入参
 */
export interface HybridRetrievalOptions {
  userId: string;
  knowledgeBaseId: string;
  query: string;
  topK?: number;
  enableRerank?: boolean; // 显式开关覆盖（默认回退至 isRagRerankEnabled()）
  /** 兼容旧版前置元数据与标签过滤条件（按明确条件处理，零命中时严禁自动放宽） */
  filter?: MetadataFilter;
  /** 用户在界面或提问中明确指定的过滤条件（零命中时严禁自动放宽） */
  explicitFilter?: MetadataFilter;
  /** 系统自行推断的过滤条件（仅双路均正常返回且零命中时允许自动放宽） */
  inferredFilter?: MetadataFilter;
  headingPath?: string | null; // 章节目录路径前缀收敛 (ADR-0036)
  documentId?: string | null; // 特定文档 ID 下钻 (ADR-0036)
  /** 可选显式指定检索版本（透传至双路检索，防止返回错误版本切片） */
  documentVersion?: number | null;
  /** 顺序通读续读起始切片序号（0-based，工单 20） */
  startChunkIndex?: number;
  /** 上一批顺序通读游标绑定的文档版本，不一致时强制重置从新版开头读取（工单 20） */
  cursorDocumentVersion?: number | null;
  /** 顺序通读单窗口 Token 预算上限（工单 20） */
  maxTokens?: number;
  /** 可选检索增强开关（默认全部关闭保持基线，工单 21） */
  enhancements?: Partial<RetrievalEnhancementFlags>;
}

/**
 * 顺序通读元信息（工单 20）
 */
export interface SequentialReadMeta {
  /** 本次实际已读切片闭区间 [start, end] */
  readChunkRange: [number, number] | null;
  /** 目标范围内总切片数 */
  totalChunksInScope: number;
  /** 后续是否仍有未读切片 */
  hasMore: boolean;
  /** 建议的下一批续读起点 chunk_index */
  nextChunkIndex: number | null;
  /** 本次读取的当前文档服务版本号 */
  documentVersion: number | null;
  /** 游标版本与当前服务版本是否发生变化 */
  versionChanged: boolean;
  /** 是否因换版拒绝沿用旧位置并重置从新版开头读取 */
  resetToStart: boolean;
  /** 未覆盖全部相关行时的禁止全表极值提示 */
  partialCoverageWarning: string | null;
}

/**
 * 混合检索扩展结果（在共享基础契约上附加降级、明确/推断放宽与顺序续读元信息）
 */
export interface HybridRetrievalExtendedResult extends HybridRetrievalResult {
  /** 本轮实际发生的降级原因列表 */
  degradationReasons?: string[];
  /** 实际应用的明确条件 */
  explicitFilterApplied?: MetadataFilterLoose;
  /** 最终实际应用的推断条件（放宽后为 undefined） */
  inferredFilterApplied?: MetadataFilterLoose;
  /** 是否因双路正常零命中自动放宽了系统推断条件 */
  relaxedInferredFilter?: boolean;
  /** 放宽系统推断条件的中文说明 */
  relaxationNotice?: string;
  /** 顺序通读续读窗口元信息（仅 sequentialMode 透出，工单 20） */
  sequentialReadMeta?: SequentialReadMeta;
  /** 开启多来源补证增强时补充的独立来源切片（工单 21） */
  supplementedChunks?: RetrievedChunk[];
  /** 开启多来源补证增强时的子目标覆盖与缺口报告（工单 21） */
  subTargetCoverage?: SubTargetCoverageReport;
  /** 开启多来源补证增强时的干扰片进入率（工单 21） */
  interferenceRate?: number;
}

/**
 * 可选注入的依赖接口（供单测使用）
 */
export interface HybridRetrievalDeps {
  embedQueryFn?: (query: string) => Promise<number[]>;
  segmentQueryFn?: typeof segmentForQuery;
  searchDenseFn?: typeof searchDocumentChunksDense;
  searchLexicalFn?: typeof searchDocumentChunksLexical;
  getSequentialChunksFn?: typeof getSequentialChapterChunks;
  getSequentialWindowFn?: typeof getSequentialChapterWindow;
  rerankProvider?: RerankProvider;
}

/**
 * 从切片元数据中提取表格物理定位字段，供引用锚点透传（工单 20）
 */
function extractTableAnchorLocation(metadata: unknown): {
  sheetName?: string;
  rowRange?: string;
  columnRange?: string;
} {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) { // qa-mutate-ignore: 非 null/原始字符串与数组均无 sheetName 等字段属性，后半 || 与 && 在标准 JSON 上等价
    return {};
  }
  const meta = metadata as Record<string, unknown>;
  const sheetName =
    typeof meta.sheetName === 'string' && meta.sheetName.trim() ? meta.sheetName.trim() : undefined;
  const rowRange =
    typeof meta.rowRange === 'string' && meta.rowRange.trim() ? meta.rowRange.trim() : undefined;
  const columnRange =
    typeof meta.columnRange === 'string' && meta.columnRange.trim()
      ? meta.columnRange.trim()
      : undefined;
  return {
    ...(sheetName ? { sheetName } : {}),
    ...(rowRange ? { rowRange } : {}),
    ...(columnRange ? { columnRange } : {}),
  };
}

/**
 * 默认查询词向量化实现（统一向量化政策）
 */
async function defaultEmbedQuery(query: string): Promise<number[]> {
  return embedText(query);
}

/**
 * 判断当前是否属于“章节连续通读模式”
 *
 * 触发条件 (ADR-0036)：
 * 1. 提供了特定章节 headingPath；
 * 2. query 为空串、空白符或通配符 '*'（表示用户不需要关键词匹配，而是请求全文通读）。
 */
function isSequentialChapterQuery(query: string, headingPath?: string | null): boolean {
  if (!headingPath || !headingPath.trim()) {
    return false;
  }
  const q = query.trim();
  return q === '' || q === '*';
}

/**
 * 规范化非空元数据过滤对象（剔除 undefined/null 键，无有效键则返回 undefined）
 */
function normalizeFilterObject(filter?: MetadataFilter): MetadataFilter | undefined {
  if (!filter || typeof filter !== 'object' || Array.isArray(filter)) { // qa-mutate-ignore: 非对象与数组均不含有效过滤键值，语义等价
    return undefined;
  }
  const normalized: MetadataFilter = {};
  let hasEntry = false;
  for (const [key, value] of Object.entries(filter)) {
    if (value === undefined || value === null) continue;
    normalized[key] = value;
    hasEntry = true;
  }
  return hasEntry ? normalized : undefined;
}

/**
 * 合并多组过滤条件（后者覆盖前者同名键）
 */
function mergeFilters(
  base?: MetadataFilter,
  override?: MetadataFilter
): MetadataFilter | undefined {
  if (!base && !override) return undefined;
  return normalizeFilterObject({ ...(base ?? {}), ...(override ?? {}) });
}

/**
 * RAG 混合检索执行主入口
 */
export async function hybridRetrieval(
  options: HybridRetrievalOptions,
  deps: HybridRetrievalDeps = {}
): Promise<HybridRetrievalExtendedResult> {
  const totalStartTime = performance.now();
  const {
    userId,
    knowledgeBaseId,
    query,
    topK = RAG_RETRIEVAL_CONFIG.denseTopK,
  } = options;

  const sequentialMode = isSequentialChapterQuery(query, options.headingPath);

  if (!sequentialMode && (!query || !query.trim())) {
    throw new Error('检索查询词不能为空');
  }

  // 章节顺序通读模式：直接按切片序号升序连续提取该章节内容，支持续读窗口与换版重置 (ADR-0036 / 工单 20)
  if (sequentialMode) {
    // 通读模式默认切片上限提升至 100，若调用方显式传入 topK 则尊重显式入参 (P-W5)
    const sequentialLimit = options.topK ?? 100;
    const useWindowMode =
      Boolean(deps.getSequentialWindowFn) ||
      options.startChunkIndex !== undefined ||
      options.cursorDocumentVersion !== undefined ||
      options.maxTokens !== undefined;

    let windowMeta: SequentialReadMeta | undefined;
    let rawChunks;
    if (useWindowMode) {
      const fetchWindow = deps.getSequentialWindowFn || getSequentialChapterWindow;
      const win: SequentialChapterWindowResult = await fetchWindow({
        userId,
        knowledgeBaseId,
        headingPath: options.headingPath,
        documentId: options.documentId,
        documentVersion: options.documentVersion,
        startChunkIndex: options.startChunkIndex,
        cursorDocumentVersion: options.cursorDocumentVersion,
        limit: sequentialLimit,
        maxTokens: options.maxTokens,
      });
      rawChunks = win.chunks;
      windowMeta = {
        readChunkRange: win.readChunkRange,
        totalChunksInScope: win.totalChunksInScope,
        hasMore: win.hasMore,
        nextChunkIndex: win.nextChunkIndex,
        documentVersion: win.documentVersion,
        versionChanged: win.versionChanged,
        resetToStart: win.resetToStart,
        partialCoverageWarning: win.partialCoverageWarning,
      };
    } else {
      const fetchSequential = deps.getSequentialChunksFn || getSequentialChapterChunks;
      rawChunks = await fetchSequential({
        userId,
        knowledgeBaseId,
        headingPath: options.headingPath,
        documentId: options.documentId,
        limit: sequentialLimit,
      });
    }
    const totalDurationMs = Math.round(performance.now() - totalStartTime);

    // 采用稳定递减序列生成有序模拟分数，避免负数 (S-J2)
    const chunks: RetrievedChunk[] = rawChunks.map((c, idx) => {
      const orderScore = Number((1 / (1 + idx * 0.05)).toFixed(4));
      return {
        chunkId: c.id,
        documentId: c.documentId,
        documentName: c.documentName,
        documentVersion: c.documentVersion,
        content: c.content,
        contentSegmented: c.contentSegmented,
        score: orderScore,
        rrfScore: orderScore,
        denseRank: idx + 1,
        lexicalRank: idx + 1,
        similarity: 1.0,
        lexicalScore: 1.0,
        citationAnchor: {
          knowledgeBaseId,
          documentId: c.documentId,
          documentName: c.documentName,
          documentVersion: c.documentVersion,
          pageNumber: c.pageNumber,
          headingPath: c.headingPath,
          chunkIndex: c.chunkIndex,
          snippet: c.content.slice(0, 100),
          ...extractTableAnchorLocation(c.metadata),
        },
      };
    });

    return {
      query: query || '*',
      preparedLexicalQuery: '',
      topK: sequentialLimit,
      chunks,
      denseMatches: [],
      lexicalMatches: [],
      durationMs: totalDurationMs,
      stats: {
        embeddingDurationMs: 0,
        denseDurationMs: 0,
        lexicalDurationMs: 0,
        fusionDurationMs: 0,
        totalDurationMs,
      },
      appliedFilter: options.filter as MetadataFilterLoose | undefined,
      ...(windowMeta ? { sequentialReadMeta: windowMeta } : {}),
    };
  }

  const embedFn = deps.embedQueryFn || defaultEmbedQuery;
  const segmentQuery = deps.segmentQueryFn || segmentForQuery;
  const searchDense = deps.searchDenseFn || searchDocumentChunksDense;
  const searchLexical = deps.searchLexicalFn || searchDocumentChunksLexical;

  const degradationReasons: string[] = [];
  // 合并旧 filter 与 explicitFilter 作为明确条件（严禁自动放宽）；同名键以 explicitFilter 优先
  const effectiveExplicitFilter = mergeFilters(
    normalizeFilterObject(options.filter),
    normalizeFilterObject(options.explicitFilter)
  );
  const effectiveInferredFilter = normalizeFilterObject(options.inferredFilter);
  // 首轮过滤条件：明确条件优先于系统推断条件
  const initialFilter = mergeFilters(effectiveInferredFilter, effectiveExplicitFilter);

  // 1. 生成词法检索查询词；分词不可用时跳过词法路并记录降级原因
  const preparedLexicalQuery = segmentQuery(query);
  if (preparedLexicalQuery === null) {
    degradationReasons.push('分词服务不可用，已跳过词法全文检索并降级为纯向量检索');
    logger.warn('[hybrid-retrieval] 分词不可用，跳过词法召回并降级为纯向量检索', {
      feature: 'rag-lexical-degraded',
      knowledgeBaseId,
    });
  }

  let embeddingDurationMs = 0;
  let denseDurationMs = 0;
  let lexicalDurationMs = 0;
  let fusionDurationMs = 0;

  // 2. 向量化查询词（支持外部向量化模型服务故障时平滑降级为纯词法检索）
  let queryVector: number[] | null = null;
  const embedStartTime = performance.now();
  try {
    queryVector = await embedFn(query);
    embeddingDurationMs = Math.round(performance.now() - embedStartTime);
  } catch (err: unknown) {
    embeddingDurationMs = Math.round(performance.now() - embedStartTime);
    degradationReasons.push('向量化服务异常，已跳过稠密向量检索并降级为纯词法全文检索');
    logger.warn('[hybrid-retrieval] 向量化服务异常，自动降级为纯词法全文检索', {
      feature: 'rag-embedding-fallback',
      knowledgeBaseId,
      durationMs: embeddingDurationMs,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // 3. 并行调用稠密向量检索与词法全文检索（支持明确/推断过滤、章节前缀收敛与指定版本）
  let denseFailed = false;
  let lexicalFailed = false;
  let denseError: unknown = null;
  let lexicalError: unknown = null;

  let [denseResults, lexicalResults] = await Promise.all([
    (async () => {
      if (!queryVector) return [];
      const start = performance.now();
      try {
        const res = await searchDense({
          userId,
          knowledgeBaseId,
          queryVector,
          topK,
          filter: initialFilter,
          headingPath: options.headingPath,
          documentId: options.documentId,
          ...(options.documentVersion !== undefined ? { documentVersion: options.documentVersion } : {}),
        });
        denseDurationMs = Math.round(performance.now() - start);
        return res;
      } catch (err: unknown) {
        denseDurationMs = Math.round(performance.now() - start);
        denseFailed = true;
        denseError = err;
        degradationReasons.push('稠密向量检索失败，本轮仅使用词法全文检索结果');
        logger.warn('[hybrid-retrieval] 稠密向量检索失败', {
          feature: 'rag-dense-failed',
          knowledgeBaseId,
          error: err instanceof Error ? err.message : String(err),
        });
        return [];
      }
    })(),
    (async () => {
      if (!preparedLexicalQuery) return [];
      const start = performance.now();
      try {
        const res = await searchLexical({
          userId,
          knowledgeBaseId,
          query: preparedLexicalQuery,
          topK,
          filter: initialFilter,
          headingPath: options.headingPath,
          documentId: options.documentId,
          ...(options.documentVersion !== undefined ? { documentVersion: options.documentVersion } : {}),
        });
        lexicalDurationMs = Math.round(performance.now() - start);
        return res;
      } catch (err: unknown) {
        lexicalDurationMs = Math.round(performance.now() - start);
        lexicalFailed = true;
        lexicalError = err;
        degradationReasons.push('词法全文检索失败，本轮仅使用稠密向量检索结果');
        logger.warn('[hybrid-retrieval] 词法全文检索失败', {
          feature: 'rag-lexical-failed',
          knowledgeBaseId,
          error: err instanceof Error ? err.message : String(err),
        });
        return [];
      }
    })(),
  ]);

  // 若所有实际发起的检索路全部失败，向上抛出错误供上层判定该库失败
  const denseAttempted = Boolean(queryVector);
  const lexicalAttempted = Boolean(preparedLexicalQuery);
  const allAttemptedFailed =
    (denseAttempted || lexicalAttempted) &&
    (!denseAttempted || denseFailed) &&
    (!lexicalAttempted || lexicalFailed);
  if (allAttemptedFailed) {
    throw denseError ?? lexicalError ?? new Error('混合检索全部通道执行失败');
  }

  // 3.1 严格放宽边界 (ADR-0105)：仅当两路均正常返回且零命中，且存在系统推断条件时才允许移除推断条件重跑一次；
  // 严禁移除任何明确条件，严禁越过 knowledgeBaseId / documentId / documentVersion 边界。
  let relaxedInferredFilter = false;
  let relaxationNotice: string | undefined;
  let appliedFilterFinal: MetadataFilter | undefined = initialFilter;
  let inferredFilterApplied: MetadataFilter | undefined = effectiveInferredFilter;

  const bothChannelsSucceeded =
    queryVector !== null &&
    preparedLexicalQuery !== null &&
    !denseFailed &&
    !lexicalFailed;

  if (
    bothChannelsSucceeded &&
    effectiveInferredFilter &&
    denseResults.length === 0 &&
    lexicalResults.length === 0
  ) {
    const relaxedKeys = Object.keys(effectiveInferredFilter);
    const [relaxedDense, relaxedLexical] = await Promise.all([
      (async () => {
        const start = performance.now();
        try {
          const res = await searchDense({
            userId,
            knowledgeBaseId,
            queryVector: queryVector!,
            topK,
            filter: effectiveExplicitFilter,
            headingPath: options.headingPath,
            documentId: options.documentId,
            ...(options.documentVersion !== undefined ? { documentVersion: options.documentVersion } : {}),
          });
          denseDurationMs += Math.round(performance.now() - start);
          return res;
        } catch (err: unknown) {
          denseDurationMs += Math.round(performance.now() - start);
          degradationReasons.push('放宽推断条件后稠密向量检索失败');
          logger.warn('[hybrid-retrieval] 放宽重跑稠密向量检索失败', {
            feature: 'rag-relaxed-dense-failed',
            knowledgeBaseId,
            error: err instanceof Error ? err.message : String(err),
          });
          return [];
        }
      })(),
      (async () => {
        const start = performance.now();
        try {
          const res = await searchLexical({
            userId,
            knowledgeBaseId,
            query: preparedLexicalQuery!,
            topK,
            filter: effectiveExplicitFilter,
            headingPath: options.headingPath,
            documentId: options.documentId,
            ...(options.documentVersion !== undefined ? { documentVersion: options.documentVersion } : {}),
          });
          lexicalDurationMs += Math.round(performance.now() - start);
          return res;
        } catch (err: unknown) {
          lexicalDurationMs += Math.round(performance.now() - start);
          degradationReasons.push('放宽推断条件后词法全文检索失败');
          logger.warn('[hybrid-retrieval] 放宽重跑词法全文检索失败', {
            feature: 'rag-relaxed-lexical-failed',
            knowledgeBaseId,
            error: err instanceof Error ? err.message : String(err),
          });
          return [];
        }
      })(),
    ]);

    relaxedInferredFilter = true;
    inferredFilterApplied = undefined;
    appliedFilterFinal = effectiveExplicitFilter;
    denseResults = relaxedDense;
    lexicalResults = relaxedLexical;
    relaxationNotice = `双路正常零命中，已自动放宽系统推断条件（${relaxedKeys.join('、')}），保留全部明确条件与知识库/文档/版本边界`;
    logger.info('[hybrid-retrieval] 双路正常零命中，自动放宽系统推断条件重跑', {
      feature: 'rag-metadata-filter',
      relaxedKeys,
      hasExplicitFilter: Boolean(effectiveExplicitFilter),
      relaxedCount: relaxedDense.length + relaxedLexical.length,
    });
  }

  // 为两路各自附加原始排名 (1-based) 并映射为纯净的展示投影（剔除存储私有字段）
  const denseMatchesWithRank: DocumentChunkDenseMatchView[] = denseResults.map((m, idx) => ({
    id: m.id,
    documentId: m.documentId,
    documentName: m.documentName,
    documentVersion: m.documentVersion,
    chunkIndex: m.chunkIndex,
    content: m.content,
    contentSegmented: m.contentSegmented,
    headingPath: m.headingPath,
    pageNumber: m.pageNumber,
    similarity: m.similarity,
    rank: idx + 1,
  }));

  const lexicalMatchesWithRank: DocumentChunkLexicalMatchView[] = lexicalResults.map((m, idx) => ({
    id: m.id,
    documentId: m.documentId,
    documentName: m.documentName,
    documentVersion: m.documentVersion,
    chunkIndex: m.chunkIndex,
    content: m.content,
    contentSegmented: m.contentSegmented,
    headingPath: m.headingPath,
    pageNumber: m.pageNumber,
    rank: idx + 1,
    rankScore: m.rank,
  }));

  // 4. 执行倒数排名融合 (RRF)
  const fusionStartTime = performance.now();
  const fusedList = reciprocalRankFusion<DocumentChunkDenseMatch | DocumentChunkLexicalMatch>({
    denseList: denseResults.map((m) => ({
      id: m.id,
      item: m,
      score: m.similarity,
    })),
    lexicalList: lexicalResults.map((m) => ({
      id: m.id,
      item: m,
      score: m.rank,
    })),
    k: RAG_RETRIEVAL_CONFIG.rrfK,
  });
  fusionDurationMs = Math.round(performance.now() - fusionStartTime);

  // 5. 粗排统一装配 RetrievedChunk 列表
  const candidateChunks: RetrievedChunk[] = fusedList.map((fused) => {
    const raw = fused.item;
    return {
      chunkId: fused.id,
      documentId: raw.documentId,
      documentName: raw.documentName,
      documentVersion: raw.documentVersion,
      content: raw.content,
      contentSegmented: raw.contentSegmented,
      score: fused.score,
      rrfScore: fused.score,
      denseRank: fused.denseRank,
      lexicalRank: fused.lexicalRank,
      similarity: fused.denseScore,
      lexicalScore: fused.lexicalScore,
      citationAnchor: {
        knowledgeBaseId: options.knowledgeBaseId,
        documentId: raw.documentId,
        documentName: raw.documentName,
        documentVersion: raw.documentVersion,
        pageNumber: raw.pageNumber,
        headingPath: raw.headingPath,
        chunkIndex: raw.chunkIndex,
        snippet: raw.content ? raw.content.slice(0, 300) : undefined,
        ...extractTableAnchorLocation(raw.metadata),
      },
    };
  });

  // 6. 统一调用 Cross-Encoder 精排政策 Deep Module (ADR-0030)
  const rerankOutcome = await applyCrossEncoderRerank({
    query,
    candidates: candidateChunks,
    topK,
    enableRerank: options.enableRerank,
    rerankProvider: deps.rerankProvider,
  });

  if (rerankOutcome.isDegraded) {
    degradationReasons.push('语义重排服务异常，已降级为 RRF 融合排序');
  }

  // 7. 可选多来源补证增强（默认关闭不改基线；仅在候选池 <= 30 时触发，工单 21）
  let finalChunks = rerankOutcome.chunks;
  let supplementedChunks: RetrievedChunk[] | undefined;
  let subTargetCoverage: SubTargetCoverageReport | undefined;
  let interferenceRate: number | undefined;
  if (
    options.enhancements?.enableMultiSourceSupplement === true &&
    candidateChunks.length <= 30
  ) {
    const supplement = supplementMissingSourcesFromFusionPool({
      query,
      rerankedChunks: rerankOutcome.chunks,
      fusionPool: candidateChunks,
      maxFinalChunks: Math.max(topK, rerankOutcome.chunks.length + 4),
    });
    finalChunks = supplement.finalChunks;
    supplementedChunks = supplement.supplementedChunks;
    subTargetCoverage = supplement.subTargetCoverage;
    interferenceRate = supplement.interferenceRate;
  }

  const totalDurationMs = Math.round(performance.now() - totalStartTime);

  return {
    query,
    preparedLexicalQuery: preparedLexicalQuery ?? '',
    topK,
    chunks: finalChunks,
    denseMatches: denseMatchesWithRank,
    lexicalMatches: lexicalMatchesWithRank,
    durationMs: totalDurationMs,
    isReranked: rerankOutcome.isReranked,
    isDegraded:
      rerankOutcome.isDegraded ||
      !queryVector ||
      preparedLexicalQuery === null ||
      denseFailed ||
      lexicalFailed,
    filteredLowScoreCount: rerankOutcome.filteredLowScoreCount,
    isFilterRelaxed: relaxedInferredFilter,
    relaxedInferredFilter,
    relaxationNotice,
    degradationReasons,
    appliedFilter: appliedFilterFinal as MetadataFilterLoose | undefined,
    explicitFilterApplied: effectiveExplicitFilter as MetadataFilterLoose | undefined,
    inferredFilterApplied: inferredFilterApplied as MetadataFilterLoose | undefined,
    ...(supplementedChunks !== undefined ? { supplementedChunks } : {}),
    ...(subTargetCoverage !== undefined ? { subTargetCoverage } : {}),
    ...(interferenceRate !== undefined ? { interferenceRate } : {}),
    stats: {
      embeddingDurationMs,
      denseDurationMs,
      lexicalDurationMs,
      fusionDurationMs,
      rerankDurationMs: rerankOutcome.rerankDurationMs,
      totalDurationMs,
    },
  };
}
