import { authenticateRequest } from '@/lib/auth/request-auth';

/**
 * 从请求头 Authorization: Bearer <token> 中提取并验证 JWT，返回 userId。
 * 内部收敛至单次查库鉴权深模块，已停用用户将抛出 FORBIDDEN 错误。
 */
export async function requireAuth(req: Request): Promise<string> {
  const user = await authenticateRequest(req);
  return user.id;
}
