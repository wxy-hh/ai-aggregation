import type { NextRequest } from 'next/server';
import { RateLimiter, type RateLimitFailureMode } from '@repo/shared/server';
import { getRedisClient } from '@repo/redis';
import { ApiError } from '@/lib/api/responses';
import { getClientIp } from '@/lib/auth/client-ip';

/** 路由限流配置 */
export interface RateLimitRuleConfig {
  /** 限流键前缀（区分路由） */
  prefix: string;
  /** 时间窗口（秒） */
  window: number;
  /** 窗口内允许的最大请求数 */
  limit: number;
}

/** 按「前缀 + 故障模式」缓存限流器实例：复用进程内唯一 Redis 连接，避免每次请求新建连接 */
const limitersByPrefix = new Map<string, RateLimiter>();

export function getRateLimiter(
  config: RateLimitRuleConfig,
  failureMode: RateLimitFailureMode
): RateLimiter {
  const cacheKey = `${config.prefix}:${failureMode}`;
  const cached = limitersByPrefix.get(cacheKey);
  if (cached) {
    return cached;
  }

  const limiter = new RateLimiter(getRedisClient(), {
    window: config.window,
    limit: config.limit,
    prefix: config.prefix,
    failureMode,
  });
  limitersByPrefix.set(cacheKey, limiter);
  return limiter;
}

/**
 * 通用请求限流检查（支持客户端 IP 或用户 ID 级限流）。
 *
 * 返回错误响应表示应中断请求；返回 null 表示放行。
 * 映射规则：设施故障（limiter-unavailable）→ 503；正常超限 → 429 + 剩余等待秒数。
 */
export async function enforceRateLimit(
  req: NextRequest,
  config: RateLimitRuleConfig,
  options?: {
    keyOverride?: string;
    failureMode?: RateLimitFailureMode;
    logLabel?: string;
  }
): Promise<Response | null> {
  const failureMode: RateLimitFailureMode = options?.failureMode ? options.failureMode : 'closed';
  const logLabel = options?.logLabel ? options.logLabel : 'rate-limit';

  let limiter: RateLimiter;
  try {
    limiter = getRateLimiter(config, failureMode);
  } catch (error) {
    console.error(`[${logLabel}] 创建限流器失败:`, error instanceof Error ? error.message : error);
    return ApiError.serviceUnavailable('服务暂不可用，请稍后再试');
  }

  const key = options?.keyOverride || getClientIp(req);
  const result = await limiter.check(key);

  if (result.allowed) {
    return null;
  }

  if (result.reason === 'limiter-unavailable') {
    return ApiError.serviceUnavailable('服务暂不可用，请稍后再试');
  }

  return ApiError.tooManyRequests('请求过于频繁，请稍后再试', {
    retryAfter: Math.max(0, result.reset - Math.floor(Date.now() / 1000)),
  });
}
