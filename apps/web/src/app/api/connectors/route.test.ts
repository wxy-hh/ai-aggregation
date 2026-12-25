import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => {
  process.env.AUTH_SECRET = 'test-secret-key-for-connector-route-tests-32c!';
  process.env.WEBHOOK_SECRET_KEY =
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  return {
    userFindUnique: vi.fn(),
    connectorFindUnique: vi.fn(),
    connectorUpsert: vi.fn(),
    connectorUpdateMany: vi.fn(),
    bindingFindUnique: vi.fn(),
    checkRateLimit: vi.fn(),
    queryScopes: vi.fn(),
    decryptChannelSecret: vi.fn(() => 'plain-app-secret'),
  };
});

vi.mock('@repo/db', () => ({
  prisma: {
    user: { findUnique: mocks.userFindUnique },
    userConnector: {
      findUnique: mocks.connectorFindUnique,
      upsert: mocks.connectorUpsert,
      updateMany: mocks.connectorUpdateMany,
    },
    userChannelBinding: { findUnique: mocks.bindingFindUnique },
  },
}));

vi.mock('@repo/redis', () => ({ getRedisClient: () => ({}) }));

vi.mock('@repo/shared/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@repo/shared/server')>();
  return {
    ...actual,
    decryptChannelSecret: mocks.decryptChannelSecret,
    RateLimiter: class {
      check = mocks.checkRateLimit;
    },
  };
});

vi.mock('@/lib/connectors/feishu-docs-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/connectors/feishu-docs-client')>();
  return {
    ...actual,
    createFeishuDocsClient: () => ({ queryFeishuTenantScopes: mocks.queryScopes }),
  };
});

import { GET } from './route';
import { PATCH } from './[provider]/route';
import { applyFeishuDocsConnectorAction } from '@/lib/connectors/connector-service';
import { signAccessToken } from '@/lib/auth/jwt';

function authHeader() {
  return { authorization: `Bearer ${signAccessToken('user_1', 'user')}` };
}

function getReq(query = '') {
  return new NextRequest(`http://localhost/api/connectors${query}`, {
    headers: { ...authHeader(), 'x-real-ip': '127.0.0.1' },
  });
}

function patchReq(body: unknown, provider = 'feishu_docs') {
  return new NextRequest(`http://localhost/api/connectors/${provider}`, {
    method: 'PATCH',
    headers: { ...authHeader(), 'content-type': 'application/json', 'x-real-ip': '127.0.0.1' },
    body: JSON.stringify(body),
  });
}

void applyFeishuDocsConnectorAction;

const connectedBinding = {
  status: 'connected',
  appId: 'cli_real_123',
  encryptedAppSecret: 'encrypted-secret-value',
  externalUserId: 'ou_owner',
};

describe('官方连接器路由 /api/connectors', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.userFindUnique.mockResolvedValue({ id: 'user_1', role: 'user', deletedAt: null });
    mocks.checkRateLimit.mockResolvedValue({ allowed: true, remaining: 29, reset: Date.now() + 60000 });
    mocks.connectorFindUnique.mockResolvedValue(null);
    mocks.bindingFindUnique.mockResolvedValue(connectedBinding);
    mocks.queryScopes.mockResolvedValue({ kind: 'checked', missing: [] });
  });

  it('GET 返回连接器状态、启用工具与绑定状态，绝不包含任何密钥', async () => {
    mocks.connectorFindUnique.mockResolvedValue({ id: 'c1', enabled: true });
    const res = await GET(getReq('?includeEnabledTools=1'));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.connectors[0].status).toBe('enabled');
    expect(json.data.connectors[0].enabled).toBe(true);
    const names = json.data.enabledConnectorTools.map((t: { modelToolName: string }) => t.modelToolName);
    expect(names).toEqual(['feishu_read_doc', 'feishu_create_doc']);
    expect(json.data.connectors[0].tools.map((t: { requiresApproval: boolean }) => t.requiresApproval)).toEqual([false, true]);
    expect(json.data.enabledConnectorTools.map((t: { requiresApproval: boolean }) => t.requiresApproval)).toEqual([false, true]);
    const raw = JSON.stringify(json);
    expect(raw).not.toContain('encrypted-secret-value');
    expect(raw).not.toContain('plain-app-secret');
    expect(raw).not.toContain('encryptedAppSecret');
  });

  it('GET 在连接器停用时 enabledConnectorTools 为空数组', async () => {
    mocks.connectorFindUnique.mockResolvedValue({ id: 'c1', enabled: false });
    const res = await GET(getReq('?includeEnabledTools=1'));
    const json = await res.json();
    expect(json.data.enabledConnectorTools).toEqual([]);
  });

  it('启用前置不满足（缺权限）时 PATCH enable 返回 400 且不写库', async () => {
    mocks.queryScopes.mockResolvedValue({ kind: 'checked', missing: ['drive:drive'] });
    const res = await PATCH(patchReq({ action: 'enable' }), { params: Promise.resolve({ provider: 'feishu_docs' }) });
    expect(res.status).toBe(400);
    expect(mocks.connectorUpsert).not.toHaveBeenCalled();
    const json = await res.json();
    expect(json.details.missingScopes).toEqual(['drive:drive']);
  });

  it('权限齐全时 PATCH enable 写入启用状态并返回 enabled', async () => {
    mocks.connectorUpsert.mockResolvedValue({ enabled: true });
    mocks.connectorFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'c1', enabled: true });
    const res = await PATCH(patchReq({ action: 'enable' }), { params: Promise.resolve({ provider: 'feishu_docs' }) });
    expect(res.status).toBe(200);
    expect(mocks.connectorUpsert).toHaveBeenCalledWith({
      where: { userId_provider: { userId: 'user_1', provider: 'feishu_docs' } },
      create: { userId: 'user_1', provider: 'feishu_docs', enabled: true },
      update: { enabled: true },
    });
    // 启用成功后读回状态不再重复发起远程权限核对（enable 链路只核对 1 次）
    expect(mocks.queryScopes).toHaveBeenCalledTimes(1);
    const json = await res.json();
    expect(json.data.connector.enabled).toBe(true);
  });

  it('权限查询接口不可用时允许启用并在响应中标记 scopeVerified=false', async () => {
    mocks.queryScopes.mockResolvedValue({ kind: 'unavailable' });
    mocks.connectorUpsert.mockResolvedValue({ enabled: true });
    mocks.connectorFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'c1', enabled: true });
    const res = await PATCH(patchReq({ action: 'enable' }), { params: Promise.resolve({ provider: 'feishu_docs' }) });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.connector.enabled).toBe(true);
    expect(json.data.connector.scopeVerified).toBe(false);
  });

  it('PATCH disable 关闭启用状态', async () => {
    mocks.connectorUpsert.mockResolvedValue({ enabled: false });
    mocks.connectorFindUnique.mockResolvedValue({ id: 'c1', enabled: false });
    const res = await PATCH(patchReq({ action: 'disable' }), { params: Promise.resolve({ provider: 'feishu_docs' }) });
    expect(res.status).toBe(200);
    expect(mocks.connectorUpsert).toHaveBeenCalledWith({
      where: { userId_provider: { userId: 'user_1', provider: 'feishu_docs' } },
      create: { userId: 'user_1', provider: 'feishu_docs', enabled: false },
      update: { enabled: false },
    });
  });

  it('未知连接器 provider 返回 404；非法 action 返回 400；未登录返回 401；超限返回 429', async () => {
    expect(
      (await PATCH(patchReq({ action: 'enable' }, 'unknown'), { params: Promise.resolve({ provider: 'unknown' }) })).status
    ).toBe(404);
    expect(
      (await PATCH(patchReq({ action: 'explode' }), { params: Promise.resolve({ provider: 'feishu_docs' }) })).status
    ).toBe(400);

    const unauth = new NextRequest('http://localhost/api/connectors');
    expect((await GET(unauth)).status).toBe(401);

    mocks.checkRateLimit.mockResolvedValue({ allowed: false, remaining: 0, reset: Date.now() + 60000 });
    expect((await GET(getReq())).status).toBe(429);
  });

  it('F1: GET 列表默认不发起远程权限核对（不调用飞书），PATCH recheck 才查询权限', async () => {
    mocks.connectorFindUnique.mockResolvedValue({ id: 'c1', enabled: true });
    await GET(getReq('?includeEnabledTools=1'));
    expect(mocks.queryScopes).not.toHaveBeenCalled();

    await PATCH(patchReq({ action: 'recheck' }), { params: Promise.resolve({ provider: 'feishu_docs' }) });
    expect(mocks.queryScopes).toHaveBeenCalledTimes(1);
  });
});
