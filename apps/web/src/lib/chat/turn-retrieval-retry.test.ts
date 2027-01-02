/**
 * 分库补查服务单元测试（工单 19 / TDD 红→绿）
 *
 * 锁定核心行为：
 * 1. 仅重试去重后的失败知识库与对应 documentTargets，严禁重查已成功库；
 * 2. retryMode === 'chunks_only' 时禁用 FAQ 检索（includeFaqs: false），且全程不递增 FAQ hitCount；
 * 3. 逐条复验原回答已采用的成功依据：知识库归属/活跃态、文档删除态与 servingVersion；
 *    任一失权/不存在/删除/换版时标为 invalidated 且绝不泄露库名或文档名，也不合并进新补查结果；
 * 4. 补查结果使用全新 MessageEvidenceRegistry 装入并剥离所有 snippet，generationBilled: false，autoRegenerated: false；
 * 5. failedKnowledgeBaseIds 为空时抛错。
 */

import { describe, expect, it, vi } from 'vitest';
import { prisma } from '@repo/db';
import type { RetrievedChunk } from '@repo/shared';
import { executeTurnRetrievalRetry } from './turn-retrieval-retry';

function makeChunk(overrides: Partial<RetrievedChunk> = {}): RetrievedChunk {
  return {
    chunkId: 'chunk-retry-1',
    documentId: 'doc-retry-1',
    documentName: '补查文档.pdf',
    documentVersion: 2,
    content: '补充检索命中的正文切片内容',
    contentSegmented: '补充 检索 命中 正文 切片 内容',
    score: 0.91,
    denseRank: 1,
    lexicalRank: 1,
    citationAnchor: {
      knowledgeBaseId: 'kb-failed',
      documentId: 'doc-retry-1',
      documentName: '补查文档.pdf',
      documentVersion: 2,
      chunkIndex: 3,
      pageNumber: 5,
      headingPath: '第 2 章',
      snippet: '不应留在引用里的原文快照',
    },
    ...overrides,
  };
}

describe('executeTurnRetrievalRetry', () => {
  it('failedKnowledgeBaseIds 去重后为空时抛出中文错误', async () => {
    await expect(
      executeTurnRetrievalRetry({
        userId: 'u-1',
        query: '测试查询',
        failedKnowledgeBaseIds: ['  ', ''],
        retryMode: 'failed_kbs',
      })
    ).rejects.toThrow(/失败知识库/);
  });

  it('仅补查失败库与归属该库的 documentTargets，剥离 snippet，不计生成费且不自动生成', async () => {
    const mockScoped = vi.fn().mockResolvedValue({
      overallStatus: 'ok',
      perKnowledgeBase: [
        {
          knowledgeBaseId: 'kb-failed',
          knowledgeBaseName: '财务库',
          status: 'ok',
          degradationReasons: [],
          relaxedInferredFilter: false,
          denseCandidateCount: 4,
          lexicalCandidateCount: 2,
          returnedChunkCount: 1,
          eligibleFaqs: [
            {
              faqId: 'faq-1',
              knowledgeBaseId: 'kb-failed',
              question: '差旅报销标准',
              answer: '每日 500 元',
              matchedQuestionText: '差旅报销标准',
              similarity: 0.92,
              isIndependent: false,
              sourceDocumentId: 'doc-retry-1',
              sourceDocumentVersion: 2,
              sourceMetadataSnapshot: null,
            },
          ],
          skippedFaqs: [],
          durationMs: 35,
        },
      ],
      perKnowledgeBaseResults: {
        'kb-failed': {
          isReranked: true,
        },
      },
      chunks: [makeChunk()],
      eligibleFaqs: [
        {
          faqId: 'faq-1',
          knowledgeBaseId: 'kb-failed',
          question: '差旅报销标准',
          answer: '每日 500 元',
          matchedQuestionText: '差旅报销标准',
          similarity: 0.92,
          isIndependent: false,
          sourceDocumentId: 'doc-retry-1',
          sourceDocumentVersion: 2,
          sourceMetadataSnapshot: null,
        },
      ],
      skippedFaqs: [],
      hasCompetingFaqs: false,
      embeddingCalls: 1,
    });

    const record = await executeTurnRetrievalRetry(
      {
        userId: 'u-1',
        query: '差旅报销标准',
        failedKnowledgeBaseIds: ['kb-failed', 'kb-failed', ' '],
        retryMode: 'failed_kbs',
        documentTargets: [
          { knowledgeBaseId: 'kb-failed', documentId: 'doc-retry-1', documentVersion: 2 },
          { knowledgeBaseId: 'kb-already-ok', documentId: 'doc-ok-1', documentVersion: 1 },
        ],
        priorCitations: [
          { knowledgeBaseId: 'kb-already-ok', documentId: 'doc-ok-1', documentVersion: 1 },
        ],
      },
      {
        executeScopedRetrievalFn: mockScoped,
        findKnowledgeBase: async (kbId) => ({
          id: kbId,
          userId: 'u-1',
          name: '绝密库名不应泄露',
          status: 'active',
        }),
        findDocument: async (docId) => ({
          id: docId,
          knowledgeBaseId: 'kb-already-ok',
          userId: 'u-1',
          deletedAt: null,
          servingVersion: 1,
        }),
        now: () => '2026-12-29T01:10:00.000Z',
        createId: () => 'retry-fixed-1',
      }
    );

    expect(record.retryId).toBe('retry-fixed-1');
    expect(record.createdAt).toBe('2026-12-29T01:10:00.000Z');
    expect(record.retriedKnowledgeBaseIds).toEqual(['kb-failed']);
    expect(record.retryMode).toBe('failed_kbs');
    expect(record.priorEvidenceStatus).toBe('valid');
    expect(record.invalidatedSources).toBeUndefined();
    expect(record.autoRegenerated).toBe(false);
    expect(record.result.retrievalUsage?.generationBilled).toBe(false);
    expect(record.result.retrievalUsage?.rerankCalls).toBe(1);
    expect(record.result.citations?.[1]).toBeDefined();
    expect(record.result.citations?.[1]).not.toHaveProperty('snippet');
    expect(record.result.citations?.[1]?.documentId).toBe('doc-retry-1');

    // 确保底层仅查询了失败库 kb-failed 与属于该库的 doc-retry-1
    expect(mockScoped).toHaveBeenCalledTimes(1);
    expect(mockScoped).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u-1',
        knowledgeBaseIds: ['kb-failed'],
        documentId: 'doc-retry-1',
        documentVersion: 2,
        includeFaqs: true,
        isDebugQuery: false,
      })
    );
  });

  it('retryMode 为 chunks_only 时关闭 FAQ 检索（includeFaqs: false）', async () => {
    const mockScoped = vi.fn().mockResolvedValue({
      overallStatus: 'ok',
      perKnowledgeBase: [
        {
          knowledgeBaseId: 'kb-1',
          status: 'ok',
          degradationReasons: [],
          relaxedInferredFilter: false,
          denseCandidateCount: 2,
          lexicalCandidateCount: 1,
          returnedChunkCount: 1,
          eligibleFaqs: [],
          skippedFaqs: [],
          durationMs: 20,
        },
      ],
      perKnowledgeBaseResults: {},
      chunks: [makeChunk({ citationAnchor: { ...makeChunk().citationAnchor, knowledgeBaseId: 'kb-1' } })],
      eligibleFaqs: [],
      skippedFaqs: [],
      hasCompetingFaqs: false,
      embeddingCalls: 1,
    });

    const record = await executeTurnRetrievalRetry(
      {
        userId: 'u-1',
        query: '核验正文',
        failedKnowledgeBaseIds: ['kb-1'],
        retryMode: 'chunks_only',
      },
      {
        executeScopedRetrievalFn: mockScoped,
      }
    );

    expect(record.retryMode).toBe('chunks_only');
    expect(mockScoped).toHaveBeenCalledWith(
      expect.objectContaining({
        knowledgeBaseIds: ['kb-1'],
        includeFaqs: false,
        isDebugQuery: false,
      })
    );
  });

  it('原依据越权、归档、已删除或换版时标为 invalidated 且绝不泄露库名或文档名，也不合并旧依据', async () => {
    const mockScoped = vi.fn().mockResolvedValue({
      overallStatus: 'ok',
      perKnowledgeBase: [
        {
          knowledgeBaseId: 'kb-retry',
          status: 'ok',
          degradationReasons: [],
          relaxedInferredFilter: false,
          denseCandidateCount: 1,
          lexicalCandidateCount: 0,
          returnedChunkCount: 1,
          eligibleFaqs: [],
          skippedFaqs: [],
          durationMs: 12,
        },
      ],
      perKnowledgeBaseResults: {},
      chunks: [
        makeChunk({
          chunkId: 'new-chunk',
          documentId: 'new-doc',
          documentVersion: 1,
          citationAnchor: {
            knowledgeBaseId: 'kb-retry',
            documentId: 'new-doc',
            documentName: '新补查文档.md',
            documentVersion: 1,
            chunkIndex: 0,
            pageNumber: 1,
            headingPath: null,
          },
        }),
      ],
      eligibleFaqs: [],
      skippedFaqs: [],
      hasCompetingFaqs: false,
      embeddingCalls: 1,
    });

    const record = await executeTurnRetrievalRetry(
      {
        userId: 'u-1',
        query: '复验原依据',
        failedKnowledgeBaseIds: ['kb-retry'],
        retryMode: 'failed_kbs',
        priorCitations: [
          { knowledgeBaseId: 'kb-foreign', documentId: 'doc-secret', documentVersion: 1 },
          { knowledgeBaseId: 'kb-active', documentId: 'doc-deleted', documentVersion: 2 },
          { knowledgeBaseId: 'kb-active', documentId: 'doc-upgraded', documentVersion: 1 },
        ],
      },
      {
        executeScopedRetrievalFn: mockScoped,
        findKnowledgeBase: async (kbId) => {
          if (kbId === 'kb-foreign') {
            return {
              id: kbId,
              userId: 'other-user',
              name: '机密他库名称',
              status: 'active',
            };
          }
          return {
            id: kbId,
            userId: 'u-1',
            name: '正常知识库',
            status: 'active',
          };
        },
        findDocument: async (docId) => {
          if (docId === 'doc-deleted') {
            return {
              id: docId,
              knowledgeBaseId: 'kb-active',
              userId: 'u-1',
              name: '绝密已删文档名',
              deletedAt: new Date('2026-12-01T00:00:00Z'),
              servingVersion: 2,
            };
          }
          if (docId === 'doc-upgraded') {
            return {
              id: docId,
              knowledgeBaseId: 'kb-active',
              userId: 'u-1',
              name: '新版已替换文档名',
              deletedAt: null,
              servingVersion: 3,
            };
          }
          return null;
        },
      }
    );

    expect(record.priorEvidenceStatus).toBe('invalidated');
    expect(record.invalidatedSources).toHaveLength(3);

    const serialized = JSON.stringify(record.invalidatedSources);
    expect(serialized).not.toContain('机密他库名称');
    expect(serialized).not.toContain('绝密已删文档名');
    expect(serialized).not.toContain('新版已替换文档名');

    // 新补查引用仅含本次新查得的 new-doc，绝不合并旧依据
    const citationDocs = Object.values(record.result.citations ?? {}).map((c) => c.documentId);
    expect(citationDocs).toEqual(['new-doc']);
  });

  it('明确条件无法遵守时返回 scope_invalid 且不调用底层检索', async () => {
    const mockScoped = vi.fn();
    const record = await executeTurnRetrievalRetry(
      {
        userId: 'u-1',
        query: '查询去年下半年报销规则',
        failedKnowledgeBaseIds: ['kb-1'],
        retryMode: 'failed_kbs',
      },
      {
        executeScopedRetrievalFn: mockScoped,
      }
    );

    expect(mockScoped).not.toHaveBeenCalled();
    expect(record.result.overallStatus).toBe('scope_invalid');
    expect(record.result.cannotComplyNotice).toContain('去年下半年');
    expect(record.autoRegenerated).toBe(false);
    expect(record.result.retrievalUsage?.generationBilled).toBe(false);
  });

  it('aggregateStatus 覆盖全部状态汇总分支：all_failed、scope_invalid、partial_failed（含 scope_invalid+ok）、empty', async () => {
    const baseOutput = {
      perKnowledgeBaseResults: {},
      chunks: [],
      eligibleFaqs: [],
      skippedFaqs: [],
      hasCompetingFaqs: false,
      embeddingCalls: 1,
    };

    const cases: Array<{
      name: string;
      statuses: Array<'ok' | 'empty' | 'partial_failed' | 'all_failed' | 'scope_invalid'>;
      expected: string;
    }> = [
      { name: '全部 scope_invalid', statuses: ['scope_invalid', 'scope_invalid'], expected: 'scope_invalid' },
      { name: '全部 all_failed', statuses: ['all_failed', 'all_failed'], expected: 'all_failed' },
      { name: 'scope_invalid 与 ok 混合', statuses: ['scope_invalid', 'ok'], expected: 'partial_failed' },
      { name: 'scope_invalid 与 empty 混合', statuses: ['scope_invalid', 'empty'], expected: 'partial_failed' },
      { name: 'partial_failed 与 empty 混合', statuses: ['partial_failed', 'empty'], expected: 'partial_failed' },
      { name: '全部 empty', statuses: ['empty', 'empty'], expected: 'empty' },
    ];

    for (const item of cases) {
      const mockScoped = vi.fn().mockResolvedValue({
        ...baseOutput,
        overallStatus: item.expected,
        perKnowledgeBase: item.statuses.map((status, idx) => ({
          knowledgeBaseId: `kb-${idx}`,
          status,
          degradationReasons: [],
          relaxedInferredFilter: false,
          denseCandidateCount: 0,
          lexicalCandidateCount: 0,
          returnedChunkCount: 0,
          eligibleFaqs: [],
          skippedFaqs: [],
          durationMs: 1,
        })),
      });

      const record = await executeTurnRetrievalRetry(
        {
          userId: 'u-1',
          query: item.name,
          failedKnowledgeBaseIds: item.statuses.map((_, idx) => `kb-${idx}`),
          retryMode: 'failed_kbs',
        },
        { executeScopedRetrievalFn: mockScoped }
      );
      expect(record.result.overallStatus).toBe(item.expected);
    }
  });

  it('默认 prisma 查询（defaultFindKnowledgeBase/defaultFindDocument）必须选出 userId 以拦截跨用户原依据', async () => {
    const runId = `tr_def_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const ownerId = `${runId}_owner`;
    const otherId = `${runId}_other`;
    const kbId = `${runId}_kb`;
    const docId = `${runId}_doc`;
    try {
      await prisma.user.createMany({
        data: [
          {
            id: ownerId,
            username: ownerId,
            email: `${ownerId}@example.test`,
            passwordHash: 'hash_test',
            name: '归属用户',
          },
          {
            id: otherId,
            username: otherId,
            email: `${otherId}@example.test`,
            passwordHash: 'hash_test',
            name: '他方用户',
          },
        ],
      });
      await prisma.knowledgeBase.create({
        data: { id: kbId, userId: ownerId, name: '默认查询测试库', status: 'active' },
      });
      await prisma.document.create({
        data: {
          id: docId,
          userId: ownerId,
          knowledgeBaseId: kbId,
          name: '默认查询测试文档.md',
          storageKey: `test/${runId}/doc.md`,
          status: 'ready',
          version: 1,
          servingVersion: 1,
          servingChunkCount: 1,
          chunkCount: 1,
        },
      });

      const mockScoped = vi.fn().mockResolvedValue({
        overallStatus: 'empty',
        perKnowledgeBase: [
          {
            knowledgeBaseId: kbId,
            status: 'empty',
            degradationReasons: [],
            relaxedInferredFilter: false,
            denseCandidateCount: 0,
            lexicalCandidateCount: 0,
            returnedChunkCount: 0,
            eligibleFaqs: [],
            skippedFaqs: [],
            durationMs: 1,
          },
        ],
        perKnowledgeBaseResults: {},
        chunks: [],
        eligibleFaqs: [],
        skippedFaqs: [],
        hasCompetingFaqs: false,
      embeddingCalls: 1,
      });

      // 归属用户复验应通过（valid）
      const ownerRecord = await executeTurnRetrievalRetry(
        {
          userId: ownerId,
          query: '复验默认查询归属',
          failedKnowledgeBaseIds: [kbId],
          retryMode: 'failed_kbs',
          priorCitations: [{ knowledgeBaseId: kbId, documentId: docId, documentVersion: 1 }],
        },
        { executeScopedRetrievalFn: mockScoped }
      );
      expect(ownerRecord.priorEvidenceStatus).toBe('valid');

      // 跨用户复验必须被拦截为 invalidated
      const otherRecord = await executeTurnRetrievalRetry(
        {
          userId: otherId,
          query: '复验跨用户默认查询',
          failedKnowledgeBaseIds: [kbId],
          retryMode: 'failed_kbs',
          priorCitations: [{ knowledgeBaseId: kbId, documentId: docId, documentVersion: 1 }],
        },
        { executeScopedRetrievalFn: mockScoped }
      );
      expect(otherRecord.priorEvidenceStatus).toBe('invalidated');
    } finally {
      await prisma.document.deleteMany({ where: { id: docId } });
      await prisma.knowledgeBase.deleteMany({ where: { id: kbId } });
      await prisma.user.deleteMany({ where: { id: { in: [ownerId, otherId] } } });
    }
  });
});

describe('补查条件沿用原轮实际生效值与向量真实计数', () => {
  const mkBaseMock = (embeddingCalls: number) => ({
    overallStatus: 'ok' as const,
    perKnowledgeBase: [
      {
        knowledgeBaseId: 'kb-failed',
        status: 'ok' as const,
        degradationReasons: [],
        relaxedInferredFilter: false,
        denseCandidateCount: 0,
        lexicalCandidateCount: 0,
        returnedChunkCount: 0,
        eligibleFaqs: [],
        skippedFaqs: [],
        durationMs: 3,
      },
    ],
    perKnowledgeBaseResults: {},
    chunks: [],
    eligibleFaqs: [],
    skippedFaqs: [],
    hasCompetingFaqs: false,
    embeddingCalls,
  });

  it('传入 appliedFilters 时不从 query 文字重新正则提取年份，使用原轮实际生效过滤条件', async () => {
    const mockScoped = vi.fn().mockResolvedValue(mkBaseMock(1));
    await executeTurnRetrievalRetry(
      {
        userId: 'u-1',
        // query 里含 2026，但原轮用户已放宽年份限制（appliedFilters.explicitFilter 为空）
        query: '只查 2026 年的报销政策',
        failedKnowledgeBaseIds: ['kb-failed'],
        retryMode: 'chunks_only',
        appliedFilters: { explicitFilter: {}, inferredFilter: { dept: '财务' } },
      },
      {
        executeScopedRetrievalFn: mockScoped,
        findKnowledgeBase: async (id) => ({ id, userId: 'u-1', name: '库', status: 'active' }),
      }
    );
    expect(mockScoped).toHaveBeenCalledTimes(1);
    const callArg = mockScoped.mock.calls[0]?.[0] as { explicitFilter?: Record<string, unknown>; inferredFilter?: Record<string, unknown> };
    expect(callArg.explicitFilter).toBeUndefined();
    expect(callArg.inferredFilter).toEqual({ dept: '财务' });
  });

  it('未传 appliedFilters 时保持原有 query 年份解析行为（正反对照）', async () => {
    const mockScoped = vi.fn().mockResolvedValue(mkBaseMock(1));
    await executeTurnRetrievalRetry(
      {
        userId: 'u-1',
        query: '只查 2026 年的报销政策',
        failedKnowledgeBaseIds: ['kb-failed'],
        retryMode: 'chunks_only',
      },
      {
        executeScopedRetrievalFn: mockScoped,
        findKnowledgeBase: async (id) => ({ id, userId: 'u-1', name: '库', status: 'active' }),
      }
    );
    const callArg = mockScoped.mock.calls[0]?.[0] as { explicitFilter?: Record<string, unknown> };
    expect(callArg.explicitFilter).toEqual({ year: 2026 });
  });

  it('补查诊断 embeddingCalls 按任务实际返回求和；appliedFilters 非空对象原样透传', async () => {
    const mockScoped = vi
      .fn()
      .mockResolvedValueOnce(mkBaseMock(4))
      .mockResolvedValueOnce(mkBaseMock(3));
    const res = await executeTurnRetrievalRetry(
      {
        userId: 'u-1',
        query: '差旅政策',
        failedKnowledgeBaseIds: ['kb-1', 'kb-2'],
        documentTargets: [
          { knowledgeBaseId: 'kb-1', documentId: 'd1' },
          { knowledgeBaseId: 'kb-2', documentId: 'd2' },
        ],
        retryMode: 'failed_kbs',
        appliedFilters: { explicitFilter: { year: 2025 }, inferredFilter: {} },
      },
      {
        executeScopedRetrievalFn: mockScoped,
        findKnowledgeBase: async (id) => ({ id, userId: 'u-1', name: '库', status: 'active' }),
      }
    );
    expect(res.result.retrievalUsage?.embeddingCalls).toBe(7);
    expect(mockScoped).toHaveBeenCalledTimes(2);
    expect(mockScoped.mock.calls[0]?.[0]).toMatchObject({ explicitFilter: { year: 2025 }, includeFaqs: true });
  });
});

describe('appliedFilters 清洗空值边界', () => {
  it('null、undefined 与空白字符串被剔除，有效值保留，空 map 不生成过滤条件', async () => {
    const mockScoped = vi.fn().mockResolvedValue({
      overallStatus: 'ok', perKnowledgeBase: [], perKnowledgeBaseResults: {}, chunks: [],
      eligibleFaqs: [], skippedFaqs: [], hasCompetingFaqs: false, embeddingCalls: 0,
    });
    await executeTurnRetrievalRetry(
      {
        userId: 'u-1',
        query: '测试',
        failedKnowledgeBaseIds: ['kb-failed'],
        retryMode: 'chunks_only',
        appliedFilters: {
          explicitFilter: { a: null, b: undefined, c: '   ', year: 2025 },
          inferredFilter: {},
        },
      },
      {
        executeScopedRetrievalFn: mockScoped,
        findKnowledgeBase: async (id) => ({ id, userId: 'u-1', name: '库', status: 'active' }),
      }
    );
    const arg = mockScoped.mock.calls[0]?.[0] as { explicitFilter?: Record<string, unknown>; inferredFilter?: unknown };
    expect(arg.explicitFilter).toEqual({ year: 2025 });
    expect(arg.inferredFilter).toBeUndefined();
  });
});
