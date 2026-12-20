/**
 * 手动立即试跑单条飞书定时简报接口
 * POST /api/channels/feishu/subscriptions/[id]/run
 */

import { NextRequest } from 'next/server';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, ErrorCode, handleAuthError } from '@/lib/api/responses';
import { executeFeishuSubscriptionBriefing } from '@/app/api/channels/_lib/briefing-runner';

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getCurrentUser(req);
    const { id } = await context.params;

    const result = await executeFeishuSubscriptionBriefing({
      userId: user.id,
      subscriptionId: id,
      trigger: 'manual',
    });

    if (!result.ok) {
      if (result.code === 'SUBSCRIPTION_NOT_FOUND') {
        return ApiError.notFound(result.error);
      }
      return ApiError.badRequest(result.error, ErrorCode.INVALID_REQUEST, {
        code: result.code,
        autoPaused: result.autoPaused,
      });
    }

    const msg =
      result.status === 'approval_pending'
        ? '简报触发了外部写操作，已向飞书推送审批卡片等待确认'
        : '定时简报已推送至你的飞书，请注意查收';

    return createSuccessResponse(result, msg);
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[channels/subscriptions/run] 立即试跑失败:', error);
    return ApiError.internalError('立即试跑简报失败，请稍后重试');
  }
}
