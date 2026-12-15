import { beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'crypto';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => {
  process.env.AUTH_SECRET = 'test-secret-key-for-refresh-route-tests-32-chars!!';
  return {
    cookieJar: new Map<string, string>(),
    refreshTokenFindUnique: vi.fn(),
    refreshTokenUpdate: vi.fn(),
    refreshTokenDeleteMany: vi.fn(),
  };
});

vi.mock('@repo/db', () => ({
  prisma: {
    refreshToken: {
      findUnique: mocks.refreshTokenFindUnique,
      update: mocks.refreshTokenUpdate,
      deleteMany: mocks.refreshTokenDeleteMany,
    },
  },
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      mocks.cookieJar.has(name) ? { name, value: mocks.cookieJar.get(name) } : undefined,
    set: (name: string, value: string) => {
      mocks.cookieJar.set(name, value);
    },
  }),
}));

import { POST } from './route';

function refreshRequest() {
  return new NextRequest('http://localhost/api/auth/refresh', { method: 'POST' });
}

function sha256(value: string) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

const activeRecordUser = {
  id: 'user_1',
  username: 'alice',
  email: 'alice@example.com',
  name: '爱丽丝',
  avatar: null,
  role: 'user',
  status: 'active',
  tokens: 20000,
  memorySearchEnabled: false,
  emailVerified: new Date('2026-10-01T00:00:00.000Z'),
  createdAt: new Date('2026-10-01T00:00:00.000Z'),
};

describe('POST /api/auth/refresh（幂等刷新与滑动续期）', () => {
  beforeEach(() => {
    mocks.cookieJar.clear();
    mocks.refreshTokenFindUnique.mockReset();
    mocks.refreshTokenUpdate.mockReset();
    mocks.refreshTokenDeleteMany.mockReset();

    mocks.cookieJar.set('refresh_token', 'plain-refresh-token');
    mocks.refreshTokenFindUnique.mockResolvedValue({
      id: 'token_1',
      userId: 'user_1',
      // 距离过期还有 25 天（大于 15 天半程阈值）
      expiresAt: new Date(Date.now() + 25 * 24 * 60 * 60 * 1000),
      user: activeRecordUser,
    });
    mocks.refreshTokenUpdate.mockResolvedValue({ id: 'token_1' });
    mocks.refreshTokenDeleteMany.mockResolvedValue({ count: 1 });
  });

  it('单次查库校验摘要并一步返回标准 User DTO 与 accessToken', async () => {
    const response = await POST(refreshRequest());

    expect(response.status).toBe(200);
    expect(mocks.refreshTokenFindUnique).toHaveBeenCalledTimes(1);
    expect(mocks.refreshTokenFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { token: sha256('plain-refresh-token') },
      })
    );

    const payload = await response.json();
    expect(payload).toMatchObject({
      success: true,
      data: {
        user: {
          id: 'user_1',
          username: 'alice',
          email: 'alice@example.com',
          role: 'user',
          tokens: 20000,
          memorySearchEnabled: false,
        },
      },
    });
    expect(typeof payload.data.accessToken).toBe('string');
  });

  it('并发多次刷新保持幂等：不删除旧记录、不更换 refresh_token Cookie', async () => {
    const [res1, res2] = await Promise.all([POST(refreshRequest()), POST(refreshRequest())]);

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(mocks.refreshTokenDeleteMany).not.toHaveBeenCalled();
    expect(mocks.refreshTokenUpdate).not.toHaveBeenCalled();
    expect(mocks.cookieJar.get('refresh_token')).toBe('plain-refresh-token');
  });

  it('剩余有效期不足 15 天时滑动顺延 expiresAt，同时保留同一明文令牌', async () => {
    mocks.refreshTokenFindUnique.mockResolvedValue({
      id: 'token_1',
      userId: 'user_1',
      // 仅剩 5 天：触发滑动续期
      expiresAt: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000),
      user: activeRecordUser,
    });

    const response = await POST(refreshRequest());

    expect(response.status).toBe(200);
    expect(mocks.refreshTokenUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.refreshTokenDeleteMany).not.toHaveBeenCalled();
    expect(mocks.cookieJar.get('refresh_token')).toBe('plain-refresh-token');
  });

  it('没有 cookie 时返回 401 且不查库', async () => {
    mocks.cookieJar.clear();

    const response = await POST(refreshRequest());

    expect(response.status).toBe(401);
    expect(mocks.refreshTokenFindUnique).not.toHaveBeenCalled();
  });

  it('token 不存在时返回 401 并清除失效 Cookie', async () => {
    mocks.refreshTokenFindUnique.mockResolvedValue(null);

    const response = await POST(refreshRequest());

    expect(response.status).toBe(401);
    expect(mocks.cookieJar.get('refresh_token')).toBe('');
  });

  it('账号被停用时返回 403、删除令牌并清除 Cookie', async () => {
    mocks.refreshTokenFindUnique.mockResolvedValue({
      id: 'token_1',
      userId: 'user_1',
      expiresAt: new Date(Date.now() + 25 * 24 * 60 * 60 * 1000),
      user: { ...activeRecordUser, status: 'disabled' },
    });

    const response = await POST(refreshRequest());

    expect(response.status).toBe(403);
    expect(mocks.refreshTokenDeleteMany).toHaveBeenCalledWith({ where: { id: 'token_1' } });
    expect(mocks.cookieJar.get('refresh_token')).toBe('');
  });

  it('内部异常不得清除可能仍有效的 Cookie', async () => {
    mocks.refreshTokenFindUnique.mockRejectedValue(new Error('database unavailable'));

    const response = await POST(refreshRequest());

    expect(response.status).toBe(500);
    expect(mocks.cookieJar.get('refresh_token')).toBe('plain-refresh-token');
  });
});
