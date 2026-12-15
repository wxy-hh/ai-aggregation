import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => {
  process.env.AUTH_SECRET = 'test-secret-key-for-me-route-tests-32-characters!!';
  return {
    userFindUnique: vi.fn(),
  };
});

vi.mock('@repo/db', () => ({
  prisma: {
    user: { findUnique: mocks.userFindUnique },
  },
}));

import { GET } from './route';
import { signAccessToken } from '@/lib/auth/jwt';

describe('GET /api/auth/me（单次查库与标准 DTO）', () => {
  beforeEach(() => {
    mocks.userFindUnique.mockReset();
  });

  it('缺少令牌返回 401', async () => {
    const req = new NextRequest('http://localhost/api/auth/me');
    const res = await GET(req);
    expect(res.status).toBe(401);
  });

  it('单次查库并返回标准 User DTO', async () => {
    mocks.userFindUnique.mockResolvedValueOnce({
      id: 'u1',
      username: 'alice',
      email: 'alice@example.com',
      name: '爱丽丝',
      avatar: null,
      role: 'user',
      status: 'active',
      tokens: 18000,
      memorySearchEnabled: true,
      emailVerified: new Date('2026-11-01T00:00:00.000Z'),
      createdAt: new Date('2026-10-01T00:00:00.000Z'),
    });

    const token = signAccessToken('u1', 'user');
    const req = new NextRequest('http://localhost/api/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    });

    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(mocks.userFindUnique).toHaveBeenCalledTimes(1);
    const payload = await res.json();
    expect(payload).toEqual({
      success: true,
      data: {
        user: {
          id: 'u1',
          username: 'alice',
          email: 'alice@example.com',
          name: '爱丽丝',
          avatar: null,
          role: 'user',
          tokens: 18000,
          memorySearchEnabled: true,
          emailVerified: '2026-11-01T00:00:00.000Z',
          createdAt: '2026-10-01T00:00:00.000Z',
        },
      },
    });
  });

  it('已停用用户返回 403', async () => {
    mocks.userFindUnique.mockResolvedValueOnce({
      id: 'u1',
      username: 'alice',
      email: null,
      name: null,
      avatar: null,
      role: 'user',
      status: 'disabled',
      tokens: 0,
      memorySearchEnabled: false,
      emailVerified: null,
      createdAt: new Date('2026-10-01T00:00:00.000Z'),
    });

    const token = signAccessToken('u1', 'user');
    const req = new NextRequest('http://localhost/api/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    });

    const res = await GET(req);
    expect(res.status).toBe(403);
  });
});
