import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * 读 IndexedDB 失败的分支无法用 fake-indexeddb 稳定复现（Dexie 会自动重连），
 * 这里用最小 Dexie 替身精确控制 get 抛错，验证「失败时返回 null 且不盲写」。
 */
const control = vi.hoisted(() => ({
  failGet: true,
  putCalls: [] as Array<{ id: string; value: string }>,
}));

vi.mock('dexie', () => {
  class FakeDB {
    kv = {
      get: async (_name: string) => {
        if (control.failGet) throw new Error('boom');
        return undefined;
      },
      put: async (row: { id: string; value: string }) => {
        control.putCalls.push(row);
      },
      delete: async () => {},
    };
    version() {
      return this;
    }
    stores() {
      return this;
    }
  }
  return { default: FakeDB };
});

import { createDexieStorage } from './zustand-dexie-storage';

beforeEach(() => {
  control.failGet = true;
  control.putCalls = [];
  localStorage.clear();
});

describe('createDexieStorage 读失败降级', () => {
  it('读库抛错时返回 null，且不回退读取 localStorage 覆盖库', async () => {
    localStorage.setItem('k', 'legacy');
    const storage = createDexieStorage('db-read-fail');

    expect(await storage.getItem('k')).toBeNull();
    // 没有发生迁移写入，旧键保持原样
    expect(control.putCalls).toEqual([]);
    expect(localStorage.getItem('k')).toBe('legacy');
  });
});
