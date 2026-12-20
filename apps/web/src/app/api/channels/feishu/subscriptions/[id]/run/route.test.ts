import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { AuthError } from '@/lib/auth/errors';

const mockGetCurrentUser = vi.fn();
const mockExecuteBriefing = vi.fn();

vi.mock('@/lib/auth/get-current-user', () => ({
  getCurrentUser: (...args: unknown[]) => mockGetCurrentUser(...args),
}));

vi.mock('@/app/api/channels/_lib/briefing-runner', () => ({
  executeFeishuSubscriptionBriefing: (...args: unknown[]) => mockExecuteBriefing(...args),
}));

import { POST } from './route';

describe('/api/channels/feishu/subscriptions/[id]/run POST', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCurrentUser.mockResolvedValue({ id: 'u-1' });
  });

  it('立即试跑正常完成或进入审批等待时返回对应中文提示', async () => {
    mockExecuteBriefing.mockResolvedValueOnce({
      ok: true,
      status: 'success',
      feishuMessageId: 'om_manual_1',
      conversationId: 'conv-m1',
    });

    const resOk = await POST(
      new NextRequest('http://localhost/api/channels/feishu/subscriptions/sub-1/run', {
        method: 'POST',
      }),
      { params: Promise.resolve({ id: 'sub-1' }) }
    );
    expect(resOk.status).toBe(200);
    expect(mockExecuteBriefing).toHaveBeenCalledWith({
      userId: 'u-1',
      subscriptionId: 'sub-1',
      trigger: 'manual',
    });
    expect((await resOk.json()).message).toContain('已推送至你的飞书');

    mockExecuteBriefing.mockResolvedValueOnce({
      ok: true,
      status: 'approval_pending',
      feishuMessageId: 'om_apv_1',
      conversationId: 'conv-m2',
    });
    const resApv = await POST(
      new NextRequest('http://localhost/api/channels/feishu/subscriptions/sub-1/run', {
        method: 'POST',
      }),
      { params: Promise.resolve({ id: 'sub-1' }) }
    );
    expect(resApv.status).toBe(200);
    expect((await resApv.json()).message).toContain('审批卡片');
  });

  it('订阅不存在返 404，执行失败返 400 并带 autoPaused 明细，未登录返 401', async () => {
    mockExecuteBriefing.mockResolvedValueOnce({
      ok: false,
      code: 'SUBSCRIPTION_NOT_FOUND',
      error: '未找到对应的定时简报订阅',
      autoPaused: false,
    });
    const res404 = await POST(
      new NextRequest('http://localhost/api/channels/feishu/subscriptions/sub-x/run', {
        method: 'POST',
      }),
      { params: Promise.resolve({ id: 'sub-x' }) }
    );
    expect(res404.status).toBe(404);

    mockExecuteBriefing.mockResolvedValueOnce({
      ok: false,
      code: 'FEISHU_NOT_READY',
      error: '飞书渠道尚未连接',
      autoPaused: true,
    });
    const res400 = await POST(
      new NextRequest('http://localhost/api/channels/feishu/subscriptions/sub-1/run', {
        method: 'POST',
      }),
      { params: Promise.resolve({ id: 'sub-1' }) }
    );
    expect(res400.status).toBe(400);
    expect((await res400.json()).details).toEqual({
      code: 'FEISHU_NOT_READY',
      autoPaused: true,
    });

    mockGetCurrentUser.mockRejectedValueOnce(new AuthError('未登录', 'UNAUTHORIZED'));
    const res401 = await POST(
      new NextRequest('http://localhost/api/channels/feishu/subscriptions/sub-1/run', {
        method: 'POST',
      }),
      { params: Promise.resolve({ id: 'sub-1' }) }
    );
    expect(res401.status).toBe(401);
  });
});
