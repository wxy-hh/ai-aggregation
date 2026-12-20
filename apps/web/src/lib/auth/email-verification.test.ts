import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeAuthRedis } from './__tests__/fake-auth-redis';

const mocks = vi.hoisted(() => ({
  redis: null as unknown as ReturnType<typeof createFakeAuthRedis>,
}));

vi.mock('@repo/redis', () => ({ getRedisClient: () => mocks.redis }));

import {
  EMAIL_DAILY_SEND_LIMIT,
  EmailVerificationUnavailableError,
  consumeEmailCode,
  consumeEmailDailyQuota,
  storeEmailCode,
} from './email-verification';

describe('email-verification（Lua 原子消费与日配额）', () => {
  beforeEach(() => {
    mocks.redis = createFakeAuthRedis();
  });

  it('并发消费同一正确验证码仅允许 1 次成功，杜绝重放', async () => {
    await storeEmailCode('register', 'alice@example.com', '654321');

    const results = await Promise.all([
      consumeEmailCode('register', 'alice@example.com', '654321'),
      consumeEmailCode('register', 'alice@example.com', '654321'),
      consumeEmailCode('register', 'alice@example.com', '654321'),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(mocks.redis.entries.has('verify:register:alice@example.com')).toBe(false);
  });

  it('错误验证码返回 false 并保留原码供重试', async () => {
    await storeEmailCode('bind', 'bob@example.com', '111222');

    expect(await consumeEmailCode('bind', 'bob@example.com', '000000')).toBe(false);
    expect(await consumeEmailCode('bind', 'bob@example.com', '111222')).toBe(true);
  });

  it('consumeEmailDailyQuota 原子累加并自动附带 TTL，超限返回 exceeded', async () => {
    for (let i = 0; i < EMAIL_DAILY_SEND_LIMIT; i += 1) {
      const res = await consumeEmailDailyQuota('quota@example.com');
      expect(res).toEqual({ status: 'allowed' });
    }

    const blocked = await consumeEmailDailyQuota('quota@example.com');
    expect(blocked).toMatchObject({ status: 'exceeded', retryAfter: expect.any(Number) });
    expect(await mocks.redis.ttl('auth:email-daily:quota@example.com')).toBeGreaterThan(0);

    // Lua 返回 ttl = 0 或非有限数时必须回退 86400 秒，防止客户端拿到 0 秒重发窗口
    const rawEval = mocks.redis.eval.bind(mocks.redis);
    mocks.redis.eval = async () => [EMAIL_DAILY_SEND_LIMIT + 1, 0];
    expect(await consumeEmailDailyQuota('ttl-zero@example.com')).toEqual({
      status: 'exceeded',
      retryAfter: 86400,
    });

    mocks.redis.eval = async () => [EMAIL_DAILY_SEND_LIMIT + 1, 'NaN'];
    expect(await consumeEmailDailyQuota('ttl-nan@example.com')).toEqual({
      status: 'exceeded',
      retryAfter: 86400,
    });
    mocks.redis.eval = rawEval;
  });

  it('Redis 不可用时 consumeEmailCode 抛 EmailVerificationUnavailableError，日配额返回 unavailable', async () => {
    mocks.redis.eval = async () => {
      throw new Error('ECONNREFUSED');
    };

    await expect(consumeEmailCode('register', 'err@example.com', '123456')).rejects.toBeInstanceOf(
      EmailVerificationUnavailableError
    );
    await expect(consumeEmailDailyQuota('err@example.com')).resolves.toEqual({
      status: 'unavailable',
    });
  });
});
