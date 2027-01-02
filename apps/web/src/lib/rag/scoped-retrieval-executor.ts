/**
 * 统一分库知识检索与标准问答（FAQ）资格执行器（工单 16 / ADR-0105）
 *
 * 职责：
 * 1. evaluateFaqEligibility：纯函数判定单条 FAQ 是否满足启用、复核、文档/版本与明确筛选条件要求；
 *    无法证明适用时仅本轮跳过并给出中文原因，绝不修改条目启停或复核状态，且不折叠冲突候选。
 * 2. executeScopedKnowledgeRetrieval：逐库校验归属与活跃态，并发隔离执行正文混合检索与 FAQ 检索，
 *    准确区分 not_queried / empty / ok / partial_failed / all_failed / scope_invalid 与降级原因；
 *    调试查询（isDebugQuery: true）严禁递增 KnowledgeFaq.hitCount。
 */

import { prisma, searchFaqsDense, type MetadataFilter } from '@repo/db';
import type {
  FaqEligibilityCandidate,
  MetadataFilterLoose,
  PerKnowledgeBaseExecutionFact,
  RetrievalExecutionStatus,
  RetrievedChunk,
  ScopedRetrievalExecutionSummary,
  SkippedFaqCandidate,
} from '@repo/shared';
import { embedText } from '@repo/text';
import {
  hybridRetrieval,
  type HybridRetrievalExtendedResult,
} from './hybrid-retrieval';
import { createEmbeddingCallCounter } from './embedding-call-counter';

/** 单条 FAQ 资格核验条件 */
export interface FaqEligibilityCriteria {
  /** 显式限定文档 ID（指定时要求非独立且来源文档严格匹配） */
  documentId?: string | null;
  /** 显式限定文档版本（指定时要求来源版本号严格匹配） */
  documentVersion?: number | null;
  /** 用户明确的筛选条件（须全部由来源元数据快照证明满足） */
  explicitFilter?: MetadataFilterLoose;
}

/** 参与资格核验的 FAQ 候选原始事实 */
export interface FaqEligibilityCandidateInput {
  faqId: string;
  knowledgeBaseId: string;
  question: string;
  answer: string;
  matchedQuestionText: string;
  similarity: number;
  enabled: boolean;
  reviewStatus?: string | null;
  isIndependent: boolean;
  sourceDocumentId?: string | null;
  sourceDocumentVersion?: number | null;
  sourceMetadataSnapshot?: Record<string, unknown> | null;
}

/** 单条 FAQ 资格判定结果 */
export type FaqEligibilityVerdict =
  | { eligible: true; candidate: FaqEligibilityCandidate }
  | { eligible: false; skipped: SkippedFaqCandidate };

/** 知识库校验记录 */
export interface ScopedKnowledgeBaseRecord {
  id: string;
  userId: string;
  name?: string;
  status: string;
}

/** 分库查询入参 */
export interface ScopedKnowledgeRetrievalInput {
  /** 可选外部注入的查询向量化函数（优先级高于 deps.embedQueryFn） */
  embedQueryFn?: (query: string) => Promise<number[]>;
  userId: string;
  knowledgeBaseIds: string[];
  query: string;
  topK?: number;
  enableRerank?: boolean;
  documentId?: string | null;
  documentVersion?: number | null;
  headingPath?: string | null;
  explicitFilter?: MetadataFilter;
  inferredFilter?: MetadataFilter;
  /** 是否同步执行 FAQ 候选检索与资格筛选（默认 true） */
  includeFaqs?: boolean;
  /** 是否为调试台查询（为 true 时严禁递增 FAQ hitCount） */
  isDebugQuery?: boolean;
  /** 每个知识库最多召回的 FAQ 候选数（默认 20） */
  faqTopK?: number;
}

/** 可注入依赖（便于单元测试隔离数据库与外部向量服务） */
export interface ScopedKnowledgeRetrievalDeps {
  findKnowledgeBase?: (knowledgeBaseId: string) => Promise<ScopedKnowledgeBaseRecord | null>;
  hybridRetrievalFn?: typeof hybridRetrieval;
  embedQueryFn?: (query: string) => Promise<number[]>;
  searchFaqsFn?: typeof searchFaqsDense;
  /** 保留接口占位供后续对话采用路径注入；调试查询与本执行器默认绝不调用 */
  incrementFaqHitCountFn?: (faqId: string) => Promise<void>;
}

/** 内部附带单库完整检索明细的执行结果（供调试路由复用） */
export interface ScopedKnowledgeRetrievalOutput extends ScopedRetrievalExecutionSummary {
  /** 各库对应的原始混合检索结果映射 */
  perKnowledgeBaseResults: Record<string, HybridRetrievalExtendedResult>;
  /** 本次执行实际尝试调用向量化的次数（含失败降级尝试） */
  embeddingCalls: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeAnswerText(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

function normalizeTagList(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  return raw
    .filter((item): item is string => typeof item === 'string' || typeof item === 'number')
    .map((item) => String(item).trim())
    .filter(Boolean);
}

function skipFaq(
  candidate: FaqEligibilityCandidateInput,
  skipReason: string
): FaqEligibilityVerdict {
  return {
    eligible: false,
    skipped: {
      faqId: candidate.faqId,
      knowledgeBaseId: candidate.knowledgeBaseId,
      question: candidate.question,
      skipReason,
    },
  };
}

/**
 * 核对元数据快照中的 tags 字段是否满足明确过滤条件
 */
function matchesTagsCondition(
  snapshotTags: string[],
  condition: unknown
): boolean {
  const tagSet = new Set(snapshotTags);

  if (Array.isArray(condition)) {
    const required = condition.map((v) => String(v).trim()).filter(Boolean);
    if (required.length === 0) return true;
    return required.some((tag) => tagSet.has(tag));
  }

  if (isPlainObject(condition)) {
    if (Array.isArray(condition.$in)) {
      const inTags = condition.$in.map((v) => String(v).trim()).filter(Boolean);
      if (inTags.length > 0 && !inTags.some((tag) => tagSet.has(tag))) {
        return false;
      }
    }
    if (Array.isArray(condition.$all)) {
      const allTags = condition.$all.map((v) => String(v).trim()).filter(Boolean);
      if (allTags.length > 0 && !allTags.every((tag) => tagSet.has(tag))) {
        return false;
      }
    }
    if (condition.$eq !== undefined && condition.$eq !== null) {
      const eqTag = String(condition.$eq).trim();
      if (eqTag && !tagSet.has(eqTag)) {
        return false;
      }
    }
    return true;
  }

  const single = String(condition).trim();
  if (!single) return true;
  return tagSet.has(single);
}

/**
 * 核对单个标量或范围操作符条件是否匹配实际快照值
 */
function matchesFieldCondition(actual: unknown, condition: unknown): boolean {
  if (Array.isArray(condition)) {
    if (condition.length === 0) return true;
    const expectedSet = new Set(condition.map((v) => String(v)));
    if (Array.isArray(actual)) {
      return actual.some((item) => expectedSet.has(String(item)));
    }
    return expectedSet.has(String(actual));
  }

  if (isPlainObject(condition)) {
    if (condition.$eq !== undefined && condition.$eq !== null) {
      if (String(actual) !== String(condition.$eq)) return false;
    }
    if (Array.isArray(condition.$in) && condition.$in.length > 0) {
      const inSet = new Set(condition.$in.map((v) => String(v)));
      if (Array.isArray(actual)) {
        if (!actual.some((item) => inSet.has(String(item)))) return false;
      } else if (!inSet.has(String(actual))) {
        return false;
      }
    }
    if (Array.isArray(condition.$all) && condition.$all.length > 0) {
      const actualSet = new Set(Array.isArray(actual) ? actual.map(String) : [String(actual)]);
      if (!condition.$all.every((item) => actualSet.has(String(item)))) return false;
    }
    if (condition.$gte !== undefined && condition.$gte !== null) {
      const actualNum = Number(actual);
      const boundNum = Number(condition.$gte);
      if (Number.isFinite(actualNum) && Number.isFinite(boundNum)) {
        if (actualNum < boundNum) return false;
      } else if (String(actual) < String(condition.$gte)) {
        return false;
      }
    }
    if (condition.$lte !== undefined && condition.$lte !== null) {
      const actualNum = Number(actual);
      const boundNum = Number(condition.$lte);
      if (Number.isFinite(actualNum) && Number.isFinite(boundNum)) {
        if (actualNum > boundNum) return false;
      } else if (String(actual) > String(condition.$lte)) {
        return false;
      }
    }
    return true;
  }

  if (Array.isArray(actual)) {
    return actual.map(String).includes(String(condition));
  }
  return String(actual) === String(condition);
}

/**
 * 判断是否存在答案有分歧的竞争 FAQ 候选
 */
export function detectCompetingFaqs(faqs: FaqEligibilityCandidate[]): boolean {
  const uniqueById = new Map<string, FaqEligibilityCandidate>();
  for (const faq of faqs) {
    if (!uniqueById.has(faq.faqId)) {
      uniqueById.set(faq.faqId, faq);
    }
  }
  if (uniqueById.size < 2) return false;

  const distinctAnswers = new Set<string>();
  for (const faq of uniqueById.values()) {
    distinctAnswers.add(normalizeAnswerText(faq.answer));
    if (distinctAnswers.size >= 2) {
      return true;
    }
  }
  return false;
}

/**
 * 纯函数：核验单条 FAQ 是否满足本轮查询资格
 */
export function evaluateFaqEligibility(
  candidate: FaqEligibilityCandidateInput,
  criteria: FaqEligibilityCriteria
): FaqEligibilityVerdict {
  // 1. 启用状态与复核状态核验
  if (candidate.enabled !== true) {
    return skipFaq(candidate, '该标准问答已停用，本轮不参与匹配');
  }
  if (candidate.reviewStatus !== 'approved') {
    const statusLabel =
      candidate.reviewStatus === 'pending_review' ? '待复核' : (candidate.reviewStatus ?? '未知');
    return skipFaq(candidate, `该标准问答当前处于${statusLabel}状态，本轮不参与匹配`);
  }

  // 2. 指定文档与版本来源核验
  const targetDocId = criteria.documentId?.trim();
  const hasTargetVersion =
    typeof criteria.documentVersion === 'number' && Number.isFinite(criteria.documentVersion);

  if (targetDocId) {
    if (candidate.isIndependent) {
      return skipFaq(candidate, '已限定具体文档，独立标准问答无法证明来源于该文档');
    }
    if (!candidate.sourceDocumentId) {
      return skipFaq(candidate, '已限定具体文档，该标准问答未绑定来源文档，无法证明适用性');
    }
    if (candidate.sourceDocumentId !== targetDocId) {
      return skipFaq(candidate, '该标准问答来源文档与本轮指定文档不一致');
    }
  }

  if (hasTargetVersion) {
    if (candidate.isIndependent) {
      return skipFaq(candidate, '已限定文档版本，独立标准问答无法证明对应版本');
    }
    if (typeof candidate.sourceDocumentVersion !== 'number') {
      return skipFaq(candidate, '已限定文档版本，该标准问答缺少来源版本号，无法证明适用性');
    }
    if (candidate.sourceDocumentVersion !== criteria.documentVersion) {
      return skipFaq(
        candidate,
        `该标准问答来源版本（v${candidate.sourceDocumentVersion}）与本轮指定版本（v${criteria.documentVersion}）不一致`
      );
    }
  }

  // 3. 明确筛选条件（年份、标签与自定义键值）严格核验
  const explicitEntries = criteria.explicitFilter
    ? Object.entries(criteria.explicitFilter).filter(([, v]) => v !== undefined && v !== null)
    : [];

  if (explicitEntries.length > 0) {
    if (!isPlainObject(candidate.sourceMetadataSnapshot)) {
      return skipFaq(
        candidate,
        '已指定明确筛选条件，该标准问答缺少来源元数据快照，无法证明符合条件'
      );
    }

    const snapshot = candidate.sourceMetadataSnapshot;
    const nestedMeta = isPlainObject(snapshot.metadata) ? snapshot.metadata : {};
    const snapshotTags = normalizeTagList(snapshot.tags);

    for (const [rawKey, condition] of explicitEntries) {
      const key = rawKey.trim();
      if (!key) continue;

      if (key === 'tags') {
        if (snapshotTags === null) {
          return skipFaq(
            candidate,
            '该标准问答元数据快照缺少 tags 字段，无法证明符合标签条件'
          );
        }
        if (!matchesTagsCondition(snapshotTags, condition)) {
          return skipFaq(candidate, '该标准问答标签不满足本轮明确筛选条件');
        }
        continue;
      }

      const actualVal = Object.prototype.hasOwnProperty.call(nestedMeta, key)
        ? nestedMeta[key]
        : key !== 'metadata' && Object.prototype.hasOwnProperty.call(snapshot, key)
          ? snapshot[key]
          : undefined;

      if (actualVal === undefined || actualVal === null) {
        return skipFaq(
          candidate,
          `该标准问答元数据快照缺少「${key}」字段，无法证明符合明确筛选条件`
        );
      }

      if (!matchesFieldCondition(actualVal, condition)) {
        return skipFaq(candidate, `该标准问答「${key}」字段不满足本轮明确筛选条件`);
      }
    }
  }

  return {
    eligible: true,
    candidate: {
      faqId: candidate.faqId,
      knowledgeBaseId: candidate.knowledgeBaseId,
      question: candidate.question,
      answer: candidate.answer,
      matchedQuestionText: candidate.matchedQuestionText,
      similarity: candidate.similarity,
      isIndependent: candidate.isIndependent,
      sourceDocumentId: candidate.sourceDocumentId ?? null,
      sourceDocumentVersion: candidate.sourceDocumentVersion ?? null,
      sourceMetadataSnapshot: candidate.sourceMetadataSnapshot ?? null,
    },
  };
}

/**
 * 汇总各知识库状态为整体状态
 */
function aggregateOverallStatus(facts: PerKnowledgeBaseExecutionFact[]): RetrievalExecutionStatus {
  if (facts.length === 0) return 'not_queried';
  if (facts.every((f) => f.status === 'scope_invalid')) return 'scope_invalid';
  if (facts.every((f) => f.status === 'all_failed')) return 'all_failed';

  const hasFailure = facts.some(
    (f) => f.status === 'all_failed' || f.status === 'partial_failed'
  );
  const hasScopeInvalid = facts.some((f) => f.status === 'scope_invalid');
  const hasUsable = facts.some((f) => f.status === 'ok' || f.status === 'empty');

  if (hasFailure || (hasScopeInvalid && hasUsable)) {
    return 'partial_failed';
  }
  if (facts.some((f) => f.status === 'ok')) {
    return 'ok';
  }
  return 'empty';
}

function defaultFindKnowledgeBase(
  knowledgeBaseId: string
): Promise<ScopedKnowledgeBaseRecord | null> {
  return prisma.knowledgeBase.findUnique({
    where: { id: knowledgeBaseId },
    select: { id: true, userId: true, name: true, status: true },
  });
}

/**
 * 执行统一分库检索与 FAQ 资格核验
 */
export async function executeScopedKnowledgeRetrieval(
  input: ScopedKnowledgeRetrievalInput,
  deps: ScopedKnowledgeRetrievalDeps = {}
): Promise<ScopedKnowledgeRetrievalOutput> {
  const uniqueKbIds = Array.from(
    new Set(input.knowledgeBaseIds.map((id) => id.trim()).filter(Boolean))
  );

  if (uniqueKbIds.length === 0) {
    return {
      overallStatus: 'not_queried',
      perKnowledgeBase: [],
      perKnowledgeBaseResults: {},
      chunks: [],
      eligibleFaqs: [],
      skippedFaqs: [],
      hasCompetingFaqs: false,
      embeddingCalls: 0,
    };
  }

  const findKb = deps.findKnowledgeBase ?? defaultFindKnowledgeBase;
  const runHybrid = deps.hybridRetrievalFn ?? hybridRetrieval;
  const embedFn = input.embedQueryFn ?? deps.embedQueryFn ?? embedText;
  const { wrapped: countedEmbed, count: embeddingCount } = createEmbeddingCallCounter(embedFn);
  const runSearchFaqs = deps.searchFaqsFn ?? searchFaqsDense;
  const includeFaqs = input.includeFaqs !== false;
  const faqTopK = input.faqTopK ?? 20;

  // 若启用 FAQ 检索，先共享计算一次查询向量（失败时按库如实记录 FAQ 降级原因）
  let sharedFaqVector: number[] | null = null;
  let sharedFaqEmbedError: string | null = null;
  if (includeFaqs && input.query.trim()) {
    try {
      sharedFaqVector = await countedEmbed(input.query);
    } catch (err: unknown) {
      sharedFaqEmbedError = err instanceof Error ? err.message : String(err);
    }
  }

  const perKnowledgeBaseResults: Record<string, HybridRetrievalExtendedResult> = {};

  const perKnowledgeBase = await Promise.all(
    uniqueKbIds.map(async (knowledgeBaseId): Promise<PerKnowledgeBaseExecutionFact> => {
      const startTime = performance.now();

      // 1. 校验知识库归属与活跃态
      let kbRecord: ScopedKnowledgeBaseRecord | null;
      try {
        kbRecord = await findKb(knowledgeBaseId);
      } catch (err: unknown) {
        return {
          knowledgeBaseId,
          status: 'all_failed',
          errorReason: err instanceof Error ? err.message : '校验知识库状态失败',
          degradationReasons: [],
          explicitFilterApplied: input.explicitFilter,
          inferredFilterApplied: input.inferredFilter,
          relaxedInferredFilter: false,
          denseCandidateCount: 0,
          lexicalCandidateCount: 0,
          returnedChunkCount: 0,
          eligibleFaqs: [],
          skippedFaqs: [],
          durationMs: Math.round(performance.now() - startTime),
        };
      }

      if (!kbRecord || kbRecord.userId !== input.userId) {
        return {
          knowledgeBaseId,
          status: 'scope_invalid',
          errorReason: '知识库不存在或无权访问',
          degradationReasons: [],
          explicitFilterApplied: input.explicitFilter,
          inferredFilterApplied: input.inferredFilter,
          relaxedInferredFilter: false,
          denseCandidateCount: 0,
          lexicalCandidateCount: 0,
          returnedChunkCount: 0,
          eligibleFaqs: [],
          skippedFaqs: [],
          durationMs: Math.round(performance.now() - startTime),
        };
      }

      if (kbRecord.status !== 'active') {
        return {
          knowledgeBaseId,
          knowledgeBaseName: kbRecord.name,
          status: 'scope_invalid',
          errorReason: '知识库已归档或暂停服务',
          degradationReasons: [],
          explicitFilterApplied: input.explicitFilter,
          inferredFilterApplied: input.inferredFilter,
          relaxedInferredFilter: false,
          denseCandidateCount: 0,
          lexicalCandidateCount: 0,
          returnedChunkCount: 0,
          eligibleFaqs: [],
          skippedFaqs: [],
          durationMs: Math.round(performance.now() - startTime),
        };
      }

      // 2. 并发执行正文混合检索与 FAQ 候选检索（故障彼此隔离）
      const degradationReasons: string[] = [];
      let chunkResult: HybridRetrievalExtendedResult | null = null;
      let chunkError: string | null = null;
      let faqError: string | null = null;
      const eligibleFaqs: FaqEligibilityCandidate[] = [];
      const skippedFaqs: SkippedFaqCandidate[] = [];

      const [hybridOutcome, faqOutcome] = await Promise.all([
        (async () => {
          try {
            return {
              ok: true as const,
              data: await runHybrid({
                userId: input.userId,
                knowledgeBaseId,
                query: input.query,
                topK: input.topK,
                enableRerank: input.enableRerank,
                documentId: input.documentId,
                ...(input.documentVersion !== undefined
                  ? { documentVersion: input.documentVersion }
                  : {}),
                headingPath: input.headingPath,
                explicitFilter: input.explicitFilter,
                inferredFilter: input.inferredFilter,
              },
              { embedQueryFn: countedEmbed }),
            };
          } catch (err: unknown) {
            return {
              ok: false as const,
              error: err instanceof Error ? err.message : String(err),
            };
          }
        })(),
        (async () => {
          if (!includeFaqs) {
            return { ok: true as const, data: [] };
          }
          if (!sharedFaqVector) {
            return {
              ok: false as const,
              error: sharedFaqEmbedError
                ? `FAQ 向量化失败：${sharedFaqEmbedError}`
                : 'FAQ 向量化不可用',
            };
          }
          try {
            const matches = await runSearchFaqs({
              userId: input.userId,
              knowledgeBaseIds: [knowledgeBaseId],
              queryVector: sharedFaqVector,
              topK: faqTopK,
            });
            return { ok: true as const, data: matches };
          } catch (err: unknown) {
            return {
              ok: false as const,
              error: `FAQ 检索失败：${err instanceof Error ? err.message : String(err)}`,
            };
          }
        })(),
      ]);

      if (hybridOutcome.ok) {
        chunkResult = hybridOutcome.data;
        perKnowledgeBaseResults[knowledgeBaseId] = chunkResult;
        if (chunkResult.degradationReasons?.length) {
          degradationReasons.push(...chunkResult.degradationReasons);
        }
      } else {
        chunkError = hybridOutcome.error;
      }

      if (faqOutcome.ok) {
        for (const match of faqOutcome.data) {
          const verdict = evaluateFaqEligibility(
            {
              faqId: match.faqId,
              knowledgeBaseId: match.knowledgeBaseId,
              question: match.question,
              answer: match.answer,
              matchedQuestionText: match.matchedQuestionText,
              similarity: match.similarity,
              enabled: match.enabled,
              reviewStatus: match.reviewStatus,
              isIndependent: match.isIndependent,
              sourceDocumentId: match.sourceDocumentId,
              sourceDocumentVersion: match.sourceDocumentVersion,
              sourceMetadataSnapshot: match.sourceMetadataSnapshot ?? null,
            },
            {
              documentId: input.documentId,
              documentVersion: input.documentVersion,
              explicitFilter: input.explicitFilter,
            }
          );
          if (verdict.eligible) {
            eligibleFaqs.push(verdict.candidate);
          } else {
            skippedFaqs.push(verdict.skipped);
          }
        }
      } else {
        faqError = faqOutcome.error;
        degradationReasons.push(faqError);
      }

      // 3. 判定本库状态（严格区分失败、部分失败、正常命中与正常零命中）
      let status: RetrievalExecutionStatus;
      let errorReason: string | undefined;

      if (chunkError) {
        errorReason = chunkError;
        if (includeFaqs && faqOutcome.ok && eligibleFaqs.length > 0) {
          status = 'partial_failed';
        } else {
          status = 'all_failed';
        }
      } else if (faqError) {
        errorReason = faqError;
        status =
          chunkResult && chunkResult.chunks.length > 0 ? 'ok' : 'partial_failed';
      } else if (
        (chunkResult && chunkResult.chunks.length > 0) ||
        eligibleFaqs.length > 0
      ) {
        status = 'ok';
      } else {
        status = 'empty';
      }

      // 调试查询与统一执行器默认绝不递增 KnowledgeFaq.hitCount
      if (input.isDebugQuery) {
        // 显式保持无副作用
      }

      // 如实推导排序/降级路径说明（供当轮诊断展示）
      const denseCount = chunkResult?.denseMatches.length ?? 0;
      const lexicalCount = chunkResult?.lexicalMatches.length ?? 0;
      const isReranked = chunkResult ? Boolean(chunkResult.isReranked) : undefined;
      let rankingPath: string | undefined;
      if (chunkResult) {
        if (denseCount > 0 && lexicalCount > 0) {
          if (isReranked) {
            rankingPath = 'RRF + Cross-Encoder 精排';
          } else if (degradationReasons.some((r) => r.includes('精排') || r.toLowerCase().includes('rerank'))) {
            rankingPath = 'RRF 融合排序（精排降级）';
          } else {
            rankingPath = 'RRF 融合排序';
          }
        } else if (denseCount > 0) {
          rankingPath = isReranked ? '纯稠密向量降级 + 精排' : '纯稠密向量降级';
        } else if (lexicalCount > 0) {
          rankingPath = isReranked ? '纯词法全文降级 + 精排' : '纯词法全文降级';
        } else {
          rankingPath = isReranked ? 'RRF + Cross-Encoder 精排' : '无候选命中';
        }
      }

      return {
        knowledgeBaseId,
        knowledgeBaseName: kbRecord.name,
        status,
        ...(errorReason ? { errorReason } : {}),
        ...(chunkError ? { chunkErrorReason: chunkError } : {}),
        ...(faqError ? { faqErrorReason: faqError } : {}),
        ...(isReranked !== undefined ? { isReranked } : {}),
        ...(rankingPath ? { rankingPath } : {}),
        degradationReasons,
        explicitFilterApplied:
          chunkResult?.explicitFilterApplied ?? input.explicitFilter,
        inferredFilterApplied: chunkResult?.relaxedInferredFilter
          ? undefined
          : (chunkResult?.inferredFilterApplied ?? input.inferredFilter),
        relaxedInferredFilter: Boolean(chunkResult?.relaxedInferredFilter),
        ...(chunkResult?.relaxationNotice
          ? { relaxationNotice: chunkResult.relaxationNotice }
          : {}),
        denseCandidateCount: denseCount,
        lexicalCandidateCount: lexicalCount,
        returnedChunkCount: chunkResult?.chunks.length ?? 0,
        eligibleFaqs,
        skippedFaqs,
        durationMs: Math.round(performance.now() - startTime),
      };
    })
  );

  // 聚合所有库的切片、合格 FAQ 与跳过 FAQ（保留全部合格冲突候选）
  const chunks: RetrievedChunk[] = [];
  const eligibleFaqs: FaqEligibilityCandidate[] = [];
  const skippedFaqs: SkippedFaqCandidate[] = [];

  for (const fact of perKnowledgeBase) {
    const kbResult = perKnowledgeBaseResults[fact.knowledgeBaseId];
    if (kbResult?.chunks?.length) {
      chunks.push(...kbResult.chunks);
    }
    eligibleFaqs.push(...fact.eligibleFaqs);
    skippedFaqs.push(...fact.skippedFaqs);
  }

  chunks.sort((a, b) => b.score - a.score);
  eligibleFaqs.sort((a, b) => b.similarity - a.similarity);

  return {
    overallStatus: aggregateOverallStatus(perKnowledgeBase),
    perKnowledgeBase,
    perKnowledgeBaseResults,
    chunks,
    eligibleFaqs,
    skippedFaqs,
    hasCompetingFaqs: detectCompetingFaqs(eligibleFaqs),
    embeddingCalls: embeddingCount(),
  };
}
