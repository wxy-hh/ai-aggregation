/**
 * knowledge_search 知识库只读检索工具（ADR-0021 / 工单 08）
 *
 * 核心机制：
 * 1. 只读安全性：仅提供知识库切片混合检索（稠密向量 + 词法分词 + RRF 融合），无写操作。
 * 2. 强边界多租户隔离 (QA-010)：强制绑定当前请求用户 ctx.userId，SQL 层前置 ACL 过滤；
 *    若入参指定了 knowledgeBaseId，严格校验该库归属，跨用户越权一律拦截。
 * 3. 来源锚点与 [^n] 编号契约 (QA-004)：将切片包装为带稳定锚点（文档名称、版本号、页码/标题）
 *    的不可信检索上下文，强指令约束模型在正文中显式引用 [^n] 编号。
 * 4. 恶意注入防御 (QA-012)：检索内容统一标记为不可信数据，显式屏蔽越权调用与指令篡改。
 * 5. 统一二次语义精排政策 (ADR-0030 / ARCH-CK-01)：多库粗排召回后，外层统一调用 applyCrossEncoderRerank，
 *    享受统一的截断、阈值过滤、响应合法性防越界保护与弹性降级。
 */

import { z } from 'zod';
import { prisma } from '@repo/db';
import { ToolError, type AgentToolSpec, type ToolExecutionResult } from '@/lib/agent/registry';
import { hybridRetrieval } from '@/lib/rag/hybrid-retrieval';
import { embedText } from '@repo/text';
import { formatRetrievedChunksWithCitations } from '@/lib/rag/citation';
import { MessageEvidenceRegistry } from '@/lib/rag/evidence-packer';
import { detectChatSensitiveTopic } from '../../chat-safety';
import { knowledgeFaqMatchPolicy } from '../../faq-match-policy-defaults';
import type {
  FaqMatchFacts,
  KnowledgeFaqMatchDecision,
} from '../../faq-match-policy';
import type { RerankProvider } from '@repo/providers';
import {
  RAG_RERANK_CONFIG,
  matchKnowledgeBaseByName,
  sanitizeCitationRecord,
  type ChatStreamRetrievalResultEvent,
  type CitationAnchor,
  type FaqEligibilityCandidate,
  type MetadataFilterLoose,
  type RetrievalConflictSummary,
  type RetrievalExecutionStatus,
  type RetrievalPerKnowledgeBaseFact,
  type RetrievedChunk,
} from '@repo/shared';
import { formatRetrievalStatusLabel } from '@/lib/chat/scoped-chat-retrieval';
import {
  adjudicateFaqWithChunks,
} from '@/lib/chat/evidence-adjudication';
import { applyCrossEncoderRerank } from '@/lib/rag/rerank-policy';

export const knowledgeSearchParametersSchema = z.object({
  query: z
    .string()
    .optional()
    .default('')
    .describe('要在知识库私有文档中检索的具体问题、关键词或术语。如果指定了 headingPath 进行章节连续通读，query 可传空字符串或 "*"'),
  knowledgeBaseId: z
    .string()
    .optional()
    .describe('可选指定的知识库 ID（只接受 ID）；若未指定则自动在当前用户的所有可用知识库中检索'),
  knowledgeBaseName: z
    .string()
    .optional()
    .describe(
      '可选指定的知识库名称（按名称模糊匹配定位到唯一知识库）。用户按名称提问时（如「飞书笔记里有什么」「工程文档有哪些文档」）必须传本参数；库名不是检索关键词，库里正文通常根本不出现库名'
    ),
  headingPath: z
    .string()
    .max(300, '章节路径最多 300 字符')
    .optional()
    .describe('可选的章节目录路径（例如：“3. 系统架构 > 3.2 权限控制”），用于将检索定向收敛到特定章节子树内'),
  documentId: z
    .string()
    .max(100, '文档 ID 最多 100 字符')
    .optional()
    .describe('可选指定的单篇文档 ID，配合 headingPath 进行精准定向下钻'),
  topK: z
    .number()
    .int('topK 必须为整数')
    .min(1, 'topK 至少为 1')
    .max(100, 'topK 单次最多 100 条')
    .optional()
    .describe('返回的最相关切片数量（普通问答默认 5 条，最多 100 条；章节通读模式默认 100 条）'),
  filter: z
    .object({
      tags: z.array(z.string()).optional().describe('要过滤的文档标签列表，例如：["财务", "2026"]'),
      year: z.union([z.number(), z.string()]).optional().describe('年份过滤，例如：2026'),
    })
    .passthrough()
    .optional()
    .describe('可选的前置元数据与多维标签过滤器，用于精准收敛检索空间（如过滤特定年份、部门或标签）'),
});

export type KnowledgeSearchParams = z.infer<typeof knowledgeSearchParametersSchema>;

/** 可选注入的依赖接口（供单测使用） */
export interface KnowledgeSearchDeps {
  hybridRetrievalFn?: typeof hybridRetrieval;
  findKnowledgeBasesFn?: (userId: string) => Promise<Array<{ id: string; name: string }>>;
  verifyKnowledgeBaseFn?: (
    userId: string,
    knowledgeBaseId: string
  ) => Promise<{ id: string; name: string } | null>;
  matchFaqFn?: (facts: FaqMatchFacts, options?: { hooks?: { onEmbedQuery?: () => void } }) => Promise<KnowledgeFaqMatchDecision>;
  rerankProvider?: RerankProvider;
  /** 是否禁用二次语义精排（消融实验变量切缝，默认 false，即默认开启 Rerank） */
  disableRerank?: boolean;
  /** 可选注入的消息级证据登记表（独立单测用；运行时优先使用 context.evidenceRegistry） */
  evidenceRegistry?: MessageEvidenceRegistry;
  /** 证据上下文字符总预算（默认 12000） */
  maxContextChars?: number;
  /** 单个证据块最大字符数（默认 1200；超出沿可定位边界拆分） */
  maxBlockChars?: number;
}

/** 默认查询用户可用知识库列表 */
export async function defaultFindKnowledgeBases(
  userId: string
): Promise<Array<{ id: string; name: string }>> {
  return prisma.knowledgeBase.findMany({
    where: { userId, status: 'active' },
    select: { id: true, name: true },
    orderBy: { createdAt: 'desc' },
  });
}

/** 默认校验特定知识库归属（防越权，QA-010） */
async function defaultVerifyKnowledgeBase(
  userId: string,
  knowledgeBaseId: string
): Promise<{ id: string; name: string } | null> {
  const kb = await prisma.knowledgeBase.findUnique({
    where: { id: knowledgeBaseId },
    select: { id: true, name: true, userId: true, status: true },
  });

  if (!kb || kb.userId !== userId || kb.status !== 'active') {
    return null;
  }
  return { id: kb.id, name: kb.name };
}

/** 合并用户授权明确条件与工具参数条件（工具参数仅能叠加收窄，严禁覆盖明确条件） */
function mergeToolExplicitFilter(
  authExplicit?: MetadataFilterLoose,
  toolFilter?: Record<string, unknown>
): MetadataFilterLoose | undefined {
  if (!authExplicit && !toolFilter) return undefined;
  const merged: Record<string, unknown> = { ...(toolFilter ?? {}) }; // qa-mutate-ignore: toolFilter 为对象或 undefined，?? 与 || 等价
  if (authExplicit) {
    for (const [key, val] of Object.entries(authExplicit)) {
      // 用户授权的明确条件优先级最高，禁止被工具参数覆盖或放宽
      merged[key] = val;
    }
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

/** 聚合分库执行状态 */
function aggregateAgentKbStatus(facts: RetrievalPerKnowledgeBaseFact[]): RetrievalExecutionStatus {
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

/**
 * 创建 knowledge_search Agent 工具实例
 */
export function createKnowledgeSearchTool(deps: KnowledgeSearchDeps = {}): AgentToolSpec {
  const retrievalFn = deps.hybridRetrievalFn || hybridRetrieval;
  const findKbsFn = deps.findKnowledgeBasesFn || defaultFindKnowledgeBases;
  const verifyKbFn = deps.verifyKnowledgeBaseFn || defaultVerifyKnowledgeBase;
  const matchFaqFn = deps.matchFaqFn || knowledgeFaqMatchPolicy.match;
  const rerankProvider = deps.rerankProvider;

  return {
    name: 'knowledge_search',
    description: [
      '在知识库私有文档中检索最相关的切片内容以辅助回答事实性问题。',
      '注意：此工具为只读检索工具，不会修改任何知识库数据。',
      '当问题涉及特定专业领域、企业制度、历史知识或私有文档事实时，应优先调用此工具。',
      '用户按知识库名称提问时（如「飞书笔记里有什么」「工程文档有哪些文档」），必须传 knowledgeBaseName=库名；knowledgeBaseId 只接受 ID。库名不是检索关键词：库里正文通常根本不出现库名，拿库名当 query 检索必然零命中。',
      '支持指定 headingPath 章节路径进行精准定向检索或章节连续通读；支持传入 filter 进行标签与年份前置收敛。',
    ].join(''),
    parameters: knowledgeSearchParametersSchema,
    execute: async (params: Record<string, unknown>, context) => {
      const { userId } = context;
      const parsed = knowledgeSearchParametersSchema.parse(params);
      const {
        query = '',
        knowledgeBaseId,
        knowledgeBaseName,
        headingPath,
        documentId,
        topK: inputTopK,
        filter,
      } = parsed;

      const trimmedQuery = query.trim();
      const isSequentialChapterMode = Boolean(headingPath && (trimmedQuery === '' || trimmedQuery === '*'));

      // 1. 基础参数防空校验（非通读模式下 query 必填）
      if (!isSequentialChapterMode && !trimmedQuery) {
        throw new ToolError('检索查询词不能为空，请输入要检索的具体问题或关键词', 'INVALID_PARAM');
      }

      // 安全合规预检
      if (trimmedQuery && detectChatSensitiveTopic(trimmedQuery)) {
        throw new ToolError('检索关键词包含敏感内容，无法执行');
      }

      // 0. 强制遵守会话授权知识检索范围（工单 17 / ADR-0105）
      const authScope = context.authorizedKnowledgeScope;
      if (authScope?.mode === 'skipped') {
        context.onRetrievalResult?.({
          type: 'retrieval_result',
          scopeMode: 'skipped',
          requestedKnowledgeBaseIds: [],
          actualKnowledgeBases: [],
          overallStatus: 'not_queried',
          statusLabel: '本轮未检索',
          perKnowledgeBase: [],
          retrievalUsage: {
            embeddingCalls: 0,
            rerankCalls: 0,
            queriedKnowledgeBaseCount: 0,
            durationMs: 0,
            generationBilled: true,
          },
        });
        return {
          ok: true,
          contentForModel: '用户已设置本轮不检索知识库，未发起任何知识库查询。',
          summaryForDisplay: '本轮未检索',
        };
      }

      const isExplicitAuthScope = authScope?.mode === 'explicit';
      const allowedKbSet = isExplicitAuthScope
        ? new Set(authScope.allowedKnowledgeBaseIds ?? [])
        : null;
      const allowedDocTargets = isExplicitAuthScope ? authScope.allowedDocumentTargets ?? [] : [];
      const allowedDocSet =
        allowedDocTargets.length > 0 ? new Set(allowedDocTargets.map((d) => d.documentId)) : null;

      // 显式授权范围下校验 documentId 不得越界
      if (documentId && allowedDocSet && !allowedDocSet.has(documentId.trim())) {
        return {
          ok: false,
          contentForModel: `请求的文档（documentId: ${documentId}）超出当前会话授权范围，已拒绝扩大范围查询。`,
          summaryForDisplay: '文档超出授权范围',
        };
      }

      // 2. 确定检索知识库目标范围
      let targetKnowledgeBaseIds: Array<{ id: string; name: string }> = [];
      // 用户显式限定了范围（按 ID 或按名称）时记下解析后的库 id：FAQ 口径必须与之一致，
      // 否则 FAQ 政策会退回「用户最近 3 个库」，把别的库的权威问答注入本轮回答
      let scopedKnowledgeBaseId: string | undefined;

      if (knowledgeBaseId) {
        if (allowedKbSet && !allowedKbSet.has(knowledgeBaseId)) {
          return {
            ok: false,
            contentForModel: `指定的知识库（knowledgeBaseId: ${knowledgeBaseId}）超出当前会话授权范围，已拒绝扩大范围查询。`,
            summaryForDisplay: '知识库超出授权范围',
          };
        }
        // 用户显式指定了知识库：执行强越权校验 (QA-010)
        const verified = await verifyKbFn(userId, knowledgeBaseId);
        if (!verified) {
          return {
            ok: false,
            contentForModel: `指定的知识库不存在或您无权访问（knowledgeBaseId: ${knowledgeBaseId}）。请勿继续重试此库。`,
            summaryForDisplay: '指定的知识库不存在或无权访问',
          };
        }
        targetKnowledgeBaseIds = [verified];
        scopedKnowledgeBaseId = verified.id;
      } else if (knowledgeBaseName && knowledgeBaseName.trim()) {
        // 按名称寻址：库名不在索引正文里，只能由名称解析到库。命中后再走一次归属校验 (QA-010)
        const trimmedName = knowledgeBaseName.trim();
        const userKbs = await findKbsFn(userId);
        const matched = matchKnowledgeBaseByName(trimmedName, userKbs, 0.8);
        if (!matched) {
          const visibleKbs = allowedKbSet
            ? userKbs.filter((kb) => allowedKbSet.has(kb.id))
            : userKbs;
          const available = visibleKbs.map((kb) => `《${kb.name}》`).join('、');
          return {
            ok: true,
            contentForModel:
              `未找到名为《${trimmedName}》的知识库。` +
              (available
                ? `当前可用的知识库有：${available}。请改用以上库名重新调用本工具。`
                : '当前您名下没有任何可用知识库。'),
            summaryForDisplay: '未找到该知识库',
          };
        }
        if (allowedKbSet && !allowedKbSet.has(matched.kbId)) {
          return {
            ok: false,
            contentForModel: `知识库《${trimmedName}》超出当前会话授权范围，已拒绝扩大范围查询。`,
            summaryForDisplay: '知识库超出授权范围',
          };
        }
        const verified = await verifyKbFn(userId, matched.kbId);
        if (!verified) {
          return {
            ok: false,
            contentForModel: `指定的知识库不存在或您无权访问（knowledgeBaseName: ${trimmedName}）。请勿继续重试此库。`,
            summaryForDisplay: '指定的知识库不存在或无权访问',
          };
        }
        targetKnowledgeBaseIds = [verified];
        scopedKnowledgeBaseId = verified.id;
      } else if (isExplicitAuthScope) {
        // 省略库参数但存在显式会话授权：严格限定在授权白名单内，绝不回退默认三库
        const userKbs = await findKbsFn(userId);
        const kbNameMap = new Map(userKbs.map((kb) => [kb.id, kb.name]));
        const allowedIds = Array.from(allowedKbSet ?? []);
        targetKnowledgeBaseIds = allowedIds.map((id) => ({
          id,
          name: kbNameMap.get(id) ?? id,
        }));
        if (targetKnowledgeBaseIds.length === 1) {
          scopedKnowledgeBaseId = targetKnowledgeBaseIds[0]!.id;
        }
        if (targetKnowledgeBaseIds.length === 0) {
          return {
            ok: true,
            contentForModel: '当前会话授权的知识库范围为空，未发起检索。',
            summaryForDisplay: '授权范围为空',
          };
        }
      } else {
        // 未指定知识库：检索当前用户名下所有可用库（最多 3 库并发，防过度扩散）
        const userKbs = await findKbsFn(userId);
        if (userKbs.length === 0) {
          return {
            ok: true,
            contentForModel: '您当前名下暂无可用知识库或未上传任何有效文档，无法检索私有知识。请提示用户先上传文档。',
            summaryForDisplay: '暂无可用知识库',
          };
        }
        targetKnowledgeBaseIds = userKbs.slice(0, 3);
      }

      // 合并用户授权的明确筛选条件与工具入参条件（禁止工具参数放宽或覆盖用户明确条件）
      const effectiveExplicitFilter = mergeToolExplicitFilter(
        authScope?.explicitFilter,
        filter as Record<string, unknown> | undefined
      );
      const effectiveDocumentId =
        documentId?.trim() ||
        (allowedDocTargets.length === 1 ? allowedDocTargets[0]!.documentId : undefined);
      const effectiveDocumentVersion =
        effectiveDocumentId && allowedDocTargets.length > 0
          ? allowedDocTargets.find((d) => d.documentId === effectiveDocumentId)?.documentVersion
          : undefined;

      // 通读模式默认放宽至 100 条 (ADR-0036 / P-W5)；普通问答模式默认 5 条
      const effectiveTopK = inputTopK ?? (isSequentialChapterMode ? 100 : 5);
      const overallStartTime = performance.now();

      try {
        let anyFilterRelaxed = false;
        let rerankCalled = false;

        // 记录本轮实际向量函数尝试次数（含失败与 FAQ 未命中时的向量检索）
        let embedAttempts = 0;
        const countEmbedCall = () => {
          embedAttempts += 1;
        };

        // 并发检索目标知识库（各库独立捕获故障并保留分库执行事实），同时并发探测 FAQ 资格匹配
        const [kbOutcomes, bestFaq] = await Promise.all([
          Promise.all(
            targetKnowledgeBaseIds.map(async (kb) => {
              const kbStart = performance.now();
              try {
                const hybridOpts = {
                  userId,
                  knowledgeBaseId: kb.id,
                  query: trimmedQuery,
                  topK: isSequentialChapterMode ? effectiveTopK : RAG_RERANK_CONFIG.defaultTopN,
                  enableRerank: false,
                  filter: effectiveExplicitFilter,
                  headingPath,
                  documentId: effectiveDocumentId,
                  ...(effectiveDocumentVersion !== undefined
                    ? { documentVersion: effectiveDocumentVersion }
                    : {}),
                };
                // 生产默认使用真实 hybridRetrieval：通过注入 embedQueryFn 精确统计含失败降级的向量尝试次数；
                // 外部注入自定义 hybridRetrievalFn（测试替身）时按每次调用 1 次正文向量任务计。
                const res =
                  deps.hybridRetrievalFn === undefined
                    ? await retrievalFn(hybridOpts, {
                        embedQueryFn: (q: string) => {
                          countEmbedCall();
                          return embedText(q);
                        },
                      })
                    : await (async () => {
                        countEmbedCall();
                        return retrievalFn(hybridOpts);
                      })();
                const isRelaxed = Boolean(res.isFilterRelaxed);
                if (isRelaxed) {
                  anyFilterRelaxed = true;
                }
                const chunks = res.chunks ?? [];
                const denseCount = res.denseMatches?.length ?? 0;
                const lexicalCount = res.lexicalMatches?.length ?? 0;
                const fact: RetrievalPerKnowledgeBaseFact = {
                  knowledgeBaseId: kb.id,
                  knowledgeBaseName: kb.name,
                  status: chunks.length > 0 ? 'ok' : 'empty',
                  degradationReasons: [],
                  ...(effectiveExplicitFilter
                    ? { explicitFilterApplied: effectiveExplicitFilter }
                    : {}),
                  relaxedInferredFilter: isRelaxed,
                  ...(isRelaxed ? { relaxationNotice: '前置过滤零命中，已自动放宽查询范围' } : {}),
                  denseCandidateCount: denseCount,
                  lexicalCandidateCount: lexicalCount,
                  returnedChunkCount: chunks.length,
                  eligibleFaqs: [],
                  skippedFaqs: [],
                  durationMs: Math.max(0, Math.round(performance.now() - kbStart)),
                };
                return { kb, chunks, fact, failed: false };
              } catch (error) {
                const errMsg = error instanceof Error ? error.message : String(error);
                console.warn(`[knowledge_search] 知识库 ${kb.id} 检索失败:`, error);
                const fact: RetrievalPerKnowledgeBaseFact = {
                  knowledgeBaseId: kb.id,
                  knowledgeBaseName: kb.name,
                  status: 'all_failed',
                  errorReason: errMsg,
                  chunkErrorReason: errMsg,
                  degradationReasons: [],
                  relaxedInferredFilter: false,
                  denseCandidateCount: 0,
                  lexicalCandidateCount: 0,
                  returnedChunkCount: 0,
                  eligibleFaqs: [],
                  skippedFaqs: [],
                  durationMs: Math.max(0, Math.round(performance.now() - kbStart)),
                };
                return { kb, chunks: [] as RetrievedChunk[], fact, failed: true };
              }
            })
          ),
          !isSequentialChapterMode && trimmedQuery
            ? (async () => {
                const facts = {
                  form: 'context-injection' as const,
                  userId,
                  query: trimmedQuery,
                  ...(scopedKnowledgeBaseId ? { knowledgeBaseId: scopedKnowledgeBaseId } : {}),
                  ...(effectiveDocumentId ? { documentId: effectiveDocumentId } : {}),
                  ...(effectiveDocumentVersion !== undefined
                    ? { documentVersion: effectiveDocumentVersion }
                    : {}),
                  ...(effectiveExplicitFilter ? { explicitFilter: effectiveExplicitFilter } : {}),
                };
                if (deps.matchFaqFn) {
                  const val = await deps.matchFaqFn(facts);
                  countEmbedCall();
                  return val;
                }
                return matchFaqFn(facts, { hooks: { onEmbedQuery: countEmbedCall } });
              })()
            : Promise.resolve(null),
        ]);

        const groundTruthFaq = bestFaq?.kind === 'ground-truth' ? bestFaq.faq : null;
        const competingFaqs =
          bestFaq && 'competingFaqs' in bestFaq && Array.isArray(bestFaq.competingFaqs)
            ? bestFaq.competingFaqs
            : [];
        const hasCompetingFaqs = competingFaqs.length > 1;
        const faqFailureReason =
          bestFaq?.kind === 'no-match' && bestFaq.reason === 'lookup-failed'
            ? '标准问答通道检索失败（不影响正文作答）'
            : undefined;
        let conflictSummary: RetrievalConflictSummary | undefined =
          bestFaq && 'conflictSummary' in bestFaq ? bestFaq.conflictSummary : undefined;
        const failedKbFacts = kbOutcomes.filter((item) => item.failed).map((item) => item.fact);

        // 跨库切片汇总并按 chunkId 去重
        const allCandidates = kbOutcomes.flatMap((item) => item.chunks);
        const seenChunkIds = new Set<string>();
        const uniqueCandidates: RetrievedChunk[] = [];
        for (const chunk of allCandidates) {
          if (!seenChunkIds.has(chunk.chunkId)) {
            seenChunkIds.add(chunk.chunkId);
            uniqueCandidates.push(chunk);
          }
        }

        // 按粗排 RRF 分数排序
        uniqueCandidates.sort((a, b) => b.score - a.score);

        let fusedChunks: RetrievedChunk[] = [];

        // 章节顺序通读模式：直接按切片顺序返回，无需 Cross-Encoder 打乱 (ADR-0036)
        if (isSequentialChapterMode) {
          fusedChunks = uniqueCandidates.slice(0, effectiveTopK);
        } else if (deps.disableRerank) {
          // 消融实验：禁用二次精排，直接使用粗排分数截断
          fusedChunks = uniqueCandidates.slice(0, effectiveTopK);
        } else {
          // 执行跨库统一 Cross-Encoder Rerank 二次精排 (ADR-0030 / ARCH-CK-01)
          rerankCalled = uniqueCandidates.length > 0 && Boolean(rerankProvider);
          const rerankOutcome = await applyCrossEncoderRerank({
            query: trimmedQuery,
            candidates: uniqueCandidates,
            topK: effectiveTopK,
            rerankProvider,
          });
          fusedChunks = rerankOutcome.chunks;
        }

        // 3. 完整证据装入与消息级稳定编号登记（工单 10 / ADR-0106）
        // 优先使用 Agent 运行器注入的共享登记表，保证同一回答内跨调用编号不漂移、模型/事件/角标完全同源
        const evidenceRegistry =
          context.evidenceRegistry ?? deps.evidenceRegistry ?? new MessageEvidenceRegistry();
        const callId = context.callId ?? context.errorId ?? 'knowledge_search';

        // 对单条权威 FAQ 与正文切片进行核对裁决（避免与新规或矛盾正文冲突时盲目写「以官方口径为准」）
        const faqChunkAdjudication =
          groundTruthFaq && !hasCompetingFaqs
            ? adjudicateFaqWithChunks(
                trimmedQuery,
                {
                  faqId: groundTruthFaq.faqId,
                  knowledgeBaseId: groundTruthFaq.knowledgeBaseId,
                  question: groundTruthFaq.question,
                  answer: groundTruthFaq.answer,
                  matchedQuestionText: groundTruthFaq.matchedQuestionText,
                  similarity: groundTruthFaq.similarity,
                  isIndependent: false,
                } satisfies FaqEligibilityCandidate,
                fusedChunks
              )
            : null;
        if (!conflictSummary && faqChunkAdjudication && 'conflictSummary' in faqChunkAdjudication) {
          conflictSummary = faqChunkAdjudication.conflictSummary;
        }
        const hasUnresolvedConflict =
          hasCompetingFaqs ||
          conflictSummary?.status === 'unresolved' ||
          faqChunkAdjudication?.status === 'unresolved_conflict';

        // 预先构建失败声明/放宽/FAQ 头部文案，从证据预算中先扣除预留空间
        const evidenceConstraintHeader = [
          '【严格基于证据作答约束】',
          '请逐项就近标注文档来源角标 [^n]；部分有据时明确指出缺失字段与失败库，未经用户主动要求严禁擅自补充私有知识库以外的通用建议。',
          '',
        ].join('\n');

        const failureHeader =
          failedKbFacts.length > 0
            ? [
                '【系统提示：部分知识库检索失败】',
                '以下知识库本轮未完成核实，请在回答中如实披露失败库名与未核实范围，严禁声称查无资料或已查全：',
                ...failedKbFacts.map(
                  (f) => `- 《${f.knowledgeBaseName ?? f.knowledgeBaseId}》：${f.errorReason ?? '检索异常'}`
                ),
                '',
              ].join('\n')
            : '';

        const relaxedHeader = anyFilterRelaxed
          ? [
              '【系统提示：过滤条件已自动放宽】',
              `未检索到完全匹配指定过滤条件的切片，系统已自动为您检索全库最相关的参考内容。`,
              '（请在回答用户时明确说明知识库中暂无完全符合该限制条件的专属文档，并基于以下放宽召回的资料提供参考。）',
              '',
            ].join('\n')
          : '';

        // 冲突 FAQ 或与正文冲突时并列给出，严禁写「以官方口径为准」；单条 FAQ 不分配文档引用编号
        const faqHeader = hasUnresolvedConflict
          ? [
              '【存在冲突的标准问答候选 · 检测到未决依据冲突】',
              conflictSummary?.reason ?? '标准问答与正文或其他标准问答存在差异，请并列说明双方依据并追问决定性条件，严禁盲从单一来源。',
              ...(conflictSummary?.candidates?.length
                ? conflictSummary.candidates.map(
                    (c, idx) =>
                      `${idx + 1}. [${c.sourceType === 'faq' ? '标准问答' : '文档正文'}] ${c.label}：${c.summary}`
                  )
                : competingFaqs.map(
                    (f, idx) =>
                      `${idx + 1}. [库 ${f.knowledgeBaseId}] 标准问：${f.question}\n   答案：${f.answer}`
                  )),
              ...(conflictSummary?.followUpQuestions?.length
                ? ['建议追问：', ...conflictSummary.followUpQuestions.map((q) => `- ${q}`)]
                : []),
              '',
              '---',
              '',
            ].join('\n')
          : faqChunkAdjudication?.status === 'resolved_by_document'
            ? [
                '【文档新规取代说明】',
                faqChunkAdjudication.conflictSummary.reason,
                '',
                '---',
                '',
              ].join('\n')
            : groundTruthFaq
              ? [
                  '【官方权威标准口径 (Ground Truth)】：',
                  `标准问题：${groundTruthFaq.question}`,
                  `权威答案：${groundTruthFaq.answer}`,
                  '（注意：请结合下方文档正文核对后作答；若发现差异请显式指出并说明适用条件，不得占用正文引用编号 [^n]。）',
                  '',
                  '---',
                  '',
                ].join('\n')
              : '';

        const guidelineReserveChars = 240;
        const reservedChars =
          guidelineReserveChars +
          failureHeader.length +
          relaxedHeader.length +
          faqHeader.length;
        const packed = evidenceRegistry.registerAndPack({
          chunks: fusedChunks,
          callId,
          maxContextChars: deps.maxContextChars ?? 12_000,
          reservedChars,
          maxBlockChars: deps.maxBlockChars ?? 1_200,
        });

        // 仅将实际装入上下文且分配到编号的有效文档证据写入 citations 字典（超预算裁剪项与 FAQ 均不入表）
        const citations: Record<number, CitationAnchor> = {};
        for (const entry of packed.packedEntries) {
          citations[entry.index] = entry.citationAnchor;
        }
        const sanitizedCitations = sanitizeCitationRecord(citations);

        // 结果包装为不可信上下文并附带防御声明 (QA-011 / QA-012)
        let contentForModel = formatRetrievedChunksWithCitations(
          packed.packedEntries.map((entry) => ({
            index: entry.index,
            citationAnchor: entry.citationAnchor,
            content: entry.content,
          })),
          trimmedQuery
        );

        // 若触发过滤放宽兜底，注入明确引导提示 (ADR-0032 / FilterRelaxation)
        if (relaxedHeader) {
          contentForModel = relaxedHeader + contentForModel;
        }

        // 若命中官方权威或冲突 FAQ，置顶对应文本块 (ADR-0055 / ADR-0105)
        if (faqHeader) {
          contentForModel = faqHeader + contentForModel;
        }

        // 若有分库失败，置顶未核实声明，严禁模型说查无资料或查全
        if (failureHeader) {
          contentForModel = failureHeader + contentForModel;
        }

        contentForModel = evidenceConstraintHeader + contentForModel;

        // 将排序路径与 FAQ 故障状态投影至各分库事实并触发检索结果事件回调（无原文副本）
        const perKnowledgeBase = kbOutcomes.map((item) => {
          const base = item.fact;
          if (item.failed) return base;
          const rankingPath = isSequentialChapterMode
            ? '章节顺序通读'
            : base.denseCandidateCount > 0 && base.lexicalCandidateCount > 0
              ? rerankCalled
                ? 'RRF + Cross-Encoder 精排'
                : 'RRF 融合排序'
              : base.denseCandidateCount > 0
                ? rerankCalled
                  ? '纯稠密向量降级 + 精排'
                  : '纯稠密向量降级'
                : base.lexicalCandidateCount > 0
                  ? rerankCalled
                    ? '纯词法全文降级 + 精排'
                    : '纯词法全文降级'
                  : '无候选命中';
          return {
            ...base,
            isReranked: rerankCalled,
            rankingPath,
            ...(faqFailureReason ? { faqErrorReason: faqFailureReason } : {}),
          };
        });
        const overallStatus = aggregateAgentKbStatus(perKnowledgeBase);
        const totalDurationMs = Math.max(0, Math.round(performance.now() - overallStartTime));
        const actualKnowledgeBases = targetKnowledgeBaseIds.map((kb) => ({
          id: kb.id,
          name: kb.name,
          source: isExplicitAuthScope ? ('explicit' as const) : ('auto_chunk' as const),
        }));
        const adoptedFaqs = hasCompetingFaqs
          ? competingFaqs.map((f) => ({
              faqId: f.faqId,
              knowledgeBaseId: f.knowledgeBaseId,
              question: f.question,
              similarity: f.similarity,
              adopted: false,
            }))
          : groundTruthFaq
            ? [
                {
                  faqId: groundTruthFaq.faqId,
                  knowledgeBaseId: groundTruthFaq.knowledgeBaseId,
                  question: groundTruthFaq.question,
                  similarity: groundTruthFaq.similarity,
                  adopted: !hasUnresolvedConflict,
                },
              ]
            : [];

        const retrievalEvent: ChatStreamRetrievalResultEvent = {
          type: 'retrieval_result',
          turnDiagnosticsId:
            globalThis.crypto?.randomUUID?.() ?? `diag-${Date.now()}-${Math.random().toString(16).slice(2)}`,
          recordedAt: new Date().toISOString(),
          scopeMode: isExplicitAuthScope ? 'explicit' : 'auto',
          requestedKnowledgeBaseIds: targetKnowledgeBaseIds.map((kb) => kb.id),
          actualKnowledgeBases,
          ...(allowedDocTargets.length > 0 ? { documentTargets: allowedDocTargets } : {}),
          overallStatus,
          statusLabel: formatRetrievalStatusLabel(overallStatus),
          perKnowledgeBase,
          ...(sanitizedCitations ? { citations: sanitizedCitations } : {}),
          ...(adoptedFaqs.length > 0 ? { adoptedFaqs } : {}),
          ...(bestFaq?.skippedFaqs?.length ? { skippedFaqs: bestFaq.skippedFaqs } : {}),
          ...(hasUnresolvedConflict ? { hasCompetingFaqs: true } : {}),
          ...(faqFailureReason ? { faqFailureReason } : {}),
          ...(conflictSummary ? { conflictSummary } : {}),
          retrievalUsage: {
            embeddingCalls: embedAttempts,
            rerankCalls: rerankCalled ? 1 : 0,
            queriedKnowledgeBaseCount: targetKnowledgeBaseIds.length,
            durationMs: totalDurationMs,
            generationBilled: true,
          },
        };
        context.onRetrievalResult?.(retrievalEvent);

        const matchCount = packed.packedEntries.length;
        let summaryText = matchCount > 0 ? `命中 ${matchCount} 条切片` : '未命中相关内容';
        if (hasCompetingFaqs) {
          summaryText = `命中 ${competingFaqs.length} 条存在冲突的FAQ${matchCount > 0 ? ` + ${matchCount}条切片` : ''}`;
        } else if (groundTruthFaq) {
          summaryText = `命中官方FAQ${matchCount > 0 ? ` + ${matchCount}条切片` : ''}`;
        }
        if (failedKbFacts.length > 0) {
          summaryText += `（${failedKbFacts.length} 个库检索失败）`;
        }
        if (anyFilterRelaxed) {
          summaryText += '（已放宽过滤）';
        }
        if (packed.droppedCount > 0) {
          summaryText += `（已按预算保留 ${matchCount} 条）`;
        }

        return {
          ok: true,
          contentForModel,
          summaryForDisplay: summaryText,
          citations: sanitizedCitations ?? {},
        };
      } catch (err: unknown) {
        console.error('[knowledge_search] 检索执行异常:', err);
        throw new ToolError(
          `知识库检索执行失败: ${err instanceof Error ? err.message : String(err)}`,
          'SEARCH_FAILED'
        );
      }
    },
  };
}
