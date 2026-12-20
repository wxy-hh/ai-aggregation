import { NextRequest } from 'next/server';
import { createSuccessResponse } from '@/lib/api/responses';
import { revokeCurrentSession } from '@/lib/auth/session';

/**
 * POST /api/auth/logout
 * 清除 Cookie 与会话令牌。仅接受 POST：GET 登出会被第三方页面的图片标签/链接强制触发。
 * 返回 JSON 而非重定向，前端拿到结果后自行跳转登录页。
 */
export async function POST(_req: NextRequest) {
  await revokeCurrentSession();
  return createSuccessResponse(null, '已退出登录');
}
