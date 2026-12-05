/**
 * Agent 运行时连接韧性 HTTP 级测试（ADR-0061 / 工单 01）
 *
 * 只验证产品外部可观察行为：
 * - 首帧 run_attached 与 runId 归属；
 * - 客户端断开后运行继续到终态；
 * - run_attached 不进入共享事件日志；
 * - 普通对话不产生 run_attached。
 */
import { setupAiSdkMocks, streamTextMock } from './testing/mock-ai-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createChatHandler } from './chat-handler';
import { createFakeQuotaSession } from '@/lib/billing/testing/fake-quota-session';
import { createRunRegistry, type RunRegistry } from './agent/run-registry';
import { createToolRegistry } from '@/lib/agent/registry';
import { parseChatStreamEvent } from '@repo/shared';
import { createAgentResumeHandler } from './agent-resume';

const {
  currentUserMock,
  rateLimiterMock,
  quotaSessionReserveMock,
  getAvailableQuotaMock,
  agentRunCreateMock,
  toolRegistryHolder,
} = vi.hoisted(() => ({
  currentUserMock: vi.fn(),
  rateLimiterMock: { check: vi.fn() },
  quotaSessionReserveMock: vi.fn(),
  getAvailableQuotaMock: vi.fn(),
  agentRunCreateMock: vi.fn(),
  toolRegistryHolder: { current: null as unknown },
}));

vi.mock('@repo/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@repo/db')>();
  const prisma = new Proxy(actual.prisma, {
    get(target, prop, receiver) {
      if (prop === 'agentRun') return { create: agentRunCreateMock };
      return Reflect.get(target, prop, receiver);
    },
  });
  return { ...actual, prisma };
});
vi.mock('@/lib/auth/get-current-user', () => ({ getCurrentUser: currentUserMock }));
vi.mock('@repo/redis', () => ({ getRateLimiter: () => rateLimiterMock }));
vi.mock('@/lib/billing/quota-session', () => ({
  QuotaSession: { reserve: quotaSessionReserveMock },
}));
vi.mock('@/lib/billing/quota-service', () => ({
  getAvailableQuota: getAvailableQuotaMock,
}));
vi.mock('./agent/planner', () => ({
  generateAgentPlan: vi.fn().mockResolvedValue(null),
}));
vi.mock('./agent/tools', () => ({
  getDefaultToolRegistry: () => toolRegistryHolder.current,
}));

function makeFakeResult(opts: {
  textParts?: string[];
  toolCalls?: Array<{ toolCallId: string; toolName: string; input: unknown }>;
  usage?: unknown;
}) {
  return {
    fullStream: (async function* () {
      for (const text of opts.textParts ?? []) {
        yield { type: 'text-delta', text };
      }
    })(),
    toolCalls: Promise.resolve(opts.toolCalls ?? []),
    usage: Promise.resolve(opts.usage ?? null),
    finishReason: Promise.resolve('stop'),
    response: Promise.resolve({ messages: [{ role: 'assistant', content: '决策步消息' }] }),
  };
}

function agentRequest(overrides: Record<string, unknown> = {}, signal?: AbortSignal) {
  return new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: [{ role: 'user', content: '帮我看看这个网页' }],
      provider: 'xunfei',
      model: 'lite',
      agent: true,
      conversationId: 'conv-resilience',
      ...overrides,
    }),
    ...(signal ? { signal } : {}),
  });
}

function firstSseEvent(chunk: Uint8Array) {
  const text = new TextDecoder().decode(chunk);
  const block = text.split('\n\n').find((item) => item.startsWith('data:'));
  return block ? parseChatStreamEvent(JSON.parse(block.replace(/^data:\s*/, ''))) : null;
}

describe('Agent 运行时连接韧性（HTTP 级）', () => {
  let handler: ReturnType<typeof createChatHandler>;
  let fakeSession: ReturnType<typeof createFakeQuotaSession>;
  let registry: RunRegistry;

  beforeEach(() => {
    vi.clearAllMocks();
    setupAiSdkMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    vi.stubEnv('DEEPSEEK_MODEL', 'test-deepseek-key');

    currentUserMock.mockResolvedValue({ id: 'test-user-id', role: 'user' });
    rateLimiterMock.check.mockResolvedValue({
      allowed: true,
      remaining: 60,
      reset: Date.now() + 60000,
    });
    getAvailableQuotaMock.mockResolvedValue(100_000);
    agentRunCreateMock.mockResolvedValue({ id: 'agent-run-record' });

    fakeSession = createFakeQuotaSession({ outputLimit: 4096 });
    quotaSessionReserveMock.mockResolvedValue(fakeSession);
    toolRegistryHolder.current = createToolRegistry([]);

    registry = createRunRegistry({ createRunId: () => 'run-resilience-1' });
    handler = createChatHandler({
      getAdapter: () => ({
        stream: async () =>
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
              controller.close();
            },
          }),
      }),
      runRegistry: registry,
    });
  });

  it('Agent 请求首帧为 run_attached（resumed=false），结束后注册表为 completed', async () => {
    streamTextMock.mockReturnValueOnce(makeFakeResult({ textParts: ['这是最终回答。'] }));

    const response = await handler(agentRequest());
    expect(response.status).toBe(200);

    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(firstSseEvent(first.value!)).toEqual({
      type: 'run_attached',
      runId: 'run-resilience-1',
      resumed: false,
    });

    // 消费剩余流直到结束
    let done = false;
    while (!done) {
      const next = await reader.read();
      done = Boolean(next.done);
    }

    expect(registry.inspect('run-resilience-1')?.status).toBe('completed');
    expect(fakeSession.finalize).toHaveBeenCalledTimes(1);
  });

  it('客户端断开响应后，运行继续到终态且事件日志完整', async () => {
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({ textParts: ['断开后仍要继续完成的任务。'] })
    );

    const response = await handler(agentRequest());
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();

    await vi.waitFor(
      () => {
        expect(registry.inspect('run-resilience-1')?.status).toBe('completed');
      },
      { timeout: 3000 }
    );

    const subscription = registry.subscribe('run-resilience-1', 'test-user-id', () => {})!;
    const frames = subscription.frames.map((frame) => new TextDecoder().decode(frame));
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.some((frame) => frame.includes('run_attached'))).toBe(false);
    expect(frames.join('')).toContain('断开后仍要继续完成的任务。');
    expect(fakeSession.finalize).toHaveBeenCalledTimes(1);

    // 已完成运行被重新挂载时只重放，不再次结算
    const resume = createAgentResumeHandler({
      runRegistry: registry,
      getUser: async () => ({ id: 'test-user-id' }),
    });
    const resumeResponse = await resume(
      new Request('http://localhost/api/chat/agent/resume?runId=run-resilience-1')
    );
    expect(resumeResponse.status).toBe(200);
    await resumeResponse.text();
    expect(fakeSession.finalize).toHaveBeenCalledTimes(1);
  });

  it('普通对话首帧不是 run_attached', async () => {
    const response = await handler(agentRequest({ agent: false }));
    expect(response.status).toBe(200);

    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(firstSseEvent(first.value!)?.type).not.toBe('run_attached');
    await reader.cancel();
  });

  it('主动中止在下一检查点停止，状态为 aborted 且只结算一次', async () => {
    let toolStartedResolve: (() => void) | undefined;
    const toolStarted = new Promise<void>((resolve) => {
      toolStartedResolve = resolve;
    });
    const execute = vi.fn(async (_args: unknown, ctx: { signal: AbortSignal }) => {
      toolStartedResolve?.();
      await new Promise((_resolve, reject) => {
        if (ctx.signal.aborted) {
          reject(new Error('aborted'));
          return;
        }
        ctx.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
      return { ok: true, contentForModel: '', summaryForDisplay: '' };
    });
    toolRegistryHolder.current = createToolRegistry([
      {
        name: 'web_fetch',
        description: '抓取网页（测试替身）',
        parameters: z.object({ url: z.string() }),
        execute,
      },
    ]);
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        toolCalls: [
          { toolCallId: 'call_abort', toolName: 'web_fetch', input: { url: 'https://example.com' } },
        ],
      })
    );

    const response = await handler(agentRequest());
    const reader = response.body!.getReader();
    await reader.read(); // run_attached
    await toolStarted;

    expect(registry.abort('run-resilience-1', 'test-user-id')).toEqual({ outcome: 'aborted' });
    await vi.waitFor(
      () => {
        expect(registry.inspect('run-resilience-1')?.status).toBe('aborted');
      },
      { timeout: 3000 }
    );
    expect(fakeSession.finalize).toHaveBeenCalledTimes(1);
    await reader.cancel();
  });

  it('同一进程内 runId 唯一且按会话可查询活跃运行', async () => {
    let seq = 0;
    registry = createRunRegistry({ createRunId: () => `run-${++seq}` });
    handler = createChatHandler({
      getAdapter: () => ({
        stream: async () => new ReadableStream<Uint8Array>({ start: (c) => c.close() }),
      }),
      runRegistry: registry,
    });
    streamTextMock
      .mockReturnValueOnce(makeFakeResult({ textParts: ['第一次'] }))
      .mockReturnValueOnce(makeFakeResult({ textParts: ['第二次'] }));

    const firstResponse = await handler(agentRequest());
    const firstReader = firstResponse.body!.getReader();
    await firstReader.read();

    expect(registry.getActiveByConversation('conv-resilience')).toEqual({
      runId: 'run-1',
      userId: 'test-user-id',
    });

    await firstReader.cancel();
    await vi.waitFor(() => expect(registry.inspect('run-1')?.status).toBe('completed'), {
      timeout: 3000,
    });

    const secondResponse = await handler(agentRequest());
    const secondReader = secondResponse.body!.getReader();
    await secondReader.read();
    expect(registry.getActiveByConversation('conv-resilience')).toEqual({
      runId: 'run-2',
      userId: 'test-user-id',
    });
    await secondReader.cancel();
  });
});

describe('并发与过载保护（ADR-0061 / 工单 06）', () => {
  let handler: ReturnType<typeof createChatHandler>;
  let fakeSession: ReturnType<typeof createFakeQuotaSession>;
  let registry: RunRegistry;

  beforeEach(() => {
    vi.clearAllMocks();
    setupAiSdkMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    vi.stubEnv('DEEPSEEK_MODEL', 'test-deepseek-key');
    currentUserMock.mockResolvedValue({ id: 'test-user-id', role: 'user' });
    rateLimiterMock.check.mockResolvedValue({
      allowed: true,
      remaining: 60,
      reset: Date.now() + 60000,
    });
    getAvailableQuotaMock.mockResolvedValue(100_000);
    agentRunCreateMock.mockResolvedValue({ id: 'agent-run-record' });
    fakeSession = createFakeQuotaSession({ outputLimit: 4096 });
    quotaSessionReserveMock.mockResolvedValue(fakeSession);
    toolRegistryHolder.current = createToolRegistry([]);

    registry = createRunRegistry({ createRunId: () => 'run-conflict' });
    handler = createChatHandler({
      getAdapter: () => ({
        stream: async () =>
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
              controller.close();
            },
          }),
      }),
      runRegistry: registry,
    });
  });

  it('同会话已有活跃任务时返回 409 并附带现有 runId，且不预留配额', async () => {
    const existing = registry.start({
      userId: 'test-user-id',
      conversationId: 'conv-resilience',
    })!;

    const response = await handler(agentRequest());
    expect(response.status).toBe(409);
    const body = (await response.json()) as { code: string; runId: string };
    expect(body.code).toBe('RUN_IN_PROGRESS');
    expect(body.runId).toBe(existing.runId);
    expect(quotaSessionReserveMock).not.toHaveBeenCalled();
  });

  it('活跃运行达到上限时返回 503 且不预留配额', async () => {
    const limited = createRunRegistry({
      createRunId: () => 'run-capacity',
      limits: { maxActiveRuns: 1 },
    });
    limited.start({ userId: 'other-user', conversationId: 'conv-other' });
    handler = createChatHandler({
      getAdapter: () => ({
        stream: async () => new ReadableStream<Uint8Array>({ start: (c) => c.close() }),
      }),
      runRegistry: limited,
    });

    const response = await handler(agentRequest());
    expect(response.status).toBe(503);
    const body = (await response.json()) as { code: string; error: string };
    expect(body.code).toBe('AGENT_RUN_OVERLOADED');
    expect(body.error).toContain('当前任务过多');
    expect(quotaSessionReserveMock).not.toHaveBeenCalled();
  });

  it('同会话有活跃 Agent 任务时，普通对话仍返回 200', async () => {
    registry.start({ userId: 'test-user-id', conversationId: 'conv-resilience' });

    const response = await handler(agentRequest({ agent: false }));
    expect(response.status).toBe(200);
    await response.body?.cancel();
  });
});

describe('运行时韧性的边界回归（工单 07 / 11）', () => {
  it('断点挂载已完成运行不会再次结算', async () => {
    const registry = createRunRegistry({ createRunId: () => 'run-settled' });
    const run = registry.start({ userId: 'test-user-id', conversationId: 'conv-settled' })!;
    run.append(new TextEncoder().encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
    run.finalize('completed');

    const resume = createAgentResumeHandler({
      runRegistry: registry,
      getUser: async () => ({ id: 'test-user-id' }),
    });
    const response = await resume(
      new Request(`http://localhost/api/chat/agent/resume?runId=${run.runId}`)
    );
    expect(response.status).toBe(200);
    await response.text();
    expect(agentRunCreateMock).not.toHaveBeenCalled();
  });

  it('对比模式请求不产生 run_attached 且不占用运行注册表', async () => {
    const { createChatHandler } = await import('./chat-handler');
    const registry = createRunRegistry({ createRunId: () => 'run-compare' });
    const handler = createChatHandler({
      getAdapter: () => ({
        stream: async () =>
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
              controller.close();
            },
          }),
      }),
      runRegistry: registry,
    });
    currentUserMock.mockResolvedValue({ id: 'test-user-id', role: 'user' });
    rateLimiterMock.check.mockResolvedValue({ allowed: true, remaining: 60, reset: Date.now() + 60000 });
    getAvailableQuotaMock.mockResolvedValue(100_000);
    quotaSessionReserveMock.mockResolvedValue(createFakeQuotaSession({ outputLimit: 4096 }));

    const response = await handler(agentRequest({ agent: false, chatScene: 'compare' }));
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(firstSseEvent(first.value!)?.type).not.toBe('run_attached');
    await reader.cancel();
    expect(registry.size()).toBe(0);
  });

  it('普通对话仍绑定请求信号：断开即中止', async () => {
    const { createChatHandler } = await import('./chat-handler');
    let captured: AbortSignal | undefined;
    const handler = createChatHandler({
      getAdapter: () => ({
        stream: async (ctx) => {
          captured = ctx.signal;
          return new ReadableStream<Uint8Array>({ start: (controller) => controller.close() });
        },
      }),
      runRegistry: createRunRegistry(),
    });
    currentUserMock.mockResolvedValue({ id: 'test-user-id', role: 'user' });
    rateLimiterMock.check.mockResolvedValue({ allowed: true, remaining: 60, reset: Date.now() + 60000 });
    getAvailableQuotaMock.mockResolvedValue(100_000);
    quotaSessionReserveMock.mockResolvedValue(createFakeQuotaSession({ outputLimit: 4096 }));

    const ac = new AbortController();
    const response = await handler(agentRequest({ agent: false }, ac.signal));
    ac.abort();
    expect(captured?.aborted).toBe(true);
    await response.body?.cancel();
  });
});
