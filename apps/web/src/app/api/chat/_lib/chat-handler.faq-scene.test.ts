import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createChatHandler } from './chat-handler';
import { createFakeQuotaSession } from '@/lib/billing/testing/fake-quota-session';
import { encodeSseEvent } from './sse';
import { createKnowledgeFaqMatchPolicy } from './faq-match-policy';
import type { ChatContext, ChatProviderAdapter } from './types';
import type { ProviderName } from '@repo/providers';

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

async function readSseText(response: Response): Promise<string> {
  return response.text();
}

function postJson(body: Record<string, unknown>) {
  return new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/**
 * 以替身依赖构造真实的 KnowledgeFaq 匹配政策实例：
 * 路由集成测试跑的是真实资格与阈值裁决，只隔离向量化与数据库查询。
 */
function createPolicyHarness(similarity = 0.95) {
  const deps = {
    findActiveKnowledgeBases: vi.fn(async () => [
      { id: 'kb-1', updatedAt: new Date('2026-01-03T00:00:00.000Z'), status: 'active' as const },
    ]),
    validateKnowledgeBase: vi.fn(async () => true),
    embedQuery: vi.fn(async () => [1, 0]),
    findCandidates: vi.fn(async () => [
      {
        faqId: 'faq-1',
        knowledgeBaseId: 'kb-1',
        userId: 'test-user-id',
        question: '如何申请退款？',
        answer: '在订单中心申请退款即可。',
        matchedQuestionText: '如何申请退款？',
        similarity,
        enabled: true,
        knowledgeBaseUpdatedAt: new Date('2026-01-03T00:00:00.000Z'),
      },
    ]),
    incrementHitCount: vi.fn(async () => {}),
    warn: vi.fn(),
  };
  return { policy: createKnowledgeFaqMatchPolicy(deps), deps };
}

describe('TC05/TC06 聊天场景边界：短路资格与旧预留请求', () => {
  let mockAdapterStream: ReturnType<typeof vi.fn<(ctx: ChatContext) => Promise<ReadableStream<Uint8Array>>>>;
  let handler: ReturnType<typeof createChatHandler>;
  let fakeSession: ReturnType<typeof createFakeQuotaSession>;
  let policyHarness: ReturnType<typeof createPolicyHarness>;

  beforeEach(() => {
    vi.clearAllMocks();
    currentUserMock.mockResolvedValue({ id: 'test-user-id', role: 'user' });
    rateLimiterMock.check.mockResolvedValue({ allowed: true, remaining: 60, reset: Date.now() + 60000 });
    fakeSession = createFakeQuotaSession({ outputLimit: 2048 });
    quotaSessionReserveMock.mockResolvedValue(fakeSession);
    policyHarness = createPolicyHarness();
    mockAdapterStream = vi.fn(async (ctx: ChatContext) => {
      return new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(encodeSseEvent({ type: 'text-delta', text: '对比模型回答' }));
          const terminal = await ctx.onFinish({
            outcome: 'success',
            usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, estimated: false },
            outputText: '对比模型回答',
          });
          controller.enqueue(encodeSseEvent(terminal));
          controller.close();
        },
      });
    });
    const adapter: ChatProviderAdapter = { stream: (ctx) => mockAdapterStream(ctx) };
    handler = createChatHandler({
      getAdapter: (_provider: ProviderName) => adapter,
      faqMatchPolicy: policyHarness.policy,
    });
  });

  it('TC01-4: chatScene=compare 不直出并正常调用适配器与配额终态', async () => {
    const response = await handler(
      postJson({
        messages: [{ role: 'user', content: '如何申请退款？' }],
        provider: 'xunfei',
        chatScene: 'compare',
      })
    );

    const text = await readSseText(response);
    expect(text).not.toContain('官方标准口径答复');
    expect(text).toContain('对比模型回答');
    expect(mockAdapterStream).toHaveBeenCalledTimes(1);
    expect(quotaSessionReserveMock).toHaveBeenCalledTimes(1);
    expect(fakeSession.finalize).toHaveBeenCalledTimes(1);

    // 正反双态自证（TC05-5 冻结断言要求）：同一请求改回单聊后即直出，
    // 且短路路径不产生配额预留。
    vi.clearAllMocks();
    fakeSession = createFakeQuotaSession({ outputLimit: 2048 });
    quotaSessionReserveMock.mockResolvedValue(fakeSession);

    const singleResponse = await handler(
      postJson({
        messages: [{ role: 'user', content: '如何申请退款？' }],
        provider: 'xunfei',
        chatScene: 'single',
      })
    );

    const singleText = await readSseText(singleResponse);
    expect(singleText).toContain('官方标准口径答复');
    expect(mockAdapterStream).not.toHaveBeenCalled();
    expect(quotaSessionReserveMock).not.toHaveBeenCalled();
  });

  it('TC01-5: 旧客户端携带 reservationId 且缺 chatScene 时不直出', async () => {
    const response = await handler(
      postJson({
        messages: [{ role: 'user', content: '如何申请退款？' }],
        provider: 'xunfei',
        requestId: 'req-compare-1',
        reservationId: 'res-compare-1',
      })
    );

    const text = await readSseText(response);
    expect(text).not.toContain('官方标准口径答复');
    expect(mockAdapterStream).toHaveBeenCalledTimes(1);
    expect(fakeSession.finalize).toHaveBeenCalledTimes(1);
  });

  it('TC01-6: 非法 chatScene 返回 HTTP 400', async () => {
    const response = await handler(
      postJson({
        messages: [{ role: 'user', content: '如何申请退款？' }],
        provider: 'xunfei',
        chatScene: 'compare-typo',
      })
    );

    expect(response.status).toBe(400);
    expect(quotaSessionReserveMock).not.toHaveBeenCalled();
  });

  it('TC03-1: 当前问题携带附件时不直出并继续适配器链路', async () => {
    const response = await handler(
      postJson({
        messages: [
          {
            role: 'user',
            content: '如何申请退款？',
            attachments: [{ type: 'image', imageUrl: 'data:image/png;base64,AAA' }],
          },
        ],
        provider: 'xunfei',
      })
    );

    const text = await readSseText(response);
    expect(text).not.toContain('官方标准口径答复');
    expect(mockAdapterStream).toHaveBeenCalledTimes(1);
  });

  it('TC03-2: 会话已有历史时当前问题仍可 FAQ 直出', async () => {
    const response = await handler(
      postJson({
        messages: [
          { role: 'user', content: '我想咨询售后' },
          { role: 'assistant', content: '请描述你的问题' },
          { role: 'user', content: '如何申请退款？' },
        ],
        provider: 'xunfei',
      })
    );

    const text = await readSseText(response);
    expect(text).toContain('官方标准口径答复');
    expect(mockAdapterStream).not.toHaveBeenCalled();
  });

  it('TC03-2b: 历史消息含附件、当前问题无附件时仍可 FAQ 直出', async () => {
    const response = await handler(
      postJson({
        messages: [
          {
            role: 'user',
            content: '看图',
            attachments: [{ type: 'image', imageUrl: 'data:image/png;base64,AAA' }],
          },
          { role: 'assistant', content: '收到图片' },
          { role: 'user', content: '如何申请退款？' },
        ],
        provider: 'xunfei',
      })
    );

    const text = await readSseText(response);
    expect(text).toContain('官方标准口径答复');
  });

  it('TC03-3: 普通聊天相似度未达直出阈值时不直出并继续模型链路', async () => {
    policyHarness = createPolicyHarness(0.9);
    handler = createChatHandler({
      getAdapter: (_provider: ProviderName) => ({
        stream: (ctx: ChatContext) => mockAdapterStream(ctx),
      }),
      faqMatchPolicy: policyHarness.policy,
    });

    const response = await handler(
      postJson({
        messages: [{ role: 'user', content: '我想退掉昨天买的商品' }],
        provider: 'xunfei',
      })
    );

    const text = await readSseText(response);
    expect(text).not.toContain('官方标准口径答复');
    expect(text).toContain('对比模型回答');
    expect(mockAdapterStream).toHaveBeenCalledTimes(1);
    // 未达阈值走模型链路时，配额必须正常结算（TC05-4 冻结断言要求）
    expect(fakeSession.finalize).toHaveBeenCalledTimes(1);
    expect(quotaSessionReserveMock).toHaveBeenCalledTimes(1);
  });

  it('TC03-4: 普通聊天问题超过 500 字符不直出并继续模型链路', async () => {
    const response = await handler(
      postJson({
        messages: [{ role: 'user', content: '退款'.repeat(251) }],
        provider: 'xunfei',
      })
    );

    const text = await readSseText(response);
    expect(text).not.toContain('官方标准口径答复');
    expect(mockAdapterStream).toHaveBeenCalledTimes(1);
  });

  it('TC03-4b: FAQ 未命中时响应不出现官方标准口径标识', async () => {
    policyHarness = createPolicyHarness(0.5);
    handler = createChatHandler({
      getAdapter: (_provider: ProviderName) => ({
        stream: (ctx: ChatContext) => mockAdapterStream(ctx),
      }),
      faqMatchPolicy: policyHarness.policy,
    });

    const response = await handler(
      postJson({
        messages: [{ role: 'user', content: '如何申请退款？' }],
        provider: 'xunfei',
      })
    );

    const text = await readSseText(response);
    expect(text).not.toContain('官方标准口径答复');
    expect(mockAdapterStream).toHaveBeenCalledTimes(1);
  });

  it('TC03-5: FAQ 政策异常时降级为无 FAQ 并继续模型链路', async () => {
    const failingPolicy = {
      match: vi.fn(async () => {
        throw new Error('policy down');
      }),
    };
    handler = createChatHandler({
      getAdapter: (_provider: ProviderName) => ({
        stream: (ctx: ChatContext) => mockAdapterStream(ctx),
      }),
      faqMatchPolicy: failingPolicy,
    });

    const response = await handler(
      postJson({
        messages: [{ role: 'user', content: '如何申请退款？' }],
        provider: 'xunfei',
      })
    );

    // 政策 module 自身保证 match() 不 reject；此处替身抛错模拟契约违例，
    // 路由必须仍能进入模型链路而不中断请求（FaqMatchingFallback）。
    const text = await readSseText(response);
    expect(text).not.toContain('官方标准口径答复');
    expect(text).toContain('对比模型回答');
    expect(mockAdapterStream).toHaveBeenCalledTimes(1);
    expect(quotaSessionReserveMock).toHaveBeenCalledTimes(1);
    expect(fakeSession.finalize).toHaveBeenCalledTimes(1);
  });

  it('TC01-7: 普通单聊缺省 chatScene 仍可 FAQ 直出且不预留额度', async () => {
    const response = await handler(
      postJson({
        messages: [{ role: 'user', content: '如何申请退款？' }],
        provider: 'xunfei',
      })
    );

    const text = await readSseText(response);
    expect(text).toContain('官方标准口径答复');
    expect(mockAdapterStream).not.toHaveBeenCalled();
    expect(quotaSessionReserveMock).not.toHaveBeenCalled();
  });

  it('TC05-2: 短路路径不产生任何配额预留（ADR-0055 §108）', async () => {
    await handler(
      postJson({
        messages: [{ role: 'user', content: '如何申请退款？' }],
        provider: 'xunfei',
      })
    );

    expect(quotaSessionReserveMock).not.toHaveBeenCalled();
    expect(fakeSession.finalize).not.toHaveBeenCalled();
  });

  it('TC06-2: 去掉预留号后同一请求改为直出（正反双态自证）', async () => {
    const withReservation = await handler(
      postJson({
        messages: [{ role: 'user', content: '如何申请退款？' }],
        provider: 'xunfei',
        requestId: 'req-compare-1',
        reservationId: 'res-compare-1',
      })
    );
    expect(await readSseText(withReservation)).not.toContain('官方标准口径答复');

    const withoutReservation = await handler(
      postJson({
        messages: [{ role: 'user', content: '如何申请退款？' }],
        provider: 'xunfei',
        requestId: 'req-single-1',
      })
    );
    expect(await readSseText(withoutReservation)).toContain('官方标准口径答复');
  });
});
