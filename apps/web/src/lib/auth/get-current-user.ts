/**
 * 获取当前请求用户上下文。
 *
 * 内部直连单次查库请求鉴权深模块，校验 JWT 后仅查询一次数据库，
 * 避免路由层重复查库，同时保证停用账号实时拦截。
 */

import {
  authenticateRequest,
  type AuthenticatedUserContext,
} from '@/lib/auth/request-auth';

export type UserContext = AuthenticatedUserContext;

/**
 * 返回包含默认字段的当前用户上下文（单次查库）。
 */
export async function getCurrentUser(req: Request): Promise<UserContext> {
  return authenticateRequest(req);
}
