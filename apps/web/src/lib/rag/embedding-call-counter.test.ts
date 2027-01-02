import { describe, expect, it, vi } from 'vitest';
import { createEmbeddingCallCounter } from './embedding-call-counter';

describe('createEmbeddingCallCounter 向量化调用计数原语', () => {
  it('每次调用先计入尝试再执行底层函数，含失败抛错的调用也计入，且每次实例互不串扰', async () => {
    let calls = 0;
    const impl = vi.fn(async (q: string) => {
      calls += 1;
      if (q === 'fail') throw new Error('上游向量服务 503');
      return [1, 2, 3];
    });

    const c1 = createEmbeddingCallCounter(impl);
    const c2 = createEmbeddingCallCounter(impl);

    await c1.wrapped('ok');
    await c1.wrapped('ok2');
    await expect(c1.wrapped('fail')).rejects.toThrow('503');

    expect(c1.count()).toBe(3);
    expect(c2.count()).toBe(0);
    expect(calls).toBe(3);
  });
});
