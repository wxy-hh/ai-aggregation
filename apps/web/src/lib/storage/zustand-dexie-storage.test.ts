import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createDexieStorage } from './zustand-dexie-storage';

let dbSeq = 0;
function freshDbName(): string {
  dbSeq += 1;
  return `test-dexie-storage-${dbSeq}`;
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('createDexieStorage 条件迁移', () => {
  it('IndexedDB 已有值时忽略 localStorage 旧键，不覆盖库', async () => {
    const storage = createDexieStorage(freshDbName());
    await storage.setItem('k', 'from-db');
    localStorage.setItem('k', 'from-local');

    expect(await storage.getItem('k')).toBe('from-db');
    // 旧键不被清理也不被写回库；下次仍然以库为准
    expect(localStorage.getItem('k')).toBe('from-local');
    expect(await storage.getItem('k')).toBe('from-db');
  });

  it('库为空且 localStorage 有值时迁入 IndexedDB 并移除旧键', async () => {
    const storage = createDexieStorage(freshDbName());
    localStorage.setItem('k', 'legacy');

    expect(await storage.getItem('k')).toBe('legacy');
    expect(localStorage.getItem('k')).toBeNull();
    // 第二次读取直接命中库
    expect(await storage.getItem('k')).toBe('legacy');
  });

  it('库为空且 localStorage 无值时返回 null', async () => {
    const storage = createDexieStorage(freshDbName());
    expect(await storage.getItem('k')).toBeNull();
  });

  it('migrateFromLocalStorage=false 时不读也不删 localStorage 旧键', async () => {
    const storage = createDexieStorage(freshDbName(), false);
    localStorage.setItem('k', 'legacy');

    expect(await storage.getItem('k')).toBeNull();
    expect(localStorage.getItem('k')).toBe('legacy');
  });
});
