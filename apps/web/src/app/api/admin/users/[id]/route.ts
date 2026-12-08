import { NextRequest } from 'next/server';
import { prisma, setQuotaBalanceInTransaction } from '@repo/db';
import { requireAdmin } from '@/lib/auth/require-admin';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse } from '@/lib/api/responses';
import { adminUpdateUserSchema } from '@/schemas/auth.schema';

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const adminId = await requireAdmin(req);
    const { id: targetId } = await params;

    const targetUser = await prisma.user.findUnique({
      where: { id: targetId },
      select: { id: true, role: true },
    });

    if (!targetUser) {
      return ApiError.notFound('用户不存在');
    }

    const body = await req.json();
    const parsed = adminUpdateUserSchema.safeParse(body);

    if (!parsed.success) {
      return ApiError.badRequest('请求参数错误', 'INVALID_REQUEST', {
        errors: parsed.error.flatten().fieldErrors,
      });
    }

    const { name, role, status, tokens } = parsed.data;

    // 不能对自身进行降权或禁用操作
    if (targetId === adminId) {
      if ((role && role !== 'admin') || (status && status === 'disabled')) {
        return ApiError.badRequest('不能限制自己的管理员权限', 'INVALID_REQUEST');
      }
    }

    // 不能修改管理员的 Token 额度
    if (targetUser.role === 'admin' && tokens !== undefined) {
      return ApiError.badRequest('不能修改管理员的 Token 额度', 'INVALID_REQUEST');
    }

    const user = await prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: targetId },
        data: {
          ...(name !== undefined && { name }),
          ...(role !== undefined && { role }),
          ...(status !== undefined && { status }),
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

      if (tokens !== undefined) {
        await setQuotaBalanceInTransaction(tx, {
          userId: targetId,
          availableUnits: tokens,
          requestId: `admin-adjust:${targetId}:${globalThis.crypto.randomUUID()}`,
          reason: '管理员调整用户可用额度',
        });
        return { ...updated, tokens };
      }

      return updated;
    });

    return createSuccessResponse({ user }, '更新成功');
  } catch (error) {
    if (error instanceof AuthError) {
      return error.code === 'UNAUTHORIZED'
        ? ApiError.unauthorized(error.message)
        : ApiError.forbidden(error.message);
    }
    return ApiError.internalError('更新用户失败');
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const adminId = await requireAdmin(req);
    const { id: targetId } = await params;

    if (targetId === adminId) {
      return ApiError.badRequest('不能删除自己的账号', 'INVALID_REQUEST');
    }

    const targetUser = await prisma.user.findUnique({
      where: { id: targetId },
      select: { id: true, role: true },
    });

    if (!targetUser) {
      return ApiError.notFound('用户不存在');
    }

    // 服务端硬保护（ADR-0079 决策 2）：管理员在任何删除路径下都不可被删除。
    // 此前本端点只拦「删自己」，不拦「删其他管理员」，管理员保护完全依赖界面
    // 隐藏按钮——绕开界面直接调用接口即可删除任意管理员。批量端点与单删端点
    // 必须共用同一套保护，否则防护形同虚设。
    if (targetUser.role === 'admin') {
      return ApiError.badRequest('不能删除管理员账号', 'INVALID_REQUEST');
    }

    // 删除走带保护的 deleteMany：保护条件落在 where，而非依赖调用方自觉
    await prisma.user.deleteMany({
      where: { id: targetId, role: 'user' },
    });

    return createSuccessResponse(null, '用户已删除');
  } catch (error) {
    if (error instanceof AuthError) {
      return error.code === 'UNAUTHORIZED'
        ? ApiError.unauthorized(error.message)
        : ApiError.forbidden(error.message);
    }
    return ApiError.internalError('删除用户失败');
  }
}
