import { RAG_FAQ_CONFIG } from '@repo/shared';
import type { ChatScene, WireMessage } from '@repo/shared';

export interface FaqKnowledgeBaseFact {
  id: string;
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
  | { kind: 'short-circuit'; faq: KnowledgeFaqMatchFact }
  | { kind: 'ground-truth'; faq: KnowledgeFaqMatchFact }
  | { kind: 'no-match'; reason: NoMatchReason };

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
    decision: Extract<KnowledgeFaqMatchDecision, { kind: 'short-circuit' | 'ground-truth' }>
  ): KnowledgeFaqMatchDecision {
    try {
      void Promise.resolve(deps.incrementHitCount(decision.faq.faqId)).catch(() => {});
    } catch {
      // 计数是尽力而为的辅助副作用，不得改变已作出的匹配决策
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

  async function match(input: FaqMatchFacts): Promise<KnowledgeFaqMatchDecision> {
    // 直出形态先裁决资格：不合格时不发起任何 embedding 与候选查询
    if (input.form === 'direct-answer') {
      const ineligible = directAnswerIneligible(input);
      if (ineligible) return noMatch(ineligible);
    }

    const trimmed = input.query.trim();
    if (!trimmed) return noMatch('empty-query');

    try {
      let knowledgeBaseIds: string[];
      const explicitId = input.knowledgeBaseId?.trim();
      if (explicitId) {
        if (!(await deps.validateKnowledgeBase(input.userId, explicitId))) {
          return noMatch('access-denied');
        }
        knowledgeBaseIds = [explicitId];
      } else {
        const bases = await deps.findActiveKnowledgeBases(input.userId, 3);
        knowledgeBaseIds = bases
          .filter((base) => base.status === 'active')
          .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
          .slice(0, 3)
          .map((base) => base.id);
      }

      if (knowledgeBaseIds.length === 0) return noMatch('no-scope');

      const queryVector = await deps.embedQuery(trimmed);
      const allowedBases = new Set(knowledgeBaseIds);
      const candidates = (
        await deps.findCandidates({
          userId: input.userId,
          knowledgeBaseIds,
          queryVector,
          limit: CANDIDATE_LIMIT,
        })
      )
        .filter(
          (candidate) =>
            candidate.userId === input.userId &&
            candidate.enabled &&
            (!candidate.reviewStatus || candidate.reviewStatus === 'approved') &&
            allowedBases.has(candidate.knowledgeBaseId)
        )
        .sort(compareCandidates);

      const best = candidates[0];
      if (!best) return noMatch('no-candidate');

      // 直出形态用短路阈值；口径注入形态用权威口径阈值（ADR-0055 §2）
      const threshold =
        input.form === 'direct-answer'
          ? RAG_FAQ_CONFIG.shortCircuitThreshold
          : RAG_FAQ_CONFIG.groundTruthThreshold;

      if (best.similarity < threshold) return noMatch('below-threshold');

      if (input.form === 'direct-answer') {
        return adopt({ kind: 'short-circuit', faq: toFact(best) });
      }
      return adopt({ kind: 'ground-truth', faq: toFact(best) });
    } catch (error) {
      deps.warn('[faq-match-policy] 匹配失败，按无 FAQ 降级', error);
      return noMatch('lookup-failed');
    }
  }

  return { match };
}
