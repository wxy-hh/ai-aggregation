import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { requireAdmin } from './require-admin';

beforeAll(() => {
  process.env.AUTH_SECRET = 'test-secret-key-for-admin-tests-minimum-32-chars!!';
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

describe('requireAdmin（基于数据库实时角色与单次查库）', () => {
  beforeEach(() => {
    vi.mocked(prisma.user.findUnique).mockReset();
  });

  it('JWT 仍为旧 user 角色但数据库已提权为 admin 时，实时放行（无 15 分钟延迟）', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      id: 'user-promoted',
      role: 'admin',
      status: 'active',
      tokens: 20000,
    } as never);

    const staleUserToken = await createTestToken('user-promoted', 'user');
    const req = new Request('http://localhost/api/admin/users', {
      headers: { Authorization: `Bearer ${staleUserToken}` },
    });

    const userId = await requireAdmin(req);
    expect(userId).toBe('user-promoted');
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);
  });

  it('JWT 仍为 admin 但数据库已降权为 user 时，立即拒绝 403 FORBIDDEN', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      id: 'user-demoted',
      role: 'user',
      status: 'active',
      tokens: 20000,
    } as never);

    const staleAdminToken = await createTestToken('user-demoted', 'admin');
    const req = new Request('http://localhost/api/admin/users', {
      headers: { Authorization: `Bearer ${staleAdminToken}` },
    });

    await expect(requireAdmin(req)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: '无权访问：需要管理员权限',
    });
  });

  it('管理员账号被停用时拒绝 403 FORBIDDEN', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      id: 'admin-disabled',
      role: 'admin',
      status: 'disabled',
      tokens: 20000,
    } as never);

    const token = await createTestToken('admin-disabled', 'admin');
    const req = new Request('http://localhost/api/admin/users', {
      headers: { Authorization: `Bearer ${token}` },
    });

    await expect(requireAdmin(req)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: '账号已被停用，请联系管理员',
    });
  });
});
