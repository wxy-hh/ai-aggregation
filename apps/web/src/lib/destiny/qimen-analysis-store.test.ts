import { describe, expect, it } from 'vitest';
import { QimenAnalysisStore } from '@repo/redis';

function createMemoryRedis() {
  const kv = new Map<string, string>();
  const hashes = new Map<string, Record<string, string>>();
  const multiChain: Array<() => void> = [];
  return {
    async get(key: string) { return kv.get(key) ?? null; },
    async hget(key: string, field: string) { return hashes.get(key)?.[field] ?? null; },
    async hgetall(key: string) { return hashes.get(key) ?? {}; },
    multi() {
      const ops = {
        hset: (key: string, obj: Record<string, string>) => { multiChain.push(() => hashes.set(key, { ...(hashes.get(key) ?? {}), ...obj })); return ops; },
        set: (key: string, val: string) => { multiChain.push(() => kv.set(key, val)); return ops; },
        expire: () => ops,
        hdel: () => ops,
        exec: async () => { while (multiChain.length) multiChain.shift()!(); return []; },
      };
      return ops;
    },
  };
}

describe('QimenAnalysisStore 归属存储（US-10）', () => {
  it('initializeAnalysis 携带 userId 时写入独立 owner key，且 getAllStatuses 不混入 userId', async () => {
    const redis = createMemoryRedis();
    const store = new QimenAnalysisStore(redis as never);
    await store.initializeAnalysis('task_123', 'user_xyz');
    expect(await store.getOwnerId('task_123')).toBe('user_xyz');
    const statuses = await store.getAllStatuses('task_123');
    expect(statuses).not.toBeNull();
    expect('userId' in statuses!).toBe(false);
  });

  it('不传 userId 的历史初始化方式不写入 owner key，getOwnerId 返回 null', async () => {
    const redis = createMemoryRedis();
    const store = new QimenAnalysisStore(redis as never);
    await store.initializeAnalysis('task_legacy');
    expect(await store.getOwnerId('task_legacy')).toBeNull();
  });
});
