import { NextRequest } from 'next/server';
import { authenticateUserProfile } from '@/lib/auth/request-auth';
import { toAuthUserDto } from '@/lib/auth/session';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';

export async function GET(req: NextRequest) {
  try {
    const user = await authenticateUserProfile(req);
    return createSuccessResponse({ user: toAuthUserDto(user) });
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    return ApiError.internalError('获取用户信息失败');
  }
}
