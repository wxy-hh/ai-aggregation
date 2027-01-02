/**
 * 统一分库查询与 FAQ 资格执行器测试（工单 16 / ADR-0105）
 */

import { describe, expect, it, vi } from 'vitest';
import {
  evaluateFaqEligibility,
  executeScopedKnowledgeRetrieval,
} from './scoped-retrieval-executor';

describe('evaluateFaqEligibility 标准问答资格判定', () => {
  const baseCandidate = {
    faqId: 'faq-1',
    knowledgeBaseId: 'kb-1',
    question: '差旅报销限额是多少？',
    answer: '每天 500 元。',
    matchedQuestionText: '差旅报销限额是多少？',
    similarity: 0.96,
    enabled: true,
    reviewStatus: 'approved',
    isIndependent: false,
    sourceDocumentId: 'doc-1',
    sourceDocumentVersion: 2,
    sourceMetadataSnapshot: {
      tags: ['财务', '2026'],
      metadata: { year: 2026, dept: 'finance' },
    },
  };

  it('拦截已停用或待复核条目并给出中文跳过原因', () => {
    const disabled = evaluateFaqEligibility({ ...baseCandidate, enabled: false }, {});
    expect(disabled.eligible).toBe(false);
    if (!disabled.eligible) {
      expect(disabled.skipped.skipReason).toContain('停用');
    }

    const pending = evaluateFaqEligibility(
      { ...baseCandidate, reviewStatus: 'pending_review' },
      {}
    );
    expect(pending.eligible).toBe(false);
    if (!pending.eligible) {
      expect(pending.skipped.skipReason).toContain('待复核');
    }
  });

  it('指定文档与版本时，仅放行对应来源文档和版本号的非独立 FAQ', () => {
    // 完全匹配
    const ok = evaluateFaqEligibility(baseCandidate, { documentId: 'doc-1', documentVersion: 2 });
    expect(ok.eligible).toBe(true);

    // 独立 FAQ 不可用于指定文档
    const indep = evaluateFaqEligibility(
      { ...baseCandidate, isIndependent: true, sourceDocumentId: null, sourceDocumentVersion: null },
      { documentId: 'doc-1' }
    );
    expect(indep.eligible).toBe(false);
    if (!indep.eligible) {
      expect(indep.skipped.skipReason).toContain('独立');
    }

    // 存量未绑定来源
    const unbound = evaluateFaqEligibility(
      { ...baseCandidate, sourceDocumentId: null, sourceDocumentVersion: null },
      { documentId: 'doc-1' }
    );
    expect(unbound.eligible).toBe(false);
    if (!unbound.eligible) {
      expect(unbound.skipped.skipReason).toContain('未绑定来源');
    }

    // 来源文档不一致
    const wrongDoc = evaluateFaqEligibility(baseCandidate, { documentId: 'doc-other' });
    expect(wrongDoc.eligible).toBe(false);
    if (!wrongDoc.eligible) {
      expect(wrongDoc.skipped.skipReason).toContain('来源文档');
    }

    // 来源版本不一致
    const wrongVer = evaluateFaqEligibility(baseCandidate, {
      documentId: 'doc-1',
      documentVersion: 3,
    });
    expect(wrongVer.eligible).toBe(false);
    if (!wrongVer.eligible) {
      expect(wrongVer.skipped.skipReason).toContain('版本');
    }
  });

  it('存在明确过滤条件时严格核对 sourceMetadataSnapshot，缺失快照或不匹配均跳过', () => {
    // 全部满足
    const pass = evaluateFaqEligibility(baseCandidate, {
      explicitFilter: { year: 2026, tags: ['财务'], dept: 'finance' },
    });
    expect(pass.eligible).toBe(true);

    // 缺失元数据快照
    const missingSnapshot = evaluateFaqEligibility(
      { ...baseCandidate, sourceMetadataSnapshot: null },
      { explicitFilter: { year: 2026 } }
    );
    expect(missingSnapshot.eligible).toBe(false);
    if (!missingSnapshot.eligible) {
      expect(missingSnapshot.skipped.skipReason).toContain('缺少来源元数据快照');
    }

    // 年份不匹配
    const wrongYear = evaluateFaqEligibility(baseCandidate, {
      explicitFilter: { year: 2025 },
    });
    expect(wrongYear.eligible).toBe(false);
    if (!wrongYear.eligible) {
      expect(wrongYear.skipped.skipReason).toContain('year');
    }

    // 标签不匹配
    const wrongTags = evaluateFaqEligibility(baseCandidate, {
      explicitFilter: { tags: ['法务'] },
    });
    expect(wrongTags.eligible).toBe(false);
    if (!wrongTags.eligible) {
      expect(wrongTags.skipped.skipReason).toContain('标签');
    }

    // 支持 $all / $gte / $lte
    const allPass = evaluateFaqEligibility(baseCandidate, {
      explicitFilter: { tags: { $all: ['财务', '2026'] }, year: { $gte: 2025, $lte: 2026 } },
    });
    expect(allPass.eligible).toBe(true);

    const allFail = evaluateFaqEligibility(baseCandidate, {
      explicitFilter: { tags: { $all: ['财务', '人力'] } },
    });
    expect(allFail.eligible).toBe(false);

    // 空标签数组条件与空 $in 条件应放行，非空匹配 $in 应放行
    const emptyTagArray = evaluateFaqEligibility(baseCandidate, {
      explicitFilter: { tags: [] },
    });
    expect(emptyTagArray.eligible).toBe(true);

    const emptyIn = evaluateFaqEligibility(baseCandidate, {
      explicitFilter: { tags: { $in: [] } },
    });
    expect(emptyIn.eligible).toBe(true);

    const matchedIn = evaluateFaqEligibility(baseCandidate, {
      explicitFilter: { tags: { $in: ['法务', '财务'] } },
    });
    expect(matchedIn.eligible).toBe(true);

    const missedIn = evaluateFaqEligibility(baseCandidate, {
      explicitFilter: { tags: { $in: ['法务', '人力'] } },
    });
    expect(missedIn.eligible).toBe(false);
  });
});

describe('executeScopedKnowledgeRetrieval 分库执行与故障隔离', () => {
  const sampleChunk = (kbId: string, id: string) => ({
    chunkId: id,
    documentId: `doc-${kbId}`,
    documentName: `${kbId}.md`,
    documentVersion: 1,
    content: '正文依据',
    contentSegmented: '正文 依据',
    score: 0.9,
    denseRank: 1,
    lexicalRank: 1,
    citationAnchor: {
      knowledgeBaseId: kbId,
      documentId: `doc-${kbId}`,
      documentName: `${kbId}.md`,
      documentVersion: 1,
      pageNumber: 1,
      headingPath: null,
      chunkIndex: 0,
    },
  });

  it('空范围返回 not_queried', async () => {
    const res = await executeScopedKnowledgeRetrieval({
      userId: 'user-1',
      knowledgeBaseIds: [],
      query: '测试',
    });
    expect(res.overallStatus).toBe('not_queried');
    expect(res.perKnowledgeBase).toEqual([]);
    expect(res.hasCompetingFaqs).toBe(false);
  });

  it('归档、越权、已删库均标记为 scope_invalid，多库时故障隔离为 partial_failed', async () => {
    const incrementFaqHitCountFn = vi.fn(async () => {});

    const res = await executeScopedKnowledgeRetrieval(
      {
        userId: 'user-1',
        knowledgeBaseIds: ['kb-ok', 'kb-archived', 'kb-foreign', 'kb-missing', 'kb-boom'],
        query: '退款',
        isDebugQuery: true,
      },
      {
        findKnowledgeBase: async (id) => {
          if (id === 'kb-ok') return { id, userId: 'user-1', name: '正常库', status: 'active' };
          if (id === 'kb-archived')
            return { id, userId: 'user-1', name: '归档库', status: 'archived' };
          if (id === 'kb-foreign')
            return { id, userId: 'other-user', name: '他人库', status: 'active' };
          if (id === 'kb-boom') return { id, userId: 'user-1', name: '故障库', status: 'active' };
          return null;
        },
        hybridRetrievalFn: async (opts) => {
          if (opts.knowledgeBaseId === 'kb-boom') {
            throw new Error('pgvector 超时');
          }
          return {
            query: opts.query,
            preparedLexicalQuery: '退款',
            topK: 20,
            chunks: [sampleChunk(opts.knowledgeBaseId, 'chk-ok')],
            denseMatches: [{ id: 'chk-ok' } as never],
            lexicalMatches: [{ id: 'chk-ok' } as never],
            durationMs: 12,
            stats: {
              embeddingDurationMs: 2,
              denseDurationMs: 5,
              lexicalDurationMs: 4,
              fusionDurationMs: 1,
              totalDurationMs: 12,
            },
          };
        },
        embedQueryFn: async () => [1, 0],
        searchFaqsFn: async ({ knowledgeBaseIds }) => {
          if (knowledgeBaseIds[0] === 'kb-boom') return [];
          return [
            {
              faqId: 'faq-a',
              knowledgeBaseId: 'kb-ok',
              userId: 'user-1',
              question: '退款期限？',
              answer: '7 天内',
              matchedQuestionText: '退款期限？',
              similarity: 0.95,
              enabled: true,
              reviewStatus: 'approved',
              reviewReason: null,
              isIndependent: true,
              sourceDocumentId: null,
              sourceDocumentVersion: null,
              sourceKnowledgeBaseId: null,
              sourceMetadataSnapshot: null,
              editRevision: 1,
              knowledgeBaseUpdatedAt: new Date(),
            },
            {
              faqId: 'faq-b',
              knowledgeBaseId: 'kb-ok',
              userId: 'user-1',
              question: '退款期限？',
              answer: '14 天内',
              matchedQuestionText: '退款期限？',
              similarity: 0.93,
              enabled: true,
              reviewStatus: 'approved',
              reviewReason: null,
              isIndependent: true,
              sourceDocumentId: null,
              sourceDocumentVersion: null,
              sourceKnowledgeBaseId: null,
              sourceMetadataSnapshot: null,
              editRevision: 1,
              knowledgeBaseUpdatedAt: new Date(),
            },
          ];
        },
        incrementFaqHitCountFn,
      }
    );

    expect(res.overallStatus).toBe('partial_failed');
    expect(res.perKnowledgeBase.find((k) => k.knowledgeBaseId === 'kb-ok')?.status).toBe('ok');
    expect(
      res.perKnowledgeBase.find((k) => k.knowledgeBaseId === 'kb-archived')?.status
    ).toBe('scope_invalid');
    expect(
      res.perKnowledgeBase.find((k) => k.knowledgeBaseId === 'kb-foreign')?.status
    ).toBe('scope_invalid');
    expect(
      res.perKnowledgeBase.find((k) => k.knowledgeBaseId === 'kb-missing')?.status
    ).toBe('scope_invalid');
    expect(res.perKnowledgeBase.find((k) => k.knowledgeBaseId === 'kb-boom')?.status).toBe(
      'all_failed'
    );

    // 保留全部合格候选（含冲突同题条目），不折叠
    expect(res.eligibleFaqs.map((f) => f.faqId)).toEqual(['faq-a', 'faq-b']);
    expect(res.hasCompetingFaqs).toBe(true);
    // 调试查询严禁递增 hitCount
    expect(incrementFaqHitCountFn).not.toHaveBeenCalled();
  });

  it('全部正常零命中返回 empty；全部失败返回 all_failed', async () => {
    const emptyRes = await executeScopedKnowledgeRetrieval(
      { userId: 'user-1', knowledgeBaseIds: ['kb-empty'], query: '无结果词' },
      {
        findKnowledgeBase: async (id) => ({ id, userId: 'user-1', status: 'active' }),
        hybridRetrievalFn: async (opts) => ({
          query: opts.query,
          preparedLexicalQuery: '无结果词',
          topK: 20,
          chunks: [],
          denseMatches: [],
          lexicalMatches: [],
          durationMs: 5,
          stats: {
            embeddingDurationMs: 1,
            denseDurationMs: 2,
            lexicalDurationMs: 1,
            fusionDurationMs: 1,
            totalDurationMs: 5,
          },
        }),
        embedQueryFn: async () => [1, 0],
        searchFaqsFn: async () => [],
      }
    );
    expect(emptyRes.overallStatus).toBe('empty');

    const failRes = await executeScopedKnowledgeRetrieval(
      { userId: 'user-1', knowledgeBaseIds: ['kb-fail'], query: '测试' },
      {
        findKnowledgeBase: async (id) => ({ id, userId: 'user-1', status: 'active' }),
        hybridRetrievalFn: async () => {
          throw new Error('数据库超时');
        },
        embedQueryFn: async () => [1, 0],
        searchFaqsFn: async () => {
          throw new Error('FAQ 检索失败');
        },
      }
    );
    expect(failRes.overallStatus).toBe('all_failed');
  });

  it('工单 18/19：单库执行事实独立填充 chunkErrorReason / faqErrorReason / isReranked / rankingPath', async () => {
    const res = await executeScopedKnowledgeRetrieval(
      { userId: 'user-1', knowledgeBaseIds: ['kb-reranked', 'kb-chunk-fail', 'kb-faq-fail'], query: '差旅' },
      {
        findKnowledgeBase: async (id) => ({ id, userId: 'user-1', status: 'active' }),
        hybridRetrievalFn: async (opts) => {
          if (opts.knowledgeBaseId === 'kb-chunk-fail') {
            throw new Error('正文超时');
          }
          if (opts.knowledgeBaseId === 'kb-faq-fail') {
            return {
              query: opts.query,
              preparedLexicalQuery: '差旅',
              topK: 10,
              chunks: [],
              denseMatches: [
                {
                  id: 'c1',
                  documentId: 'd1',
                  documentName: 'd1.md',
                  documentVersion: 1,
                  chunkIndex: 0,
                  content: 'x',
                  headingPath: null,
                  pageNumber: 1,
                  similarity: 0.8,
                  rank: 1,
                },
              ],
              lexicalMatches: [],
              isReranked: false,
              degradationReasons: ['精排降级'],
              durationMs: 10,
              stats: {
                embeddingDurationMs: 1,
                denseDurationMs: 2,
                lexicalDurationMs: 1,
                fusionDurationMs: 1,
                totalDurationMs: 10,
              },
            };
          }
          return {
            query: opts.query,
            preparedLexicalQuery: '差旅',
            topK: 10,
            chunks: [],
            denseMatches: [
              {
                id: 'c2',
                documentId: 'd2',
                documentName: 'd2.md',
                documentVersion: 1,
                chunkIndex: 0,
                content: 'y',
                headingPath: null,
                pageNumber: 1,
                similarity: 0.9,
                rank: 1,
              },
            ],
            lexicalMatches: [
              {
                id: 'c2',
                documentId: 'd2',
                documentName: 'd2.md',
                documentVersion: 1,
                chunkIndex: 0,
                content: 'y',
                headingPath: null,
                pageNumber: 1,
                rank: 1,
                rankScore: 0.8,
              },
            ],
            isReranked: true,
            durationMs: 20,
            stats: {
              embeddingDurationMs: 1,
              denseDurationMs: 2,
              lexicalDurationMs: 2,
              fusionDurationMs: 1,
              totalDurationMs: 20,
            },
          };
        },
        embedQueryFn: async () => [1, 0],
        searchFaqsFn: async ({ knowledgeBaseIds }) => {
          if (knowledgeBaseIds[0] === 'kb-faq-fail') {
            throw new Error('FAQ 通道故障');
          }
          return [];
        },
      }
    );

    const rerankedFact = res.perKnowledgeBase.find((f) => f.knowledgeBaseId === 'kb-reranked');
    expect(rerankedFact?.isReranked).toBe(true);
    expect(rerankedFact?.rankingPath).toBe('RRF + Cross-Encoder 精排');
    expect(rerankedFact?.chunkErrorReason).toBeUndefined();
    expect(rerankedFact?.faqErrorReason).toBeUndefined();

    const chunkFailFact = res.perKnowledgeBase.find((f) => f.knowledgeBaseId === 'kb-chunk-fail');
    expect(chunkFailFact?.chunkErrorReason).toBe('正文超时');
    expect(chunkFailFact?.faqErrorReason).toBeUndefined();

    const faqFailFact = res.perKnowledgeBase.find((f) => f.knowledgeBaseId === 'kb-faq-fail');
    expect(faqFailFact?.faqErrorReason).toContain('FAQ 通道故障');
    expect(faqFailFact?.chunkErrorReason).toBeUndefined();
    expect(faqFailFact?.isReranked).toBe(false);
    expect(faqFailFact?.rankingPath).toContain('纯稠密向量降级');
  });
});

describe('executeScopedKnowledgeRetrieval 向量化实际调用计数', () => {
  const mkDeps = (embedImpl: (q: string) => Promise<number[]>) => ({
    findKnowledgeBase: async (id: string) => ({ id, userId: 'user-1', name: id, status: 'active' }),
    // 模拟真实 hybridRetrieval：调用第二参数 deps.embedQueryFn 生成正文向量，失败时内部降级为纯词法返回空结果
    hybridRetrievalFn: (async (opts: { query: string }, deps?: { embedQueryFn?: (q: string) => Promise<number[]> }) => {
      try {
        await deps?.embedQueryFn?.(opts.query);
      } catch {
        // 模拟真实降级：向量化失败转为纯词法，不抛出
      }
      return { query: opts.query, chunks: [], denseMatches: [], lexicalMatches: [], durationMs: 5 } as never;
    }) as never,
    searchFaqsFn: (async () => []) as never,
    embedQueryFn: embedImpl,
  });

  it('1 库开启 FAQ 时向量化 2 次（FAQ 1 + 正文 1），3 库时 4 次（FAQ 1 + 正文 3），且排除空库 id', async () => {
    const embed = vi.fn(async () => [0.1]);
    const deps = mkDeps(embed);

    const r1 = await executeScopedKnowledgeRetrieval(
      { userId: 'user-1', knowledgeBaseIds: ['kb1'], query: '报销', includeFaqs: true },
      deps
    );
    expect(embed).toHaveBeenCalledTimes(2);
    expect(r1.embeddingCalls).toBe(2);

    embed.mockClear();
    const r3 = await executeScopedKnowledgeRetrieval(
      { userId: 'user-1', knowledgeBaseIds: ['kb1', 'kb2', 'kb3', ' '], query: '报销', includeFaqs: true },
      deps
    );
    expect(embed).toHaveBeenCalledTimes(4);
    expect(r3.embeddingCalls).toBe(4);
  });

  it('includeFaqs=false 时只计正文向量调用；正文向量抛错降级仍计入尝试次数', async () => {
    const embed = vi.fn(async (q: string) => {
      if (q.includes('崩')) throw new Error('向量服务超时');
      return [0.2];
    });
    const r = await executeScopedKnowledgeRetrieval(
      { userId: 'user-1', knowledgeBaseIds: ['kb1', 'kb2'], query: '崩了', includeFaqs: false },
      mkDeps(embed)
    );
    expect(r.embeddingCalls).toBe(2);
    expect(embed).toHaveBeenCalledTimes(2);

    const empty = await executeScopedKnowledgeRetrieval(
      { userId: 'user-1', knowledgeBaseIds: [], query: '报销' },
      mkDeps(embed)
    );
    expect(empty.embeddingCalls).toBe(0);
  });
});
