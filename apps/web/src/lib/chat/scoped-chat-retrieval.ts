/**
 * 普通单聊显式/自动范围查证编排深模块（工单 17 / ADR-0105 / ADR-0106）
 *
 * 供讯飞、豆包、DeepSeek 三适配器共用：
 * 1. resolveTurnConditions：合并明确条件与提问中的限定年份，严格隔离推断条件与明确条件，
 *    遇到不可执行操作符/空值/模糊时间词时如实阻断，绝不静默丢弃限制或扩大范围；
 * 2. resolveTurnScopeTargets：结合会话范围与已授权的当轮目标（含单次跨范围 turn_once）生成目标库/文档；
 * 3. canDeterministicallyVerifyFaqAgainstChunks：保守裁决是否允许免生成直出；
 * 4. runOrdinaryChatScopedRetrieval：复用 executeScopedKnowledgeRetrieval 完成分库并行查询、
 *    无损合并多文档目标事实、装入完整证据块并构造三模型通用有界上下文；
 * 5. prependChatStreamEvents：将前置事件依序插入流首部（确保 scope_status 始终在 retrieval_result 之前）。
 */

import { incrementFaqHitCount, type MetadataFilter } from '@repo/db';
import {
  RAG_FAQ_CONFIG,
  encodeChatStreamEvent,
  sanitizeCitationRecord,
  type ChatStreamEvent,
  type ChatStreamRetrievalResultEvent,
  type ChatStreamRetrievalUsage,
  type CitationAnchor,
  type ConversationKnowledgeScope,
  type FaqEligibilityCandidate,
  type FaqVerificationStatus,
  type KnowledgeDocumentTarget,
  type MetadataFilterLoose,
  type PerKnowledgeBaseExecutionFact,
  type RetrievalActualKnowledgeBase,
  type RetrievalConflictSummary,
  type RetrievalExecutionStatus,
  type RetrievalFaqSummary,
  type RetrievalPerKnowledgeBaseFact,
  type RetrievedChunk,
  type ScopedConditionItem,
  type SkippedFaqCandidate,
  type TurnKnowledgeTarget,
  type WireMessage,
} from '@repo/shared';
import {
  detectCompetingFaqs,
  executeScopedKnowledgeRetrieval,
  type ScopedKnowledgeRetrievalOutput,
} from '@/lib/rag/scoped-retrieval-executor';
import {
  adjudicateFaqCandidates,
  adjudicateFaqWithChunks,
} from '@/lib/chat/evidence-adjudication';
import { MessageEvidenceRegistry } from '@/lib/rag/evidence-packer';
import { formatRetrievedChunksWithCitations } from '@/lib/rag/citation';
import {
  verifyAnswerClaimGrounding,
  type ClaimGroundingSummary,
  type VisibleEvidenceEntry,
} from '@/lib/chat/claim-grounding';

function createDiagnosticsId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `diag-${Date.now()}-${Math.random().toString(16).slice(2)}`; // qa-mutate-ignore: randomUUID 仅返回非空串或 undefined，?? 与 || 语义等价
}

/** 状态标签统一中文映射（聊天与调试台语义同源） */
export function formatRetrievalStatusLabel(status: RetrievalExecutionStatus): string {
  switch (status) {
    case 'not_queried':
      return '本轮未检索';
    case 'empty':
      return '已完成检索，未命中相关资料';
    case 'ok':
      return '已完成检索';
    case 'partial_failed':
      return '部分知识库检索失败';
    case 'all_failed':
      return '知识库检索失败';
    case 'scope_invalid':
      return '已选范围不可用或无法执行';
  }
}

/** 含糊时间词识别规则 */
const AMBIGUOUS_TIME_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /去年下半年/, label: '去年下半年' },
  { re: /去年上半年/, label: '去年上半年' },
  { re: /前年下半年/, label: '前年下半年' },
  { re: /前年上半年/, label: '前年上半年' },
  { re: /大概前几年|前几年|前些年/, label: '前几年' },
  { re: /最近一段时间|前一阵|前阵子|近期大概/, label: '最近一段时间' },
];

/** 不支持的明确条件运算符 */
const UNSUPPORTED_OPERATORS = new Set(['$regex', '$ne', '$not', '$exists', '$nin']);

/** 明确年份限定表达（如「只查 2026 年」「仅看 2025 年」） */
const EXPLICIT_YEAR_PATTERN = /(?:只查|仅查|限定|只看|仅看)\s*(20\d{2})\s*年/;

/** 否定词表（用于保守检测 FAQ 与正文间可能存在的语义反转） */
const NEGATION_TERMS = ['不再', '取消', '废止', '无效', '不适用', '暂停', '禁止', '不允许', '除外', '不可'];

/** 明确/推断条件解析结果 */
export type ResolveTurnConditionsResult = {
  cannotComply: boolean;
  cannotComplyNotice?: string;
  explicitFilter?: MetadataFilterLoose;
  inferredFilter?: MetadataFilterLoose;
  relaxationNotices: string[];
};

function detectAmbiguousText(text: string): string | null {
  for (const item of AMBIGUOUS_TIME_PATTERNS) {
    if (item.re.test(text)) return item.label;
  }
  return null;
}

function validateConditionValue(key: string, value: unknown): string | null {
  if (!key.trim()) return '筛选条件字段名不能为空';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return `筛选条件「${key}」的值不能为空`;
    const ambiguous = detectAmbiguousText(trimmed);
    if (ambiguous) return `筛选条件「${key}」包含含糊时间表达「${ambiguous}」`;
    return null;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return `筛选条件「${key}」的列表不能为空`;
    for (const elem of value) {
      if (typeof elem === 'string') {
        if (!elem.trim()) return `筛选条件「${key}」包含空字符串`;
        const ambiguous = detectAmbiguousText(elem);
        if (ambiguous) return `筛选条件「${key}」包含含糊时间表达「${ambiguous}」`;
      }
    }
    return null;
  }
  if (value && typeof value === 'object') {
    for (const op of Object.keys(value as Record<string, unknown>)) {
      if (UNSUPPORTED_OPERATORS.has(op)) {
        return `筛选条件「${key}」使用了暂不支持的运算符 ${op}`;
      }
    }
  }
  if (value === undefined || value === null) {
    return `筛选条件「${key}」的值不能为空`;
  }
  return null;
}

/**
 * 合并用户明确条件与提问中的限定年份，严格隔离推断条件
 */
export function resolveTurnConditions(params: {
  query: string;
  explicitConditions?: ScopedConditionItem[];
  inferredConditions?: ScopedConditionItem[];
  relaxedExplicitConditions?: boolean;
}): ResolveTurnConditionsResult {
  const relaxationNotices: string[] = [];

  if (!params.relaxedExplicitConditions) {
    const ambiguousInQuery = detectAmbiguousText(params.query);
    if (ambiguousInQuery) {
      return {
        cannotComply: true,
        cannotComplyNotice: `无法可靠解析提问中的时间限制「${ambiguousInQuery}」，未发起扩大范围的检索。请补充明确年份或日期范围后重试。`,
        relaxationNotices,
      };
    }
  }

  const explicitMap: Record<string, unknown> = {};
  const explicitKeys = new Set<string>();

  for (const item of params.explicitConditions ?? []) {
    const key = item.key?.trim() ?? '';
    const invalidReason = validateConditionValue(key, item.value);
    if (invalidReason) {
      return {
        cannotComply: true,
        cannotComplyNotice: `无法遵守明确筛选限制：${invalidReason}。已停止检索且未静默放宽或扩大范围。`,
        relaxationNotices,
      };
    }
    explicitKeys.add(key);
    explicitMap[key] = item.value;
  }

  const yearMatch = EXPLICIT_YEAR_PATTERN.exec(params.query);
  if (yearMatch?.[1] && !explicitKeys.has('year')) {
    const parsedYear = Number.parseInt(yearMatch[1], 10);
    if (Number.isInteger(parsedYear)) {
      explicitKeys.add('year');
      explicitMap.year = parsedYear;
    }
  }

  const inferredMap: Record<string, unknown> = {};
  for (const item of params.inferredConditions ?? []) {
    const key = item.key?.trim() ?? '';
    if (!key) continue;
    // 推断条件严禁覆盖同键明确条件
    if (explicitKeys.has(key)) continue;
    if (item.value === undefined || item.value === null) continue;
    if (typeof item.value === 'string' && !item.value.trim()) continue;
    inferredMap[key] = item.value;
  }

  const hasExplicit = Object.keys(explicitMap).length > 0;
  const hasInferred = Object.keys(inferredMap).length > 0;

  if (params.relaxedExplicitConditions && hasExplicit) {
    relaxationNotices.push(
      '已按您的确认仅本次放宽明确筛选条件，仍严格限定在原知识库与文档范围内。'
    );
    return {
      cannotComply: false,
      explicitFilter: undefined,
      ...(hasInferred ? { inferredFilter: inferredMap } : {}),
      relaxationNotices,
    };
  }

  return {
    cannotComply: false,
    ...(hasExplicit ? { explicitFilter: explicitMap } : {}),
    ...(hasInferred ? { inferredFilter: inferredMap } : {}),
    relaxationNotices,
  };
}

/** 目标范围解析结果 */
export interface ResolvedTurnScopeTargets {
  knowledgeBaseIds: string[];
  documentTargets: KnowledgeDocumentTarget[];
  sourcesByKbId: Record<string, 'explicit' | 'turn_once'>;
  requestedKnowledgeBaseIds: string[];
}

/**
 * 结合会话显式范围与已授权的当轮目标生成本轮查询边界（不写回会话范围）
 */
export function resolveTurnScopeTargets(preFlight: {
  effectiveScope?: ConversationKnowledgeScope;
  turnTarget?: TurnKnowledgeTarget;
}): ResolvedTurnScopeTargets {
  const sessionKbIds = preFlight.effectiveScope?.knowledgeBaseIds ?? [];
  const sessionDocs = preFlight.effectiveScope?.documentTargets ?? [];
  const turnKbIds = preFlight.turnTarget?.knowledgeBaseIds ?? [];
  const turnDocs = preFlight.turnTarget?.documentTargets ?? [];

  const sessionKbSet = new Set(sessionKbIds);
  const sourcesByKbId: Record<string, 'explicit' | 'turn_once'> = {};
  let knowledgeBaseIds: string[];

  if (turnKbIds.length > 0) {
    const outOfScopeTurnIds = turnKbIds.filter((id) => !sessionKbSet.has(id));
    if (outOfScopeTurnIds.length > 0) {
      // 已通过 cross_scope_once 授权的跨范围库：与会话原范围合并并标为 turn_once
      knowledgeBaseIds = Array.from(new Set([...sessionKbIds, ...turnKbIds]));
      for (const id of sessionKbIds) sourcesByKbId[id] = 'explicit';
      for (const id of outOfScopeTurnIds) sourcesByKbId[id] = 'turn_once';
    } else {
      // 当轮目标落在会话范围内：收窄至当轮指定库
      knowledgeBaseIds = Array.from(new Set(turnKbIds));
      for (const id of knowledgeBaseIds) sourcesByKbId[id] = 'explicit';
    }
  } else {
    knowledgeBaseIds = Array.from(new Set(sessionKbIds));
    for (const id of knowledgeBaseIds) sourcesByKbId[id] = 'explicit';
  }

  const allowedKbSet = new Set(knowledgeBaseIds);
  const mergedDocsRaw = turnDocs.length > 0 ? turnDocs : sessionDocs;
  const docSeen = new Set<string>();
  const documentTargets: KnowledgeDocumentTarget[] = [];

  for (const doc of mergedDocsRaw) {
    if (!allowedKbSet.has(doc.knowledgeBaseId)) continue;
    const key = `${doc.knowledgeBaseId}|${doc.documentId}|${doc.documentVersion ?? ''}`;
    if (docSeen.has(key)) continue;
    docSeen.add(key);
    documentTargets.push(doc);
  }

  return {
    knowledgeBaseIds,
    documentTargets,
    sourcesByKbId,
    requestedKnowledgeBaseIds: Array.from(new Set([...sessionKbIds, ...turnKbIds])),
  };
}

function normalizeFactText(text: string): string {
  return text.toLowerCase().replace(/[\s，。；：、！？,.!?;:"'“”‘’()（）[\]{}<>《》\-—]/g, '');
}

function extractNumericTokens(text: string): string[] {
  return Array.from(new Set(text.match(/\d+(?:\.\d+)?/g) ?? []));
}

/**
 * 保守裁决：是否可以不经模型生成直接输出标准问答答案
 */
export function canDeterministicallyVerifyFaqAgainstChunks(
  faq: FaqEligibilityCandidate,
  chunks: RetrievedChunk[]
):
  | { ok: true; mode: 'no_doc_corroboration' | 'corroborated' }
  | { ok: false } {
  if (chunks.length === 0) {
    return { ok: true, mode: 'no_doc_corroboration' };
  }

  // 独立 FAQ 或未绑定文档/版本的 FAQ 在存在正文切片时交由模型综合判断
  if (faq.isIndependent || !faq.sourceDocumentId || typeof faq.sourceDocumentVersion !== 'number') {
    return { ok: false };
  }

  // 所有正文切片必须来自该 FAQ 绑定的同一文档与同一版本
  for (const chunk of chunks) {
    if (
      chunk.documentId !== faq.sourceDocumentId ||
      chunk.documentVersion !== faq.sourceDocumentVersion
    ) {
      return { ok: false };
    }
  }

  const combinedText = chunks.map((c) => c.content).join('\n');
  const normAnswer = normalizeFactText(faq.answer);
  const normCombined = normalizeFactText(combinedText);
  if (!normAnswer || !normCombined) return { ok: false };

  // 否定词一致性守卫：正文出现 FAQ 未包含的否定词时交由模型判断
  for (const term of NEGATION_TERMS) {
    if (combinedText.includes(term) && !faq.answer.includes(term)) {
      return { ok: false };
    }
  }

  // 数值一致性守卫：答案中的数字须全部出现在正文中，且正文若出现其它冲突数字交由模型综合
  const answerNums = extractNumericTokens(faq.answer);
  const chunkNums = new Set(extractNumericTokens(combinedText));
  for (const num of answerNums) {
    if (!chunkNums.has(num)) {
      return { ok: false };
    }
  }
  if (answerNums.length > 0 && chunkNums.size > answerNums.length) {
    return { ok: false };
  }

  // 规范化后正文须完整覆盖标准答案关键事实
  if (!normCombined.includes(normAnswer)) {
    return { ok: false };
  }

  return { ok: true, mode: 'corroborated' };
}

/** 聚合状态（与 scoped-retrieval-executor 规则保持同源） */
function aggregateStatus(facts: RetrievalPerKnowledgeBaseFact[]): RetrievalExecutionStatus {
  if (facts.length === 0) return 'not_queried';
  if (facts.every((f) => f.status === 'scope_invalid')) return 'scope_invalid';
  if (facts.every((f) => f.status === 'all_failed')) return 'all_failed';

  const hasFailure = facts.some((f) => f.status === 'all_failed' || f.status === 'partial_failed');
  const hasScopeInvalid = facts.some((f) => f.status === 'scope_invalid');
  const hasUsable = facts.some((f) => f.status === 'ok' || f.status === 'empty');

  if (hasFailure || (hasScopeInvalid && hasUsable)) return 'partial_failed';
  if (facts.some((f) => f.status === 'ok')) return 'ok';
  return 'empty';
}

function toFaqSummary(
  faq: FaqEligibilityCandidate,
  adoptedIds?: ReadonlySet<string>
): RetrievalFaqSummary {
  return {
    faqId: faq.faqId,
    knowledgeBaseId: faq.knowledgeBaseId,
    question: faq.question,
    similarity: faq.similarity,
    ...(adoptedIds ? { adopted: adoptedIds.has(faq.faqId) } : {}),
  };
}

function toStreamFact(
  fact: PerKnowledgeBaseExecutionFact,
  adoptedIds?: ReadonlySet<string>
): RetrievalPerKnowledgeBaseFact {
  return {
    knowledgeBaseId: fact.knowledgeBaseId,
    ...(fact.knowledgeBaseName ? { knowledgeBaseName: fact.knowledgeBaseName } : {}),
    status: fact.status,
    ...(fact.errorReason ? { errorReason: fact.errorReason } : {}),
    ...(fact.chunkErrorReason ? { chunkErrorReason: fact.chunkErrorReason } : {}),
    ...(fact.faqErrorReason ? { faqErrorReason: fact.faqErrorReason } : {}),
    ...(fact.isReranked !== undefined ? { isReranked: fact.isReranked } : {}),
    ...(fact.rankingPath ? { rankingPath: fact.rankingPath } : {}),
    degradationReasons: [...fact.degradationReasons],
    ...(fact.explicitFilterApplied ? { explicitFilterApplied: fact.explicitFilterApplied } : {}),
    ...(fact.inferredFilterApplied ? { inferredFilterApplied: fact.inferredFilterApplied } : {}),
    relaxedInferredFilter: fact.relaxedInferredFilter,
    ...(fact.relaxationNotice ? { relaxationNotice: fact.relaxationNotice } : {}),
    denseCandidateCount: fact.denseCandidateCount,
    lexicalCandidateCount: fact.lexicalCandidateCount,
    returnedChunkCount: fact.returnedChunkCount,
    eligibleFaqs: fact.eligibleFaqs.map((f) => toFaqSummary(f, adoptedIds)),
    skippedFaqs: fact.skippedFaqs.map((s) => ({ ...s })),
    durationMs: fact.durationMs,
  };
}

/** 将同一知识库下的多次文档目标执行事实无损合并为单条分库事实 */
function mergeKbFacts(facts: PerKnowledgeBaseExecutionFact[]): PerKnowledgeBaseExecutionFact {
  if (facts.length === 1) return facts[0]!;
  const first = facts[0]!;
  const errorReasons = Array.from(
    new Set(facts.map((f) => f.errorReason).filter((r): r is string => Boolean(r && r.trim())))
  );
  const chunkErrorReasons = Array.from(
    new Set(facts.map((f) => f.chunkErrorReason).filter((r): r is string => Boolean(r && r.trim())))
  );
  const faqErrorReasons = Array.from(
    new Set(facts.map((f) => f.faqErrorReason).filter((r): r is string => Boolean(r && r.trim())))
  );
  const rankingPaths = Array.from(
    new Set(facts.map((f) => f.rankingPath).filter((r): r is string => Boolean(r && r.trim())))
  );
  const degradationReasons = Array.from(
    new Set(facts.flatMap((f) => f.degradationReasons).filter(Boolean))
  );
  const relaxationNotices = Array.from(
    new Set(facts.map((f) => f.relaxationNotice).filter((n): n is string => Boolean(n && n.trim())))
  );
  const eligibleMap = new Map<string, FaqEligibilityCandidate>();
  for (const f of facts) {
    for (const faq of f.eligibleFaqs) {
      const prev = eligibleMap.get(faq.faqId);
      if (!prev || faq.similarity > prev.similarity) {
        eligibleMap.set(faq.faqId, faq);
      }
    }
  }
  const skippedMap = new Map<string, SkippedFaqCandidate>();
  for (const f of facts) {
    for (const s of f.skippedFaqs) {
      if (!skippedMap.has(s.faqId)) skippedMap.set(s.faqId, s);
    }
  }
  const mergedStatus = aggregateStatus(facts.map((f) => toStreamFact(f)));
  const isRerankedKnown = facts.some((f) => f.isReranked !== undefined);

  return {
    knowledgeBaseId: first.knowledgeBaseId,
    knowledgeBaseName: facts.find((f) => f.knowledgeBaseName)?.knowledgeBaseName,
    status: mergedStatus,
    ...(errorReasons.length > 0 ? { errorReason: errorReasons.join('；') } : {}),
    ...(chunkErrorReasons.length > 0 ? { chunkErrorReason: chunkErrorReasons.join('；') } : {}),
    ...(faqErrorReasons.length > 0 ? { faqErrorReason: faqErrorReasons.join('；') } : {}),
    ...(isRerankedKnown ? { isReranked: facts.some((f) => f.isReranked === true) } : {}),
    ...(rankingPaths.length > 0 ? { rankingPath: rankingPaths.join(' / ') } : {}),
    degradationReasons,
    explicitFilterApplied: first.explicitFilterApplied,
    inferredFilterApplied: facts.some((f) => f.relaxedInferredFilter)
      ? undefined
      : first.inferredFilterApplied,
    relaxedInferredFilter: facts.some((f) => f.relaxedInferredFilter),
    ...(relaxationNotices.length > 0 ? { relaxationNotice: relaxationNotices.join('；') } : {}),
    denseCandidateCount: facts.reduce((sum, f) => sum + f.denseCandidateCount, 0),
    lexicalCandidateCount: facts.reduce((sum, f) => sum + f.lexicalCandidateCount, 0),
    returnedChunkCount: facts.reduce((sum, f) => sum + f.returnedChunkCount, 0),
    eligibleFaqs: Array.from(eligibleMap.values()),
    skippedFaqs: Array.from(skippedMap.values()),
    durationMs: facts.reduce((sum, f) => sum + f.durationMs, 0),
  };
}

/** 在消息数组首位注入或合并系统证据与范围说明（讯飞 / 豆包 / DeepSeek 三适配器通用） */
function buildGroundedMessages(
  messages: WireMessage[],
  groundingBlock: string
): WireMessage[] {
  const trimmedBlock = groundingBlock.trim();
  if (!trimmedBlock) return messages;
  const first = messages[0];
  if (first && first.role === 'system') {
    const mergedContent = first.content.trim()
      ? `${first.content.trim()}\n\n${trimmedBlock}`
      : trimmedBlock;
    return [{ ...first, content: mergedContent }, ...messages.slice(1)];
  }
  return [{ role: 'system', content: trimmedBlock }, ...messages];
}

/** 普通单聊显式范围检索入参 */
export interface OrdinaryChatScopedRetrievalInput {
  userId: string;
  query: string;
  messages: WireMessage[];
  effectiveScope?: ConversationKnowledgeScope;
  turnTarget?: TurnKnowledgeTarget;
  explicitConditions?: ScopedConditionItem[];
  inferredConditions?: ScopedConditionItem[];
  relaxedExplicitConditions?: boolean;
  topK?: number;
}

/** 普通单聊显式范围检索依赖注入 */
export interface OrdinaryChatScopedRetrievalDeps {
  executeScopedRetrievalFn?: typeof executeScopedKnowledgeRetrieval;
  incrementFaqHitCountFn?: (faqId: string) => Promise<void>;
  maxContextChars?: number;
  maxBlockChars?: number;
}

/** 普通单聊显式范围检索结果 */
export type OrdinaryChatScopedRetrievalResult =
  | {
      kind: 'cannot_comply';
      noticeText: string;
      retrievalEvent: ChatStreamRetrievalResultEvent;
    }
  | {
      kind: 'short_circuit';
      directText: string;
      adoptedFaq: FaqEligibilityCandidate;
      hasDocCorroboration: boolean;
      retrievalEvent: ChatStreamRetrievalResultEvent;
    }
  | {
      kind: 'faq_verification_incomplete';
      directText: string;
      adoptedFaq: FaqEligibilityCandidate;
      reason: string;
      retrievalEvent: ChatStreamRetrievalResultEvent;
    }
  | {
      kind: 'all_failed_notice';
      directText: string;
      retrievalEvent: ChatStreamRetrievalResultEvent;
    }
  | {
      kind: 'generate_with_evidence';
      groundedMessages: WireMessage[];
      citations?: Record<number, CitationAnchor>;
      adoptedFaqs: FaqEligibilityCandidate[];
      hasCompetingFaqs: boolean;
      usedPrivateKnowledge: boolean;
      hasFailureGap: boolean;
      missingSummary?: string;
      retrievalEvent: ChatStreamRetrievalResultEvent;
    };

/**
 * 执行普通单聊显式/已授权范围查证（并行查询 FAQ 与正文切片并等待全部核对结果）
 */
export async function runOrdinaryChatScopedRetrieval(
  input: OrdinaryChatScopedRetrievalInput,
  deps: OrdinaryChatScopedRetrievalDeps = {}
): Promise<OrdinaryChatScopedRetrievalResult> {
  const startedAt = performance.now();
  const turnDiagnosticsId = createDiagnosticsId();
  const recordedAt = new Date().toISOString();
  const executeScoped = deps.executeScopedRetrievalFn ?? executeScopedKnowledgeRetrieval;
  const incrementHit = deps.incrementFaqHitCountFn ?? incrementFaqHitCount;

  const scopeTargets = resolveTurnScopeTargets({
    effectiveScope: input.effectiveScope,
    turnTarget: input.turnTarget,
  });

  const conditionResult = resolveTurnConditions({
    query: input.query,
    explicitConditions: input.explicitConditions,
    inferredConditions: input.inferredConditions,
    relaxedExplicitConditions: input.relaxedExplicitConditions,
  });

  // 无法遵守明确条件：立即阻断，不调用底层检索、不扩搜、不预留生成额度
  if (conditionResult.cannotComply) {
    const notice =
      conditionResult.cannotComplyNotice ??
      '无法遵守当前明确筛选限制，已停止检索且未扩大范围。';
    const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
    const retrievalUsage: ChatStreamRetrievalUsage = {
      embeddingCalls: 0,
      rerankCalls: 0,
      queriedKnowledgeBaseCount: 0,
      durationMs,
      generationBilled: false,
    };
    return {
      kind: 'cannot_comply',
      noticeText: notice,
      retrievalEvent: {
        type: 'retrieval_result',
        turnDiagnosticsId,
        recordedAt,
        scopeMode: 'explicit',
        requestedKnowledgeBaseIds: scopeTargets.requestedKnowledgeBaseIds,
        actualKnowledgeBases: [],
        ...(scopeTargets.documentTargets.length > 0
          ? { documentTargets: scopeTargets.documentTargets }
          : {}),
        overallStatus: 'scope_invalid',
        statusLabel: formatRetrievalStatusLabel('scope_invalid'),
        perKnowledgeBase: [],
        cannotComplyNotice: notice,
        retrievalUsage,
      },
    };
  }

  // 构建待执行任务：同一库多个 documentTargets 按目标分别执行再无损合并
  const tasks: Array<() => Promise<ScopedKnowledgeRetrievalOutput>> = [];
  const docsByKb = new Map<string, KnowledgeDocumentTarget[]>();
  for (const doc of scopeTargets.documentTargets) {
    const list = docsByKb.get(doc.knowledgeBaseId) ?? [];
    list.push(doc);
    docsByKb.set(doc.knowledgeBaseId, list);
  }

  const kbsWithoutDocTarget: string[] = [];
  for (const kbId of scopeTargets.knowledgeBaseIds) {
    const docs = docsByKb.get(kbId);
    if (docs && docs.length > 0) {
      for (const doc of docs) {
        tasks.push(() =>
          executeScoped({
            userId: input.userId,
            knowledgeBaseIds: [kbId],
            query: input.query,
            topK: input.topK ?? 8,
            documentId: doc.documentId,
            ...(doc.documentVersion !== undefined ? { documentVersion: doc.documentVersion } : {}),
            explicitFilter: conditionResult.explicitFilter as MetadataFilter | undefined,
            inferredFilter: conditionResult.inferredFilter as MetadataFilter | undefined,
            includeFaqs: true,
            isDebugQuery: false,
          })
        );
      }
    } else {
      kbsWithoutDocTarget.push(kbId);
    }
  }

  if (kbsWithoutDocTarget.length > 0) {
    tasks.push(() =>
      executeScoped({
        userId: input.userId,
        knowledgeBaseIds: kbsWithoutDocTarget,
        query: input.query,
        topK: input.topK ?? 8,
        explicitFilter: conditionResult.explicitFilter as MetadataFilter | undefined,
        inferredFilter: conditionResult.inferredFilter as MetadataFilter | undefined,
        includeFaqs: true,
        isDebugQuery: false,
      })
    );
  }

  const rawOutputs = await Promise.all(tasks.map((run) => run()));

  // 按知识库归组并无损合并执行事实
  const factsByKb = new Map<string, PerKnowledgeBaseExecutionFact[]>();
  const chunkSeen = new Set<string>();
  const allChunks: RetrievedChunk[] = [];
  const faqMap = new Map<string, FaqEligibilityCandidate>();
  const skippedMap = new Map<string, SkippedFaqCandidate>();
  let rerankCalls = 0;

  let embeddingCallsTotal = 0;
  for (const out of rawOutputs) {
    embeddingCallsTotal += out.embeddingCalls;
    for (const fact of out.perKnowledgeBase) {
      const list = factsByKb.get(fact.knowledgeBaseId) ?? [];
      list.push(fact);
      factsByKb.set(fact.knowledgeBaseId, list);
    }
    for (const kbRes of Object.values(out.perKnowledgeBaseResults ?? {})) {
      if (kbRes?.isReranked) rerankCalls += 1;
    }
    for (const chunk of out.chunks) {
      if (chunkSeen.has(chunk.chunkId)) continue;
      chunkSeen.add(chunk.chunkId);
      allChunks.push(chunk);
    }
    for (const faq of out.eligibleFaqs) {
      const prev = faqMap.get(faq.faqId);
      if (!prev || faq.similarity > prev.similarity) {
        faqMap.set(faq.faqId, faq);
      }
    }
    for (const s of out.skippedFaqs) {
      if (!skippedMap.has(s.faqId)) skippedMap.set(s.faqId, s);
    }
  }

  allChunks.sort((a, b) => b.score - a.score);
  const eligibleFaqs = Array.from(faqMap.values()).sort((a, b) => b.similarity - a.similarity);
  const skippedFaqs = Array.from(skippedMap.values());
  const mergedKbFacts = scopeTargets.knowledgeBaseIds
    .map((id) => factsByKb.get(id))
    .filter((list): list is PerKnowledgeBaseExecutionFact[] => Boolean(list && list.length > 0))
    .map(mergeKbFacts);

  const hasCompetingFaqs = detectCompetingFaqs(eligibleFaqs);
  const faqAdjudication =
    eligibleFaqs.length > 0 ? adjudicateFaqCandidates(input.query, eligibleFaqs) : null;
  const resolvedFaqWinner =
    faqAdjudication?.status === 'resolved' || faqAdjudication?.status === 'single_or_consistent'
      ? faqAdjudication.winner
      : undefined;
  const hasUnresolvedFaqConflict = faqAdjudication?.status === 'unresolved_conflict';

  const degradationReasons = Array.from(
    new Set(mergedKbFacts.flatMap((f) => f.degradationReasons).filter(Boolean))
  );
  const relaxationNotices = Array.from(
    new Set([
      ...conditionResult.relaxationNotices,
      ...mergedKbFacts
        .map((f) => f.relaxationNotice)
        .filter((n): n is string => Boolean(n && n.trim())),
    ])
  );

  // 汇总 FAQ 通道独立故障原因（单列呈现，不阻断正文回答）
  const faqFailureReasons = Array.from(
    new Set(
      mergedKbFacts
        .map((f) => f.faqErrorReason)
        .filter((r): r is string => Boolean(r && r.trim()))
    )
  );
  const faqFailureReason = faqFailureReasons.length > 0 ? faqFailureReasons.join('；') : undefined;

  // 汇总正文通道故障原因（用于判定核验未完成）
  const chunkFailureReasons = Array.from(
    new Set(
      mergedKbFacts
        .filter((f) => f.chunkErrorReason || f.status === 'all_failed' || f.status === 'partial_failed' || f.status === 'scope_invalid')
        .map((f) => f.chunkErrorReason ?? f.errorReason)
        .filter((r): r is string => Boolean(r && r.trim()))
    )
  );
  const chunkFailureSummary = chunkFailureReasons.length > 0 ? chunkFailureReasons.join('；') : undefined;

  const actualKnowledgeBases: RetrievalActualKnowledgeBase[] = mergedKbFacts.map((fact) => ({
    id: fact.knowledgeBaseId,
    ...(fact.knowledgeBaseName ? { name: fact.knowledgeBaseName } : {}),
    source: scopeTargets.sourcesByKbId[fact.knowledgeBaseId] ?? 'explicit',
  }));

  const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
  const streamFactsBase = mergedKbFacts.map((f) => toStreamFact(f));
  const overallStatus = aggregateStatus(streamFactsBase);
  const hasAnyFailure = mergedKbFacts.some(
    (f) => f.status === 'all_failed' || f.status === 'partial_failed' || f.status === 'scope_invalid'
  );

  // 分支 3：全部查询失败且无合格 FAQ → 明确提示失败（绝不说查无资料，免生成费）
  if (overallStatus === 'all_failed' && eligibleFaqs.length === 0) {
    const failedLines = mergedKbFacts.map(
      (f) =>
        `- ${f.knowledgeBaseName ? `《${f.knowledgeBaseName}》` : f.knowledgeBaseId}：${f.errorReason ?? formatRetrievalStatusLabel(f.status)}`
    );
    const directText = [
      '本次知识库查询全部失败，无法核实所选资料（并非查无资料），请重试失败的知识库。',
      ...(failedLines.length > 0 ? ['', ...failedLines] : []),
    ].join('\n');
    const retrievalUsage: ChatStreamRetrievalUsage = {
      embeddingCalls: embeddingCallsTotal,
      rerankCalls,
      queriedKnowledgeBaseCount: mergedKbFacts.length,
      durationMs,
      generationBilled: false,
    };
    return {
      kind: 'all_failed_notice',
      directText,
      retrievalEvent: {
        type: 'retrieval_result',
        turnDiagnosticsId,
        recordedAt,
        scopeMode: 'explicit',
        requestedKnowledgeBaseIds: scopeTargets.requestedKnowledgeBaseIds,
        actualKnowledgeBases,
        ...(scopeTargets.documentTargets.length > 0
          ? { documentTargets: scopeTargets.documentTargets }
          : {}),
        overallStatus,
        statusLabel: formatRetrievalStatusLabel(overallStatus),
        perKnowledgeBase: mergedKbFacts.map((f) => toStreamFact(f)),
        ...(skippedFaqs.length > 0 ? { skippedFaqs } : {}),
        hasCompetingFaqs: false,
        ...(faqFailureReason ? { faqFailureReason } : {}),
        ...(degradationReasons.length > 0 ? { degradationReasons } : {}),
        ...(relaxationNotices.length > 0 ? { relaxationNotices } : {}),
        retrievalUsage,
      },
    };
  }

  // 对唯一胜出或无竞争 FAQ 与正文切片进行核对裁决
  const topFaq = resolvedFaqWinner ?? eligibleFaqs[0];
  const chunkAdjudication =
    topFaq && !hasUnresolvedFaqConflict
      ? adjudicateFaqWithChunks(input.query, topFaq, allChunks)
      : null;

  let conflictSummary: RetrievalConflictSummary | undefined =
    faqAdjudication?.status === 'unresolved_conflict' || faqAdjudication?.status === 'resolved'
      ? faqAdjudication.conflictSummary
      : chunkAdjudication && 'conflictSummary' in chunkAdjudication
        ? chunkAdjudication.conflictSummary
        : undefined;

  // 分支 1：无失败库、无未决冲突、FAQ 达直出阈值且通过正文一致性核验（含正文正常零命中）
  if (
    !hasAnyFailure &&
    !hasUnresolvedFaqConflict &&
    topFaq &&
    topFaq.similarity >= RAG_FAQ_CONFIG.shortCircuitThreshold &&
    (chunkAdjudication?.status === 'consistent_no_chunks' ||
      chunkAdjudication?.status === 'consistent_corroborated')
  ) {
    try {
      await incrementHit(topFaq.faqId);
    } catch {
      // 辅助计数失败不阻断回答
    }
    const adoptedSet = new Set([topFaq.faqId]);
    const hasDocCorroboration = chunkAdjudication.status === 'consistent_corroborated';
    const faqVerificationStatus: FaqVerificationStatus = hasDocCorroboration
      ? 'verified'
      : 'no_doc_corroboration';
    const directText = hasDocCorroboration
      ? `💡 **官方标准口径答复**\n\n${topFaq.answer}`
      : `💡 **官方标准口径答复**\n\n${topFaq.answer}\n\n（来源：标准问答；本轮未找到文档正文佐证）`;
    const retrievalUsage: ChatStreamRetrievalUsage = {
      embeddingCalls: embeddingCallsTotal,
      rerankCalls,
      queriedKnowledgeBaseCount: mergedKbFacts.length,
      durationMs,
      generationBilled: false,
    };
    return {
      kind: 'short_circuit',
      directText,
      adoptedFaq: topFaq,
      hasDocCorroboration,
      retrievalEvent: {
        type: 'retrieval_result',
        turnDiagnosticsId,
        recordedAt,
        scopeMode: 'explicit',
        requestedKnowledgeBaseIds: scopeTargets.requestedKnowledgeBaseIds,
        actualKnowledgeBases,
        ...(scopeTargets.documentTargets.length > 0
          ? { documentTargets: scopeTargets.documentTargets }
          : {}),
        overallStatus,
        statusLabel: formatRetrievalStatusLabel(overallStatus),
        perKnowledgeBase: mergedKbFacts.map((f) => toStreamFact(f, adoptedSet)),
        adoptedFaqs: [toFaqSummary(topFaq, adoptedSet)],
        ...(skippedFaqs.length > 0 ? { skippedFaqs } : {}),
        hasCompetingFaqs: false,
        faqVerificationStatus,
        ...(!hasDocCorroboration ? { faqVerificationReason: '本轮未找到文档正文佐证' } : {}),
        ...(faqFailureReason ? { faqFailureReason } : {}),
        ...(conflictSummary ? { conflictSummary } : {}),
        ...(degradationReasons.length > 0 ? { degradationReasons } : {}),
        ...(relaxationNotices.length > 0 ? { relaxationNotices } : {}),
        retrievalUsage,
      },
    };
  }

  // 分支 2：合格 FAQ + 正文通道失败且无其他库冲突切片/未决冲突 → faq_verification_incomplete
  // 若其他库已查到冲突正文或存在未决冲突，严禁走此分支掩盖矛盾
  const hasConflictWithOtherChunks =
    chunkAdjudication?.status === 'unresolved_conflict' ||
    chunkAdjudication?.status === 'resolved_by_document';
  const hasChunkFailure = mergedKbFacts.some(
    (f) => Boolean(f.chunkErrorReason) || f.status === 'all_failed' || f.status === 'partial_failed'
  );
  if (
    hasChunkFailure &&
    !hasUnresolvedFaqConflict &&
    !hasConflictWithOtherChunks &&
    allChunks.length === 0 &&
    topFaq &&
    topFaq.similarity >= RAG_FAQ_CONFIG.shortCircuitThreshold
  ) {
    try {
      await incrementHit(topFaq.faqId);
    } catch {
      // 辅助计数失败不阻断回答
    }
    const adoptedSet = new Set([topFaq.faqId]);
    const reason = chunkFailureSummary ?? '文档正文检索通道失败，无法完成一致性核验';
    const directText = `💡 **官方标准口径答复（核验未完成）**\n\n${topFaq.answer}\n\n（来源：标准问答；核验未完成：${reason}）`;
    const retrievalUsage: ChatStreamRetrievalUsage = {
      embeddingCalls: embeddingCallsTotal,
      rerankCalls,
      queriedKnowledgeBaseCount: mergedKbFacts.length,
      durationMs,
      generationBilled: false,
    };
    return {
      kind: 'faq_verification_incomplete',
      directText,
      adoptedFaq: topFaq,
      reason,
      retrievalEvent: {
        type: 'retrieval_result',
        turnDiagnosticsId,
        recordedAt,
        scopeMode: 'explicit',
        requestedKnowledgeBaseIds: scopeTargets.requestedKnowledgeBaseIds,
        actualKnowledgeBases,
        ...(scopeTargets.documentTargets.length > 0
          ? { documentTargets: scopeTargets.documentTargets }
          : {}),
        overallStatus,
        statusLabel: formatRetrievalStatusLabel(overallStatus),
        perKnowledgeBase: mergedKbFacts.map((f) => toStreamFact(f, adoptedSet)),
        adoptedFaqs: [toFaqSummary(topFaq, adoptedSet)],
        ...(skippedFaqs.length > 0 ? { skippedFaqs } : {}),
        hasCompetingFaqs: false,
        faqVerificationStatus: 'verification_incomplete',
        faqVerificationReason: reason,
        ...(faqFailureReason ? { faqFailureReason } : {}),
        ...(conflictSummary ? { conflictSummary } : {}),
        ...(degradationReasons.length > 0 ? { degradationReasons } : {}),
        ...(relaxationNotices.length > 0 ? { relaxationNotices } : {}),
        retrievalUsage,
      },
    };
  }

  // 进入分支 4（当前模型生成路径）：不提前递增 hitCount
  const faqVerificationStatus: FaqVerificationStatus | undefined =
    hasChunkFailure && topFaq ? 'verification_incomplete' : undefined;
  const faqVerificationReason =
    faqVerificationStatus === 'verification_incomplete'
      ? (chunkFailureSummary ?? '部分知识库正文通道失败，尚未完成核验')
      : undefined;

  const headerSections: string[] = [
    [
      '【严格基于证据作答约束】',
      '请逐项就近标注文档来源角标 [^n]；明确指出缺失字段、未查到内容与失败的知识库。',
      '未经用户主动请求通用建议，严禁自行补充私有知识库以外的通用知识或推测。',
    ].join('\n'),
  ];

  if (hasAnyFailure) {
    const failedLines = mergedKbFacts
      .filter(
        (f) =>
          f.status === 'all_failed' || f.status === 'partial_failed' || f.status === 'scope_invalid'
      )
      .map(
        (f) =>
          `- ${f.knowledgeBaseName ? `《${f.knowledgeBaseName}》` : f.knowledgeBaseId}：${f.errorReason ?? formatRetrievalStatusLabel(f.status)}`
      );
    headerSections.push(
      [
        '【检索执行状态说明：部分检索失败或不可用】',
        '以下知识库或文档本轮未完成核实，请在回答中如实说明未核实范围，严禁声称已查全或查无资料：',
        ...failedLines,
      ].join('\n')
    );
  }

  if (faqFailureReason) {
    headerSections.push(`【标准问答通道故障（不影响正文作答）】：${faqFailureReason}`);
  }

  if (relaxationNotices.length > 0) {
    headerSections.push(
      ['【筛选条件调整说明】', ...relaxationNotices.map((n) => `- ${n}`)].join('\n')
    );
  }

  const injectedFaqs = hasUnresolvedFaqConflict
    ? eligibleFaqs.slice(0, 5)
    : topFaq && topFaq.similarity >= RAG_FAQ_CONFIG.groundTruthThreshold
      ? [topFaq]
      : [];

  if (conflictSummary?.status === 'unresolved') {
    const candidateLines = conflictSummary.candidates.map(
      (c, idx) => `${idx + 1}. [${c.sourceType === 'faq' ? '标准问答' : '文档正文'}] ${c.label}：${c.summary}`
    );
    const followUpLines = conflictSummary.followUpQuestions.map((q) => `- ${q}`);
    headerSections.push(
      [
        '【检测到未决依据冲突】',
        `原因：${conflictSummary.reason}`,
        '请并列呈现双方依据并向用户追问决定性条件；同时正常保留其余无冲突结论。严禁武断采信单一来源：',
        ...candidateLines,
        ...(followUpLines.length > 0 ? ['建议追问：', ...followUpLines] : []),
      ].join('\n')
    );
  } else if (chunkAdjudication?.status === 'resolved_by_document') {
    headerSections.push(
      `【文档新规取代说明】：${chunkAdjudication.conflictSummary.reason}`
    );
  } else if (injectedFaqs.length === 1) {
    const faq = injectedFaqs[0]!;
    headerSections.push(
      [
        '【相关标准问答参考（不占用正文引用编号 [^n]）】',
        `标准问：${faq.question}`,
        `标准答：${faq.answer}`,
        '请结合下方文档正文核对后作答；若正文与标准问答有差异请显式指出。',
      ].join('\n')
    );
  }

  const headerText = headerSections.join('\n\n');
  const guidelineReserveChars = 240;
  const registry = new MessageEvidenceRegistry();
  const packed = registry.registerAndPack({
    chunks: allChunks,
    callId: 'ordinary-chat-scoped-retrieval',
    maxContextChars: deps.maxContextChars ?? 12_000,
    reservedChars: guidelineReserveChars + headerText.length,
    maxBlockChars: deps.maxBlockChars ?? 1_200,
  });

  const citations = sanitizeCitationRecord(registry.getCitations());
  const evidenceBlock = formatRetrievedChunksWithCitations(
    packed.packedEntries.map((entry) => ({
      index: entry.index,
      citationAnchor: entry.citationAnchor,
      content: entry.content,
    })),
    input.query
  );

  const groundingBlock = [
    headerText,
    packed.packedEntries.length > 0
      ? evidenceBlock
      : '【检索正文结果】：本轮在所选范围内未命中相关文档正文切片。请如实告知用户，不得编造未检索到的私有事实。',
  ]
    .filter(Boolean)
    .join('\n\n');

  const adoptedIds = new Set<string>();
  const retrievalUsage: ChatStreamRetrievalUsage = {
    embeddingCalls: embeddingCallsTotal,
    rerankCalls,
    queriedKnowledgeBaseCount: mergedKbFacts.length,
    durationMs,
    generationBilled: true,
  };

  const missingSummary = hasAnyFailure
    ? mergedKbFacts
        .filter(
          (f) =>
            f.status === 'all_failed' ||
            f.status === 'partial_failed' ||
            f.status === 'scope_invalid'
        )
        .map((f) => f.knowledgeBaseName ?? f.knowledgeBaseId)
        .join('、')
    : undefined;

  return {
    kind: 'generate_with_evidence',
    groundedMessages: buildGroundedMessages(input.messages, groundingBlock),
    ...(citations ? { citations } : {}),
    adoptedFaqs: injectedFaqs,
    hasCompetingFaqs: hasUnresolvedFaqConflict || hasCompetingFaqs,
    usedPrivateKnowledge: mergedKbFacts.length > 0,
    hasFailureGap: hasAnyFailure,
    ...(missingSummary ? { missingSummary: `以下库未完成核实：${missingSummary}` } : {}),
    retrievalEvent: {
      type: 'retrieval_result',
      turnDiagnosticsId,
      recordedAt,
      scopeMode: 'explicit',
      requestedKnowledgeBaseIds: scopeTargets.requestedKnowledgeBaseIds,
      actualKnowledgeBases,
      ...(scopeTargets.documentTargets.length > 0
        ? { documentTargets: scopeTargets.documentTargets }
        : {}),
      overallStatus,
      statusLabel: formatRetrievalStatusLabel(overallStatus),
      perKnowledgeBase: mergedKbFacts.map((f) => toStreamFact(f, adoptedIds)),
      ...(citations ? { citations } : {}),
      ...(injectedFaqs.length > 0
        ? { adoptedFaqs: injectedFaqs.map((f) => toFaqSummary(f, adoptedIds)) }
        : {}),
      ...(skippedFaqs.length > 0 ? { skippedFaqs } : {}),
      hasCompetingFaqs: hasUnresolvedFaqConflict || hasCompetingFaqs,
      ...(faqVerificationStatus ? { faqVerificationStatus } : {}),
      ...(faqVerificationReason ? { faqVerificationReason } : {}),
      ...(faqFailureReason ? { faqFailureReason } : {}),
      ...(conflictSummary ? { conflictSummary } : {}),
      ...(degradationReasons.length > 0 ? { degradationReasons } : {}),
      ...(relaxationNotices.length > 0 ? { relaxationNotices } : {}),
      retrievalUsage,
    },
  };
}

/** 构建本轮逐项结论核验摘要的轻量入参（零额外模型调用） */
export interface BuildTurnClaimGroundingSummaryInput {
  answerText: string;
  visibleEvidenceMap: Record<number, VisibleEvidenceEntry> | Map<number, VisibleEvidenceEntry>;
  citations?: Record<number, CitationAnchor>;
  explicitConditions?: ScopedConditionItem[] | Array<{ key: string; value: unknown } | string>;
  requiredSubQuestions?: string[];
}

/**
 * 基于当轮可见证据映射零模型成本构建逐项核验摘要（工单 22）
 * 供普通单聊编排与单元测试直接复用，不发起任何额外模型调用。
 */
export function buildTurnClaimGroundingSummary(
  input: BuildTurnClaimGroundingSummaryInput
): ClaimGroundingSummary {
  return verifyAnswerClaimGrounding({
    answerText: input.answerText,
    visibleEvidenceMap: input.visibleEvidenceMap,
    citations: input.citations,
    explicitConditions: input.explicitConditions,
    requiredSubQuestions: input.requiredSubQuestions,
  });
}

/**
 * 将前置契约事件依序插入既有 SSE 流首部（如 [scope_status?, retrieval_result]）
 */
export function prependChatStreamEvents(
  source: ReadableStream<Uint8Array>,
  prefixEvents: ChatStreamEvent[]
): ReadableStream<Uint8Array> {
  if (prefixEvents.length === 0) return source;
  const encoder = new TextEncoder();
  const encodedPrefix = prefixEvents.map((ev) => encoder.encode(encodeChatStreamEvent(ev)));
  const reader = source.getReader();
  let prefixIndex = 0;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (prefixIndex < encodedPrefix.length) {
        controller.enqueue(encodedPrefix[prefixIndex++]!);
        return;
      }
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}
