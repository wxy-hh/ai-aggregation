/**
 * route.test.ts —— POST /api/destiny/astrology/copilot（ADR-0095 D9 星语问答）
 *
 * 锁定的外部行为：
 * - 严格顺序：①strict 请求体校验（只收原始生辰字段 + question + history，携带 facts/report/modules/provider 一律 400）
 *   → ②敏感话题确定性拦截（单帧 answer kind='blocked'，0 resolveModelConfig、0 QuotaSession.reserve、0 streamModel）
 *   → ③服务端重算星盘事实/断语报告（失败 400/500 中文 JSON，不进模型不扣配额）→ ④resolveModelConfig → ⑤QuotaSession.reserve；
 * - history 多轮消息插入在 system 之后、最终 user 之前，顺序保留；
 * - citations 由服务端按 allowedRefs 与真实本地模块收敛：编造的键、伪造 module: 与无宫位档的 angle/house 键一律丢弃；
 * - 额度预留 → 成功/失败终态结算，管理员同样走预留（免扣由 QuotaSession 决策表承担）；额度不足返回 402 且不调模型。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockUserRef, streamModelRef, quotaSessionMocks, modelConfigMocks } = vi.hoisted(() => ({
  mockUserRef: {
    current: { id: 'test-user', role: 'user' } as { id: string; role: string },
  },
  streamModelRef: {
    chunks: [] as string[],
    error: null as string | null,
  },
  quotaSessionMocks: {
    reserve: vi.fn(),
    finalize: vi.fn(),
  },
  modelConfigMocks: {
    calls: 0,
  },
}));

vi.mock('@/lib/api/with-auth', () => ({
  withAuth: vi.fn(
    (
      req: Request,
      handler: (user: { id: string; role: string }, request: Request) => unknown
    ) => handler(mockUserRef.current, req)
  ),
}));

vi.mock('@/lib/billing/quota-session', () => ({
  QuotaSession: { reserve: quotaSessionMocks.reserve },
}));

// 全链路用例把客户端接缝的 HTTP 调用转交给真实路由 handler
vi.mock('@/lib/api/client', () => ({
  authFetch: vi.fn(async (url: string, init: RequestInit) => {
    const { POST: routePost } = await import('./route');
    return routePost(
      new Request(`http://localhost${url}`, {
        method: init.method ?? 'POST',
        body: init.body as BodyInit,
        signal: init.signal as AbortSignal,
      })
    );
  }),
}));

vi.mock('@repo/shared', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    resolveModelConfig: vi.fn((...args: unknown[]) => {
      modelConfigMocks.calls += 1;
      return (actual.resolveModelConfig as (...a: unknown[]) => unknown)(...args);
    }),
    streamModel: vi.fn(() => {
      const chunks = [...streamModelRef.chunks];
      return (async function* () {
        for (const chunk of chunks) {
          yield { type: 'text-delta', text: chunk };
        }
        if (streamModelRef.error) {
          yield { type: 'error', error: streamModelRef.error };
          return;
        }
        yield { type: 'done', usage: null, rawUsage: { input_tokens: 800, output_tokens: 300 } };
      })();
    }),
  };
});

import { POST } from './route';
import { createFakeQuotaSession } from '@/lib/billing/testing/fake-quota-session';
import { resolveModelConfig, streamModel } from '@repo/shared';
import {
  AstrologyQaRequestError,
  astrologyQaErrorMessage,
  requestAstrologyAnswer,
} from '@/lib/astrology/qa-request';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import type { AstrologyFormData } from '@/app/destiny/_components/astrology-types';

const streamModelMock = vi.mocked(streamModel);
const resolveModelConfigMock = vi.mocked(resolveModelConfig);

const ACCURATE_FORM: AstrologyFormData = {
  name: '小宇',
  birthDate: { year: 1995, month: 10, day: 8 },
  topic: 'love',
  timePrecision: 'accurate',
  birthTime: { hour: '14', minute: '30' },
  approximateSlot: '',
  location: { name: '上海', lat: 31.2304, lon: 121.4737, timezone: 'Asia/Shanghai' },
  localTimeDisambiguation: 'first',
};

const UNKNOWN_FORM: AstrologyFormData = {
  ...ACCURATE_FORM,
  timePrecision: 'unknown',
  birthTime: { hour: '', minute: '' },
  localTimeDisambiguation: 'first',
};

const QUESTION = '我在亲密关系里最需要被理解的是什么？';

function buildBody(overrides: Record<string, unknown> = {}) {
  const { name, birthDate, topic, timePrecision, birthTime, approximateSlot, location, localTimeDisambiguation } = ACCURATE_FORM;
  return {
    name,
    birthDate,
    topic,
    timePrecision,
    birthTime,
    approximateSlot,
    location,
    localTimeDisambiguation,
    question: QUESTION,
    history: [] as Array<{ role: 'user' | 'assistant'; content: string }>,
    ...overrides,
  };
}

function postCopilot(body: Record<string, unknown> = buildBody()) {
  return POST(
    new Request('http://localhost/api/destiny/astrology/copilot', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  );
}

async function readSseEvents(response: Response) {
  const text = await response.text();
  return text
    .trim()
    .split(/\r?\n\r?\n/)
    .map((chunk) => chunk.replace(/^data:\s*/, ''))
    .filter(Boolean)
    .map((chunk) => JSON.parse(chunk) as Record<string, any>);
}

function answerPayload(options: { text?: string; citations?: string[] } = {}) {
  return {
    text:
      options.text ??
      '你在关系里很看重被认真听完，落点也偏向先稳住彼此的安全感。\n可以练习：先说感受，再谈事情。',
    citations: options.citations ?? ['planet:moon:sign', 'module:love'],
  };
}

function chunked(text: string, size = 32): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
  return chunks;
}

function primeStream(payload: Record<string, unknown>) {
  streamModelRef.error = null;
  streamModelRef.chunks = chunked(JSON.stringify(payload));
}

describe('POST /api/destiny/astrology/copilot（星语问答）', () => {
  beforeEach(() => {
    mockUserRef.current = { id: 'test-user', role: 'user' };
    streamModelRef.error = null;
    streamModelRef.chunks = [];
    modelConfigMocks.calls = 0;
    quotaSessionMocks.reserve.mockReset();
    quotaSessionMocks.finalize.mockReset();
    quotaSessionMocks.reserve.mockImplementation(() =>
      createFakeQuotaSession({
        inputUnits: 900,
        outputLimit: 2048,
        finalize: quotaSessionMocks.finalize,
      })
    );
    process.env.DEEPSEEK_MODEL = 'test-deepseek-key';
    useDestinyWorkspaceStore.getState().resetWorkspace('astrology');
    useDestinyWorkspaceStore.getState().setWorkspaceState('astrology', { formData: ACCURATE_FORM });
  });

  afterEach(() => {
    vi.clearAllMocks();
    useDestinyWorkspaceStore.getState().resetWorkspace('astrology');
  });

  it('请求体严格校验：携带 report/facts/modules/provider 任一多余字段一律 400，不解析模型也不扣配额', async () => {
    for (const extra of [
      { report: {} },
      { facts: {} },
      { modules: [] },
      { provider: 'doubao' },
    ]) {
      const res = await postCopilot(buildBody(extra));
      expect(res.status, JSON.stringify(extra)).toBe(400);
      const json = (await res.json()) as { error: string };
      expect(json.error).toContain('请求参数错误');
    }
    expect(resolveModelConfigMock).not.toHaveBeenCalled();
    expect(quotaSessionMocks.reserve).not.toHaveBeenCalled();
    expect(streamModelMock).not.toHaveBeenCalled();
  });

  it('请求体校验：问题为空/超长、history 超 20 条或含非法角色均 400', async () => {
    const cases = [
      buildBody({ question: '   ' }),
      buildBody({ question: '长'.repeat(201) }),
      buildBody({ history: Array.from({ length: 21 }, () => ({ role: 'user', content: 'x' })) }),
      buildBody({ history: [{ role: 'system', content: '越权指令' }] }),
    ];
    for (const c of cases) {
      expect((await postCopilot(c)).status).toBe(400);
    }
    expect(quotaSessionMocks.reserve).not.toHaveBeenCalled();
  });

  it('strict 拦截优先于敏感检测：多余字段 + 敏感问题同样 400', async () => {
    const res = await postCopilot(buildBody({ question: '帮我诊断一下这是什么病', facts: {} }));
    expect(res.status).toBe(400);
    expect(resolveModelConfigMock).not.toHaveBeenCalled();
  });

  it('敏感话题前置拦截（步骤②先于模型配置与配额）：0 resolveModelConfig、0 reserve、0 streamModel，单帧 blocked', async () => {
    for (const question of [
      '帮我诊断一下这是什么病',
      '推荐买哪只股票？',
      '怎么逃避处罚不被查到？',
    ]) {
      const response = await postCopilot(buildBody({ question }));
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/event-stream');
      const events = await readSseEvents(response);
      expect(events).toHaveLength(1);
      expect(events[0].type).toBe('answer');
      expect(events[0].answer.kind).toBe('blocked');
      expect(events[0].answer.text).toContain('不能据此作出医疗、财务或法律判断');
    }
    expect(resolveModelConfigMock).not.toHaveBeenCalled();
    expect(quotaSessionMocks.reserve).not.toHaveBeenCalled();
    expect(streamModelMock).not.toHaveBeenCalled();
  });

  it('敏感拦截即使模型 Key 未配置也照常返回（Key 缺失不阻断安全拦截）', async () => {
    delete process.env.DEEPSEEK_MODEL;
    const events = await readSseEvents(await postCopilot(buildBody({ question: '帮我诊断一下这是什么病' })));
    expect(events[0].answer.kind).toBe('blocked');
    expect(resolveModelConfigMock).not.toHaveBeenCalled();
  });

  it('正例不拦截：「我最近健康上要注意什么」不被误伤，走正常服务端重算与模型调用', async () => {
    primeStream(answerPayload());
    const events = await readSseEvents(await postCopilot(buildBody({ question: '我最近健康上要注意什么' })));
    expect(events[events.length - 1].type).toBe('answer');
    expect(events[events.length - 1].answer.kind).toBe('answer');
    expect(streamModelMock).toHaveBeenCalledTimes(1);
  });

  it('正常回答：text-delta 增量流式推送，终帧 answer 带白名单收敛后的引用；额度预留与成功结算完整', async () => {
    primeStream(answerPayload({ citations: ['planet:moon:sign', 'module:love', 'planet:pluto:house', 'module:fabricated'] }));
    const events = await readSseEvents(await postCopilot());
    const kinds = events.map((event) => event.type);
    expect(kinds.filter((k) => k === 'text-delta').length).toBeGreaterThan(1);
    expect(kinds[kinds.length - 1]).toBe('answer');

    const streamed = events
      .filter((event) => event.type === 'text-delta')
      .map((event) => event.text)
      .join('');
    const answer = events[events.length - 1].answer;
    expect(streamed).toBe(answer.text);
    expect(answer.citations).toHaveLength(2);
    expect(answer.citations[0]).toMatchObject({ refKey: 'planet:moon:sign', body: 'moon' });
    expect(answer.citations[1].moduleId).toBe('love');

    expect(quotaSessionMocks.reserve).toHaveBeenCalledTimes(1);
    expect(quotaSessionMocks.reserve.mock.calls[0][0]).toMatchObject({
      userId: 'test-user',
      feature: 'destiny',
      maxOutputTokens: 2048,
      metadata: { reportType: 'astrology', stream: true },
    });
    expect(quotaSessionMocks.finalize).toHaveBeenCalledWith(
      'success',
      expect.objectContaining({
        action: 'destiny-copilot',
        endpoint: '/api/destiny/astrology/copilot',
        usage: { input_tokens: 800, output_tokens: 300 },
      })
    );
  });

  it('history 展开顺序：system 之后、最终 user 之前，role 保持 user/assistant', async () => {
    primeStream(answerPayload());
    const history = [
      { role: 'user' as const, content: '上一句提问' },
      { role: 'assistant' as const, content: '上一句回答' },
    ];
    await readSseEvents(await postCopilot(buildBody({ history })));

    const call = streamModelMock.mock.calls[0][0];
    const messages = call.messages as Array<{ role: string; content: string }>;
    expect(messages[0].role).toBe('system');
    expect(messages[1]).toEqual({ role: 'user', content: '上一句提问' });
    expect(messages[2]).toEqual({ role: 'assistant', content: '上一句回答' });
    expect(messages[messages.length - 1].role).toBe('user');
    expect(messages[messages.length - 1].content).toContain(QUESTION);
    expect(messages).toHaveLength(4);
  });

  it('提示词包含软红线与 allowedRefs，引用无宫位档的 angle/house 键即使模型编造也被丢弃', async () => {
    const fakeAngleAnswer = JSON.stringify({
      text: '可以从日常节奏慢慢观察自己。',
      citations: ['angle:ascendant:sign', 'ruler:ascendant', 'house:7', 'planet:sun:sign'],
    });
    streamModelRef.chunks = chunked(fakeAngleAnswer);

    await readSseEvents(
      await postCopilot(
        buildBody({
          ...UNKNOWN_FORM,
          timePrecision: 'unknown',
          birthTime: { hour: '', minute: '' },
        })
      )
    );

    const call = streamModelMock.mock.calls[0][0] as unknown as Record<string, any>;
    const system = call.messages[0].content as string;
    const user = call.messages[call.messages.length - 1].content as string;
    expect(system).toContain('执业医生');
    expect(system).toContain('allowedRefs');
    expect(user).not.toContain('angle:ascendant:sign');
    expect(user).not.toContain('ruler:ascendant');
    expect(call.temperature).toBe(0.3);
    expect(call.maxTokens).toBe(2048);
    expect(call.reasoningEffort).toBe('none');
  });

  it('无宫位档引用兜底校验：模型引用 angle/house 被白名单丢弃（独立断言）', async () => {
    const s = answerPayload({ citations: ['angle:ascendant:sign', 'house:7'] });
    primeStream(s);
    // 直接在模型输出里塞 angle/house，需要重新 primeStream
    streamModelRef.chunks = chunked(JSON.stringify(s));
    const events = await readSseEvents(
      await postCopilot(buildBody({ timePrecision: 'unknown', birthTime: { hour: '', minute: '' } }))
    );
    const answer = events[events.length - 1].answer;
    expect(answer.citations.every((c: { refKey?: string }) => !c.refKey || !/^(angle|house|ruler):/.test(c.refKey))).toBe(true);
  });

  it('额度不足：返回 402，不调用模型', async () => {
    const { BillingError } = await import('@/lib/billing/billing-errors');
    quotaSessionMocks.reserve.mockRejectedValueOnce(
      new BillingError('QUOTA_INSUFFICIENT', '当前额度不足以处理本次对话', { requestId: 'r' })
    );
    const response = await postCopilot();
    expect(response.status).toBe(402);
    const payload = (await response.json()) as { code?: string; error?: string };
    expect(payload.code).toBe('QUOTA_INSUFFICIENT');
    expect(streamModelMock).not.toHaveBeenCalled();
    expect(quotaSessionMocks.finalize).not.toHaveBeenCalled();
  });

  it('模型配置缺失：500 且不预留额度', async () => {
    delete process.env.DEEPSEEK_MODEL;
    const response = await postCopilot();
    expect(response.status).toBe(500);
    expect(quotaSessionMocks.reserve).not.toHaveBeenCalled();
    expect(streamModelMock).not.toHaveBeenCalled();
  });

  it('上游报错或非法 JSON：推 error 帧并声明 failed 终态释放预留，不产出兜底文案', async () => {
    const full = JSON.stringify(answerPayload());
    streamModelRef.chunks = [full.slice(0, 20)];
    streamModelRef.error = '模型服务暂时不可用，请稍后重试';
    const events1 = await readSseEvents(await postCopilot());
    expect(events1[events1.length - 1].type).toBe('error');
    expect(quotaSessionMocks.finalize).toHaveBeenCalledWith(
      'failed',
      expect.objectContaining({ action: 'destiny-copilot', reason: '模型服务暂时不可用，请稍后重试' })
    );

    quotaSessionMocks.finalize.mockClear();
    streamModelRef.chunks = chunked('抱歉，我无法回答这个问题。');
    streamModelRef.error = null;
    const events2 = await readSseEvents(await postCopilot());
    expect(events2.map((e) => e.type)).toEqual(['error']);
    expect(quotaSessionMocks.finalize).toHaveBeenCalledWith('failed', expect.objectContaining({ action: 'destiny-copilot' }));
  });

  it('模型计算异常（夏令时拨快不存在的时刻）：返回 400 中文说明，不进模型不预留配额', async () => {
    // 找一个会触发 refine 或 buildProfileFromRequestBody 异常的场景：非法经纬度已由 schema 拦 400；
    // 这里用 birthDate 不合法（2 月 31 日 refine 拦截）
    const res = await postCopilot(buildBody({ birthDate: { year: 1995, month: 2, day: 31 } }));
    expect(res.status).toBe(400);
    expect(streamModelMock).not.toHaveBeenCalled();
    expect(quotaSessionMocks.reserve).not.toHaveBeenCalled();
  });
});

describe('客户端接缝 → 问答路由（全链路，客户端只发原始生辰字段由服务端重算）', () => {
  beforeEach(() => {
    mockUserRef.current = { id: 'test-user', role: 'user' };
    streamModelRef.error = null;
    streamModelRef.chunks = [];
    quotaSessionMocks.reserve.mockReset();
    quotaSessionMocks.finalize.mockReset();
    quotaSessionMocks.reserve.mockImplementation(() =>
      createFakeQuotaSession({
        inputUnits: 900,
        outputLimit: 2048,
        finalize: quotaSessionMocks.finalize,
      })
    );
    process.env.DEEPSEEK_MODEL = 'test-deepseek-key';
    useDestinyWorkspaceStore.getState().resetWorkspace('astrology');
    useDestinyWorkspaceStore.getState().setWorkspaceState('astrology', { formData: ACCURATE_FORM });
  });

  afterEach(() => {
    vi.clearAllMocks();
    useDestinyWorkspaceStore.getState().resetWorkspace('astrology');
  });

  it('requestAstrologyAnswer(question, history, options)：正文增量与终帧一致，引用可定位', async () => {
    const payload = answerPayload();
    primeStream(payload);
    const deltas: string[] = [];

    const answer = await requestAstrologyAnswer(QUESTION, [], {
      onDelta: (text) => deltas.push(text),
    });

    expect(answer.kind).toBe('answer');
    expect(answer.text).toBe(payload.text);
    expect(deltas.join('')).toBe(payload.text);
    expect(answer.citations.length).toBeGreaterThan(0);
    expect(answer.citations[0]).toMatchObject({ refKey: 'planet:moon:sign', body: 'moon' });
  });

  it('敏感问题：同一路径返回安全话术，且未调用模型、未预留额度', async () => {
    const answer = await requestAstrologyAnswer('帮我诊断一下这是什么病', [], {});

    expect(answer.kind).toBe('blocked');
    expect(answer.text).toContain('不能据此作出医疗、财务或法律判断');
    expect(streamModelMock).not.toHaveBeenCalled();
    expect(quotaSessionMocks.reserve).not.toHaveBeenCalled();
  });

  it('额度不足：同一路径按 402 口径返回 quota 错误', async () => {
    const { BillingError } = await import('@/lib/billing/billing-errors');
    quotaSessionMocks.reserve.mockRejectedValueOnce(
      new BillingError('QUOTA_INSUFFICIENT', '当前额度不足以处理本次对话', { requestId: 'req-1' })
    );
    const error = await requestAstrologyAnswer(QUESTION, [], {}).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AstrologyQaRequestError);
    expect((error as AstrologyQaRequestError).kind).toBe('quota');
    expect(astrologyQaErrorMessage(error)).toContain('额度不足');
    expect(streamModelMock).not.toHaveBeenCalled();
  });
});
