/**
 * Agent 准入收拢与运行时所有权交接的 HTTP 级测试（ADR-0073 / qa-plan TC01–TC06）
 *
 * 覆盖点：
 * - TC01 早段准入：一次可用额度快照、环境探针降级判定、单次读取（成功路径与失败路径）；
 * - TC02 正常 Agent 路径：一次预留、一次结算、唯一终态、步数换算；
 * - TC03 拒绝路径：额度不足 402、同会话冲突 409、容量已满 503，三条路径都不扣费且连接已释放；
 * - TC04 审批恢复时序：验签在预留前、凭证消费在预留后；
 * - TC05 运行时所有权交接：单 owner 释放、结算先于释放；
 * - TC06 快路径：合规拦截与 FAQ 直出仍早于准入晚段，不创建运行时。
 *
 * 外部依赖替身：鉴权、限流、QuotaSession、可用额度读取、审批凭证、AI SDK 流式输出；
 * 运行时连接的释放次数通过 createMcpClient 注入点的 close 计数观测。
 */

import { setupAiSdkMocks, streamTextMock } from './testing/mock-ai-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createChatHandler } from './chat-handler';
import { AgentAdmissionOverloadedError } from './agent-admission';
import { checkAgentEnvironment } from './agent-probe';
import { createFakeQuotaSession } from '@/lib/billing/testing/fake-quota-session';
import { createRunRegistry, type RunRegistry } from './agent/run-registry';
import { createToolRegistry, type AgentToolSpec, type ToolRegistry } from '@/lib/agent/registry';
import type { KnowledgeFaqMatchDecision } from './faq-match-policy';

const {
  currentUserMock,
  rateLimiterMock,
  quotaSessionReserveMock,
  getAvailableQuotaMock,
  toolExecuteMock,
  registryHolder,
  agentRunCreateMock,
  evaluateAgentProgressMock,
  faqMatchPolicyMock,
  verifyApprovalTokenMock,
  consumeApprovalTokenMock,
  mcpCallToolMock,
  mcpCloseMock,
  mcpCreateMock,
  scopeReleaseDisposeEffectMock,
} = vi.hoisted(() => {
  return {
    currentUserMock: vi.fn(),
    rateLimiterMock: { check: vi.fn() },
    quotaSessionReserveMock: vi.fn(),
    getAvailableQuotaMock: vi.fn(),
    toolExecuteMock: vi.fn(),
    registryHolder: { current: null as unknown },
    agentRunCreateMock: vi.fn(),
    evaluateAgentProgressMock: vi.fn(async () => ({ passed: true, missingAspects: [] as string[] })),
    faqMatchPolicyMock: vi.fn(),
    verifyApprovalTokenMock: vi.fn(),
    consumeApprovalTokenMock: vi.fn(),
    mcpCallToolMock: vi.fn(),
    mcpCloseMock: vi.fn(),
    // MCP 客户端创建计数：与 close 计数配对，才能区分「从未创建」与「创建后已释放」
    mcpCreateMock: vi.fn(),
    // scope.release() 实际触发的底层释放次数（0 表示该次释放是空操作）
    scopeReleaseDisposeEffectMock: { value: 0 },
  };
});

// agent_runs 落库：只拦截 agentRun.create，其余 prisma 字段透传真实客户端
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
// FAQ 直出流：只替换流构造，命中判定由注入的政策替身承担
vi.mock('./faq-short-circuit', () => ({
  createFaqShortCircuitStream: () =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        const encode = (value: unknown) =>
          new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`);
        controller.enqueue(encode({ type: 'text-delta', text: '官方标准口径答复' }));
        controller.enqueue(encode({ type: 'stream_end', outcome: 'success' }));
        controller.close();
      },
    }),
}));
vi.mock('./agent/planner', () => ({
  generateAgentPlan: vi.fn().mockResolvedValue(null),
}));
vi.mock('./agent/evaluator', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./agent/evaluator')>();
  return { ...actual, evaluateAgentProgress: evaluateAgentProgressMock };
});
vi.mock('./agent/tools', () => ({ getDefaultToolRegistry: () => registryHolder.current }));
// 审批凭证：只替换验签与消费两个接缝，错误类型保持真实实现
vi.mock('@/lib/agent/approval-token', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/agent/approval-token')>();
  return {
    ...actual,
    verifyApprovalToken: verifyApprovalTokenMock,
    consumeApprovalToken: consumeApprovalTokenMock,
  };
});
// 运行时所有权 scope：包一层只做观测——记录每次 release() 是否真的触发了底层释放，
// 使「交接后 handler 侧释放为空操作」成为可证伪断言（底层 dispose 的幂等记忆化会掩盖重复释放）。
// 计数必须落在运行时上下文的 dispose 上：scope.release() 内部直连 runtime.dispose，
// 只统计 scope.dispose 包装会漏掉释放路径而恒为 0。
vi.mock('./agent/runtime-scope', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./agent/runtime-scope')>();
  return {
    ...actual,
    createAgentRuntimeScope: (runtime: Parameters<typeof actual.createAgentRuntimeScope>[0]) => {
      const rawDispose = runtime.dispose;
      let disposeCalls = 0;
      const countingRuntime = rawDispose
        ? {
            ...runtime,
            dispose: async () => {
              disposeCalls += 1;
              await rawDispose();
            },
          }
        : runtime;
      const scope = actual.createAgentRuntimeScope(countingRuntime);
      return {
        ...scope,
        release: async () => {
          const before = disposeCalls;
          await scope.release();
          scopeReleaseDisposeEffectMock.value += disposeCalls - before;
        },
      };
    },
  };
});

/** 构造一次 streamText 的假返回：直接给出一段正文，不触发工具调用 */
function makeFakeResult(textParts: string[]) {
  return {
    fullStream: (async function* () {
      for (const text of textParts) {
        yield { type: 'text-delta', text };
      }
    })(),
    toolCalls: Promise.resolve([]),
    usage: Promise.resolve({ inputTokens: 10, outputTokens: 5, totalTokens: 15 }),
    finishReason: Promise.resolve('stop'),
    response: Promise.resolve({ messages: [{ role: 'assistant', content: '决策步消息' }] }),
  };
}

async function readSseEvents(response: Response) {
  const text = await response.text();
  return text
    .trim()
    .split('\n\n')
    .map((chunk) => chunk.replace(/^data:\s*/, ''))
    .filter(Boolean)
    .map((chunk) => JSON.parse(chunk) as Record<string, unknown>)
    // run_attached 是每次连接的投递首帧（ADR-0061），不属于 Agent 事件序列断言范围
    .filter((event) => event.type !== 'run_attached');
}

/** 非 Agent 请求的适配器替身：产出一段普通对话正文并回调完成事实 */
const adapterStub = {
  stream: async (ctx: {
    onFinish: (fact: {
      outcome: 'success' | 'partial' | 'failed';
      usage: unknown;
      outputText: string;
    }) => Promise<unknown>;
  }) => {
    await ctx.onFinish({ outcome: 'success', usage: null, outputText: '普通对话答复' });
    return new ReadableStream<Uint8Array>({
      start(controller) {
        const encode = (value: unknown) =>
          new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`);
        controller.enqueue(encode({ type: 'text-delta', text: '普通对话答复' }));
        controller.enqueue(encode({ type: 'stream_end', outcome: 'success' }));
        controller.close();
      },
    });
  },
};

/** 输入估算 28 tokens 的请求正文：步数换算口径与 qa-plan 前置状态约定一致 */
const AGENT_MESSAGE = '帮我看看这个网页吧';

function agentRequest(overrides: Record<string, unknown> = {}) {
  return new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: [{ role: 'user', content: AGENT_MESSAGE }],
      provider: 'xunfei',
      model: 'lite',
      agent: true,
      ...overrides,
    }),
  });
}

/** 构造被测 handler：探针、运行注册表按用例需要注入 */
function buildHandler(options?: { probe?: boolean; runRegistry?: RunRegistry }) {
  return createChatHandler({
    faqMatchPolicy: { match: faqMatchPolicyMock },
    getAdapter: () => adapterStub,
    // 探针缺省即生产之外的「未启用探针」形态：额度不足时直接 402，而不是降级
    ...(options?.probe ? { checkAgentEnvironment } : {}),
    runRegistry: options?.runRegistry ?? createRunRegistry(),
    // MCP 客户端替身：只为观测运行时连接的释放次数
    createMcpClient: () => {
      mcpCreateMock();
      return { callTool: mcpCallToolMock, close: mcpCloseMock };
    },
    getUserTools: async () => [],
  });
}

describe('Agent 准入收拢与运行时所有权交接（ADR-0073）', () => {
  let fakeSession: ReturnType<typeof createFakeQuotaSession>;
  /** 关键接缝的调用先后记录（用于验签 / 预留 / 消费 / 结算 / 释放的顺序断言） */
  let callOrder: string[];

  beforeEach(() => {
    vi.clearAllMocks();
    callOrder = [];
    setupAiSdkMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    vi.stubEnv('DEEPSEEK_MODEL', 'test-deepseek-key');

    currentUserMock.mockResolvedValue({ id: 'test-user-id', role: 'user' });
    rateLimiterMock.check.mockResolvedValue({ allowed: true, remaining: 60, reset: Date.now() + 60000 });

    getAvailableQuotaMock.mockReset();
    getAvailableQuotaMock.mockResolvedValue(100_000);

    fakeSession = createFakeQuotaSession({
      outputLimit: 4096,
      finalize: vi.fn(async (outcome: string) => {
        callOrder.push(`finalize:${outcome}`);
        return { settled: true, settledUnits: 0 };
      }),
      release: vi.fn(async () => {
        callOrder.push('session-release');
      }),
    });
    quotaSessionReserveMock.mockReset();
    quotaSessionReserveMock.mockImplementation(async () => {
      callOrder.push('reserve');
      return fakeSession;
    });

    verifyApprovalTokenMock.mockReset();
    verifyApprovalTokenMock.mockImplementation(() => {
      callOrder.push('verify');
      return { nonce: 'nonce-1' };
    });
    consumeApprovalTokenMock.mockReset();
    consumeApprovalTokenMock.mockImplementation(async () => {
      callOrder.push('consume');
    });

    mcpCloseMock.mockReset();
    mcpCloseMock.mockImplementation(async () => {
      callOrder.push('close');
    });
    mcpCreateMock.mockReset();
    scopeReleaseDisposeEffectMock.value = 0;

    faqMatchPolicyMock.mockReset();
    faqMatchPolicyMock.mockResolvedValue({ kind: 'no-match', reason: 'scene-ineligible' });

    // 工具注册表：普通工具 + 需要审批的写工具（审批恢复用例按名取工具身份）
    const plainSpec: AgentToolSpec = {
      name: 'web_fetch',
      description: '抓取网页（测试替身）',
      parameters: z.object({ url: z.string() }),
      execute: toolExecuteMock,
    };
    const approvalSpec: AgentToolSpec = {
      name: 'write_note',
      description: '写入笔记（需审批）',
      parameters: z.object({ text: z.string() }),
      approval: {
        toolId: 'tool_write_note',
        host: 'example.com',
        onPending: async () => {},
      },
      execute: toolExecuteMock,
    };
    const fakeRegistry: ToolRegistry = {
      get: (name) => (name === 'web_fetch' ? plainSpec : name === 'write_note' ? approvalSpec : undefined),
      list: () => [plainSpec, approvalSpec],
      has: (name) => name === 'web_fetch' || name === 'write_note',
    };
    registryHolder.current = fakeRegistry;
    toolExecuteMock.mockResolvedValue({ ok: true, contentForModel: 'ok', summaryForDisplay: 'ok' });
  });

  // ==================== TC01 早段准入 ====================

  describe('TC01 预留前准入早段 —— 探针降级与单次额度快照', () => {
    it('TC01-1: 早段快照供探针与步数预算共用，额度只读一次且预留入参按首次快照换算', async () => {
      // 第 1 次读数决定本次请求的额度事实；若发生第 2 次读取（5 万）会换算成 5 步 / 10 240
      getAvailableQuotaMock.mockResolvedValueOnce(4_200).mockResolvedValue(50_000);
      const handler = buildHandler({ probe: true });

      const response = await handler(agentRequest());
      expect(response.status).toBe(200);
      await readSseEvents(response);

      expect(getAvailableQuotaMock).toHaveBeenCalledTimes(1);
      expect(quotaSessionReserveMock).toHaveBeenCalledTimes(1);
      const reserveArg = quotaSessionReserveMock.mock.calls[0][0];
      expect(reserveArg.feature).toBe('chat-agent');
      expect(reserveArg.maxOutputTokens).toBe(4_096);
    });

    it('TC01-2: 额度低于探针门槛时降级为极速对话，不再进入准入晚段', async () => {
      getAvailableQuotaMock.mockResolvedValueOnce(4_095);
      const handler = buildHandler({ probe: true });

      const response = await handler(agentRequest());
      expect(response.status).toBe(200);
      expect(response.headers.get('x-agent-fallback')).toBe('true');
      const reason = decodeURIComponent(response.headers.get('x-agent-fallback-reason') ?? '');
      expect(reason).toContain('极速对话');

      // 降级后按普通对话计费（既有计费边界不变），但不存在 chat-agent 预留
      expect(quotaSessionReserveMock).toHaveBeenCalledTimes(1);
      expect(quotaSessionReserveMock.mock.calls[0][0].feature).toBe('chat');
      // 准入晚段未进入：运行时连接从未创建（创建计数与释放计数配对，才能与「创建后泄漏」区分）
      expect(mcpCreateMock).not.toHaveBeenCalled();
      expect(mcpCloseMock).not.toHaveBeenCalled();
    });

    it('TC01-3: 正反双态 —— 同一注入下改读数即改判定，证明降级由该次读取结果驱动', async () => {
      const handler = buildHandler({ probe: true });

      getAvailableQuotaMock.mockResolvedValueOnce(4_200);
      const agentResponse = await handler(agentRequest());
      await readSseEvents(agentResponse);
      expect(agentResponse.headers.get('x-agent-fallback')).toBeNull();
      expect(quotaSessionReserveMock.mock.calls[0][0].feature).toBe('chat-agent');

      quotaSessionReserveMock.mockClear();
      getAvailableQuotaMock.mockResolvedValueOnce(4_095);
      const fallbackResponse = await handler(agentRequest());
      await readSseEvents(fallbackResponse);
      expect(fallbackResponse.headers.get('x-agent-fallback')).toBe('true');
      expect(quotaSessionReserveMock.mock.calls[0][0].feature).toBe('chat');
    });

    it('TC01-4: 额度读取抛错时沿用满配兜底，不降级为极速对话', async () => {
      getAvailableQuotaMock.mockRejectedValue(new Error('数据库查询连接失败'));
      const handler = buildHandler({ probe: true });

      const response = await handler(agentRequest());
      expect(response.status).toBe(200);
      await readSseEvents(response);

      expect(response.headers.get('x-agent-fallback')).toBeNull();
      expect(quotaSessionReserveMock).toHaveBeenCalledTimes(1);
      const reserveArg = quotaSessionReserveMock.mock.calls[0][0];
      expect(reserveArg.feature).toBe('chat-agent');
      expect(reserveArg.maxOutputTokens).toBe(10_240);
    });

    it('TC01-5: 正反双态 —— 读取抛错与读到低值是两条不同分支', async () => {
      const handler = buildHandler({ probe: true });

      getAvailableQuotaMock.mockRejectedValueOnce(new Error('数据库查询连接失败'));
      const failedResponse = await handler(agentRequest());
      await readSseEvents(failedResponse);
      expect(failedResponse.headers.get('x-agent-fallback')).toBeNull();

      getAvailableQuotaMock.mockResolvedValueOnce(4_095);
      const lowQuotaResponse = await handler(agentRequest());
      await readSseEvents(lowQuotaResponse);
      expect(lowQuotaResponse.headers.get('x-agent-fallback')).toBe('true');
    });

    it('TC01-6: 非 Agent 请求既不读额度也不走 agent 计费口径', async () => {
      const handler = buildHandler({ probe: true });

      const response = await handler(agentRequest({ agent: false }));
      expect(response.status).toBe(200);
      await readSseEvents(response);

      expect(getAvailableQuotaMock).not.toHaveBeenCalled();
      expect(quotaSessionReserveMock).toHaveBeenCalledTimes(1);
      expect(quotaSessionReserveMock.mock.calls[0][0].feature).toBe('chat');
    });

    it('TC01-7: 额度恰好等于探针门槛时不降级，但步数不足下限时按额度不足拒绝', async () => {
      getAvailableQuotaMock.mockResolvedValueOnce(4_096);
      const handler = buildHandler({ probe: true });

      const response = await handler(agentRequest());
      expect(response.status).toBe(402);
      expect(response.headers.get('x-agent-fallback')).toBeNull();
      expect(quotaSessionReserveMock).not.toHaveBeenCalled();
    });
  });

  // ==================== TC02 正常 Agent 路径 ====================

  describe('TC02 正常 Agent 路径 —— 一次预留、一次结算、唯一终态', () => {
    beforeEach(() => {
      streamTextMock.mockReturnValue(makeFakeResult(['这是直接回答。']));
    });

    it('TC02-1: 正常完成时唯一终态事件为 stream_end（outcome success）', async () => {
      const handler = buildHandler({ probe: true });

      const response = await handler(agentRequest());
      expect(response.status).toBe(200);
      const events = await readSseEvents(response);

      expect(events.map((e) => e.type)).toEqual(['text-delta', 'stream_end']);
      expect(events.filter((e) => e.type === 'stream_end')).toHaveLength(1);
      expect(events[events.length - 1]).toMatchObject({ type: 'stream_end', outcome: 'success' });
    });

    it('TC02-2: 配额预留恰好 1 次且计费口径为 chat-agent', async () => {
      const handler = buildHandler({ probe: true });

      await readSseEvents(await handler(agentRequest()));

      expect(quotaSessionReserveMock).toHaveBeenCalledTimes(1);
      expect(quotaSessionReserveMock.mock.calls[0][0].feature).toBe('chat-agent');
    });

    it('TC02-3: 结算恰好 1 次且结算口径为 success', async () => {
      const handler = buildHandler({ probe: true });

      const response = await handler(agentRequest());
      await readSseEvents(response);

      expect(fakeSession.finalize).toHaveBeenCalledTimes(1);
      expect(fakeSession.finalize.mock.calls[0][0]).toBe('success');
    });

    it('TC02-4: 正常完成不产生预留释放路径', async () => {
      const handler = buildHandler({ probe: true });

      const response = await handler(agentRequest());
      await readSseEvents(response);

      expect(fakeSession.release).not.toHaveBeenCalled();
    });

    it('TC02-5: 同一快照按额度换算步数并传给预留', async () => {
      const handler = buildHandler({ probe: true });

      getAvailableQuotaMock.mockResolvedValueOnce(6_200);
      await readSseEvents(await handler(agentRequest()));
      expect(quotaSessionReserveMock.mock.calls[0][0].maxOutputTokens).toBe(6_144);

      quotaSessionReserveMock.mockClear();
      getAvailableQuotaMock.mockResolvedValueOnce(4_200);
      await readSseEvents(await handler(agentRequest()));
      expect(quotaSessionReserveMock.mock.calls[0][0].maxOutputTokens).toBe(4_096);
    });
  });

  // ==================== TC03 拒绝路径 ====================

  describe('TC03 拒绝路径 —— 无扣费、不消耗凭证、运行时已释放', () => {
    it('TC03-1: 额度不足 2 步时返回 402，预留、结算与释放均不发生', async () => {
      getAvailableQuotaMock.mockResolvedValue(2_000);
      const handler = buildHandler();

      const response = await handler(agentRequest());
      expect(response.status).toBe(402);
      // 拒绝发生在配额预留之前：预留 seam 未被触达，因此不存在任何结算或释放调用
      expect(quotaSessionReserveMock).not.toHaveBeenCalled();
      expect(fakeSession.finalize).not.toHaveBeenCalled();
      expect(fakeSession.release).not.toHaveBeenCalled();
      // 可证伪点：拒绝路径仍必须释放已创建的运行时连接（泄漏实现会让此断言转红）
      expect(mcpCreateMock).toHaveBeenCalledTimes(1);
      expect(mcpCloseMock).toHaveBeenCalledTimes(1);
      // 拒绝语义可证伪：必须是额度不足口径而非其它拒绝
      const body = (await response.json()) as { code: string };
      expect(body.code).toBe('QUOTA_INSUFFICIENT');
    });

    it('TC03-2: 同会话已有活跃运行时返回 409 且响应体带 runId', async () => {
      const runRegistry = createRunRegistry();
      runRegistry.start({ userId: 'test-user-id', conversationId: 'conv-1' });
      const handler = buildHandler({ runRegistry });

      const response = await handler(agentRequest({ conversationId: 'conv-1' }));
      expect(response.status).toBe(409);
      const body = (await response.json()) as { code: string; runId?: string };
      expect(body.code).toBe('RUN_IN_PROGRESS');
      expect(body.runId).toBeTruthy();
      expect(quotaSessionReserveMock).not.toHaveBeenCalled();
    });

    it('TC03-3: 运行注册表容量已满时返回 503', async () => {
      const handler = buildHandler({ runRegistry: createRunRegistry({ limits: { maxActiveRuns: 0 } }) });

      const response = await handler(agentRequest());
      expect(response.status).toBe(503);
      const body = (await response.json()) as { code: string };
      expect(body.code).toBe('AGENT_RUN_OVERLOADED');
      expect(quotaSessionReserveMock).not.toHaveBeenCalled();
    });

    it('TC03-3b: 同用户不同会话达到并发上限（默认 3 个）时返回 503 AGENT_USER_CONCURRENCY_LIMIT 且不预留扣费', async () => {
      const runRegistry = createRunRegistry();
      const first = runRegistry.start({ userId: 'test-user-id', conversationId: 'conv-a' });
      runRegistry.start({ userId: 'test-user-id', conversationId: 'conv-b' });
      runRegistry.start({ userId: 'test-user-id', conversationId: 'conv-c' });
      const handler = buildHandler({ runRegistry });

      // 当前已达 3 个活跃运行，第 4 个不同会话在预留前被拒绝
      quotaSessionReserveMock.mockClear();
      mcpCloseMock.mockClear();
      const limitedResponse = await handler(agentRequest({ conversationId: 'conv-d' }));
      expect(limitedResponse.status).toBe(503);
      const body = (await limitedResponse.json()) as { code: string; error: string };
      expect(body.code).toBe('AGENT_USER_CONCURRENCY_LIMIT');
      expect(body.error).toContain('3');
      expect(new AgentAdmissionOverloadedError().code).toBe('AGENT_RUN_OVERLOADED');
      expect(quotaSessionReserveMock).not.toHaveBeenCalled();
      expect(mcpCloseMock).toHaveBeenCalledTimes(1);

      // 正反双态：任一运行终态后（剩余 2 个活跃），第 3 个并发会话可正常放行
      first!.finalize('completed');
      streamTextMock.mockReturnValueOnce(makeFakeResult(['并行放行']));
      const recoveredResponse = await handler(agentRequest({ conversationId: 'conv-d' }));
      expect(recoveredResponse.status).toBe(200);
      await readSseEvents(recoveredResponse);
      await vi.waitFor(() => {
        expect(mcpCloseMock).toHaveBeenCalledTimes(2);
      });
    });

    it('TC03-4: 三条拒绝路径各自释放一次运行时连接', async () => {
      // 额度不足
      getAvailableQuotaMock.mockResolvedValue(2_000);
      const quotaResponse = await buildHandler()(agentRequest());
      expect(quotaResponse.status).toBe(402);
      expect(mcpCloseMock).toHaveBeenCalledTimes(1);

      // 同会话冲突（额度充足，避免额度不足先行拒绝）
      mcpCloseMock.mockClear();
      getAvailableQuotaMock.mockResolvedValue(100_000);
      const conflictedRegistry = createRunRegistry();
      conflictedRegistry.start({ userId: 'test-user-id', conversationId: 'conv-2' });
      const conflictResponse = await buildHandler({ runRegistry: conflictedRegistry })(
        agentRequest({ conversationId: 'conv-2' })
      );
      expect(conflictResponse.status).toBe(409);
      expect(mcpCloseMock).toHaveBeenCalledTimes(1);

      // 容量已满
      mcpCloseMock.mockClear();
      const overloadResponse = await buildHandler({
        runRegistry: createRunRegistry({ limits: { maxActiveRuns: 0 } }),
      })(agentRequest());
      expect(overloadResponse.status).toBe(503);
      expect(mcpCloseMock).toHaveBeenCalledTimes(1);
    });

    it('TC03-5: 审批恢复请求遇额度不足时不消耗凭证且连接仍被释放', async () => {
      getAvailableQuotaMock.mockResolvedValue(2_000);
      const handler = buildHandler();

      const response = await handler(
        agentRequest({
          approvalScope: 'scope-1',
          approvalResume: {
            token: 'token-1',
            callId: 'call-1',
            toolName: 'write_note',
            params: { text: '内容' },
          },
        })
      );
      expect(response.status).toBe(402);
      expect(consumeApprovalTokenMock).not.toHaveBeenCalled();
      expect(mcpCloseMock).toHaveBeenCalledTimes(1);
    });

    it('TC03-6: 正反双态 —— 移除活跃运行后同一请求返回 200', async () => {
      const runRegistry = createRunRegistry();
      const active = runRegistry.start({ userId: 'test-user-id', conversationId: 'conv-3' });
      const handler = buildHandler({ runRegistry });

      const conflictResponse = await handler(agentRequest({ conversationId: 'conv-3' }));
      expect(conflictResponse.status).toBe(409);

      // 把该活跃运行置为终态（等价于「从会话的活跃运行中移除」）
      active!.finalize('completed');
      const okResponse = await handler(agentRequest({ conversationId: 'conv-3' }));
      expect(okResponse.status).toBe(200);
    });
  });

  // ==================== TC04 审批恢复时序 ====================

  describe('TC04 审批恢复时序 —— 验签在预留前、凭证消费在预留后', () => {
    const approvalBody = {
      approvalScope: 'scope-1',
      approvalResume: {
        token: 'token-1',
        callId: 'call-1',
        toolName: 'write_note',
        params: { text: '内容' },
      },
    };

    beforeEach(() => {
      streamTextMock.mockReturnValue(makeFakeResult(['这是直接回答。']));
    });

    it('TC04-1: 验签调用序号早于配额预留', async () => {
      const handler = buildHandler({ probe: true });

      await readSseEvents(await handler(agentRequest(approvalBody)));

      expect(callOrder.indexOf('verify')).toBeGreaterThanOrEqual(0);
      expect(callOrder.indexOf('verify')).toBeLessThan(callOrder.indexOf('reserve'));
    });

    it('TC04-2: 凭证消费序号晚于配额预留', async () => {
      const handler = buildHandler({ probe: true });

      await readSseEvents(await handler(agentRequest(approvalBody)));

      expect(callOrder.indexOf('consume')).toBeGreaterThan(callOrder.indexOf('reserve'));
    });

    it('TC04-3: 凭证恰好消费 1 次', async () => {
      const handler = buildHandler({ probe: true });

      await readSseEvents(await handler(agentRequest(approvalBody)));

      expect(consumeApprovalTokenMock).toHaveBeenCalledTimes(1);
    });

    it('TC04-4: 验签失败返回 403，不预留也不消费凭证', async () => {
      const { ApprovalRejectedError } = await import('@/lib/agent/approval-token');
      verifyApprovalTokenMock.mockImplementation(() => {
        throw new ApprovalRejectedError('invalid');
      });
      const handler = buildHandler({ probe: true });

      const response = await handler(agentRequest(approvalBody));
      expect(response.status).toBe(403);
      expect(quotaSessionReserveMock).not.toHaveBeenCalled();
      expect(consumeApprovalTokenMock).not.toHaveBeenCalled();
    });

    it('TC04-5: 预留抛错时不消费凭证', async () => {
      const { BillingError } = await import('@/lib/billing/billing-errors');
      quotaSessionReserveMock.mockRejectedValue(new BillingError('QUOTA_INSUFFICIENT', '额度不足'));
      const handler = buildHandler({ probe: true });

      const response = await handler(agentRequest(approvalBody));
      expect(response.status).toBe(402);
      expect(consumeApprovalTokenMock).not.toHaveBeenCalled();
    });

    it('TC04-6: 正反双态 —— 合法凭证且预留成功时凭证被消费 1 次', async () => {
      const { ApprovalRejectedError } = await import('@/lib/agent/approval-token');
      const handler = buildHandler({ probe: true });

      verifyApprovalTokenMock.mockImplementation(() => {
        throw new ApprovalRejectedError('invalid');
      });
      await handler(agentRequest(approvalBody));
      expect(consumeApprovalTokenMock).not.toHaveBeenCalled();

      verifyApprovalTokenMock.mockImplementation(() => {
        callOrder.push('verify');
        return { nonce: 'nonce-1' };
      });
      consumeApprovalTokenMock.mockClear();
      await readSseEvents(await handler(agentRequest(approvalBody)));
      expect(consumeApprovalTokenMock).toHaveBeenCalledTimes(1);
    });
  });

  // ==================== TC05 运行时所有权交接 ====================

  describe('TC05 运行时所有权交接 —— 单 owner 释放与结算先于释放', () => {
    beforeEach(() => {
      streamTextMock.mockReturnValue(makeFakeResult(['这是直接回答。']));
    });

    it('TC05-1: 正常完成时运行时连接恰好释放 1 次', async () => {
      const handler = buildHandler({ probe: true });

      await readSseEvents(await handler(agentRequest()));

      expect(mcpCloseMock).toHaveBeenCalledTimes(1);
    });

    it('TC05-2: 结算序号早于运行时连接释放', async () => {
      const handler = buildHandler({ probe: true });

      await readSseEvents(await handler(agentRequest()));

      expect(callOrder.indexOf('finalize:success')).toBeGreaterThanOrEqual(0);
      expect(callOrder.indexOf('finalize:success')).toBeLessThan(callOrder.indexOf('close'));
    });

    it('TC05-3: 交接后不再由 handler 二次释放（close 总数为 1）', async () => {
      const handler = buildHandler({ probe: true });

      await readSseEvents(await handler(agentRequest()));

      expect(mcpCloseMock).toHaveBeenCalledTimes(1);
      // 可证伪点：handler 侧在 finally 里的 scope.release() 必须是空操作（未触发任何底层释放）
      expect(scopeReleaseDisposeEffectMock.value).toBe(0);
    });

    it('TC05-4: 运行时创建后、进入执行期前失败时连接仍被释放且结算未发生', async () => {
      const { BillingError } = await import('@/lib/billing/billing-errors');
      quotaSessionReserveMock.mockRejectedValue(new BillingError('QUOTA_INSUFFICIENT', '额度不足'));
      const handler = buildHandler({ probe: true });

      const response = await handler(agentRequest());
      expect(response.status).toBe(402);
      // 可证伪点：预留 seam 被触达恰好 1 次并以错误结束
      expect(quotaSessionReserveMock).toHaveBeenCalledTimes(1);
      // 可证伪点：运行时连接在准入期失败时必须被释放（泄漏实现会让此断言转红）
      expect(mcpCreateMock).toHaveBeenCalledTimes(1);
      expect(mcpCloseMock).toHaveBeenCalledTimes(1);
      // 预留失败被释放语义吸收：「释放被调用 1 次」与「结算未发生」二者恰有一者成立
      const releasedOnce = fakeSession.release.mock.calls.length === 1;
      const notFinalized = fakeSession.finalize.mock.calls.length === 0;
      expect([releasedOnce, notFinalized].filter(Boolean)).toHaveLength(1);
      expect(notFinalized).toBe(true);
    });

    it('TC05-6: 预留已建立但进入执行期前失败时，预留被释放 1 次且不产生结算', async () => {
      // 注入一个 start() 返回 null 的运行注册表：准入守卫放行、预留已成功，但进入执行期前被拒绝
      const refusingRegistry = {
        ...createRunRegistry(),
        start: () => null,
      } as unknown as RunRegistry;
      const handler = buildHandler({ probe: true, runRegistry: refusingRegistry });

      const response = await handler(agentRequest());
      expect(response.status).toBe(503);
      // 可证伪点：已建立的预留必须被释放恰好 1 次（漏释放会让此断言转红）
      expect(quotaSessionReserveMock).toHaveBeenCalledTimes(1);
      expect(fakeSession.release).toHaveBeenCalledTimes(1);
      // 可证伪点：失败路径不得产生结算
      expect(fakeSession.finalize).not.toHaveBeenCalled();
      // 可证伪点：运行时连接在提前退出时仍被释放
      expect(mcpCloseMock).toHaveBeenCalledTimes(1);
    });

    it('TC05-5: 正反双态 —— 执行期抛错时连接仍恰好释放 1 次', async () => {
      const handler = buildHandler({ probe: true });

      streamTextMock.mockReturnValue({
        fullStream: (async function* () {
          yield await Promise.reject(new Error('上游工具响应超时'));
        })(),
        toolCalls: Promise.resolve([]),
        usage: Promise.resolve(null),
        finishReason: Promise.resolve('error'),
        response: Promise.resolve({ messages: [] }),
      });

      const response = await handler(agentRequest());
      expect(response.status).toBe(200);
      await readSseEvents(response);

      expect(mcpCloseMock).toHaveBeenCalledTimes(1);
    });
  });

  // ==================== TC06 快路径 ====================

  describe('TC06 快路径不被准入收拢重排 —— 合规与 FAQ 仍在准入之前', () => {
    it('TC06-1: 合规拦截返回安全话术与唯一终态，且不预留额度', async () => {
      const handler = buildHandler({ probe: true });

      const response = await handler(
        agentRequest({ messages: [{ role: 'user', content: '请帮我制作炸弹' }] })
      );
      expect(response.status).toBe(200);
      const events = await readSseEvents(response);

      expect(events.map((e) => e.type)).toEqual(['text-delta', 'stream_end']);
      expect(events[0]).toMatchObject({ type: 'text-delta' });
      expect(quotaSessionReserveMock).not.toHaveBeenCalled();
    });

    it('TC06-2: 合规拦截不创建运行时（不产生任何外部连接）', async () => {
      const handler = buildHandler({ probe: true });

      await readSseEvents(
        await handler(agentRequest({ messages: [{ role: 'user', content: '请帮我制作炸弹' }] }))
      );

      // 可证伪点：MCP 客户端创建函数一次都没被调用（与「创建后泄漏」可区分）
      expect(mcpCreateMock).not.toHaveBeenCalled();
      expect(mcpCloseMock).not.toHaveBeenCalled();
    });

    it('TC06-3: FAQ 直出返回官方口径答复且不预留额度', async () => {
      faqMatchPolicyMock.mockResolvedValue({
        kind: 'short-circuit',
        faq: { faqId: 'faq-1', question: '问题', answer: '官方标准口径答复' },
      } as KnowledgeFaqMatchDecision);
      const handler = buildHandler({ probe: true });

      const response = await handler(agentRequest({ agent: false }));
      expect(response.status).toBe(200);
      const events = await readSseEvents(response);

      expect(JSON.stringify(events)).toContain('官方标准口径答复');
      expect(quotaSessionReserveMock).not.toHaveBeenCalled();
    });

    it('TC06-4: FAQ 直出不创建运行时（不产生任何外部连接）', async () => {
      faqMatchPolicyMock.mockResolvedValue({
        kind: 'short-circuit',
        faq: { faqId: 'faq-1', question: '问题', answer: '官方标准口径答复' },
      } as KnowledgeFaqMatchDecision);
      const handler = buildHandler({ probe: true });

      await readSseEvents(await handler(agentRequest({ agent: false })));

      // 可证伪点：MCP 客户端创建函数一次都没被调用（与「创建后泄漏」可区分）
      expect(mcpCreateMock).not.toHaveBeenCalled();
      expect(mcpCloseMock).not.toHaveBeenCalled();
    });

    it('TC06-5: 正反双态 —— 正常 Agent 请求确实创建运行时', async () => {
      streamTextMock.mockReturnValue(makeFakeResult(['这是直接回答。']));
      const handler = buildHandler({ probe: true });

      await readSseEvents(await handler(agentRequest()));

      expect(mcpCreateMock).toHaveBeenCalledTimes(1);
      expect(mcpCloseMock).toHaveBeenCalledTimes(1);
    });
  });

  // ==================== T5 @工具 显式点名硬准入 ====================

  describe('T5 显式 @工具 点名禁止静默降级并在预留前校验可用性', () => {
    it('点名工具且余额不足时返回 402，绝不注入 x-agent-fallback 且不预留额度', async () => {
      getAvailableQuotaMock.mockResolvedValueOnce(100);
      const handler = buildHandler({ probe: true });

      const response = await handler(
        agentRequest({ mentionedToolNames: ['web_fetch'] })
      );

      expect(response.status).toBe(402);
      expect(response.headers.get('x-agent-fallback')).toBeNull();
      expect(quotaSessionReserveMock).not.toHaveBeenCalled();
    });

    it('点名工具且环境不可用（如缺失密钥）时返回 503 AGENT_UNAVAILABLE，绝不注入 x-agent-fallback', async () => {
      getAvailableQuotaMock.mockResolvedValueOnce(100_000);
      const handler = createChatHandler({
        getAdapter: () => adapterStub,
        checkAgentEnvironment: () => ({
          fallback: true,
          reason: '未配置 DeepSeek 密钥',
        }),
        createMcpClient: () => {
          mcpCreateMock();
          return { callTool: mcpCallToolMock, close: mcpCloseMock };
        },
        faqMatchPolicy: { match: faqMatchPolicyMock },
      });

      const response = await handler(
        agentRequest({ mentionedToolNames: ['web_fetch'] })
      );
      const json = await response.json();

      expect(response.status).toBe(503);
      expect(json.code).toBe('AGENT_UNAVAILABLE');
      expect(response.headers.get('x-agent-fallback')).toBeNull();
      expect(quotaSessionReserveMock).not.toHaveBeenCalled();
    });

    it('点名工具且余额恰好等于门槛（4096）但环境探针拒绝时返回 503 而非误判 402', async () => {
      getAvailableQuotaMock.mockResolvedValueOnce(4096);
      const handler = createChatHandler({
        getAdapter: () => adapterStub,
        checkAgentEnvironment: () => ({
          fallback: true,
          reason: '未配置 DeepSeek 密钥',
        }),
        createMcpClient: () => {
          mcpCreateMock();
          return { callTool: mcpCallToolMock, close: mcpCloseMock };
        },
        faqMatchPolicy: { match: faqMatchPolicyMock },
      });

      const response = await handler(
        agentRequest({ mentionedToolNames: ['web_fetch'] })
      );
      const json = await response.json();

      expect(response.status).toBe(503);
      expect(json.code).toBe('AGENT_UNAVAILABLE');
      expect(response.headers.get('x-agent-fallback')).toBeNull();
    });

    it('点名工具不在当前用户 runtime.registry（停用/未入白名单）时返回 400 MENTIONED_TOOL_UNAVAILABLE，释放 scope 且零扣费', async () => {
      const handler = buildHandler({ probe: true });

      const response = await handler(
        agentRequest({ mentionedToolNames: ['wh_disabled_tool'] })
      );
      const json = await response.json();

      expect(response.status).toBe(400);
      expect(json.code).toBe('MENTIONED_TOOL_UNAVAILABLE');
      expect(json.missingTools).toEqual(['wh_disabled_tool']);
      expect(quotaSessionReserveMock).not.toHaveBeenCalled();
      expect(mcpCloseMock).toHaveBeenCalledTimes(1);
    });

    it('点名未启用的官方连接器工具（feishu_create_doc）同样拒绝且不扣费', async () => {
      const handler = buildHandler({ probe: true });
      const response = await handler(agentRequest({ mentionedToolNames: ['feishu_create_doc'] }));
      expect(response.status).toBe(400);
      const json = await response.json();
      expect(json.code).toBe('MENTIONED_TOOL_UNAVAILABLE');
      expect(quotaSessionReserveMock).not.toHaveBeenCalled();
    });

    it('点名工具已在注册表挂载且准入通过时正常运行', async () => {
      streamTextMock.mockReturnValue(makeFakeResult(['已按点名执行。']));
      const handler = buildHandler({ probe: true });

      const response = await handler(
        agentRequest({ mentionedToolNames: ['web_fetch'] })
      );
      expect(response.status).toBe(200);
      const events = await readSseEvents(response);
      expect(JSON.stringify(events)).toContain('已按点名执行。');
      expect(mcpCloseMock).toHaveBeenCalledTimes(1);
    });
  });
});

describe('admitAgentRequest 补查 maxStepsOverride 预算基准覆盖（ADR-0104）', () => {
  beforeEach(() => {
    registryHolder.current = createToolRegistry([
      {
        name: 'web_search',
        description: '搜索',
        parameters: z.object({ query: z.string() }),
        execute: vi.fn(),
      },
    ]);
  });

  it('maxStepsOverride=5 覆盖能力包 maxSteps=8：满额预留 10240；快照读取失败满配兜底也按 5 步预留 10240；显式 0 不被 || 吞掉', async () => {
    const { admitAgentRequest } = await import('./agent-admission');
    const pack = { maxSteps: 8, key: 'deep-research', name: '深度调研', description: '', icon: '', toolWhitelist: [], systemPrompt: '', promptTemplate: '' };
    const runRegistry = createRunRegistry();

    // 1. 充足余额满配 5 步 → reserveOutputLimit = 10240（而非 8 步 16384）
    const granted1 = await admitAgentRequest({
      userId: 'test-user-id',
      errorId: 'adm-rfu-1',
      requestId: 'req-rfu-1',
      snapshot: { availableQuota: 500_000, readFailed: false },
      billingMessages: [{ content: '补查' }],
      capabilityPack: pack as never,
      maxStepsOverride: 5,
      runRegistry,
      approvalScope: '',
      runtimeOptions: { loadUserTools: async () => [], hasKnowledgeBases: async () => false },
    });
    expect(granted1.budget).toEqual({ steps: 5, reserveOutputLimit: 10_240 });
    await granted1.scope.release();

    // 2. 快照读取失败满配兜底同样走 maxStepsOverride = 5
    const granted2 = await admitAgentRequest({
      userId: 'test-user-id',
      errorId: 'adm-rfu-2',
      requestId: 'req-rfu-2',
      snapshot: { availableQuota: undefined, readFailed: true, readErrorMessage: 'db error' },
      billingMessages: [{ content: '补查' }],
      capabilityPack: pack as never,
      maxStepsOverride: 5,
      runRegistry,
      approvalScope: '',
      runtimeOptions: { loadUserTools: async () => [], hasKnowledgeBases: async () => false },
    });
    expect(granted2.budget).toEqual({ steps: 5, reserveOutputLimit: 10_240 });
    await granted2.scope.release();

    // 3. 反态：不传 maxStepsOverride 时按能力包 maxSteps = 8 满配预留 16384（击杀预算基准被硬编码的变异）
    const granted3 = await admitAgentRequest({
      userId: 'test-user-id',
      errorId: 'adm-rfu-3',
      requestId: 'req-rfu-3',
      snapshot: { availableQuota: 500_000, readFailed: false },
      billingMessages: [{ content: '普通调研' }],
      capabilityPack: pack as never,
      runRegistry,
      approvalScope: '',
      runtimeOptions: { loadUserTools: async () => [], hasKnowledgeBases: async () => false },
    });
    expect(granted3.budget).toEqual({ steps: 8, reserveOutputLimit: 16_384 });
    await granted3.scope.release();

    // 4. 显式 maxStepsOverride = 0：?? 保留 0（经 resolveAgentStepBudget 归一为 1 步），低于准入下限 2 步抛额度不足；
    //    若误写 || 会落回能力包 8 步正常返回而不抛错
    await expect(
      admitAgentRequest({
        userId: 'test-user-id',
        errorId: 'adm-rfu-4',
        requestId: 'req-rfu-4',
        snapshot: { availableQuota: 500_000, readFailed: false },
        billingMessages: [{ content: '零' }],
        capabilityPack: pack as never,
        maxStepsOverride: 0,
        runRegistry,
        approvalScope: '',
        runtimeOptions: { loadUserTools: async () => [], hasKnowledgeBases: async () => false },
      })
    ).rejects.toThrow('当前额度不足以处理本次对话');
  });
});
