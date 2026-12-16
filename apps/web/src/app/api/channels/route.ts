/**
 * 消息渠道概览接口
 * GET /api/channels：返回当前用户的飞书绑定四态、实时健康与活跃知识库列表
 */

import { NextRequest } from 'next/server';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';
import { buildChannelsOverview } from './_lib/summary';

export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser(req);
    const overview = await buildChannelsOverview(user.id);
    return createSuccessResponse(overview);
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[channels] 获取消息渠道概览失败:', error);
    return ApiError.internalError('获取消息渠道状态失败，请稍后重试');
  }
}
