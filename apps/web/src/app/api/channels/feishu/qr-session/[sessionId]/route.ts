/**
 * 飞书扫码授权状态轮询接口（严格按 userId 隔离，越权/过期不存在返 404）
 * GET /api/channels/feishu/qr-session/[sessionId]
 */

import { NextRequest } from 'next/server';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';
import { getFeishuQrSession } from '../../../_lib/qr-session-manager';

interface RouteContext {
  params: Promise<{ sessionId: string }>;
}

export async function GET(req: NextRequest, context: RouteContext) {
  try {
    const user = await getCurrentUser(req);
    const { sessionId } = await context.params;
    const status = getFeishuQrSession(sessionId, user.id);

    if (!status) {
      return ApiError.notFound('扫码会话不存在或已失效，请刷新二维码');
    }

    return createSuccessResponse(status);
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[channels/feishu/qr-session] 轮询扫码状态失败:', error);
    return ApiError.internalError('查询扫码状态失败，请稍后重试');
  }
}
