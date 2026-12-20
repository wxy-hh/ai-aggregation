import { NextRequest } from 'next/server';
import { prisma } from '@repo/db';
import { hashPassword } from '@/lib/auth/password';
import { requireAdmin } from '@/lib/auth/require-admin';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';
import {
  ADMIN_BATCH_DELETE_MAX_IDS,
  adminBatchDeleteUsersSchema,
  adminCreateUserSchema,
  adminUsersQuerySchema,
} from '@/schemas/auth.schema';
import {
  buildDeletableUserWhere,
  buildUserSearchWhere,
} from './_lib/user-search-where';

export async function GET(req: NextRequest) {
  try {
    await requireAdmin(req);

    const url = new URL(req.url);
    const parsed = adminUsersQuerySchema.safeParse({
      search: url.searchParams.get('search') || undefined,
      page: url.searchParams.get('page') || 1,
      limit: url.searchParams.get('limit') || 10,
    });

    if (!parsed.success) {
      return ApiError.badRequest('参数错误', 'INVALID_REQUEST', {
        errors: parsed.error.flatten().fieldErrors,
      });
    }

    const { search, page, limit } = parsed.data;

    // 列表查询与批量删除共享同一份搜索条件（ADR-0079 决策 1）
    const where = buildUserSearchWhere(search);
    // 可删除用户数：同一搜索条件 + 叠加「仅普通用户」，与界面承诺的删除量一致
    const deletableWhere = buildDeletableUserWhere(search);

    const [users, total, deletableCount, adminCount, disabledCount] = await Promise.all([
      prisma.user.findMany({
        where,
        select: {
          id: true,
          username: true,
          email: true,
          name: true,
          avatar: true,
          role: true,
          status: true,
          tokens: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.user.count({ where }),
      prisma.user.count({ where: deletableWhere }),
      prisma.user.count({ where: { role: 'admin' } }),
      prisma.user.count({ where: { status: 'disabled' } }),
    ]);

    return createSuccessResponse({
      users,
      meta: { total, page, limit, deletableCount, adminCount, disabledCount },
    });
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    return ApiError.internalError('获取用户列表失败');
  }
}

/**
 * 管理端批量删除用户（ADR-0079 决策 1、2、6）
 *
 * 两种互斥模式：
 * - `ids`：删除显式列出的用户；
 * - `search`：删除全部仍匹配该搜索词的普通用户。
 *
 * 三条硬约束：
 * 1. **服务端硬保护**（决策 2）：删除目标强制叠加「仅普通用户」与「排除操作者自身」，
 *    管理员与自身在任何删除路径下都不可被删除；
 * 2. **单次上限截断**（决策 1）：超过上限时截断并回报 `remaining`，由前端循环续删；
 * 3. **审计留痕**（决策 6）：与删除同事务直写 `product_events`，`userId` 指向操作者本人，
 *    只记操作者与规模，不记被删账号的标识。
 */
export async function DELETE(req: NextRequest) {
  try {
    const adminId = await requireAdmin(req);

    const body = await req.json().catch(() => null);
    const parsed = adminBatchDeleteUsersSchema.safeParse(body);

    if (!parsed.success) {
      return ApiError.badRequest('请求参数错误', 'INVALID_REQUEST', {
        errors: parsed.error.flatten().fieldErrors,
      });
    }

    const { ids, search } = parsed.data;

    // 删除范围的基础条件：共享列表的搜索条件 + 仅普通用户
    const baseWhere = buildDeletableUserWhere(search);
    // 叠加「排除操作者自身」——管理员与自身永不可删
    const deleteWhere = {
      ...baseWhere,
      ...(ids ? { id: { in: ids, not: adminId } } : { id: { not: adminId } }),
    };

    // 截断前先算命中总数：ids 模式按 id 集合命中，search 模式按搜索条件命中
    const matchedCount = await prisma.user.count({ where: deleteWhere });
    const capped = Math.min(matchedCount, ADMIN_BATCH_DELETE_MAX_IDS);
    const remaining = Math.max(0, matchedCount - capped);

    const { deleted } = await prisma.$transaction(async (tx) => {
      // Prisma 的 deleteMany 不支持 take，故先选出本次要删的 id
      const targets = await tx.user.findMany({
        where: deleteWhere,
        select: { id: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: capped,
      });

      const result = await tx.user.deleteMany({
        // 保护条件保留在 where 中（纵深防御）：即便 id 选取环节出问题，
        // 管理员与操作者自身仍不可能进入删除集合
        where: { id: { in: targets.map((target) => target.id), not: adminId }, role: 'user' },
      });

      // 审计与删除同事务：审计写失败则整个删除回滚（宁可不删，不可无痕地删）
      await tx.productEvent.create({
        data: {
          userId: adminId,
          event: 'admin.batch_delete_users',
          props: {
            deletedCount: result.count,
            mode: ids ? 'ids' : 'search',
            ...(search ? { search } : {}),
          },
        },
      });

      return { deleted: result.count };
    });

    return createSuccessResponse({
      deleted,
      remaining,
      mode: ids ? 'ids' : 'search',
    });
  } catch (error) {
    if (error instanceof AuthError) {
      return error.code === 'UNAUTHORIZED'
        ? ApiError.unauthorized(error.message)
        : ApiError.forbidden(error.message);
    }
    return ApiError.internalError('批量删除用户失败');
  }
}

export async function POST(req: NextRequest) {
  try {
    await requireAdmin(req);

    const body = await req.json();
    const parsed = adminCreateUserSchema.safeParse(body);

    if (!parsed.success) {
      return ApiError.badRequest('请求参数错误', 'INVALID_REQUEST', {
        errors: parsed.error.flatten().fieldErrors,
      });
    }

    const { username, password, name } = parsed.data;

    const existing = await prisma.user.findUnique({ where: { username } });
    if (existing) {
      return ApiError.badRequest('用户名已存在', 'USERNAME_EXISTS', {
        username: '用户名已存在',
      });
    }

    const passwordHash = await hashPassword(password);

    const user = await prisma.user.create({
      data: {
        username,
        passwordHash,
        name: name || null,
        role: 'user',
        status: 'active',
        tokens: 20000,
        quotaAccount: {
          create: {
            grantedUnits: 20000,
            availableUnits: 20000,
          },
        },
      },
      select: {
        id: true,
        username: true,
        email: true,
        name: true,
        avatar: true,
        role: true,
        status: true,
        tokens: true,
        createdAt: true,
      },
    });

    return createSuccessResponse({ user }, '用户创建成功', 201);
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    return ApiError.internalError('创建用户失败');
  }
}
