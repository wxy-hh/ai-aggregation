import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  check: vi.fn(),
}));

vi.mock('@repo/redis', () => ({ getRedisClient: () => ({ 标记: '测试用 Redis' }) }));

vi.mock('@repo/shared/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@repo/shared/server')>();
  class FakeRateLimiter {
    check = mocks.check;
  }
  return { ...actual, RateLimiter: FakeRateLimiter };
});

import { FEATURE_RATE_LIMITS, enforceFeatureRateLimit } from './feature-rate-limit';

describe('rate-limit/enforce & feature-rate-limit', () => {
  beforeEach(() => {
    mocks.check.mockReset();
  });

  it('未超限放行返回 null', async () => {
    mocks.check.mockResolvedValueOnce({ allowed: true, remaining: 9, reset: 0, limit: 10 });
    const req = new NextRequest('http://localhost/api/events', { method: 'POST' });

    const res = await enforceFeatureRateLimit(req, FEATURE_RATE_LIMITS.productEvents, 'user_1');
    expect(res).toBeNull();
    expect(mocks.check).toHaveBeenCalledWith('user_1');
  });

  it('超限返回 429 与 retryAfter', async () => {
    const now = Math.floor(Date.now() / 1000);
    mocks.check.mockResolvedValueOnce({ allowed: false, remaining: 0, reset: now + 20, limit: 10 });
    const req = new NextRequest('http://localhost/api/events', { method: 'POST' });

    const res = await enforceFeatureRateLimit(req, FEATURE_RATE_LIMITS.productEvents, 'user_1');
    expect(res?.status).toBe(429);
    await expect(res?.json()).resolves.toMatchObject({
      errorCode: 'TOO_MANY_REQUESTS',
      details: { retryAfter: expect.any(Number) },
    });
  });

  it('限流设施不可用时返回 503', async () => {
    mocks.check.mockResolvedValueOnce({
      allowed: false,
      remaining: 0,
      reset: 0,
      limit: 10,
      reason: 'limiter-unavailable',
    });
    const req = new NextRequest('http://localhost/api/events', { method: 'POST' });

    const res = await enforceFeatureRateLimit(req, FEATURE_RATE_LIMITS.productEvents, 'user_1');
    expect(res?.status).toBe(503);
  });
});
