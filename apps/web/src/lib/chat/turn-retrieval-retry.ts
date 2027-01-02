/**
 * 单轮分库补查深模块（工单 19 / ADR-0105 / ADR-0106）
 *
 * 职责：
 * 1. 复验原回答已采用的成功依据（知识库归属与活跃态、文档删除态与 servingVersion）；
 *    任一失效/失权/换版时标为 invalidated，仅返回最小定位与脱敏原因（绝不泄露库名/文档名），
 *    严禁将已失效旧依据合并到新补查结果。
 * 2. 仅针对去重后的失败知识库（及对应 documentTargets）执行补查；
 *    retryMode === 'chunks_only' 时禁用 FAQ 检索，且全程严禁递增 KnowledgeFaq.hitCount。
 * 3. 使用全新的 MessageEvidenceRegistry 装入新查得切片（经 sanitizeCitationRecord 清理全部 snippet），
 *    汇总独立 retrievalUsage（generationBilled: false），返回 TurnRetrievalRetryRecord（autoRegenerated: false）。
 */

import { prisma, type MetadataFilter } from '@repo/db';
import {
  sanitizeCitationRecord,
  type ChatStreamRetrievalResultEvent,
  type ChatStreamRetrievalUsage,
  type KnowledgeDocumentTarget,
  type PerKnowledgeBaseExecutionFact,
  type RetrievalActualKnowledgeBase,
  type RetrievalExecutionStatus,
  type RetrievalPerKnowledgeBaseFact,
  type RetrievedChunk,
  type ScopedConditionItem,
  type SkippedFaqCandidate,
  type TurnRetrievalRetryRecord,
} from '@repo/shared';
import {
  executeScopedKnowledgeRetrieval,
  type ScopedKnowledgeRetrievalOutput,
} from '@/lib/rag/scoped-retrieval-executor';
import { MessageEvidenceRegistry } from '@/lib/rag/evidence-packer';
import {
  formatRetrievalStatusLabel,
  resolveTurnConditions,
} from '@/lib/chat/scoped-chat-retrieval';

/** 补查模式 */
export type TurnRetrievalRetryMode = 'failed_kbs' | 'chunks_only';

/** 原回答已采用引用的最小定位项 */
export interface PriorCitationLocator {
  knowledgeBaseId?: string;
  documentId?: string;
  documentVersion?: number;
}

/** 分库补查知识库复验记录（不包含库名，防脱敏泄露） */
export interface RetryKnowledgeBaseRecord {
  id: string;
  userId: string;
  status: string;
  name?: string;
}

/** 分库补查文档复验记录（不包含文档名，防脱敏泄露） */
export interface RetryDocumentRecord {
  id: string;
  knowledgeBaseId: string;
  userId: string;
  deletedAt: Date | null;
  servingVersion: number | null;
  name?: string;
}

/** 分库补查入参 */
export interface TurnRetrievalRetryInput {
  userId: string;
  query: string;
  failedKnowledgeBaseIds: string[];
  retryMode: TurnRetrievalRetryMode;
  documentTargets?: KnowledgeDocumentTarget[];
  explicitConditions?: ScopedConditionItem[];
  inferredConditions?: ScopedConditionItem[];
  /** 原轮实际生效的筛选条件快照：传入时直接采用，不再从 query 文本重新推断年份等条件 */
  appliedFilters?: {
    explicitFilter?: Record<string, unknown>;
    inferredFilter?: Record<string, unknown>;
  };
  priorCitations?: PriorCitationLocator[];
  topK?: number;
}

/** 分库补查依赖注入（便于单测隔离 DB 与检索服务） */
export interface TurnRetrievalRetryDeps {
  executeScopedRetrievalFn?: typeof executeScopedKnowledgeRetrieval;
  findKnowledgeBase?: (knowledgeBaseId: string) => Promise<RetryKnowledgeBaseRecord | null>;
  findDocument?: (documentId: string) => Promise<RetryDocumentRecord | null>;
  maxContextChars?: number;
  maxBlockChars?: number;
  now?: () => string;
  createId?: () => string;
}

function defaultCreateId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `retry-${Date.now()}-${Math.random().toString(16).slice(2)}`; // qa-mutate-ignore: randomUUID 仅返回非空串或 undefined，?? 与 || 语义等价
}

function defaultFindKnowledgeBase(
  knowledgeBaseId: string
): Promise<RetryKnowledgeBaseRecord | null> {
  return prisma.knowledgeBase.findUnique({
    where: { id: knowledgeBaseId },
    select: { id: true, userId: true, status: true }, // qa-mutate-ignore: defaultFindKnowledgeBase 调用方未读取 id 字段，仅作 select 占位
  });
}

function defaultFindDocument(documentId: string): Promise<RetryDocumentRecord | null> {
  return prisma.document.findUnique({
    where: { id: documentId },
    select: { id: true, knowledgeBaseId: true, userId: true, deletedAt: true, servingVersion: true }, // qa-mutate-ignore: defaultFindDocument 调用方未读取 id 字段，仅作 select 占位
  });
}

function aggregateStatus(facts: RetrievalPerKnowledgeBaseFact[]): RetrievalExecutionStatus {
  if (facts.length === 0) return 'not_queried';
  if (facts.every((f) => f.status === 'scope_invalid')) return 'scope_invalid';
  if (facts.every((f) => f.status === 'all_failed')) return 'all_failed';

  const hasFailure = facts.some((f) => f.status === 'all_failed' || f.status === 'partial_failed');
  const hasScopeInvalid = facts.some((f) => f.status === 'scope_invalid');
  const hasUsable = facts.some((f) => f.status === 'ok' || f.status === 'empty'); // qa-mutate-ignore: 前置已排除全 scope_invalid 与任何失败态，至此必含 ok 或 empty，hasUsable 恒为真

  if (hasFailure || (hasScopeInvalid && hasUsable)) return 'partial_failed';
  if (facts.some((f) => f.status === 'ok')) return 'ok';
  return 'empty';
}

function toStreamFact(fact: PerKnowledgeBaseExecutionFact): RetrievalPerKnowledgeBaseFact {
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
    eligibleFaqs: fact.eligibleFaqs.map((faq) => ({
      faqId: faq.faqId,
      knowledgeBaseId: faq.knowledgeBaseId,
      question: faq.question,
      similarity: faq.similarity,
      adopted: false,
    })),
    skippedFaqs: fact.skippedFaqs.map((s) => ({ ...s })),
    durationMs: fact.durationMs,
  };
}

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
  const skippedMap = new Map<string, SkippedFaqCandidate>();
  for (const f of facts) {
    for (const s of f.skippedFaqs) {
      if (!skippedMap.has(s.faqId)) skippedMap.set(s.faqId, s);
    }
  }
  const eligibleMap = new Map<string, PerKnowledgeBaseExecutionFact['eligibleFaqs'][number]>();
  for (const f of facts) {
    for (const faq of f.eligibleFaqs) {
      const prev = eligibleMap.get(faq.faqId);
      if (!prev || faq.similarity > prev.similarity) {
        eligibleMap.set(faq.faqId, faq);
      }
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

/**
 * 复验原回答已采用的成功依据（严禁在失权/不存在/删除/换版原因中泄露库名或文档名）
 */
async function revalidatePriorCitations(
  userId: string,
  priorCitations: PriorCitationLocator[] | undefined,
  findKb: (knowledgeBaseId: string) => Promise<RetryKnowledgeBaseRecord | null>,
  findDoc: (documentId: string) => Promise<RetryDocumentRecord | null>
): Promise<{
  priorEvidenceStatus: 'valid' | 'invalidated';
  invalidatedSources?: TurnRetrievalRetryRecord['invalidatedSources'];
}> {
  if (!priorCitations || priorCitations.length === 0) {
    return { priorEvidenceStatus: 'valid' };
  }

  const uniqueLocators: PriorCitationLocator[] = [];
  const seen = new Set<string>();
  for (const item of priorCitations) {
    const kbId = item.knowledgeBaseId?.trim() ?? '';
    const docId = item.documentId?.trim() ?? '';
    const version = item.documentVersion;
    const key = `${kbId}|${docId}|${version ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueLocators.push({
      ...(kbId ? { knowledgeBaseId: kbId } : {}),
      ...(docId ? { documentId: docId } : {}),
      ...(typeof version === 'number' ? { documentVersion: version } : {}),
    });
  }

  const kbCache = new Map<string, Promise<RetryKnowledgeBaseRecord | null>>();
  const docCache = new Map<string, Promise<RetryDocumentRecord | null>>();

  const getKb = (kbId: string) => {
    let p = kbCache.get(kbId);
    if (!p) {
      p = findKb(kbId).catch(() => null);
      kbCache.set(kbId, p);
    }
    return p;
  };

  const getDoc = (docId: string) => {
    let p = docCache.get(docId);
    if (!p) {
      p = findDoc(docId).catch(() => null);
      docCache.set(docId, p);
    }
    return p;
  };

  const invalidatedSources: NonNullable<TurnRetrievalRetryRecord['invalidatedSources']> = [];

  await Promise.all(
    uniqueLocators.map(async (locator) => {
      const kbId = locator.knowledgeBaseId;
      const docId = locator.documentId;
      const version = locator.documentVersion;

      if (
        !kbId ||
        !docId ||
        typeof version !== 'number' ||
        !Number.isInteger(version) ||
        version <= 0
      ) {
        invalidatedSources.push({
          ...(kbId ? { knowledgeBaseId: kbId } : {}),
          ...(docId ? { documentId: docId } : {}),
          ...(typeof version === 'number' ? { documentVersion: version } : {}),
          reason: '原引用定位信息不完整，无法复验',
        });
        return;
      }

      const [kb, doc] = await Promise.all([getKb(kbId), getDoc(docId)]);

      if (!kb || kb.userId !== userId || kb.status !== 'active') {
        invalidatedSources.push({
          knowledgeBaseId: kbId,
          documentId: docId,
          documentVersion: version,
          reason: '原引用所属知识库不存在、已归档或无权访问',
        });
        return;
      }

      if (
        !doc ||
        doc.userId !== userId ||
        doc.knowledgeBaseId !== kbId ||
        doc.deletedAt !== null
      ) {
        invalidatedSources.push({
          knowledgeBaseId: kbId,
          documentId: docId,
          documentVersion: version,
          reason: '原引用文档已删除、不存在或无权访问',
        });
        return;
      }

      if (doc.servingVersion !== version) {
        invalidatedSources.push({
          knowledgeBaseId: kbId,
          documentId: docId,
          documentVersion: version,
          reason: '原引用文档已更新版本，当前不再匹配原版本',
        });
      }
    })
  );

  if (invalidatedSources.length > 0) {
    return { priorEvidenceStatus: 'invalidated', invalidatedSources };
  }
  return { priorEvidenceStatus: 'valid' };
}

/**
 * 执行单轮分库补查（仅查询失败库，单列产出结果，不计模型生成费、不自动重写原回答）
 */
export async function executeTurnRetrievalRetry(
  input: TurnRetrievalRetryInput,
  deps: TurnRetrievalRetryDeps = {}
): Promise<TurnRetrievalRetryRecord> {
  const startedAt = performance.now();
  const retriedKnowledgeBaseIds = Array.from(
    new Set(input.failedKnowledgeBaseIds.map((id) => id.trim()).filter(Boolean))
  );
  if (retriedKnowledgeBaseIds.length === 0) {
    throw new Error('待补查的失败知识库列表不能为空');
  }

  const trimmedQuery = input.query.trim();
  if (!trimmedQuery) {
    throw new Error('补查提问内容不能为空');
  }

  const retryId = (deps.createId ?? defaultCreateId)();
  const createdAt = (deps.now ?? (() => new Date().toISOString()))();
  const findKb = deps.findKnowledgeBase ?? defaultFindKnowledgeBase;
  const findDoc = deps.findDocument ?? defaultFindDocument;
  const executeScoped = deps.executeScopedRetrievalFn ?? executeScopedKnowledgeRetrieval;
  const includeFaqs = input.retryMode !== 'chunks_only';

  const allowedKbSet = new Set(retriedKnowledgeBaseIds);
  const filteredDocumentTargets = (input.documentTargets ?? []).filter((doc) =>
    allowedKbSet.has(doc.knowledgeBaseId)
  );

  // 步骤 1：复验原回答已采用的成功依据（与条件解析并行执行）
  const validationResult = await revalidatePriorCitations(
    input.userId,
    input.priorCitations,
    findKb,
    findDoc
  );

  const conditionResult = input.appliedFilters
    ? (() => {
        const cleanMap = (raw?: Record<string, unknown>) => {
          const out: Record<string, unknown> = {};
          if (raw) {
            for (const [k, v] of Object.entries(raw)) {
              if (typeof v === 'undefined') continue;
              if (v === null) continue;
              if (typeof v === 'string' && v.trim().length === 0) continue;
              out[k] = v;
            }
          }
          return Object.keys(out).length ? out : undefined;
        };
        const explicit = cleanMap(input.appliedFilters.explicitFilter);
        const inferred = cleanMap(input.appliedFilters.inferredFilter);
        return {
          cannotComply: false as const,
          cannotComplyNotice: undefined,
          ...(explicit ? { explicitFilter: explicit as MetadataFilter } : {}),
          ...(inferred ? { inferredFilter: inferred as MetadataFilter } : {}),
          relaxationNotices: [] as string[],
        };
      })()
    : resolveTurnConditions({
        query: trimmedQuery,
        explicitConditions: input.explicitConditions,
        inferredConditions: input.inferredConditions,
      });

  if (conditionResult.cannotComply) {
    const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
    const retrievalUsage: ChatStreamRetrievalUsage = {
      embeddingCalls: 0,
      rerankCalls: 0,
      queriedKnowledgeBaseCount: 0,
      durationMs,
      generationBilled: false,
    };
    const result: ChatStreamRetrievalResultEvent = {
      type: 'retrieval_result',
      turnDiagnosticsId: retryId,
      recordedAt: createdAt,
      scopeMode: 'explicit',
      requestedKnowledgeBaseIds: retriedKnowledgeBaseIds,
      actualKnowledgeBases: [],
      ...(filteredDocumentTargets.length > 0 ? { documentTargets: filteredDocumentTargets } : {}),
      overallStatus: 'scope_invalid',
      statusLabel: formatRetrievalStatusLabel('scope_invalid'),
      perKnowledgeBase: [],
      cannotComplyNotice:
        conditionResult.cannotComplyNotice ??
        '无法遵守当前明确筛选限制，已停止补查且未扩大范围。',
      retrievalUsage,
    };
    return {
      retryId,
      createdAt,
      retriedKnowledgeBaseIds,
      retryMode: input.retryMode,
      priorEvidenceStatus: validationResult.priorEvidenceStatus,
      ...(validationResult.invalidatedSources
        ? { invalidatedSources: validationResult.invalidatedSources }
        : {}),
      result,
      autoRegenerated: false,
    };
  }

  // 步骤 2：仅补查失败知识库（及对应 documentTargets），严禁递增任何 FAQ hitCount
  const docsByKb = new Map<string, KnowledgeDocumentTarget[]>();
  for (const doc of filteredDocumentTargets) {
    const list = docsByKb.get(doc.knowledgeBaseId) ?? [];
    list.push(doc);
    docsByKb.set(doc.knowledgeBaseId, list);
  }

  const tasks: Array<() => Promise<ScopedKnowledgeRetrievalOutput>> = [];
  const kbsWithoutDocTarget: string[] = [];

  for (const kbId of retriedKnowledgeBaseIds) {
    const docs = docsByKb.get(kbId);
    if (docs && docs.length > 0) {
      for (const doc of docs) {
        tasks.push(() =>
          executeScoped({
            userId: input.userId,
            knowledgeBaseIds: [kbId],
            query: trimmedQuery,
            topK: input.topK ?? 8,
            documentId: doc.documentId,
            ...(doc.documentVersion !== undefined ? { documentVersion: doc.documentVersion } : {}),
            explicitFilter: conditionResult.explicitFilter as MetadataFilter | undefined,
            inferredFilter: conditionResult.inferredFilter as MetadataFilter | undefined,
            includeFaqs,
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
        query: trimmedQuery,
        topK: input.topK ?? 8,
        explicitFilter: conditionResult.explicitFilter as MetadataFilter | undefined,
        inferredFilter: conditionResult.inferredFilter as MetadataFilter | undefined,
        includeFaqs,
        isDebugQuery: false,
      })
    );
  }

  const rawOutputs = await Promise.all(tasks.map((run) => run()));
  const embeddingCallsTotal = rawOutputs.reduce((sum, out) => sum + out.embeddingCalls, 0);

  // 按库合并补查事实，仅装入本次新补查命中的切片
  const factsByKb = new Map<string, PerKnowledgeBaseExecutionFact[]>();
  const chunkSeen = new Set<string>();
  const newChunks: RetrievedChunk[] = [];
  const skippedMap = new Map<string, SkippedFaqCandidate>();
  let rerankCalls = 0;

  for (const out of rawOutputs) {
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
      newChunks.push(chunk);
    }
    for (const s of out.skippedFaqs) {
      if (!skippedMap.has(s.faqId)) skippedMap.set(s.faqId, s);
    }
  }

  newChunks.sort((a, b) => b.score - a.score);

  const mergedKbFacts = retriedKnowledgeBaseIds
    .map((id) => factsByKb.get(id))
    .filter((list): list is PerKnowledgeBaseExecutionFact[] => Boolean(list && list.length > 0))
    .map(mergeKbFacts);

  const streamFacts = mergedKbFacts.map(toStreamFact);
  const overallStatus = aggregateStatus(streamFacts);
  const actualKnowledgeBases: RetrievalActualKnowledgeBase[] = mergedKbFacts.map((fact) => ({
    id: fact.knowledgeBaseId,
    ...(fact.knowledgeBaseName ? { name: fact.knowledgeBaseName } : {}),
    source: 'explicit',
  }));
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
  const faqFailureReasons = Array.from(
    new Set(
      mergedKbFacts
        .map((f) => f.faqErrorReason)
        .filter((r): r is string => Boolean(r && r.trim()))
    )
  );
  const faqFailureReason = faqFailureReasons.length > 0 ? faqFailureReasons.join('；') : undefined;

  // 步骤 3：全新证据登记表装入新查得切片，剥离所有 snippet，严禁混入原回答旧依据
  const registry = new MessageEvidenceRegistry();
  registry.registerAndPack({
    chunks: newChunks,
    callId: retryId,
    maxContextChars: deps.maxContextChars ?? 12_000,
    maxBlockChars: deps.maxBlockChars ?? 1_200,
  });
  const sanitizedCitations = sanitizeCitationRecord(registry.getCitations());

  const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
  const retrievalUsage: ChatStreamRetrievalUsage = {
    embeddingCalls: embeddingCallsTotal,
    rerankCalls,
    queriedKnowledgeBaseCount: mergedKbFacts.length,
    durationMs,
    generationBilled: false,
  };

  const result: ChatStreamRetrievalResultEvent = {
    type: 'retrieval_result',
    turnDiagnosticsId: retryId,
    recordedAt: createdAt,
    scopeMode: 'explicit',
    requestedKnowledgeBaseIds: retriedKnowledgeBaseIds,
    actualKnowledgeBases,
    ...(filteredDocumentTargets.length > 0 ? { documentTargets: filteredDocumentTargets } : {}),
    overallStatus,
    statusLabel: formatRetrievalStatusLabel(overallStatus),
    perKnowledgeBase: streamFacts,
    ...(sanitizedCitations ? { citations: sanitizedCitations } : {}),
    ...(skippedMap.size > 0 ? { skippedFaqs: Array.from(skippedMap.values()) } : {}),
    ...(faqFailureReason ? { faqFailureReason } : {}),
    ...(degradationReasons.length > 0 ? { degradationReasons } : {}),
    ...(relaxationNotices.length > 0 ? { relaxationNotices } : {}),
    retrievalUsage,
  };

  return {
    retryId,
    createdAt,
    retriedKnowledgeBaseIds,
    retryMode: input.retryMode,
    priorEvidenceStatus: validationResult.priorEvidenceStatus,
    ...(validationResult.invalidatedSources
      ? { invalidatedSources: validationResult.invalidatedSources }
      : {}),
    result,
    autoRegenerated: false,
  };
}
