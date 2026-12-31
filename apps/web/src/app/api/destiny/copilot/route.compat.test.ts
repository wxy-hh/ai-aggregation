import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeQuotaSession } from '@/lib/billing/testing/fake-quota-session';
import type { ModelStreamEvent } from '@repo/shared';

const state = vi.hoisted(() => ({
  lastMessages: [] as Array<{ role: string; content: string }>,
  streamModelCalls: 0,
  chunks: ['你们日柱一乙一庚，', '相处重在沟通节奏。'] as string[],
  failWith: null as string | null,
  emptyStream: false,
  reserve: vi.fn(),
  finalize: vi.fn(),
  release: vi.fn(),
}));

vi.mock('@/lib/api/with-auth', () => ({
  withAuth: vi.fn(async (_req: Request, fn: (u: { id: string; role: string }) => unknown) =>
    fn({ id: 'u-compat', role: 'user' })
  ),
}));

vi.mock('@/lib/billing/quota-session', () => ({
  QuotaSession: { reserve: state.reserve },
}));

vi.mock('@repo/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@repo/shared')>();
  return {
    ...actual,
    streamModel: (opts: { messages: Array<{ role: string; content: string }> }) => {
      state.streamModelCalls += 1;
      state.lastMessages = opts.messages.map((m) => ({ role: m.role, content: m.content }));
      const chunks = state.emptyStream ? [] : [...state.chunks];
      const fail = state.failWith;
      return (async function* (): AsyncGenerator<ModelStreamEvent> {
        for (const c of chunks) yield { type: 'text-delta', text: c };
        if (fail) {
          yield { type: 'error', error: fail };
          return;
        }
        if (chunks.length > 0) {
          yield { type: 'done', usage: null, rawUsage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 } };
        }
      })();
    },
  };
});

import { POST } from './route';

const self = {
  name: '明轩',
  gender: 'male',
  calendarType: 'solar',
  birthDate: { year: 1993, month: 10, day: 1 },
  birthTime: { hour: '09', minute: '31' },
  location: { name: '上海', lat: 31.23, lon: 121.47 },
};

const partner = {
  name: '晚晴',
  gender: 'female',
  calendarType: 'solar',
  birthDate: { year: 1995, month: 10, day: 8 },
  birthTime: { hour: '14', minute: '30' },
  location: { name: '杭州', lat: 30.27, lon: 120.15 },
};

function baseBody(overrides: Record<string, unknown> = {}) {
  return {
    discipline: 'bazi-compatibility',
    self,
    partner,
    relationType: 'romance',
    question: '我们怎么相处更顺？',
    ...overrides,
  };
}

function makeReq(body: unknown) {
  return new Request('http://localhost/api/destiny/copilot', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function readEvents(res: Response) {
  const text = await res.text();
  return text
    .split('\n\n')
    .filter(Boolean)
    .map((block) => {
      try {
        return JSON.parse(block.replace(/^data:\s*/, ''));
      } catch {
        return null;
      }
    })
    .filter(Boolean) as Array<Record<string, unknown>>;
}

describe('合盘追问接口（服务端重算、忽略伪造盘面、隐私保护、配额失败不扣）', () => {
  beforeEach(() => {
    process.env.DEEPSEEK_MODEL = 'test-key';
    state.chunks = ['你们日柱一乙一庚，', '相处重在沟通节奏。'];
    state.failWith = null;
    state.emptyStream = false;
    state.lastMessages = [];
    state.streamModelCalls = 0;
    state.reserve.mockReset();
    state.finalize.mockReset();
    state.release.mockReset();
    state.finalize.mockResolvedValue({ settled: true, settledUnits: 160 });
    state.release.mockResolvedValue(undefined);
    state.reserve.mockImplementation(() =>
      createFakeQuotaSession({
        inputUnits: 600,
        outputLimit: 2048,
        finalize: state.finalize,
        release: state.release,
      })
    );
  });

  it('正常流式返回并结算一次成功；事实含双方真实四柱与本地判定，metadata 与结算上下文不含对方生辰', async () => {
    const res = await POST(makeReq(baseBody({
      focusTags: ['沟通'],
      history: [
        { role: 'user', content: '上一轮问日常相处' },
        { role: 'assistant', content: '上一轮答：多倾听' },
      ],
    })));
    expect(res.status).toBe(200);
    const events = await readEvents(res);
    expect(events.some((e) => e.type === 'text-delta')).toBe(true);
    expect(state.finalize).toHaveBeenCalledTimes(1);
    expect(state.finalize.mock.calls[0][0]).toBe('success');
    expect(state.release).not.toHaveBeenCalled();

    expect(state.lastMessages.map((m) => m.role)).toEqual([
      'system', 'user', 'assistant', 'user', 'assistant', 'user',
    ]);
    expect(state.lastMessages[2].content).toBe('已收到你们双方的命盘事实与本地判定结果，可以直接告诉我你想了解的关系问题。');
    expect(state.lastMessages[3].content).toBe('上一轮问日常相处');
    expect(state.lastMessages[4].content).toBe('上一轮答：多倾听');
    expect(state.lastMessages[5].content).toBe('【本轮重点关注】沟通\n\n用户问题：我们怎么相处更顺？');

    const sys = state.lastMessages[0].content;
    expect(sys).toContain('不得重新计算或改写');
    expect(sys).toContain('不下顺逆结论');
    expect(sys).toContain('喜忌互补');
    expect(sys).toContain('子平扶抑调候口径，仅供参考');
    expect(sys).toContain('恋爱');

    const fact = state.lastMessages[1].content;
    expect(fact).toContain('【双方命盘事实（服务端重算）】');
    expect(fact).toContain('癸酉');
    expect(fact).toContain('乙卯');
    expect(fact).toContain('乙亥');
    expect(fact).toContain('壬申');
    // 双方各自的原局刑冲合害由服务端本地计算注入，与判定层口径一致
    expect(fact).toContain('酉酉自刑（年月）');
    expect(fact).toContain('酉卯相冲（年日、月日）');
    expect(sys).toContain('原局刑冲合害');

    // 原局无刑冲合害时给出明确兜底文案，不留空
    const noRelRes = await POST(
      makeReq(
        baseBody({
          partner: { ...partner, birthDate: { year: 1990, month: 5, day: 4 }, birthTime: { hour: '10', minute: '20' } },
          question: '看看对方原局',
        })
      )
    );
    expect(noRelRes.status).toBe(200);
    await readEvents(noRelRes);
    expect(state.lastMessages[1].content).toContain('原局刑冲合害：原局四柱之间无明显刑冲合害');

    const reserveArg = state.reserve.mock.calls[0][0];
    const metadataJson = JSON.stringify(reserveArg.metadata);
    const finalizeCtxJson = JSON.stringify(state.finalize.mock.calls[0][1]);
    expect(metadataJson).not.toContain('晚晴');
    expect(metadataJson).not.toContain('1995');
    expect(metadataJson).not.toContain('14');
    expect(finalizeCtxJson).not.toContain('晚晴');
    expect(finalizeCtxJson).not.toContain('1995');
    expect(finalizeCtxJson).not.toContain('14:30');
    expect(finalizeCtxJson).not.toContain('杭州');
  });

  it('前端伪造 report / views / chartFacts / pillars 一律被忽略，消息只含服务端重算结果', async () => {
    const res = await POST(makeReq(baseBody({
      report: { pillars: [{ name: '假假假' }], views: { romance: { oneLiner: '假断语' } } },
      views: { romance: { oneLiner: '假视角' } },
      chartFacts: { self: { pillars: [{ name: '伪柱柱' }] } },
      pillars: [{ name: '假柱' }],
      question: '只看真实命盘',
    })));
    expect(res.status).toBe(200);
    await readEvents(res);
    const allContent = state.lastMessages.map((m) => m.content).join('\n');
    expect(allContent).toContain('癸酉');
    expect(allContent).not.toContain('假假假');
    expect(allContent).not.toContain('伪柱柱');
    expect(allContent).not.toContain('假视角');
    expect(state.lastMessages[state.lastMessages.length - 1].content).toBe('只看真实命盘');
  });

  it('问题、历史、时辰、经纬度或非法日期不合规时返回 400，且不预留配额、不调模型', async () => {
    const tooManyHistory = Array.from({ length: 21 }, (_, i) => ({ role: 'user', content: `第${i}条` }));
    const cases: Array<Record<string, unknown>> = [
      baseBody({ question: '问'.repeat(1001) }),
      baseBody({ history: tooManyHistory }),
      baseBody({ history: [{ role: 'user', content: 'a'.repeat(4001) }] }),
      baseBody({ self: { ...self, birthTime: undefined } }),
      baseBody({ partner: { ...partner, birthTime: null } }),
      baseBody({ partner: { ...partner, location: { name: '杭州', lon: 120.15 } } }),
      baseBody({ partner: { ...partner, location: { name: '杭州', lat: null, lon: 120.15 } } }),
      baseBody({ self: { ...self, location: undefined } }),
      baseBody({ self: { ...self, birthTime: { hour: '24', minute: '00' } } }),
      baseBody({ partner: { ...partner, birthTime: { hour: '12', minute: '60' } } }),
      baseBody({ self: { ...self, birthDate: { year: 1993, month: 2, day: 30 } } }),
      baseBody({ self: { ...self, calendarType: 'lunar', birthDate: { year: 1993, month: 2, day: 30, isLeapMonth: true } } }),
    ];
    for (const body of cases) {
      const res = await POST(makeReq(body));
      expect(res.status).toBe(400);
    }
    expect(state.reserve).not.toHaveBeenCalled();
    expect(state.streamModelCalls).toBe(0);
  });

  it('上游流返回 error 事件时发出 error 事件且不记 success 结算', async () => {
    state.failWith = '上游模型故障';
    const res = await POST(makeReq(baseBody()));
    expect(res.status).toBe(200);
    const events = await readEvents(res);
    expect(events.some((e) => e.type === 'error')).toBe(true);
    expect(state.finalize.mock.calls.every((c) => c[0] !== 'success')).toBe(true);
  });

  it('上游空流（无任何文本输出）时不记 success 结算', async () => {
    state.emptyStream = true;
    const res = await POST(makeReq(baseBody()));
    expect(res.status).toBe(200);
    const events = await readEvents(res);
    expect(events.some((e) => e.type === 'error')).toBe(true);
    expect(state.finalize.mock.calls.every((c) => c[0] !== 'success')).toBe(true);
  });
});
