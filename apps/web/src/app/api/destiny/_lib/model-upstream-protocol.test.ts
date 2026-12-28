/**
 * 模型上游协议集成测试（fetch 接缝）：只替换 global.fetch、登录、配额与 Redis/队列，
 * 真实运行 streamModel / callModel / resolveModelConfig，验证各命理路由统一走
 * DeepSeek Flash 的 /responses（ADR-0090）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  finalize: vi.fn().mockResolvedValue({ settled: true, settledUnits: 10 }),
  release: vi.fn().mockResolvedValue(undefined),
  baseAdd: vi.fn().mockResolvedValue(undefined),
  sectionAddBulk: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/api/with-auth', () => ({
  withAuth: vi.fn(
    (req: Request, handler: (user: { id: string; role: string }, request: Request) => unknown) =>
      handler({ id: 'fetch-user', role: 'user' }, req)
  ),
}));

vi.mock('@/lib/billing/quota-session', () => ({
  QuotaSession: {
    reserve: vi.fn(async () => ({
      outputLimit: 8000,
      hasReservation: true,
      finalize: mocks.finalize,
      release: mocks.release,
    })),
  },
}));

vi.mock('@/lib/ai-usage', () => ({
  normalizeUsage: vi.fn((v) => v),
  safeRecordAiUsage: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/billing/request-id', () => ({
  getBillingRequestId: vi.fn(() => 'billing-req-1'),
  createBillingRequestId: vi.fn(() => 'billing-req-1'),
}));

vi.mock('@repo/redis', () => ({
  getRedisClient: () => ({}),
  QimenAnalysisStore: class {
    initializeAnalysis = vi.fn().mockResolvedValue(undefined);
    saveBaseResult = vi.fn().mockResolvedValue(undefined);
  },
  WorkerHeartbeatStore: class {
    isHealthy = vi.fn().mockResolvedValue(true);
  },
}));

vi.mock('@repo/queue', () => ({
  qimenBaseQueue: { add: mocks.baseAdd },
  qimenSectionQueue: { addBulk: mocks.sectionAddBulk },
}));

vi.mock('@repo/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@repo/shared')>();
  return {
    ...actual,
    computeQimenChart: vi.fn(() => ({ chartMeta: { dun: '阳遁', ju: 1 } })),
  };
});

import { POST as baziReportPost } from '../report/route';
import { POST as compatibilityPost } from '../compatibility-report/route';
import { POST as ziweiReportPost } from '../ziwei-report/route';
import { POST as baziCopilotPost } from '../copilot/route';
import { POST as astrologyReportPost } from '../astrology/report/route';
import { POST as astrologyQaPost } from '../astrology/copilot/route';
import { POST as qimenStartPost } from '../qimen/analyze/start/route';

const BASE_URL = 'https://deepseek.test.local';

function sseFrames(text: string): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: text })}\n\n` +
              `data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 20, output_tokens: 30 } } })}\n\n`
          )
        );
        controller.close();
      },
    }),
    { status: 200 }
  );
}

function nonStreamJson(text: string): Response {
  return new Response(
    JSON.stringify({
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
      usage: { input_tokens: 20, output_tokens: 30 },
    })
  );
}

const BAZI_REPLY =
  '{"coreDestinyTone":{"headline":"稳步前行","description":"脚踏实地"},' +
  '"moduleCareer":{"title":"事业","summary":"稳步","bullets":["深耕"]}}';

const callSpecs = [
  {
    name: '八字追问',
    run: (extra: Record<string, unknown> = {}) =>
      baziCopilotPost(
        new Request('http://localhost/api/destiny/copilot', {
          method: 'POST',
          body: JSON.stringify({
            discipline: 'bazi',
            name: '测试',
            gender: 'male',
            calendarType: 'solar',
            birthDate: { year: 1993, month: 8, day: 16 },
            birthTime: { hour: '09', minute: '30' },
            location: { name: '杭州', lat: 30.27, lon: 120.16 },
            question: '我今年适合换工作吗？',
            ...extra,
          }),
        })
      ),
    expectSchema: false,
    expectEffort: 'low',
    nonStream: false,
    reply: '今年适合先稳住节奏，再考虑变动。',
  },
];

describe('命理各路由统一走 DeepSeek Flash /responses（真实模型适配层，fetch 接缝）', () => {
  beforeEach(() => {
    mocks.finalize.mockClear();
    mocks.release.mockClear();
    mocks.baseAdd.mockClear();
    mocks.sectionAddBulk.mockClear();
    process.env.DEEPSEEK_MODEL = 'ds-fetch-key';
    process.env.DEEPSEEK_BASE_URL = BASE_URL;
    delete process.env.DEEPSEEK_DESTINY_MODEL;
    delete process.env.ARK_API_KEY;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.DEEPSEEK_BASE_URL;
  });

  for (const spec of callSpecs) {
    it(`${spec.name}：发往 /responses、模型 deepseek-flash、推理强度 ${spec.expectEffort}，落账模型正确`, async () => {
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        return body.stream ? sseFrames(spec.reply) : nonStreamJson(spec.reply);
      });
      vi.stubGlobal('fetch', fetchMock);

      const res = await spec.run({ provider: 'doubao' });
      expect(res.status).toBe(200);
      await res.text();
      await new Promise((r) => setTimeout(r, 30));

      expect(fetchMock).toHaveBeenCalled();
      for (const [url, init] of fetchMock.mock.calls as Array<[string, RequestInit]>) {
        expect(url).toBe(`${BASE_URL}/responses`);
        expect((init.headers as Record<string, string>).Authorization).toBe('Bearer ds-fetch-key');
        const body = JSON.parse(String(init.body));
        expect(body.model).toBe('deepseek-flash');
        expect(body.reasoning).toEqual({ effort: spec.expectEffort });
        if (spec.expectSchema) expect(body.text?.format?.type).toBe('json_schema');
      }

      expect(mocks.finalize.mock.calls.length).toBeGreaterThan(0);
      for (const [, ctx] of mocks.finalize.mock.calls) {
        expect(ctx.provider).toBe('deepseek');
        expect(ctx.model).toBe('deepseek-flash');
      }
    });
  }


  it('八字首屏报告（ADR-0093）：纯本地排盘与断语库，不调模型接口、不做配额预留结算', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = await baziReportPost(new Request('http://localhost/api/destiny/report', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '零AI八字', gender: 'male', calendarType: 'solar',
        birthDate: { year: 1993, month: 10, day: 1 }, birthTime: { hour: '09', minute: '31' },
        location: { name: '上海', lat: 31.23, lon: 121.47 },
      }),
    }));
    expect(res.status).toBe(200);
    const report = await res.json();
    expect(report.schemaVersion).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.finalize).not.toHaveBeenCalled();
    expect(mocks.release).not.toHaveBeenCalled();
  });

  it('合盘首屏报告（ADR-0093）：纯本地排盘与断语库，四视角一次给全，不调模型、不做配额预留结算', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = await compatibilityPost(
      new Request('http://localhost/api/destiny/compatibility-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          self: { name: '小明', gender: 'male', birthDate: { year: 1995, month: 10, day: 8 }, birthTime: { hour: '14', minute: '30' }, location: { name: '上海', lat: 31.23, lon: 121.47 } },
          partner: { name: '小红', gender: 'female', birthDate: { year: 1996, month: 5, day: 20 }, birthTime: { hour: '08', minute: '15' }, location: { name: '北京', lat: 39.9, lon: 116.4 } },
          relationType: 'romance',
          consentConfirmed: true,
        }),
      })
    );
    expect(res.status).toBe(200);
    const report = await res.json();
    expect(report.schemaVersion).toBe(2);
    expect(Object.keys(report.views).sort()).toEqual(['friendship', 'marriage', 'partnership', 'romance']);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.finalize).not.toHaveBeenCalled();
    expect(mocks.release).not.toHaveBeenCalled();
  });


  it('紫微首屏报告（ADR-0091）：纯本地断语库产出，不调模型接口、不做配额预留结算', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const ziweiSpec = {
      run: async (_extra: unknown) => {
        const mod = await import('../ziwei-report/route');
        return mod.POST(new Request('http://localhost/api/destiny/ziwei-report', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: '零AI测', gender: 'female', calendarType: 'solar',
            birthDate: { year: 1992, month: 6, day: 18 }, birthTime: { hour: '09', minute: '00' },
            location: { name: '杭州', lat: 30.25, lon: 120.17 },
          }),
        }));
      },
    };
    const res = await ziweiSpec.run(null);
    expect(res.status).toBe(200);
    const report = await res.json();
    expect(report.schemaVersion).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.finalize).not.toHaveBeenCalled();
    expect(mocks.release).not.toHaveBeenCalled();
  });

  it('星盘首屏报告（ADR-0095）：纯本地排盘与断语库，不调模型接口、不做配额预留结算', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = await astrologyReportPost(
      new Request('http://localhost/api/destiny/astrology/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: '小宇',
          birthDate: { year: 1995, month: 10, day: 8 },
          topic: 'self',
          timePrecision: 'accurate',
          birthTime: { hour: '14', minute: '30' },
          approximateSlot: '',
          location: { name: '上海', lat: 31.2304, lon: 121.4737, timezone: 'Asia/Shanghai' },
        }),
      })
    );
    expect(res.status).toBe(200);
    const report = await res.json();
    expect(report.schemaVersion).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.finalize).not.toHaveBeenCalled();
    expect(mocks.release).not.toHaveBeenCalled();
  });

  it('星盘追问：effort=none、json_schema 强约束，走 DeepSeek Flash /responses', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      expect(body.model).toBe('deepseek-flash');
      expect(body.reasoning).toEqual({ effort: 'none' });
      expect(body.text?.format?.type).toBe('json_schema');
      const frames = '{"text":"结合太阳与月亮来看，建议先稳定节奏。","citations":[]}';
      return sseFrames(frames);
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await astrologyQaPost(
      new Request('http://localhost/api/destiny/astrology/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: '小宇',
          birthDate: { year: 1995, month: 10, day: 8 },
          topic: 'self',
          timePrecision: 'accurate',
          birthTime: { hour: '14', minute: '30' },
          approximateSlot: '',
          location: { name: '上海', lat: 31.2304, lon: 121.4737, timezone: 'Asia/Shanghai' },
          question: '我今年适合换工作吗？',
        }),
      })
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('text-delta');
    expect(fetchMock).toHaveBeenCalled();
    expect(mocks.finalize).toHaveBeenCalled();
  });

  it('奇门 start：入队任务不再携带 provider', async () => {
    const res = await qimenStartPost(
      new Request('http://localhost/api/destiny/qimen/analyze/start', {
        method: 'POST',
        body: JSON.stringify({
          provider: 'doubao',
          context: {
            datetime: '2026-11-10 12:00',
            location: '北京',
            chartMethod: 'time',
            longitude: 116.4,
          },
          question: {
            category: 'career',
            description: '近期事业发展方向与关键节点如何选择',
            focus: 'short_term',
            outputStyle: 'plain',
            outputLength: 'brief',
          },
        }),
      })
    );
    expect(res.status).toBe(200);
    expect(mocks.sectionAddBulk).toHaveBeenCalled();
    for (const item of mocks.sectionAddBulk.mock.calls[0][0]) {
      expect('provider' in item.data).toBe(false);
    }
    expect('provider' in mocks.baseAdd.mock.calls[0][1]).toBe(false);
  });
});

describe('八字追问消息面精确断言（经真实 POST + 上游 fetchMock 检查 messages）', () => {
  it('history 顺序、focusYear/focusModule 只放最后一条 user 消息、系统消息含不下顺逆与不改写判定', async () => {
    process.env.DEEPSEEK_MODEL = 'ds-fetch-key';
    process.env.DEEPSEEK_BASE_URL = BASE_URL;
    let capturedMessages: Array<{ role: string; content: string }> = [];
    const fetchMock = vi.fn(async (_u: unknown, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body || '{}'));
      capturedMessages = b.input || [];
      return sseFrames('测试回答');
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await baziCopilotPost(new Request('http://localhost/api/destiny/copilot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        discipline: 'bazi',
        name: '张三', gender: 'male',
        birthDate: { year: 1993, month: 10, day: 1 },
        birthTime: { hour: '09', minute: '31' },
        location: { name: '上海', lat: 31.23, lon: 121.47 },
        question: '聚焦提问内容',
        history: [{ role: 'user', content: '历史问题甲' }, { role: 'assistant', content: '历史回答乙' }],
        focusYear: 2027,
        focusModule: 'career',
      }),
    }));
    expect(res.status).toBe(200);
    await res.text();
    expect(capturedMessages.length).toBe(6);
    expect(capturedMessages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user', 'assistant', 'user']);
    expect(capturedMessages[3].content).toBe('历史问题甲');
    expect(capturedMessages[4].content).toBe('历史回答乙');
    const last = capturedMessages[5].content;
    expect(last).toContain('【本轮聚焦流年：2027年】');
    expect(last).toContain('【本轮聚焦模块：事业】');
    expect(capturedMessages[1].content).not.toContain('【本轮聚焦流年');
    expect(capturedMessages[1].content).toContain('癸酉');
    expect(capturedMessages[0].content).toContain('不下顺逆结论');
    expect(capturedMessages[0].content).toContain('不得重新计算或改写');
  });

  it('嵌套 birth 缺经纬度时返回 400 且 details 非空；正常 factContext 包含农历文本与身强弱中文档位', async () => {
    const bad = await baziCopilotPost(new Request('http://localhost/api/destiny/copilot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        discipline: 'bazi',
        birth: { name: '张三', gender: 'male', calendarType: 'solar', birthDate: { year: 1993, month: 10, day: 1 }, birthTime: { hour: '09', minute: '31' }, location: { name: '上海' } },
        question: '嵌套坏参',
      }),
    }));
    expect(bad.status).toBe(400);
    const badJson = await bad.json();
    expect(Array.isArray(badJson.details)).toBe(true);
    expect(badJson.details.length).toBeGreaterThan(0);

    process.env.DEEPSEEK_MODEL = 'ds-fetch-key';
    process.env.DEEPSEEK_BASE_URL = BASE_URL;
    let captured: Array<{ role: string; content: string }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: unknown, init?: RequestInit) => {
      captured = JSON.parse(String(init?.body || '{}')).input || [];
      return sseFrames('ok');
    }));
    const res = await baziCopilotPost(new Request('http://localhost/api/destiny/copilot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '张三', gender: 'male', calendarType: 'solar',
        birthDate: { year: 1993, month: 10, day: 1 }, birthTime: { hour: '09', minute: '31' },
        location: { name: '上海', lat: 31.23, lon: 121.47 },
        question: '正常问题',
      }),
    }));
    expect(res.status).toBe(200);
    await res.text();
    const fact = captured.find((m) => m.content.includes('【本命盘事实'))!.content;
    expect(fact).toContain('农历');
    expect(/身强|身偏强|平和|身偏弱|身弱/.test(fact)).toBe(true);
    const { computeBaziChart } = await import('@repo/shared');
    const { analyzeBaziChart } = await import('@repo/shared/bazi-analysis');
    const rawB = computeBaziChart({ name: '张三', gender: 'male', calendarType: 'solar', birthDate: { year: 1993, month: 10, day: 1 }, birthTime: { hour: '09', minute: '31' }, location: { name: '上海', lat: 31.23, lon: 121.47 } });
    const aB = analyzeBaziChart(rawB);
    const lvlZh: Record<string, string> = { strong: '身强', slightlyStrong: '身偏强', balanced: '平和', slightlyWeak: '身偏弱', weak: '身弱' };
    expect(fact).toContain('身强弱：' + lvlZh[aB.strength.level]);
    // 断言大运断语文本确实进入上下文（杀掉 insights 被清空的变异）
    expect(fact).toContain(rawB.decadeFortunes[0].name);
    expect(fact).toContain('总述「');
    expect(fact).toContain('人生五维三档：事业');
    expect(fact).not.toContain('事业（）'); // summary 非空

    // 测 ok:false 分支（parsed.success === false 时返回对象 ok 必须 false）：顶层缺少出生日期返回 400
    const badFlat = await baziCopilotPost(new Request('http://localhost/api/destiny/copilot', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: '缺生日', name: '张三', gender: 'male', location: { name: '上海', lat: 31.23, lon: 121.47 } }),
    }));
    expect(badFlat.status).toBe(400);

  });

  it('focusDecadeName 命中大运时聚焦块含本地断语与天干十神；focusYear 命中 timeline 时含本地流年参考详情', async () => {
    process.env.DEEPSEEK_MODEL = 'ds-fetch-key';
    process.env.DEEPSEEK_BASE_URL = BASE_URL;
    let captured: Array<{ role: string; content: string }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: unknown, init?: RequestInit) => {
      captured = JSON.parse(String(init?.body || '{}')).input || [];
      return sseFrames('ok');
    }));
    const { composeBaziReport } = await import('../_lib/bazi/compose-report');
    const input: import('@repo/shared').DestinyReportRequest = { name: '张三', gender: 'male', calendarType: 'solar' as const, birthDate: { year: 1993, month: 10, day: 1 }, birthTime: { hour: '09', minute: '31' }, location: { name: '上海', lat: 31.23, lon: 121.47 } };
    const report = composeBaziReport({ input });
    const decadeName = report.baziBasis!.decadeFortunes[0].name;
    const insight = report.baziBasis!.decadeFortuneInsights![0];
    const tlYear = report.timeline[0].year;

    const res = await baziCopilotPost(new Request('http://localhost/api/destiny/copilot', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, question: '聚焦大运流年', focusDecadeName: decadeName, focusYear: tlYear }),
    }));
    expect(res.status).toBe(200);
    await res.text();
    const last = captured[captured.length - 1].content;
    expect(last).toContain(`【本轮聚焦大运：${decadeName}`);
    expect(last).toContain(`本地断语参考：总述「${insight.summary}」`);
    expect(/天干十神参考(比肩|劫财|食神|伤官|正财|偏财|正官|七杀|正印|偏印)。/.test(last)).toBe(true);
    expect(last).toContain(`${report.timeline[0].title}。本地流年参考：${report.timeline[0].summary}`);
  });

});
