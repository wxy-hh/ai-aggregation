'use client';

/**
 * conversation-storage.ts
 *
 * 会话库存储单例。
 *
 * store 的 persist 适配器与编排层（历史回填、跨标签页再水合）必须共用同一个实例：
 * 写入队列、墓碑集合与 BroadcastChannel 订阅都挂在实例上，多实例会各自持有一份
 * 「上次写入 id 集」，互相误判删除。
 */

import { createSyncedDexieStorage } from './synced-dexie-storage';

/** 会话持久化键名（zustand persist name，同时作为 kv 表主键） */
export const CONVERSATIONS_STORAGE_KEY = 'ai-chat-conversations';

export const conversationStorage = createSyncedDexieStorage({
  dbName: 'ai-conversations-db',
  // 旧版本 localStorage 键：只读备份，参与合并但不删除
  legacyKey: CONVERSATIONS_STORAGE_KEY,
  channelName: 'ai-conversations-sync',
});
