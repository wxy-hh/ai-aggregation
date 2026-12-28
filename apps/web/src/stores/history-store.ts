'use client';

import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { persist, createJSONStorage } from 'zustand/middleware';
import { createDexieStorage } from '@/lib/storage/zustand-dexie-storage';
import { HistoryItem, HistoryType, HistoryFilter, HistoryStats } from '@/types/history';
import { generateUUID } from '@/lib/utils/uuid';

// ==================== 类型定义 ====================

interface HistoryState {
  // 状态
  items: HistoryItem[];
  isLoading: boolean;
  error: string | null;
  /** 非持久化：本次会话因清理旧版紫微档案产生的提示计数（>0 时展示一次提示） */
  legacyCleanupNoticeCount: number;
  dismissLegacyCleanupNotice: () => void;
  filter: HistoryFilter;
  isInitialized: boolean;

  // Actions
  setFilter: (filter: Partial<HistoryFilter>) => void;
  addItem: (item: HistoryItem) => void;
  updateItem: (id: string, updates: Partial<HistoryItem>) => void;
  deleteItem: (id: string) => void;
  deleteItems: (ids: string[]) => void;
  clearHistory: (type?: HistoryType) => void;
  fetchHistory: () => Promise<void>;

  // Computed
  getFilteredItems: () => HistoryItem[];
  getStats: () => HistoryStats;
  getItemById: (id: string) => HistoryItem | undefined;
}

// ==================== 工具函数 ====================

function formatDate(date: Date): string {
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (diffMins < 1) return '刚刚';
  if (diffMins < 60) return `${diffMins}分钟前`;
  if (diffHours < 24) return `${diffHours}小时前`;
  if (diffDays === 1) return '昨天';
  if (diffDays < 7) return `${diffDays}天前`;

  return date.toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

function matchesFilter(item: HistoryItem, filter: HistoryFilter): boolean {
  // Type filter
  if (filter.type && filter.type !== 'all' && item.type !== filter.type) {
    return false;
  }
  if (filter.subType && filter.subType !== 'all' && item.type === 'destiny' && item.subType !== filter.subType) {
    return false;
  }

  // Search filter
  if (filter.search) {
    const searchLower = filter.search.toLowerCase();
    const titleMatch = item.title.toLowerCase().includes(searchLower);
    const previewMatch = 'preview' in item && item.preview.toLowerCase().includes(searchLower);
    if (!titleMatch && !previewMatch) {
      return false;
    }
  }

  // Date filters
  if (filter.dateFrom) {
    const itemDate = new Date(item.createdAt);
    const fromDate = new Date(filter.dateFrom);
    if (itemDate < fromDate) return false;
  }

  if (filter.dateTo) {
    const itemDate = new Date(item.createdAt);
    const toDate = new Date(filter.dateTo);
    if (itemDate > toDate) return false;
  }

  return true;
}

function getItemTimestamp(item: HistoryItem): number {
  const updatedAt = new Date(item.updatedAt).getTime();
  if (!Number.isNaN(updatedAt)) {
    return updatedAt;
  }

  const createdAt = new Date(item.createdAt).getTime();
  return Number.isNaN(createdAt) ? 0 : createdAt;
}

function dedupeHistoryItems(items: HistoryItem[]): HistoryItem[] {
  const latestItemMap = new Map<string, HistoryItem>();

  items.forEach((item) => {
    const existing = latestItemMap.get(item.id);
    if (!existing || getItemTimestamp(item) >= getItemTimestamp(existing)) {
      latestItemMap.set(item.id, item);
    }
  });

  return Array.from(latestItemMap.values());
}

// ==================== Store 实现 ====================

/**
 * 历史项兜底：补齐 id 与时间戳。
 *
 * 视频链路的历史项由 createVideoHistoryItem 产出（类型上就不含 id/时间戳），调用方直接 addItem，
 * 于是库里存在无 id 的记录，后果是列表按 id 去重后互相覆盖、渲染时 key 缺失（React 报
 * 「Each child in a list should have a unique "key" prop」）。写入与读取两侧都过这道兜底：
 * 新记录当场补 id，水合时把存量脏数据一并修好，不动其它字段。
 *
 * @param existing 同 id 的既有记录：重写同一条时保留它的 createdAt（首次写入时间不变）
 */
function ensureHistoryItemIdentity(item: HistoryItem, existing?: HistoryItem): HistoryItem {
  const now = new Date().toISOString();
  const missingId = typeof item.id !== 'string' || item.id.length === 0;
  if (!missingId && item.createdAt && item.updatedAt) return item;
  return {
    ...item,
    id: missingId ? generateUUID() : item.id,
    createdAt: item.createdAt ?? existing?.createdAt ?? now,
    updatedAt: item.updatedAt ?? now,
  } as HistoryItem;
}

/**
 * 纯函数：过滤出非「旧版紫微」记录。
 * 判定标准：subType === 'ziwei' 且 reportData.schemaVersion !== 2 即为旧版记录。
 */
export function cleanLegacyZiweiItems<T extends { subType?: string; reportData?: unknown }>(
  items: T[]
): { kept: T[]; removed: number } {
  const kept = items.filter((item) => {
    if (item.subType !== 'ziwei') return true;
    const data = item.reportData as { schemaVersion?: unknown } | null | undefined;
    return data != null && data.schemaVersion === 2;
  });
  return { kept, removed: items.length - kept.length };
}

/**
 * 纯函数：过滤出非「旧版个人八字」记录（ADR-0093，工作台未上线直接删除）。
 * 判定标准：subType === 'bazi' 且 reportData.schemaVersion !== 2 即为旧版记录。
 */
export function cleanLegacyBaziItems<T extends { subType?: string; reportData?: unknown }>(
  items: T[]
): { kept: T[]; removed: number } {
  const kept = items.filter((item) => {
    if (item.subType !== 'bazi') return true;
    const data = item.reportData as { schemaVersion?: unknown } | null | undefined;
    return data != null && data.schemaVersion === 2;
  });
  return { kept, removed: items.length - kept.length };
}

/**
 * 纯函数：过滤出非「旧版奇门」记录（ADR-0094 第 18 条，工作台未上线静默删除）。
 * 判定标准：subType === 'qimen' 且 reportData?.schemaVersion !== 2；其他学科与合盘记录不受影响。
 */
export function cleanLegacyQimenItems<T extends { subType?: string; reportData?: unknown }>(
  items: T[]
): { kept: T[]; removed: number } {
  const kept = items.filter((item) => {
    if (item.subType !== 'qimen') return true;
    const data = item.reportData as { schemaVersion?: unknown } | null | undefined;
    return data != null && data.schemaVersion === 2;
  });
  return { kept, removed: items.length - kept.length };
}

/**
 * 纯函数：过滤出非「旧版八字合盘」记录（ADR-0093，负责人确认未上线可直接删除）。
 * 判定标准：subType === 'bazi-compatibility' 且 reportData?.schemaVersion !== 2（含 reportData 为空或旧版直存对象）。
 */
export function cleanLegacyCompatibilityItems<T extends { subType?: string; reportData?: unknown }>(
  items: T[]
): { kept: T[]; removed: number } {
  const kept = items.filter((item) => {
    if (item.subType !== 'bazi-compatibility') return true;
    const data = item.reportData as { schemaVersion?: unknown } | null | undefined;
    return data != null && data.schemaVersion === 2;
  });
  return { kept, removed: items.length - kept.length };
}

/**
 * 纯函数：过滤掉旧版（非 schemaVersion 2）星座寰宇记录（ADR-0095，负责人确认未上线可静默清理）。
 * 不增加 legacyCleanupNoticeCount（该提示只属于旧紫微）。
 */
export function cleanLegacyAstrologyItems<T extends { subType?: string; reportData?: unknown }>(
  items: T[]
): { kept: T[]; removed: number } {
  const kept = items.filter((item) => {
    if (item.subType !== 'astrology') return true;
    const data = item.reportData as { schemaVersion?: unknown } | null | undefined;
    return data != null && data.schemaVersion === 2;
  });
  return { kept, removed: items.length - kept.length };
}

// 在模块顶层保存 set 引用，用于 persist 中间件的 onRehydrateStorage 回调
// onRehydrateStorage 在 useHistoryStore 赋值前执行，不能直接引用 useHistoryStore.setState
let _storeSet: ((partial: Partial<HistoryState>) => void) | null = null;
/** 水合时是否修补过脏数据（见 merge）：用于在 onRehydrateStorage 里决定是否回写一次 */
let repairedOnHydrate = false;

export const useHistoryStore = create<HistoryState>()(
  persist(
    (set, get) => {
      _storeSet = set;
      return {
      // 初始状态
      items: [],
      isLoading: false,
      error: null,
      legacyCleanupNoticeCount: 0,
      dismissLegacyCleanupNotice: () => set({ legacyCleanupNoticeCount: 0 }),
      filter: { type: 'all' },
      isInitialized: false,

      // 设置筛选条件
      setFilter: (newFilter) => {
        set((state) => ({
          filter: { ...state.filter, ...newFilter },
        }));
      },

      // 添加历史记录
      addItem: (item) => {
        set((state) => {
          const existing =
            typeof item.id === 'string' ? state.items.find((historyItem) => historyItem.id === item.id) : undefined;
          // 入库前补齐 id 与时间戳：调用方（如视频链路）可能给出不含 id 的记录
          const normalized = ensureHistoryItemIdentity(item, existing);
          return {
            // 同一条记录重复写入时按最新内容覆盖，避免出现重复 key
            items: [normalized, ...state.items.filter((historyItem) => historyItem.id !== normalized.id)],
          };
        });
      },

      // 更新历史记录
      updateItem: (id, updates) => {
        set((state) => ({
          items: state.items.map((item) =>
            item.id === id
              ? ({ ...item, ...updates, updatedAt: new Date().toISOString() } as HistoryItem)
              : item
          ),
        }));
      },

      // 删除单个历史记录（原子操作：只改本 store；关联数据由编排模块统一传播）
      deleteItem: (id) => {
        set((state) => ({
          items: state.items.filter((item) => item.id !== id),
        }));
      },

      // 批量删除历史记录（原子操作：只改本 store）
      deleteItems: (ids) => {
        set((state) => ({
          items: state.items.filter((item) => !ids.includes(item.id)),
        }));
      },

      // 清空历史记录（原子操作：只改本 store）
      clearHistory: (type) => {
        if (type) {
          set((state) => ({
            items: state.items.filter((item) => item.type !== type),
          }));
        } else {
          set({ items: [] });
        }
      },

      // 命理档案存储于本地 Dexie（服务端对话历史接口已下线），本地标记初始化完成即可
      fetchHistory: async () => {
        set({ isLoading: false, error: null, isInitialized: true });
      },

      // 获取过滤后的项目
      getFilteredItems: () => {
        const { items, filter } = get();
        return dedupeHistoryItems(items)
          .filter((item) => item.type === 'destiny' && matchesFilter(item, filter))
          .sort((a, b) => getItemTimestamp(b) - getItemTimestamp(a));
      },

      // 获取统计信息
      getStats: () => {
        const items = dedupeHistoryItems(get().items).filter((item) => item.type === 'destiny');
        return {
          total: items.length,
          destiny: items.length,
        };
      },

      // 根据 ID 获取项目
      getItemById: (id) => {
        const items = dedupeHistoryItems(get().items);
        return items.find((item) => item.id === id);
      },
    };
    },
    {
      name: 'ai-history-store',
      storage: createJSONStorage(() => createDexieStorage('ai-history-db')),
      partialize: (state) => ({
        items: state.items,
      }),
      /**
       * 水合即修补存量脏数据（必须发生在 merge：onRehydrateStorage 回调晚于首次渲染，
       * 那时脏数据已经渲染过一轮，key 警告照样会打出来）。
       * 修补过的数据在 onRehydrateStorage 里回写一次，后续启动无需再补。
       */
      merge: (persistedState, currentState) => {
        const persisted = persistedState as Partial<HistoryState> | undefined;
        const persistedItems = persisted?.items;
        const baseState = { ...currentState, ...persisted, legacyCleanupNoticeCount: 0 } as HistoryState;
        if (!Array.isArray(persistedItems)) return baseState;
        const ziweiClean = cleanLegacyZiweiItems(persistedItems);
        const baziClean = cleanLegacyBaziItems(ziweiClean.kept);
        const compatClean = cleanLegacyCompatibilityItems(baziClean.kept);
        const qimenClean = cleanLegacyQimenItems(compatClean.kept);
        const astroClean = cleanLegacyAstrologyItems(qimenClean.kept);
        const kept = astroClean.kept;
        const removedZiwei = ziweiClean.removed;
        const removedTotal = removedZiwei + baziClean.removed + compatClean.removed + qimenClean.removed + astroClean.removed;
        const repaired = kept.map((item) => ensureHistoryItemIdentity(item));
        const identityPatched = repaired.some((item, index) => item !== kept[index]);
        if (removedTotal > 0) {
          repairedOnHydrate = true;
        } else {
          repairedOnHydrate = identityPatched;
        }
        return {
          ...baseState,
          items: repaired,
          // 提示计数只反映旧紫微清理；旧版八字删除完全静默，不提示
          legacyCleanupNoticeCount: removedZiwei > 0 ? 1 : 0,
        };
      },
      // IndexedDB 数据水合完成后标记为已初始化，确保 historyId 恢复能在刷新后正常触发
      onRehydrateStorage: () => (state) => {
        if (repairedOnHydrate) {
          repairedOnHydrate = false;
          // 回写修补结果：只有确实补过内容时才多写一次 IndexedDB
          if (state?.items) _storeSet?.({ items: state.items });
        }
        _storeSet?.({ isInitialized: true });
      },
    }
  )
);

// ==================== Hooks ====================

export const useHistoryItems = () => useHistoryStore((state) => state.items);
export const useHistoryLoading = () => useHistoryStore((state) => state.isLoading);
export const useHistoryError = () => useHistoryStore((state) => state.error);
export const useHistoryFilter = () => useHistoryStore((state) => state.filter);
export const useHistoryInitialized = () => useHistoryStore((state) => state.isInitialized);

export const useHistoryActions = () =>
  useHistoryStore(
    useShallow((state) => ({
      setFilter: state.setFilter,
      addItem: state.addItem,
      updateItem: state.updateItem,
      deleteItem: state.deleteItem,
      deleteItems: state.deleteItems,
      clearHistory: state.clearHistory,
      fetchHistory: state.fetchHistory,
      getFilteredItems: state.getFilteredItems,
      getStats: state.getStats,
      getItemById: state.getItemById,
    }))
  );
