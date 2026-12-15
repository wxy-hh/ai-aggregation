import { prisma } from '@repo/db';
import {
  REFRESH_TOKEN_EXPIRES,
  clearRefreshTokenCookie,
  generateRefreshToken,
  getRefreshTokenFromCookie,
  hashRefreshToken,
  setRefreshTokenCookie,
  signAccessToken,
} from '@/lib/auth/jwt';
import {
  AUTH_USER_SELECT,
  type AuthUserProfile,
} from '@/lib/auth/request-auth';

/** 滑动续期阈值：剩余有效期不足总时长的一半（默认 15 天）时顺延过期时间 */
const REFRESH_SLIDING_THRESHOLD_MS = Math.floor((REFRESH_TOKEN_EXPIRES * 1000) / 2);

/** 客户端消费的标准 User DTO */
export interface AuthUserDto {
  id: string;
  username: string;
  email: string | null;
  name: string | null;
  avatar: string | null;
  role: string;
  tokens: number;
  memorySearchEnabled: boolean;
  emailVerified: string | null;
  createdAt: string;
}

/** 将数据库用户投影为前后端统一的标准 DTO */
export function toAuthUserDto(user: {
  id: string;
  username: string;
  email?: string | null;
  name?: string | null;
  avatar?: string | null;
  role: string;
  tokens?: number;
  memorySearchEnabled?: boolean;
  emailVerified?: Date | string | null;
  createdAt?: Date | string | null;
}): AuthUserDto {
  const emailVerified =
    user.emailVerified instanceof Date
      ? user.emailVerified.toISOString()
      : typeof user.emailVerified === 'string'
        ? user.emailVerified
        : null;
  const createdAt =
    user.createdAt instanceof Date
      ? user.createdAt.toISOString()
      : typeof user.createdAt === 'string'
        ? user.createdAt
        : new Date(0).toISOString();

  return {
    id: user.id,
    username: user.username,
    email: typeof user.email === 'string' ? user.email : null,
    name: typeof user.name === 'string' ? user.name : null,
    avatar: typeof user.avatar === 'string' ? user.avatar : null,
    role: user.role,
    tokens: typeof user.tokens === 'number' ? user.tokens : 0,
    memorySearchEnabled: Boolean(user.memorySearchEnabled),
    emailVerified,
    createdAt,
  };
}

/**
 * 为已认证用户签发完整会话（Access Token + Refresh Token 摘要落库 + httpOnly Cookie）。
 * 统一服务账密登录、注册与第三方 OAuth 回调。
 */
export async function issueUserSession(
  userId: string,
  role: string
): Promise<{ accessToken: string; expiresAt: Date }> {
  const accessToken = signAccessToken(userId, role);
  const refreshToken = generateRefreshToken();
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_EXPIRES * 1000);

  await prisma.refreshToken.create({
    // 库中只存摘要，明文仅存在于 httpOnly cookie
    data: {
      userId,
      token: hashRefreshToken(refreshToken),
      expiresAt,
    },
  });

  await setRefreshTokenCookie(refreshToken, expiresAt);
  return { accessToken, expiresAt };
}

export type RefreshSessionOutcome =
  | { ok: true; user: AuthUserDto; accessToken: string }
  | { ok: false; status: 401 | 403; message: string };

/**
 * 幂等刷新 + 滑动续期（单次查库同时取回 User 投影）。
 *
 * - 校验 httpOnly cookie 中的 refresh_token 摘要
 * - 永不更换 refresh_token 明文、不删除仍有效的旧令牌，从物理上消除并发刷新的抹除竞态
 * - 剩余有效期不足阈值（默认 15 天）时顺延 expiresAt 并刷新 Cookie 过期时间
 */
export async function refreshUserSession(): Promise<RefreshSessionOutcome> {
  const token = await getRefreshTokenFromCookie();
  if (!token) {
    return { ok: false, status: 401, message: '缺少刷新令牌' };
  }

  const record = await prisma.refreshToken.findUnique({
    where: { token: hashRefreshToken(token) },
    include: {
      user: {
        select: {
          ...AUTH_USER_SELECT,
          status: true,
        },
      },
    },
  });

  const now = new Date();

  if (!record || record.expiresAt < now) {
    if (record) {
      await prisma.refreshToken.deleteMany({ where: { id: record.id } });
    }
    await clearRefreshTokenCookie();
    return { ok: false, status: 401, message: '刷新令牌已过期，请重新登录' };
  }

  if (!record.user) {
    await prisma.refreshToken.deleteMany({ where: { id: record.id } });
    await clearRefreshTokenCookie();
    return { ok: false, status: 401, message: '用户不存在' };
  }

  if (record.user.status === 'disabled') {
    await prisma.refreshToken.deleteMany({ where: { id: record.id } });
    await clearRefreshTokenCookie();
    return { ok: false, status: 403, message: '账号已被停用，请联系管理员' };
  }

  // 滑动续期：临近过期半程时顺延过期时间，保持同一令牌值与摘要幂等
  const remainingMs = record.expiresAt.getTime() - now.getTime();
  if (remainingMs < REFRESH_SLIDING_THRESHOLD_MS) {
    const nextExpiresAt = new Date(now.getTime() + REFRESH_TOKEN_EXPIRES * 1000);
    await prisma.refreshToken.update({
      where: { id: record.id },
      data: { expiresAt: nextExpiresAt },
    });
    await setRefreshTokenCookie(token, nextExpiresAt);
  }

  const accessToken = signAccessToken(record.user.id, record.user.role);
  const { status: _status, ...profile } = record.user;

  return {
    ok: true,
    user: toAuthUserDto(profile),
    accessToken,
  };
}

/**
 * 吊销当前请求的刷新会话并清除 Cookie。
 */
export async function revokeCurrentSession(): Promise<void> {
  let token: string | undefined;

  try {
    token = await getRefreshTokenFromCookie();
  } catch {
    // 读取 Cookie 失败不影响登出
  }

  try {
    await clearRefreshTokenCookie();
  } catch {
    // Cookie 清除失败继续执行
  }

  if (token) {
    try {
      await prisma.refreshToken.deleteMany({ where: { token: hashRefreshToken(token) } });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        !message.includes('refresh_tokens') &&
        !message.includes("Can't reach database server") &&
        !message.includes('P2021')
      ) {
        console.error('登出清理 refresh token 失败:', message);
      }
    }
  }
}
