import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  mockUserUpdate: vi.fn(),
  mockUserFindUnique: vi.fn(),
}));

vi.mock('@repo/db', () => ({
  prisma: {
    user: {
      findUnique: mocks.mockUserFindUnique,
      update: mocks.mockUserUpdate,
    },
  },
}));

vi.mock('@/lib/api/with-auth', () => ({
  withAuth: async (req: NextRequest, handler: (user: { id: string; username: string }) => Promise<Response>) =>
    handler({ id: 'test-user-id', username: 'test_user' }),
}));

import { PATCH } from './route';

describe('PATCH /api/profile/update（纯命理个人资料更新，US-7）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('正常更新昵称与头像并只返回保留资料字段，不含 memorySearchEnabled', async () => {
    mocks.mockUserUpdate.mockResolvedValue({
      id: 'test-user-id',
      username: 'test_user',
      email: 'test@example.com',
      name: '命理研习者',
      avatar: 'https://example.com/avatar.png',
    });

    const req = new NextRequest('http://localhost:3000/api/profile/update', {
      method: 'PATCH',
      body: JSON.stringify({ name: '命理研习者', avatar: 'https://example.com/avatar.png', memorySearchEnabled: true }),
    });

    const res = await PATCH(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.user.name).toBe('命理研习者');
    expect('memorySearchEnabled' in json.data.user).toBe(false);
    expect(mocks.mockUserUpdate).toHaveBeenCalledWith({
      where: { id: 'test-user-id' },
      data: { name: '命理研习者', avatar: 'https://example.com/avatar.png' },
      select: {
        id: true,
        username: true,
        email: true,
        name: true,
        avatar: true,
      },
    });
  });

  it('单独传入 memorySearchEnabled 时不向数据库写入该字段也不开启事务', async () => {
    mocks.mockUserUpdate.mockResolvedValue({
      id: 'test-user-id',
      username: 'test_user',
      email: 'test@example.com',
      name: '原昵称',
      avatar: null,
    });

    const req = new NextRequest('http://localhost:3000/api/profile/update', {
      method: 'PATCH',
      body: JSON.stringify({ memorySearchEnabled: false }),
    });

    const res = await PATCH(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect('memorySearchEnabled' in json.data.user).toBe(false);
    expect(mocks.mockUserUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: {} })
    );
  });
});
