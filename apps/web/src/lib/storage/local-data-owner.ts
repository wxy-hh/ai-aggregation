'use client';

/**
 * local-data-owner.ts
 *
 * 本地工作数据的归属绑定与读写门闩（工单 04 前置：门控读取与水合，暂不按 userId 分库）。
 *
 * 职责边界：
 * - 维护「当前绑定归属 ID」与各存储域（scope）的水合放行状态；
 * - 集中定义「首个登录认领存量数据」的设备级标记与分区命名规则（供工单 05/06 复用）；
 * - 不 import 任何 store、不 import conversation-storage，避免循环依赖。
 *
 * 认领与分区规则（ADR-0109）：
 * - 第一个成功绑定归属（bindLocalDataOwner 返回 'bound'）的账号写入设备级认领标记
 *   `ai-local-data-owner-v1`；此后认领账号固定不变，解绑或换账号均不清除；
 * - 认领账号沿用基础库名/键名（不复制数据），非认领账号使用 `${base}--u:${encodeURIComponent(userId)}`；
 * - localStorage 不可用或写入失败时按「非认领」处理：宁可本次暂用独立分区，也不让后续账号抢走存量数据。
 *
 * 门闩规则：
 * - 未绑定归属：禁止 getItem / setItem / removeItem / 元数据读写 / 广播订阅回调；
 * - 已绑定归属但对应 scope 尚未完成首次水合：可读不可写（丢弃写入而非暂存），
 *   防止绑定后到 rehydrate 完成之间的空初始态覆盖分区已有数据；
 * - 归属不一致（已绑 A 又请求绑定 B）：立即解除绑定、清空全部放行标记，拒绝本次绑定；
 *   需调用方再次显式绑定（正常路径是整页重载后的新页面生命周期）。
 */

export type LocalDataScope = 'conversations' | 'history' | 'relay';

export type BindOwnerResult = 'bound' | 'already-bound' | 'owner-changed';

interface GatedStateStorage {
  getItem: (name: string) => Promise<string | null>;
  setItem: (name: string, value: string) => Promise<void>;
  removeItem: (name: string) => Promise<void>;
  subscribe?: (listener: (key: string) => void) => () => void;
  getMeta?: <T>(key: string) => Promise<T | null>;
  setMeta?: (key: string, value: unknown) => Promise<void>;
}

/** 设备级认领标记 localStorage 键：值为认领账号的 userId */
export const LOCAL_DATA_OWNER_CLAIM_KEY = 'ai-local-data-owner-v1';

/** 非认领账号分区名后缀分隔符 */
const PARTITION_SUFFIX = '--u:';

/**
 * 安全编码 userId 后缀：encodeURIComponent 后仍可能含个别符号，统一替换为 `_`，
 * 保证生成的 IndexedDB 库名、localStorage 键和 BroadcastChannel 名合法且稳定。
 */
function encodePartitionUserId(userId: string): string {
  return encodeURIComponent(userId).replace(/[^a-zA-Z0-9._~-]/g, '_');
}

function readClaimedOwnerId(): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(LOCAL_DATA_OWNER_CLAIM_KEY);
  } catch {
    return null;
  }
}

/**
 * 尝试把指定账号登记为设备认领账号（仅在首次绑定时调用）。
 * 已存在标记则不改写；读写失败时不视为认领（返回 false）。
 */
export function claimLocalDataOwnership(userId: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    const existing = localStorage.getItem(LOCAL_DATA_OWNER_CLAIM_KEY);
    if (existing) return existing === userId;
    localStorage.setItem(LOCAL_DATA_OWNER_CLAIM_KEY, userId);
    return localStorage.getItem(LOCAL_DATA_OWNER_CLAIM_KEY) === userId;
  } catch {
    return false;
  }
}

/** 判断指定账号是否为认领账号（沿用无后缀的存量库名/键名）。只读，绝不写入认领标记 */
export function isClaimedLocalDataOwner(userId: string): boolean {
  if (!userId) return false;
  return readClaimedOwnerId() === userId;
}

/** 是否为该账号启用旧 localStorage 数据的合并/迁移（仅认领账号启用） */
export function shouldUseLegacyLocalStorage(userId: string): boolean {
  return isClaimedLocalDataOwner(userId);
}

/**
 * 解析某存储域在给定账号下的库名或 localStorage 键名：
 * 认领账号返回 base；非认领账号返回 `${base}--u:${安全编码后的 userId}`。
 * 供工单 05（会话/历史/接力）与工单 06（AudioHistoryDB、resume-editor:v1）共用。
 */
export function resolvePartitionName(base: string, userId: string): string {
  if (isClaimedLocalDataOwner(userId)) return base;
  return `${base}${PARTITION_SUFFIX}${encodePartitionUserId(userId)}`;
}

/** 解析按分区隔离的 BroadcastChannel 名称：认领账号用基础频道名，非认领账号带安全后缀 */
export function resolvePartitionChannel(base: string, userId: string): string {
  return resolvePartitionName(base, userId);
}

let boundOwnerUserId: string | null = null;
const hydratedScopes = new Set<LocalDataScope>();
const ownerChangeListeners = new Set<() => void>();

function notifyOwnerChange(): void {
  for (const listener of ownerChangeListeners) {
    try {
      listener();
    } catch {
      // 单个监听器异常不影响归属状态本身
    }
  }
}

/** 订阅归属变化（绑定或解绑时触发）；供存储持有器切换底层分区和广播订阅 */
export function onLocalDataOwnerChange(listener: () => void): () => void {
  ownerChangeListeners.add(listener);
  return () => {
    ownerChangeListeners.delete(listener);
  };
}

/** 当前绑定的本地数据归属用户 ID；未绑定或已解绑时为 null */
export function getBoundLocalDataOwner(): string | null {
  return boundOwnerUserId;
}

/**
 * 绑定本地数据归属。
 * - 首次绑定返回 'bound'；重复绑定同一归属幂等返回 'already-bound'；
 * - 已绑定不同归属时立即解绑并返回 'owner-changed'（不自动改绑到 B，防止旧内存态写入 B 分区）。
 */
export function bindLocalDataOwner(userId: string): BindOwnerResult {
  if (!userId) return 'owner-changed';
  if (boundOwnerUserId === userId) return 'already-bound';
  if (boundOwnerUserId !== null) {
    unbindLocalDataOwner();
    return 'owner-changed';
  }
  // 仅首次成功绑定才尝试认领存量数据；'owner-changed' 分支不得写入认领标记
  claimLocalDataOwnership(userId);
  boundOwnerUserId = userId;
  hydratedScopes.clear();
  notifyOwnerChange();
  return 'bound';
}

/** 解除归属绑定：立即停止一切读写与广播回调（保留磁盘数据不动） */
export function unbindLocalDataOwner(): void {
  const hadOwner = boundOwnerUserId !== null;
  boundOwnerUserId = null;
  hydratedScopes.clear();
  if (hadOwner) notifyOwnerChange();
}

/** 标记某存储域已完成首次水合；expectedOwner 与当前绑定不一致时忽略，防止迟到回调开门 */
export function markLocalDataScopeHydrated(
  scope: LocalDataScope,
  expectedOwner: string
): void {
  if (boundOwnerUserId !== expectedOwner || !boundOwnerUserId) return;
  hydratedScopes.add(scope);
}

/** 是否允许从本地库读取（已绑定归属即可读） */
export function canReadLocalData(): boolean {
  return boundOwnerUserId !== null;
}

/** 是否允许执行跨标签页再水合：会话已绑定并完成首次水合、页面可见且当前不在生成中 */
export function canRehydrateConversationsNow(
  visibilityState: string,
  isChatLoading: boolean
): boolean {
  return (
    canWriteLocalData('conversations') &&
    visibilityState === 'visible' &&
    !isChatLoading
  );
}

/** 是否允许写入某存储域（已绑定归属且该域已完成首次水合） */
export function canWriteLocalData(scope: LocalDataScope): boolean {
  return boundOwnerUserId !== null && hydratedScopes.has(scope);
}

/**
 * 给 string-level 存储适配器包一层归属门闩（配合 zustand createJSONStorage 使用）。
 * 注意：写入被拦截时直接丢弃、不排队暂存，避免归属未知期的内存态泄漏到新归属分区。
 */
export function createOwnerGatedStorage<T extends GatedStateStorage>(
  scope: LocalDataScope,
  inner: T
): T {
  return {
    ...inner,
    getItem: async (name: string): Promise<string | null> => {
      if (!canReadLocalData()) return null;
      return inner.getItem(name);
    },
    setItem: async (name: string, value: string): Promise<void> => {
      if (!canWriteLocalData(scope)) return;
      return inner.setItem(name, value);
    },
    removeItem: async (name: string): Promise<void> => {
      if (!canWriteLocalData(scope)) return;
      return inner.removeItem(name);
    },
    ...(inner.subscribe
      ? {
          subscribe: (listener: (key: string) => void) =>
            inner.subscribe!((key) => {
              if (!canReadLocalData()) return;
              listener(key);
            }),
        }
      : {}),
    ...(inner.getMeta
      ? {
          getMeta: async <M,>(key: string): Promise<M | null> => {
            if (!canReadLocalData()) return null;
            return inner.getMeta!<M>(key);
          },
        }
      : {}),
    ...(inner.setMeta
      ? {
          setMeta: async (key: string, value: unknown): Promise<void> => {
            if (!canWriteLocalData(scope)) return;
            return inner.setMeta!(key, value);
          },
        }
      : {}),
  } as T;
}
