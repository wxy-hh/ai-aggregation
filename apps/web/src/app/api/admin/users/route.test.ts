/**
 * 管理端用户批量删除与列表契约（ADR-0079 / 决策 1、2、4、6）
 *
 * 锁定的外部行为：
 * 1. 批量删除支持「显式 id」与「按搜索条件」双模式；
 * 2. 服务端硬保护——管理员与操作者自身在任何删除路径下都不可被删除；
 * 3. 单次上限 100，超出时截断并回报 remaining；
 * 4. 列表新增「可删除用户数」（同搜索条件 + 仅普通用户）；
 * 5. 审计留痕记操作者与规模，不记被删账号的标识。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { GET as listUsers, DELETE as batchDeleteUsers } from './route';
import * as requireAdminModule from '@/lib/auth/require-admin';
import { AuthError } from '@/lib/auth/errors';
import { prisma } from '@repo/db';

vi.mock('@/lib/auth/require-admin');
vi.mock('@repo/db', () => ({
  prisma: {
    user: {
      findMany: vi.fn(),
      count: vi.fn(),
      deleteMany: vi.fn(),
    },
    productEvent: {
      create: vi.fn(),
    },
    $transaction: vi.fn(async (fn: any) => fn(prisma)),
  },
}));

const ADMIN_ID = 'admin-1';
const SELF_ID = 'admin-1';

/** 构造一条用户行替身；字段形状与数据库列一致 */
function makeUserRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1',
    username: 'tester',
    email: null,
    name: null,
    avatar: null,
    role: 'user',
    status: 'active',
    tokens: 20000,
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    ...overrides,
  };
}

/** 构造 DELETE 请求；body 为 { ids } 或 { search } */
function makeDeleteRequest(body: unknown) {
  return new NextRequest('http://localhost:3000/api/admin/users', {
    method: 'DELETE',
    body: JSON.stringify(body),
  });
}

/**
 * 数据库用户替身池：用于让 deleteMany 按传入的 where 真实求值。
 *
 * 这样「管理员不被删除」就成为**可证伪的结果断言**——把管理员放进池子、
 * 看它是否真的没被删，而不是去断言 where 的字面形状（形状断言无法证伪，
 * 实现换个等价写法就会假红）。
 */
const USER_POOL = [
  makeUserRow({ id: 'normal-1', username: 'alice' }),
  makeUserRow({ id: 'normal-2', username: 'bob' }),
  makeUserRow({ id: 'normal-3', username: 'tester_c' }),
  makeUserRow({ id: 'admin-2', username: 'root2', role: 'admin' }),
  makeUserRow({ id: 'admin-1', username: 'xkfy', role: 'admin' }),
];

/** 按 where 条件求值用户池：支持 role / id.in / id.not / OR 三字段模糊匹配 */
function matchesWhere(row: Record<string, any>, where: any): boolean {
  if (!where) return true;
  if (where.role && row.role !== where.role) return false;
  if (where.id?.not && row.id === where.id.not) return false;
  if (where.id?.in && !where.id.in.includes(row.id)) return false;
  if (where.OR) {
    const hit = where.OR.some((clause: any) =>
      Object.entries(clause).some(([field, cond]: [string, any]) => {
        const value = row[field];
        if (value == null) return false;
        return String(value).toLowerCase().includes(String(cond.contains).toLowerCase());
      })
    );
    if (!hit) return false;
  }
  return true;
}

/** 让 deleteMany 按 where 真实求值并返回命中条数 */
function mockDeleteManyByWhere(pool: Array<Record<string, unknown>> = USER_POOL) {
  vi.mocked(prisma.user.deleteMany).mockImplementation((async (args: any) => {
    const matched = pool.filter((row) => matchesWhere(row, args?.where));
    const taken = typeof args?.take === 'number' ? matched.slice(0, args.take) : matched;
    return { count: taken.length };
  }) as any);
}

/** 让 count 按 where 真实求值 */
function mockCountByWhere(pool: Array<Record<string, unknown>> = USER_POOL) {
  vi.mocked(prisma.user.count).mockImplementation((async (args: any) =>
    pool.filter((row) => matchesWhere(row, args?.where)).length
  ) as any);
}

/**
 * 让 findMany 按 where 真实求值并返回命中的 id（批量删除选目标 id 的那一步）。
 * 仅在传入 select 含 id 时返回 id 列表，其余场景返回整行。
 */
function mockFindManyByWhere(pool: Array<Record<string, unknown>> = USER_POOL) {
  vi.mocked(prisma.user.findMany).mockImplementation((async (args: any) => {
    const matched = pool.filter((row) => matchesWhere(row, args?.where));
    const taken = typeof args?.take === 'number' ? matched.slice(0, args.take) : matched;
    if (args?.select && Object.keys(args.select).length === 1 && args.select.id) {
      return taken.map((row) => ({ id: row.id }));
    }
    return taken;
  }) as any);
}

describe('管理端用户批量删除与列表契约 (AdminUserBatchDeleteApi)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireAdminModule.requireAdmin).mockResolvedValue(ADMIN_ID);
    vi.mocked(prisma.user.deleteMany).mockResolvedValue({ count: 0 } as any);
    vi.mocked(prisma.user.count).mockResolvedValue(0 as any);
    vi.mocked(prisma.user.findMany).mockResolvedValue([] as any);
    vi.mocked(prisma.productEvent.create).mockResolvedValue({ id: 'evt-1' } as any);
  });

  describe('权限守卫', () => {
    it('未登录返回 401，非管理员返回 403', async () => {
      vi.mocked(requireAdminModule.requireAdmin).mockRejectedValueOnce(
        new AuthError('缺少认证令牌', 'UNAUTHORIZED')
      );
      const res1 = await batchDeleteUsers(makeDeleteRequest({ ids: ['u1'] }));
      expect(res1.status).toBe(401);

      vi.mocked(requireAdminModule.requireAdmin).mockRejectedValueOnce(
        new AuthError('无权访问：需要管理员权限', 'FORBIDDEN')
      );
      const res2 = await batchDeleteUsers(makeDeleteRequest({ ids: ['u1'] }));
      expect(res2.status).toBe(403);

      expect(prisma.user.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('双模式契约', () => {
    it('ids 模式只删除显式列出且可删除的用户', async () => {
      mockDeleteManyByWhere();
      mockFindManyByWhere();
      mockCountByWhere();

      const res = await batchDeleteUsers(makeDeleteRequest({ ids: ['normal-1', 'normal-2'] }));
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body.success).toBe(true);
      expect(body.data.deleted).toBe(2);
      expect(body.data.mode).toBe('ids');

      // 行为断言：池中未被点名的用户不受影响
      const selectCall = vi.mocked(prisma.user.findMany).mock.calls.at(-1)?.[0] as any;
      expect(selectCall.where.id.in).toEqual(expect.arrayContaining(['normal-1', 'normal-2']));
      // 选目标 id 时只取 id 一列，避免把整行数据拖进内存
      expect(selectCall.select).toEqual({ id: true });
      // 保护条件必须落在选目标 id 的 where 上（纵深防御：deleteMany 也再挡一层）
      expect(selectCall.where.role).toBe('user');
      expect(selectCall.where.id.not).toBe(ADMIN_ID);
      const deleteCall = vi.mocked(prisma.user.deleteMany).mock.calls[0][0] as any;
      expect(deleteCall.where.role).toBe('user');
      expect(deleteCall.where.id.not).toBe(ADMIN_ID);
    });

    it('search 模式删除全部仍匹配该搜索词的普通用户', async () => {
      mockDeleteManyByWhere();
      mockFindManyByWhere();
      mockCountByWhere();

      const res = await batchDeleteUsers(makeDeleteRequest({ search: 'tester' }));
      expect(res.status).toBe(200);

      const body = await res.json();
      // 池中只有 normal-3 的用户名含 tester
      expect(body.data.deleted).toBe(1);
      expect(body.data.mode).toBe('search');

      const selectCall = vi.mocked(prisma.user.findMany).mock.calls.at(-1)?.[0] as any;
      expect(selectCall.where.OR).toEqual([
        { username: { contains: 'tester', mode: 'insensitive' } },
        { name: { contains: 'tester', mode: 'insensitive' } },
        { email: { contains: 'tester', mode: 'insensitive' } },
      ]);
      expect(selectCall.where.role).toBe('user');
      expect(selectCall.where.id.not).toBe(ADMIN_ID);
    });

    it('ids 与 search 同时提供时拒绝，避免两套语义叠加', async () => {
      const res = await batchDeleteUsers(makeDeleteRequest({ ids: ['u1'], search: 'test' }));
      expect(res.status).toBe(400);
      expect(prisma.user.deleteMany).not.toHaveBeenCalled();
    });

    it('既无 ids 也无 search 时拒绝', async () => {
      const res = await batchDeleteUsers(makeDeleteRequest({}));
      expect(res.status).toBe(400);
      expect(prisma.user.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('服务端硬保护（正/反双态）', () => {
    it('即使客户端点名管理员，管理员与自身也不会被删除', async () => {
      mockDeleteManyByWhere();
      mockFindManyByWhere();
      mockCountByWhere();

      // 反例前提：客户端把两个管理员都塞进 ids
      const res = await batchDeleteUsers(
        makeDeleteRequest({ ids: ['admin-2', 'admin-1', 'normal-1'] })
      );
      expect(res.status).toBe(200);

      const body = await res.json();
      // 只有普通用户被删；两个管理员（admin-2 与操作者自身 admin-1）都不在结果里
      expect(body.data.deleted).toBe(1);

      const selectCall = vi.mocked(prisma.user.findMany).mock.calls.at(-1)?.[0] as any;
      expect(selectCall.where.role).toBe('user');
      expect(selectCall.where.id.not).toBe(ADMIN_ID);
      const deleteCall = vi.mocked(prisma.user.deleteMany).mock.calls[0][0] as any;
      expect(deleteCall.where.role).toBe('user');
    });

    it('search 模式命中管理员时，管理员同样不被删除', async () => {
      mockDeleteManyByWhere();
      mockFindManyByWhere();
      mockCountByWhere();

      // 'xkfy' 只命中管理员自身；'root2' 只命中另一个管理员
      const res = await batchDeleteUsers(makeDeleteRequest({ search: 'xkfy' }));
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body.data.deleted).toBe(0);
    });

    it('正向自证：普通用户确实会被删除', async () => {
      mockDeleteManyByWhere();
      mockFindManyByWhere();
      mockCountByWhere();

      await batchDeleteUsers(makeDeleteRequest({ ids: ['normal-1'] }));

      const body = await (await batchDeleteUsers(makeDeleteRequest({ ids: ['normal-2'] }))).json();
      expect(body.data.deleted).toBe(1);
    });
  });

  describe('单次上限与截断', () => {
    it('命中数超过 100 时截断到 100 并回报 remaining', async () => {
      // 造 250 个普通用户
      const bigPool = Array.from({ length: 250 }, (_, i) =>
        makeUserRow({ id: `bulk-${i}`, username: `bulk_${i}` })
      );
      mockDeleteManyByWhere(bigPool);
      mockFindManyByWhere(bigPool);
      mockCountByWhere(bigPool);

      const res = await batchDeleteUsers(makeDeleteRequest({ search: 'bulk' }));
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body.data.deleted).toBe(100);
      expect(body.data.remaining).toBe(150);
    });

    it('命中数未超上限时 remaining 为 0', async () => {
      mockDeleteManyByWhere();
      mockFindManyByWhere();
      mockCountByWhere();

      const res = await batchDeleteUsers(makeDeleteRequest({ search: 'tester' }));
      const body = await res.json();
      expect(body.data.deleted).toBe(1);
      expect(body.data.remaining).toBe(0);
    });
  });

  describe('审计留痕', () => {
    it('记录操作者与规模，不记录被删账号的标识', async () => {
      vi.mocked(prisma.user.deleteMany).mockResolvedValue({ count: 2 } as any);

      await batchDeleteUsers(makeDeleteRequest({ ids: ['secret-user-1', 'secret-user-2'] }));

      expect(prisma.productEvent.create).toHaveBeenCalledTimes(1);
      const call = vi.mocked(prisma.productEvent.create).mock.calls[0][0] as any;
      expect(call.data.userId).toBe(ADMIN_ID);
      expect(call.data.event).toBe('admin.batch_delete_users');
      expect(call.data.props.deletedCount).toBe(2);
      expect(call.data.props.mode).toBe('ids');
      // 反向自证：props 不得含被删账号的 id 或用户名
      const propsText = JSON.stringify(call.data.props);
      expect(propsText).not.toContain('secret-user-1');
      expect(propsText).not.toContain('secret-user-2');
    });

    it('search 模式记录搜索词', async () => {
      vi.mocked(prisma.user.count).mockResolvedValue(1);
      vi.mocked(prisma.user.deleteMany).mockResolvedValue({ count: 1 } as any);

      await batchDeleteUsers(makeDeleteRequest({ search: 'test' }));

      const call = vi.mocked(prisma.productEvent.create).mock.calls[0][0] as any;
      expect(call.data.props.mode).toBe('search');
      expect(call.data.props.search).toBe('test');
    });
  });

  describe('列表契约', () => {
    it('meta 含可删除用户数，且其口径为同搜索条件 + 仅普通用户', async () => {
      vi.mocked(prisma.user.findMany).mockResolvedValue([] as any);
      vi.mocked(prisma.user.count).mockResolvedValue(42);

      const res = await listUsers(
        new NextRequest('http://localhost:3000/api/admin/users?search=test&page=1&limit=10')
      );
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body.data.meta).toHaveProperty('deletableCount');
      expect(body.data.meta.deletableCount).toBe(42);

      // 可删除计数的 where 必须叠加「仅普通用户」，与 total 的 where 不同
      const countCalls = vi.mocked(prisma.user.count).mock.calls;
      const deletableCall = countCalls.find(
        (c) => (c[0] as any)?.where?.role === 'user'
      );
      expect(deletableCall).toBeDefined();
      expect((deletableCall![0] as any).where.OR).toEqual([
        { username: { contains: 'test', mode: 'insensitive' } },
        { name: { contains: 'test', mode: 'insensitive' } },
        { email: { contains: 'test', mode: 'insensitive' } },
      ]);
    });
  });
});
