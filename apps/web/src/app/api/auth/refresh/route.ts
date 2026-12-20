import { NextRequest } from 'next/server';
import { ApiError, createSuccessResponse } from '@/lib/api/responses';
import { refreshUserSession } from '@/lib/auth/session';

export async function POST(_req: NextRequest) {
  try {
    const outcome = await refreshUserSession();

    if (!outcome.ok) {
      return outcome.status === 403
        ? ApiError.forbidden(outcome.message)
        : ApiError.unauthorized(outcome.message);
    }

    return createSuccessResponse({
      user: outcome.user,
      accessToken: outcome.accessToken,
    });
  } catch (error) {
    console.error('刷新令牌失败:', error);
    // 不向客户端透传底层异常细节，仅保留服务端日志
    return ApiError.internalError('刷新令牌失败，请稍后重试');
  }
}
