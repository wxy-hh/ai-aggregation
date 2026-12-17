import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockGetBinding,
  mockUpdateConfig,
  mockCountWeekly,
  mockKbFindMany,
  mockReadHealth,
  mockPublishSync,
  mockVerifyCredentials,
  mockDecryptSecret,
} = vi.hoisted(() => ({
  mockGetBinding: vi.fn(),
  mockUpdateConfig: vi.fn(),
  mockCountWeekly: vi.fn(),
  mockKbFindMany: vi.fn(),
  mockReadHealth: vi.fn(),
  mockPublishSync: vi.fn(),
  mockVerifyCredentials: vi.fn(),
  mockDecryptSecret: vi.fn<(...args: unknown[]) => string>(() => 'plain_secret'),
}));

vi.mock('@repo/db', () => ({
  prisma: {
    knowledgeBase: {
      findMany: (...args: unknown[]) => mockKbFindMany(...args),
    },
  },
  getUserChannelBinding: (...args: unknown[]) => mockGetBinding(...args),
  updateUserChannelBindingConfig: (...args: unknown[]) => mockUpdateConfig(...args),
  countWeeklyChannelIngestDocs: (...args: unknown[]) => mockCountWeekly(...args),
}));

vi.mock('@repo/shared/server', () => ({
  decryptChannelSecret: (...args: unknown[]) => mockDecryptSecret(...args),
}));

vi.mock('./binding-sync', () => ({
  readFeishuBindingHealth: (...args: unknown[]) => mockReadHealth(...args),
  publishFeishuBindingEvent: (...args: unknown[]) => mockPublishSync(...args),
}));

vi.mock('./feishu-client', () => ({
  verifyFeishuAppCredentials: (...args: unknown[]) => mockVerifyCredentials(...args),
}));

import { buildChannelsOverview } from './summary';

function makeBinding(overrides: Record<string, unknown> = {}) {
  return {
    id: 'bind-sum-1',
    userId: 'user-1',
    channelType: 'feishu',
    externalUserId: 'ou_owner',
    tenantBrand: 'feishu',
    appId: 'cli_a1b2c3d4e5f67890',
    encryptedAppSecret: 'enc_secret',
    status: 'pending_approval',
    disconnectReason: '等待管理员审批',
    defaultKbId: null,
    p2pPlainTextBubble: false,
    lastSyncAt: null,
    ...overrides,
  };
}

describe('summary 渠道概览与待审批自动探测转正', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCountWeekly.mockResolvedValue(0);
    mockKbFindMany.mockResolvedValue([]);
    mockReadHealth.mockResolvedValue(null);
    mockPublishSync.mockResolvedValue(undefined);
  });

  it('pending_approval 绑定探测到审批通过后自动转正为 connected 并发布同步事件', async () => {
    mockGetBinding.mockResolvedValue(makeBinding({ status: 'pending_approval' }));
    mockVerifyCredentials.mockResolvedValue({ ok: true, tenantAccessToken: 'tk_ok' });
    mockUpdateConfig.mockResolvedValue(
      makeBinding({ status: 'connected', disconnectReason: null })
    );

    const overview = await buildChannelsOverview('user-1');

    expect(mockVerifyCredentials).toHaveBeenCalledWith({
      appId: 'cli_a1b2c3d4e5f67890',
      appSecret: 'plain_secret',
    });
    expect(mockUpdateConfig).toHaveBeenCalledWith(
      'user-1',
      'feishu',
      expect.objectContaining({ status: 'connected', disconnectReason: null })
    );
    expect(mockPublishSync).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'upsert',
        bindingId: 'bind-sum-1',
        userId: 'user-1',
        isNewBinding: true,
      })
    );
    expect(overview.feishu.status).toBe('connected');
  });

  it('pending_approval 仍待审批或探测异常时保持原状；命中 21001 时转为 disconnected', async () => {
    mockGetBinding.mockResolvedValueOnce(makeBinding({ status: 'pending_approval' }));
    mockVerifyCredentials.mockResolvedValueOnce({
      ok: false,
      code: 99991672,
      pendingApproval: true,
      error: '等待审批',
    });
    const stillPending = await buildChannelsOverview('user-1');
    expect(stillPending.feishu.status).toBe('pending_approval');
    expect(mockUpdateConfig).not.toHaveBeenCalled();

    mockGetBinding.mockResolvedValueOnce(makeBinding({ status: 'pending_approval' }));
    mockVerifyCredentials.mockResolvedValueOnce({
      ok: false,
      code: 40001,
      pendingApproval: false,
      error: '临时凭证无效',
    });
    const nonPersonalErr = await buildChannelsOverview('user-1');
    expect(nonPersonalErr.feishu.status).toBe('pending_approval');
    expect(mockUpdateConfig).not.toHaveBeenCalled();

    mockGetBinding.mockResolvedValueOnce(makeBinding({ status: 'pending_approval' }));
    mockVerifyCredentials.mockResolvedValueOnce({
      ok: false,
      code: 21001,
      pendingApproval: false,
      error: '个人版租户受限',
    });
    mockUpdateConfig.mockResolvedValueOnce(
      makeBinding({ status: 'disconnected', disconnectReason: '个人版租户受限' })
    );
    const rejected = await buildChannelsOverview('user-1');
    expect(rejected.feishu.status).toBe('disconnected');

    mockGetBinding.mockResolvedValueOnce(makeBinding({ status: 'pending_approval' }));
    mockDecryptSecret.mockImplementationOnce(() => {
      throw new Error('decrypt err');
    });
    const tolerated = await buildChannelsOverview('user-1');
    expect(tolerated.feishu.status).toBe('pending_approval');
  });

  it('普通 connected 绑定不额外调用飞书凭证探测接口', async () => {
    mockGetBinding.mockResolvedValue(makeBinding({ status: 'connected', disconnectReason: null }));
    mockReadHealth.mockResolvedValue({ online: true, updatedAt: Date.now() });

    const overview = await buildChannelsOverview('user-1');
    expect(overview.feishu.status).toBe('connected');
    expect(overview.feishu.connectionOnline).toBe(true);
    expect(mockVerifyCredentials).not.toHaveBeenCalled();
  });
});
