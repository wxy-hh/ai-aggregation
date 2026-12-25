/**
 * 发起飞书扫码一键创建应用会话接口
 * POST /api/channels/feishu/qr-session
 */

import { NextRequest } from 'next/server';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';
import { startFeishuQrSession } from '../../_lib/qr-session-manager';

export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser(req);
    const rawBody = await req.json().catch(() => ({})) as { includeDocsScopes?: unknown };
    const includeDocsScopes = rawBody?.includeDocsScopes === true;
    const session = await startFeishuQrSession(user.id, { includeDocsScopes });
    return createSuccessResponse(session);
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[channels/feishu/qr-session] 创建扫码会话失败:', error);
    return ApiError.internalError(
      error instanceof Error ? error.message : '发起飞书扫码授权失败，请稍后重试'
    );
  }
}
