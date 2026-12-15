/**
 * 认证测试共享内存假 Redis 适配器。
 * 模拟 get/set/del/incr/expire/ttl 以及验证码消费、邮箱日配额与登录锁定用到的 eval 原子脚本。
 */
export function createFakeAuthRedis() {
  const entries = new Map<string, { value: string; expireAt: number | null }>();
  const nowMs = () => Date.now();

  const readValid = (key: string) => {
    const entry = entries.get(key);
    if (!entry) return null;
    if (entry.expireAt !== null && entry.expireAt <= nowMs()) {
      entries.delete(key);
      return null;
    }
    return entry;
  };

  return {
    entries,
    async get(key: string): Promise<string | null> {
      return readValid(key)?.value ?? null;
    },
    async set(key: string, value: string, _mode?: string, seconds?: number): Promise<string> {
      entries.set(key, {
        value,
        expireAt: typeof seconds === 'number' ? nowMs() + seconds * 1000 : null,
      });
      return 'OK';
    },
    async del(key: string): Promise<number> {
      return entries.delete(key) ? 1 : 0;
    },
    async incr(key: string): Promise<number> {
      const current = readValid(key);
      const next = (current ? Number(current.value) : 0) + 1;
      entries.set(key, { value: String(next), expireAt: current?.expireAt ?? null });
      return next;
    },
    async expire(key: string, seconds: number): Promise<number> {
      const current = readValid(key);
      if (!current) return 0;
      current.expireAt = nowMs() + seconds * 1000;
      return 1;
    },
    async ttl(key: string): Promise<number> {
      const current = readValid(key);
      if (!current) return -2;
      if (current.expireAt === null) return -1;
      return Math.max(1, Math.ceil((current.expireAt - nowMs()) / 1000));
    },
    async eval(script: string, _numkeys: number, ...args: Array<string | number>): Promise<unknown> {
      const key = String(args[0]);

      // 1. 验证码原子比对并删除脚本
      if (script.includes("redis.call('DEL', KEYS[1])") && script.includes('ARGV[1]')) {
        const expectedHash = String(args[1]);
        const current = readValid(key);
        if (!current || current.value !== expectedHash) {
          return 0;
        }
        entries.delete(key);
        return 1;
      }

      // 2. 单邮箱日发码配额原子递增 + TTL 脚本
      if (script.includes("redis.call('INCR', KEYS[1])")) {
        const windowSec = Number(args[1]);
        const current = readValid(key);
        const count = (current ? Number(current.value) : 0) + 1;
        const expireAt =
          count === 1 || !current?.expireAt ? nowMs() + windowSec * 1000 : current.expireAt;
        entries.set(key, { value: String(count), expireAt });
        const ttl = Math.max(1, Math.ceil((expireAt - nowMs()) / 1000));
        return [count, ttl];
      }

      // 3. 登录失败锁定原子更新脚本（锁定期内不累计不延长）
      if (script.includes('lockedUntil') && script.includes('lockSeconds')) {
        const nowSec = Number(args[1]);
        const threshold = Number(args[2]);
        const baseSec = Number(args[3]);
        const maxSec = Number(args[4]);
        const ttlSec = Number(args[5]);

        const raw = readValid(key)?.value;
        let failures = 0;
        let lockedUntil: number | null = null;
        if (raw) {
          try {
            const parsed = JSON.parse(raw) as { failures?: number; lockedUntil?: number | null };
            if (typeof parsed.failures === 'number') failures = parsed.failures;
            if (typeof parsed.lockedUntil === 'number') lockedUntil = parsed.lockedUntil;
          } catch {
            // 忽略坏数据
          }
        }

        if (lockedUntil !== null && lockedUntil > nowSec) {
          return JSON.stringify({ failures, lockedUntil, lockSeconds: 0 });
        }

        failures += 1;
        let lockSeconds = 0;
        if (failures >= threshold) {
          lockSeconds = Math.min(baseSec * 2 ** (failures - threshold), maxSec);
        }
        const nextLockedUntil = lockSeconds > 0 ? nowSec + lockSeconds : null;

        entries.set(key, {
          value: JSON.stringify({ failures, lockedUntil: nextLockedUntil }),
          expireAt: nowMs() + ttlSec * 1000,
        });

        return JSON.stringify({ failures, lockedUntil: nextLockedUntil, lockSeconds });
      }

      throw new Error(`未模拟的 Lua 脚本: ${script.slice(0, 60)}`);
    },
  };
}
