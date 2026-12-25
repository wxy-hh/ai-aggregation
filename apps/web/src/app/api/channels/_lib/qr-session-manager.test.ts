import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGetBinding, mockUpsertBinding, mockCountWeekly, mockPublishSync, mockEncryptSecret } =
  vi.hoisted(() => ({
    mockGetBinding: vi.fn(),
    mockUpsertBinding: vi.fn(),
    mockCountWeekly: vi.fn(),
    mockPublishSync: vi.fn(),
    mockEncryptSecret: vi.fn<(plain: string) => string>(() => 'enc-secret'),
  }));

vi.mock('@repo/db', () => ({
  getUserChannelBinding: (...args: unknown[]) => mockGetBinding(...args),
  upsertUserChannelBinding: (...args: unknown[]) => mockUpsertBinding(...args),
  countWeeklyChannelIngestDocs: (...args: unknown[]) => mockCountWeekly(...args),
}));

vi.mock('@repo/shared/server', () => ({
  encryptChannelSecret: (plain: string) => mockEncryptSecret(plain),
}));

vi.mock('./binding-sync', () => ({
  publishFeishuBindingEvent: (...args: unknown[]) => mockPublishSync(...args),
}));

import { getFeishuQrSession, startFeishuQrSession } from './qr-session-manager';

describe('飞书扫码会话管理器 qr-session-manager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetBinding.mockResolvedValue(null);
    mockCountWeekly.mockResolvedValue(2);
    mockPublishSync.mockResolvedValue(undefined);
    mockUpsertBinding.mockImplementation(async (input: Record<string, unknown>) => ({
      id: 'bind-qr-1',
      userId: input.userId,
      channelType: 'feishu',
      externalUserId: input.externalUserId,
      tenantBrand: input.tenantBrand,
      appId: input.appId,
      encryptedAppSecret: input.encryptedAppSecret,
      status: (input.status as string | undefined) ?? 'connected',
      disconnectReason: (input.disconnectReason as string | null | undefined) ?? null,
      defaultKbId: null,
      p2pPlainTextBubble: true,
      lastSyncAt: new Date('2026-12-16T08:00:00Z'),
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('生成扫码二维码后按 userId 隔离轮询，并在授权成功后完成校验入库与事件广播', async () => {
    let resolveRegister!: (val: {
      client_id: string;
      client_secret: string;
      user_info?: { open_id?: string; tenant_brand?: string };
    }) => void;

    const registerAppFn = vi.fn((opts: {
      onQRCodeReady?: (info: { url: string; expireIn: number }) => void;
      onStatusChange?: (status: { status: string }) => void;
    }) => {
      setTimeout(() => {
        opts.onQRCodeReady?.({ url: 'https://open.feishu.cn/qr/demo', expireIn: 120 });
        opts.onStatusChange?.({ status: 'slow_down' });
      }, 0);
      return new Promise<{
        client_id: string;
        client_secret: string;
        user_info?: { open_id?: string; tenant_brand?: string };
      }>((resolve) => {
        resolveRegister = resolve;
      });
    });

    const verifyFn = vi.fn().mockResolvedValue({ ok: true, tenantAccessToken: 'tk' });

    const created = await startFeishuQrSession('user-qr-1', {
      registerAppFn: registerAppFn as never,
      verifyCredentialsFn: verifyFn as never,
    });

    expect(registerAppFn).toHaveBeenCalledWith(
      expect.objectContaining({
        createOnly: false,
        addons: expect.objectContaining({
          preset: true,
          events: expect.objectContaining({
            items: expect.objectContaining({
              tenant: expect.arrayContaining([
                'im.message.receive_v1',
                'im.chat.access_event.bot_p2p_chat_entered_v1',
              ]),
            }),
          }),
          callbacks: expect.objectContaining({
            items: expect.arrayContaining(['card.action.trigger']),
          }),
        }),
      })
    );
    expect(created.qrUrl).toBe('https://open.feishu.cn/qr/demo');
    expect(created.pairCode).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(created.expireInSeconds).toBe(120);

    // 跨用户轮询返回 null
    expect(getFeishuQrSession(created.sessionId, 'user-other')).toBeNull();

    // 本人轮询处于 scanned_waiting 状态
    const waiting = getFeishuQrSession(created.sessionId, 'user-qr-1');
    expect(waiting?.status).toBe('scanned_waiting');

    // 完成扫码授权
    resolveRegister({
      client_id: 'cli_a1b2c3d4e5f67890',
      client_secret: 'sec_qr_app',
      user_info: { open_id: 'ou_qr_owner', tenant_brand: 'lark' },
    });

    await vi.waitFor(() => {
      const done = getFeishuQrSession(created.sessionId, 'user-qr-1');
      expect(done?.status).toBe('connected');
      expect(done?.binding?.appIdMasked).toBe('cli_a1****7890');
      expect(done?.binding?.weeklyIngestCount).toBe(2);
    });
    expect(mockPublishSync).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'upsert', userId: 'user-qr-1', isNewBinding: true })
    );
  });

  it('校验返回 pendingApproval 时落库 pending_approval 并同步通知 Worker', async () => {
    const pendingRegister = vi.fn((opts: {
      onQRCodeReady?: (info: { url: string; expireIn: number }) => void;
    }) => {
      setTimeout(() => opts.onQRCodeReady?.({ url: 'https://qr/pend', expireIn: 300 }), 0);
      return Promise.resolve({
        client_id: 'cli_pend_123456',
        client_secret: 'sec_pend',
        user_info: { open_id: 'ou_pend', tenant_brand: 'feishu' },
      });
    });

    const created = await startFeishuQrSession('user-qr-pend', {
      registerAppFn: pendingRegister as never,
      verifyCredentialsFn: vi.fn().mockResolvedValue({
        ok: false,
        code: 99991672,
        pendingApproval: true,
        error: '应用正在等待企业管理员审批放行',
      }) as never,
    });

    await vi.waitFor(() => {
      const res = getFeishuQrSession(created.sessionId, 'user-qr-pend');
      expect(res?.status).toBe('pending_approval');
      expect(res?.binding?.status).toBe('pending_approval');
    });
    expect(mockUpsertBinding).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'pending_approval', userId: 'user-qr-pend' })
    );
    expect(mockPublishSync.mock.calls[0]?.[0]).not.toHaveProperty('isNewBinding');

    // 已有旧绑定重新扫码授权时，不标记 isNewBinding
    mockPublishSync.mockClear();
    mockGetBinding.mockResolvedValueOnce({ id: 'bind-old', appId: 'cli_old_123' });
    const reauthRegister = vi.fn((opts: {
      onQRCodeReady?: (info: { url: string; expireIn: number }) => void;
    }) => {
      setTimeout(() => opts.onQRCodeReady?.({ url: 'https://qr/reauth', expireIn: 300 }), 0);
      return Promise.resolve({
        client_id: 'cli_old_123',
        client_secret: 'sec_new',
        user_info: { open_id: 'ou_reauth', tenant_brand: 'feishu' },
      });
    });
    const reauthCreated = await startFeishuQrSession('user-qr-reauth', {
      registerAppFn: reauthRegister as never,
      verifyCredentialsFn: vi.fn().mockResolvedValue({ ok: true, tenantAccessToken: 'tk' }) as never,
    });
    await vi.waitFor(() => {
      expect(getFeishuQrSession(reauthCreated.sessionId, 'user-qr-reauth')?.status).toBe(
        'connected'
      );
    });
    expect(mockPublishSync.mock.calls[0]?.[0]).not.toHaveProperty('isNewBinding');
  });

  it('校验拦截个人版租户或注册前置失败时正确转入 failed 状态或 reject', async () => {
    const failingRegister = vi.fn(() => Promise.reject(new Error('网络不可达')));
    await expect(
      startFeishuQrSession('user-qr-err', {
        registerAppFn: failingRegister as never,
      })
    ).rejects.toThrow('生成飞书授权二维码失败');

    const blockedRegister = vi.fn((opts: {
      onQRCodeReady?: (info: { url: string; expireIn: number }) => void;
    }) => {
      setTimeout(() => opts.onQRCodeReady?.({ url: 'https://qr', expireIn: 0 }), 0);
      return Promise.resolve({ client_id: 'cli_bad', client_secret: 'sec_bad' });
    });

    const created = await startFeishuQrSession('user-qr-2', {
      registerAppFn: blockedRegister as never,
      verifyCredentialsFn: vi.fn().mockResolvedValue({
        ok: false,
        code: 21001,
        error: '个人版租户受限 21001',
      }) as never,
    });

    expect(created.expireInSeconds).toBe(600);
    await vi.waitFor(() => {
      const failed = getFeishuQrSession(created.sessionId, 'user-qr-2');
      expect(failed?.status).toBe('failed');
      expect(failed?.errorMessage).toContain('21001');
    });
  });

  it('超时到期后将扫码会话置为 expired，并在同一用户重新发起扫码时中止旧会话', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T08:00:00Z'));
    const abortSignals: AbortSignal[] = [];
    const registerAppFn = vi.fn((opts: {
      signal?: AbortSignal;
      onQRCodeReady?: (info: { url: string; expireIn: number }) => void;
    }) => {
      if (opts.signal) abortSignals.push(opts.signal);
      queueMicrotask(() => opts.onQRCodeReady?.({ url: 'https://qr/exp', expireIn: 10 }));
      return new Promise<never>(() => {});
    });

    const otherUser = await startFeishuQrSession('user-qr-other', {
      registerAppFn: registerAppFn as never,
    });
    const first = await startFeishuQrSession('user-qr-exp', {
      registerAppFn: registerAppFn as never,
    });
    const second = await startFeishuQrSession('user-qr-exp', {
      registerAppFn: registerAppFn as never,
    });

    // 同用户重建会话只中止自己旧会话，绝不误中止其他用户的活跃会话
    expect(abortSignals[0]?.aborted).toBe(false);
    expect(abortSignals[1]?.aborted).toBe(true);
    expect(getFeishuQrSession(first.sessionId, 'user-qr-exp')?.status).toBe('expired');
    expect(getFeishuQrSession(otherUser.sessionId, 'user-qr-other')?.status).toBe('ready');

    // 刚好经过 10s+15m 边界（910_000ms）：未严格大于保留期限前不提前剔除；再 +1ms 后发起新会话清理过期记录
    vi.advanceTimersByTime(910_000);
    await startFeishuQrSession('user-qr-cleaner-1', {
      registerAppFn: registerAppFn as never,
    });
    expect(getFeishuQrSession(second.sessionId, 'user-qr-exp')).not.toBeNull();

    vi.advanceTimersByTime(1);
    await startFeishuQrSession('user-qr-cleaner-2', {
      registerAppFn: registerAppFn as never,
    });
    expect(getFeishuQrSession(second.sessionId, 'user-qr-exp')).toBeNull();
  });
});
describe('官方连接器文档权限附加扫码', () => {
  it('传入 includeDocsScopes 时预置权限包含文档权限；默认不传时保持原有权限不变', async () => {
    const captured: Array<{ addons?: { scopes?: { tenant?: string[] } }; appId?: string; createOnly?: boolean }> = [];
    const registerAppFn = vi.fn((opts: (typeof captured)[number] & {
      onQRCodeReady?: (info: { url: string; expireIn: number }) => void;
      signal?: AbortSignal;
    }) => {
      captured.push(opts);
      setTimeout(() => opts.onQRCodeReady?.({ url: 'https://open.feishu.cn/qr/doc-scopes', expireIn: 120 }), 0);
      return new Promise(() => {});
    });
    const verifyCredentialsFn = vi.fn(async () => ({ ok: true as const, tenantAccessToken: 't' }));

    await startFeishuQrSession('user-docs-scopes', { registerAppFn: registerAppFn as never, verifyCredentialsFn });
    await startFeishuQrSession('user-docs-default', {
      registerAppFn: registerAppFn as never,
      verifyCredentialsFn,
      includeDocsScopes: true,
    });

    expect(captured).toHaveLength(2);
    const baseScopes = captured[0].addons?.scopes?.tenant ?? [];
    const docScopes = captured[1].addons?.scopes?.tenant ?? [];
    expect(baseScopes).not.toContain('drive:drive');
    for (const scope of ['drive:drive', 'docs:document.content:read', 'wiki:node:read']) {
      expect(docScopes).toContain(scope);
    }
  });

  it('显式传空 options 对象时默认不附加文档权限', async () => {
    const captured: Array<{ addons?: { scopes?: { tenant?: string[] } } }> = [];
    const registerAppFn = vi.fn((opts: (typeof captured)[number] & {
      onQRCodeReady?: (info: { url: string; expireIn: number }) => void;
    }) => {
      captured.push(opts);
      setTimeout(() => opts.onQRCodeReady?.({ url: 'https://open.feishu.cn/qr/empty', expireIn: 120 }), 0);
      return new Promise(() => {});
    });
    await startFeishuQrSession('user-empty-opts', {
      registerAppFn: registerAppFn as never,
      verifyCredentialsFn: vi.fn(async () => ({ ok: true as const, tenantAccessToken: 't' })),
      includeDocsScopes: undefined,
    });
    expect(captured[0]?.addons?.scopes?.tenant ?? []).not.toContain('drive:drive');
  });
});
