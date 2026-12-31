'use client';

/**
 * hydrate-scoped-stores.ts
 *
 * 归属确定后的显式水合入口：会话、历史、接力三个 store 统一在这里放行并触发 rehydrate。
 * 与 local-data-owner.ts 分离：本模块可以 import 三个 store，而门闩模块保持零 store 依赖。
 */

import { useConversationsStore } from '@/stores/conversations-store';
import { useHistoryStore } from '@/stores/history-store';
import { useRelayStore } from '@/stores/relay-store';
import Dexie from 'dexie';
import { useResumeEditorStore } from '@/stores/resume-editor-store';
import { conversationStorage } from './conversation-storage';
import {
  bindLocalDataOwner,
  getBoundLocalDataOwner,
  markLocalDataScopeHydrated,
  resolvePartitionName,
} from './local-data-owner';

/**
 * 直读 IndexedDB 探测分区库可读性（不经 createDexieStorage——它会把读取异常吞成 null，
 * 导致 store 误以为库里为空，随后被内存空状态覆盖原有数据）。
 * 返回 true 表示真实读表成功（库内记录是否存在均可），抛错或连接失败返回 false。
 */
async function probeKvDatabaseReadable(dbName: string, key: string): Promise<boolean> {
  const probeDb = new Dexie(dbName);
  probeDb.version(1).stores({ kv: 'id' });
  try {
    await probeDb.table('kv').get(key);
    return true;
  } catch (error) {
    console.warn('[hydrate-scoped-stores] 本地库读取探测失败，拒绝放水合写入门闩:', { dbName, error });
    return false;
  } finally {
    probeDb.close();
  }
}

/**
 * 绑定归属并水合会话、历史、接力三个本地 store。
 *
 * - 首次绑定或同归属重复调用：统一触发三个 store 的 persist.rehydrate()，全部完成后打开放行标记；
 * - 已绑定归属 A 后传入不同归属 B：绑定层先解绑并拒绝本次调用，返回 false，不触发任何 rehydrate；
 * - 返回 true 表示三个 store 均已在归属仍匹配的前提下完成水合。
 */
export async function hydrateScopedStoresForUser(userId: string): Promise<boolean> {
  if (!userId) return false;
  const result = bindLocalDataOwner(userId);
  if (result === 'owner-changed') return false;

  // 先独立探测历史库与接力库可读性；读取失败时直接拒绝水合与放行，绝不以空内存覆盖磁盘
  const [historyReadable, relayReadable] = await Promise.all([
    probeKvDatabaseReadable(resolvePartitionName('ai-history-db', userId), 'ai-history-store'),
    probeKvDatabaseReadable(resolvePartitionName('ai-relay-db', userId), 'ai-relay-store'),
  ]);
  if (!historyReadable || !relayReadable) return false;

  await Promise.all([
    Promise.resolve(useConversationsStore.persist.rehydrate()),
    Promise.resolve(useHistoryStore.persist.rehydrate()),
    Promise.resolve(useRelayStore.persist.rehydrate()),
    // 简历草稿 store 配了 skipHydration，这里在归属已绑定后一并水合到对应分区键
    Promise.resolve(useResumeEditorStore.persist.rehydrate()),
  ]);

  // 仅当水合期间归属未被切换且会话库未读取失败时才打开放行标记
  if (getBoundLocalDataOwner() !== userId) return false;
  if (conversationStorage.didReadFail()) return false;
  markLocalDataScopeHydrated('conversations', userId);
  markLocalDataScopeHydrated('history', userId);
  markLocalDataScopeHydrated('relay', userId);

  // 读取已成功且已完成水合后，补落水合阶段被门闩拦截的脏数据清洗结果（如存在）
  useHistoryStore.setState((prev) => ({ items: prev.items }));
  return true;
}
