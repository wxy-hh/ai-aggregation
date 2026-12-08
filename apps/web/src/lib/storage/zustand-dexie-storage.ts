'use client';

/**
 * Zustand Persist 的 IndexedDB 存储适配器
 *
 * 基于 Dexie.js，替换 localStorage，解决 QuotaExceededError。
 * IndexedDB 存储上限远超 localStorage（~5MB），适合存储大量历史记录。
 *
 * 用法（配合 createJSONStorage）:
 *   import { persist, createJSONStorage } from 'zustand/middleware';
 *   import { createDexieStorage } from '@/lib/storage/zustand-dexie-storage';
 *
 *   persist(
 *     (set, get) => ({ ... }),
 *     {
 *       name: 'my-store',
 *       storage: createJSONStorage(() => createDexieStorage('my-db-name')),
 *     }
 *   )
 */

import Dexie, { type Table } from 'dexie';

// ==================== Dexie 数据库 ====================

class ZustandPersistDB extends Dexie {
  kv!: Table<{ id: string; value: string }>;

  constructor(dbName: string) {
    super(dbName);
    this.version(1).stores({
      kv: 'id',
    });
  }
}

// ==================== 存储适配器 ====================

/**
 * zustand StateStorage 接口（字符串级别，由 createJSONStorage 负责 JSON 序列化）
 */
interface DexieStateStorage {
  getItem: (name: string) => Promise<string | null>;
  setItem: (name: string, value: string) => Promise<void>;
  removeItem: (name: string) => Promise<void>;
}

/**
 * 创建基于 Dexie 的 string-level 存储适配器
 * 需配合 zustand 的 createJSONStorage 使用
 *
 * @param dbName - IndexedDB 数据库名称
 * @param migrateFromLocalStorage - 是否自动从 localStorage 迁移旧数据（默认 true）
 */
export function createDexieStorage(
  dbName: string,
  migrateFromLocalStorage = true,
): DexieStateStorage {
  let db: ZustandPersistDB | null = null;

  const getDb = (): ZustandPersistDB | null => {
    // SSR 环境没有 indexedDB，new Dexie() 会同步抛 MissingAPIError 并触发 unhandledRejection。
    // 服务端统一返回 null 让上层降级为 no-op；zustand persist 在客户端水合时会重新执行。
    if (typeof indexedDB === 'undefined') {
      return null;
    }
    if (!db) {
      db = new ZustandPersistDB(dbName);
    }
    return db;
  };

  return {
    getItem: async (name: string): Promise<string | null> => {
      const database = getDb();
      if (!database) return null;

      // IndexedDB 优先：库中已有值就直接返回，绝不因 localStorage 残留旧键而覆盖。
      // 读库失败时保持降级为 null，也不得回退去读 localStorage 再写回，否则重新引入盲写。
      let item: { id: string; value: string } | undefined;
      try {
        item = await database.kv.get(name);
      } catch (error) {
        console.warn('[DexieStorage] 读取 IndexedDB 失败，本次降级为 null:', error);
        return null;
      }
      if (item?.value != null) return item.value;

      // 仅当库为空时才做一次性迁移：localStorage → IndexedDB
      if (!migrateFromLocalStorage || typeof localStorage === 'undefined') {
        return null;
      }

      let localValue: string | null = null;
      try {
        localValue = localStorage.getItem(name);
      } catch {
        // localStorage 不可用（隐私模式等），忽略
        return null;
      }
      if (!localValue) return null;

      try {
        await database.kv.put({ id: name, value: localValue });
        localStorage.removeItem(name);
      } catch (error) {
        // 迁移写入失败：保留旧键以便下次重试，本次仍返回旧值
        console.warn('[DexieStorage] 旧数据迁移写入失败:', error);
      }
      return localValue;
    },

    setItem: async (name: string, value: string): Promise<void> => {
      const database = getDb();
      if (!database) return;

      try {
        await database.kv.put({ id: name, value });
      } catch (error) {
        // 客户端写入失败降级为告警，避免 persist 包装层把 rejection 抛成 unhandledRejection。
        console.warn('[DexieStorage] setItem 写入失败:', error);
      }
    },

    removeItem: async (name: string): Promise<void> => {
      const database = getDb();
      if (!database) return;

      try {
        await database.kv.delete(name);
      } catch (error) {
        console.warn('[DexieStorage] removeItem 删除失败:', error);
      }
    },
  };
}
