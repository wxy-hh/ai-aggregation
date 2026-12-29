/**
 * 分库检索执行事实与标准问答（FAQ）资格契约（工单 16 / ADR-0105）
 *
 * 为检索调试台与后续聊天、Agent 编排提供统一且可区分的执行状态、降级原因、
 * 推断条件放宽说明及 FAQ 候选/跳过明细契约。
 */

import type { MetadataFilterLoose, RetrievedChunk } from './rag-retrieval';

/** 分库或聚合检索执行状态 */
export type RetrievalExecutionStatus =
  | 'not_queried'
  | 'empty'
  | 'ok'
  | 'partial_failed'
  | 'all_failed'
  | 'scope_invalid';

/** 显式区分明确条件与系统推断条件的筛选对象 */
export interface ScopedFilterCondition {
  /** 用户在界面或提问中明确指定的条件（零命中时严禁自动放宽） */
  explicitFilter?: MetadataFilterLoose;
  /** 系统自行推断的条件（仅双路均正常返回且零命中时允许放宽并说明变化） */
  inferredFilter?: MetadataFilterLoose;
}

/** 通过本轮资格筛选的 FAQ 候选条目 */
export interface FaqEligibilityCandidate {
  /** FAQ 主键 ID */
  faqId: string;
  /** 所属知识库 ID */
  knowledgeBaseId: string;
  /** 标准问 */
  question: string;
  /** 标准答案 */
  answer: string;
  /** 实际命中的问法文本（标准问或相似问） */
  matchedQuestionText: string;
  /** 向量余弦相似度 */
  similarity: number;
  /** 是否为独立标准问答（不依赖具体来源文档） */
  isIndependent: boolean;
  /** 绑定来源文档 ID */
  sourceDocumentId?: string | null;
  /** 绑定来源文档版本号 */
  sourceDocumentVersion?: number | null;
  /** 来源文档规范化适用元数据快照 */
  sourceMetadataSnapshot?: Record<string, unknown> | null;
}

/** 因不满足本轮资格要求而跳过的 FAQ 条目（不修改启停或复核状态） */
export interface SkippedFaqCandidate {
  /** FAQ 主键 ID */
  faqId: string;
  /** 所属知识库 ID */
  knowledgeBaseId: string;
  /** 标准问 */
  question: string;
  /** 本轮跳过的中文原因说明 */
  skipReason: string;
}

/** 单个知识库的检索执行事实 */
export interface PerKnowledgeBaseExecutionFact {
  /** 知识库 ID */
  knowledgeBaseId: string;
  /** 知识库名称（可选，未获取或越权时不披露） */
  knowledgeBaseName?: string;
  /** 本库执行状态 */
  status: RetrievalExecutionStatus;
  /** 失败或范围失效原因（中文说明） */
  errorReason?: string;
  /** 正文通道独立故障原因（工单 18/19） */
  chunkErrorReason?: string;
  /** 标准问答通道独立故障原因（工单 18/19） */
  faqErrorReason?: string;
  /** 是否已完成跨编码器精排（工单 19） */
  isReranked?: boolean;
  /** 中文排序或降级路径说明（如「RRF + Cross-Encoder 精排」「纯词法全文降级」） */
  rankingPath?: string;
  /** 本库实际发生的降级原因列表（向量化/分词/重排/FAQ 检索等） */
  degradationReasons: string[];
  /** 首轮实际应用的明确条件 */
  explicitFilterApplied?: MetadataFilterLoose;
  /** 最终实际应用的推断条件（发生放宽后为 undefined） */
  inferredFilterApplied?: MetadataFilterLoose;
  /** 是否因双路正常零命中而自动放宽了系统推断条件 */
  relaxedInferredFilter: boolean;
  /** 放宽推断条件的中文说明文案 */
  relaxationNotice?: string;
  /** 稠密向量路召回候选数 */
  denseCandidateCount: number;
  /** 词法全文路召回候选数 */
  lexicalCandidateCount: number;
  /** 最终返回切片数 */
  returnedChunkCount: number;
  /** 本轮全部合格 FAQ 候选（保留可能冲突的同题/多库条目，不折叠） */
  eligibleFaqs: FaqEligibilityCandidate[];
  /** 本轮跳过的 FAQ 条目及中文原因 */
  skippedFaqs: SkippedFaqCandidate[];
  /** 本库总执行耗时（毫秒） */
  durationMs: number;
}

/** 跨库或单库聚合检索执行事实汇总 */
export interface ScopedRetrievalExecutionSummary {
  /** 整体执行状态 */
  overallStatus: RetrievalExecutionStatus;
  /** 各库独立执行事实明细 */
  perKnowledgeBase: PerKnowledgeBaseExecutionFact[];
  /** 聚合后的正文切片列表 */
  chunks: RetrievedChunk[];
  /** 聚合后的全部合格 FAQ 候选（保留可能冲突条目） */
  eligibleFaqs: FaqEligibilityCandidate[];
  /** 聚合后的全部跳过 FAQ 条目及原因 */
  skippedFaqs: SkippedFaqCandidate[];
  /** 是否存在多条答案存在差异的合格 FAQ 候选（提示可能发生冲突） */
  hasCompetingFaqs: boolean;
}
