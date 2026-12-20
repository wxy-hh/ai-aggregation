import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { randomBytes } from 'node:crypto';
import { FEISHU_PERSONAL_TENANT_ERROR_MESSAGE } from '@repo/shared';
import { AuthError } from '@/lib/auth/errors';

const TEST_SECRET_KEY = randomBytes(32).toString('hex');

const mockGetCurrentUser = vi.fn();
const mockGetBinding = vi.fn();
const mockUpsertBinding = vi.fn();
const mockCountWeekly = vi.fn();
const mockKbFindFirst = vi.fn();
const mockVerifyFeishu = vi.fn();
const mockPublishSync = vi.fn();

vi.mock('@/lib/auth/get-current-user', () => ({
  getCurrentUser: (...args: unknown[]) => mockGetCurrentUser(...args),
}));

vi.mock('@repo/db', () => ({
  prisma: {
    knowledgeBase: {
      findFirst: (...args: unknown[]) => mockKbFindFirst(...args),
    },
  },
  getUserChannelBinding: (...args: unknown[]) => mockGetBinding(...args),
  upsertUserChannelBinding: (...args: unknown[]) => mockUpsertBinding(...args),
  countWeeklyChannelIngestDocs: (...args: unknown[]) => mockCountWeekly(...args),
}));

vi.mock('../../_lib/feishu-client', () => ({
  verifyFeishuAppCredentials: (...args: unknown[]) => mockVerifyFeishu(...args),
}));

vi.mock('../../_lib/binding-sync', () => ({
  publishFeishuBindingEvent: (...args: unknown[]) => mockPublishSync(...args),
}));

import { POST } from './route';

describe('POST /api/channels/feishu/manual', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.WEBHOOK_SECRET_KEY = TEST_SECRET_KEY;
    mockGetCurrentUser.mockResolvedValue({ id: 'user_m1', role: 'user', status: 'active' });
    mockGetBinding.mockResolvedValue(null);
    mockCountWeekly.mockResolvedValue(0);
    mockPublishSync.mockResolvedValue(undefined);
  });

  it('校验参数、权限与个人版 21001 拦截，并支持首次接入、重授权与待审批状态入库', async () => {
    // 1. 未登录返回 401
    mockGetCurrentUser.mockRejectedValueOnce(new AuthError('请先登录', 'UNAUTHORIZED'));
    const res401 = await POST(
      new NextRequest('http://localhost:3030/api/channels/feishu/manual', {
        method: 'POST',
        body: '{}',
      })
    );
    expect(res401.status).toBe(401);

    // 2. 非法 JSON 与缺失参数返回 400
    const badJson = await POST(
      new NextRequest('http://localhost:3030/api/channels/feishu/manual', {
        method: 'POST',
        body: 'invalid',
      })
    );
    expect(badJson.status).toBe(400);

    const missingField = await POST(
      new NextRequest('http://localhost:3030/api/channels/feishu/manual', {
        method: 'POST',
        body: JSON.stringify({ appId: '', appSecret: '' }),
      })
    );
    expect(missingField.status).toBe(400);

    // 3. 指定他人或不存在默认知识库返回 404
    mockKbFindFirst.mockResolvedValueOnce(null);
    const badKb = await POST(
      new NextRequest('http://localhost:3030/api/channels/feishu/manual', {
        method: 'POST',
        body: JSON.stringify({ appId: 'cli_a', appSecret: 'sec_a', defaultKbId: 'kb_other' }),
      })
    );
    expect(badKb.status).toBe(404);

    // 4. 个人版 21001 硬拦截
    mockVerifyFeishu.mockResolvedValueOnce({
      ok: false,
      code: 21001,
      pendingApproval: false,
      error: FEISHU_PERSONAL_TENANT_ERROR_MESSAGE,
    });
    const res21001 = await POST(
      new NextRequest('http://localhost:3030/api/channels/feishu/manual', {
        method: 'POST',
        body: JSON.stringify({ appId: 'cli_p', appSecret: 'sec_p' }),
      })
    );
    expect(res21001.status).toBe(400);
    expect(mockUpsertBinding).not.toHaveBeenCalled();

    // 5. 待审批状态落库 pending_approval（不标 isNewBinding）
    mockVerifyFeishu.mockResolvedValueOnce({
      ok: false,
      code: 99991672,
      pendingApproval: true,
      error: '等待管理员审批',
    });
    mockUpsertBinding.mockResolvedValueOnce({
      id: 'bind_p',
      userId: 'user_m1',
      channelType: 'feishu',
      externalUserId: null,
      tenantBrand: 'feishu',
      appId: 'cli_pending_1234',
      encryptedAppSecret: 'enc',
      status: 'pending_approval',
      disconnectReason: '等待管理员审批',
      defaultKbId: null,
      p2pPlainTextBubble: false,
      lastSyncAt: new Date(),
    });
    const resPending = await POST(
      new NextRequest('http://localhost:3030/api/channels/feishu/manual', {
        method: 'POST',
        body: JSON.stringify({ appId: 'cli_pending_1234', appSecret: 'sec_pend' }),
      })
    );
    const pendingJson = await resPending.json();
    expect(resPending.status).toBe(200);
    expect(pendingJson.message).toContain('等待企业管理员审批放行');
    expect(pendingJson.data.feishu.status).toBe('pending_approval');
    expect(mockPublishSync.mock.calls[0]?.[0]).not.toHaveProperty('isNewBinding');

    // 6. 新绑定接入成功标 isNewBinding: true，已有绑定重授权不标 isNewBinding
    mockKbFindFirst.mockResolvedValueOnce({ id: 'kb_own' });
    mockGetBinding.mockResolvedValueOnce(null);
    mockVerifyFeishu.mockResolvedValueOnce({ ok: true, tenantAccessToken: 'tk1' });
    mockUpsertBinding.mockResolvedValueOnce({
      id: 'bind_ok1',
      userId: 'user_m1',
      channelType: 'feishu',
      externalUserId: 'ou_1',
      tenantBrand: 'feishu',
      appId: 'cli_ok_12345678',
      encryptedAppSecret: 'enc',
      status: 'connected',
      disconnectReason: null,
      defaultKbId: 'kb_own',
      p2pPlainTextBubble: false,
      lastSyncAt: new Date(),
    });
    const resOkNew = await POST(
      new NextRequest('http://localhost:3030/api/channels/feishu/manual', {
        method: 'POST',
        body: JSON.stringify({
          appId: 'cli_ok_12345678',
          appSecret: 'sec_ok',
          externalUserId: 'ou_1',
          defaultKbId: 'kb_own',
        }),
      })
    );
    expect(resOkNew.status).toBe(200);
    const okNewJson = await resOkNew.json();
    expect(okNewJson.message).toBe('飞书自建应用接入成功');
    expect(mockPublishSync).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: 'upsert', isNewBinding: true })
    );

    mockGetBinding.mockResolvedValueOnce({ id: 'bind_ok1' });
    mockVerifyFeishu.mockResolvedValueOnce({ ok: true, tenantAccessToken: 'tk2' });
    mockUpsertBinding.mockResolvedValueOnce({
      id: 'bind_ok1',
      userId: 'user_m1',
      channelType: 'feishu',
      externalUserId: 'ou_1',
      tenantBrand: 'feishu',
      appId: 'cli_ok_12345678',
      encryptedAppSecret: 'enc',
      status: 'connected',
      disconnectReason: null,
      defaultKbId: null,
      p2pPlainTextBubble: false,
      lastSyncAt: new Date(),
    });
    const resReauth = await POST(
      new NextRequest('http://localhost:3030/api/channels/feishu/manual', {
        method: 'POST',
        body: JSON.stringify({ appId: 'cli_ok_12345678', appSecret: 'sec_ok' }),
      })
    );
    expect(resReauth.status).toBe(200);
    expect(mockPublishSync.mock.calls.at(-1)?.[0]).not.toHaveProperty('isNewBinding');
  });
});
