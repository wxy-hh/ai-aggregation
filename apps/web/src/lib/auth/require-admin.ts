import { authenticateRequest } from '@/lib/auth/request-auth';

/**
 * 从请求头验证 JWT 并按数据库实时角色检查 admin 权限。
 * 非 admin 用户抛出 AuthError(FORBIDDEN)，未认证抛出 AuthError(UNAUTHORIZED)。
 */
export async function requireAdmin(req: Request): Promise<string> {
  const user = await authenticateRequest(req, { requireAdmin: true });
  return user.id;
}
