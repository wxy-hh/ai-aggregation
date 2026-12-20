import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import type { ChannelSubscription } from '@repo/db';
import { AuthError } from '@/lib/auth/errors';

const mockGetCurrentUser = vi.fn();
const mockListSubs = vi.fn();
const mockCreateSub = vi.fn();

vi.mock('@/lib/auth/get-current-user', () => ({
  getCurrentUser: (...args: unknown[]) => mockGetCurrentUser(...args),
}));

vi.mock('@repo/db', () => ({
  listUserChannelSubscriptions: (...args: unknown[]) => mockListSubs(...args),
  createUserChannelSubscription: (...args: unknown[]) => mockCreateSub(...args),
}));

import { GET, POST } from './route';

function makeRow(overrides: Partial<ChannelSubscription> = {}): ChannelSubscription {
  return {
    id: 'sub-1',
    userId: 'u-1',
    channelType: 'feishu',
    title: '每天行业早报',
    prompt: '追踪行业动态并总结 3 条重点',
    frequency: 'daily',
    dayOfWeek: null,
    hour: 9,
    minute: 0,
    timezone: 'Asia/Shanghai',
    targetChatId: null,
    status: 'active',
    pauseReason: null,
    consecutiveFailures: 0,
    helpfulCount: 1,
    noiseCount: 0,
    lastRunAt: null,
    lastRunStatus: null,
    lastError: null,
    nextRunAt: new Date('2026-12-18T01:00:00.000Z'),
    createdAt: new Date('2026-12-17T00:00:00.000Z'),
    updatedAt: new Date('2026-12-17T00:00:00.000Z'),
    ...overrides,
  };
}

describe('/api/channels/feishu/subscriptions GET & POST', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCurrentUser.mockResolvedValue({ id: 'u-1' });
  });

  it('GET 返回当前用户定时简报摘要列表，并在未登录时返回 401', async () => {
    mockListSubs.mockResolvedValueOnce([makeRow()]);
    const res = await GET(new NextRequest('http://localhost/api/channels/feishu/subscriptions'));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.subscriptions).toHaveLength(1);
    expect(json.data.subscriptions[0].scheduleLabel).toBe('每天 09:00');

    mockGetCurrentUser.mockRejectedValueOnce(new AuthError('未登录', 'UNAUTHORIZED'));
    const res401 = await GET(new NextRequest('http://localhost/api/channels/feishu/subscriptions'));
    expect(res401.status).toBe(401);
  });

  it('POST 支持自然语言一句话创建与结构化参数创建', async () => {
    mockCreateSub.mockResolvedValueOnce({ ok: true, subscription: makeRow() });
    const nlReq = new NextRequest('http://localhost/api/channels/feishu/subscriptions', {
      method: 'POST',
      body: JSON.stringify({ naturalText: '每天 09:00 追踪行业动态并总结 3 条重点' }),
    });
    const nlRes = await POST(nlReq);
    expect(nlRes.status).toBe(201);
    const nlJson = await nlRes.json();
    expect(nlJson.data.subscription.id).toBe('sub-1');

    mockCreateSub.mockResolvedValueOnce({
      ok: true,
      subscription: makeRow({ frequency: 'weekly', dayOfWeek: 0, hour: 0, minute: 30 }),
    });
    const structReq = new NextRequest('http://localhost/api/channels/feishu/subscriptions', {
      method: 'POST',
      body: JSON.stringify({
        title: '每周日复盘',
        prompt: '汇总本周资料与产出',
        frequency: 'weekly',
        dayOfWeek: 0,
        hour: 0,
        minute: 30,
      }),
    });
    const structRes = await POST(structReq);
    expect(structRes.status).toBe(201);
    expect(mockCreateSub).toHaveBeenLastCalledWith(
      expect.objectContaining({
        frequency: 'weekly',
        dayOfWeek: 0,
        hour: 0,
        minute: 30,
      })
    );
    expect((await structRes.json()).data.subscription.scheduleLabel).toBe('每周日 00:30');

    // 验证 daily 时强制 dayOfWeek 为 null
    mockCreateSub.mockResolvedValueOnce({
      ok: true,
      subscription: makeRow({ frequency: 'daily', dayOfWeek: null, hour: 9, minute: 0 }),
    });
    const dailyStructRes = await POST(
      new NextRequest('http://localhost/api/channels/feishu/subscriptions', {
        method: 'POST',
        body: JSON.stringify({
          prompt: '每日行业早报汇总',
          frequency: 'daily',
          dayOfWeek: 3,
        }),
      })
    );
    expect(dailyStructRes.status).toBe(201);
    expect(mockCreateSub).toHaveBeenLastCalledWith(
      expect.objectContaining({
        frequency: 'daily',
        dayOfWeek: null,
        hour: 9,
        minute: 0,
      })
    );
  });

  it('POST 严格拦截超频、无法识别周期、管理口令、非法参数及 5 条上限', async () => {
    const reqHourly = new NextRequest('http://localhost/api/channels/feishu/subscriptions', {
      method: 'POST',
      body: JSON.stringify({ naturalText: '每小时 定时给我推一次新闻摘要' }),
    });
    const resHourly = await POST(reqHourly);
    expect(resHourly.status).toBe(400);
    expect((await resHourly.json()).error).toContain('每天 1 次');

    const reqUnknown = new NextRequest('http://localhost/api/channels/feishu/subscriptions', {
      method: 'POST',
      body: JSON.stringify({ naturalText: '帮我写一段产品介绍文案' }),
    });
    expect((await POST(reqUnknown)).status).toBe(400);

    const reqListCmd = new NextRequest('http://localhost/api/channels/feishu/subscriptions', {
      method: 'POST',
      body: JSON.stringify({ naturalText: '我的订阅' }),
    });
    expect((await POST(reqListCmd)).status).toBe(400);

    const reqBadJson = new NextRequest('http://localhost/api/channels/feishu/subscriptions', {
      method: 'POST',
      body: 'not-json',
    });
    const resBadJson = await POST(reqBadJson);
    expect(resBadJson.status).toBe(400);
    expect((await resBadJson.json()).error).toBe('请求体格式不正确');

    const reqInvalidSchema = new NextRequest('http://localhost/api/channels/feishu/subscriptions', {
      method: 'POST',
      body: JSON.stringify({ frequency: 'daily' }),
    });
    const resInvalidSchema = await POST(reqInvalidSchema);
    expect(resInvalidSchema.status).toBe(400);
    expect((await resInvalidSchema.json()).error).toBe('请填写简报内容指令或直接输入自然语言订阅描述');

    mockCreateSub.mockResolvedValueOnce({
      ok: false,
      code: 'SUBSCRIPTION_LIMIT_REACHED',
      message: '每位用户最多同时保留 5 条定时简报订阅',
    });
    const reqLimit = new NextRequest('http://localhost/api/channels/feishu/subscriptions', {
      method: 'POST',
      body: JSON.stringify({ prompt: '合法指令正文', frequency: 'daily', hour: 9, minute: 0 }),
    });
    const resLimit = await POST(reqLimit);
    expect(resLimit.status).toBe(400);
    expect((await resLimit.json()).details).toEqual({ code: 'SUBSCRIPTION_LIMIT_REACHED' });
  });
});
