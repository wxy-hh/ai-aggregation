import { prisma } from '@repo/db';
import { AuthError } from '@/lib/auth/errors';
import { verifyAccessToken } from '@/lib/auth/jwt';

/**
 * 请求级认证上下文。
 */
export interface AuthenticatedUserContext {
  id: string;
  role: string;
  status: string;
  tokens?: number;
}

/**
 * 前端展示与会话引导共用的标准 User 投影字段。
 */
export const AUTH_USER_SELECT = {
  id: true,
  username: true,
  email: true,
  name: true,
  avatar: true,
  role: true,
  tokens: true,
  memorySearchEnabled: true,
  emailVerified: true,
  createdAt: true,
} as const;

export interface AuthUserProfile {
  id: string;
  username: string;
  email: string | null;
  name: string | null;
  avatar: string | null;
  role: string;
  tokens: number;
  memorySearchEnabled: boolean;
  emailVerified: Date | null;
  createdAt: Date;
}

function extractBearerUserId(req: Request): string {
  const authHeader = req.headers.get('authorization');

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new AuthError('缺少认证令牌', 'UNAUTHORIZED');
  }

  const token = authHeader.slice(7);

  try {
    const payload = verifyAccessToken(token);
    return payload.userId;
  } catch {
    throw new AuthError('登录已过期，请重新登录', 'UNAUTHORIZED');
  }
}

/**
 * 服务端单次查库请求鉴权深模块。
 *
 * - 校验 Bearer JWT 签名与过期时间
 * - 仅查询一次 `users` 表获取实时 `role` 与 `status`
 * - 账号不存在抛出 UNAUTHORIZED，账号被停用抛出 FORBIDDEN
 * - `requireAdmin` 时以数据库实时 `user.role` 为准，消除 JWT 过时角色导致的提权延迟或越权窗口
 */
export async function authenticateRequest(
  req: Request,
  options?: { requireAdmin?: boolean }
): Promise<AuthenticatedUserContext> {
  const userId = extractBearerUserId(req);

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      role: true,
      status: true,
      tokens: true,
    },
  });

  if (!user) {
    throw new AuthError('用户不存在', 'UNAUTHORIZED');
  }

  if (user.status === 'disabled') {
    throw new AuthError('账号已被停用，请联系管理员', 'FORBIDDEN');
  }

  if (options?.requireAdmin && user.role !== 'admin') {
    throw new AuthError('无权访问：需要管理员权限', 'FORBIDDEN');
  }

  return {
    ...user,
    id: user.id ?? userId,
  };
}

/**
 * 单次查库获取当前已认证用户的完整资料（供 `/api/auth/me` 使用）。
 */
export async function authenticateUserProfile(req: Request): Promise<AuthUserProfile> {
  const userId = extractBearerUserId(req);

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      ...AUTH_USER_SELECT,
      status: true,
    },
  });

  if (!user) {
    throw new AuthError('用户不存在', 'UNAUTHORIZED');
  }

  if (user.status === 'disabled') {
    throw new AuthError('账号已被停用，请联系管理员', 'FORBIDDEN');
  }

  const { status: _status, ...profile } = user;
  return profile;
}
