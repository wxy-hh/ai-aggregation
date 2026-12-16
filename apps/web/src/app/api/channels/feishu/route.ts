/**
 * 飞书渠道配置更新与解绑接口
 * - PATCH  /api/channels/feishu：实时更新默认入库知识库与私聊纯净气泡开关
 * - DELETE /api/channels/feishu：解绑飞书应用并通知 Worker 关闭长连接
 */

import { NextRequest } from 'next/server';
import {
  countWeeklyChannelIngestDocs,
  deleteUserChannelBinding,
  getUserChannelBinding,
  prisma,
  updateUserChannelBindingConfig,
} from '@repo/db';
import { updateFeishuChannelConfigSchema } from '@repo/shared';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';
import { publishFeishuBindingEvent, readFeishuBindingHealth } from '../_lib/binding-sync';
import { toFeishuChannelSummary } from '../_lib/summary';

export async function PATCH(req: NextRequest) {
  try {
    const user = await getCurrentUser(req);

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return ApiError.badRequest('请求体格式不正确');
    }

    const parsed = updateFeishuChannelConfigSchema.safeParse(body);
    if (!parsed.success) {
      const msg = parsed.error.errors[0]?.message || '渠道配置参数无效';
      return ApiError.badRequest(msg);
    }

    if (typeof parsed.data.defaultKbId === 'string') {
      const kb = await prisma.knowledgeBase.findFirst({
        where: {
          id: parsed.data.defaultKbId,
          userId: user.id,
          status: 'active',
        },
        select: { id: true },
      });
      if (!kb) {
        return ApiError.notFound('指定的默认知识库不存在或无权限');
      }
    }

    const updated = await updateUserChannelBindingConfig(user.id, 'feishu', {
      ...(parsed.data.defaultKbId !== undefined ? { defaultKbId: parsed.data.defaultKbId } : {}),
      ...(parsed.data.p2pPlainTextBubble !== undefined
        ? { p2pPlainTextBubble: parsed.data.p2pPlainTextBubble }
        : {}),
    });

    if (!updated) {
      return ApiError.notFound('尚未绑定飞书渠道');
    }

    const [heartbeat, weeklyCount] = await Promise.all([
      readFeishuBindingHealth(updated.id),
      countWeeklyChannelIngestDocs(user.id, 'feishu'),
    ]);

    return createSuccessResponse(
      { feishu: toFeishuChannelSummary(updated, heartbeat, weeklyCount) },
      '飞书渠道配置已保存'
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[channels/feishu] 更新配置失败:', error);
    return ApiError.internalError('保存飞书配置失败，请稍后重试');
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const user = await getCurrentUser(req);
    const existing = await getUserChannelBinding(user.id, 'feishu');
    if (!existing) {
      return ApiError.notFound('尚未绑定飞书渠道');
    }

    await deleteUserChannelBinding(user.id, 'feishu');
    await publishFeishuBindingEvent({
      action: 'delete',
      bindingId: existing.id,
      userId: user.id,
      at: Date.now(),
    });

    return createSuccessResponse({ unbound: true }, '已解绑飞书渠道');
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[channels/feishu] 解绑失败:', error);
    return ApiError.internalError('解绑飞书渠道失败，请稍后重试');
  }
}
