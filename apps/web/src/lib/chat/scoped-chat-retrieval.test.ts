import { describe, expect, it, vi } from 'vitest';
import type { ScopedConditionItem } from '@repo/shared';
import type { RetrievedChunk } from '@repo/shared';
import {
  buildTurnClaimGroundingSummary,
  canDeterministicallyVerifyFaqAgainstChunks,
  prependChatStreamEvents,
  resolveTurnConditions,
  resolveTurnScopeTargets,
  runOrdinaryChatScopedRetrieval,
} from './scoped-chat-retrieval';
import type { ScopedKnowledgeRetrievalOutput } from '@/lib/rag/scoped-retrieval-executor';

function createChunk(overrides: Partial<RetrievedChunk> = {}): RetrievedChunk {
  const documentId = overrides.documentId ?? 'doc-1';
  const documentVersion = overrides.documentVersion ?? 2;
  const content = overrides.content ?? '差旅住宿标准为每晚 500 元。';
  return {
    chunkId: overrides.chunkId ?? 'chunk-1',
    documentId,
    documentName: overrides.documentName ?? '差旅制度.md',
    documentVersion,
    content,
    contentSegmented: overrides.contentSegmented ?? content,
    score: overrides.score ?? 0.9,
    denseRank: overrides.denseRank ?? 1,
    lexicalRank: overrides.lexicalRank ?? 1,
    citationAnchor: overrides.citationAnchor ?? {
      knowledgeBaseId: 'kb-1',
      documentId,
      documentName: '差旅制度.md',
      documentVersion,
      pageNumber: 2,
      headingPath: '1. 住宿标准',
      chunkIndex: 0,
      snippet: '必须剥离的快照',
    },
  };
}

function createScopedOutput(
  overrides: Partial<ScopedKnowledgeRetrievalOutput> = {}
): ScopedKnowledgeRetrievalOutput {
  return {
    overallStatus: 'ok',
    perKnowledgeBase: [
      {
        knowledgeBaseId: 'kb-1',
        knowledgeBaseName: '财务制度库',
        status: 'ok',
        degradationReasons: [],
        relaxedInferredFilter: false,
        denseCandidateCount: 3,
        lexicalCandidateCount: 2,
        returnedChunkCount: 1,
        eligibleFaqs: [],
        skippedFaqs: [],
        durationMs: 42,
      },
    ],
    perKnowledgeBaseResults: {},
    embeddingCalls: 1,
    chunks: [createChunk()],
    eligibleFaqs: [],
    skippedFaqs: [],
    hasCompetingFaqs: false,
    ...overrides,
  };
}

describe('resolveTurnConditions', () => {
  it('合并明确条件与提问中的限定年份，且推断条件绝不覆盖同键明确条件', () => {
    const res = resolveTurnConditions({
      query: '只查 2026 年差旅标准',
      explicitConditions: [{ key: 'department', value: '研发部', source: 'ui_explicit' }],
      inferredConditions: [
        { key: 'year', value: 2024, source: 'system_inferred' },
        { key: 'region', value: '华东', source: 'system_inferred' },
      ],
    });

    expect(res.cannotComply).toBe(false);
    expect(res.explicitFilter).toEqual({ department: '研发部', year: 2026 });
    expect(res.inferredFilter).toEqual({ region: '华东' });
  });

  it('遇到不支持操作符、空值或含糊时间词时返回 cannotComply，绝不静默降级', () => {
    expect(
      resolveTurnConditions({
        query: '报销标准',
        explicitConditions: [
          {
            key: 'year',
            value: { $regex: '2026' } as unknown as ScopedConditionItem['value'],
            source: 'ui_explicit',
          },
        ],
      }).cannotComply
    ).toBe(true);

    expect(
      resolveTurnConditions({
        query: '报销标准',
        explicitConditions: [{ key: 'department', value: '   ', source: 'ui_explicit' }],
      }).cannotComply
    ).toBe(true);

    expect(
      resolveTurnConditions({
        query: '只查去年下半年的报销标准',
      }).cannotComply
    ).toBe(true);

    // 空数组、含空白项的数组、null 与 undefined 均返回 cannotComply 并给出对应中文提示
    expect(
      resolveTurnConditions({
        query: '报销标准',
        explicitConditions: [{ key: 'department', value: [], source: 'ui_explicit' }],
      }).cannotComplyNotice
    ).toContain('列表不能为空');

    expect(
      resolveTurnConditions({
        query: '报销标准',
        explicitConditions: [{ key: 'department', value: ['研发部', '   '], source: 'ui_explicit' }],
      }).cannotComplyNotice
    ).toContain('空字符串');

    expect(
      resolveTurnConditions({
        query: '报销标准',
        explicitConditions: [
          {
            key: 'department',
            value: null as unknown as ScopedConditionItem['value'],
            source: 'ui_explicit',
          },
        ],
      }).cannotComplyNotice
    ).toContain('值不能为空');

    expect(
      resolveTurnConditions({
        query: '报销标准',
        explicitConditions: [
          {
            key: 'department',
            value: undefined as unknown as ScopedConditionItem['value'],
            source: 'ui_explicit',
          },
        ],
      }).cannotComplyNotice
    ).toContain('值不能为空');
  });

  it('relaxedExplicitConditions=true 时仅放宽明确条件并生成中文说明', () => {
    const res = resolveTurnConditions({
      query: '只查 2026 年差旅标准',
      explicitConditions: [{ key: 'department', value: '研发部', source: 'ui_explicit' }],
      relaxedExplicitConditions: true,
    });

    expect(res.cannotComply).toBe(false);
    expect(res.explicitFilter).toBeUndefined();
    expect(res.relaxationNotices.length).toBeGreaterThan(0);
  });
});

describe('resolveTurnScopeTargets', () => {
  it('turnTarget 落在会话范围内时收窄；包含跨范围库时标为 turn_once 且保留会话原范围', () => {
    const narrowed = resolveTurnScopeTargets({
      effectiveScope: {
        mode: 'explicit',
        knowledgeBaseIds: ['kb-1', 'kb-2'],
        documentTargets: [{ knowledgeBaseId: 'kb-1', documentId: 'doc-1', documentVersion: 1 }],
      },
      turnTarget: { knowledgeBaseIds: ['kb-1'] },
    });
    expect(narrowed.knowledgeBaseIds).toEqual(['kb-1']);
    expect(narrowed.sourcesByKbId['kb-1']).toBe('explicit');
    expect(narrowed.documentTargets).toEqual([
      { knowledgeBaseId: 'kb-1', documentId: 'doc-1', documentVersion: 1 },
    ]);

    const cross = resolveTurnScopeTargets({
      effectiveScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
      turnTarget: { knowledgeBaseIds: ['kb-3'] },
    });
    expect(cross.knowledgeBaseIds).toEqual(['kb-1', 'kb-3']);
    expect(cross.sourcesByKbId['kb-1']).toBe('explicit');
    expect(cross.sourcesByKbId['kb-3']).toBe('turn_once');
  });
});

describe('canDeterministicallyVerifyFaqAgainstChunks', () => {
  const baseFaq = {
    faqId: 'faq-1',
    knowledgeBaseId: 'kb-1',
    question: '住宿标准是多少？',
    answer: '每晚 500 元',
    matchedQuestionText: '住宿标准是多少？',
    similarity: 0.96,
    isIndependent: false,
    sourceDocumentId: 'doc-1',
    sourceDocumentVersion: 2,
  };

  it('正文零切片时允许免生成直出并标明无文档正文佐证', () => {
    const verdict = canDeterministicallyVerifyFaqAgainstChunks(baseFaq, []);
    expect(verdict).toEqual({ ok: true, mode: 'no_doc_corroboration' });
  });

  it('同文档同版本且包含答案关键事实且无矛盾数值/否定词时允许直出', () => {
    const verdict = canDeterministicallyVerifyFaqAgainstChunks(baseFaq, [
      createChunk({ content: '差旅住宿标准为每晚 500 元。' }),
    ]);
    expect(verdict).toEqual({ ok: true, mode: 'corroborated' });
  });

  it('存在数值差异、否定词差异、跨文档或独立 FAQ 时保守交由模型', () => {
    expect(
      canDeterministicallyVerifyFaqAgainstChunks(baseFaq, [
        createChunk({ content: '差旅住宿标准为每晚 600 元。' }),
      ]).ok
    ).toBe(false);

    expect(
      canDeterministicallyVerifyFaqAgainstChunks(baseFaq, [
        createChunk({ content: '每晚 500 元不再适用。' }),
      ]).ok
    ).toBe(false);

    expect(
      canDeterministicallyVerifyFaqAgainstChunks(baseFaq, [
        createChunk({ documentId: 'doc-other', documentVersion: 2 }),
      ]).ok
    ).toBe(false);

    expect(
      canDeterministicallyVerifyFaqAgainstChunks(
        { ...baseFaq, isIndependent: true, sourceDocumentId: null, sourceDocumentVersion: null },
        [createChunk()]
      ).ok
    ).toBe(false);
  });
});

describe('runOrdinaryChatScopedRetrieval', () => {
  it('无法遵守明确筛选条件时返回 cannot_comply 且不调用检索引擎', async () => {
    const executeScoped = vi.fn();
    const res = await runOrdinaryChatScopedRetrieval(
      {
        userId: 'u1',
        query: '报销标准',
        messages: [{ role: 'user', content: '报销标准' }],
        effectiveScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
        explicitConditions: [
          {
            key: 'year',
            value: { $ne: 2020 } as unknown as ScopedConditionItem['value'],
            source: 'ui_explicit',
          },
        ],
      },
      { executeScopedRetrievalFn: executeScoped }
    );

    expect(res.kind).toBe('cannot_comply');
    expect(executeScoped).not.toHaveBeenCalled();
    expect(res.retrievalEvent.overallStatus).toBe('scope_invalid');
    expect(res.retrievalEvent.retrievalUsage?.generationBilled).toBe(false);
  });

  it('唯一高置信 FAQ 且零切片时免生成直出，递增一次 hitCount 且不挂文档角标', async () => {
    const incrementHit = vi.fn(async () => {});
    const res = await runOrdinaryChatScopedRetrieval(
      {
        userId: 'u1',
        query: '住宿标准是多少？',
        messages: [{ role: 'user', content: '住宿标准是多少？' }],
        effectiveScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
      },
      {
        executeScopedRetrievalFn: vi.fn(async () =>
          createScopedOutput({
            chunks: [],
            eligibleFaqs: [
              {
                faqId: 'faq-1',
                knowledgeBaseId: 'kb-1',
                question: '住宿标准是多少？',
                answer: '每晚 500 元。',
                matchedQuestionText: '住宿标准是多少？',
                similarity: 0.97,
                isIndependent: true,
              },
            ],
            perKnowledgeBase: [
              {
                knowledgeBaseId: 'kb-1',
                knowledgeBaseName: '财务制度库',
                status: 'ok',
                degradationReasons: [],
                relaxedInferredFilter: false,
                denseCandidateCount: 0,
                lexicalCandidateCount: 0,
                returnedChunkCount: 0,
                eligibleFaqs: [
                  {
                    faqId: 'faq-1',
                    knowledgeBaseId: 'kb-1',
                    question: '住宿标准是多少？',
                    answer: '每晚 500 元。',
                    matchedQuestionText: '住宿标准是多少？',
                    similarity: 0.97,
                    isIndependent: true,
                  },
                ],
                skippedFaqs: [],
                durationMs: 25,
              },
            ],
          })
        ),
        incrementFaqHitCountFn: incrementHit,
      }
    );

    expect(res.kind).toBe('short_circuit');
    if (res.kind !== 'short_circuit') return;
    expect(res.directText).toContain('本轮未找到文档正文佐证');
    expect(res.directText).not.toContain('[^1]');
    expect(res.retrievalEvent.faqVerificationStatus).toBe('no_doc_corroboration');
    expect(res.retrievalEvent.citations).toBeUndefined();
    expect(res.retrievalEvent.retrievalUsage?.generationBilled).toBe(false);
    expect(incrementHit).toHaveBeenCalledTimes(1);
    expect(incrementHit).toHaveBeenCalledWith('faq-1');
  });

  it('工单 18: 合格 FAQ + 正文通道失败且无其他库冲突切片时返回 faq_verification_incomplete', async () => {
    const incrementHit = vi.fn(async () => {});
    const res = await runOrdinaryChatScopedRetrieval(
      {
        userId: 'u1',
        query: '住宿标准是多少？',
        messages: [{ role: 'user', content: '住宿标准是多少？' }],
        effectiveScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
      },
      {
        executeScopedRetrievalFn: vi.fn(async () =>
          createScopedOutput({
            overallStatus: 'partial_failed',
            chunks: [],
            eligibleFaqs: [
              {
                faqId: 'faq-1',
                knowledgeBaseId: 'kb-1',
                question: '住宿标准是多少？',
                answer: '每晚 500 元。',
                matchedQuestionText: '住宿标准是多少？',
                similarity: 0.97,
                isIndependent: false,
                sourceDocumentId: 'doc-1',
                sourceDocumentVersion: 1,
              },
            ],
            perKnowledgeBase: [
              {
                knowledgeBaseId: 'kb-1',
                knowledgeBaseName: '财务制度库',
                status: 'partial_failed',
                errorReason: '正文数据库超时',
                chunkErrorReason: '正文数据库超时',
                degradationReasons: [],
                relaxedInferredFilter: false,
                denseCandidateCount: 0,
                lexicalCandidateCount: 0,
                returnedChunkCount: 0,
                eligibleFaqs: [
                  {
                    faqId: 'faq-1',
                    knowledgeBaseId: 'kb-1',
                    question: '住宿标准是多少？',
                    answer: '每晚 500 元。',
                    matchedQuestionText: '住宿标准是多少？',
                    similarity: 0.97,
                    isIndependent: false,
                    sourceDocumentId: 'doc-1',
                    sourceDocumentVersion: 1,
                  },
                ],
                skippedFaqs: [],
                durationMs: 25,
              },
            ],
          })
        ),
        incrementFaqHitCountFn: incrementHit,
      }
    );

    expect(res.kind).toBe('faq_verification_incomplete');
    if (res.kind !== 'faq_verification_incomplete') return;
    expect(res.directText).toContain('核验未完成');
    expect(res.directText).toContain('正文数据库超时');
    expect(res.directText).not.toContain('[^1]');
    expect(res.retrievalEvent.faqVerificationStatus).toBe('verification_incomplete');
    expect(res.retrievalEvent.faqVerificationReason).toContain('正文数据库超时');
    expect(res.retrievalEvent.turnDiagnosticsId).toBeTruthy();
    expect(res.retrievalEvent.recordedAt).toBeTruthy();
    expect(res.retrievalEvent.citations).toBeUndefined();
    expect(res.retrievalEvent.retrievalUsage?.generationBilled).toBe(false);
    expect(incrementHit).toHaveBeenCalledTimes(1);
    expect(incrementHit).toHaveBeenCalledWith('faq-1');
  });

  it('工单 18: A 库返回冲突正文且 B 库失败时，不得走 faq_verification_incomplete 掩盖矛盾', async () => {
    const incrementHit = vi.fn(async () => {});
    const res = await runOrdinaryChatScopedRetrieval(
      {
        userId: 'u1',
        query: '住宿标准是多少？',
        messages: [{ role: 'user', content: '住宿标准是多少？' }],
        effectiveScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1', 'kb-2'] },
      },
      {
        executeScopedRetrievalFn: vi.fn(async () =>
          createScopedOutput({
            overallStatus: 'partial_failed',
            chunks: [
              createChunk({
                chunkId: 'c-conflict',
                documentId: 'doc-1',
                documentName: '一线城市差旅细则',
                documentVersion: 2,
                content: '住宿标准为每晚 300 元。',
                citationAnchor: {
                  knowledgeBaseId: 'kb-1',
                  documentId: 'doc-1',
                  documentName: '一线城市差旅细则',
                  documentVersion: 2,
                  chunkIndex: 0,
                  pageNumber: 1,
                  headingPath: null,
                },
              }),
            ],
            eligibleFaqs: [
              {
                faqId: 'faq-1',
                knowledgeBaseId: 'kb-1',
                question: '住宿标准是多少？',
                answer: '每晚 500 元。',
                matchedQuestionText: '住宿标准是多少？',
                similarity: 0.97,
                isIndependent: false,
                sourceDocumentId: 'doc-1',
                sourceDocumentVersion: 1,
              },
            ],
            perKnowledgeBase: [
              {
                knowledgeBaseId: 'kb-1',
                knowledgeBaseName: '财务制度库',
                status: 'ok',
                degradationReasons: [],
                relaxedInferredFilter: false,
                denseCandidateCount: 1,
                lexicalCandidateCount: 0,
                returnedChunkCount: 1,
                eligibleFaqs: [
                  {
                    faqId: 'faq-1',
                    knowledgeBaseId: 'kb-1',
                    question: '住宿标准是多少？',
                    answer: '每晚 500 元。',
                    matchedQuestionText: '住宿标准是多少？',
                    similarity: 0.97,
                    isIndependent: false,
                    sourceDocumentId: 'doc-1',
                    sourceDocumentVersion: 1,
                  },
                ],
                skippedFaqs: [],
                durationMs: 20,
              },
              {
                knowledgeBaseId: 'kb-2',
                knowledgeBaseName: '人事制度库',
                status: 'all_failed',
                errorReason: 'B库连接超时',
                chunkErrorReason: 'B库连接超时',
                degradationReasons: [],
                relaxedInferredFilter: false,
                denseCandidateCount: 0,
                lexicalCandidateCount: 0,
                returnedChunkCount: 0,
                eligibleFaqs: [],
                skippedFaqs: [],
                durationMs: 30,
              },
            ],
          })
        ),
        incrementFaqHitCountFn: incrementHit,
      }
    );

    expect(res.kind).toBe('generate_with_evidence');
    expect(res.retrievalEvent.faqVerificationStatus).toBe('verification_incomplete');
    expect(res.retrievalEvent.conflictSummary?.status).toBe('unresolved');
    expect(incrementHit).not.toHaveBeenCalled();
  });

  it('工单 18: 全部库查询失败且无合格 FAQ 时返回 all_failed_notice 且绝不说查无资料', async () => {
    const res = await runOrdinaryChatScopedRetrieval(
      {
        userId: 'u1',
        query: '住宿标准是多少？',
        messages: [{ role: 'user', content: '住宿标准是多少？' }],
        effectiveScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
      },
      {
        executeScopedRetrievalFn: vi.fn(async () =>
          createScopedOutput({
            overallStatus: 'all_failed',
            chunks: [],
            eligibleFaqs: [],
            perKnowledgeBase: [
              {
                knowledgeBaseId: 'kb-1',
                knowledgeBaseName: '财务制度库',
                status: 'all_failed',
                errorReason: '检索服务不可用',
                chunkErrorReason: '检索服务不可用',
                faqErrorReason: 'FAQ 通道故障',
                degradationReasons: [],
                relaxedInferredFilter: false,
                denseCandidateCount: 0,
                lexicalCandidateCount: 0,
                returnedChunkCount: 0,
                eligibleFaqs: [],
                skippedFaqs: [],
                durationMs: 15,
              },
            ],
          })
        ),
      }
    );

    expect(res.kind).toBe('all_failed_notice');
    if (res.kind !== 'all_failed_notice') return;
    expect(res.directText).toContain('本次知识库查询全部失败');
    expect(res.directText).toContain('并非查无资料');
    expect(res.retrievalEvent.faqFailureReason).toContain('FAQ 通道故障');
    expect(res.retrievalEvent.retrievalUsage?.generationBilled).toBe(false);
    expect(res.retrievalEvent.citations).toBeUndefined();
  });

  it('同库多个 documentTargets 分别执行并无损合并执行事实，且剥离原文副本', async () => {
    const executeScoped = vi
      .fn()
      .mockResolvedValueOnce(
        createScopedOutput({
          chunks: [createChunk({ chunkId: 'c1', documentId: 'doc-1', content: '文档1内容' })],
          perKnowledgeBase: [
            {
              knowledgeBaseId: 'kb-1',
              knowledgeBaseName: '财务制度库',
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
        })
      )
      .mockResolvedValueOnce(
        createScopedOutput({
          overallStatus: 'all_failed',
          chunks: [],
          perKnowledgeBase: [
            {
              knowledgeBaseId: 'kb-1',
              knowledgeBaseName: '财务制度库',
              status: 'all_failed',
              errorReason: '文档2检索超时',
              degradationReasons: ['向量检索超时'],
              relaxedInferredFilter: false,
              denseCandidateCount: 0,
              lexicalCandidateCount: 0,
              returnedChunkCount: 0,
              eligibleFaqs: [],
              skippedFaqs: [],
              durationMs: 30,
            },
          ],
        })
      );

    const incrementHit = vi.fn(async () => {});
    const res = await runOrdinaryChatScopedRetrieval(
      {
        userId: 'u1',
        query: '比较两个文档',
        messages: [{ role: 'user', content: '比较两个文档' }],
        effectiveScope: {
          mode: 'explicit',
          knowledgeBaseIds: ['kb-1'],
          documentTargets: [
            { knowledgeBaseId: 'kb-1', documentId: 'doc-1', documentVersion: 2 },
            { knowledgeBaseId: 'kb-1', documentId: 'doc-2', documentVersion: 1 },
          ],
        },
      },
      { executeScopedRetrievalFn: executeScoped, incrementFaqHitCountFn: incrementHit }
    );

    expect(executeScoped).toHaveBeenCalledTimes(2);
    expect(res.kind).toBe('generate_with_evidence');
    expect(res.retrievalEvent.overallStatus).toBe('partial_failed');
    expect(res.retrievalEvent.perKnowledgeBase).toHaveLength(1);
    expect(res.retrievalEvent.perKnowledgeBase[0]?.status).toBe('partial_failed');
    expect(res.retrievalEvent.perKnowledgeBase[0]?.errorReason).toContain('文档2检索超时');
    expect(res.retrievalEvent.citations?.[1]).not.toHaveProperty('snippet');
    expect(res.retrievalEvent.perKnowledgeBase[0]).not.toHaveProperty('snippet');
    expect(incrementHit).not.toHaveBeenCalled();
    if (res.kind === 'generate_with_evidence') {
      expect(res.groundedMessages[0]?.role).toBe('system');
      expect(res.groundedMessages[0]?.content).toContain('文档1内容');
      expect(res.groundedMessages[0]?.content).toContain('部分检索失败');
    }
  });
});

describe('prependChatStreamEvents', () => {
  it('按顺序将前缀事件插入流首部', async () => {
    const encoder = new TextEncoder();
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"type":"text-delta","text":"正文"}\n\n'));
        controller.close();
      },
    });
    const combined = prependChatStreamEvents(source, [
      { type: 'scope_status', skipped: true, label: '本轮未检索' },
      {
        type: 'retrieval_result',
        scopeMode: 'skipped',
        requestedKnowledgeBaseIds: [],
        actualKnowledgeBases: [],
        overallStatus: 'not_queried',
        statusLabel: '本轮未检索',
        perKnowledgeBase: [],
      },
    ]);
    const text = await new Response(combined).text();
    const frames = text
      .split('\n\n')
      .filter((b) => b.trim().startsWith('data:'))
      .map((b) => JSON.parse(b.trim().slice(5).trimStart()) as { type: string });

    expect(frames.map((f) => f.type)).toEqual([
      'scope_status',
      'retrieval_result',
      'text-delta',
    ]);
  });
});

describe('buildTurnClaimGroundingSummary', () => {
  it('基于本轮可见证据映射零模型成本构建逐项核验摘要', () => {
    const summary = buildTurnClaimGroundingSummary({
      answerText: '差旅住宿标准为每晚 500 元 [^1]。',
      visibleEvidenceMap: {
        1: {
          citationIndex: 1,
          documentId: 'doc-1',
          documentName: '差旅制度.md',
          documentVersion: 2,
          content: '差旅住宿标准为每晚 500 元。',
        },
      },
      citations: {
        1: {
          knowledgeBaseId: 'kb-1',
          documentId: 'doc-1',
          documentName: '差旅制度.md',
          documentVersion: 2,
          pageNumber: 2,
          headingPath: '1. 住宿标准',
          chunkIndex: 0,
        },
      },
    });

    expect(summary.status).toBe('verified');
    expect(summary.supportedCitationRate).toBe(1);
    expect(summary.verifiedCitationIndices).toEqual([1]);
    expect(summary.unsupportedClaimCount).toBe(0);
  });

  it('明确条件不符或出现额外断言时保留缺口提示且不误判已核验', () => {
    const summary = buildTurnClaimGroundingSummary({
      answerText: '2026年差旅住宿标准为每晚 500 元 [^1]。',
      visibleEvidenceMap: {
        1: {
          citationIndex: 1,
          documentId: 'doc-1',
          documentVersion: 2,
          content: '2025年差旅住宿标准为每晚 500 元。',
        },
      },
      citations: {
        1: {
          knowledgeBaseId: 'kb-1',
          documentId: 'doc-1',
          documentName: '差旅制度.md',
          documentVersion: 2,
          pageNumber: 1,
          headingPath: '1. 住宿标准',
          chunkIndex: 0,
        },
      },
      explicitConditions: [{ key: 'year', value: 2026, source: 'ui_explicit' }],
    });

    expect(summary.status).toBe('unverified');
    expect(summary.hasHardError).toBe(true);
    expect(summary.failureReasons).toContain('condition_or_scope_mismatch');
  });
});

describe('首查检索用量按实际向量化调用次数累加', () => {
  it('不同任务返回各自真实 embeddingCalls 时，诊断用量求和而非填任务数', async () => {
    const fakeScoped = vi.fn(async (input: { query: string; knowledgeBaseIds: string[] }) => ({
      overallStatus: 'empty' as const,
      perKnowledgeBase: input.knowledgeBaseIds.map((kbId) => ({
        knowledgeBaseId: kbId,
        status: 'empty' as const,
        degradationReasons: [],
        explicitFilterApplied: undefined,
        inferredFilterApplied: undefined,
        relaxedInferredFilter: false,
        denseCandidateCount: 0,
        lexicalCandidateCount: 0,
        returnedChunkCount: 0,
        eligibleFaqs: [],
        skippedFaqs: [],
        durationMs: 5,
      })),
      perKnowledgeBaseResults: {},
      chunks: [],
      eligibleFaqs: [],
      skippedFaqs: [],
      hasCompetingFaqs: false,
      // 第 1 个任务做了 3 次向量调用，第 2 个任务做了 2 次（模拟 FAQ 共享向量归属差异）
      embeddingCalls: input.knowledgeBaseIds[0] === 'kb-a' ? 3 : 2,
    }));

    const res = await runOrdinaryChatScopedRetrieval(
      {
        userId: 'u1',
        query: '报销政策',
        messages: [{ role: 'user', content: '报销政策' }],
        effectiveScope: {
          mode: 'explicit',
          knowledgeBaseIds: ['kb-a', 'kb-b'],
          documentTargets: [
            { knowledgeBaseId: 'kb-a', documentId: 'doc-a' },
            { knowledgeBaseId: 'kb-b', documentId: 'doc-b' },
          ],
        },
      },
      { executeScopedRetrievalFn: fakeScoped as never }
    );

    expect(fakeScoped).toHaveBeenCalledTimes(2);
    expect(res.retrievalEvent.retrievalUsage?.embeddingCalls).toBe(5);
  });
});
