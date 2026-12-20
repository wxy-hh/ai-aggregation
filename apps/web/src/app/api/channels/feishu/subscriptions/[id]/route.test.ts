import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import type { ChannelSubscription } from '@repo/db';
import { AuthError } from '@/lib/auth/errors';

const mockGetCurrentUser = vi.fn();
const mockUpdateSub = vi.fn();
const mockDeleteSub = vi.fn();

vi.mock('@/lib/auth/get-current-user', () => ({
  getCurrentUser: (...args: unknown[]) => mockGetCurrentUser(...args),
}));

vi.mock('@repo/db', () => ({
  updateUserChannelSubscription: (...args: unknown[]) => mockUpdateSub(...args),
  deleteUserChannelSubscription: (...args: unknown[]) => mockDeleteSub(...args),
}));

import { DELETE, PATCH } from './route';

function makeRow(overrides: Partial<ChannelSubscription> = {}): ChannelSubscription {
  return {
    id: 'sub-1',
    userId: 'u-1',
    channelType: 'feishu',
    title: '行业早报',
    prompt: '汇总重点新闻',
    frequency: 'daily',
    dayOfWeek: null,
    hour: 9,
    minute: 0,
    timezone: 'Asia/Shanghai',
    targetChatId: null,
    status: 'paused',
    pauseReason: '用户在渠道页手动暂停',
    consecutiveFailures: 0,
    helpfulCount: 0,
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

describe('/api/channels/feishu/subscriptions/[id] PATCH & DELETE', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCurrentUser.mockResolvedValue({ id: 'u-1' });
  });

  it('PATCH 支持暂停/恢复与排期调整，不存在返 404，空请求返 400', async () => {
    mockUpdateSub.mockResolvedValueOnce(makeRow({ status: 'paused' }));
    const resPause = await PATCH(
      new NextRequest('http://localhost/api/channels/feishu/subscriptions/sub-1', {
        method: 'PATCH',
        body: JSON.stringify({ status: 'paused' }),
      }),
      { params: Promise.resolve({ id: 'sub-1' }) }
    );
    expect(resPause.status).toBe(200);
    expect(mockUpdateSub).toHaveBeenLastCalledWith('u-1', 'sub-1', {
      status: 'paused',
      pauseReason: '用户在渠道页手动暂停',
    });
    expect((await resPause.json()).message).toBe('已暂停该定时简报');

    mockUpdateSub.mockResolvedValueOnce(makeRow({ status: 'active', pauseReason: null }));
    const resResume = await PATCH(
      new NextRequest('http://localhost/api/channels/feishu/subscriptions/sub-1', {
        method: 'PATCH',
        body: JSON.stringify({ status: 'active' }),
      }),
      { params: Promise.resolve({ id: 'sub-1' }) }
    );
    expect(resResume.status).toBe(200);
    expect(mockUpdateSub).toHaveBeenLastCalledWith('u-1', 'sub-1', {
      status: 'active',
    });
    expect((await resResume.json()).message).toBe('已恢复该定时简报');

    mockUpdateSub.mockResolvedValueOnce(null);
    const res404 = await PATCH(
      new NextRequest('http://localhost/api/channels/feishu/subscriptions/sub-x', {
        method: 'PATCH',
        body: JSON.stringify({ hour: 10 }),
      }),
      { params: Promise.resolve({ id: 'sub-x' }) }
    );
    expect(res404.status).toBe(404);

    const res400 = await PATCH(
      new NextRequest('http://localhost/api/channels/feishu/subscriptions/sub-1', {
        method: 'PATCH',
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: 'sub-1' }) }
    );
    expect(res400.status).toBe(400);
    expect((await res400.json()).error).toBe('请至少提供一个要修改的字段');

    const resBadJson = await PATCH(
      new NextRequest('http://localhost/api/channels/feishu/subscriptions/sub-1', {
        method: 'PATCH',
        body: 'bad-json',
      }),
      { params: Promise.resolve({ id: 'sub-1' }) }
    );
    expect(resBadJson.status).toBe(400);
    expect((await resBadJson.json()).error).toBe('请求体格式不正确');
  });

  it('DELETE 支持删除、跨用户/不存在返 404 及未登录返 401', async () => {
    mockDeleteSub.mockResolvedValueOnce(true);
    const resOk = await DELETE(
      new NextRequest('http://localhost/api/channels/feishu/subscriptions/sub-1', {
        method: 'DELETE',
      }),
      { params: Promise.resolve({ id: 'sub-1' }) }
    );
    expect(resOk.status).toBe(200);
    expect((await resOk.json()).data).toEqual({ deleted: true });

    mockDeleteSub.mockResolvedValueOnce(false);
    const res404 = await DELETE(
      new NextRequest('http://localhost/api/channels/feishu/subscriptions/sub-x', {
        method: 'DELETE',
      }),
      { params: Promise.resolve({ id: 'sub-x' }) }
    );
    expect(res404.status).toBe(404);

    mockGetCurrentUser.mockRejectedValueOnce(new AuthError('未登录', 'UNAUTHORIZED'));
    const res401 = await DELETE(
      new NextRequest('http://localhost/api/channels/feishu/subscriptions/sub-1', {
        method: 'DELETE',
      }),
      { params: Promise.resolve({ id: 'sub-1' }) }
    );
    expect(res401.status).toBe(401);
  });
});
