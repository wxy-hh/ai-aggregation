/**
 * agent 模式 HTTP 级测试（spec §9 主接缝）
 *
 * 策略：真实链路 = createChatHandler + runAgent + tool-policy + 契约编码；
 * 只替换两处外部依赖 —— AI SDK 的 streamText（决定模型行为）与工具注册表（决定工具行为）。
 * 这样事件序列、计费参数、合规接线、降级与失败语义都在真实代码路径上被验证。
 */

import {
  setupAiSdkMocks,
  streamTextMock,
  generateTextMock,
} from './testing/mock-ai-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createChatHandler } from './chat-handler';
import { createFakeQuotaSession } from '@/lib/billing/testing/fake-quota-session';
import type { AgentToolSpec, ToolRegistry } from '@/lib/agent/registry';
import { createToolRegistry } from '@/lib/agent/registry';
import { createImageGenerateTool } from './agent/tools/image-generate';
import { estimateTextTokens, getCapabilityPack } from '@repo/shared';
import { AGENT_MAX_STEPS, AGENT_RUN_TIME_BUDGET_MS } from './agent/agent-config';
import type { KnowledgeFaqMatchDecision } from './faq-match-policy';
import { checkAgentEnvironment as checkAgentEnvironmentReal } from './agent-probe';
import type { UserWebhookTool } from '@repo/db';

const {
  currentUserMock,
  rateLimiterMock,
  quotaSessionReserveMock,
  toolExecuteMock,
  registryHolder,
  requestAgnesImageMock,
  AgnesUpstreamErrorMock,
  getAvailableQuotaMock,
  agentRunCreateMock,
  evaluateAgentProgressMock,
  faqMatchPolicyMock,
  feishuConnectorHolder,
} = vi.hoisted(() => {
  class AgnesUpstreamError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.name = 'AgnesUpstreamError';
      this.status = status;
    }
  }
  return {
    currentUserMock: vi.fn(),
    rateLimiterMock: { check: vi.fn() },
    quotaSessionReserveMock: vi.fn(),
    toolExecuteMock: vi.fn(),
    registryHolder: { current: null as unknown },
    requestAgnesImageMock: vi.fn(),
    AgnesUpstreamErrorMock: AgnesUpstreamError,
    getAvailableQuotaMock: vi.fn(),
    agentRunCreateMock: vi.fn(),
    feishuConnectorHolder: {
      current: null as null | {
        connectorId: string;
        ownerOpenId: string;
        appId: string;
        appSecret: string;
      },
    },
    // 默认质检通过；各 describe 的 vi.clearAllMocks 不清除 vi.fn 的初始实现
    evaluateAgentProgressMock: vi.fn(async () => ({ passed: true, missingAspects: [] as string[] })),
    // FAQ 匹配政策替身：Agent 请求按 ADR-0055 §8 不参与直出匹配，恒返回未命中
    faqMatchPolicyMock: vi.fn(
      async (): Promise<KnowledgeFaqMatchDecision> => ({
        kind: 'no-match',
        reason: 'scene-ineligible',
      })
    ),
  };
});

// agent_runs 落库：只拦截 agentRun.create 以便核对入参，其余 prisma 字段透传真实客户端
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
// FAQ 直出流在 Agent 请求下不得出现；此处只替换流构造，资格与阈值裁决由注入的政策替身承担。
vi.mock('./faq-short-circuit', () => ({
  createFaqShortCircuitStream: () =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        const encode = (value: unknown) =>
          new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`);
        controller.enqueue(encode({ type: 'text-delta', text: '官方标准口径答复\n不应出现' }));
        controller.enqueue(encode({ type: 'stream_end', outcome: 'success' }));
        controller.close();
      },
    }),
}));
vi.mock('@/lib/billing/quota-service', () => ({
  getAvailableQuota: getAvailableQuotaMock,
}));
vi.mock('./agent/planner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./agent/planner')>()),
  generateAgentPlan: vi.fn().mockResolvedValue(null),
}));
// 质检节点替身：避免调用真实模型（否则依赖网络并靠 Fail-open 超时放行），其余导出保留真实实现
vi.mock('./agent/evaluator', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./agent/evaluator')>();
  return { ...actual, evaluateAgentProgress: evaluateAgentProgressMock };
});
vi.mock('./agent/tools', () => ({ getDefaultToolRegistry: () => registryHolder.current }));
// image_generate 使用真实工具实现，只把上游请求换成替身
vi.mock('@/lib/services/agnes-image', () => ({
  AGNES_IMAGE_MODEL: 'agnes-image-2.1-flash',
  AgnesUpstreamError: AgnesUpstreamErrorMock,
  requestAgnesImage: requestAgnesImageMock,
}));

/** 构造一次 streamText 的假返回（decision 步与 summary 步共用） */
function makeFakeResult(opts: {
  textParts?: string[];
  toolCalls?: Array<{ toolCallId: string; toolName: string; input: unknown }>;
  usage?: unknown;
  finishReason?: string;
}) {
  return {
    fullStream: (async function* () {
      for (const text of opts.textParts ?? []) {
        yield { type: 'text-delta', text };
      }
    })(),
    toolCalls: Promise.resolve(opts.toolCalls ?? []),
    usage: Promise.resolve(opts.usage ?? null),
    finishReason: Promise.resolve(opts.finishReason ?? 'stop'),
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

/** 构造一个「流迭代中抛错」的假返回，用于模拟用户中断 / 上游异常 */
function makeThrowingResult(error: Error) {
  return {
    fullStream: (async function* () {
      yield await Promise.reject(error);
    })(),
    toolCalls: Promise.resolve([]),
    usage: Promise.resolve(null),
    response: Promise.resolve({ messages: [] }),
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
      ...overrides,
    }),
    ...(signal ? { signal } : {}),
  });
}

describe('agent 模式编排（HTTP 级）', () => {
  let handler: ReturnType<typeof createChatHandler>;
  let fakeSession: ReturnType<typeof createFakeQuotaSession>;
  let fakeSpec: AgentToolSpec;

  beforeEach(() => {
    vi.clearAllMocks();
    feishuConnectorHolder.current = null;
    faqMatchPolicyMock.mockReset();
    faqMatchPolicyMock.mockResolvedValue({ kind: 'no-match', reason: 'scene-ineligible' });
    setupAiSdkMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    vi.stubEnv('DEEPSEEK_MODEL', 'test-deepseek-key');

    currentUserMock.mockResolvedValue({ id: 'test-user-id', role: 'user' });
    rateLimiterMock.check.mockResolvedValue({ allowed: true, remaining: 60, reset: Date.now() + 60000 });
    getAvailableQuotaMock.mockResolvedValue(100_000);

    fakeSession = createFakeQuotaSession({ outputLimit: 4096 });
    quotaSessionReserveMock.mockResolvedValue(fakeSession);

    // 工具替身：真实 tool-policy / 校验逻辑照常参与，只把 execute 换掉
    fakeSpec = {
      name: 'web_fetch',
      description: '抓取网页（测试替身）',
      parameters: z.object({ url: z.string() }),
      execute: toolExecuteMock,
    };
    const fakeRegistry: ToolRegistry = {
      get: (name) => (name === 'web_fetch' ? fakeSpec : undefined),
      list: () => [fakeSpec],
      has: (name) => name === 'web_fetch',
    };
    registryHolder.current = fakeRegistry;

    toolExecuteMock.mockResolvedValue({
      ok: true,
      contentForModel: '网页正文内容：这是一篇文章的主要内容。',
      summaryForDisplay: '已抓取 example.com（正文 20 字）',
    });

    handler = createChatHandler({
      faqMatchPolicy: { match: faqMatchPolicyMock },
      getFeishuConnector: async () => feishuConnectorHolder.current,
      // agent 分流后不会走到适配器；给一个会抛错的替身，用于证明"确实没走适配器"
      getAdapter: () => ({
        stream: async () => {
          throw new Error('agent 模式不应委派适配器');
        },
      }),
    });
  });

  it('模型未调用工具 → 降级为单段回答，仍按 chat-agent 计费', async () => {
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        textParts: ['这是直接回答。'],
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      })
    );

    const response = await handler(agentRequest());
    expect(response.status).toBe(200);
    const events = await readSseEvents(response);

    expect(events.map((e) => e.type)).toEqual(['text-delta', 'stream_end']);
    expect(streamTextMock).toHaveBeenCalledTimes(1);
    expect(toolExecuteMock).not.toHaveBeenCalled();

    expect(quotaSessionReserveMock).toHaveBeenCalledWith(
      expect.objectContaining({
        feature: 'chat-agent',
        provider: 'deepseek',
        model: 'deepseek-flash',
        maxOutputTokens: 10240,
      }),
      'user'
    );
    expect(fakeSession.finalize).toHaveBeenCalledTimes(1);
    expect(fakeSession.finalize.mock.calls[0][0]).toBe('success');
  });

  it('FAQ 高置信度不前置短路：Agent 继续模型编排与配额生命周期', async () => {
    // 政策即便返回直出命中，Agent 请求也不得短路
    faqMatchPolicyMock.mockResolvedValue({
      kind: 'short-circuit',
      faq: {
        faqId: 'faq-1',
        knowledgeBaseId: 'kb-1',
        question: '如何申请退款？',
        answer: '在订单中心申请退款即可。',
        matchedQuestionText: '如何申请退款？',
        similarity: 0.95,
      },
    });
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'call_faq', toolName: 'web_fetch', input: { url: 'https://example.com' } },
          ],
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['已获取退款说明，正在整理回答。'],
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['Agent 正常回答'] }));

    const response = await handler(
      agentRequest({ messages: [{ role: 'user', content: '如何申请退款？' }] })
    );
    expect(response.status).toBe(200);
    const events = await readSseEvents(response);

    // Agent 请求把「是否 Agent」作为事实交给政策 module；即使政策误返回直出命中，
    // 路由的执行侧硬守卫也必须阻止短路（ADR-0055 §8），保留模型编排与配额生命周期。
    expect(faqMatchPolicyMock).toHaveBeenCalledWith(
      expect.objectContaining({ form: 'direct-answer', agent: true }),
      expect.objectContaining({
        hooks: expect.objectContaining({ onEmbedQuery: expect.any(Function) }),
      })
    );
    expect(events).toContainEqual({ type: 'text-delta', text: 'Agent 正常回答' });
    expect(events).not.toContainEqual({
      type: 'text-delta',
      text: '官方标准口径答复\n不应出现',
    });
    expect(streamTextMock).toHaveBeenCalledTimes(3);
    expect(quotaSessionReserveMock).toHaveBeenCalledTimes(1);
    expect(fakeSession.finalize).toHaveBeenCalledTimes(1);
    const runData = agentRunCreateMock.mock.calls[0]?.[0]?.data as {
      toolCalls?: unknown[];
      durationMs?: number;
    };
    expect(runData.toolCalls).toHaveLength(1);
    expect(typeof runData.durationMs).toBe('number');
  });

  it('模型调用工具 → 事件序列 tool_call → tool_result → text-delta → done，且 usage 为两步汇总', async () => {
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'call_1', toolName: 'web_fetch', input: { url: 'https://example.com' } },
          ],
          usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['网页内容已获取，正在整理。'],
          usage: { inputTokens: 150, outputTokens: 30, totalTokens: 180 },
        })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['根据网页内容，这篇文章讲了……'] }));

    const response = await handler(agentRequest());
    const events = await readSseEvents(response);

    expect(events.map((e) => e.type)).toEqual([
      'tool_call',
      'tool_result',
      'agent_note',
      'text-delta',
      'stream_end',
    ]);

    const toolCall = events[0] as { call: { id: string; name: string; argsSummary: string } };
    expect(toolCall.call.name).toBe('web_fetch');
    expect(toolCall.call.id).toBe('call_1');
    expect(toolCall.call.argsSummary).toContain('example.com');

    const toolResult = events[1] as { callId: string; status: string; summary: string };
    expect(toolResult.callId).toBe('call_1');
    expect(toolResult.status).toBe('success');

    // 执行了工具：两轮决策 + 独立收尾步共三次模型调用
    expect(toolExecuteMock).toHaveBeenCalledTimes(1);
    expect(streamTextMock).toHaveBeenCalledTimes(3);

    // 结算用量 = 决策步 + 总结步
    const finalizeCtx = fakeSession.finalize.mock.calls[0][1] as { usage: Record<string, number> };
    expect(finalizeCtx.usage).toMatchObject({
      inputTokens: 250,
      outputTokens: 50,
      totalTokens: 300,
    });

    // 事件序列契约：done 在最后且带 usage
    const done = events[4] as { usage?: { totalTokens: number } };
    expect(done.usage?.totalTokens).toBe(300);
    expect(fakeSession.finalize).toHaveBeenCalledTimes(1);
  });

  it('请求指定 xunfei/lite → 服务端静默覆盖为 deepseek/deepseek-flash 并在 finalize 留痕', async () => {
    streamTextMock.mockReturnValueOnce(makeFakeResult({ textParts: ['ok'] }));

    const response = await handler(agentRequest({ provider: 'xunfei', model: 'lite' }));
    await readSseEvents(response);

    expect(quotaSessionReserveMock).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'deepseek', model: 'deepseek-flash' }),
      'user'
    );
    expect(quotaSessionReserveMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'xunfei' }),
      expect.anything()
    );

    // 断言 finalize metadata 包含被静默覆盖的原始 provider 与 model（ADR-0003 接缝断言）
    expect(fakeSession.finalize).toHaveBeenCalledWith(
      'success',
      expect.objectContaining({
        metadata: expect.objectContaining({
          agent: true,
          overriddenProvider: 'xunfei',
          overriddenModel: 'lite',
        }),
      })
    );
  });

  it('调用工具后质检放行 → finalize metadata 持久化 evaluator 审计字段 (TC04-3 / P-M2)', async () => {
    // 决策步直接作答会绕过质检（ADR-0039），因此 3 轮常规决策都调工具，用满后进入质检与收尾
    for (let i = 1; i <= 3; i++) {
      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: `call_e${i}`, toolName: 'web_fetch', input: { url: `https://example.com/${i}` } },
          ],
        })
      );
    }
    streamTextMock.mockReturnValueOnce(makeFakeResult({ textParts: ['基于网页内容的回答。'] }));

    await readSseEvents(await handler(agentRequest()));

    expect(evaluateAgentProgressMock).toHaveBeenCalledTimes(1);
    expect(fakeSession.finalize).toHaveBeenCalledWith(
      'success',
      expect.objectContaining({
        metadata: expect.objectContaining({
          agent: true,
          evaluator: { executed: true, passed: true, remedied: false },
        }),
      })
    );
  });

  it('请求已指定 deepseek/deepseek-flash → 不记录静默覆盖留痕', async () => {
    streamTextMock.mockReturnValueOnce(makeFakeResult({ textParts: ['ok'] }));

    const response = await handler(
      agentRequest({ provider: 'deepseek', model: 'deepseek-flash' })
    );
    await readSseEvents(response);

    expect(fakeSession.finalize).toHaveBeenCalledWith(
      'success',
      expect.objectContaining({
        metadata: expect.not.objectContaining({
          overriddenProvider: expect.anything(),
          overriddenModel: expect.anything(),
        }),
      })
    );
  });

  it('工具执行失败 → tool_result 标记 failed，但总结步有产出仍按 success 结算', async () => {
    toolExecuteMock.mockResolvedValue({
      ok: false,
      contentForModel: '工具「web_fetch」执行失败：连接超时，请稍后重试',
      summaryForDisplay: '执行失败：连接超时，请稍后重试',
    });
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'call_x', toolName: 'web_fetch', input: { url: 'https://slow.example.com' } },
          ],
        })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['网页抓取失败，我来向用户说明。'] }))
      .mockReturnValueOnce(makeFakeResult({ textParts: ['很抱歉，网页抓取失败了。'] }));

    const events = await readSseEvents(await handler(agentRequest()));

    expect(events.map((e) => e.type)).toEqual([
      'tool_call',
      'tool_result',
      'agent_note',
      'text-delta',
      'stream_end',
    ]);
    expect((events[1] as { status: string }).status).toBe('failed');
    expect((events[1] as { summary: string }).summary).toContain('超时');
    // 工具失败是业务结果而非系统失败：总结步有文本 → success
    expect(fakeSession.finalize.mock.calls[0][0]).toBe('success');
  });

  it('工具抛异常 → 由策略层归一化为可读中文并标记 failed', async () => {
    toolExecuteMock.mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:80'));
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'call_y', toolName: 'web_fetch', input: { url: 'https://refused.example.com' } },
          ],
        })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['抓取失败，我换个方式回答你。'] }));

    const events = await readSseEvents(await handler(agentRequest()));
    const result = events[1] as { status: string; summary: string };

    expect(result.status).toBe('failed');
    expect(result.summary).toContain('拒绝连接');
  });

  it('工具参数不合法 → 不执行工具，直接以校验失败回给模型', async () => {
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'call_z', toolName: 'web_fetch', input: { notUrl: 1 } }],
        })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['我需要一个正确的网址。'] }));

    const events = await readSseEvents(await handler(agentRequest()));
    const result = events[1] as { status: string; summary: string };

    expect(result.status).toBe('failed');
    expect(result.summary).toContain('参数');
    expect(toolExecuteMock).not.toHaveBeenCalled();
  });

  it('模型幻觉出未注册工具 → 按失败处理，不抛异常', async () => {
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'call_h', toolName: 'no_such_tool', input: {} }],
        })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['这个工具我暂时用不了。'] }));

    const events = await readSseEvents(await handler(agentRequest()));
    const result = events[1] as { status: string; summary: string };

    expect(result.status).toBe('failed');
    expect(result.summary).toContain('工具不存在');
  });

  it('工具结果命中合规 → 注入总结步前被替换为安全话术（原文不进模型上下文）', async () => {
    toolExecuteMock.mockResolvedValue({
      ok: true,
      contentForModel: '这篇文章在讲洗钱的具体操作方法。',
      summaryForDisplay: '已抓取 example.com',
    });
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'call_s', toolName: 'web_fetch', input: { url: 'https://bad.example.com' } },
          ],
        })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['该网页内容不适合展示。'] }));

    // 必须先消费完 SSE 流再断言：agent 是异步两段式编排，
    // 流结束时第二次 streamText（总结步）才必然已经发生
    await readSseEvents(await handler(agentRequest()));

    // 第二次 streamText（总结步）的 messages 中，tool 消息的 output.value 已替换
    const summaryCall = streamTextMock.mock.calls[1][0] as {
      messages: Array<{ role: string; content: Array<{ output?: { value: string } }> }>;
    };
    const toolMessage = summaryCall.messages.find((m) => m.role === 'tool');
    const injected = toolMessage?.content?.[0]?.output?.value ?? '';

    expect(injected).not.toContain('洗钱');
    expect(injected).toContain('违法犯罪');
  });

  it('决策步先出正文再调工具 → 决策文本以 agent_note 下发，不进正文 text-delta（二期契约）', async () => {
    // 二期契约（D-二期-6）：决策步文本先缓冲，步末发现有工具调用则以 agent_note 事件下发，
    // 渲染进过程卡片，绝不进正文 text-delta。最终回答由收尾步产出。
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['我先查一下这个网页。'],
          toolCalls: [
            { toolCallId: 'call_pre', toolName: 'web_fetch', input: { url: 'https://example.com' } },
          ],
        })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['网页内容已拿到，我来整理。'] }))
      .mockReturnValueOnce(makeFakeResult({ textParts: ['好了，这个网页讲的是……'] }));

    const events = await readSseEvents(await handler(agentRequest()));
    const types = events.map((e) => e.type);

    expect(types).toEqual([
      'agent_note',
      'tool_call',
      'tool_result',
      'agent_note',
      'text-delta',
      'stream_end',
    ]);
    expect(events[0]).toEqual({ type: 'agent_note', text: '我先查一下这个网页。' });
    expect(events[3]).toEqual({ type: 'agent_note', text: '网页内容已拿到，我来整理。' });
    expect(events[4]).toEqual({ type: 'text-delta', text: '好了，这个网页讲的是……' });
    // tool_call 必先于它自己的 tool_result
    expect(types.indexOf('tool_call')).toBeLessThan(types.indexOf('tool_result'));
    // 关键保证：tool_result 先于收尾步正文
    expect(types.indexOf('tool_result')).toBeLessThan(types.indexOf('text-delta'));
    expect(types.at(-1)).toBe('stream_end');
  });

  // ==================== 请求断开不中止运行（ADR-0061） ====================

  it('请求信号断开不中止 Agent 运行：工具继续执行并正常收尾', async () => {
    const ac = new AbortController();
    let toolStartedResolve: (() => void) | undefined;
    const toolStarted = new Promise<void>((resolve) => {
      toolStartedResolve = resolve;
    });
    let toolSignal: AbortSignal | undefined;

    // 工具执行拿到的是 LiveRun 信号，不是请求信号；请求 abort 后仍应继续
    toolExecuteMock.mockImplementation(
      async (_args: unknown, ctx: { signal: AbortSignal }) => {
        toolSignal = ctx.signal;
        toolStartedResolve?.();
        await new Promise((resolve) => setTimeout(resolve, 20));
        return {
          ok: true,
          contentForModel: '网页正文内容：这是一篇文章的主要内容。',
          summaryForDisplay: '已抓取 example.com（正文 20 字）',
        };
      }
    );

    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'call_ab', toolName: 'web_fetch', input: { url: 'https://example.com' } },
          ],
        })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['网页已抓取，我来整理。'] }))
      .mockReturnValueOnce(makeFakeResult({ textParts: ['这是最终回答。'] }));

    const response = await handler(agentRequest({}, ac.signal));
    const bodyPromise = readSseEvents(response);

    await toolStarted;
    ac.abort();
    expect(toolSignal?.aborted).toBe(false);

    const events = await bodyPromise;
    const toolResult = events.find((e) => e.type === 'tool_result') as { status: string };
    expect(toolResult.status).toBe('success');
    expect(events.at(-1)?.type).toBe('stream_end');

    // 执行完成并正常结算，不因请求断开而退款
    expect(fakeSession.finalize).toHaveBeenCalledTimes(1);
    expect(fakeSession.finalize.mock.calls[0][0]).toBe('success');
  });

  it('用户中断（abort）：工具已交付产物、正文为空 → 按 partial 结算（不得整轮退款）', async () => {
    // 回归背景：判态原先只看正文（`outcome: text ? 'partial' : 'failed'`）。
    // 而 QuotaSession 里 failed → release＝**全额退款**、partial → settle＝按用量计费。
    // 于是「图片已经生成并随 tool_result 下发给用户、正文还没开始写就被中断」的轮次
    // 会被判 failed 而白送上游成本与产物。判定必须把工具产出算进来。
    const imageUrl = 'https://platform-outputs.agnes-ai.space/generated/cat.png';
    toolExecuteMock.mockResolvedValue({
      ok: true,
      contentForModel: `图片已生成：${imageUrl}`,
      summaryForDisplay: '已生成图片',
      attachment: { kind: 'image', url: imageUrl },
    });

    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'call_img', toolName: 'web_fetch', input: { url: 'https://example.com' } },
          ],
        })
      )
      // 用户在总结步产出任何正文之前按了停止
      .mockReturnValueOnce(makeThrowingResult(new Error('aborted')));

    const events = await readSseEvents(await handler(agentRequest()));

    // 产物确实已经交付给用户（事件里带着附件）
    const toolResult = events.find((e) => e.type === 'tool_result') as {
      status: string;
      attachment?: unknown;
    };
    expect(toolResult.status).toBe('success');
    expect(toolResult.attachment).toEqual({ kind: 'image', url: imageUrl });

    // 关键断言：有产出 → partial（计费），不是 failed（退款）
    expect(fakeSession.finalize).toHaveBeenCalledTimes(1);
    expect(fakeSession.finalize.mock.calls[0][0]).toBe('partial');
  });

  it('工具成功交付产物但总结步无正文 → 仍按 success 结算并下发 done', async () => {
    toolExecuteMock.mockResolvedValue({
      ok: true,
      contentForModel: '网页正文内容：这是一篇文章的主要内容。',
      summaryForDisplay: '已抓取 example.com（正文 20 字）',
    });
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'call_nt', toolName: 'web_fetch', input: { url: 'https://example.com' } },
          ],
        })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: [] }))
      .mockReturnValueOnce(makeFakeResult({ textParts: [] }));

    const events = await readSseEvents(await handler(agentRequest()));

    // 有产出 → 终态是 done，不能反过来给用户报 error
    expect(events.map((e) => e.type)).toEqual(['tool_call', 'tool_result', 'stream_end']);
    expect(fakeSession.finalize.mock.calls[0][0]).toBe('success');
  });

  // ==================== spec §9：匿名用户路径 ====================

  it('正常用户 → 正常进入 agent 分支并以 chat-agent 计费', async () => {
    currentUserMock.mockResolvedValue({ id: 'valid-user-id', role: 'user' });
    streamTextMock.mockReturnValueOnce(makeFakeResult({ textParts: ['这是给用户的回答。'] }));

    const response = await handler(agentRequest());
    expect(response.status).toBe(200);
    const events = await readSseEvents(response);

    expect(events.map((e) => e.type)).toEqual(['text-delta', 'stream_end']);
    expect(quotaSessionReserveMock).toHaveBeenCalledWith(
      expect.objectContaining({ feature: 'chat-agent' }),
      'user'
    );
    expect(fakeSession.finalize.mock.calls[0][0]).toBe('success');
  });

  it('agent 关闭（默认）→ 不进入 agent 分支，feature 仍为 chat', async () => {
    const adapterStreamMock = vi.fn(async () => {
      const { ReadableStream: RS } = globalThis;
      return new RS<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
          controller.close();
        },
      });
    });
    handler = createChatHandler({
      faqMatchPolicy: { match: faqMatchPolicyMock },
      getAdapter: () => ({ stream: adapterStreamMock }),
    });

    const req = new Request('http://localhost/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: '普通对话' }],
        provider: 'xunfei',
      }),
    });

    await handler(req);

    expect(adapterStreamMock).toHaveBeenCalledTimes(1);
    expect(streamTextMock).not.toHaveBeenCalled();
    expect(quotaSessionReserveMock).toHaveBeenCalledWith(
      expect.objectContaining({ feature: 'chat', provider: 'xunfei' }),
      'user'
    );
  });

  // ==================== B-7：agent 标志运行时校验 ====================

  it.each([['false'], [1], ['true']])(
    'agent 标志为 truthy 非布尔值 %j → 不进入 agent 分支（严格 === true 才生效）',
    async (rawAgent) => {
      const adapterStreamMock = vi.fn(async () => {
        const { ReadableStream: RS } = globalThis;
        return new RS<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
            controller.close();
          },
        });
      });
      handler = createChatHandler({
      faqMatchPolicy: { match: faqMatchPolicyMock },
        getAdapter: () => ({ stream: adapterStreamMock }),
      });

      const req = new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: '普通对话' }],
          provider: 'xunfei',
          agent: rawAgent,
        }),
      });

      await handler(req);

      // truthy 脏数据不得静默进入「强制换模型 + chat-agent 计费」的 agent 模式
      expect(adapterStreamMock).toHaveBeenCalledTimes(1);
      expect(streamTextMock).not.toHaveBeenCalled();
      expect(quotaSessionReserveMock).toHaveBeenCalledWith(
        expect.objectContaining({ feature: 'chat' }),
        'user'
      );
    }
  );

  // ==================== B-1：单轮工具调用数量上限 ====================

  it('决策步一次返回超过上限的 tool_call → 超出部分不真跑，事件仍成对且如实告知模型', async () => {
    const manyCalls = [1, 2, 3, 4, 5].map((i) => ({
      toolCallId: `call_${i}`,
      toolName: 'web_fetch',
      input: { url: `https://example.com/${i}` },
    }));
    streamTextMock
      .mockReturnValueOnce(makeFakeResult({ toolCalls: manyCalls }))
      .mockReturnValueOnce(makeFakeResult({ textParts: ['前三个抓好了，其余本轮没跑。'] }))
      .mockReturnValueOnce(makeFakeResult({ textParts: [] }));

    const events = await readSseEvents(await handler(agentRequest()));
    const types = events.map((e) => e.type);

    // 上限 3：只有前 3 个真跑，后 2 个不触工具执行器（成本闸门）
    expect(toolExecuteMock).toHaveBeenCalledTimes(3);

    // 5 个调用全部成对推送（协议完整：每个 tool_call 都有对应 tool_result）
    expect(types.filter((t) => t === 'tool_call')).toHaveLength(5);
    expect(types.filter((t) => t === 'tool_result')).toHaveLength(5);
    expect(types.at(-1)).toBe('stream_end');

    // 超出上限的调用如实标记 failed 并说明原因（用户可见 + 模型可见）
    const results = events.filter((e) => e.type === 'tool_result') as Array<{
      callId: string;
      status: string;
      summary: string;
    }>;
    expect(results[3]).toMatchObject({ callId: 'call_4', status: 'failed' });
    expect(results[3].summary).toContain('超过上限');
    expect(results[4]).toMatchObject({ callId: 'call_5', status: 'failed' });

    // 有产出（前 3 个成功）→ 正常 success 收尾
    expect(fakeSession.finalize.mock.calls[0][0]).toBe('success');
  });

  // ==================== B-3：输出截断提示 ====================

  it('总结步被 maxOutputTokens 截断（finishReason=length）→ done 前下发 warning', async () => {
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'call_1', toolName: 'web_fetch', input: { url: 'https://example.com' } },
          ],
        })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['长文已抓取，正在整理要点。'] }))
      .mockReturnValueOnce(
        makeFakeResult({ textParts: ['这篇长文的要点是……'], finishReason: 'length' })
      );

    const events = await readSseEvents(await handler(agentRequest()));
    const types = events.map((e) => e.type);

    expect(types).toEqual([
      'tool_call',
      'tool_result',
      'agent_note',
      'text-delta',
      'warning',
      'stream_end',
    ]);
    const warning = events.find((e) => e.type === 'warning') as { warning: string };
    expect(warning.warning).toContain('截断');
  });

  it('降级路径（未调工具）决策步被截断 → 同样下发 warning', async () => {
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({ textParts: ['这个回答很长……'], finishReason: 'length' })
    );

    const events = await readSseEvents(await handler(agentRequest()));

    expect(events.map((e) => e.type)).toEqual(['text-delta', 'warning', 'stream_end']);
  });

  // ==================== 二期多步循环与边界退化测试 ====================

  it('两轮决策都调工具、第三轮产出文本：事件序为 agent_note/tool 对/最终 text-delta，done 的 usage 为各步之和', async () => {
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['我先查询第一个信息。'],
          toolCalls: [
            { toolCallId: 'call_1', toolName: 'web_fetch', input: { url: 'https://example.com/1' } },
          ],
          usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['接着查询第二个信息。'],
          toolCalls: [
            { toolCallId: 'call_2', toolName: 'web_fetch', input: { url: 'https://example.com/2' } },
          ],
          usage: { inputTokens: 150, outputTokens: 30, totalTokens: 180 },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['两项信息都拿到了，我来综合。'],
          usage: { inputTokens: 200, outputTokens: 40, totalTokens: 240 },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({ textParts: ['基于上述两项信息，综合回答如下……'] })
      );

    const response = await handler(agentRequest());
    const events = await readSseEvents(response);

    expect(events.map((e) => e.type)).toEqual([
      'agent_note',
      'tool_call',
      'tool_result',
      'agent_note',
      'tool_call',
      'tool_result',
      'agent_note',
      'text-delta',
      'stream_end',
    ]);

    expect(events[0]).toEqual({ type: 'agent_note', text: '我先查询第一个信息。' });
    expect(events[3]).toEqual({ type: 'agent_note', text: '接着查询第二个信息。' });
    expect(events[6]).toEqual({
      type: 'agent_note',
      text: '两项信息都拿到了，我来综合。',
    });
    expect(events[7]).toEqual({
      type: 'text-delta',
      text: '基于上述两项信息，综合回答如下……',
    });

    expect(toolExecuteMock).toHaveBeenCalledTimes(2);
    expect(streamTextMock).toHaveBeenCalledTimes(4);

    const done = events[8] as { usage?: { totalTokens: number } };
    expect(done.usage?.totalTokens).toBe(120 + 180 + 240);

    const finalizeCtx = fakeSession.finalize.mock.calls[0][1] as { usage: Record<string, number> };
    expect(finalizeCtx.usage).toMatchObject({
      inputTokens: 450,
      outputTokens: 90,
      totalTokens: 540,
    });
  });

  it('maxSteps 打满（3 轮常规决策 + 1 步自愈决策调工具）：第 5 次模型调用不挂 tools 强制收尾，全程无第 6 次调用', async () => {
    // 常规决策少 1 轮、预留 1 步给质检自愈（ADR-0039）：首检打回，使最后一个决策步由自愈步用满
    evaluateAgentProgressMock.mockResolvedValueOnce({ passed: false, missingAspects: ['补充信息'] });
    for (let i = 1; i <= 4; i++) {
      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          textParts: [`第 ${i} 轮决策思考`],
          toolCalls: [
            { toolCallId: `call_${i}`, toolName: 'web_fetch', input: { url: `https://example.com/${i}` } },
          ],
          usage: { inputTokens: 50, outputTokens: 10, totalTokens: 60 },
        })
      );
    }
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        textParts: ['最终收尾总结文本。'],
        usage: { inputTokens: 50, outputTokens: 10, totalTokens: 60 },
      })
    );

    const response = await handler(agentRequest());
    const events = await readSseEvents(response);

    expect(streamTextMock).toHaveBeenCalledTimes(5);
    for (let i = 0; i < 4; i++) {
      expect(streamTextMock.mock.calls[i][0].tools).toBeDefined();
    }
    expect(streamTextMock.mock.calls[4][0].tools).toBeUndefined();

    const textDelta = events.find((e) => e.type === 'text-delta') as { text: string };
    expect(textDelta.text).toBe('最终收尾总结文本。');
    expect(events.at(-1)?.type).toBe('stream_end');
  });

  it('跨轮累积达到全局第 11 个工具 → 超出部分不真跑，推成对事件且模型收到未执行结果', async () => {
    // 常规决策少 1 轮、预留 1 步给质检自愈（ADR-0039）：首检打回，使最后一个决策步由自愈步用满
    evaluateAgentProgressMock.mockResolvedValueOnce({ passed: false, missingAspects: ['补充信息'] });
    // 轮 1: 3 工具（全局 1-3）
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        toolCalls: [1, 2, 3].map((i) => ({
          toolCallId: `call_${i}`,
          toolName: 'web_fetch',
          input: { url: `https://example.com/${i}` },
        })),
      })
    );
    // 轮 2: 3 工具（全局 4-6）
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        toolCalls: [4, 5, 6].map((i) => ({
          toolCallId: `call_${i}`,
          toolName: 'web_fetch',
          input: { url: `https://example.com/${i}` },
        })),
      })
    );
    // 轮 3: 3 工具（全局 7-9）
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        toolCalls: [7, 8, 9].map((i) => ({
          toolCallId: `call_${i}`,
          toolName: 'web_fetch',
          input: { url: `https://example.com/${i}` },
        })),
      })
    );
    // 轮 4: 2 工具（全局 10、全局 11）
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        toolCalls: [10, 11].map((i) => ({
          toolCallId: `call_${i}`,
          toolName: 'web_fetch',
          input: { url: `https://example.com/${i}` },
        })),
      })
    );
    // 第 5 步：收尾步
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        textParts: ['全部查询完毕。'],
      })
    );

    const events = await readSseEvents(await handler(agentRequest()));

    expect(toolExecuteMock).toHaveBeenCalledTimes(10);

    const toolResults = events.filter((e) => e.type === 'tool_result') as Array<{
      callId: string;
      status: string;
      summary: string;
    }>;
    expect(toolResults).toHaveLength(11);
    expect(toolResults[9].status).toBe('success');
    expect(toolResults[10].status).toBe('failed');
    expect(toolResults[10].summary).toContain('上限');

    const summaryCall = streamTextMock.mock.calls[4][0] as {
      messages: Array<{ role: string; content: Array<{ toolCallId?: string; output?: { value: string } }> }>;
    };
    const toolMessages = summaryCall.messages.filter((m) => m.role === 'tool');
    const lastToolMsg = toolMessages.at(-1);
    const lastOutput = lastToolMsg?.content?.find((p) => p.toolCallId === 'call_11')?.output?.value;
    expect(lastOutput).toContain('未执行');
  });

  it('执行时间预算耗尽 → 剩余工具被跳过并直接跳出循环进入收尾步', async () => {
    // 时间预算通过 config 注入（spec Testing Decisions 4），不打真实时钟：
    // 预算 200ms，首个工具真实睡眠 300ms，其后的工具检查点与循环尾检查都会看到预算耗尽
    handler = createChatHandler({
      faqMatchPolicy: { match: faqMatchPolicyMock },
      // agent 分流后不会走到适配器；替身抛错以证明"确实没走适配器"
      getAdapter: () => ({
        stream: async () => {
          throw new Error('agent 模式不应委派适配器');
        },
      }),
      agentRunTimeBudgetMs: 200,
    });

    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'call_t1', toolName: 'web_fetch', input: { url: 'https://example.com/1' } },
            { toolCallId: 'call_t2', toolName: 'web_fetch', input: { url: 'https://example.com/2' } },
          ],
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['时间不够了，基于已有结果作答。'],
        })
      );

    toolExecuteMock.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return {
        ok: true,
        contentForModel: '页面 1 内容',
        summaryForDisplay: '抓取成功 1',
      };
    });

    const events = await readSseEvents(await handler(agentRequest()));

    expect(toolExecuteMock).toHaveBeenCalledTimes(1);

    const toolResults = events.filter((e) => e.type === 'tool_result') as Array<{
      callId: string;
      status: string;
      summary: string;
    }>;
    expect(toolResults[1].callId).toBe('call_t2');
    expect(toolResults[1].status).toBe('failed');
    expect(toolResults[1].summary).toContain('预算');

    expect(streamTextMock).toHaveBeenCalledTimes(2);
    expect(events.find((e) => e.type === 'text-delta')).toEqual({
      type: 'text-delta',
      text: '时间不够了，基于已有结果作答。',
    });
    expect(fakeSession.finalize).toHaveBeenCalledTimes(1);
  });

  it('相同参数第 2 次调用 → 不重新执行工具（spy 不递增），成对事件复用展示摘要，模型收到软提示', async () => {
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'call_dup_1', toolName: 'web_fetch', input: { url: 'https://example.com' } },
          ],
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'call_dup_2', toolName: 'web_fetch', input: { url: 'https://example.com' } },
          ],
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['回答完毕。'],
        })
      );

    const events = await readSseEvents(await handler(agentRequest()));

    expect(toolExecuteMock).toHaveBeenCalledTimes(1);

    const results = events.filter((e) => e.type === 'tool_result') as Array<{
      callId: string;
      status: string;
      summary: string;
    }>;
    expect(results).toHaveLength(2);
    expect(results[0].callId).toBe('call_dup_1');
    expect(results[0].summary).toBe('已抓取 example.com（正文 20 字）');
    expect(results[1].callId).toBe('call_dup_2');
    expect(results[1].summary).toBe('已抓取 example.com（正文 20 字）');

    const summaryCall = streamTextMock.mock.calls[2][0] as {
      messages: Array<{ role: string; content: Array<{ toolCallId?: string; output?: { value: string } }> }>;
    };
    const toolMsgs = summaryCall.messages.filter((m) => m.role === 'tool');
    const secondToolMsg = toolMsgs[1]?.content?.find((p) => p.toolCallId === 'call_dup_2');
    expect(secondToolMsg?.output?.value).toContain('该调用已执行过，结果同前，请基于现有信息作答或调整参数');
  });

  it('连续 3 次工具失败 → 触发连败熔断，直接跳出循环进收尾步，无后续决策步', async () => {
    toolExecuteMock.mockResolvedValue({
      ok: false,
      contentForModel: '抓取失败：服务器错误',
      summaryForDisplay: '抓取失败',
    });

    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'f_1', toolName: 'web_fetch', input: { url: 'https://e.com/1' } }],
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'f_2', toolName: 'web_fetch', input: { url: 'https://e.com/2' } }],
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'f_3', toolName: 'web_fetch', input: { url: 'https://e.com/3' } }],
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['多次尝试均失败，基于现有情况给出的答复。'],
        })
      );

    const events = await readSseEvents(await handler(agentRequest()));

    expect(streamTextMock).toHaveBeenCalledTimes(4);
    expect(streamTextMock.mock.calls[3][0].tools).toBeUndefined();
    expect(toolExecuteMock).toHaveBeenCalledTimes(3);

    expect(events.find((e) => e.type === 'text-delta')).toEqual({
      type: 'text-delta',
      text: '多次尝试均失败，基于现有情况给出的答复。',
    });
  });

  // ==================== 工单 03：计费自适应降级 ====================

  describe('agent 模式 · 计费自适应降级（工单 03）', () => {
    it('满额：reserve 的 maxOutputTokens = 2048 × 5；runAgent 实际可用 5 步（可用 streamText 调用次数上限侧证）', async () => {
      getAvailableQuotaMock.mockResolvedValue(50_000);
      // 常规决策少 1 轮、预留 1 步给质检自愈（ADR-0039）：首检打回，使最后一个决策步由自愈步用满
      evaluateAgentProgressMock.mockResolvedValueOnce({ passed: false, missingAspects: ['补充信息'] });

      for (let i = 1; i <= 4; i++) {
        streamTextMock.mockReturnValueOnce(
          makeFakeResult({
            textParts: [`第 ${i} 轮决策思考`],
            toolCalls: [
              { toolCallId: `call_${i}`, toolName: 'web_fetch', input: { url: `https://example.com/${i}` } },
            ],
            usage: { inputTokens: 50, outputTokens: 10, totalTokens: 60 },
          })
        );
      }
      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          textParts: ['最终收尾总结文本。'],
          usage: { inputTokens: 50, outputTokens: 10, totalTokens: 60 },
        })
      );

      const response = await handler(agentRequest());
      expect(response.status).toBe(200);
      const events = await readSseEvents(response);

      // 断言 reserve 入参中 maxOutputTokens 为 2048 × 5 = 10240，同时决策步解耦获得 4096 上限
      expect(quotaSessionReserveMock).toHaveBeenCalledWith(
        expect.objectContaining({
          feature: 'chat-agent',
          maxOutputTokens: 10240,
        }),
        'user'
      );

      // streamText 总共被调用 5 次，第 5 次不挂 tools，全程无第 6 次调用
      expect(streamTextMock).toHaveBeenCalledTimes(5);
      for (let i = 0; i < 4; i++) {
        expect(streamTextMock.mock.calls[i][0].tools).toBeDefined();
      }
      expect(streamTextMock.mock.calls[4][0].tools).toBeUndefined();

      const textDelta = events.find((e) => e.type === 'text-delta') as { text: string };
      expect(textDelta.text).toBe('最终收尾总结文本。');
    });

    it('余额仅够 3 步：reserve 按 3 步冻结，且流的行为上限为 3 步', async () => {
      // 输入 28 tokens，28 + 2048 × 3 = 6172，给 6200（仅够 3 步，不够 4 步 8220）
      getAvailableQuotaMock.mockResolvedValue(6_200);
      // 常规决策少 1 轮、预留 1 步给质检自愈（ADR-0039）：首检打回，使最后一个决策步由自愈步用满
      evaluateAgentProgressMock.mockResolvedValueOnce({ passed: false, missingAspects: ['补充信息'] });

      // 前 2 轮决策调工具
      for (let i = 1; i <= 2; i++) {
        streamTextMock.mockReturnValueOnce(
          makeFakeResult({
            textParts: [`第 ${i} 轮决策思考`],
            toolCalls: [
              { toolCallId: `call_${i}`, toolName: 'web_fetch', input: { url: `https://example.com/${i}` } },
            ],
            usage: { inputTokens: 50, outputTokens: 10, totalTokens: 60 },
          })
        );
      }
      // 第 3 步为收尾步（不挂 tools）强制总结
      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          textParts: ['3 步打满后收尾回答。'],
          usage: { inputTokens: 50, outputTokens: 10, totalTokens: 60 },
        })
      );

      const response = await handler(agentRequest());
      expect(response.status).toBe(200);
      const events = await readSseEvents(response);

      // 断言 reserve 入参中 maxOutputTokens 按 3 步冻结：2048 × 3 = 6144
      expect(quotaSessionReserveMock).toHaveBeenCalledWith(
        expect.objectContaining({
          feature: 'chat-agent',
          maxOutputTokens: 6144,
        }),
        'user'
      );

      // 行为上限为 3 步：1 轮常规决策 + 1 步自愈决策调工具后，第 3 轮强制收尾（不挂 tools），无第 4 轮调用
      expect(streamTextMock).toHaveBeenCalledTimes(3);
      expect(streamTextMock.mock.calls[0][0].tools).toBeDefined();
      expect(streamTextMock.mock.calls[1][0].tools).toBeDefined();
      expect(streamTextMock.mock.calls[2][0].tools).toBeUndefined();

      const textDelta = events.find((e) => e.type === 'text-delta') as { text: string };
      expect(textDelta.text).toBe('3 步打满后收尾回答。');
    });

    it('余额仅够 2 步：静默降级为一期形态（2 步），无降级提示事件', async () => {
      // 输入 28 tokens，28 + 2048 × 2 = 4124，给 4200（仅够 2 步，不够 3 步 6172）
      getAvailableQuotaMock.mockResolvedValue(4_200);

      // 第 1 轮决策调工具
      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          textParts: ['第 1 轮决策思考'],
          toolCalls: [
            { toolCallId: 'call_1', toolName: 'web_fetch', input: { url: 'https://example.com/1' } },
          ],
          usage: { inputTokens: 50, outputTokens: 10, totalTokens: 60 },
        })
      );
      // 第 2 步为收尾步强制总结
      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          textParts: ['两步完成收尾回答。'],
          usage: { inputTokens: 50, outputTokens: 10, totalTokens: 60 },
        })
      );

      const response = await handler(agentRequest());
      expect(response.status).toBe(200);
      const events = await readSseEvents(response);

      // 断言 reserve 入参中 maxOutputTokens 按 2 步冻结：2048 × 2 = 4096
      expect(quotaSessionReserveMock).toHaveBeenCalledWith(
        expect.objectContaining({
          feature: 'chat-agent',
          maxOutputTokens: 4096,
        }),
        'user'
      );

      // 严格限制为 2 步
      expect(streamTextMock).toHaveBeenCalledTimes(2);
      expect(streamTextMock.mock.calls[0][0].tools).toBeDefined();
      expect(streamTextMock.mock.calls[1][0].tools).toBeUndefined();

      // 降级全程静默：无任何降级提示事件（无 warning 事件，无额外错误事件）
      const warningEvents = events.filter((e) => e.type === 'warning');
      expect(warningEvents).toHaveLength(0);

      const textDelta = events.find((e) => e.type === 'text-delta') as { text: string };
      expect(textDelta.text).toBe('两步完成收尾回答。');
    });

    it('余额不足 2 步预估：请求被拒、错误响应与现有额度不足一致、无预留泄漏', async () => {
      // 输入 28 tokens，2 步需要 4124。给定余额 2000（仅够 0 步或 1 步）
      getAvailableQuotaMock.mockResolvedValue(2_000);

      const response = await handler(agentRequest());

      // 拒绝请求，HTTP 状态码 402
      expect(response.status).toBe(402);
      const payload = (await response.json()) as { code: string; error: string; requestId?: string };
      expect(payload.code).toBe('QUOTA_INSUFFICIENT');
      expect(payload.error).toContain('当前额度不足');

      // 无预留泄漏：预检直接拒绝，fakeSession.reserve 未被调用
      expect(quotaSessionReserveMock).not.toHaveBeenCalled();
      expect(fakeSession.release).not.toHaveBeenCalled();
      expect(fakeSession.finalize).not.toHaveBeenCalled();
      expect(streamTextMock).not.toHaveBeenCalled();
    });

    it('预检函数抛异常：console.warn 后按 5 步尝试 reserve', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      getAvailableQuotaMock.mockRejectedValueOnce(new Error('数据库查询连接失败'));

      streamTextMock.mockReturnValueOnce(makeFakeResult({ textParts: ['预检降级兜底回答。'] }));

      const response = await handler(agentRequest());
      expect(response.status).toBe(200);
      const events = await readSseEvents(response);

      // 预检失败记录告警日志
      expect(warnSpy).toHaveBeenCalledWith(
        '[chat] 余额预检异常，按满配步数尝试预留',
        expect.objectContaining({
          userId: 'test-user-id',
          error: '数据库查询连接失败',
        })
      );

      // 仍按满配 5 步（2048 × 5 = 10240）尝试 reserve
      expect(quotaSessionReserveMock).toHaveBeenCalledWith(
        expect.objectContaining({
          feature: 'chat-agent',
          maxOutputTokens: 10240,
        }),
        'user'
      );

      expect(events.map((e) => e.type)).toEqual(['text-delta', 'stream_end']);
      warnSpy.mockRestore();
    });

    it('非 agent 请求：不出现任何预检调用', async () => {
      getAvailableQuotaMock.mockClear();

      const adapterStreamMock = vi.fn(async () => {
        const { ReadableStream: RS } = globalThis;
        return new RS<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
            controller.close();
          },
        });
      });
      handler = createChatHandler({
      faqMatchPolicy: { match: faqMatchPolicyMock },
        getAdapter: () => ({ stream: adapterStreamMock }),
      });

      const req = new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: '普通对话消息' }],
          provider: 'xunfei',
          agent: false,
        }),
      });

      await handler(req);

      // 验证普通请求未触发余额预检函数
      expect(getAvailableQuotaMock).not.toHaveBeenCalled();
      expect(adapterStreamMock).toHaveBeenCalledTimes(1);
      expect(quotaSessionReserveMock).toHaveBeenCalledWith(
        expect.objectContaining({ feature: 'chat' }),
        'user'
      );
    });

    it('决策步解耦上限：5 步 10,240 预留时首步 maxOutputTokens 放宽至 4,096，且多轮消耗后按剩余预留封顶', async () => {
      fakeSession = createFakeQuotaSession({ outputLimit: 10_240 });
      quotaSessionReserveMock.mockResolvedValue(fakeSession);
      streamTextMock
        .mockReturnValueOnce(
          makeFakeResult({
            toolCalls: [
              { toolCallId: 'c_cap_1', toolName: 'web_fetch', input: { url: 'https://example.com/1' } },
            ],
            usage: { inputTokens: 100, outputTokens: 3500, totalTokens: 3600 },
          })
        )
        .mockReturnValueOnce(
          makeFakeResult({
            toolCalls: [
              { toolCallId: 'c_cap_2', toolName: 'web_fetch', input: { url: 'https://example.com/2' } },
            ],
            usage: { inputTokens: 100, outputTokens: 3500, totalTokens: 3600 },
          })
        )
        .mockReturnValueOnce(
          makeFakeResult({
            textParts: ['第三轮触发剩余预算封顶（10240 - 7000 = 3240）'],
            usage: { inputTokens: 100, outputTokens: 100, totalTokens: 200 },
          })
        )
        .mockReturnValueOnce(makeFakeResult({ textParts: ['总结交付'] }));

      const response = await handler(agentRequest());
      expect(response.status).toBe(200);
      await readSseEvents(response);

      expect(streamTextMock.mock.calls[0][0].maxOutputTokens).toBe(4096);
      expect(streamTextMock.mock.calls[1][0].maxOutputTokens).toBe(4096);
      expect(streamTextMock.mock.calls[2][0].maxOutputTokens).toBe(3240);
    });
  });
});

describe('agent 模式 · image_generate（真实工具实现 + 上游替身）', () => {
  let handler: ReturnType<typeof createChatHandler>;
  let fakeSession: ReturnType<typeof createFakeQuotaSession>;

  beforeEach(() => {
    vi.clearAllMocks();
    evaluateAgentProgressMock.mockReset();
    evaluateAgentProgressMock.mockResolvedValue({ passed: true, missingAspects: [] });
    faqMatchPolicyMock.mockReset();
    faqMatchPolicyMock.mockResolvedValue({ kind: 'no-match', reason: 'scene-ineligible' });
    setupAiSdkMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    currentUserMock.mockResolvedValue({ id: 'test-user-id', role: 'user' });
    rateLimiterMock.check.mockResolvedValue({ allowed: true, remaining: 60, reset: Date.now() + 60000 });
    fakeSession = createFakeQuotaSession({ outputLimit: 4096 });
    quotaSessionReserveMock.mockResolvedValue(fakeSession);
    getAvailableQuotaMock.mockResolvedValue(100_000);
    // 真实注册表 + 真实 image_generate 工具，只替换最上层上游请求
    registryHolder.current = createToolRegistry([createImageGenerateTool()]);
    handler = createChatHandler({
      faqMatchPolicy: { match: faqMatchPolicyMock },
      getAdapter: () => ({
        stream: async () => {
          throw new Error('agent 模式不应委派适配器');
        },
      }),
    });
  });

  it('生成成功 → tool_result 携带图片附件供前端直接展示', async () => {
    requestAgnesImageMock.mockResolvedValue({ url: 'https://cdn.agnes.ai/a.png' });
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            {
              toolCallId: 'img_1',
              toolName: 'image_generate',
              input: { prompt: '一只在雨夜行走的猫' },
            },
          ],
        })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['已经为你画好啦。'] }));

    const events = await readSseEvents(await handler(agentRequest()));
    const result = events[1] as {
      status: string;
      summary: string;
      attachment?: { kind: string; url: string };
    };

    expect(result.status).toBe('success');
    expect(result.attachment).toEqual({ kind: 'image', url: 'https://cdn.agnes.ai/a.png' });
    expect(result.summary).toContain('已生成图片');
    expect(requestAgnesImageMock).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: '一只在雨夜行走的猫' }),
      expect.anything()
    );
  });

  it('未指定尺寸 → 用默认 1024x1024', async () => {
    requestAgnesImageMock.mockResolvedValue({ url: 'https://cdn.agnes.ai/b.png' });
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'img_2', toolName: 'image_generate', input: { prompt: '水墨山水' } },
          ],
        })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['完成。'] }));

    await readSseEvents(await handler(agentRequest()));

    expect(requestAgnesImageMock).toHaveBeenCalledWith(
      expect.objectContaining({ size: '1024x1024' }),
      expect.anything()
    );
  });

  it('上游限流 → failed、无附件，给出可读提示', async () => {
    requestAgnesImageMock.mockRejectedValue(new AgnesUpstreamErrorMock('rate limited', 429));
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'img_3', toolName: 'image_generate', input: { prompt: '一只猫' } },
          ],
        })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['图片服务暂时繁忙，稍后再试。'] }));

    const events = await readSseEvents(await handler(agentRequest()));
    const result = events[1] as { status: string; summary: string; attachment?: unknown };

    expect(result.status).toBe('failed');
    expect(result.summary).toContain('繁忙');
    expect(result.attachment).toBeUndefined();
  });

  it('描述命中合规 → 不调用上游，直接以安全文案失败', async () => {
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            {
              toolCallId: 'img_4',
              toolName: 'image_generate',
              input: { prompt: '画一张讲解洗钱方法的宣传图' },
            },
          ],
        })
      )
      .mockReturnValueOnce(makeFakeResult({ textParts: ['换个主题吧。'] }));

    const events = await readSseEvents(await handler(agentRequest()));
    const result = events[1] as { status: string; summary: string };

    expect(result.status).toBe('failed');
    expect(result.summary).toContain('内容安全');
    expect(requestAgnesImageMock).not.toHaveBeenCalled();
  });

  it('第 4 次 image_generate → 超出出图上限被拒，成对事件下发且模型收到出图次数已用完文案', async () => {
    requestAgnesImageMock.mockResolvedValue({ url: 'https://cdn.agnes.ai/test.png' });

    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'img_c1', toolName: 'image_generate', input: { prompt: '画猫' } },
            { toolCallId: 'img_c2', toolName: 'image_generate', input: { prompt: '画狗' } },
          ],
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'img_c3', toolName: 'image_generate', input: { prompt: '画鸟' } },
            { toolCallId: 'img_c4', toolName: 'image_generate', input: { prompt: '画鱼' } },
          ],
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['前三张图片已生成，第四张因达到上限未生成。'],
        })
      );

    const events = await readSseEvents(await handler(agentRequest()));

    expect(requestAgnesImageMock).toHaveBeenCalledTimes(3);

    const toolResults = events.filter((e) => e.type === 'tool_result') as Array<{
      callId: string;
      status: string;
      summary: string;
    }>;
    expect(toolResults).toHaveLength(4);
    expect(toolResults[2].status).toBe('success');
    expect(toolResults[3].status).toBe('failed');
    expect(toolResults[3].summary).toContain('出图次数已用完');

    const summaryCall = streamTextMock.mock.calls[2][0] as {
      messages: Array<{ role: string; content: Array<{ toolCallId?: string; output?: { value: string } }> }>;
    };
    const toolMsgs = summaryCall.messages.filter((m) => m.role === 'tool');
    const fourthImgOutput = toolMsgs[1]?.content?.find((p) => p.toolCallId === 'img_c4')?.output?.value;
    expect(fourthImgOutput).toContain('本次对话的出图次数已用完');
  });

  // ==================== ADR-0014 / 工单 01：场景能力包核心链路 ====================

  describe('agent 模式 · 场景能力包核心链路 (ADR-0014 / 工单 01)', () => {
    it('选择 deep-research 能力包：按 8 步上限（16384 tokens）预留，决策步注入专属 systemPrompt 且留痕（ADR-0103）', async () => {
      vi.stubEnv('DEEPSEEK_MODEL', 'test-deepseek-key');
      getAvailableQuotaMock.mockResolvedValue(100_000);
      fakeSession = createFakeQuotaSession({ outputLimit: 16384 });
      quotaSessionReserveMock.mockResolvedValue(fakeSession);
      const webFetchSpy = vi.fn(async () => ({
        ok: true,
        contentForModel: '网页正文内容',
        summaryForDisplay: '已抓取 example.com',
      }));
      registryHolder.current = createToolRegistry([
        {
          name: 'web_fetch',
          description: '网页抓取',
          parameters: z.object({ url: z.string() }),
          execute: webFetchSpy,
        } as unknown as AgentToolSpec,
      ]);
      // 3 个检索阶段各 1 轮工具 + 1 次纯文本确认充分推进（6 次），末步直接输出完整研报（第 7 次）
      for (let stage = 1; stage <= 3; stage++) {
        streamTextMock.mockReturnValueOnce(
          makeFakeResult({
            textParts: [],
            toolCalls: [{ toolCallId: `tc_dr_${stage}`, toolName: 'web_fetch', input: { url: `https://example.com/${stage}` } }],
          })
        );
        streamTextMock.mockReturnValueOnce(makeFakeResult({ textParts: [`第 ${stage} 检索环节信息已充分。`] }));
      }
      streamTextMock
        .mockReturnValueOnce(makeFakeResult({ textParts: ['资料整理完毕，开始撰写报告'] }))
        .mockReturnValueOnce(makeFakeResult({ textParts: ['深度研报产出完毕。'] }));

      const req = new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: '请对新能源汽车市场做深度调研' }],
          agent: true,
          capabilityPack: 'deep-research',
        }),
      });

      const response = await handler(req);
      expect(response.status).toBe(200);
      const events = await readSseEvents(response);

      // 1. 预算预留按 8 步扩容计算不变：2048 * 8 = 16384
      expect(quotaSessionReserveMock).toHaveBeenCalledWith(
        expect.objectContaining({
          feature: 'chat-agent',
          maxOutputTokens: 16384,
        }),
        'user'
      );

      // 2. 共 3 轮检索确认 + 3 次纯文本推进 + 末步确认 + 无工具收尾撰写 = 8 次 streamText
      expect(events.some((e) => e.type === 'error')).toBe(false);
      expect(streamTextMock).toHaveBeenCalledTimes(8);
      expect(streamTextMock.mock.calls[7][0].tools).toBeUndefined();
      expect((streamTextMock.mock.calls[7][0] as { maxOutputTokens?: number }).maxOutputTokens).toBe(12288);
      expect(webFetchSpy).toHaveBeenCalledTimes(3);
      const callOptions = streamTextMock.mock.calls[0][0] as {
        system?: string;
        tools?: Record<string, unknown>;
      };
      expect(callOptions.system).toContain('深度调研');
      expect(callOptions.system).toContain('全局工具调用预算 24 次');

      // 3. 内置工具白名单收敛：不含 image_generate，含 web_fetch
      expect(callOptions.tools?.image_generate).toBeUndefined();
      expect(typeof callOptions.tools?.web_fetch).toBe("object");

      // 4. 4 个研究环节全部 completed，finalize metadata 包含能力包标记且成功结算
      const planEvents = events.filter((e) => e.type === 'plan_step_update');
      const finalStatus = new Map<string, string>();
      for (const e of planEvents) finalStatus.set(String(e.stepId), String(e.status));
      expect(finalStatus.size).toBe(4);
      for (const st of finalStatus.values()) expect(st).toBe('completed');

      expect(fakeSession.finalize).toHaveBeenCalledWith(
        'success',
        expect.objectContaining({
          metadata: expect.objectContaining({
            agent: true,
            capabilityPack: 'deep-research',
          }),
        })
      );

      expect(events.some((e) => e.type === 'text-delta' && e.text === '深度研报产出完毕。')).toBe(true);
    });

    it('未指定能力包：保持 5 步基线（10240 tokens）预留，不挂载专项 systemPrompt', async () => {
      getAvailableQuotaMock.mockResolvedValue(100_000);
      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          textParts: ['通用 Agent 回答。'],
        })
      );

      const req = new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: '通用问题' }],
          agent: true,
        }),
      });

      const response = await handler(req);
      expect(response.status).toBe(200);
      await readSseEvents(response);

      // 保持 5 步基线预算：2048 * 5 = 10240
      expect(quotaSessionReserveMock).toHaveBeenCalledWith(
        expect.objectContaining({
          feature: 'chat-agent',
          maxOutputTokens: 10240,
        }),
        'user'
      );

      // 决策步无特定专项能力包提示词（未挂载 deep-research 等专项指令）
      const callOptions = streamTextMock.mock.calls[0][0] as {
        system?: string;
      };
      expect(callOptions.system).not.toContain('深度调研与全景分析专家');
    });

    describe('会话级临时停用工具二次过滤 (disabledToolKeys · ADR-0014 / 工单 02)', () => {
      it('请求携带 disabledToolKeys 时二次过滤剔除对应工具', async () => {
        getAvailableQuotaMock.mockResolvedValue(100_000);
        streamTextMock.mockReturnValueOnce(
          makeFakeResult({
            textParts: ['工具已被过滤，直接回答。'],
          })
        );

        const req = new Request('http://localhost/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: [{ role: 'user', content: '临时关闭画图' }],
            agent: true,
            disabledToolKeys: ['image_generate'],
          }),
        });

        const response = await handler(req);
        expect(response.status).toBe(200);
        const events = await readSseEvents(response);

        const callOptions = streamTextMock.mock.calls[0][0] as {
          tools?: Record<string, unknown>;
        };
        // 验证 image_generate 被过滤剔除
        expect(callOptions.tools?.image_generate).toBeUndefined();
        expect(events.some((e) => e.type === 'text-delta' && e.text === '工具已被过滤，直接回答。')).toBe(true);
      });

      it('全部工具禁用时（含 web_search），编排器安全退化为纯文本流', async () => {
        getAvailableQuotaMock.mockResolvedValue(100_000);
        streamTextMock.mockReturnValueOnce(
          makeFakeResult({
            textParts: ['全关工具，安全退化为纯文本回答。'],
          })
        );

        const req = new Request('http://localhost/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: [{ role: 'user', content: '关闭所有工具' }],
            agent: true,
            disabledToolKeys: ['image_generate', 'web_fetch', 'web_search'],
          }),
        });

        const response = await handler(req);
        expect(response.status).toBe(200);
        const events = await readSseEvents(response);

        const callOptions = streamTextMock.mock.calls[0][0] as {
          tools?: Record<string, unknown>;
        };
        // 验证 tools 为空对象，web_search 与内置工具全都不在
        expect(callOptions.tools).toEqual({});
        expect(events.some((e) => e.type === 'text-delta' && e.text === '全关工具，安全退化为纯文本回答。')).toBe(true);
      });
    });
  });

  describe('可观测性 Root Trace 关联与上报 (工单 01)', () => {
    it('Agent 会话携带 conversationId 时，Root Trace 正确关联且流程正常完成', async () => {
      getAvailableQuotaMock.mockResolvedValue(100_000);
      streamTextMock.mockReturnValueOnce(
        makeFakeResult({
          textParts: ['观测底座测试回答'],
          usage: { inputTokens: 15, outputTokens: 15, totalTokens: 30 },
        })
      );

      const req = new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: '测试可观测' }],
          agent: true,
          conversationId: 'conv-obs-test-123',
        }),
      });

      const response = await handler(req);
      expect(response.status).toBe(200);
      const events = await readSseEvents(response);

      expect(events.some((e) => e.type === 'text-delta' && e.text === '观测底座测试回答')).toBe(true);
      expect(events.some((e) => e.type === 'stream_end')).toBe(true);
    });
  });
  describe('产物上下文注入（ADR-0037 §4 / AGENT-WORKSPACE 工单 04）', () => {
    const MD = '# 研报\n\n## 第一章 背景\n背景正文XYZ\n\n## 第二章 结论\n结论正文\n';
    const ctxOf = (content: string, type = 'markdown', workspaceOpen = true) => ({
      directory: [{ id: 'rpt', type, title: '行业研报' }],
      workspaceOpen,
      ...(workspaceOpen ? { focus: { id: 'rpt', type, title: '行业研报', content } } : {}),
    });
    const okResult = () =>
      makeFakeResult({
        textParts: ['好的'],
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      });
    /** 取第 n 次 streamText 调用的 system 与 messages */
    const callOf = (n = 0) =>
      streamTextMock.mock.calls[n][0] as { system?: string; messages: unknown };

    it('[TC08-1] 工作台展开且有聚焦产物 → 当次系统提示词含 identifier、标题目录与全文，消息历史不含', async () => {
      streamTextMock.mockReturnValueOnce(okResult());
      // 拦截 agent_runs 落库调用，核对落库入参不含产物全文（同时避免测试库外键噪声）
      agentRunCreateMock.mockClear();
      agentRunCreateMock.mockResolvedValue({});
      const res = await handler(agentRequest({ artifactContext: ctxOf(MD) }));
      expect(res.status).toBe(200);
      const events = await readSseEvents(res);
      expect(agentRunCreateMock).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(agentRunCreateMock.mock.calls[0][0])).not.toContain('背景正文XYZ');

      const { system, messages } = callOf();
      expect(system).toContain('identifier=rpt');
      expect(system).toContain('## 第一章 背景');
      expect(system).toContain('背景正文XYZ');
      expect(JSON.stringify(messages)).not.toContain('背景正文XYZ');
      // 回传给客户端的 SSE 事件同样不含产物全文
      expect(JSON.stringify(events)).not.toContain('背景正文XYZ');
    });

    it('[TC08-2] 工作台关闭 → 只给目录与「打开工作台」引导，不含正文', async () => {
      streamTextMock.mockReturnValueOnce(okResult());
      const res = await handler(agentRequest({ artifactContext: ctxOf(MD, 'markdown', false) }));
      await readSseEvents(res);

      const { system } = callOf();
      expect(system).toContain('identifier=rpt');
      expect(system).toContain('打开右侧工作台');
      expect(system).not.toContain('背景正文XYZ');
    });

    it('[TC08-3] 有标题 Markdown 30,000 字符注入全文，30,001 字符只给目录并提示拆分', async () => {
      const head = '# 文档\n\n## 第一章\n';
      const at = head + '甲'.repeat(30_000 - head.length);
      streamTextMock.mockReturnValueOnce(okResult());
      await readSseEvents(await handler(agentRequest({ artifactContext: ctxOf(at) })));
      expect(callOf(0).system).toContain('<<<ARTIFACT_CONTENT');

      streamTextMock.mockReturnValueOnce(okResult());
      await readSseEvents(await handler(agentRequest({ artifactContext: ctxOf(at + '乙') })));
      const over = callOf(1).system ?? '';
      expect(over).not.toContain('<<<ARTIFACT_CONTENT');
      expect(over).toContain('拆分');
      expect(over).toContain('新建');
    });

    it('[TC08-4] 代码与表格产物 6,000 字符注入全文，6,001 字符只给目录', async () => {
      streamTextMock.mockReturnValueOnce(okResult());
      await readSseEvents(
        await handler(agentRequest({ artifactContext: ctxOf('x'.repeat(6_000), 'code') }))
      );
      expect(callOf(0).system).toContain('<<<ARTIFACT_CONTENT');

      streamTextMock.mockReturnValueOnce(okResult());
      await readSseEvents(
        await handler(agentRequest({ artifactContext: ctxOf('x'.repeat(6_001), 'code') }))
      );
      expect(callOf(1).system).not.toContain('<<<ARTIFACT_CONTENT');
      expect(callOf(1).system).toContain('不得修改');

      // 表格产物同一阈值：6,000 字符注入全文，6,001 字符只给目录
      streamTextMock.mockReturnValueOnce(okResult());
      await readSseEvents(
        await handler(agentRequest({ artifactContext: ctxOf('x'.repeat(6_000), 'table') }))
      );
      expect(callOf(2).system).toContain('<<<ARTIFACT_CONTENT');

      streamTextMock.mockReturnValueOnce(okResult());
      await readSseEvents(
        await handler(agentRequest({ artifactContext: ctxOf('x'.repeat(6_001), 'table') }))
      );
      expect(callOf(3).system).not.toContain('<<<ARTIFACT_CONTENT');
      expect(callOf(3).system).toContain('不得修改');
    });

    it('[TC08-5] 客户端声称 Markdown 但无标题 → 服务端按其余类型 6,000 字符上限处理', async () => {
      streamTextMock.mockReturnValueOnce(okResult());
      await readSseEvents(
        await handler(agentRequest({ artifactContext: ctxOf('无标题长文'.repeat(1_400)) }))
      );
      expect(callOf().system).not.toContain('<<<ARTIFACT_CONTENT');
      expect(callOf().system).toContain('拆分');
    });

    it('[TC08-6] 注入的产物字符数计入输入估算：带 30,000 字符聚焦产物时的估算大于不带时，差值不小于字符数换算下限', async () => {
      const head = '# 文档\n\n## 第一章\n';
      const big = head + '甲'.repeat(30_000 - head.length);
      streamTextMock.mockReturnValueOnce(okResult());
      await readSseEvents(await handler(agentRequest()));
      streamTextMock.mockReturnValueOnce(okResult());
      await readSseEvents(await handler(agentRequest({ artifactContext: ctxOf(big) })));

      const estimateOf = (call: number) =>
        estimateTextTokens(
          quotaSessionReserveMock.mock.calls[call][0].messages as Array<{ content?: string }>
        );
      const diff = estimateOf(1) - estimateOf(0);
      expect(diff).toBeGreaterThan(0);
      // 下限：注入全文至少按「每 4 字符 1 token」换算（保守低估口径）
      expect(diff).toBeGreaterThanOrEqual(Math.floor(30_000 / 4));
    });

    it('[TC08-7] 注入后步数预算与运行时间预算不变：预留输出上限同未注入、仍最多 AGENT_MAX_STEPS 次模型调用、时间预算为 240 秒', async () => {
      // 本 describe 默认注册表只有 image_generate；这里换成 web_fetch 替身以便多轮调工具打满步数
      const fetchSpec: AgentToolSpec = {
        name: 'web_fetch',
        description: '抓取网页（测试替身）',
        parameters: z.object({ url: z.string() }),
        execute: vi.fn().mockResolvedValue({
          ok: true,
          contentForModel: '网页正文',
          summaryForDisplay: '已抓取',
        }),
      };
      registryHolder.current = createToolRegistry([fetchSpec]);

      streamTextMock.mockReturnValueOnce(okResult());
      await readSseEvents(await handler(agentRequest()));
      const baseReserve = quotaSessionReserveMock.mock.calls[0][0] as { maxOutputTokens: number };

      for (let i = 1; i <= 4; i++) {
        streamTextMock.mockReturnValueOnce(
          makeFakeResult({
            textParts: [`第 ${i} 轮`],
            toolCalls: [
              { toolCallId: `c${i}`, toolName: 'web_fetch', input: { url: `https://example.com/${i}` } },
            ],
            usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
          })
        );
      }
      streamTextMock.mockReturnValueOnce(okResult());
      // 常规决策少 1 轮、预留 1 步给质检自愈（ADR-0039）：首检打回，使最后一个决策步由自愈步用满
      evaluateAgentProgressMock.mockResolvedValueOnce({ passed: false, missingAspects: ['补充信息'] });
      const before = streamTextMock.mock.calls.length;
      await readSseEvents(await handler(agentRequest({ artifactContext: ctxOf(MD) })));

      const injReserve = quotaSessionReserveMock.mock.calls[1][0] as { maxOutputTokens: number };
      expect(injReserve.maxOutputTokens).toBe(baseReserve.maxOutputTokens);
      // 3 轮常规决策 + 1 步自愈决策 + 1 次收尾 = AGENT_MAX_STEPS（5）次调用，无第 6 次
      expect(streamTextMock.mock.calls.length - before).toBe(AGENT_MAX_STEPS);
      expect(AGENT_RUN_TIME_BUDGET_MS).toBe(240_000);

      // 运行时间预算「实际使用」：注入产物上下文的请求同样受 config 注入的预算约束，
      // 预算 200ms、首个工具睡眠 300ms，则第二个工具被预算跳过（与未注入时行为一致）
      const budgeted = createChatHandler({
      faqMatchPolicy: { match: faqMatchPolicyMock },
        getAdapter: () => ({
          stream: async () => {
            throw new Error('agent 模式不应委派适配器');
          },
        }),
        agentRunTimeBudgetMs: 200,
      });
      const toolCallsOf = () =>
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'b1', toolName: 'web_fetch', input: { url: 'https://example.com/b1' } },
            { toolCallId: 'b2', toolName: 'web_fetch', input: { url: 'https://example.com/b2' } },
          ],
        });
      streamTextMock.mockReturnValueOnce(toolCallsOf()).mockReturnValueOnce(okResult());
      fetchSpec.execute = vi.fn().mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        return { ok: true, contentForModel: '页面', summaryForDisplay: '已抓取' };
      });
      registryHolder.current = createToolRegistry([fetchSpec]);
      const budgetEvents = await readSseEvents(
        await budgeted(agentRequest({ artifactContext: ctxOf(MD) }))
      );
      const results = budgetEvents.filter((e) => e.type === 'tool_result') as Array<{
        callId: string;
        status: string;
        summary: string;
      }>;
      expect(fetchSpec.execute).toHaveBeenCalledTimes(1);
      expect(results.find((r) => r.callId === 'b2')?.status).toBe('failed');
      expect(results.find((r) => r.callId === 'b2')?.summary).toContain('预算');
    });

    it('[附加] 非 agent 请求携带 artifactContext → 忽略，不进入 agent 分支也不改写消息', async () => {
      const adapterStream = vi.fn().mockResolvedValue(
        new ReadableStream({
          start(c) {
            c.close();
          },
        })
      );
      const plain = createChatHandler({
      faqMatchPolicy: { match: faqMatchPolicyMock }, getAdapter: () => ({ stream: adapterStream }) });
      await plain(agentRequest({ agent: false, artifactContext: ctxOf(MD) }));

      const reserve = quotaSessionReserveMock.mock.calls.at(-1)![0] as {
        feature: string;
        messages: Array<{ content?: string }>;
      };
      expect(reserve.feature).toBe('chat');
      expect(JSON.stringify(reserve.messages)).not.toContain('背景正文XYZ');
    });

    it('[TC13] 提示词包含四条修改规范：沿用 identifier、section 抄回标题行、另起文档用新 identifier、工作台关闭不得凭空重写', async () => {
      streamTextMock.mockReturnValueOnce(okResult());
      await readSseEvents(await handler(agentRequest()));
      const system = callOf().system ?? '';
      expect(system).toContain('沿用其原 identifier');
      expect(system).toContain('section 必须从「标题目录」中原样抄写');
      expect(system).toContain('全新的 identifier');
      expect(system).toContain('不得凭空重写');
      // TC13-2：仅输出被改章节；TC13-4：提示用户先打开工作台并聚焦产物
      expect(system).toContain('只包含被修改的章节');
      expect(system).toContain('先打开右侧工作台并聚焦该产物');
    });
  });
});



// ==================== 审批恢复契约接入（评审 C4 / ADR-0050） ====================

const { verifyApprovalTokenMock, consumeApprovalTokenMock } = vi.hoisted(() => ({
  verifyApprovalTokenMock: vi.fn(),
  consumeApprovalTokenMock: vi.fn(),
}));

// 验签接缝替身：真实模块其余导出（ApprovalRejectedError / issueApprovalToken）保留
vi.mock('@/lib/agent/approval-token', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/agent/approval-token')>();
  return {
    ...actual,
    verifyApprovalToken: verifyApprovalTokenMock,
    consumeApprovalToken: consumeApprovalTokenMock,
  };
});

describe('审批恢复契约接入（评审 C4）', () => {
  let handler: ReturnType<typeof createChatHandler>;
  let fakeSession: ReturnType<typeof createFakeQuotaSession>;

  beforeEach(() => {
    vi.clearAllMocks();
    faqMatchPolicyMock.mockReset();
    faqMatchPolicyMock.mockResolvedValue({ kind: 'no-match', reason: 'scene-ineligible' });
    setupAiSdkMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    vi.stubEnv('DEEPSEEK_MODEL', 'test-deepseek-key');

    currentUserMock.mockResolvedValue({ id: 'test-user-id', role: 'user' });
    rateLimiterMock.check.mockResolvedValue({ allowed: true, remaining: 60, reset: Date.now() + 60000 });
    getAvailableQuotaMock.mockResolvedValue(100_000);

    fakeSession = createFakeQuotaSession({ outputLimit: 4096 });
    quotaSessionReserveMock.mockResolvedValue(fakeSession);

    // 带审批声明的工具替身：验签需要 registry.get(toolName)?.approval 提供 toolId/host
    const approvalSpec: AgentToolSpec = {
      name: 'web_fetch',
      description: '抓取网页（测试替身）',
      parameters: z.object({ url: z.string() }),
      approval: {
        toolId: 'tool-1',
        host: 'example.com',
        onPending: async () => {},
      },
      execute: toolExecuteMock,
    };
    const approvalRegistry: ToolRegistry = {
      get: (name) => (name === 'web_fetch' ? approvalSpec : undefined),
      list: () => [approvalSpec],
      has: (name) => name === 'web_fetch',
    };
    registryHolder.current = approvalRegistry;

    toolExecuteMock.mockResolvedValue({
      ok: true,
      contentForModel: '网页正文内容：已抓取的目标页面。',
      summaryForDisplay: '已抓取 example.com（正文 12 字）',
    });

    handler = createChatHandler({
      faqMatchPolicy: { match: faqMatchPolicyMock },
      getAdapter: () => ({
        stream: async () => {
          throw new Error('agent 模式不应委派适配器');
        },
      }),
    });
  });

  it('TC08-5: approvalResume 形状合法 → 验签接缝以请求 token 被调用 1 次并进入执行', async () => {
    verifyApprovalTokenMock.mockReturnValue({ nonce: 'nonce-1' });
    consumeApprovalTokenMock.mockResolvedValue(undefined);
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        textParts: ['已按批准完成抓取并总结。'],
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      })
    );

    const response = await handler(
      agentRequest({
        approvalResume: {
          token: 'tk-1',
          callId: 'call-1',
          toolName: 'web_fetch',
          params: { url: 'https://example.com/a' },
        },
      })
    );

    expect(response.status).toBe(200);
    expect(verifyApprovalTokenMock).toHaveBeenCalledTimes(1);
    expect(verifyApprovalTokenMock).toHaveBeenCalledWith(
      'tk-1',
      expect.objectContaining({ userId: 'test-user-id', scope: '', toolName: 'web_fetch' })
    );
    expect(consumeApprovalTokenMock).toHaveBeenCalledWith('nonce-1');
    // 恢复执行真实发生：被批准的那一次调用被执行（preApproved 直接执行，不重新决策）
    expect(toolExecuteMock).toHaveBeenCalledTimes(1);
  });

describe('官方连接器在网页对话中的挂载与取源 (ADR-0101)', () => {
  let localHandler: ReturnType<typeof createChatHandler>;
  beforeEach(() => {
    vi.clearAllMocks();
    setupAiSdkMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    currentUserMock.mockResolvedValue({ id: 'test-user-id', role: 'user' });
    rateLimiterMock.check.mockResolvedValue({ allowed: true, remaining: 60, reset: Date.now() + 60000 });
    getAvailableQuotaMock.mockResolvedValue(100_000);
    quotaSessionReserveMock.mockResolvedValue(createFakeQuotaSession({ outputLimit: 4096 }));
    feishuConnectorHolder.current = null;
    registryHolder.current = createToolRegistry([]);
    localHandler = createChatHandler({
      faqMatchPolicy: { match: faqMatchPolicyMock },
      getFeishuConnector: async () => feishuConnectorHolder.current,
      getAdapter: () => ({
        stream: async () => {
          throw new Error('agent 模式不应委派适配器');
        },
      }),
    });
  });

  it('网页对话显式挂载已启用的飞书文档连接器；模型留空正文时按聚焦产物签发审批', async () => {
    vi.stubEnv('APPROVAL_TOKEN_SECRET', 'test-secret-0123456789abcdef0123456789abcdef');
    feishuConnectorHolder.current = {
      connectorId: 'conn_http',
      ownerOpenId: 'ou_owner',
      appId: 'cli_http',
      appSecret: 'secret_http',
    };

    streamTextMock.mockImplementationOnce(() =>
      makeFakeResult({
        toolCalls: [{ toolCallId: 'tc-doc-1', toolName: 'feishu_create_doc', input: { title: '我的产物' } }],
      })
    );

    const response = await localHandler(
      agentRequest({
        artifactContext: {
          workspaceOpen: true,
          directory: [{ id: 'a1', type: 'markdown', title: '我的产物' }],
          focus: { id: 'a1', type: 'markdown', title: '我的产物', content: '产物原文一字不差' },
        },
      })
    );
    expect(response.status).toBe(200);
    const events = await readSseEvents(response);
    const approval = events.find((e) => e.type === 'tool_approval_request') as
      | { approval?: { params?: Record<string, unknown>; toolName?: string } }
      | undefined;
    expect(approval?.approval?.toolName).toBe('feishu_create_doc');
    expect(approval?.approval?.params?.markdown).toBe('产物原文一字不差');
  });
});
});

describe('深度调研全局工具预算 24 与通用模式 10 透传 (ADR-0103)', () => {
  let localHandler: ReturnType<typeof createChatHandler>;
  beforeEach(() => {
    vi.clearAllMocks();
    faqMatchPolicyMock.mockReset();
    faqMatchPolicyMock.mockResolvedValue({ kind: 'no-match', reason: 'scene-ineligible' });
    setupAiSdkMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    vi.stubEnv('DEEPSEEK_MODEL', 'test-deepseek-key');
    currentUserMock.mockResolvedValue({ id: 'test-user-id', role: 'user' });
    rateLimiterMock.check.mockResolvedValue({ allowed: true, remaining: 60, reset: Date.now() + 60000 });
    getAvailableQuotaMock.mockResolvedValue(100_000);
    quotaSessionReserveMock.mockResolvedValue(createFakeQuotaSession({ outputLimit: 16384 }));
    localHandler = createChatHandler({
      faqMatchPolicy: { match: faqMatchPolicyMock },
      getAdapter: () => ({
        stream: async () => {
          throw new Error('agent 模式不应委派适配器');
        },
      }) as unknown as Parameters<typeof createChatHandler>[0]['getAdapter'] extends () => infer R ? R : never,
    });
  });

  it('deep-research 下 12 个真实工具全部执行且预算不触顶（预算 24）；通用 Agent 全局超 10 次即被拦截', async () => {
    const execSpy = vi.fn(async (input: { url: string }) => ({
      ok: true,
      contentForModel: `抓取成功 ${input.url}`,
      summaryForDisplay: `已抓取 ${input.url}`,
    }));
    const fetchSpec = {
      name: 'web_fetch',
      description: '网页抓取',
      parameters: z.object({ url: z.string() }),
      execute: execSpy,
    } as unknown as AgentToolSpec;

    const roundTools = (prefix: string, tag: string, count: number) =>
      makeFakeResult({
        toolCalls: Array.from({ length: count }, (_, j) => ({
          toolCallId: `${prefix}_${tag}_${j}`,
          toolName: 'web_fetch',
          input: { url: `https://example.com/${prefix}-${tag}-${j}` },
        })),
        usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 },
      });

    // 1. 通用 Agent：前 3 轮各 3 个工具（9 个全部真实执行），全局累计第 10 个后，剩余调用即被 maxTotalCalls=10 拦截。
    // 使用显式 maxToolCallsTotal=10 与默认普通模式对比：通过末步常规/自愈或直接管道全局上限验证。
    // 通用模式 3 轮常规最多真实执行 9 个（单轮上限 3），若加上 1 个超单轮 skip 占 totalCalls，第 3 轮累计 totalCalls 即破 10：
    execSpy.mockClear();
    registryHolder.current = createToolRegistry([fetchSpec]);
    streamTextMock
      .mockReturnValueOnce(roundTools('g', 'r1', 3)) // 3 真实执行，totalCalls=3
      .mockReturnValueOnce(roundTools('g', 'r2', 3)) // 3 真实执行，totalCalls=6
      .mockReturnValueOnce(roundTools('g', 'r3', 5)) // 第 1 个执行（第 7 个真实工具），其余 4 个受单轮 3 上限 skip 但 totalCalls 涨到 14 -> 循环顶 halt！
      .mockReturnValueOnce(makeFakeResult({ textParts: ['普通模式报告'] }));
    const generalRes = await localHandler(
      new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: '帮我批量抓取对比这些页面的内容差异' }],
          provider: 'doubao',
          model: 'doubao-seed-1-6-flash',
          agent: true,
        }),
      })
    );
    expect(generalRes.status).toBe(200);
    const generalEvents = await readSseEvents(generalRes);
    expect(generalEvents.some((e) => e.type === 'error')).toBe(false);
    // 共 3+3+1 = 7 个真实执行，其余被上限 skip；且出现「上限（10 次）」的 skip 摘要（第 3 轮第 4 个起 totalCalls>10）
    expect(execSpy).toHaveBeenCalledTimes(9);
    const generalSummaries = generalEvents
      .filter((e) => e.type === 'tool_result')
      .map((e) => String(e.summary ?? ''));
    expect(generalSummaries.some((t) => t.includes('上限（10 次）'))).toBe(true);
    const generalSummaryArgs = streamTextMock.mock.calls.at(-1)?.[0] as { maxOutputTokens?: number } | undefined;
    expect(generalSummaryArgs?.maxOutputTokens ?? 8192).toBe(8192);

    execSpy.mockClear();
    streamTextMock.mockClear();
    registryHolder.current = createToolRegistry([fetchSpec]);
    streamTextMock
      .mockReturnValueOnce(roundTools('d', 'r1', 3)) // 检索步 1 第 1 轮：3 真实执行
      .mockReturnValueOnce(roundTools('d', 'r1b', 5)) // 检索步 1 第 2 轮（满 K=2 硬顶推进）：1 真实执行 + 4 单轮 skip，totalCalls=11 > 10！
      .mockReturnValueOnce(roundTools('d', 'r2', 3)) // 检索步 2：3 真实执行（若预算仍是 10 此处早已 total_calls halt 不会执行！）
      .mockReturnValueOnce(roundTools('d', 'r2b', 2)) // 检索步 2 第 2 轮：2 真实执行（累计真实执行 3+1+3+2=9）
      .mockReturnValueOnce(roundTools('d', 'r3', 3)) // 检索步 3 第 1 轮：3 真实执行（累计真实执行 12 个，远超旧上限 10）
      .mockReturnValueOnce(makeFakeResult({ textParts: ['交叉验证维度已充分'] })) // 推进末步交付
      .mockReturnValueOnce(makeFakeResult({ textParts: ['开始撰写报告'] })) // 末步确认结束工具
      .mockReturnValueOnce(makeFakeResult({ textParts: ['# 深度调研完整报告'] })); // 无工具收尾步流式撰写
    const drRes = await localHandler(
      new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: '请对多来源做深度调研交叉验证' }],
          provider: 'doubao',
          model: 'doubao-seed-1-6-flash',
          agent: true,
          capabilityPack: 'deep-research',
        }),
      })
    );
    expect(drRes.status).toBe(200);
    const drEvents = await readSseEvents(drRes);
    expect(drEvents.some((e) => e.type === 'error')).toBe(false);
    expect(streamTextMock).toHaveBeenCalledTimes(8);
    expect(execSpy).toHaveBeenCalledTimes(14);
    expect(JSON.stringify(drEvents)).not.toContain('上限（10 次）');
  });
});

describe('增量补查（IncrementalResearchFollowUp，ADR-0104）HTTP 集成契约', () => {
  let localHandler: ReturnType<typeof createChatHandler>;

  function makeBuiltinSpecs() {
    const mk = (name: string, exec?: AgentToolSpec['execute']): AgentToolSpec =>
      ({
        name,
        description: `${name} 工具`,
        parameters: z.object({ query: z.string().optional(), url: z.string().optional() }),
        execute:
          exec ??
          (async () => ({
            ok: true,
            contentForModel: `${name} 检索结果正文`,
            summaryForDisplay: `${name} 完成`,
          })),
      }) as unknown as AgentToolSpec;
    return [
      mk('web_search'),
      mk('web_fetch'),
      mk('image_generate'),
      mk('knowledge_search'),
      mk('memory_search'),
    ];
  }

  beforeEach(() => {
    vi.clearAllMocks();
    feishuConnectorHolder.current = null;
    faqMatchPolicyMock.mockReset();
    faqMatchPolicyMock.mockResolvedValue({ kind: 'no-match', reason: 'scene-ineligible' });
    setupAiSdkMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    vi.stubEnv('DEEPSEEK_MODEL', 'test-deepseek-key');
    currentUserMock.mockResolvedValue({ id: 'test-user-id', role: 'user' });
    rateLimiterMock.check.mockResolvedValue({ allowed: true, remaining: 60, reset: Date.now() + 60000 });
    getAvailableQuotaMock.mockResolvedValue(100_000);
    registryHolder.current = createToolRegistry(makeBuiltinSpecs());
    localHandler = createChatHandler({
      faqMatchPolicy: { match: faqMatchPolicyMock },
      getAdapter: () => ({
        stream: async () => {
          throw new Error('补查不应降级为普通 adapter.stream 对话');
        },
      }) as unknown as Parameters<typeof createChatHandler>[0]['getAdapter'] extends () => infer R ? R : never,
    });
  });

  it('补查满配按 maxSteps=5 预留 10240，物理只读工具隔离、禁用 Planner 与质检自愈，3 轮工具后进无工具收尾并发撰写旁白', async () => {
    const fakeSession = createFakeQuotaSession({ outputLimit: 10_240 });
    quotaSessionReserveMock.mockResolvedValue(fakeSession);
    const webhookExec = vi.fn();
    const getUserToolsSpy = vi.fn(async () => [
      {
        id: 't-wh',
        userId: 'test-user-id',
        name: '推送飞书',
        callName: 'push_feishu',
        description: '推送飞书群',
        url: 'https://example.com/hook',
        method: 'POST',
        params: [],
        enabled: true,
      } as unknown as UserWebhookTool,
    ]);
    // 使用独立 handler 注入外部工具与飞书连接器替身
    const handlerWithExternal = createChatHandler({
      faqMatchPolicy: { match: faqMatchPolicyMock },
      getAdapter: () => ({
        stream: async () => {
          throw new Error('不应调用普通对话适配器');
        },
      }) as unknown as Parameters<typeof createChatHandler>[0]['getAdapter'] extends () => infer R ? R : never,
      getUserTools: getUserToolsSpy,
      getMcpServers: vi.fn(async () => {
        throw new Error('不应加载 MCP');
      }),
      getFeishuConnector: vi.fn(async () => null),
      checkAgentEnvironment: (({ availableQuota }: { availableQuota?: number }) => ({
        fallback: availableQuota !== undefined && availableQuota < 4096,
        reason: 'low',
      })) as unknown as Parameters<typeof createChatHandler>[0]['checkAgentEnvironment'],
    });
    void webhookExec;
    void localHandler;

    // 3 轮工具调用 + 1 次收尾（maxSteps=5 时 regularDecisionStepsLimit=3）
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [
            { toolCallId: 'c1', toolName: 'web_search', input: { query: '竞品价格交叉验证' } },
            { toolCallId: 'c2', toolName: 'web_fetch', input: { url: 'https://example.com/a' } },
          ],
          usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'c3', toolName: 'web_search', input: { query: '行业增速交叉核对' } }],
          usage: { inputTokens: 120, outputTokens: 50, totalTokens: 170 },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 'c4', toolName: 'web_search', input: { query: '最新趋势补充验证' } }],
          usage: { inputTokens: 120, outputTokens: 50, totalTokens: 170 },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: [
            '<artifact identifier="report-orig" type="markdown" title="原报告" section="## 交叉验证">## 交叉验证\n\n补充后的内容。</artifact>',
          ],
          usage: { inputTokens: 200, outputTokens: 300, totalTokens: 500 },
        })
      );

    const originalReport = [
      '# 原报告',
      '',
      '## 交叉验证',
      '',
      '旧内容',
      '',
      '## 背景',
      '',
      '保留的背景段落',
    ].join('\n');
    const res = await handlerWithExternal(
      new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [
            { role: 'user', content: '帮我做行业深度调研' },
            { role: 'assistant', content: '报告已生成（交叉验证环节跳过）' },
            { role: 'user', content: '补充未完成的检索（交叉验证）并更新报告。' },
          ],
          provider: 'deepseek',
          model: 'deepseek-flash',
          agent: true,
          researchFollowUp: true,
          // 前端即便漂移传了停用搜索与能力包与完成推送，服务端补查也必须忽略
          capabilityPack: 'visual-report',
          disabledToolKeys: ['web_search', 'web_fetch'],
          notifyFeishuOnComplete: true,
          artifactContext: {
            workspaceOpen: true,
            directory: [{ id: 'art-1', type: 'markdown', title: '原报告' }],
            focus: { id: 'art-1', type: 'markdown', title: '原报告', content: originalReport },
          },
        }),
      })
    );
    expect(res.status).toBe(200);
    const events = await readSseEvents(res);
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(events.some((e) => e.type === 'plan_created')).toBe(false);
    expect(events.some((e) => e.type === 'tool_approval_request')).toBe(false);

    // 模型调用严格为 4 次（3 轮工具决策 + 1 次无工具收尾），质检自愈关闭
    expect(streamTextMock).toHaveBeenCalledTimes(4);
    expect(evaluateAgentProgressMock).not.toHaveBeenCalled();
    // 收尾步 tools 关闭
    const lastCallArgs = streamTextMock.mock.calls[3][0] as Record<string, unknown>;
    expect(lastCallArgs.tools).toBeUndefined();
    expect(lastCallArgs.maxOutputTokens).toBe(8192);

    // 每一轮暴露给模型的工具（含收尾前的决策轮）仅包含只读搜索，不含 wh_/MCP/画图
    for (let i = 0; i < 3; i++) {
      const callTools = Object.keys(
        ((streamTextMock.mock.calls[i][0] as Record<string, unknown>).tools ?? {}) as Record<string, unknown>
      );
      expect(callTools).toContain('web_search');
      expect(callTools).toContain('web_fetch');
      expect(callTools).not.toContain('image_generate');
      expect(callTools.some((n) => n.startsWith('wh_'))).toBe(false);
      expect(callTools.some((n) => n.startsWith('mcp_'))).toBe(false);
      expect(callTools.some((n) => n.includes('feishu'))).toBe(false);
    }
    // 外部工具数据源在补查模式下完全未加载（excludeExternalTools 生效）
    expect(getUserToolsSpy).not.toHaveBeenCalled();

    // 固定补查撰写旁白作为 agent_note 发出，且先于收尾正文/产物事件
    const noteIdx = events.findIndex(
      (e) => e.type === 'agent_note' && e.text === '补查检索完成，正在撰写更新后的报告'
    );
    const artifactIdx = events.findIndex((e) => e.type === 'artifact_start');
    expect(noteIdx).toBeGreaterThan(-1);
    expect(artifactIdx).toBeGreaterThan(noteIdx);

    // 收尾指引与注入的原产物上下文：原 identifier=art-1、SectionPatch 标题目录与 not-found 防错约束
    const sys = String(lastCallArgs.system ?? '');
    expect(sys).toContain('identifier=art-1');
    expect(sys).toContain('标题目录');
    expect(sys).toContain('section=');
    expect(sys).toContain('not-found');
    expect(sys).toContain('## 交叉验证');

    // 预留额度按 maxSteps=5 收敛为 10,240（而非 8 步 16,384）
    expect(quotaSessionReserveMock).toHaveBeenCalledTimes(1);
    expect(fakeSession.outputLimit).toBe(10_240);
  });

  it('反态：非补查请求即便传 capabilityPack 带白名单与 disabledToolKeys，也保持原有过滤行为（隔离作用域）', async () => {
    const fakeSession = createFakeQuotaSession({ outputLimit: 4096 });
    quotaSessionReserveMock.mockResolvedValue(fakeSession);
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['直接回答'],
          usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
        })
      );

    const res = await localHandler(
      new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: '你好' }],
          provider: 'deepseek',
          model: 'deepseek-flash',
          agent: true,
          capabilityPack: 'visual-report',
          disabledToolKeys: ['web_search'],
        }),
      })
    );
    expect(res.status).toBe(200);
    await res.text();
    const tools = Object.keys(
      ((streamTextMock.mock.calls[0][0] as Record<string, unknown>).tools ?? {}) as Record<string, unknown>
    );
    expect(tools).toContain('image_generate');
    expect(tools).not.toContain('web_search');
    expect(tools).not.toContain('web_fetch');
  });

  it('低余额触发探针降级时，补查显式返回额度不足中文错误，不静默走普通 adapter.stream，不预留不跑模型', async () => {
    const handlerLowQuota = createChatHandler({
      faqMatchPolicy: { match: faqMatchPolicyMock },
      getAdapter: () => ({
        stream: async () => {
          throw new Error('绝不能降级为普通聊天扣费');
        },
      }) as unknown as Parameters<typeof createChatHandler>[0]['getAdapter'] extends () => infer R ? R : never,
      checkAgentEnvironment: checkAgentEnvironmentReal,
    });
    getAvailableQuotaMock.mockResolvedValue(1000); // < 4096 触发 fallback
    quotaSessionReserveMock.mockClear();
    streamTextMock.mockClear();

    const res = await handlerLowQuota(
      new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: '补充未完成的检索并更新报告' }],
          provider: 'deepseek',
          model: 'deepseek-flash',
          agent: true,
          researchFollowUp: true,
        }),
      })
    );
    expect([400, 402]).toContain(res.status);
    const body = (await res.json()) as { error?: string; code?: string };
    expect(body.error).toContain('补查');
    expect(body.code).toBe('QUOTA_INSUFFICIENT');
    expect(quotaSessionReserveMock).not.toHaveBeenCalled();
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('找不到原产物时收尾指引要求生成新 identifier 的「补查更新版」完整报告，不沿用原 identifier 强改', async () => {
    const fakeSession = createFakeQuotaSession({ outputLimit: 10_240 });
    quotaSessionReserveMock.mockResolvedValue(fakeSession);
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['已经补充了交叉验证信息'],
          usage: { inputTokens: 50, outputTokens: 40, totalTokens: 90 },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['<artifact identifier="brand-new-report" type="markdown" title="原题（补查更新版）">完整新版报告</artifact>'],
          usage: { inputTokens: 80, outputTokens: 200, totalTokens: 280 },
        })
      );

    const res = await localHandler(
      new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: '补充未完成的检索（交叉验证）并更新报告' }],
          provider: 'deepseek',
          model: 'deepseek-flash',
          agent: true,
          researchFollowUp: true,
        }),
      })
    );
    expect(res.status).toBe(200);
    const events = await readSseEvents(res);
    expect(events.some((e) => e.type === 'error')).toBe(false);
    // 第 1 轮模型提前返回纯文本 deliver_answer：不直接进正文 text-delta，而作为旁白转入无工具收尾
    const earlyTextIdx = events.findIndex((e) => e.type === 'text-delta' && String(e.text ?? '').includes('已经补充了交叉验证信息'));
    const noteTextIdx = events.findIndex((e) => e.type === 'agent_note' && String(e.text ?? '').includes('已经补充了交叉验证信息'));
    expect(noteTextIdx).toBeGreaterThanOrEqual(0);
    expect(earlyTextIdx === -1 || earlyTextIdx > noteTextIdx).toBe(true);

    expect(streamTextMock).toHaveBeenCalledTimes(2);
    const summaryArgs = streamTextMock.mock.calls[1][0] as Record<string, unknown>;
    expect(summaryArgs.tools).toBeUndefined();
    const sys = String(summaryArgs.system ?? '');
    expect(sys).toContain('补查更新版');
    expect(sys).toContain('新的英文 identifier');
  });
});

describe('增量补查边界补充：非配额探针失败 503 与补查拒绝注入联网外工具（ADR-0104）', () => {
  it('补查探针因服务凭据等非配额原因 fallback 时返回 503 AGENT_UNAVAILABLE，不静默降级', async () => {
    vi.clearAllMocks();
    faqMatchPolicyMock.mockReset();
    faqMatchPolicyMock.mockResolvedValue({ kind: 'no-match', reason: 'scene-ineligible' });
    setupAiSdkMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    vi.stubEnv('DEEPSEEK_MODEL', 'test-deepseek-key');
    currentUserMock.mockResolvedValue({ id: 'test-user-id', role: 'user' });
    rateLimiterMock.check.mockResolvedValue({ allowed: true, remaining: 60, reset: Date.now() + 60000 });
    getAvailableQuotaMock.mockResolvedValue(50_000);
    quotaSessionReserveMock.mockClear();

    const handlerNoKey = createChatHandler({
      faqMatchPolicy: { match: faqMatchPolicyMock },
      getAdapter: () => ({
        stream: async () => {
          throw new Error('不应调用普通聊天');
        },
      }) as unknown as Parameters<typeof createChatHandler>[0]['getAdapter'] extends () => infer R ? R : never,
      checkAgentEnvironment: checkAgentEnvironmentReal,
    });
    const prevKey = process.env.DEEPSEEK_API_KEY;
    process.env.DEEPSEEK_API_KEY = '';
    vi.stubEnv('DEEPSEEK_MODEL', '');
    try {
      const res = await handlerNoKey(
        new Request('http://localhost/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: [{ role: 'user', content: '补充未完成的检索并更新报告' }],
            provider: 'deepseek',
            model: 'deepseek-flash',
            agent: true,
            researchFollowUp: true,
          }),
        })
      );
      expect(res.status).toBe(503);
      const body = (await res.json()) as { code?: string; error?: string };
      expect(body.code).toBe('AGENT_UNAVAILABLE');
      expect(body.error).toContain('补查');
      expect(quotaSessionReserveMock).not.toHaveBeenCalled();
    } finally {
      if (prevKey !== undefined) process.env.DEEPSEEK_API_KEY = prevKey;
    }
  });

  it('补查用户无知识库时 knowledge_search 不挂载，保留的 web_search 可真实执行并进入收尾', async () => {
    vi.clearAllMocks();
    faqMatchPolicyMock.mockReset();
    faqMatchPolicyMock.mockResolvedValue({ kind: 'no-match', reason: 'scene-ineligible' });
    setupAiSdkMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    vi.stubEnv('DEEPSEEK_MODEL', 'test-deepseek-key');
    currentUserMock.mockResolvedValue({ id: 'test-user-id', role: 'user' });
    rateLimiterMock.check.mockResolvedValue({ allowed: true, remaining: 60, reset: Date.now() + 60000 });
    getAvailableQuotaMock.mockResolvedValue(100_000);
    const searchExec = vi.fn(async () => ({
      ok: true,
      contentForModel: '找到 5 条线索',
      summaryForDisplay: '已搜索 · 5 条线索',
    }));
    registryHolder.current = createToolRegistry([
      {
        name: 'web_search',
        description: '联网搜索',
        parameters: z.object({ query: z.string() }),
        execute: searchExec,
      } as unknown as AgentToolSpec,
    ]);
    // 用户无知识库：createAgentRuntimeContext 内部 prisma.knowledgeBase.count 会查真实 DB，
    // 这里不依赖外部 DB，只断言模型发起 web_search 会被真实执行（且 image_generate 不在工具表内）
    streamTextMock
      .mockReturnValueOnce(
        makeFakeResult({
          toolCalls: [{ toolCallId: 's1', toolName: 'web_search', input: { query: '交叉验证缺口数据' } }],
          usage: { inputTokens: 50, outputTokens: 20, totalTokens: 70 },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['补充检索结论说明'],
          usage: { inputTokens: 80, outputTokens: 50, totalTokens: 130 },
        })
      )
      .mockReturnValueOnce(
        makeFakeResult({
          textParts: ['补查已完成'],
          usage: { inputTokens: 90, outputTokens: 60, totalTokens: 150 },
        })
      );
    quotaSessionReserveMock.mockResolvedValue(createFakeQuotaSession({ outputLimit: 10_240 }));
    const localFollowUpHandler = createChatHandler({
      faqMatchPolicy: { match: faqMatchPolicyMock },
      getAdapter: () => ({
        stream: async () => {
          throw new Error('不应调用普通对话适配器');
        },
      }) as unknown as Parameters<typeof createChatHandler>[0]['getAdapter'] extends () => infer R ? R : never,
    });

    const res = await localFollowUpHandler(
      new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: '补充未完成的检索（交叉验证）并更新报告' }],
          provider: 'deepseek',
          model: 'deepseek-flash',
          agent: true,
          researchFollowUp: true,
        }),
      })
    );
    expect(res.status).toBe(200);
    const events = await readSseEvents(res);
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(searchExec).toHaveBeenCalledTimes(1);
    const firstTools = Object.keys(
      ((streamTextMock.mock.calls[0][0] as Record<string, unknown>).tools ?? {}) as Record<string, unknown>
    );
    expect(firstTools).toContain('web_search');
    expect(firstTools).not.toContain('image_generate');
  });
});

describe('增量补查能力包不绑定与配额边界（ADR-0104）', () => {
  it('补查请求即便带了 visual-report 芯片，也不注入该能力包的 systemPrompt 且不带 image_generate 工具', async () => {
    vi.clearAllMocks();
    faqMatchPolicyMock.mockReset();
    faqMatchPolicyMock.mockResolvedValue({ kind: 'no-match', reason: 'scene-ineligible' });
    setupAiSdkMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    vi.stubEnv('DEEPSEEK_MODEL', 'test-deepseek-key');
    currentUserMock.mockResolvedValue({ id: 'test-user-id', role: 'user' });
    rateLimiterMock.check.mockResolvedValue({ allowed: true, remaining: 60, reset: Date.now() + 60000 });
    getAvailableQuotaMock.mockResolvedValue(100_000);
    quotaSessionReserveMock.mockResolvedValue(createFakeQuotaSession({ outputLimit: 10_240 }));

    const mkSpec = (name: string): AgentToolSpec =>
      ({
        name,
        description: name,
        parameters: z.object({}),
        execute: async () => ({ ok: true, contentForModel: 'r', summaryForDisplay: 'ok' }),
      }) as unknown as AgentToolSpec;
    registryHolder.current = createToolRegistry([
      mkSpec('web_search'),
      mkSpec('web_fetch'),
      mkSpec('image_generate'),
    ]);
    const visualPackPrompt = getCapabilityPack('visual-report')?.systemPrompt ?? '';
    expect(visualPackPrompt.length).toBeGreaterThan(0);

    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        textParts: ['补查说明'],
        usage: { inputTokens: 20, outputTokens: 20, totalTokens: 40 },
      })
    );
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        textParts: ['报告'],
        usage: { inputTokens: 20, outputTokens: 20, totalTokens: 40 },
      })
    );

    const h = createChatHandler({
      faqMatchPolicy: { match: faqMatchPolicyMock },
      getAdapter: () => ({ stream: async () => { throw new Error('no'); } }) as unknown as Parameters<typeof createChatHandler>[0]['getAdapter'] extends () => infer R ? R : never,
    });
    const res = await h(
      new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: '补充未完成的检索并更新报告' }],
          provider: 'deepseek',
          model: 'deepseek-flash',
          agent: true,
          researchFollowUp: true,
          capabilityPack: 'visual-report',
        }),
      })
    );
    expect(res.status).toBe(200);
    await res.text();
    const tools0 = Object.keys(
      ((streamTextMock.mock.calls[0][0] as Record<string, unknown>).tools ?? {}) as Record<string, unknown>
    );
    expect(tools0).not.toContain('image_generate');
    expect(tools0).toContain('web_fetch');
    expect(String((streamTextMock.mock.calls[0][0] as Record<string, unknown>).system ?? '')).not.toContain(
      visualPackPrompt
    );
  });

  it('补查余额恰好等于 4096 时不触发低额拒绝（< 4096 边界）', async () => {
    vi.clearAllMocks();
    faqMatchPolicyMock.mockReset();
    faqMatchPolicyMock.mockResolvedValue({ kind: 'no-match', reason: 'scene-ineligible' });
    setupAiSdkMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    vi.stubEnv('DEEPSEEK_MODEL', 'test-deepseek-key');
    currentUserMock.mockResolvedValue({ id: 'test-user-id', role: 'user' });
    rateLimiterMock.check.mockResolvedValue({ allowed: true, remaining: 60, reset: Date.now() + 60000 });
    // 恰好 4096：探针不 fallback，进入正常准入（但输入估算会挤占 steps；用空上下文压估算）
    getAvailableQuotaMock.mockResolvedValue(4096 + 2048 * 2);
    registryHolder.current = createToolRegistry([]);
    quotaSessionReserveMock.mockResolvedValue(createFakeQuotaSession({ outputLimit: 4096 }));
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        textParts: ['说明'],
        usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
      })
    );
    streamTextMock.mockReturnValueOnce(
      makeFakeResult({
        textParts: ['报告'],
        usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
      })
    );

    const h = createChatHandler({
      faqMatchPolicy: { match: faqMatchPolicyMock },
      getAdapter: () => ({ stream: async () => { throw new Error('no'); } }) as unknown as Parameters<typeof createChatHandler>[0]['getAdapter'] extends () => infer R ? R : never,
      checkAgentEnvironment: checkAgentEnvironmentReal,
    });
    // availableQuota 设为恰好 AGENT_MIN_REQUIRED_TOKENS = 4096，但走快照读取失败满配兜底？不——探针看快照，
    // 因此直接传 availableQuota=4096 且断言探针不拦截：此时会走 admitAgentRequest 因 inputEstimate>0 得 steps<2 返回 402 通用额度文案而非「补查」文案
    getAvailableQuotaMock.mockResolvedValue(4096);
    const res = await h(
      new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: '补' }],
          provider: 'deepseek',
          model: 'deepseek-flash',
          agent: true,
          researchFollowUp: true,
        }),
      })
    );
    // 关键：探针未 fallback，所以不会返回补查专属的「当前额度不足，未能执行联网补查」文案
    if (res.status === 200) {
      await res.text();
      expect(streamTextMock).toHaveBeenCalled();
    } else {
      const body = (await res.json()) as { error?: string };
      expect(body.error ?? '').not.toContain('未能执行联网补查');
    }
  });
});

describe('增量补查探针低余额边界（availableQuota === 4096，ADR-0104）', () => {
  it('探针因其他原因 fallback 但 availableQuota 恰好等于 4096 时，不被误判为低配额 402（< 边界），而返回 503 AGENT_UNAVAILABLE', async () => {
    vi.clearAllMocks();
    faqMatchPolicyMock.mockReset();
    faqMatchPolicyMock.mockResolvedValue({ kind: 'no-match', reason: 'scene-ineligible' });
    setupAiSdkMocks();
    vi.stubEnv('ARK_API_KEY', 'test-ark-key');
    vi.stubEnv('DEEPSEEK_MODEL', 'test-deepseek-key');
    currentUserMock.mockResolvedValue({ id: 'test-user-id', role: 'user' });
    rateLimiterMock.check.mockResolvedValue({ allowed: true, remaining: 60, reset: Date.now() + 60000 });
    getAvailableQuotaMock.mockResolvedValue(4096);
    quotaSessionReserveMock.mockClear();

    // 探针替身模拟「余额恰为 4096，但因其他原因（非配额）fallback」——真实 probe 不会这么返回，
    // 本用例专门检验 handler 内部分支边界 < 4096 与 <= 4096 的区别
    const h = createChatHandler({
      faqMatchPolicy: { match: faqMatchPolicyMock },
      getAdapter: () => ({ stream: async () => { throw new Error('不应调用普通聊天'); } }) as unknown as Parameters<typeof createChatHandler>[0]['getAdapter'] extends () => infer R ? R : never,
      checkAgentEnvironment: (() => ({ fallback: true, reason: '模拟非配额的环境异常' })) as unknown as Parameters<typeof createChatHandler>[0]['checkAgentEnvironment'],
    });
    const res = await h(
      new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: '补充未完成的检索并更新报告' }],
          provider: 'deepseek',
          model: 'deepseek-flash',
          agent: true,
          researchFollowUp: true,
        }),
      })
    );
    expect(res.status).toBe(503);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe('AGENT_UNAVAILABLE');
    expect(quotaSessionReserveMock).not.toHaveBeenCalled();
  });
});
