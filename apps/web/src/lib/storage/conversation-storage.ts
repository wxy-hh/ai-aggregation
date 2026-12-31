'use client';

/**
 * conversation-storage.ts
 *
 * 会话库存储单例（按账号分区持有器）。
 *
 * store 的 persist 适配器与编排层（历史回填、跨标签页再水合）必须共用同一个持有器引用：
 * - 每个 userId 对应独立的底层 SyncedDexieStorage 实例（独立 dbName、写队列、墓碑集合与 BroadcastChannel）；
 * - 持有器每次方法调用都按「当前绑定归属」解析目标实例，兼容 zustand createJSONStorage
 *   只在模块加载时取一次 storage 引用的行为；
 * - 认领账号沿用基础库名与 legacy localStorage 合并；非认领账号不读 legacyKey，频道名也按分区区分；
 * - 归属未绑定或 scope 未完成首次水合时，所有读写、元数据与广播回调仍由门闩拦截。
 */

import {
  createSyncedDexieStorage,
  type SyncedDexieStorage,
} from './synced-dexie-storage';
import {
  canReadLocalData,
  canWriteLocalData,
  getBoundLocalDataOwner,
  onLocalDataOwnerChange,
  resolvePartitionChannel,
  resolvePartitionName,
  shouldUseLegacyLocalStorage,
} from './local-data-owner';

/** 会话持久化键名（zustand persist name，同时作为各分区 kv 表的主键与认领账号 legacy 键） */
export const CONVERSATIONS_STORAGE_KEY = 'ai-chat-conversations';
const CONVERSATIONS_DB_NAME = 'ai-conversations-db';
const CONVERSATIONS_CHANNEL_NAME = 'ai-conversations-sync';

/** 按 userId 缓存底层实例，避免同一页面内同一账号重复建实例与 BroadcastChannel */
const instancesByUser = new Map<string, SyncedDexieStorage>();

function getInstanceForUser(userId: string): SyncedDexieStorage {
  let instance = instancesByUser.get(userId);
  if (!instance) {
    const isClaimed = shouldUseLegacyLocalStorage(userId);
    instance = createSyncedDexieStorage({
      dbName: resolvePartitionName(CONVERSATIONS_DB_NAME, userId),
      // 旧版本 localStorage 键：仅认领账号参与只读合并；非认领账号绝不读取
      legacyKey: isClaimed ? CONVERSATIONS_STORAGE_KEY : undefined,
      channelName: resolvePartitionChannel(CONVERSATIONS_CHANNEL_NAME, userId),
    });
    instancesByUser.set(userId, instance);
  }
  return instance;
}

function resolveActiveInstance(): SyncedDexieStorage | null {
  const userId = getBoundLocalDataOwner();
  return userId ? getInstanceForUser(userId) : null;
}

// 持有器自身的跨标签页广播订阅：跟随当前绑定归属切换到对应分区的实例频道
const subscribers = new Set<(key: string) => void>();
let subscribedUserId: string | null = null;
let unsubscribeInner: (() => void) | null = null;

function syncBroadcastSubscription(): void {
  const userId = getBoundLocalDataOwner();
  if (subscribedUserId === userId) return;
  unsubscribeInner?.();
  unsubscribeInner = null;
  subscribedUserId = userId;
  if (userId) {
    unsubscribeInner = getInstanceForUser(userId).subscribe((key) => {
      if (!canReadLocalData()) return;
      for (const listener of subscribers) {
        try {
          listener(key);
        } catch {
          // 单个监听器异常不影响其他监听器
        }
      }
    });
  }
}

onLocalDataOwnerChange(() => {
  syncBroadcastSubscription();
});

/**
 * 会话库存储持有器（普通对象字面量，自有可写方法，兼容测试中的 vi.spyOn）。
 * API 与 SyncedDexieStorage 保持一致。
 */
export const conversationStorage: SyncedDexieStorage = {
  getItem: (name: string) => {
    if (!canReadLocalData()) return Promise.resolve(null);
    const instance = resolveActiveInstance();
    return instance ? instance.getItem(name) : Promise.resolve(null);
  },

  setItem: (name: string, value: string) => {
    if (!canWriteLocalData('conversations')) return Promise.resolve();
    const instance = resolveActiveInstance();
    return instance ? instance.setItem(name, value) : Promise.resolve();
  },

  removeItem: (name: string) => {
    if (!canWriteLocalData('conversations')) return Promise.resolve();
    const instance = resolveActiveInstance();
    return instance ? instance.removeItem(name) : Promise.resolve();
  },

  subscribe: (listener: (key: string) => void) => {
    subscribers.add(listener);
    syncBroadcastSubscription();
    return () => {
      subscribers.delete(listener);
      if (subscribers.size === 0) {
        unsubscribeInner?.();
        unsubscribeInner = null;
      }
    };
  },

  didReadFail: () => {
    if (!canReadLocalData()) return false;
    return resolveActiveInstance()!.didReadFail();
  },

  getMeta: async <T,>(key: string): Promise<T | null> => {
    if (!canReadLocalData()) return null;
    const instance = resolveActiveInstance();
    return instance ? instance.getMeta<T>(key) : null;
  },

  setMeta: async (key: string, value: unknown) => {
    if (!canWriteLocalData('conversations')) return;
    const instance = resolveActiveInstance();
    if (instance) await instance.setMeta(key, value);
  },

  flushPending: async () => {
    const instance = resolveActiveInstance();
    if (instance) await instance.flushPending();
  },
};
