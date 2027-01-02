import { RAG_FAQ_CONFIG } from '@repo/shared';
import type {
  ChatScene,
  MetadataFilterLoose,
  RetrievalConflictSummary,
  SkippedFaqCandidate,
  WireMessage,
} from '@repo/shared';
import {
  detectCompetingFaqs,
  evaluateFaqEligibility,
} from '@/lib/rag/scoped-retrieval-executor';
import { adjudicateFaqCandidates } from '@/lib/chat/evidence-adjudication';

export interface FaqKnowledgeBaseFact {
  id: string;
  name?: string;
  updatedAt: Date;
  status: 'active' | string;
}

export interface FaqCandidateFact {
  faqId: string;
  knowledgeBaseId: string;
  userId: string;
  question: string;
  answer: string;
  matchedQuestionText: string;
  similarity: number;
  enabled: boolean;
  reviewStatus?: 'approved' | 'pending_review' | string;
  reviewReason?: string | null;
  isIndependent?: boolean;
  sourceDocumentId?: string | null;
  sourceDocumentVersion?: number | null;
  sourceKnowledgeBaseId?: string | null;
  sourceMetadataSnapshot?: Record<string, unknown> | null;
  editRevision?: number;
  knowledgeBaseUpdatedAt: Date;
}

/**
 * FAQ 匹配事实 (FaqMatchFacts)
 *
 * 以「采纳形态」为判别键：直出形态由聊天入口使用，命中结果直接作为答复返回；
 * 口径注入形态由知识检索工具使用，命中结果作为权威口径进入模型上下文。
 * 形态而非「是否 Agent」决定裁决规则——同一 Agent 请求内，直出与注入语义相反。
 */
export type FaqMatchFacts =
  | {
      form: 'direct-answer';
      userId: string;
      query: string;
      /** 显式指定知识库；缺省按 FaqMatchScope 默认范围选取 */
      knowledgeBaseId?: string;
      /** 可选限定文档 ID（指定时要求 FAQ 非独立且源自该文档） */
      documentId?: string | null;
      /** 可选限定文档版本（指定时要求来源版本严格一致） */
      documentVersion?: number | null;
      /** 可选明确筛选条件（需全部由来源元数据快照证明满足） */
      explicitFilter?: MetadataFilterLoose;
      /** 是否在采用时递增命中次数（默认 true；调试/预检可设 false） */
      recordHit?: boolean;
      /** Agent 请求不参与直出匹配（ADR-0055 §8） */
      agent: boolean;
      chatScene: ChatScene;
      /** 携带预留号表示场景不可信（旧客户端未投影场景标识），与 chatScene 并列不短路 */
      hasReservation: boolean;
      /** 当前问题：末条且为用户消息的消息；末条非用户消息即无当前问题 */
      currentMessage: WireMessage | null;
    }
  | {
      form: 'context-injection';
      userId: string;
      query: string;
      knowledgeBaseId?: string;
      /** 可选限定文档 ID */
      documentId?: string | null;
      /** 可选限定文档版本 */
      documentVersion?: number | null;
      /** 可选明确筛选条件 */
      explicitFilter?: MetadataFilterLoose;
      /** 是否在采用时递增命中次数（默认 true；调试/预检可设 false） */
      recordHit?: boolean;
    };

export type NoMatchReason =
  | 'scene-ineligible'
  | 'agent-ineligible'
  | 'comparison-scene'
  | 'reservation-scoped'
  | 'no-current-question'
  | 'attachments'
  | 'empty-query'
  | 'query-too-long'
  | 'access-denied'
  | 'no-scope'
  | 'no-candidate'
  | 'below-threshold'
  | 'competing-conflict'
  | 'lookup-failed';

export interface KnowledgeFaqMatchFact {
  faqId: string;
  knowledgeBaseId: string;
  question: string;
  answer: string;
  matchedQuestionText: string;
  similarity: number;
}

export type KnowledgeFaqMatchDecision =
  | {
      kind: 'short-circuit';
      faq: KnowledgeFaqMatchFact;
      queriedKnowledgeBases?: Array<{ id: string; name?: string }>;
      competingFaqs?: KnowledgeFaqMatchFact[];
      conflictSummary?: RetrievalConflictSummary;
      skippedFaqs?: SkippedFaqCandidate[];
    }
  | {
      kind: 'ground-truth';
      faq: KnowledgeFaqMatchFact;
      queriedKnowledgeBases?: Array<{ id: string; name?: string }>;
      competingFaqs?: KnowledgeFaqMatchFact[];
      conflictSummary?: RetrievalConflictSummary;
      skippedFaqs?: SkippedFaqCandidate[];
    }
  | {
      kind: 'no-match';
      reason: NoMatchReason;
      queriedKnowledgeBases?: Array<{ id: string; name?: string }>;
      competingFaqs?: KnowledgeFaqMatchFact[];
      conflictSummary?: RetrievalConflictSummary;
      skippedFaqs?: SkippedFaqCandidate[];
    };

export interface KnowledgeFaqPolicyDeps {
  findActiveKnowledgeBases: (userId: string, limit: number) => Promise<FaqKnowledgeBaseFact[]>;
  validateKnowledgeBase: (userId: string, knowledgeBaseId: string) => Promise<boolean>;
  embedQuery: (query: string) => Promise<number[]>;
  findCandidates: (input: {
    userId: string;
    knowledgeBaseIds: string[];
    queryVector: number[];
    limit: number;
  }) => Promise<FaqCandidateFact[]>;
  incrementHitCount: (faqId: string) => Promise<void>;
  warn: (message: string, error: unknown) => void;
}

const CANDIDATE_LIMIT = 20;

function noMatch(reason: NoMatchReason): KnowledgeFaqMatchDecision {
  return { kind: 'no-match', reason };
}

function compareCandidates(a: FaqCandidateFact, b: FaqCandidateFact): number {
  if (a.similarity !== b.similarity) return b.similarity - a.similarity;
  const timeDiff = b.knowledgeBaseUpdatedAt.getTime() - a.knowledgeBaseUpdatedAt.getTime();
  if (timeDiff !== 0) return timeDiff;
  return a.faqId < b.faqId ? -1 : a.faqId > b.faqId ? 1 : 0;
}

export function createKnowledgeFaqMatchPolicy(deps: KnowledgeFaqPolicyDeps) {
  function adopt(
    decision: Extract<KnowledgeFaqMatchDecision, { kind: 'short-circuit' | 'ground-truth' }>,
    recordHit = true // qa-mutate-ignore: 全部内部调用点均显式传入 shouldRecordHit，默认参数仅作防御占位
  ): KnowledgeFaqMatchDecision {
    if (recordHit) {
      try {
        void Promise.resolve(deps.incrementHitCount(decision.faq.faqId)).catch(() => {});
      } catch {
        // 计数是尽力而为的辅助副作用，不得改变已作出的匹配决策
      }
    }
    return decision;
  }

  function toFact(best: FaqCandidateFact): KnowledgeFaqMatchFact {
    return {
      faqId: best.faqId,
      knowledgeBaseId: best.knowledgeBaseId,
      question: best.question,
      answer: best.answer,
      matchedQuestionText: best.matchedQuestionText,
      similarity: best.similarity,
    };
  }

  /**
   * 直出形态的资格裁决（ADR-0055 §2 场景决策矩阵的普通聊天行）。
   * 在任何外部 IO 之前完成，避免无谓的向量化与候选查询。
   */
  function directAnswerIneligible(
    facts: Extract<FaqMatchFacts, { form: 'direct-answer' }>
  ): NoMatchReason | null {
    if (facts.agent) return 'agent-ineligible';
    if (facts.chatScene === 'compare') return 'comparison-scene';
    if (facts.hasReservation) return 'reservation-scoped';
    if (!facts.currentMessage || facts.currentMessage.role !== 'user') {
      return 'no-current-question';
    }
    if (facts.currentMessage.attachments && facts.currentMessage.attachments.length > 0) {
      return 'attachments';
    }
    if (facts.currentMessage.content.trim().length > RAG_FAQ_CONFIG.maxQuestionLength) {
      return 'query-too-long';
    }
    return null;
  }

  async function match(
    input: FaqMatchFacts,
    options?: { hooks?: { onEmbedQuery?: () => void } }
  ): Promise<KnowledgeFaqMatchDecision> {
    // 直出形态先裁决资格：不合格时不发起任何 embedding 与候选查询
    if (input.form === 'direct-answer') {
      const ineligible = directAnswerIneligible(input);
      if (ineligible) return noMatch(ineligible);
    }

    const trimmed = input.query.trim();
    if (!trimmed) return noMatch('empty-query');

    try {
      let knowledgeBaseIds: string[];
      let queriedKnowledgeBases: Array<{ id: string; name?: string }> = [];
      const explicitId = input.knowledgeBaseId?.trim();
      if (explicitId) {
        if (!(await deps.validateKnowledgeBase(input.userId, explicitId))) {
          return noMatch('access-denied');
        }
        knowledgeBaseIds = [explicitId];
        queriedKnowledgeBases = [{ id: explicitId }];
      } else {
        const bases = await deps.findActiveKnowledgeBases(input.userId, 3);
        const selectedBases = bases
          .filter((base) => base.status === 'active')
          .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
          .slice(0, 3);
        knowledgeBaseIds = selectedBases.map((base) => base.id);
        queriedKnowledgeBases = selectedBases.map((base) => ({
          id: base.id,
          ...(base.name ? { name: base.name } : {}),
        }));
      }

      if (knowledgeBaseIds.length === 0) return noMatch('no-scope');

      options?.hooks?.onEmbedQuery?.();
      const queryVector = await deps.embedQuery(trimmed);
      const allowedBases = new Set(knowledgeBaseIds);
      const rawCandidates = await deps.findCandidates({
        userId: input.userId,
        knowledgeBaseIds,
        queryVector,
        limit: CANDIDATE_LIMIT,
      });

      const eligibleCandidates: FaqCandidateFact[] = [];
      const skippedFaqs: SkippedFaqCandidate[] = [];

      for (const candidate of rawCandidates) {
        if (candidate.userId !== input.userId || !allowedBases.has(candidate.knowledgeBaseId)) {
          continue;
        }
        const verdict = evaluateFaqEligibility(
          {
            faqId: candidate.faqId,
            knowledgeBaseId: candidate.knowledgeBaseId,
            question: candidate.question,
            answer: candidate.answer,
            matchedQuestionText: candidate.matchedQuestionText,
            similarity: candidate.similarity,
            enabled: candidate.enabled,
            // 缺省 reviewStatus 按 approved 兼容存量调用方
            reviewStatus: candidate.reviewStatus ?? 'approved', // qa-mutate-ignore: 枚举非空字符串或 undefined，?? 与 || 等价
            isIndependent: candidate.isIndependent ?? false, // qa-mutate-ignore: 布尔或 undefined，?? 与 || 等价
            sourceDocumentId: candidate.sourceDocumentId ?? null, // qa-mutate-ignore: 非空 ID 或 null/undefined，?? 与 || 等价
            sourceDocumentVersion: candidate.sourceDocumentVersion ?? null, // qa-mutate-ignore: 正整数版本或 null/undefined，?? 与 || 等价
            sourceMetadataSnapshot: candidate.sourceMetadataSnapshot ?? null, // qa-mutate-ignore: 快照对象或 null/undefined，?? 与 || 等价
          },
          {
            documentId: input.documentId,
            documentVersion: input.documentVersion,
            explicitFilter: input.explicitFilter,
          }
        );
        if (verdict.eligible) {
          eligibleCandidates.push(candidate);
        } else {
          skippedFaqs.push(verdict.skipped);
        }
      }

      const candidates = eligibleCandidates.sort(compareCandidates);

      const best = candidates[0];
      if (!best) {
        return {
          kind: 'no-match',
          reason: 'no-candidate',
          ...(queriedKnowledgeBases.length > 0 ? { queriedKnowledgeBases } : {}), // qa-mutate-ignore: 该分支前置已排除空知识库集合，length 恒 >= 1
          ...(skippedFaqs.length > 0 ? { skippedFaqs } : {}),
        };
      }

      // 直出形态用短路阈值；口径注入形态用权威口径阈值（ADR-0055 §2）
      const threshold =
        input.form === 'direct-answer'
          ? RAG_FAQ_CONFIG.shortCircuitThreshold
          : RAG_FAQ_CONFIG.groundTruthThreshold;

      const qualifying = candidates.filter((candidate) => candidate.similarity >= threshold);
      if (qualifying.length === 0) {
        return {
          kind: 'no-match',
          reason: 'below-threshold',
          ...(queriedKnowledgeBases.length > 0 ? { queriedKnowledgeBases } : {}), // qa-mutate-ignore: 该分支前置已排除空知识库集合，length 恒 >= 1
          ...(skippedFaqs.length > 0 ? { skippedFaqs } : {}),
        };
      }

      // 冲突检测覆盖全部达标合格候选（绝不只保留最高分，ADR-0105）
      const eligibilityInputs = qualifying.map((c) => ({
        faqId: c.faqId,
        knowledgeBaseId: c.knowledgeBaseId,
        question: c.question,
        answer: c.answer,
        matchedQuestionText: c.matchedQuestionText,
        similarity: c.similarity,
        isIndependent: c.isIndependent ?? false, // qa-mutate-ignore: 布尔或 undefined，?? 与 || 等价
        sourceDocumentId: c.sourceDocumentId ?? null, // qa-mutate-ignore: 非空字符串或 null/undefined，?? 与 || 等价
        sourceDocumentVersion: c.sourceDocumentVersion ?? null, // qa-mutate-ignore: 正整数或 null/undefined，?? 与 || 等价
        sourceMetadataSnapshot: c.sourceMetadataSnapshot ?? null, // qa-mutate-ignore: 对象或 null/undefined，?? 与 || 等价
      }));
      const hasConflict = detectCompetingFaqs(eligibilityInputs);
      const shouldRecordHit = input.recordHit !== false;

      if (hasConflict) {
        const adjudication = adjudicateFaqCandidates(trimmed, eligibilityInputs);
        if (adjudication.status === 'resolved') {
          const winnerFact = qualifying.find((c) => c.faqId === adjudication.winner.faqId) ?? best;
          if (input.form === 'direct-answer') {
            return adopt(
              {
                kind: 'short-circuit',
                faq: toFact(winnerFact),
                ...(queriedKnowledgeBases.length > 0 ? { queriedKnowledgeBases } : {}), // qa-mutate-ignore: 该分支前置已排除空知识库集合，length 恒 >= 1
                conflictSummary: adjudication.conflictSummary,
                ...(skippedFaqs.length > 0 ? { skippedFaqs } : {}),
              },
              shouldRecordHit
            );
          }
          return adopt(
            {
              kind: 'ground-truth',
              faq: toFact(winnerFact),
              ...(queriedKnowledgeBases.length > 0 ? { queriedKnowledgeBases } : {}), // qa-mutate-ignore: 该分支前置已排除空知识库集合，length 恒 >= 1
              conflictSummary: adjudication.conflictSummary,
              ...(skippedFaqs.length > 0 ? { skippedFaqs } : {}),
            },
            shouldRecordHit
          );
        }

        if (adjudication.status === 'unresolved_conflict') {
          const competingFaqs = qualifying.map(toFact);
          if (input.form === 'direct-answer') {
            return {
              kind: 'no-match',
              reason: 'competing-conflict',
              ...(queriedKnowledgeBases.length > 0 ? { queriedKnowledgeBases } : {}), // qa-mutate-ignore: 该分支前置已排除空知识库集合，length 恒 >= 1
              competingFaqs,
              conflictSummary: adjudication.conflictSummary,
              ...(skippedFaqs.length > 0 ? { skippedFaqs } : {}),
            };
          }
          // 存在未决冲突时绝不提前递增 hitCount，避免未采用候选虚增命中计数（ADR-0105 / ADR-0055 §5）
          return {
            kind: 'ground-truth',
            faq: toFact(best),
            ...(queriedKnowledgeBases.length > 0 ? { queriedKnowledgeBases } : {}), // qa-mutate-ignore: 该分支前置已排除空知识库集合，length 恒 >= 1
            competingFaqs,
            conflictSummary: adjudication.conflictSummary,
            ...(skippedFaqs.length > 0 ? { skippedFaqs } : {}),
          };
        }
      }

      if (input.form === 'direct-answer') {
        return adopt(
          {
            kind: 'short-circuit',
            faq: toFact(best),
            ...(queriedKnowledgeBases.length > 0 ? { queriedKnowledgeBases } : {}), // qa-mutate-ignore: 该分支前置已排除空知识库集合，length 恒 >= 1
            ...(skippedFaqs.length > 0 ? { skippedFaqs } : {}),
          },
          shouldRecordHit
        );
      }

      return adopt(
        {
          kind: 'ground-truth',
          faq: toFact(best),
          ...(queriedKnowledgeBases.length > 0 ? { queriedKnowledgeBases } : {}), // qa-mutate-ignore: 该分支前置已排除空知识库集合，length 恒 >= 1
          ...(skippedFaqs.length > 0 ? { skippedFaqs } : {}),
        },
        shouldRecordHit
      );
    } catch (error) {
      deps.warn('[faq-match-policy] 匹配失败，按无 FAQ 降级', error);
      return noMatch('lookup-failed');
    }
  }

  return { match };
}
