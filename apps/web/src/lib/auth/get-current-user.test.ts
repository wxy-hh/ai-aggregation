import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCurrentUser } from './get-current-user';

beforeAll(() => {
  process.env.AUTH_SECRET = 'test-secret-key-for-jwt-tests-minimum-32-chars!!';
});

vi.mock('@repo/db', () => ({
  prisma: {
    user: {
      findUnique: vi.fn(),
    },
  },
}));

const { prisma } = await import('@repo/db');

async function createTestToken(userId: string, role: string): Promise<string> {
  const { signAccessToken } = await import('./jwt');
  return signAccessToken(userId, role);
}

describe('getCurrentUser（单次查库鉴权深模块）', () => {
  beforeEach(() => {
    vi.mocked(prisma.user.findUnique).mockReset();
  });

  it('仅查询一次 users 表即返回包含默认字段的用户上下文', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      id: 'user-1',
      role: 'user',
      status: 'active',
      tokens: 100,
    } as never);

    const token = await createTestToken('user-1', 'user');
    const req = new Request('http://localhost/api/test', {
      headers: { Authorization: `Bearer ${token}` },
    });

    const user = await getCurrentUser(req);

    expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);
    expect(user).toEqual({
      id: 'user-1',
      role: 'user',
      status: 'active',
      tokens: 100,
    });
  });

  it('用户不存在时抛出 AuthError', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(null);

    const token = await createTestToken('user-missing', 'user');
    const req = new Request('http://localhost/api/test', {
      headers: { Authorization: `Bearer ${token}` },
    });

    await expect(getCurrentUser(req)).rejects.toThrow('用户不存在');
  });
});
