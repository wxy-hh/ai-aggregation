import { NextRequest } from 'next/server';
import { prisma } from '@repo/db';
import { verifyPassword } from '@/lib/auth/password';
import { AUTH_USER_SELECT } from '@/lib/auth/request-auth';
import { issueUserSession, toAuthUserDto } from '@/lib/auth/session';
import { loginSchema } from '@/schemas/auth.schema';
import { ApiError, createSuccessResponse } from '@/lib/api/responses';
import { AUTH_RATE_LIMITS, enforceAuthRateLimit } from '@/lib/auth/rate-limit';
import { getClientIp } from '@/lib/auth/client-ip';
import {
  buildLoginAttemptKey,
  formatLockoutMessage,
  getLoginAttemptStore,
} from '@/lib/auth/login-lockout';

/** 用于账号不存在时对齐耗时，消除用户存在性时间侧信道 */
const DUMMY_BCRYPT_HASH = '$2b$12$C6UzMDM.H6dfI/f/IKxGhu67.K4B3hZ7e5E6fX5E6fX5E6fX5E6fW';

export async function POST(req: NextRequest) {
  try {
    // 先过 IP 级限流（fail-closed：限流设施故障时拒绝登录）
    const limited = await enforceAuthRateLimit(req, AUTH_RATE_LIMITS.login);
    if (limited) {
      return limited;
    }

    const body = await req.json();
    const parsed = loginSchema.safeParse(body);

    if (!parsed.success) {
      return ApiError.badRequest('请求参数错误', 'INVALID_REQUEST', {
        errors: parsed.error.flatten().fieldErrors,
      });
    }

    const { username, password } = parsed.data;
    const attemptKey = buildLoginAttemptKey(username, getClientIp(req));
    const attemptStore = getLoginAttemptStore();
    const now = Math.floor(Date.now() / 1000);

    const lock = await attemptStore.getLock(attemptKey);
    if (lock.lockedUntil && lock.lockedUntil > now) {
      // 锁定期内的尝试只拒绝：不校验密码，也不累计失败、不延长锁定（防锁定 DoS）
      const remaining = Math.max(0, lock.lockedUntil - now);
      return ApiError.accountLocked(formatLockoutMessage(remaining), { retryAfter: remaining });
    }

    const user = await prisma.user.findUnique({
      where: { username },
      select: {
        ...AUTH_USER_SELECT,
        passwordHash: true,
        status: true,
      },
    });

    // 无论账号是否存在都执行一次密码比对，保持同一响应时间与错误信息
    const passwordMatches = await verifyPassword(
      password,
      user?.passwordHash || DUMMY_BCRYPT_HASH
    );
    const valid = Boolean(user && user.passwordHash && passwordMatches);

    if (!user || !valid) {
      const failure = await attemptStore.recordFailure(attemptKey);
      if (failure.lockedUntil) {
        const remaining = Math.max(0, failure.lockedUntil - now);
        return ApiError.accountLocked(formatLockoutMessage(remaining), { retryAfter: remaining });
      }
      return ApiError.unauthorized('用户名或密码错误');
    }

    if (user.status === 'disabled') {
      return ApiError.forbidden('账号已被停用，请联系管理员');
    }

    // 登录成功清零失败计数
    await attemptStore.clear(attemptKey);

    const { accessToken } = await issueUserSession(user.id, user.role);

    return createSuccessResponse({
      user: toAuthUserDto(user),
      accessToken,
    });
  } catch (error) {
    console.error('登录失败:', error);
    // 不向客户端透传底层异常细节，仅保留服务端日志
    return ApiError.internalError('登录失败，请稍后重试');
  }
}
