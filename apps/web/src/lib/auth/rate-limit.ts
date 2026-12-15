import type { NextRequest } from 'next/server';
import { type RateLimitFailureMode, RateLimiter } from '@repo/shared/server';
import {
  enforceRateLimit,
  getRateLimiter,
  type RateLimitRuleConfig,
} from '@/lib/rate-limit/enforce';

/** 认证路由的限流配置（键为客户端 IP，窗口内计数） */
export type AuthRateLimitConfig = RateLimitRuleConfig;

/**
 * 认证路由限流阈值表（只保留认证与账号安全入口）。
 * 登录/重置密码 10 次每分钟、注册/忘记密码/发送验证码 5 次每分钟、绑定邮箱校验 10 次每分钟。
 */
export const AUTH_RATE_LIMITS = {
  login: { prefix: 'auth:login', window: 60, limit: 10 },
  register: { prefix: 'auth:register', window: 60, limit: 5 },
  forgotPassword: { prefix: 'auth:forgot-password', window: 60, limit: 5 },
  resetPassword: { prefix: 'auth:reset-password', window: 60, limit: 10 },
  emailSendCode: { prefix: 'auth:email-send-code', window: 60, limit: 5 },
  emailBindVerify: { prefix: 'auth:email-bind-verify', window: 60, limit: 10 },
} as const satisfies Record<string, AuthRateLimitConfig>;

/**
 * 认证接口限流设施故障（Redis 异常/超时）时的处置模式。
 *
 * 默认 closed：认证防线不因基础设施抖动而自动消失（拒绝请求并返回 503）。
 * AUTH_RATE_LIMIT_FAILURE_MODE=open 为运维应急放行开关——仅在 Redis 长时间故障、
 * 需要临时恢复登录能力时使用，用完应立刻改回默认值。
 */
export function resolveAuthRateLimitFailureMode(): RateLimitFailureMode {
  return process.env.AUTH_RATE_LIMIT_FAILURE_MODE === 'open' ? 'open' : 'closed';
}

export function getAuthRateLimiter(config: AuthRateLimitConfig): RateLimiter {
  return getRateLimiter(config, resolveAuthRateLimitFailureMode());
}

/**
 * 认证请求限流检查（支持客户端 IP 或用户 ID 级限流）。
 */
export async function enforceAuthRateLimit(
  req: NextRequest,
  config: AuthRateLimitConfig,
  keyOverride?: string
): Promise<Response | null> {
  return enforceRateLimit(req, config, {
    keyOverride,
    failureMode: resolveAuthRateLimitFailureMode(),
    logLabel: 'auth',
  });
}
