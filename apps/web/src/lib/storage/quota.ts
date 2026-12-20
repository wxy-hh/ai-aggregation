/**
 * quota.ts
 *
 * 配额错误识别与产物版本淘汰（ADR-0037）。
 * 纯函数，供 IndexedDB 同步适配器使用。
 */

import { dropOldestArtifactVersion } from '@repo/shared';
import type { Artifact } from '@repo/shared';

interface PersistedConversation {
  updatedAt?: number;
  artifacts?: Artifact[];
}

export interface PersistedPayload {
  state?: { conversations?: PersistedConversation[] };
}

type ErrorLike = { name?: string; code?: number };

function matchesQuotaError(e: ErrorLike | null | undefined): boolean {
  if (!e) return false;
  return (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    e.code === 22 ||
    e.code === 1014
  );
}

/**
 * 是否为存储配额类错误（各浏览器的名称与错误码不同）。
 * Dexie 会把底层 DOMException 映射为 QuotaExceededError 并保留在 inner，
 * 跨层再次包装时外层可能只是普通 Error，因此同时检查 inner。
 * 只按对象读取 name/code，不做 instanceof 判断：跨 realm（iframe）的 DOMException
 * 不满足 instanceof，但仍带正确的 name/code。
 */
export function isQuotaError(error: unknown): boolean {
  const isObject = typeof error === 'object' && error !== null;
  if (!isObject) return false;
  const e = error as ErrorLike & { inner?: ErrorLike };
  return matchesQuotaError(e) || matchesQuotaError(e.inner);
}

/**
 * 在已解析的持久化载荷上原地淘汰一个版本：按会话更新时间从旧到新，选第一个仍可淘汰的产物。
 * 返回是否淘汰成功。
 */
export function dropOneVersion(payload: PersistedPayload): boolean {
  const conversations = payload.state?.conversations;
  if (!Array.isArray(conversations)) return false;
  const ordered = [...conversations].sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0));
  for (const conv of ordered) {
    if (!Array.isArray(conv.artifacts)) continue;
    for (let i = 0; i < conv.artifacts.length; i++) {
      const dropped = dropOldestArtifactVersion(conv.artifacts[i]);
      if (dropped) {
        conv.artifacts[i] = dropped;
        return true;
      }
    }
  }
  return false;
}
