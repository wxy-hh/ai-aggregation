/**
 * 管理端单条删除的保护收紧（ADR-0079 决策 2）
 *
 * 背景：`DELETE /api/admin/users/[id]` 此前只拦「不能删除自己的账号」，
 * **不拦删除其他管理员**——管理员保护完全依赖界面层隐藏按钮。绕开界面直接
 * 调用接口即可删除任意管理员，一旦系统失去管理员，管理入口永久丢失。
 *
 * 本决策把单删路径收紧到与批量端点**同一套**服务端硬保护：只删普通用户，
 * 管理员与自身在任何删除路径下都不可被删除。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { DELETE as deleteUser } from './route';
import * as requireAdminModule from '@/lib/auth/require-admin';
import { AuthError } from '@/lib/auth/errors';
import { prisma } from '@repo/db';

vi.mock('@/lib/auth/require-admin');
vi.mock('@repo/db', () => ({
  prisma: {
    user: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      count: vi.fn(),
      deleteMany: vi.fn(),
      delete: vi.fn(),
    },
    productEvent: {
      create: vi.fn(),
    },
    $transaction: vi.fn(async (fn: any) => fn(prisma)),
  },
}));

const ADMIN_ID = 'admin-1';

function makeDeleteRequest(id: string) {
  return new NextRequest(`http://localhost:3000/api/admin/users/${id}`, {
    method: 'DELETE',
  });
}

/** 调用路由处理函数：Next.js 的动态路由段以 params 传入 */
function callDelete(id: string) {
  return deleteUser(makeDeleteRequest(id), { params: Promise.resolve({ id }) });
}

describe('管理端单条删除的保护收紧 (AdminUserSingleDeleteGuard)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireAdminModule.requireAdmin).mockResolvedValue(ADMIN_ID);
    vi.mocked(prisma.user.deleteMany).mockResolvedValue({ count: 1 } as any);
    vi.mocked(prisma.productEvent.create).mockResolvedValue({ id: 'evt-1' } as any);
  });

  it('删除自己被拒绝', async () => {
    const res = await callDelete(ADMIN_ID);
    expect(res.status).toBe(400);
    expect(prisma.user.deleteMany).not.toHaveBeenCalled();
    expect(prisma.user.delete).not.toHaveBeenCalled();
  });

  it('删除其他管理员被拒绝（此前的漏洞）', async () => {
    // 用户存在且是管理员
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ id: 'admin-2', role: 'admin' } as any);

    const res = await callDelete('admin-2');
    expect(res.status).toBe(400);
    expect(prisma.user.deleteMany).not.toHaveBeenCalled();
    expect(prisma.user.delete).not.toHaveBeenCalled();
  });

  it('删除普通用户成功', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ id: 'normal-1', role: 'user' } as any);

    const res = await callDelete('normal-1');
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.success).toBe(true);
    // 查询目标时须同时取 id 与 role —— role 是判定管理员保护的依据
    const findCall = vi.mocked(prisma.user.findUnique).mock.calls[0][0] as any;
    expect(findCall.select).toEqual({ id: true, role: true });
    // 删除必须走带保护的 deleteMany，而非裸 delete
    const call = vi.mocked(prisma.user.deleteMany).mock.calls[0][0] as any;
    expect(call.where.id).toBe('normal-1');
    expect(call.where.role).toBe('user');
    expect(call.where.id.not).toBeUndefined();
  });

  it('目标不存在时返回 404', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null as any);

    const res = await callDelete('missing');
    expect(res.status).toBe(404);
    expect(prisma.user.deleteMany).not.toHaveBeenCalled();
  });

  it('未登录返回 401，非管理员返回 403', async () => {
    vi.mocked(requireAdminModule.requireAdmin).mockRejectedValueOnce(
      new AuthError('缺少认证令牌', 'UNAUTHORIZED')
    );
    const res1 = await callDelete('normal-1');
    expect(res1.status).toBe(401);

    vi.mocked(requireAdminModule.requireAdmin).mockRejectedValueOnce(
      new AuthError('无权访问：需要管理员权限', 'FORBIDDEN')
    );
    const res2 = await callDelete('normal-1');
    expect(res2.status).toBe(403);
  });
});
