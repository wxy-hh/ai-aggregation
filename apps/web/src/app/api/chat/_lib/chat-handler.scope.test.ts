import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createChatHandler } from './chat-handler';
import { createFakeQuotaSession } from '@/lib/billing/testing/fake-quota-session';
import { encodeSseEvent } from './sse';
import { createKnowledgeFaqMatchPolicy } from './faq-match-policy';
import {
  resetScopeConfirmationStore,
  type KnowledgeScopeGateDeps,
} from '@/lib/chat/knowledge-scope-gate';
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

function createPolicyHarness() {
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
        similarity: 0.96,
        enabled: true,
        knowledgeBaseUpdatedAt: new Date('2026-01-03T00:00:00.000Z'),
      },
    ]),
    incrementHitCount: vi.fn(async () => {}),
    warn: vi.fn(),
  };
  return { policy: createKnowledgeFaqMatchPolicy(deps), deps };
}

describe('chat-handler 工单 15 前置范围确认与零浪费额度门控', () => {
  let mockAdapterStream: ReturnType<
    typeof vi.fn<(ctx: ChatContext) => Promise<ReadableStream<Uint8Array>>>
  >;
  let fakeSession: ReturnType<typeof createFakeQuotaSession>;
  let policyHarness: ReturnType<typeof createPolicyHarness>;
  let scopeGateDeps: KnowledgeScopeGateDeps;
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
    policyHarness = createPolicyHarness();
    scopeGateDeps = {
      listUserKnowledgeBases: vi.fn(async () => [
        { id: 'kb-1', name: '报销制度库', status: 'active' },
        { id: 'kb-2', name: '最新政策库', status: 'active' },
      ]),
      findKnowledgeBaseById: vi.fn(async (id: string) => {
        if (id === 'kb-1') {
          return { id: 'kb-1', userId: 'test-user-id', name: '报销制度库', status: 'active' };
        }
        if (id === 'kb-2') {
          return { id: 'kb-2', userId: 'test-user-id', name: '最新政策库', status: 'active' };
        }
        return null;
      }),
      findDocumentById: vi.fn(async () => null),
    };
    mockAdapterStream = vi.fn(async (ctx: ChatContext) => {
      return new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(encodeSseEvent({ type: 'text-delta', text: '普通回答' }));
          const terminal = await ctx.onFinish({
            outcome: 'success',
            usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, estimated: false },
            outputText: '普通回答',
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
      scopeGateDeps,
    });
  });

  it('跨范围点名在 QuotaSession.reserve 之前暂停，返回 scope_confirmation_required + 唯一 stream_end', async () => {
    const response = await handler(
      postJson({
        messages: [{ role: 'user', content: '参考《最新政策库》里的补贴标准' }],
        provider: 'xunfei',
        conversationId: 'conv-scope-1',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
      })
    );

    const frames = parseSseFrames(await response.text());
    expect(response.status).toBe(200);
    expect(quotaSessionReserveMock).not.toHaveBeenCalled();
    expect(mockAdapterStream).not.toHaveBeenCalled();
    expect(policyHarness.deps.findCandidates).not.toHaveBeenCalled();

    const confirmFrame = frames.find((f) => f.type === 'scope_confirmation_required');
    expect(confirmFrame).toBeDefined();
    expect(confirmFrame?.kind).toBe('cross_scope_once');

    const endFrames = frames.filter((f) => f.type === 'stream_end');
    expect(endFrames).toHaveLength(1);
    expect(frames[frames.length - 1]?.type).toBe('stream_end');
  });

  it('skipKnowledgeRetrieval=true 跳过 FAQ 直出与私库检索，先发 scope_status(本轮未检索)', async () => {
    const response = await handler(
      postJson({
        messages: [{ role: 'user', content: '如何申请退款？' }],
        provider: 'xunfei',
        conversationId: 'conv-skip-1',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
        skipKnowledgeRetrieval: true,
      })
    );

    const frames = parseSseFrames(await response.text());
    expect(policyHarness.deps.findCandidates).not.toHaveBeenCalled();
    expect(scopeGateDeps.findKnowledgeBaseById).not.toHaveBeenCalled();
    expect(frames[0]).toEqual({
      type: 'scope_status',
      skipped: true,
      label: '本轮未检索',
    });
    expect(mockAdapterStream).toHaveBeenCalledTimes(1);
    const endFrames = frames.filter((f) => f.type === 'stream_end');
    expect(endFrames).toHaveLength(1);
  });

  it('非法明确 knowledgeScope 对象返回 400 且不预留额度', async () => {
    const response = await handler(
      postJson({
        messages: [{ role: 'user', content: '你好' }],
        provider: 'xunfei',
        knowledgeScope: { mode: 'invalid', knowledgeBaseIds: [] },
      })
    );

    expect(response.status).toBe(400);
    expect(quotaSessionReserveMock).not.toHaveBeenCalled();
  });

  it('genericAdviceMode=true 时跳过全部私库与 FAQ 检索并发送通用建议 scope_status', async () => {
    const response = await handler(
      postJson({
        messages: [{ role: 'user', content: '给我通用建议' }],
        provider: 'xunfei',
        conversationId: 'conv-generic-1',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
        genericAdviceMode: true,
      })
    );

    const frames = parseSseFrames(await response.text());
    expect(response.status).toBe(200);
    expect(policyHarness.deps.findCandidates).not.toHaveBeenCalled();
    expect(scopeGateDeps.findKnowledgeBaseById).not.toHaveBeenCalled();
    expect(frames[0]).toEqual({
      type: 'scope_status',
      skipped: true,
      label: '通用建议（未引用私有知识库）',
    });
    expect(mockAdapterStream).toHaveBeenCalledTimes(1);
  });

  it('scopeConfirmation 为 cancel 时返回 cancelled 路径并跳过额度预留', async () => {
    // 先触发一次待确认以拿到 confirmationId
    const firstRes = await handler(
      postJson({
        messages: [{ role: 'user', content: '参考《最新政策库》里的补贴标准' }],
        provider: 'xunfei',
        conversationId: 'conv-cancel-1',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
      })
    );
    const firstFrames = parseSseFrames(await firstRes.text());
    const confirmFrame = firstFrames.find((f) => f.type === 'scope_confirmation_required');
    expect(confirmFrame?.confirmationId).toBeTruthy();

    const cancelRes = await handler(
      postJson({
        messages: [{ role: 'user', content: '参考《最新政策库》里的补贴标准' }],
        provider: 'xunfei',
        conversationId: 'conv-cancel-1',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
        scopeConfirmation: {
          confirmationId: confirmFrame?.confirmationId,
          kind: confirmFrame?.kind,
          action: 'cancel',
          decisionToken: confirmFrame?.decisionToken,
        },
      })
    );
    const cancelFrames = parseSseFrames(await cancelRes.text());
    expect(cancelRes.status).toBe(200);
    expect(quotaSessionReserveMock).not.toHaveBeenCalled();
    expect(cancelFrames[cancelFrames.length - 1]?.type).toBe('stream_end');
  });
});
