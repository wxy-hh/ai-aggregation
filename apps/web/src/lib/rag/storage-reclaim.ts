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
    storage = (options.getStorage ?? createStorageProvider)();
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
