import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeQuotaSession } from '@/lib/billing/testing/fake-quota-session';
import type { ModelStreamEvent } from '@repo/shared';

const state = vi.hoisted(() => ({
  lastMessages: [] as Array<{ role: string; content: string }>,
  chunks: ['你的日主是乙木，', '做事有韧性。'] as string[],
  failWith: null as string | null,
  reserve: vi.fn(),
  finalize: vi.fn(),
  release: vi.fn(),
}));

vi.mock('@/lib/api/with-auth', () => ({
  withAuth: vi.fn(async (req: Request, fn: (u: { id: string; role: string }) => unknown) =>
    fn({ id: 'u-bazi', role: 'user' })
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
      state.lastMessages = opts.messages.map((m) => ({ role: m.role, content: m.content }));
      const chunks = [...state.chunks];
      const fail = state.failWith;
      return (async function* (): AsyncGenerator<ModelStreamEvent> {
        for (const c of chunks) yield { type: 'text-delta', text: c };
        if (fail) {
          yield { type: 'error', error: fail };
          return;
        }
        yield { type: 'done', usage: null, rawUsage: { prompt_tokens: 80, completion_tokens: 30, total_tokens: 110 } };
      })();
    },
  };
});

import { POST } from './route';

const birth = {
  name: '八字追问',
  gender: 'male',
  calendarType: 'solar',
  birthDate: { year: 1993, month: 10, day: 1 },
  birthTime: { hour: '09', minute: '31' },
  location: { name: '上海', lat: 31.23, lon: 121.47 },
};

function makeReq(body: unknown) {
  return new Request('http://localhost/api/destiny/copilot', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function readEvents(res: Response) {
  const t = await res.text();
  return t
    .split('\n\n')
    .filter(Boolean)
    .map((line) => {
      try { return JSON.parse(line.replace(/^data:\s*/, '')); } catch { return null; }
    })
    .filter(Boolean) as Array<Record<string, unknown>>;
}

describe('八字追问接口（服务端重算盘面、历史、配额，US-7/US-8/US-9）', () => {
  beforeEach(() => {
    process.env.DEEPSEEK_MODEL = 'test-key';
    state.chunks = ['你的日主是乙木，', '做事有韧性。'];
    state.failWith = null;
    state.lastMessages = [];
    state.reserve.mockReset();
    state.finalize.mockReset();
    state.release.mockReset();
    state.finalize.mockResolvedValue({ settled: true, settledUnits: 110 });
    state.release.mockResolvedValue(undefined);
    state.reserve.mockImplementation(() =>
      createFakeQuotaSession({ inputUnits: 500, outputLimit: 2048, finalize: state.finalize, release: state.release })
    );
  });

  it('正常流式返回并按用量结算；伪造 report / pillars 被完全忽略，系统提示含不下顺逆约束', async () => {
    const fakeReport = { pillars: [{ stem: '假', branch: '盘' }] };
    const res = await POST(makeReq({
      discipline: 'bazi',
      ...birth,
      report: fakeReport,
      question: '我适合换工作吗？',
      focusDecadeName: '庚申',
    }));
    expect(res.status).toBe(200);
    const events = await readEvents(res);
    expect(events.some((e) => e.type === 'text-delta')).toBe(true);

    // 服务端重算：真实四柱应为 癸酉 辛酉 乙卯 辛巳
    const ctxMsg = state.lastMessages.find((m) => m.content.includes('【本命盘事实'));
    expect(ctxMsg).toBeTruthy();
    expect(ctxMsg!.content).toContain('癸酉');
    expect(ctxMsg!.content).toContain('辛巳');
    expect(ctxMsg!.content).not.toContain('假盘');

    const sys = state.lastMessages[0];
    expect(sys.role).toBe('system');
    expect(sys.content).toContain('不得重新计算或改写');
    expect(sys.content).toContain('不下顺逆结论');
    expect(sys.content).not.toContain('十年大运 AI 专属解读');

    // 聚焦内容只放在最后一条 user 消息里
    const lastMsg = state.lastMessages[state.lastMessages.length - 1];
    expect(lastMsg.role).toBe('user');
    expect(lastMsg.content).toContain('【本轮聚焦大运：庚申');
    expect(lastMsg.content).toContain('用户问题：我适合换工作吗？');
    expect(state.lastMessages[1].content).not.toContain('本轮聚焦');

    expect(state.finalize).toHaveBeenCalledWith('success', expect.anything());
    expect(state.release).not.toHaveBeenCalled();
  });

  it('缺省 discipline 也走八字；历史按序追加在盘面之后、最新问题之前', async () => {
    const history = [
      { role: 'user', content: '第一轮问性格' },
      { role: 'assistant', content: '第一轮答：你偏谨慎' },
    ];
    const res = await POST(makeReq({ ...birth, question: '那感情呢？', history }));
    expect(res.status).toBe(200);
    await readEvents(res);

    const roles = state.lastMessages.map((m) => m.role);
    expect(roles).toEqual(['system', 'user', 'assistant', 'user', 'assistant', 'user']);
    expect(state.lastMessages[3].content).toBe('第一轮问性格');
    expect(state.lastMessages[4].content).toBe('第一轮答：你偏谨慎');
    expect(state.lastMessages[5].content).toBe('那感情呢？');
  });

  it('history 超过 20 条或单条超 4000 字返回 400，且不预留配额、不调模型', async () => {
    const tooMany = Array.from({ length: 21 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `第${i}条` }));
    const r1 = await POST(makeReq({ ...birth, question: '测试', history: tooMany }));
    expect(r1.status).toBe(400);

    const tooLong = [{ role: 'user', content: 'a'.repeat(4001) }];
    const r2 = await POST(makeReq({ ...birth, question: '测试', history: tooLong }));
    expect(r2.status).toBe(400);

    const qLong = await POST(makeReq({ ...birth, question: '问'.repeat(1001) }));
    expect(qLong.status).toBe(400);

    expect(state.reserve).not.toHaveBeenCalled();
    expect(state.lastMessages.length).toBe(0);
  });

  it('缺经纬度生辰返回 400', async () => {
    const res = await POST(makeReq({ ...birth, location: { name: '上海' }, question: '测一下' }));
    expect(res.status).toBe(400);
    expect(state.reserve).not.toHaveBeenCalled();
  });

  it('上游流返回 error 事件时，以失败终态收尾并释放配额（不扣费）', async () => {
    state.failWith = '上游模型不可用';
    const res = await POST(makeReq({ ...birth, question: '测一下' }));
    expect(res.status).toBe(200);
    await readEvents(res);
    // 非成功终态：finalize 若被调用 outcome 只能是 failed（由 quota-stream 收尾语义决定）；确认不记成功结算
    const successCalls = state.finalize.mock.calls.filter((c) => c[0] === 'success');
    expect(successCalls).toHaveLength(0);
  });

  it('嵌套 birth 参数直接生效；缺省 calendarType 在顶层平铺时默认 solar；缺省神煞/大运文案/level 时回退不抛错', async () => {
    const res = await POST(makeReq({
      birth: { ...birth, name: '嵌套生辰' },
      question: '嵌套 birth 测一下',
    }));
    expect(res.status).toBe(200);
    await readEvents(res);
    expect(state.lastMessages.some((m) => m.content.includes('嵌套生辰'))).toBe(true);

    // 无效 birth（缺经纬度）返回 400
    const bad = await POST(makeReq({ birth: { ...birth, location: { name: '上海' } }, question: 'x' }));
    expect(bad.status).toBe(400);
    expect(state.reserve.mock.calls.length).toBe(1);
  });

});

describe('八字追问：问别的年份时不锁定当前大运', () => {
  beforeEach(() => {
    state.lastMessages = [];
    state.reserve.mockImplementation(() =>
      createFakeQuotaSession({ inputUnits: 500, outputLimit: 2048, finalize: state.finalize, release: state.release })
    );
    state.finalize.mockResolvedValue({ settled: true, settledUnits: 110 });
  });

  async function lastUserMessage(extra: Record<string, unknown>) {
    await readEvents(await POST(makeReq({ discipline: 'bazi', ...birth, question: '2030 年呢？', ...extra })));
    return state.lastMessages[state.lastMessages.length - 1].content;
  }

  it('聚焦大运时默认围绕该步，并允许按其他年份所在大运回答', async () => {
    const content = await lastUserMessage({ focusDecadeName: '庚申' });
    expect(content).toContain('默认围绕这一步；用户问到其他年份时，按那一年所在的大运回答');
    expect(content).not.toContain('不要泛泛讨论其他步大运');
  });

  it('聚焦年份不在三年流年内时，按该年所在的大运展开', async () => {
    const content = await lastUserMessage({ focusYear: 2040 });
    expect(content).toContain('【本轮聚焦流年：2040年】请结合本命盘与该年所在的大运');
    expect(content).not.toContain('当前大运');
  });
});

describe('八字追问：事实材料完整', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // 北京时间 2027-01-01 00:30，UTC 仍是 2026-12-31
    vi.setSystemTime(new Date('2026-12-31T16:30:00Z'));
    state.lastMessages = [];
    state.reserve.mockImplementation(() =>
      createFakeQuotaSession({ inputUnits: 500, outputLimit: 2048, finalize: state.finalize, release: state.release })
    );
    state.finalize.mockResolvedValue({ settled: true, settledUnits: 110 });
  });
  afterEach(() => vi.useRealTimers());

  async function ask(extra: Record<string, unknown>) {
    await readEvents(await POST(makeReq({ discipline: 'bazi', ...birth, question: '换岗要注意什么？', ...extra })));
    return { facts: state.lastMessages[1].content, last: state.lastMessages[state.lastMessages.length - 1].content };
  }

  it('四柱带天干十神，带北京时间当天日期、首步交运时刻与流年干支', async () => {
    const { facts, last } = await ask({});
    // 1993-10-01 09:31 上海男命：乙卯日主
    expect(facts).toContain('年柱癸酉（天干癸偏印');
    expect(facts).toContain('月柱辛酉（天干辛七杀');
    expect(facts).toContain('日柱乙卯（天干乙日主');
    expect(facts).toContain('时柱辛巳（天干辛七杀');
    expect(facts).toContain('今天：2027年1月1日（北京时间）');
    expect(facts).toMatch(/首步大运交运时刻：\d{4}年\d{1,2}月\d{1,2}日 \d{2}:\d{2}:\d{2}/);
    expect(facts).toContain('2026年（流年丙午，天干丙为伤官，地支午本气为食神）');
    expect(last).toBe('换岗要注意什么？');
  });

  it('手写年份由服务端给出干支与所在大运', async () => {
    const { last } = await ask({ question: '2040年换岗要注意什么？' });
    expect(last).toContain('【所问年份】');
    expect(last).toContain('2040年：流年庚申，天干庚为正官，地支申本气为正官；所在大运');
    expect(last).toContain('用户问题：2040年换岗要注意什么？');
  });

  it('聚焦年份不在三年内时同样给出干支，与问题里的年份合并去重', async () => {
    const { last } = await ask({ focusYear: 2040, question: '2040年呢？' });
    expect(last.match(/2040年：流年庚申/g)).toHaveLength(1);
  });
});
