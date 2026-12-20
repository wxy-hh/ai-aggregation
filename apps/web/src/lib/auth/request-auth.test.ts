import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_USER_SELECT, authenticateRequest, authenticateUserProfile } from './request-auth';

beforeAll(() => {
  process.env.AUTH_SECRET = 'test-secret-key-for-request-auth-tests-32-chars!!';
});

vi.mock('@repo/db', () => ({
  prisma: {
    user: {
      findUnique: vi.fn(),
    },
  },
}));

const { prisma } = await import('@repo/db');

describe('request-auth 单次查库请求鉴权深模块', () => {
  beforeEach(() => {
    vi.mocked(prisma.user.findUnique).mockReset();
  });

  it('authenticateRequest 校验 Bearer 并单次查库返回用户上下文', async () => {
    const { signAccessToken } = await import('./jwt');
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      id: 'u_1',
      role: 'admin',
      status: 'active',
      tokens: 5000,
    } as never);

    const token = signAccessToken('u_1', 'admin');
    const ctx = await authenticateRequest(
      new Request('http://localhost/api/test', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      { requireAdmin: true }
    );

    expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);
    expect(ctx).toEqual({
      id: 'u_1',
      role: 'admin',
      status: 'active',
      tokens: 5000,
    });
  });

  it('authenticateUserProfile 剥离 status 并返回完整资料', async () => {
    const { signAccessToken } = await import('./jwt');
    const createdAt = new Date('2026-10-01T00:00:00.000Z');
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      id: 'u_1',
      username: 'alice',
      email: 'a@example.com',
      name: '爱丽丝',
      avatar: null,
      role: 'user',
      status: 'active',
      tokens: 100,
      memorySearchEnabled: false,
      emailVerified: null,
      createdAt,
    } as never);

    const token = signAccessToken('u_1', 'user');
    const profile = await authenticateUserProfile(
      new Request('http://localhost/api/auth/me', {
        headers: { Authorization: `Bearer ${token}` },
      })
    );

    expect(profile).toEqual({
      id: 'u_1',
      username: 'alice',
      email: 'a@example.com',
      name: '爱丽丝',
      avatar: null,
      role: 'user',
      tokens: 100,
      memorySearchEnabled: false,
      emailVerified: null,
      createdAt,
    });
    expect(AUTH_USER_SELECT).toEqual({
      id: true,
      username: true,
      email: true,
      name: true,
      avatar: true,
      role: true,
      tokens: true,
      memorySearchEnabled: true,
      emailVerified: true,
      createdAt: true,
    });
  });
});
