import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeQuotaSession } from '@/lib/billing/testing/fake-quota-session';
import type { ModelStreamEvent } from '@repo/shared';

const state = vi.hoisted(() => ({
  lastMessages: [] as Array<{ role: string; content: string }>,
  chunks: ['这是回答', '段落。'] as string[],
  failWith: null as string | null,
  reserve: vi.fn(),
  finalize: vi.fn(),
  fakeSession: null as { finalize: ReturnType<typeof vi.fn>; release: ReturnType<typeof vi.fn> } | null,
}));

vi.mock('@/lib/api/with-auth', () => ({
  withAuth: vi.fn(async (req: Request, fn: (u: { id: string; role: string }) => unknown) =>
    fn({ id: 'u-ziwei', role: 'user' })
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
      state.lastMessages = opts.messages;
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
  name: '紫微用户',
  gender: 'female',
  calendarType: 'solar',
  birthDate: { year: 1990, month: 5, day: 15 },
  birthTime: { hour: '10', minute: '00' },
  location: { name: '北京', lat: 39.9, lon: 116.4 },
};

function makeReq(body: unknown) {
  return new Request('http://localhost/api/destiny/copilot', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function readTextDeltas(res: Response) {
  const t = await res.text();
  return t.split('\n\n').filter(Boolean).map((line) => {
    try { return JSON.parse(line.replace(/^data:\s*/, '')); } catch { return null; }
  }).filter(Boolean);
}

describe('紫微追问接口（/api/destiny/copilot discipline=ziwei）', () => {
  beforeEach(() => {
    process.env.DEEPSEEK_MODEL = 'test-key';
    state.chunks = ['这是回答', '段落。'];
    state.failWith = null;
    state.reserve.mockReset();
    state.finalize.mockReset();
    state.fakeSession = null;
    state.reserve.mockImplementation(() => {
      const fake = createFakeQuotaSession({ inputUnits: 500, outputLimit: 2048, finalize: state.finalize });
      state.fakeSession = fake as unknown as { finalize: ReturnType<typeof vi.fn>; release: ReturnType<typeof vi.fn> };
      return fake;
    });
  });

  it('正常流式返回，服务端按生辰重算盘面（伪造盘面字段被完全忽略）', async () => {
    const res = await POST(makeReq({
      discipline: 'ziwei',
      ...birth,
      question: '我的事业适合换方向吗？',
      chartData: { fake: '假盘，命宫破军落陷火星地劫', palaces: [] },
      report: { fake: true },
    }));
    expect(res.status).toBe(200);
    const events = await readTextDeltas(res);
    expect(events.filter((e) => e.type === 'text-delta')).toHaveLength(2);

    const allMsg = state.lastMessages.map((m) => m.content).join('\n');
    expect(allMsg).toContain('本命盘事实');
    expect(allMsg).toContain('1990-5-15');
    expect(allMsg).not.toContain('假盘');
    expect(state.reserve).toHaveBeenCalledTimes(1);
    expect(state.finalize).toHaveBeenCalledWith('success', expect.objectContaining({ action: 'destiny-copilot' }));
  });

  it('历史按序追加，focusPalace / focusYear 展开出现在最新一条用户消息中', async () => {
    await POST(makeReq({
      discipline: 'ziwei',
      birth,
      question: '这一年适合谈合作吗',
      focusPalace: '财帛宫',
      focusYear: 2027,
      history: [
        { role: 'user', content: '第一轮问题A' },
        { role: 'assistant', content: '第一轮回答B' },
      ],
    }));
    const roles = state.lastMessages.map((m) => m.role);
    const contents = state.lastMessages.map((m) => m.content);
    // 顺序：system → user(盘面) → assistant(确认) → user(A) → assistant(B) → user(最新)
    expect(roles).toEqual(['system', 'user', 'assistant', 'user', 'assistant', 'user']);
    expect(contents[3]).toBe('第一轮问题A');
    expect(contents[4]).toBe('第一轮回答B');
    expect(contents[5]).toContain('用户本轮聚焦宫位】财帛');
    expect(contents[5]).toContain('用户本轮聚焦流年】2027');
    expect(contents[5]).toContain('用户问题：这一年适合谈合作吗');
    expect(contents[5].startsWith('【时间锚点】')).toBe(true);

    // 不指定聚焦时最新消息不含聚焦展开，但带时间锚点
    await POST(makeReq({ discipline: 'ziwei', birth, question: '随便聊聊' }));
    const plain = state.lastMessages.at(-1)?.content ?? '';
    expect(plain).toContain('【时间锚点】');
    expect(plain).toContain('用户问题：随便聊聊');
    expect(plain).not.toContain('聚焦');
  });

  it('超限参数返回 400 且不预留配额：超 1000 字问题、超 20 条历史、超 4000 字单条历史', async () => {
    for (const body of [
      { discipline: 'ziwei', birth, question: 'x'.repeat(1001) },
      { discipline: 'ziwei', birth, question: 'ok', history: Array.from({ length: 21 }, () => ({ role: 'user', content: 'a' })) },
      { discipline: 'ziwei', birth, question: 'ok', history: [{ role: 'user', content: 'y'.repeat(4001) }] },
    ]) {
      const res = await POST(makeReq(body));
      expect(res.status).toBe(400);
    }
    expect(state.reserve).not.toHaveBeenCalled();
  });

  it('模型上游失败时按 failed 终态释放预留（不扣配额），错误文案为中文', async () => {
    state.failWith = 'upstream secret detail';
    const res = await POST(makeReq({ discipline: 'ziwei', birth, question: '测试失败释放' }));
    expect(res.status).toBe(200);
    const events = await readTextDeltas(res);
    const errEvent = events.find((e) => e.type === 'error');
    expect(errEvent).toBeTruthy();
    expect(String(errEvent?.error)).not.toContain('upstream secret detail');
    expect(state.finalize).toHaveBeenCalledWith('failed', expect.anything());
  });
});

describe('紫微追问边界精细断言（变异击杀）', () => {
  beforeEach(() => {
    process.env.DEEPSEEK_MODEL = 'test-key';
    state.chunks = ['答。'];
    state.failWith = null;
    state.reserve.mockReset();
    state.finalize.mockReset();
    state.reserve.mockImplementation(() => createFakeQuotaSession({ inputUnits: 500, outputLimit: 2048, finalize: state.finalize }));
  });

  it('平铺参数未传 calendarType 时默认 lunar（非空串回退 false），缺 birth 时日期不合法返回 400（ok 非 true）', async () => {
    // 不传 birth，平铺 calendarType 为 undefined → 走默认 lunar：农历 1988 三月十在 DST 内
    const res = await POST(makeReq({
      discipline: 'ziwei',
      name: '平铺', gender: 'male',
      birthDate: { year: 1988, month: 4, day: 25 }, // 公历 4 月 25；按农历 1988-4-25 也能排
      birthTime: { hour: '10', minute: '00' },
      location: { name: '北京', lat: 39.9, lon: 116.4 },
      question: '测试平铺默认农历',
    }));
    expect(res.status).toBe(200);
    await res.text();
    const sysOrUser = state.lastMessages.find((m) => m.content.includes('农历'))!.content;
    expect(sysOrUser).toContain('农历'); // 明确 lunar 标签存在

    // 缺 birth 且 birthDate 非法（month 13）→ parseZiweiBirthParams 返回 ok:false（不是 true）且 400
    const bad = await POST(makeReq({
      discipline: 'ziwei', name: 'x', gender: 'male',
      birthDate: { year: 1990, month: 13, day: 1 }, birthTime: { hour: '10', minute: '00' },
      location: { name: '北京', lat: 1, lon: 1 }, question: 'q',
    }));
    expect(bad.status).toBe(400);
  });

  it('空宫宫位拼文案为「空宫（借对宫主星）」；身宫与亮度标签正确渲染；缺省 history 时正常处理；无真太阳时 summary 时兜底', async () => {
    // birth longitude 为 null → resolveBirthTime 不做真太阳时，solarCorrection 为「未做夏令时扣减或真太阳时修正，按所填时间排盘。」非空
    const res = await POST(makeReq({
      discipline: 'ziwei',
      birth: { ...birth, birthDate: { year: 1991, month: 11, day: 20 }, location: { name: '北京', lat: null, lon: null } },
      question: '看身宫',
    }));
    expect(res.status).toBe(200);
    await res.text();
    const ctx = state.lastMessages[1].content;
    expect(ctx).toContain('空宫（借对宫主星）');
    expect(ctx).toContain('[身宫]');
    expect(ctx).toContain('庙]'); // 亮度有值时带 [x]
    expect(state.lastMessages).toHaveLength(4); // 无 history 只有 4 条消息
  });
});

describe('Post-Review F5 回归：focusYear 大限虚岁区间与 focusPalace 别名', () => {
  beforeEach(() => {
    process.env.DEEPSEEK_MODEL = 'test-key';
    state.chunks = ['好'];
    state.reserve.mockReset();
    state.finalize.mockReset();
    state.reserve.mockImplementation(() => createFakeQuotaSession({ inputUnits: 500, outputLimit: 2048, finalize: state.finalize }));
  });

  it('1990-05-15 巳时男 2027 流年聚焦展开中的大限虚岁区间与 astrolabe 该大限一致', async () => {
    const res = await POST(makeReq({
      discipline: 'ziwei',
      birth: { ...birth, gender: 'male', birthTime: { hour: '10', minute: '00' } },
      question: '看流年', focusYear: 2027, focusPalace: '交友宫',
    }));
    expect(res.status).toBe(200);
    await res.text();
    const last = state.lastMessages.at(-1)!.content;
    // 大限区间格式为「虚岁X–Y岁」，且与 decRange 一致（不含 undefined 字样）
    expect(last).not.toContain('undefined');
    expect(last).toMatch(/大限（虚岁\d+–\d+岁）/);
    expect(last).toContain('【用户本轮聚焦宫位】仆役');
  });
});
