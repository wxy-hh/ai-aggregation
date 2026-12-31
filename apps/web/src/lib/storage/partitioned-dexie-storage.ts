'use client';

/**
 * partitioned-dexie-storage.ts
 *
 * 历史库、接力库等基于 createDexieStorage 的按账号分区持有器。
 *
 * 背景：zustand 的 createJSONStorage 在模块加载时只调用一次工厂函数，若直接传
 * `createDexieStorage('ai-history-db')`，实例的库名在 import 期就定死，无法随登录账号切换。
 * 本持有器按「当前绑定归属 userId」惰性解析并缓存分区实例：
 * - 认领账号：`createDexieStorage(基础库名, true)`，允许从旧 localStorage 键一次性迁移；
 * - 非认领账号：`createDexieStorage(带 userId 后缀的库名, false)`，绝不读、绝不删 localStorage 旧键；
 * - 外层仍套 createOwnerGatedStorage，未绑定归属或 scope 未水合完成前不写盘。
 */

import { createDexieStorage } from './zustand-dexie-storage';
import {
  createOwnerGatedStorage,
  getBoundLocalDataOwner,
  resolvePartitionName,
  shouldUseLegacyLocalStorage,
  type LocalDataScope,
} from './local-data-owner';

type StringStateStorage = {
  getItem: (name: string) => Promise<string | null>;
  setItem: (name: string, value: string) => Promise<void>;
  removeItem: (name: string) => Promise<void>;
};

export function createPartitionedDexieStorage(
  scope: LocalDataScope,
  baseDbName: string
): StringStateStorage {
  const instancesByUser = new Map<string, StringStateStorage>();

  const resolveInner = (): StringStateStorage | null => {
    const userId = getBoundLocalDataOwner();
    if (!userId) return null;
    let inner = instancesByUser.get(userId);
    if (!inner) {
      inner = createDexieStorage(
        resolvePartitionName(baseDbName, userId),
        shouldUseLegacyLocalStorage(userId)
      );
      instancesByUser.set(userId, inner);
    }
    return inner;
  };

  const inner: StringStateStorage = {
    getItem: async (name: string) => {
      const target = resolveInner();
      return target ? target.getItem(name) : null;
    },
    setItem: async (name: string, value: string) => {
      const target = resolveInner();
      if (target) await target.setItem(name, value);
    },
    removeItem: async (name: string) => {
      const target = resolveInner();
      if (target) await target.removeItem(name);
    },
  };

  return createOwnerGatedStorage(scope, inner);
}
