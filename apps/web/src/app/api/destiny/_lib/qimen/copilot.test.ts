import { beforeEach, describe, expect, it, vi } from 'vitest';

const { streamModelMock, reserveMock, releaseMock, buildLocalReportMock } = vi.hoisted(() => ({
  streamModelMock: vi.fn(),
  reserveMock: vi.fn(),
  releaseMock: vi.fn().mockResolvedValue(undefined),
  buildLocalReportMock: vi.fn(),
}));

vi.mock('@repo/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@repo/shared')>();
  return {
    ...actual,
    resolveModelConfig: () => ({ provider: 'deepseek', model: 'deepseek-flash', apiKey: 'test', baseUrl: 'http://localhost' }),
    streamModel: streamModelMock,
  };
});

vi.mock('@/lib/billing/quota-session', () => ({
  QuotaSession: { reserve: reserveMock },
}));

vi.mock('@/lib/utils/sse', () => ({
  SSE_HEADERS: { 'Content-Type': 'text/event-stream' },
  encodeChatSseEvent: (ev: unknown) => new TextEncoder().encode(`data: ${JSON.stringify(ev)}\n\n`),
}));

vi.mock('../quota-stream', () => ({
  createQuotaStream: () => ({
    control: {
      bindSession: vi.fn(),
      appendOutputText: vi.fn(),
      finish: vi.fn().mockResolvedValue(undefined),
    },
    wrap: (source: ReadableStream<Uint8Array>) => source,
  }),
}));

import { POST as copilotRoutePost } from '../../copilot/route';
import { handleQimenCopilot } from './copilot';

vi.mock('@/lib/api/with-auth', () => ({
  withAuth: (_req: Request, handler: (u: { id: string; role: string }) => unknown) =>
    handler({ id: 'user-qm', role: 'user' }),
}));

function makeReq(body: unknown) {
  return new Request('http://localhost/api/destiny/copilot', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-billing-request-id': 'req-qm-1' },
    body: JSON.stringify(body),
  });
}

const QIMEN_CONTEXT = {
  datetime: '2000-02-04 20:45',
  location: '成都',
  longitude: 104.07,
  timezone: 'Asia/Shanghai',
  juMethod: 'chaibu' as const,
};

const BASE_BODY = {
  discipline: 'qimen' as const,
  qimenContext: QIMEN_CONTEXT,
  category: 'career' as const,
  question: '这家公司让我下周二前答复，我该主动谈条件还是再等等？',
};

async function collectText(res: Response): Promise<string> {
  return await res.text();
}

describe('奇门追问接口 /api/destiny/copilot discipline=qimen（ADR-0094）', () => {
  beforeEach(() => {
    streamModelMock.mockReset();
    reserveMock.mockReset();
    releaseMock.mockReset().mockResolvedValue(undefined);
    buildLocalReportMock.mockClear();

    streamModelMock.mockImplementation(async function* () {
      yield { type: 'text-delta', text: '从盘面看，开门宫' };
      yield { type: 'text-delta', text: '临值符，建议先谈条件。' };
      yield { type: 'done', rawUsage: { inputTokens: 300, outputTokens: 80 } };
    });
    reserveMock.mockResolvedValue({
      sessionId: 's1',
      requestId: 'req-qm-1',
      reserveTokens: 1000,
      outputLimit: 2048,
      hasReservation: true,
      finalize: vi.fn(),
      release: releaseMock,
    });
  });

  it('路由分发到奇门分支，服务端重算真实盘面（不受伪造 qimenChart 影响）且消息含用神/克应/暗干/地八神/三档', async () => {
    const fakeChart = { chartTitle: '伪造假盘', board: [] };
    const res = await copilotRoutePost(makeReq({ ...BASE_BODY, qimenChart: fakeChart, board: [{ palace: '假' }] }));
    expect(res.status).toBe(200);
    const text = await collectText(res);
    expect(text).toContain('text-delta');
    // 使用真实 core 重算（buildLocalReportMock 返回 undefined，但服务端自己调用 computeQimenCoreChart + stance，不依赖它也能拼事实）
    const callArgs = streamModelMock.mock.calls[0][0];
    const messages = callArgs.messages as Array<{ role: string; content: string }>;
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toContain('严禁重排');
    const factContent = messages.map((m) => m.content).join('\n');
    expect(factContent).not.toContain('伪造假盘');
    expect(factContent).toContain('立春');
    expect(factContent).toContain('2局');
    expect(factContent).toContain('十干克应');
    expect(factContent).toContain('暗干');
    expect(factContent).toContain('地八神');
    expect(factContent).toContain('时空');
    expect(factContent).toContain('三档');
    expect(messages[messages.length - 1].content).toContain(BASE_BODY.question);
  });

  it('focusPalace 为 5 时映射到坤二宫 2 并注明，聚焦块只在最后一条 user 消息', async () => {
    const res = await handleQimenCopilot(
      makeReq({ ...BASE_BODY, focusPalace: 5, history: [{ role: 'user', content: '之前的问题' }] }),
      { id: 'user-qm', role: 'user' },
      { ...BASE_BODY, focusPalace: 5, history: [{ role: 'user', content: '之前的问题' }] }
    );
    expect(res.status).toBe(200);
    const messages = streamModelMock.mock.calls[0][0].messages as Array<{ role: string; content: string }>;
    // history 按序出现
    const historyIdx = messages.findIndex((m) => m.content === '之前的问题');
    expect(historyIdx).toBeGreaterThan(0);
    expect(historyIdx).toBeLessThan(messages.length - 1);
    // 其他历史消息不带聚焦块
    for (let i = 0; i < messages.length - 1; i++) {
      expect(messages[i].content).not.toContain('本轮聚焦宫位');
    }
    const last = messages[messages.length - 1].content;
    expect(last).toContain('本轮聚焦宫位');
    expect(last).toContain('坤二宫');
  });

  it.each([
    ['history 超过 20 条', { ...BASE_BODY, history: Array.from({ length: 21 }, () => ({ role: 'user', content: 'x' })) }],
    ['单条历史超 4000 字', { ...BASE_BODY, history: [{ role: 'user', content: 'x'.repeat(4001) }] }],
    ['focusPalace 为 0', { ...BASE_BODY, focusPalace: 0 }],
    ['focusPalace 为 10', { ...BASE_BODY, focusPalace: 10 }],
    ['问题为空', { ...BASE_BODY, question: '   ' }],
    ['缺 longitude', { ...BASE_BODY, qimenContext: { ...QIMEN_CONTEXT, longitude: undefined } }],
    ['非法时区', { ...BASE_BODY, qimenContext: { ...QIMEN_CONTEXT, timezone: 'Asia/Tokyo' } }],
  ])('非法请求返回 400 且不调用模型：%s', async (_label, body) => {
    const res = await handleQimenCopilot(makeReq(body), { id: 'user-qm', role: 'user' }, body);
    expect(res.status).toBe(400);
    expect(streamModelMock).not.toHaveBeenCalled();
    expect(reserveMock).not.toHaveBeenCalled();
  });

  it('QuotaSession.reserve 失败时不调用模型', async () => {
    reserveMock.mockRejectedValue(new Error('quota exceeded'));
    const res = await handleQimenCopilot(makeReq(BASE_BODY), { id: 'user-qm', role: 'user' }, BASE_BODY);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(streamModelMock).not.toHaveBeenCalled();
  });

  it('模型流式抛出异常时发送 SSE error 事件且不写档案', async () => {
    const recordUsageSpy = vi.fn();
    vi.stubGlobal('fetch', recordUsageSpy);
    streamModelMock.mockImplementation(async function* () {
      throw new Error('upstream 503');
    });
    const res = await handleQimenCopilot(makeReq(BASE_BODY), { id: 'user-qm', role: 'user' }, BASE_BODY);
    expect(res.status).toBe(200);
    const text = await collectText(res);
    expect(text).toContain('error');
    expect(recordUsageSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
