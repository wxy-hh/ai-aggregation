import { beforeEach, describe, expect, it, vi } from 'vitest';
import { registerKnowledgeSourceDependencies } from '@repo/db';
import { createChatHandler } from './chat-handler';
import { ChatCompletionLifecycle } from './completion/lifecycle';
import { createFakeQuotaSession } from '@/lib/billing/testing/fake-quota-session';
import { encodeSseEvent } from './sse';
import { createKnowledgeFaqMatchPolicy, type KnowledgeFaqPolicyDeps } from './faq-match-policy';
import {
  resetScopeConfirmationStore,
  type KnowledgeScopeGateDeps,
} from '@/lib/chat/knowledge-scope-gate';
import type { ChatContext, ChatProviderAdapter } from './types';
import type { ProviderName } from '@repo/providers';
import type { ScopedKnowledgeRetrievalOutput } from '@/lib/rag/scoped-retrieval-executor';

const { currentUserMock, rateLimiterMock, quotaSessionReserveMock } = vi.hoisted(() => ({
  currentUserMock: vi.fn(),
  rateLimiterMock: { check: vi.fn() },
  quotaSessionReserveMock: vi.fn(),
}));

vi.mock('@/lib/auth/get-current-user', () => ({
  getCurrentUser: currentUserMock,
}));

vi.mock('@repo/redis', () => ({
  getRateLimiter: () => rateLimiterMock,
}));

vi.mock('@/lib/billing/quota-session', () => ({
  QuotaSession: {
    reserve: quotaSessionReserveMock,
  },
}));

vi.mock('@repo/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@repo/db')>();
  return {
    ...actual,
    registerKnowledgeSourceDependencies: vi.fn(async () => {}),
  };
});

function postJson(body: Record<string, unknown>) {
  return new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function parseSseFrames(raw: string): Array<Record<string, unknown>> {
  return raw
    .split('\n\n')
    .map((block) => block.trim())
    .filter((block) => block.startsWith('data:'))
    .map((block) => JSON.parse(block.slice(5).trimStart()) as Record<string, unknown>);
}

function makeScopedOutput(
  overrides: Partial<ScopedKnowledgeRetrievalOutput> = {}
): ScopedKnowledgeRetrievalOutput {
  return {
    overallStatus: 'ok',
    perKnowledgeBase: [
      {
        knowledgeBaseId: 'kb-1',
        knowledgeBaseName: '报销制度库',
        status: 'ok',
        degradationReasons: [],
        relaxedInferredFilter: false,
        denseCandidateCount: 2,
        lexicalCandidateCount: 2,
        returnedChunkCount: 1,
        eligibleFaqs: [],
        skippedFaqs: [],
        durationMs: 30,
      },
    ],
    perKnowledgeBaseResults: {},
    embeddingCalls: 2,
    chunks: [
      {
        chunkId: 'chk-1',
        documentId: 'doc-1',
        documentName: '2026差旅规范.md',
        documentVersion: 2,
        content: '一线城市住宿上限为每晚 600 元。',
        contentSegmented: '一线城市 住宿 上限 600 元',
        score: 0.92,
        denseRank: 1,
        lexicalRank: 1,
        citationAnchor: {
          knowledgeBaseId: 'kb-1',
          documentId: 'doc-1',
          documentName: '2026差旅规范.md',
          documentVersion: 2,
          pageNumber: 3,
          headingPath: '2. 住宿',
          chunkIndex: 1,
          snippet: '必须剥离的快照',
        },
      },
    ],
    eligibleFaqs: [],
    skippedFaqs: [],
    hasCompetingFaqs: false,
    ...overrides,
  };
}

describe('chat-handler 工单 17：普通单聊三适配器按范围查证与费用边界', () => {
  let adapterStreamByProvider: Record<
    ProviderName,
    ReturnType<typeof vi.fn<(ctx: ChatContext) => Promise<ReadableStream<Uint8Array>>>>
  >;
  let fakeSession: ReturnType<typeof createFakeQuotaSession>;
  let scopeGateDeps: KnowledgeScopeGateDeps;
  let scopedRetrievalMock: ReturnType<typeof vi.fn>;
  let incrementHitMock: ReturnType<typeof vi.fn>;
  let faqPolicyDeps: KnowledgeFaqPolicyDeps;
  let handler: ReturnType<typeof createChatHandler>;

  beforeEach(() => {
    resetScopeConfirmationStore();
    vi.clearAllMocks();
    currentUserMock.mockResolvedValue({ id: 'test-user-id', role: 'user' });
    rateLimiterMock.check.mockResolvedValue({
      allowed: true,
      remaining: 60,
      reset: Date.now() + 60000,
    });
    fakeSession = createFakeQuotaSession({ outputLimit: 2048 });
    quotaSessionReserveMock.mockResolvedValue(fakeSession);
    scopeGateDeps = {
      listUserKnowledgeBases: vi.fn(async () => [
        { id: 'kb-1', name: '报销制度库', status: 'active' },
        { id: 'kb-2', name: '人事政策库', status: 'active' },
      ]),
      findKnowledgeBaseById: vi.fn(async (id: string) => {
        if (id === 'kb-1') {
          return { id: 'kb-1', userId: 'test-user-id', name: '报销制度库', status: 'active' };
        }
        if (id === 'kb-2') {
          return { id: 'kb-2', userId: 'test-user-id', name: '人事政策库', status: 'active' };
        }
        return null;
      }),
      findDocumentById: vi.fn(async () => null),
    };
    scopedRetrievalMock = vi.fn(async () => makeScopedOutput());
    incrementHitMock = vi.fn(async () => {});
    faqPolicyDeps = {
      findActiveKnowledgeBases: vi.fn(async () => [
        {
          id: 'kb-1',
          name: '报销制度库',
          updatedAt: new Date('2026-01-03T00:00:00.000Z'),
          status: 'active',
        },
      ]),
      validateKnowledgeBase: vi.fn(async () => true),
      embedQuery: vi.fn(async () => [1, 0]),
      findCandidates: vi.fn(async () => [
        {
          faqId: 'faq-1',
          knowledgeBaseId: 'kb-1',
          userId: 'test-user-id',
          question: '如何申请退款？',
          answer: '在订单中心提交退款申请。',
          matchedQuestionText: '如何申请退款？',
          similarity: 0.96,
          enabled: true,
          knowledgeBaseUpdatedAt: new Date('2026-01-03T00:00:00.000Z'),
        },
      ]),
      incrementHitCount: vi.fn(async () => {}),
      warn: vi.fn(),
    };

    const makeAdapterFn = (name: ProviderName) =>
      vi.fn(async (ctx: ChatContext) => {
        return new ReadableStream<Uint8Array>({
          async start(controller) {
            const text = `${name} 基于资料回答 [^1]`;
            controller.enqueue(encodeSseEvent({ type: 'text-delta', text }));
            const terminal = await ctx.onFinish({
              outcome: 'success',
              usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30, estimated: false },
              displayUsage: { inputTokens: 20, outputTokens: 10, totalTokens: 30, estimated: false },
              outputText: text,
            });
            controller.enqueue(encodeSseEvent(terminal));
            controller.close();
          },
        });
      });

    adapterStreamByProvider = {
      xunfei: makeAdapterFn('xunfei'),
      doubao: makeAdapterFn('doubao'),
      deepseek: makeAdapterFn('deepseek'),
    };

    handler = createChatHandler({
      getAdapter: (provider: ProviderName): ChatProviderAdapter => ({
        stream: (ctx) => adapterStreamByProvider[provider](ctx),
      }),
      faqMatchPolicy: createKnowledgeFaqMatchPolicy(faqPolicyDeps),
      scopeGateDeps,
      scopedRetrievalFn: scopedRetrievalMock as never,
      incrementFaqHitCountFn: incrementHitMock as never,
    });
  });

  it.each<ProviderName>(['xunfei', 'doubao', 'deepseek'])(
    '%s 在显式范围内保持当前模型、注入绑定证据并输出无原文副本的 retrieval_result',
    async (provider) => {
      const response = await handler(
        postJson({
          messages: [{ role: 'user', content: '一线城市住宿上限是多少？' }],
          provider,
          conversationId: `conv-${provider}`,
          knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
        })
      );

      const frames = parseSseFrames(await response.text());
      expect(response.status).toBe(200);
      expect(adapterStreamByProvider[provider]).toHaveBeenCalledTimes(1);
      const passedCtx = adapterStreamByProvider[provider].mock.calls[0]?.[0];
      expect(passedCtx?.provider).toBe(provider);
      expect(passedCtx?.messages[0]?.role).toBe('system');
      expect(passedCtx?.messages[0]?.content).toContain('一线城市住宿上限为每晚 600 元');
      // 配额预留消息必须同步包含显式范围证据提示块，覆盖真实注入上下文预算
      const reservedMessages = quotaSessionReserveMock.mock.calls[0]?.[0]?.messages as
        | Array<{ role: string; content: string }>
        | undefined;
      expect(reservedMessages?.[0]?.role).toBe('system');
      expect(reservedMessages?.[0]?.content).toContain('一线城市住宿上限为每晚 600 元');

      const retrievalFrame = frames.find((f) => f.type === 'retrieval_result');
      expect(retrievalFrame).toBeDefined();
      expect(retrievalFrame?.scopeMode).toBe('explicit');
      expect(retrievalFrame?.overallStatus).toBe('ok');
      expect(
        (retrievalFrame?.citations as Record<string, Record<string, unknown>>)?.['1']
      ).not.toHaveProperty('snippet');

      const endFrame = frames.find((f) => f.type === 'stream_end');
      expect(endFrame?.outcome).toBe('success');
      expect((endFrame?.retrievalUsage as Record<string, unknown>)?.generationBilled).toBe(true);
    }
  );

  it('自动范围命中 FAQ 时免生成直出，展示实际查询库名且 generationBilled=false', async () => {
    const response = await handler(
      postJson({
        messages: [{ role: 'user', content: '如何申请退款？' }],
        provider: 'xunfei',
      })
    );

    const frames = parseSseFrames(await response.text());
    expect(quotaSessionReserveMock).not.toHaveBeenCalled();
    expect(adapterStreamByProvider.xunfei).not.toHaveBeenCalled();
    const retrievalFrame = frames.find((f) => f.type === 'retrieval_result');
    expect(retrievalFrame?.scopeMode).toBe('auto');
    expect(retrievalFrame?.actualKnowledgeBases).toEqual([
      { id: 'kb-1', name: '报销制度库', source: 'auto_faq' },
    ]);
    expect((retrievalFrame?.retrievalUsage as Record<string, unknown>)?.generationBilled).toBe(
      false
    );
    expect(frames.some((f) => f.type === 'text-delta' && String(f.text).includes('官方标准口径答复'))).toBe(true);
    const endFrame = frames.find((f) => f.type === 'stream_end');
    expect(endFrame?.usage).toBeUndefined();
    expect((endFrame?.retrievalUsage as Record<string, unknown>)?.generationBilled).toBe(false);
  });

  it('显式范围零切片唯一高置信 FAQ 免生成直出，提示未找到正文佐证并递增 hitCount', async () => {
    scopedRetrievalMock.mockResolvedValueOnce(
      makeScopedOutput({
        chunks: [],
        eligibleFaqs: [
          {
            faqId: 'faq-exp-1',
            knowledgeBaseId: 'kb-1',
            question: '报销周期多久？',
            answer: '提交后 5 个工作日内到账。',
            matchedQuestionText: '报销周期多久？',
            similarity: 0.96,
            isIndependent: true,
          },
        ],
        perKnowledgeBase: [
          {
            knowledgeBaseId: 'kb-1',
            knowledgeBaseName: '报销制度库',
            status: 'ok',
            degradationReasons: [],
            relaxedInferredFilter: false,
            denseCandidateCount: 0,
            lexicalCandidateCount: 0,
            returnedChunkCount: 0,
            eligibleFaqs: [
              {
                faqId: 'faq-exp-1',
                knowledgeBaseId: 'kb-1',
                question: '报销周期多久？',
                answer: '提交后 5 个工作日内到账。',
                matchedQuestionText: '报销周期多久？',
                similarity: 0.96,
                isIndependent: true,
              },
            ],
            skippedFaqs: [],
            durationMs: 18,
          },
        ],
      })
    );

    const response = await handler(
      postJson({
        messages: [{ role: 'user', content: '报销周期多久？' }],
        provider: 'deepseek',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
      })
    );

    const frames = parseSseFrames(await response.text());
    expect(quotaSessionReserveMock).not.toHaveBeenCalled();
    expect(adapterStreamByProvider.deepseek).not.toHaveBeenCalled();
    expect(incrementHitMock).toHaveBeenCalledWith('faq-exp-1');
    const textDelta = frames.find((f) => f.type === 'text-delta');
    expect(String(textDelta?.text)).toContain('本轮未找到文档正文佐证');
    expect(String(textDelta?.text)).not.toContain('[^1]');
  });

  it('跳过一轮先发 scope_status 再发 retrieval_result(not_queried)，下轮恢复正常检索', async () => {
    const skippedResp = await handler(
      postJson({
        messages: [{ role: 'user', content: '一线城市住宿上限是多少？' }],
        provider: 'xunfei',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
        skipKnowledgeRetrieval: true,
      })
    );
    const skippedFrames = parseSseFrames(await skippedResp.text());
    expect(skippedFrames[0]).toEqual({
      type: 'scope_status',
      skipped: true,
      label: '本轮未检索',
    });
    expect(skippedFrames[1]).toMatchObject({
      type: 'retrieval_result',
      scopeMode: 'skipped',
      overallStatus: 'not_queried',
    });
    expect(scopedRetrievalMock).not.toHaveBeenCalled();

    // 下一轮不带 skipKnowledgeRetrieval 即恢复检索
    const nextResp = await handler(
      postJson({
        messages: [{ role: 'user', content: '一线城市住宿上限是多少？' }],
        provider: 'xunfei',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
      })
    );
    const nextFrames = parseSseFrames(await nextResp.text());
    expect(scopedRetrievalMock).toHaveBeenCalledTimes(1);
    expect(nextFrames.find((f) => f.type === 'retrieval_result')?.overallStatus).toBe('ok');
  });

  it('无法遵守明确限制（空值返回 scope_invalid，非法操作符 $regex 返回 400）且均不预留额度不扩搜', async () => {
    const emptyResp = await handler(
      postJson({
        messages: [{ role: 'user', content: '查一下标准' }],
        provider: 'xunfei',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
        explicitConditions: [{ key: 'department', value: '   ', source: 'ui_explicit' }],
      })
    );

    const frames = parseSseFrames(await emptyResp.text());
    expect(emptyResp.status).toBe(200);
    expect(quotaSessionReserveMock).not.toHaveBeenCalled();
    expect(scopedRetrievalMock).not.toHaveBeenCalled();
    const retrievalFrame = frames.find((f) => f.type === 'retrieval_result');
    expect(retrievalFrame?.overallStatus).toBe('scope_invalid');
    expect(String(retrievalFrame?.cannotComplyNotice)).toContain('无法遵守');

    const regexResp = await handler(
      postJson({
        messages: [{ role: 'user', content: '查一下标准' }],
        provider: 'xunfei',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
        explicitConditions: [{ key: 'department', value: { $regex: '^研发' }, source: 'ui_explicit' }],
      })
    );
    expect(regexResp.status).toBe(400);
    expect(quotaSessionReserveMock).not.toHaveBeenCalled();
    expect(scopedRetrievalMock).not.toHaveBeenCalled();
  });

  it('部分库失败时 retrieval_result=partial_failed 且 stream_end.evidenceGap.partial=true，与回答完成态分离', async () => {
    scopedRetrievalMock.mockResolvedValueOnce(
      makeScopedOutput({
        overallStatus: 'partial_failed',
        perKnowledgeBase: [
          {
            knowledgeBaseId: 'kb-1',
            knowledgeBaseName: '报销制度库',
            status: 'ok',
            degradationReasons: [],
            relaxedInferredFilter: false,
            denseCandidateCount: 2,
            lexicalCandidateCount: 1,
            returnedChunkCount: 1,
            eligibleFaqs: [],
            skippedFaqs: [],
            durationMs: 25,
          },
          {
            knowledgeBaseId: 'kb-2',
            knowledgeBaseName: '人事政策库',
            status: 'all_failed',
            errorReason: '检索超时',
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
    );

    const response = await handler(
      postJson({
        messages: [{ role: 'user', content: '差旅与请假规则' }],
        provider: 'doubao',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1', 'kb-2'] },
      })
    );

    const frames = parseSseFrames(await response.text());
    const retrievalFrame = frames.find((f) => f.type === 'retrieval_result');
    expect(retrievalFrame?.overallStatus).toBe('partial_failed');
    const endFrame = frames.find((f) => f.type === 'stream_end');
    expect(endFrame?.outcome).toBe('success');
    expect((endFrame?.evidenceGap as Record<string, unknown>)?.partial).toBe(true);
    expect(String((endFrame?.evidenceGap as Record<string, unknown>)?.missingSummary)).toContain(
      '人事政策库'
    );
  });

  it('工单 18: genericAdviceMode=true 时跳过全部检索且标记通用建议，不修改会话范围也不预留免除生成费', async () => {
    const response = await handler(
      postJson({
        messages: [{ role: 'user', content: '报销通常怎么走流程？' }],
        provider: 'xunfei',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
        genericAdviceMode: true,
      })
    );

    const frames = parseSseFrames(await response.text());
    expect(scopedRetrievalMock).not.toHaveBeenCalled();
    expect(faqPolicyDeps.embedQuery).not.toHaveBeenCalled();
    expect(faqPolicyDeps.findCandidates).not.toHaveBeenCalled();
    const retrievalFrame = frames.find((f) => f.type === 'retrieval_result');
    expect(retrievalFrame?.scopeMode).toBe('skipped');
    expect(retrievalFrame?.overallStatus).toBe('not_queried');
    expect(retrievalFrame?.genericAdviceOnly).toBe(true);
    expect(retrievalFrame?.statusLabel).toBe('通用建议（未引用私有知识库）');
    expect(retrievalFrame?.citations).toBeUndefined();
    expect(quotaSessionReserveMock).toHaveBeenCalledTimes(1);
  });

  it('工单 18: 显式范围全库失败时直接下发 all_failed_notice 且免生成费', async () => {
    scopedRetrievalMock.mockResolvedValueOnce(
      makeScopedOutput({
        overallStatus: 'all_failed',
        chunks: [],
        eligibleFaqs: [],
        perKnowledgeBase: [
          {
            knowledgeBaseId: 'kb-1',
            knowledgeBaseName: '报销制度库',
            status: 'all_failed',
            errorReason: '连接超时',
            chunkErrorReason: '连接超时',
            degradationReasons: [],
            relaxedInferredFilter: false,
            denseCandidateCount: 0,
            lexicalCandidateCount: 0,
            returnedChunkCount: 0,
            eligibleFaqs: [],
            skippedFaqs: [],
            durationMs: 25,
          },
        ],
      })
    );

    const response = await handler(
      postJson({
        messages: [{ role: 'user', content: '报销周期多久？' }],
        provider: 'xunfei',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
      })
    );

    const frames = parseSseFrames(await response.text());
    expect(quotaSessionReserveMock).not.toHaveBeenCalled();
    expect(adapterStreamByProvider.xunfei).not.toHaveBeenCalled();
    const textDelta = frames.find((f) => f.type === 'text-delta');
    expect(String(textDelta?.text)).toContain('本次知识库查询全部失败');
    expect(String(textDelta?.text)).toContain('并非查无资料');
  });

  it('工单 18: 显式范围合格 FAQ 但正文通道失败时下发 faq_verification_incomplete 且免生成费', async () => {
    scopedRetrievalMock.mockResolvedValueOnce(
      makeScopedOutput({
        overallStatus: 'partial_failed',
        chunks: [],
        eligibleFaqs: [
          {
            faqId: 'faq-inc-1',
            knowledgeBaseId: 'kb-1',
            question: '报销周期多久？',
            answer: '5 个工作日内到账。',
            matchedQuestionText: '报销周期多久？',
            similarity: 0.96,
            isIndependent: false,
            sourceDocumentId: 'doc-1',
            sourceDocumentVersion: 1,
          },
        ],
        perKnowledgeBase: [
          {
            knowledgeBaseId: 'kb-1',
            knowledgeBaseName: '报销制度库',
            status: 'partial_failed',
            errorReason: '正文超时',
            chunkErrorReason: '正文超时',
            degradationReasons: [],
            relaxedInferredFilter: false,
            denseCandidateCount: 0,
            lexicalCandidateCount: 0,
            returnedChunkCount: 0,
            eligibleFaqs: [
              {
                faqId: 'faq-inc-1',
                knowledgeBaseId: 'kb-1',
                question: '报销周期多久？',
                answer: '5 个工作日内到账。',
                matchedQuestionText: '报销周期多久？',
                similarity: 0.96,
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
    );

    const response = await handler(
      postJson({
        messages: [{ role: 'user', content: '报销周期多久？' }],
        provider: 'deepseek',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
      })
    );

    const frames = parseSseFrames(await response.text());
    expect(quotaSessionReserveMock).not.toHaveBeenCalled();
    expect(incrementHitMock).toHaveBeenCalledWith('faq-inc-1');
    const retrievalFrame = frames.find((f) => f.type === 'retrieval_result');
    expect(retrievalFrame?.faqVerificationStatus).toBe('verification_incomplete');
    expect(String(frames.find((f) => f.type === 'text-delta')?.text)).toContain('核验未完成');
  });

  it('F3: 自动范围竞争 FAQ 冲突签发 kb_grounded、登记全部冲突来源依赖并隔离长期记忆', async () => {
    const completeSpy = vi.spyOn(ChatCompletionLifecycle.prototype, 'complete');
    try {
      faqPolicyDeps.findActiveKnowledgeBases = vi.fn(async () => [
        {
          id: 'kb-1',
          name: '报销制度库',
          updatedAt: new Date('2026-01-03T00:00:00.000Z'),
          status: 'active',
        },
        {
          id: 'kb-2',
          name: '人事政策库',
          updatedAt: new Date('2026-01-02T00:00:00.000Z'),
          status: 'active',
        },
      ]);
      faqPolicyDeps.findCandidates = vi.fn(async () => [
        {
          faqId: 'faq-c1',
          knowledgeBaseId: 'kb-1',
          userId: 'test-user-id',
          question: '远程补贴多少？',
          answer: '每月 300 元。',
          matchedQuestionText: '远程补贴多少？',
          similarity: 0.96,
          enabled: true,
          knowledgeBaseUpdatedAt: new Date('2026-01-03T00:00:00.000Z'),
        },
        {
          faqId: 'faq-c2',
          knowledgeBaseId: 'kb-2',
          userId: 'test-user-id',
          question: '远程补贴标准？',
          answer: '每月 500 元。',
          matchedQuestionText: '远程补贴标准？',
          similarity: 0.94,
          enabled: true,
          knowledgeBaseUpdatedAt: new Date('2026-01-02T00:00:00.000Z'),
        },
      ]);

      const response = await handler(
        postJson({
          messages: [{ role: 'user', content: '远程补贴多少？' }],
          provider: 'xunfei',
          conversationId: 'conv-competing-faq',
        })
      );
      const frames = parseSseFrames(await response.text());

      expect(response.status).toBe(200);
      expect(adapterStreamByProvider.xunfei).toHaveBeenCalledTimes(1);
      const passedSystemContent = String(
        adapterStreamByProvider.xunfei.mock.calls[0]?.[0]?.messages[0]?.content ?? ''
      );
      expect(passedSystemContent).toContain('【自动范围检测到冲突的标准问答候选】');
      expect(passedSystemContent).toContain('每月 300 元。');
      expect(passedSystemContent).toContain('每月 500 元。');
      // 配额预留消息必须同步包含自动范围冲突 FAQ 提示块
      const reservedMessages = quotaSessionReserveMock.mock.calls[0]?.[0]?.messages as
        | Array<{ role: string; content: string }>
        | undefined;
      expect(reservedMessages?.[0]?.role).toBe('system');
      expect(reservedMessages?.[0]?.content).toContain('【自动范围检测到冲突的标准问答候选】');
      expect(reservedMessages?.[0]?.content).toContain('每月 300 元。');
      expect(reservedMessages?.[0]?.content).toContain('每月 500 元。');

      const endFrame = frames.find((f) => f.type === 'stream_end');
      const sourceProof = endFrame?.sourceProof as Record<string, unknown> | undefined;
      expect(sourceProof?.mode).toBe('kb_grounded');
      expect(sourceProof?.faqIds).toEqual(['faq-c1', 'faq-c2']);

      expect(vi.mocked(registerKnowledgeSourceDependencies)).toHaveBeenCalledTimes(1);
      const registeredDeps = vi.mocked(registerKnowledgeSourceDependencies).mock.calls[0]?.[0];
      expect(registeredDeps).toEqual([
        expect.objectContaining({
          userId: 'test-user-id',
          consumerType: 'chat_message',
          sourceKnowledgeBaseId: 'kb-1',
          sourceFaqId: 'faq-c1',
        }),
        expect.objectContaining({
          userId: 'test-user-id',
          consumerType: 'chat_message',
          sourceKnowledgeBaseId: 'kb-2',
          sourceFaqId: 'faq-c2',
        }),
      ]);

      expect(completeSpy).toHaveBeenCalledTimes(1);
      const enrichedFact = completeSpy.mock.calls[0]?.[1];
      expect(enrichedFact?.memoryEligibility?.usedPrivateKnowledge).toBe(true);
      expect(enrichedFact?.memoryEligibility?.usedFaq).toBe(true);
    } finally {
      completeSpy.mockRestore();
    }
  });

  it('F3 对照: 无私有知识库命中的普通单聊签发 no_kb 且不标记私库/FAQ 记忆隔离', async () => {
    const completeSpy = vi.spyOn(ChatCompletionLifecycle.prototype, 'complete');
    try {
      faqPolicyDeps.findCandidates = vi.fn(async () => []);

      const response = await handler(
        postJson({
          messages: [{ role: 'user', content: '你好，请做个自我介绍' }],
          provider: 'xunfei',
          conversationId: 'conv-no-kb',
        })
      );
      const frames = parseSseFrames(await response.text());

      expect(response.status).toBe(200);
      const endFrame = frames.find((f) => f.type === 'stream_end');
      const sourceProof = endFrame?.sourceProof as Record<string, unknown> | undefined;
      expect(sourceProof?.mode).toBe('no_kb');
      expect(vi.mocked(registerKnowledgeSourceDependencies)).not.toHaveBeenCalled();

      expect(completeSpy).toHaveBeenCalledTimes(1);
      const enrichedFact = completeSpy.mock.calls[0]?.[1];
      expect(enrichedFact?.memoryEligibility?.usedPrivateKnowledge).toBeUndefined();
      expect(enrichedFact?.memoryEligibility?.usedFaq).toBeUndefined();
    } finally {
      completeSpy.mockRestore();
    }
  });
describe('FAQ-only 自动短路分支向量调用按实际计数（US-5）', () => {
  it('未选库普通单聊命中 FAQ 时检索 usage.embeddingCalls 等于 FAQ 策略真实向量调用次数', async () => {
    let embedCount = 0;
    const policy = createKnowledgeFaqMatchPolicy({
      ...faqPolicyDeps,
      embedQuery: vi.fn(async () => {
        embedCount += 1;
        return [1, 0];
      }),
    });
    const h = createChatHandler({
      getAdapter: (provider: ProviderName): ChatProviderAdapter => ({
        stream: adapterStreamByProvider[provider],
      }),
      faqMatchPolicy: policy,
      scopeGateDeps,
      scopedRetrievalFn: scopedRetrievalMock as never,
      incrementFaqHitCountFn: incrementHitMock as never,
    });

    const response = await h(
      postJson({
        messages: [{ role: 'user', content: '如何申请退款？' }],
        provider: 'xunfei',
        conversationId: 'conv-faq-only-count',
      })
    );
    const frames = parseSseFrames(await response.text());
    expect(response.status).toBe(200);
    const ev = frames.find((f) => f.type === 'retrieval_result') as
      | { retrievalUsage?: { embeddingCalls?: number } }
      | undefined;
    expect(ev?.retrievalUsage?.embeddingCalls).toBe(1);
    expect(embedCount).toBe(1);
  });
});

  it('注入的自定义 FAQ 策略未触发 onEmbedQuery hook 时，FAQ-only 分支 embeddingCalls 如实为 0（不硬编码为 1）', async () => {
    const customPolicy = {
      match: vi.fn(async () => ({
        kind: 'no-match' as const,
        reason: 'no-eligible-faq' as const,
        queriedKnowledgeBases: [{ id: 'kb-1', name: '库1' }],
        eligibleFaqs: [],
        skippedFaqs: [],
        durationMs: 5,
      })),
    };
    const h = createChatHandler({
      getAdapter: (provider: ProviderName): ChatProviderAdapter => ({
        stream: adapterStreamByProvider[provider],
      }),
      faqMatchPolicy: customPolicy as never,
      scopeGateDeps,
      scopedRetrievalFn: scopedRetrievalMock as never,
      incrementFaqHitCountFn: incrementHitMock as never,
    });
    const response = await h(
      postJson({
        messages: [{ role: 'user', content: '如何申请退款？' }],
        provider: 'xunfei',
        conversationId: 'conv-faq-zero-embed',
      })
    );
    const frames = parseSseFrames(await response.text());
    const ev = frames.find((f) => f.type === 'retrieval_result') as
      | { retrievalUsage?: { embeddingCalls?: number } }
      | undefined;
    expect(customPolicy.match).toHaveBeenCalled();
    expect(ev?.retrievalUsage?.embeddingCalls).toBe(0);
  });
});
