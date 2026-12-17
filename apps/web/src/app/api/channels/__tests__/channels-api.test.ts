import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { randomBytes } from 'node:crypto';
import { FEISHU_PERSONAL_TENANT_ERROR_MESSAGE } from '@repo/shared';

const TEST_SECRET_KEY = randomBytes(32).toString('hex');

const mockGetCurrentUser = vi.fn();
const mockGetUserChannelBinding = vi.fn();
const mockUpsertUserChannelBinding = vi.fn();
const mockUpdateUserChannelBindingConfig = vi.fn();
const mockDeleteUserChannelBinding = vi.fn();
const mockCountWeeklyChannelIngestDocs = vi.fn();
const mockKbFindMany = vi.fn();
const mockKbFindFirst = vi.fn();
const mockVerifyFeishu = vi.fn();
const mockSendFeishuCard = vi.fn();
const mockPublishSync = vi.fn();
const mockReadHealth = vi.fn();
const mockStartQrSession = vi.fn();
const mockGetQrSession = vi.fn();

vi.mock('@/lib/auth/get-current-user', () => ({
  getCurrentUser: (...args: unknown[]) => mockGetCurrentUser(...args),
}));

vi.mock('@repo/db', () => ({
  prisma: {
    knowledgeBase: {
      findMany: (...args: unknown[]) => mockKbFindMany(...args),
      findFirst: (...args: unknown[]) => mockKbFindFirst(...args),
    },
  },
  getUserChannelBinding: (...args: unknown[]) => mockGetUserChannelBinding(...args),
  upsertUserChannelBinding: (...args: unknown[]) => mockUpsertUserChannelBinding(...args),
  updateUserChannelBindingConfig: (...args: unknown[]) => mockUpdateUserChannelBindingConfig(...args),
  deleteUserChannelBinding: (...args: unknown[]) => mockDeleteUserChannelBinding(...args),
  countWeeklyChannelIngestDocs: (...args: unknown[]) => mockCountWeeklyChannelIngestDocs(...args),
}));

vi.mock('../_lib/feishu-client', () => ({
  verifyFeishuAppCredentials: (...args: unknown[]) => mockVerifyFeishu(...args),
  sendFeishuCardMessage: (...args: unknown[]) => mockSendFeishuCard(...args),
  buildFeishuTestCard: () => ({ schema: '2.0', config: { update_multi: true } }),
}));

vi.mock('../_lib/binding-sync', () => ({
  publishFeishuBindingEvent: (...args: unknown[]) => mockPublishSync(...args),
  readFeishuBindingHealth: (...args: unknown[]) => mockReadHealth(...args),
}));

vi.mock('../_lib/qr-session-manager', () => ({
  startFeishuQrSession: (...args: unknown[]) => mockStartQrSession(...args),
  getFeishuQrSession: (...args: unknown[]) => mockGetQrSession(...args),
}));

import { GET as getChannels } from '../route';
import { DELETE as deleteFeishu, PATCH as patchFeishu } from '../feishu/route';
import { POST as postManual } from '../feishu/manual/route';
import { POST as postTest } from '../feishu/test/route';
import { POST as postQrSession } from '../feishu/qr-session/route';
import { GET as getQrSession } from '../feishu/qr-session/[sessionId]/route';
import { POST as postFeishuPush } from '../feishu/push/route';
import { AuthError } from '@/lib/auth/errors';

describe('/api/channels 接口契约与权限守卫', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.WEBHOOK_SECRET_KEY = TEST_SECRET_KEY;
    mockGetCurrentUser.mockResolvedValue({ id: 'user_1', role: 'user', status: 'active' });
    mockKbFindMany.mockResolvedValue([
      { id: 'kb_1', name: '产品定位库', _count: { documents: 4 } },
    ]);
    mockCountWeeklyChannelIngestDocs.mockResolvedValue(3);
    mockReadHealth.mockResolvedValue({ online: true, updatedAt: Date.now() });
    mockPublishSync.mockResolvedValue(undefined);
    mockGetUserChannelBinding.mockResolvedValue(null);
  });

  it('未登录返回 401', async () => {
    mockGetCurrentUser.mockRejectedValueOnce(new AuthError('请先登录', 'UNAUTHORIZED'));
    const res = await getChannels(new NextRequest('http://localhost:3030/api/channels'));
    expect(res.status).toBe(401);
  });

  it('GET /api/channels 推导已连接状态并对 App ID 脱敏、绝不返回 Secret', async () => {
    mockGetUserChannelBinding.mockResolvedValueOnce({
      id: 'bind_1',
      userId: 'user_1',
      channelType: 'feishu',
      externalUserId: 'ou_123',
      tenantBrand: 'feishu',
      appId: 'cli_a1b2c3d4e5f67890',
      encryptedAppSecret: 'super-secret-ciphertext',
      status: 'connected',
      disconnectReason: null,
      defaultKbId: 'kb_1',
      p2pPlainTextBubble: true,
      lastSyncAt: new Date('2026-12-16T01:00:00Z'),
    });

    const res = await getChannels(new NextRequest('http://localhost:3030/api/channels'));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.data.feishu.status).toBe('connected');
    expect(json.data.feishu.connectionOnline).toBe(true);
    expect(json.data.feishu.appIdMasked).toBe('cli_a1****7890');
    expect(json.data.feishu.weeklyIngestCount).toBe(3);
    expect(JSON.stringify(json)).not.toContain('super-secret-ciphertext');
    expect(JSON.stringify(json)).not.toContain('cli_a1b2c3d4e5f67890');
  });

  it('POST /api/channels/feishu/manual 拦截个人版租户 21001 并拒绝入库', async () => {
    mockVerifyFeishu.mockResolvedValueOnce({
      ok: false,
      code: 21001,
      error: FEISHU_PERSONAL_TENANT_ERROR_MESSAGE,
    });

    const req = new NextRequest('http://localhost:3030/api/channels/feishu/manual', {
      method: 'POST',
      body: JSON.stringify({ appId: 'cli_personal', appSecret: 'sec_123' }),
    });
    const res = await postManual(req);
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json.error).toContain('21001');
    expect(mockUpsertUserChannelBinding).not.toHaveBeenCalled();
  });

  it('POST /api/channels/feishu/manual 校验通过后加密存库并发布同步事件', async () => {
    mockVerifyFeishu.mockResolvedValueOnce({ ok: true, botName: '我的助手' });
    mockUpsertUserChannelBinding.mockResolvedValueOnce({
      id: 'bind_new',
      userId: 'user_1',
      channelType: 'feishu',
      externalUserId: 'ou_manual',
      tenantBrand: 'feishu',
      appId: 'cli_a1b2c3d4e5f67890',
      encryptedAppSecret: 'encrypted',
      status: 'connected',
      disconnectReason: null,
      defaultKbId: null,
      p2pPlainTextBubble: true,
      lastSyncAt: null,
    });

    const req = new NextRequest('http://localhost:3030/api/channels/feishu/manual', {
      method: 'POST',
      body: JSON.stringify({
        appId: 'cli_a1b2c3d4e5f67890',
        appSecret: 'plain_secret_value',
        externalUserId: 'ou_manual',
      }),
    });
    const res = await postManual(req);
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(mockUpsertUserChannelBinding).toHaveBeenCalledTimes(1);
    const savedArg = mockUpsertUserChannelBinding.mock.calls[0][0];
    expect(savedArg.encryptedAppSecret).not.toBe('plain_secret_value');
    expect(mockPublishSync).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'upsert',
        bindingId: 'bind_new',
        userId: 'user_1',
        isNewBinding: true,
      })
    );
    expect(JSON.stringify(json)).not.toContain('plain_secret_value');
  });

  it('POST /api/channels/feishu/manual 校验返回 pendingApproval 时落库 pending_approval 状态', async () => {
    mockGetUserChannelBinding.mockResolvedValueOnce(null);
    mockVerifyFeishu.mockResolvedValueOnce({
      ok: false,
      code: 99991672,
      pendingApproval: true,
      error: '应用正在等待企业管理员审批放行',
    });
    mockUpsertUserChannelBinding.mockResolvedValueOnce({
      id: 'bind_pend',
      userId: 'user_1',
      channelType: 'feishu',
      externalUserId: 'ou_manual',
      tenantBrand: 'feishu',
      appId: 'cli_a1b2c3d4e5f67890',
      encryptedAppSecret: 'encrypted',
      status: 'pending_approval',
      disconnectReason: '应用正在等待企业管理员审批放行',
      defaultKbId: null,
      p2pPlainTextBubble: false,
      lastSyncAt: new Date(),
    });

    const req = new NextRequest('http://localhost:3030/api/channels/feishu/manual', {
      method: 'POST',
      body: JSON.stringify({
        appId: 'cli_a1b2c3d4e5f67890',
        appSecret: 'plain_secret_value',
      }),
    });
    const res = await postManual(req);
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.data.feishu.status).toBe('pending_approval');
    expect(mockUpsertUserChannelBinding).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'pending_approval' })
    );
  });

  it('PATCH /api/channels/feishu 阻止绑定他人知识库并返回 404，合法时实时更新', async () => {
    mockKbFindFirst.mockResolvedValueOnce(null);
    const badRes = await patchFeishu(
      new NextRequest('http://localhost:3030/api/channels/feishu', {
        method: 'PATCH',
        body: JSON.stringify({ defaultKbId: 'kb_other' }),
      })
    );
    expect(badRes.status).toBe(404);

    mockKbFindFirst.mockResolvedValueOnce({ id: 'kb_1' });
    mockUpdateUserChannelBindingConfig.mockResolvedValueOnce({
      id: 'bind_1',
      userId: 'user_1',
      channelType: 'feishu',
      externalUserId: 'ou_123',
      tenantBrand: 'feishu',
      appId: 'cli_a1b2c3d4e5f67890',
      encryptedAppSecret: 'enc',
      status: 'connected',
      disconnectReason: null,
      defaultKbId: 'kb_1',
      p2pPlainTextBubble: false,
      lastSyncAt: null,
    });

    const okRes = await patchFeishu(
      new NextRequest('http://localhost:3030/api/channels/feishu', {
        method: 'PATCH',
        body: JSON.stringify({ defaultKbId: 'kb_1', p2pPlainTextBubble: false }),
      })
    );
    expect(okRes.status).toBe(200);
  });

  it('POST /api/channels/feishu/test 解密凭据发送测试卡片并更新同步时间', async () => {
    const { encryptChannelSecret } = await import('@repo/shared/server');
    mockGetUserChannelBinding.mockResolvedValueOnce({
      id: 'bind_1',
      userId: 'user_1',
      channelType: 'feishu',
      externalUserId: 'ou_123',
      appId: 'cli_123',
      encryptedAppSecret: encryptChannelSecret('real_sec', TEST_SECRET_KEY),
      status: 'connected',
    });
    mockSendFeishuCard.mockResolvedValueOnce({ ok: true, messageId: 'om_test_1' });

    const res = await postTest(new NextRequest('http://localhost:3030/api/channels/feishu/test', { method: 'POST' }));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.data.messageId).toBe('om_test_1');
    expect(mockSendFeishuCard).toHaveBeenCalledWith(
      expect.objectContaining({
        appId: 'cli_123',
        appSecret: 'real_sec',
        receiveId: 'ou_123',
        receiveIdType: 'open_id',
      })
    );
    expect(mockUpdateUserChannelBindingConfig).toHaveBeenCalled();
  });

  it('DELETE /api/channels/feishu 删除绑定并通知 Worker 断连', async () => {
    mockGetUserChannelBinding.mockResolvedValueOnce({ id: 'bind_1', userId: 'user_1' });
    mockDeleteUserChannelBinding.mockResolvedValueOnce(true);

    const res = await deleteFeishu(new NextRequest('http://localhost:3030/api/channels/feishu', { method: 'DELETE' }));
    expect(res.status).toBe(200);
    expect(mockPublishSync).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'delete', bindingId: 'bind_1', userId: 'user_1' })
    );
  });

  it('扫码会话创建与跨用户轮询越权返回 404', async () => {
    mockStartQrSession.mockResolvedValueOnce({
      sessionId: 'qr_1',
      qrUrl: 'https://open.feishu.cn/qr/1',
      pairCode: 'AB12-CD34',
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      expireInSeconds: 600,
    });
    const createRes = await postQrSession(
      new NextRequest('http://localhost:3030/api/channels/feishu/qr-session', { method: 'POST' })
    );
    expect(createRes.status).toBe(200);

    mockGetQrSession.mockReturnValueOnce(null);
    const pollRes = await getQrSession(
      new NextRequest('http://localhost:3030/api/channels/feishu/qr-session/qr_other'),
      { params: Promise.resolve({ sessionId: 'qr_other' }) }
    );
    expect(pollRes.status).toBe(404);
  });
});

describe('verifyFeishuAppCredentials 与 sendFeishuCardMessage 真实行为', () => {
  it('命中个人版租户 21001 时显式拦截并返回中文指引', async () => {
    const actual = await vi.importActual<typeof import('../_lib/feishu-client')>('../_lib/feishu-client');
    const mockFetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 21001, msg: 'personal tenant blocked' }), { status: 200 })
    );

    const res = await actual.verifyFeishuAppCredentials(
      { appId: 'cli_personal', appSecret: 'sec_1' },
      { fetchFn: mockFetch as unknown as typeof fetch }
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe(21001);
      expect(res.error).toContain('21001');
    }
  });

  it('校验 tenant_access_token 与 bot/v3/info 成功后发送 JSON 2.0 卡片', async () => {
    const actual = await vi.importActual<typeof import('../_lib/feishu-client')>('../_lib/feishu-client');
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 0, tenant_access_token: 't_ok' }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 0, bot: { app_name: '工作流机器人' } }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 0, data: { message_id: 'om_999' } }), { status: 200 })
      );

    const sendRes = await actual.sendFeishuCardMessage(
      {
        appId: 'cli_ent',
        appSecret: 'sec_ent',
        receiveId: 'ou_1',
        receiveIdType: 'open_id',
        card: actual.buildFeishuTestCard('12-16 09:40'),
      },
      { fetchFn: mockFetch as unknown as typeof fetch }
    );

    expect(sendRes).toEqual({ ok: true, messageId: 'om_999' });
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it('覆盖 token 失败缺 msg、bot/v3/info 个人租户与失败、发送失败、网络异常与 push 路由分支', async () => {
    const actual = await vi.importActual<typeof import('../_lib/feishu-client')>('../_lib/feishu-client');

    // token 非 200 且无 msg 兜底
    const tokenFailFetch = vi.fn().mockResolvedValueOnce(
      new Response('not-json', { status: 403 })
    );
    const r1 = await actual.verifyFeishuAppCredentials(
      { appId: 'c1', appSecret: 's1' },
      { fetchFn: tokenFailFetch as unknown as typeof fetch }
    );
    expect(r1).toMatchObject({ ok: false, code: 403 });
    expect(r1.ok === false && r1.error).toContain('App ID');

    // token 200 但缺 tenant_access_token；非 200 但 code=0 保留 code=0
    const tokenMissingVal = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 0 }), { status: 200 })
    );
    const rMissing = await actual.verifyFeishuAppCredentials(
      { appId: 'c1', appSecret: 's1' },
      { fetchFn: tokenMissingVal as unknown as typeof fetch }
    );
    expect(rMissing.ok).toBe(false);

    const tokenHttpErrCode0 = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 0, tenant_access_token: 't' }), { status: 400 })
    );
    const rCode0 = await actual.verifyFeishuAppCredentials(
      { appId: 'c1', appSecret: 's1' },
      { fetchFn: tokenHttpErrCode0 as unknown as typeof fetch }
    );
    expect(rCode0).toMatchObject({ ok: false, code: 0 });

    const tokenNonZeroOk = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({ code: 10003, msg: 'invalid secret', tenant_access_token: 'bad' }),
        { status: 200 }
      )
    );
    const rNonZero = await actual.verifyFeishuAppCredentials(
      { appId: 'c1', appSecret: 's1' },
      { fetchFn: tokenNonZeroOk as unknown as typeof fetch }
    );
    expect(rNonZero).toMatchObject({ ok: false, code: 10003 });

    // bot 200 但 code !== 0；bot 非 200 但 code=0
    const botCodeFail = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, tenant_access_token: 't1' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 99, msg: '无机器人能力' }), { status: 200 }));
    const rBotCode = await actual.verifyFeishuAppCredentials(
      { appId: 'c1', appSecret: 's1' },
      { fetchFn: botCodeFail as unknown as typeof fetch }
    );
    expect(rBotCode).toMatchObject({ ok: false, code: 99 });

    const botHttpErr = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, tenant_access_token: 't1' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, bot: {} }), { status: 502 }));
    const rBotHttp = await actual.verifyFeishuAppCredentials(
      { appId: 'c1', appSecret: 's1' },
      { fetchFn: botHttpErr as unknown as typeof fetch }
    );
    expect(rBotHttp).toMatchObject({ ok: false, code: 0 });

    // bot 命中 21001 & bot 缺能力失败
    const bot21001Fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, tenant_access_token: 't1' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 21001 })));
    const r2 = await actual.verifyFeishuAppCredentials(
      { appId: 'c1', appSecret: 's1' },
      { fetchFn: bot21001Fetch as unknown as typeof fetch }
    );
    expect(r2).toMatchObject({ ok: false, code: 21001 });

    const botErrFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, tenant_access_token: 't1' })))
      .mockResolvedValueOnce(new Response('not-json', { status: 500 }));
    const r3 = await actual.verifyFeishuAppCredentials(
      { appId: 'c1', appSecret: 's1' },
      { fetchFn: botErrFetch as unknown as typeof fetch }
    );
    expect(r3).toMatchObject({ ok: false, code: 500 });
    expect(r3.ok === false && r3.error).toContain('机器人能力');

    // 网络 throw catch
    const netErrFetch = vi.fn().mockRejectedValueOnce(new Error('ETIMEDOUT'));
    const r4 = await actual.verifyFeishuAppCredentials(
      { appId: 'c1', appSecret: 's1' },
      { fetchFn: netErrFetch as unknown as typeof fetch }
    );
    expect(r4).toMatchObject({ ok: false, code: -1 });
    expect(r4.ok === false && r4.error).toContain('ETIMEDOUT');

    // sendFeishuCardMessage 命中 21001 / 权限报错 / 网络抛错 / 前置 auth 失败
    const send21001 = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, tenant_access_token: 't1' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, bot: {} })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 21001 })));
    const s1 = await actual.sendFeishuCardMessage(
      { appId: 'c1', appSecret: 's1', receiveId: 'ou_1', receiveIdType: 'open_id', card: {} },
      { fetchFn: send21001 as unknown as typeof fetch }
    );
    expect(s1).toMatchObject({ ok: false, code: 21001 });

    const sendErr = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, tenant_access_token: 't1' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, bot: {} })))
      .mockResolvedValueOnce(new Response('bad', { status: 403 }));
    const s2 = await actual.sendFeishuCardMessage(
      { appId: 'c1', appSecret: 's1', receiveId: 'ou_1', receiveIdType: 'open_id', card: {} },
      { fetchFn: sendErr as unknown as typeof fetch }
    );
    expect(s2).toMatchObject({ ok: false, code: 403 });
    expect(s2.ok === false && s2.error).toContain('发送消息权限');

    const sendNetErr = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, tenant_access_token: 't1' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, bot: {} })))
      .mockRejectedValueOnce(new Error('socket closed'));
    const s3 = await actual.sendFeishuCardMessage(
      { appId: 'c1', appSecret: 's1', receiveId: 'ou_1', receiveIdType: 'open_id', card: {} },
      { fetchFn: sendNetErr as unknown as typeof fetch }
    );
    expect(s3).toMatchObject({ ok: false, code: -1 });
    expect(s3.ok === false && s3.error).toContain('socket closed');

    // POST /api/channels/feishu/push 鉴权 401、参数校验 400、未绑定返回 400
    mockGetCurrentUser.mockRejectedValueOnce(new AuthError('未登录', 'UNAUTHORIZED'));
    const push401 = await postFeishuPush(
      new NextRequest('http://localhost:3030/api/channels/feishu/push', { method: 'POST', body: '{}' })
    );
    expect(push401.status).toBe(401);

    const push400 = await postFeishuPush(
      new NextRequest('http://localhost:3030/api/channels/feishu/push', {
        method: 'POST',
        body: JSON.stringify({ content: '   ' }),
      })
    );
    expect(push400.status).toBe(400);

    mockGetUserChannelBinding.mockResolvedValueOnce(null);
    const pushUnbound = await postFeishuPush(
      new NextRequest('http://localhost:3030/api/channels/feishu/push', {
        method: 'POST',
        body: JSON.stringify({ content: '推回内容正文' }),
      })
    );
    expect(pushUnbound.status).toBe(400);
    const unboundJson = await pushUnbound.json();
    expect(unboundJson.code).toBe('FEISHU_NOT_BOUND');
  });
});
