import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockWithAuth, mockCallModel, mockStreamModel, mockQuotaReserve } = vi.hoisted(() => ({
  mockWithAuth: vi.fn(),
  mockCallModel: vi.fn(),
  mockStreamModel: vi.fn(),
  mockQuotaReserve: vi.fn(),
}));

vi.mock('@/lib/api/with-auth', () => ({
  withAuth: mockWithAuth,
}));

vi.mock('@repo/shared', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    callModel: mockCallModel,
    streamModel: mockStreamModel,
  };
});

vi.mock('@/lib/billing/quota-session', () => ({
  QuotaSession: { reserve: mockQuotaReserve },
}));

import { POST } from './route';

function makeRequest(body: unknown) {
  return new Request('http://localhost/api/destiny/qimen/analyze/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const VALID_BODY = {
  context: {
    datetime: '2000-02-04 20:45',
    location: '成都',
    longitude: 104.07,
    timezone: 'Asia/Shanghai',
  },
  question: {
    category: 'career',
    description: '我想判断近期是否适合换工作，以及该怎么安排推进节奏。',
    outputLength: 'detailed',
  },
};

describe('奇门首屏同步零 AI 接口（ADR-0094）', () => {
  beforeEach(() => {
    mockCallModel.mockReset();
    mockStreamModel.mockReset();
    mockQuotaReserve.mockReset();
    mockWithAuth.mockImplementation(async (_req: Request, handler: (user: { id: string; role: string }) => unknown) =>
      handler({ id: 'user-1', role: 'user' })
    );
  });

  it('同步一次返回完整 baseResult 与三分区，不调模型、不扣配额、不返回轮询 ID', async () => {
    const res = await POST(makeRequest(VALID_BODY));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.baseResult.schemaVersion).toBe(2);
    expect(json.baseResult.juMethod).toBe('chaibu');
    expect(json.baseResult.chartTitle).toContain('立春');
    expect(json.baseResult.chartTitle).toContain('阳');
    expect(json.baseResult.chartTitle).toContain('2局');
    expect(json.baseResult.stance.label).toMatch(/^(偏顺|中性|偏阻)$/);
    expect(json.baseResult.stance.reasons).toHaveLength(3);
    expect('score' in json.baseResult).toBe(false);
    expect('analysisId' in json || json.analysisId === undefined).toBe(true);
    expect(json.sections.strategyOverview.riskAlerts.length).toBeGreaterThanOrEqual(3);
    expect(json.sections.timingWindows).toHaveLength(4);
    expect(typeof json.sections.chartSummary).toBe('string');

    expect(mockCallModel).not.toHaveBeenCalled();
    expect(mockStreamModel).not.toHaveBeenCalled();
    expect(mockQuotaReserve).not.toHaveBeenCalled();
  });

  it('简版 outputLength=brief 返回 2 个时间窗口', async () => {
    const res = await POST(
      makeRequest({ ...VALID_BODY, question: { ...VALID_BODY.question, outputLength: 'brief' } })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.sections.timingWindows).toHaveLength(2);
  });

  it('选择茅山法返回 juMethod=maoshan', async () => {
    const res = await POST(makeRequest({ ...VALID_BODY, context: { ...VALID_BODY.context, juMethod: 'maoshan' } }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.baseResult.juMethod).toBe('maoshan');
  });

  it.each([
    ['缺 longitude', { ...VALID_BODY, context: { ...VALID_BODY.context, longitude: undefined } }],
    ['longitude 为 null', { ...VALID_BODY, context: { ...VALID_BODY.context, longitude: null } }],
    ['非法 juMethod', { ...VALID_BODY, context: { ...VALID_BODY.context, juMethod: 'daily' } }],
    ['非中国城市时区', { ...VALID_BODY, context: { ...VALID_BODY.context, timezone: 'America/New_York' } }],
    ['描述不足 10 字', { ...VALID_BODY, question: { ...VALID_BODY.question, description: '想换工作' } }],
  ])('非法参数返回 400：%s', async (_label, body) => {
    const res = await POST(makeRequest(body));
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(mockCallModel).not.toHaveBeenCalled();
  });
});
