/**
 * 知识库文档与配图对象存储回收辅助函数
 *
 * 在单文档删除、批量文档删除、知识库硬删除与用户注销时，
 * 同步清理 @repo/storage 中的源资产、衍生正文与转存配图，防止服务器磁盘空间泄漏。
 */

import { collectDocumentStorageKeys } from '@repo/shared';
import { createStorageProvider, type StorageProvider } from '@repo/storage';

export interface ReclaimableDocumentRecord {
  userId?: string;
  sourceType: string;
  storageKey: string;
  metadata?: unknown;
}

export interface StorageReclaimResult {
  keysCount: number;
  reclaimedObjects: number;
  residualObjects: number;
}

export interface DrainReclaimSafeResult {
  scanned: number;
  reclaimedObjects: number;
  skippedReferenced: number;
  residualObjects: number;
  exhausted: number;
}

/** 批量回收文档关联的对象存储资产；存储初始化或单键删除失败仅降级日志，不阻断主删除流程 */
export async function reclaimDocumentStorageAssets(
  documents: ReclaimableDocumentRecord[],
  options: {
    logTag?: string;
    getStorage?: () => Pick<StorageProvider, 'delete'>;
  } = {}
): Promise<StorageReclaimResult> {
  const keySet = new Set<string>();
  for (const doc of documents) {
    for (const key of collectDocumentStorageKeys(doc)) {
      keySet.add(key);
    }
  }

  const keys = [...keySet];
  if (keys.length === 0) {
    return { keysCount: 0, reclaimedObjects: 0, residualObjects: 0 };
  }

  const tag = options.logTag || 'storage-reclaim';
  let storage: Pick<StorageProvider, 'delete'> | null = null;
  try {
    storage = (options.getStorage ?? createStorageProvider)(); // qa-mutate-ignore: 函数或 undefined，?? 与 || 语义等价
  } catch (err) {
    console.error(`[${tag}] 存储客户端初始化失败，以下资产暂未回收:`, err);
    return { keysCount: keys.length, reclaimedObjects: 0, residualObjects: keys.length };
  }

  if (!storage || typeof storage.delete !== 'function') {
    return { keysCount: keys.length, reclaimedObjects: 0, residualObjects: keys.length };
  }

  const results = await Promise.allSettled(keys.map((key) => storage.delete(key)));
  const reclaimedObjects = results.filter((r) => r.status === 'fulfilled').length;
  const residualObjects = results.length - reclaimedObjects;

  if (residualObjects > 0) {
    console.error(
      `[${tag}] 清理对象存储时有 ${residualObjects} 个文件未能回收:`,
      results
        .map((r, idx) => (r.status === 'rejected' ? { key: keys[idx], error: r.reason } : null))
        .filter(Boolean)
    );
  }

  return {
    keysCount: keys.length,
    reclaimedObjects,
    residualObjects,
  };
}

/**
 * 协同 @repo/db 的 drainStorageReclaimTasks 执行持久化安全回收队列；
 * 物理删除前复核活跃引用，存储初始化或单键删除失败仅降级记录退避，绝不阻断主流程或恢复可见性。
 */
export async function drainPendingReclaimTasksSafe(options: {
  userId?: string;
  taskIds?: string[];
  limit?: number;
  logTag?: string;
  getStorage?: () => Pick<StorageProvider, 'delete'>;
  drainFn?: (params: {
    storage: { delete: (key: string) => Promise<void> };
    userId?: string;
    taskIds?: string[];
    limit?: number;
  }) => Promise<{
    scanned: number;
    reclaimed: number;
    skippedReferenced: number;
    failed: number;
    exhausted: number;
  }>;
}): Promise<DrainReclaimSafeResult> {
  const tag = options.logTag || 'storage-reclaim';
  const expectedCount = options.taskIds?.length ?? 0; // qa-mutate-ignore: 数组 length 为非负整数或 undefined，0 ?? 0 与 0 || 0 完全等价

  let storage: Pick<StorageProvider, 'delete'> | null = null;
  try {
    storage = (options.getStorage ?? createStorageProvider)(); // qa-mutate-ignore: 函数或 undefined，?? 与 || 语义等价
  } catch (err) {
    console.error(`[${tag}] 存储客户端初始化失败，持久化回收任务将在后台重试:`, err);
    return {
      scanned: expectedCount,
      reclaimedObjects: 0,
      skippedReferenced: 0,
      residualObjects: expectedCount,
      exhausted: 0,
    };
  }

  if (!storage || typeof storage.delete !== 'function') {
    return {
      scanned: expectedCount,
      reclaimedObjects: 0,
      skippedReferenced: 0,
      residualObjects: expectedCount,
      exhausted: 0,
    };
  }

  try {
    const drain =
      options.drainFn ?? (await import('@repo/db')).drainStorageReclaimTasks; // qa-mutate-ignore: 函数或 undefined，?? 与 || 语义等价
    const res = await drain({
      storage: { delete: (key) => storage!.delete(key) },
      userId: options.userId,
      taskIds: options.taskIds,
      limit: options.limit,
    });
    if (res.failed > 0) {
      console.error(
        `[${tag}] 执行持久化存储回收时有 ${res.failed} 个对象暂未回收（已记录退避等待重试）`
      );
    }
    return {
      scanned: res.scanned,
      reclaimedObjects: res.reclaimed,
      skippedReferenced: res.skippedReferenced,
      residualObjects: res.failed,
      exhausted: res.exhausted,
    };
  } catch (err) {
    console.error(`[${tag}] 执行持久化存储回收异常，任务保留等待重试:`, err);
    return {
      scanned: expectedCount,
      reclaimedObjects: 0,
      skippedReferenced: 0,
      residualObjects: expectedCount,
      exhausted: 0,
    };
  }
}
