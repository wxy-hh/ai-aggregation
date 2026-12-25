import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => {
  process.env.AUTH_SECRET = 'test-secret-key-for-mcp-logs-tests-32-chars!';
  return {
    userFindUnique: vi.fn(),
    serverFindUnique: vi.fn(),
    auditCount: vi.fn(),
    auditFindMany: vi.fn(),
    check: vi.fn(),
  };
});

vi.mock('@repo/db', () => ({
  prisma: {
    user: { findUnique: mocks.userFindUnique },
    mcpServerConfig: { findUnique: mocks.serverFindUnique },
    mcpAuditRecord: {
      count: mocks.auditCount,
      findMany: mocks.auditFindMany,
    },
  },
}));

vi.mock('@repo/redis', () => ({
  getRedisClient: () => ({
    get: vi.fn(async () => null),
    del: vi.fn(async () => 0),
    incr: vi.fn(async () => 1),
    expire: vi.fn(async () => 1),
  }),
}));

vi.mock('@repo/shared/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@repo/shared/server')>();
  class FakeRateLimiter {
    check = mocks.check;
  }
  return { ...actual, RateLimiter: FakeRateLimiter };
});

import { GET } from './route';
import { signAccessToken } from '@/lib/auth/jwt';

function createReq(query = '', token: string | null = signAccessToken('user_1', 'user')) {
  return new NextRequest(`http://localhost/api/mcp-servers/srv_1/logs${query}`, {
    method: 'GET',
    headers: {
      'x-real-ip': '203.0.113.20',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
}

describe('GET /api/mcp-servers/[id]/logs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.check.mockResolvedValue({ allowed: true, remaining: 29, reset: 0 });
    mocks.userFindUnique.mockResolvedValue({ id: 'user_1', username: 'u1', role: 'user' });
    mocks.serverFindUnique.mockResolvedValue({ id: 'srv_1', userId: 'user_1', name: '测试服务' });
    mocks.auditCount.mockResolvedValue(2);
    mocks.auditFindMany.mockResolvedValue([
      {
        id: 'aud_1',
        serverName: '测试服务',
        toolName: 'read_doc',
        hostname: 'mcp.example.com',
        eventType: 'call',
        outcome: 'success',
        snapshotVersion: 2,
        statusCode: 200,
        durationMs: 120,
        responseBytes: 512,
        errorKind: null,
        createdAt: new Date('2026-12-25T10:00:00.000Z'),
        // 即使底层对象多带敏感字段也绝不可下发
        rawArgs: 'should-not-leak',
      },
      {
        id: 'aud_2',
        serverName: '测试服务',
        toolName: 'read_doc',
        hostname: 'mcp.example.com',
        eventType: 'pending_approval',
        outcome: 'pending_approval',
        snapshotVersion: 2,
        statusCode: null,
        durationMs: 0,
        responseBytes: 0,
        errorKind: null,
        createdAt: new Date('2026-12-25T09:00:00.000Z'),
      },
    ]);
  });

  it('未登录返回 401；限流触发返回 429；越权返回 404', async () => {
    const unauth = await GET(createReq('', null), { params: Promise.resolve({ id: 'srv_1' }) });
    expect(unauth.status).toBe(401);

    mocks.check.mockResolvedValueOnce({ allowed: false, remaining: 0, reset: 60 });
    const limited = await GET(createReq(), { params: Promise.resolve({ id: 'srv_1' }) });
    expect(limited.status).toBe(429);

    mocks.serverFindUnique.mockResolvedValueOnce({ id: 'srv_1', userId: 'user_other' });
    const forbidden = await GET(createReq(), { params: Promise.resolve({ id: 'srv_1' }) });
    expect(forbidden.status).toBe(404);
  });

  it('返回脱敏分页明细与统一口径统计概览，绝不泄露多余字段', async () => {
    const response = await GET(createReq('?limit=10&offset=0'), {
      params: Promise.resolve({ id: 'srv_1' }),
    });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.data.total).toBe(2);
    expect(payload.data.hasMore).toBe(false);
    expect(payload.data.logs[0]).toEqual({
      id: 'aud_1',
      serverName: '测试服务',
      toolName: 'read_doc',
      hostname: 'mcp.example.com',
      eventType: 'call',
      outcome: 'success',
      snapshotVersion: 2,
      statusCode: 200,
      durationMs: 120,
      responseBytes: 512,
      errorKind: null,
      createdAt: '2026-12-25T10:00:00.000Z',
    });
    expect(JSON.stringify(payload)).not.toContain('should-not-leak');
    expect(payload.data.stats).toMatchObject({
      totalCalls: 2,
      settledCalls: 1,
      successCount: 1,
      pendingCount: 1,
      successRate: 100,
      avgDurationMs: 120,
    });

    // 无查询参数时回落默认分页（limit=20, offset=0）
    await GET(createReq(''), { params: Promise.resolve({ id: 'srv_1' }) });
    expect(mocks.auditFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 20, skip: 0 })
    );
  });
});
