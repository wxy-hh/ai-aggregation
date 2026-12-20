/**
 * 单条飞书定时简报订阅更新与删除接口
 * - PATCH  /api/channels/feishu/subscriptions/[id]：暂停、恢复或修改推送周期与指令
 * - DELETE /api/channels/feishu/subscriptions/[id]：永久删除订阅
 */

import { NextRequest } from 'next/server';
import {
  deleteUserChannelSubscription,
  updateUserChannelSubscription,
} from '@repo/db';
import { updateChannelSubscriptionSchema } from '@repo/shared';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';
import { toChannelSubscriptionSummary } from '@/app/api/channels/_lib/summary';

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getCurrentUser(req);
    const { id } = await context.params;
    const rawBody = await req.json().catch(() => null);
    if (!rawBody || typeof rawBody !== 'object') {
      return ApiError.badRequest('请求体格式不正确');
    }

    const parsed = updateChannelSubscriptionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return ApiError.badRequest(parsed.error.errors[0]?.message || '订阅更新参数无效');
    }

    const updated = await updateUserChannelSubscription(user.id, id, {
      ...parsed.data,
      ...(parsed.data.status === 'paused' ? { pauseReason: '用户在渠道页手动暂停' } : {}),
    });
    if (!updated) {
      return ApiError.notFound('定时简报不存在或无权限操作');
    }

    return createSuccessResponse(
      { subscription: toChannelSubscriptionSummary(updated) },
      parsed.data.status === 'paused'
        ? '已暂停该定时简报'
        : parsed.data.status === 'active'
          ? '已恢复该定时简报'
          : '定时简报已更新'
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[channels/subscriptions] 更新订阅失败:', error);
    return ApiError.internalError('更新定时简报失败，请稍后重试');
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getCurrentUser(req);
    const { id } = await context.params;
    const deleted = await deleteUserChannelSubscription(user.id, id);
    if (!deleted) {
      return ApiError.notFound('定时简报不存在或无权限操作');
    }
    return createSuccessResponse({ deleted: true }, '已删除该定时简报');
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[channels/subscriptions] 删除订阅失败:', error);
    return ApiError.internalError('删除定时简报失败，请稍后重试');
  }
}
