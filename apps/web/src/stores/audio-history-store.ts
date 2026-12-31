'use client';

import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import {
  AudioHistoryItem,
  AudioHistoryFilter,
  AudioHistoryStats,
  ProcessingStatus,
} from '../types/audio-history';
import { AudioHistoryService } from '../lib/services/audio-history-service';
import {
  createVoiceHistoryRecord,
  updateVoiceHistoryItem,
  updateVoiceProcessingStatus,
  deleteVoiceHistoryRecord,
  deleteVoiceHistoryRecords,
  clearVoiceHistory,
} from '../lib/services/voice-history-service';
import { createIndexedDBStorage } from '../lib/storage';
import {
  getBoundLocalDataOwner,
  onLocalDataOwnerChange,
  resolvePartitionName,
} from '../lib/storage/local-data-owner';

/** 等待本地数据归属绑定的最长毫秒数：超时后安全失败，绝不回退到无后缀的基础库 */
const OWNER_BIND_WAIT_TIMEOUT_MS = 5000;

/**
 * 获取当前绑定归属；尚未绑定时订阅归属变化等待最多 5 秒。
 * 超时时抛出中文错误，由调用方落入 error 状态（不创建任何 AudioHistoryDB 实例）。
 */
function waitForBoundLocalDataOwner(): Promise<string> {
  const current = getBoundLocalDataOwner();
  if (current) return Promise.resolve(current);

  return new Promise<string>((resolve, reject) => {
    // resolve 后 Promise 不可再改，clearTimeout 防止超时定时器触发退订
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error('本地数据归属确认超时，语音记录服务未初始化，请稍后重试'));
    }, OWNER_BIND_WAIT_TIMEOUT_MS);
    const unsubscribe = onLocalDataOwnerChange(() => {
      const owner = getBoundLocalDataOwner();
      if (owner) {
        clearTimeout(timer);
        unsubscribe();
        resolve(owner);
      }
    });
  });
}

// ==================== 类型定义 ====================

export interface AudioHistoryState {
  // 数据状态
  items: AudioHistoryItem[];
  currentItem: AudioHistoryItem | null;
  filter: AudioHistoryFilter;
  stats: AudioHistoryStats | null;

  // UI 状态
  isLoading: boolean;
  error: string | null;
  selectedIds: string[];
  isInitialized: boolean;

  // 服务实例
  service: AudioHistoryService | null;

  // 动作 - 初始化
  initializeService: () => Promise<void>;

  // 动作 - 数据操作
  loadItems: (filter?: AudioHistoryFilter) => Promise<void>;
  createItem: (
    file: File,
    transcriptionText?: string,
    translationText?: string
  ) => Promise<AudioHistoryItem>;
  updateItem: (id: string, updates: Partial<AudioHistoryItem>) => Promise<void>;
  /** 音频库入口：删除音频详情与统一历史摘要（删两侧） */
  deleteItem: (id: string) => Promise<void>;
  /** 历史页发起：只删音频侧，统一历史摘要已由编排模块删除 */
  deleteAudioItemOnly: (id: string) => Promise<void>;
  deleteSelectedItems: () => Promise<void>;
  updateProcessingStatus: (
    id: string,
    status: ProcessingStatus,
    data?: {
      transcriptionText?: string;
      translationText?: string;
      segments?: AudioHistoryItem['segments'];
      errorMessage?: string;
    }
  ) => Promise<void>;

  // 动作 - UI 状态管理
  setCurrentItem: (item: AudioHistoryItem | null) => void;
  setFilter: (filter: AudioHistoryFilter) => void;
  setSelectedIds: (ids: string[]) => void;
  toggleSelection: (id: string) => void;
  clearSelection: () => void;
  selectAll: () => void;

  // 动作 - 统计和信息
  loadStats: () => Promise<void>;
  getStorageInfo: () => Promise<{ used: number; available: number; total: number } | null>;

  // 动作 - 错误处理
  clearError: () => void;

  // 动作 - 清理
  clearAll: () => Promise<void>;
  cleanOldRecords: (options: {
    olderThanDays?: number;
    keepCount?: number;
    targetSizeBytes?: number;
  }) => Promise<number>;
  validateAndRepairData: () => Promise<{
    totalItems: number;
    corruptedItems: number;
    repairedItems: number;
    deletedItems: number;
  }>;
  migrateData: () => Promise<{
    itemsProcessed: number;
    itemsMigrated: number;
    itemsFailed: number;
    errors: string[];
  }>;
  reset: () => void;
}

// ==================== Store 实现 ====================

export const useAudioHistoryStore = create<AudioHistoryState>()(
  devtools(
    (set, get) => ({
      // 初始状态
      items: [],
      currentItem: null,
      filter: {},
      stats: null,
      isLoading: false,
      error: null,
      selectedIds: [],
      isInitialized: false,
      service: null,

      // 初始化服务
      initializeService: async () => {
        const { isInitialized } = get();
        if (isInitialized) {
          return;
        }

        try {
          set({ isLoading: true, error: null });

          // 检查是否支持 IndexedDB
          const { isIndexedDBSupported } = await import('../lib/storage');
          if (!isIndexedDBSupported()) {
            throw new Error(
              '您的浏览器不支持历史记录功能。请使用现代浏览器（Chrome、Firefox、Edge等）。'
            );
          }

          // 归属可能晚于组件挂载确定（OrchestratorEffect 异步完成绑定）：
          // 必须等归属确定后按其分区名建库，未归属时绝不读取无后缀的基础 AudioHistoryDB
          const ownerUserId = await waitForBoundLocalDataOwner();
          if (getBoundLocalDataOwner() !== ownerUserId) {
            throw new Error('本地数据归属已变化，语音记录服务停止初始化');
          }
          const storage = await createIndexedDBStorage(
            resolvePartitionName('AudioHistoryDB', ownerUserId)
          );

          // 创建服务实例
          const service = new AudioHistoryService({
            storage,
            maxRetries: 3,
            retryDelay: 1000,
          });

          set({
            service,
            isInitialized: true,
            isLoading: false,
          });

          // 初始化后自动加载数据
          await get().loadItems();
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : '初始化音频历史记录服务失败';
          console.error('[AudioHistoryStore] Initialization error:', error);
          set({
            error: errorMessage,
            isLoading: false,
            isInitialized: false,
          });
        }
      },

      // 加载历史记录
      loadItems: async (filter?: AudioHistoryFilter) => {
        const { service, isInitialized } = get();

        if (!isInitialized || !service) {
          console.warn('[AudioHistoryStore] Service not initialized, skipping loadItems');
          return;
        }

        set({ isLoading: true, error: null });

        try {
          const filterToUse = filter || get().filter;
          const items = await service.searchHistory(filterToUse);

          set({
            items,
            isLoading: false,
            filter: filterToUse,
          });
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : '加载历史记录失败';
          console.error('[AudioHistoryStore] Load items error:', error);
          set({
            error: errorMessage,
            isLoading: false,
          });
        }
      },

      // 创建历史记录
      createItem: async (file: File, transcriptionText?: string, translationText?: string) => {
        const { service, isInitialized } = get();

        if (!isInitialized || !service) {
          throw new Error('服务未初始化');
        }

        set({ isLoading: true, error: null });

        try {
          // 统一写路径：同时写 audio 详情与统一历史摘要
          const item = await createVoiceHistoryRecord(service, {
            file,
            transcriptionText,
            translationText,
          });

          set((state) => ({
            items: [item, ...state.items],
            isLoading: false,
          }));

          // 更新统计信息
          get().loadStats();

          return item;
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : '创建历史记录失败';
          console.error('[AudioHistoryStore] Create item error:', error);
          set({
            error: errorMessage,
            isLoading: false,
          });
          throw error;
        }
      },

      // 更新历史记录
      updateItem: async (id: string, updates: Partial<AudioHistoryItem>) => {
        const { service, isInitialized } = get();

        if (!isInitialized || !service) {
          console.warn('[AudioHistoryStore] Service not initialized');
          return;
        }

        try {
          const updatedItem = await updateVoiceHistoryItem(service, id, updates);

          set((state) => ({
            items: state.items.map((item) => (item.id === id ? updatedItem : item)),
            currentItem: state.currentItem?.id === id ? updatedItem : state.currentItem,
          }));
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : '更新历史记录失败';
          console.error('[AudioHistoryStore] Update item error:', error);
          set({ error: errorMessage });
          throw error;
        }
      },

      // 更新处理状态
      updateProcessingStatus: async (
        id: string,
        status: ProcessingStatus,
        data?: {
          transcriptionText?: string;
          translationText?: string;
          segments?: AudioHistoryItem['segments'];
          errorMessage?: string;
        }
      ) => {
        const { service, isInitialized } = get();

        if (!isInitialized || !service) {
          console.warn('[AudioHistoryStore] Service not initialized');
          return;
        }

        try {
          const updatedItem = await updateVoiceProcessingStatus(service, id, status, data);

          set((state) => ({
            items: state.items.map((item) => (item.id === id ? updatedItem : item)),
            currentItem: state.currentItem?.id === id ? updatedItem : state.currentItem,
          }));

          // 如果状态变为完成或错误，更新统计信息
          if (status === 'completed' || status === 'error') {
            get().loadStats();
          }
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : '更新处理状态失败';
          console.error('[AudioHistoryStore] Update status error:', error);
          set({ error: errorMessage });
        }
      },

      // 音频库入口删除：音频详情与统一历史摘要一起删除（删两侧）
      deleteItem: async (id: string) => {
        const { service, isInitialized } = get();

        if (!isInitialized || !service) {
          console.warn('[AudioHistoryStore] Service not initialized');
          return;
        }

        try {
          await deleteVoiceHistoryRecord(service, id);

          set((state) => ({
            items: state.items.filter((item) => item.id !== id),
            currentItem: state.currentItem?.id === id ? null : state.currentItem,
            selectedIds: state.selectedIds.filter((selectedId) => selectedId !== id),
          }));

          // 更新统计信息
          get().loadStats();
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : '删除历史记录失败';
          console.error('[AudioHistoryStore] Delete item error:', error);
          set({ error: errorMessage });
          throw error;
        }
      },

      // 历史页发起删除：只删音频侧，避免与已完成的统一历史删除重复
      deleteAudioItemOnly: async (id: string) => {
        const { service, isInitialized } = get();

        if (!isInitialized || !service) {
          console.warn('[AudioHistoryStore] Service not initialized');
          return;
        }

        try {
          await service.deleteItem(id);

          set((state) => ({
            items: state.items.filter((item) => item.id !== id),
            currentItem: state.currentItem?.id === id ? null : state.currentItem,
            selectedIds: state.selectedIds.filter((selectedId) => selectedId !== id),
          }));

          // 更新统计信息
          get().loadStats();
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : '删除历史记录失败';
          console.error('[AudioHistoryStore] Delete audio item only error:', error);
          set({ error: errorMessage });
          throw error;
        }
      },

      // 删除选中的历史记录
      deleteSelectedItems: async () => {
        const { service, selectedIds, isInitialized } = get();

        if (!isInitialized || !service) {
          console.warn('[AudioHistoryStore] Service not initialized');
          return;
        }

        if (selectedIds.length === 0) {
          return;
        }

        // 保存 selectedIds 的副本，因为 set 后会清空
        const idsToDelete = [...selectedIds];

        try {
          // 统一写路径：批量删除 audio 详情与统一历史摘要
          await deleteVoiceHistoryRecords(service, idsToDelete);

          set((state) => ({
            items: state.items.filter((item) => !idsToDelete.includes(item.id)),
            currentItem: idsToDelete.includes(state.currentItem?.id || '')
              ? null
              : state.currentItem,
            selectedIds: [],
          }));

          // 更新统计信息
          get().loadStats();
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : '批量删除失败';
          console.error('[AudioHistoryStore] Delete selected error:', error);
          set({ error: errorMessage });
          throw error;
        }
      },

      // 设置当前项目
      setCurrentItem: (item: AudioHistoryItem | null) => {
        set({ currentItem: item });
      },

      // 设置过滤条件
      setFilter: (filter: AudioHistoryFilter) => {
        set({ filter });
        get().loadItems(filter);
      },

      // 设置选中项目
      setSelectedIds: (ids: string[]) => {
        set({ selectedIds: ids });
      },

      // 切换选中状态
      toggleSelection: (id: string) => {
        set((state) => ({
          selectedIds: state.selectedIds.includes(id)
            ? state.selectedIds.filter((selectedId) => selectedId !== id)
            : [...state.selectedIds, id],
        }));
      },

      // 清除选中
      clearSelection: () => {
        set({ selectedIds: [] });
      },

      // 全选
      selectAll: () => {
        const { items } = get();
        set({ selectedIds: items.map((item) => item.id) });
      },

      // 加载统计信息
      loadStats: async () => {
        const { service, isInitialized } = get();

        if (!isInitialized || !service) {
          return;
        }

        try {
          const stats = await service.getStatistics();
          set({ stats });
        } catch (error) {
          console.error('[AudioHistoryStore] Load stats error:', error);
          // 不设置错误状态，因为统计信息加载失败不应该影响主要功能
        }
      },

      // 获取存储信息
      getStorageInfo: async () => {
        const { service, isInitialized } = get();

        if (!isInitialized || !service) {
          return null;
        }

        try {
          return await service.getStorageInfo();
        } catch (error) {
          console.error('[AudioHistoryStore] Get storage info error:', error);
          return null;
        }
      },

      // 清除错误
      clearError: () => {
        set({ error: null });
      },

      // 清除所有历史记录
      clearAll: async () => {
        const { service, isInitialized } = get();

        if (!isInitialized || !service) {
          console.warn('[AudioHistoryStore] Service not initialized');
          return;
        }

        // 获取所有 ID 用于同步删除
        const allIds = get().items.map((item) => item.id);

        try {
          set({ isLoading: true, error: null });

          // 统一写路径：清 audio 存储 + 删除统一历史对应记录
          await clearVoiceHistory(service, allIds);

          set({
            items: [],
            currentItem: null,
            selectedIds: [],
            stats: {
              totalItems: 0,
              totalSize: 0,
              completedItems: 0,
              errorItems: 0,
            },
            isLoading: false,
          });
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : '清除历史记录失败';
          console.error('[AudioHistoryStore] Clear all error:', error);
          set({
            error: errorMessage,
            isLoading: false,
          });
          throw error;
        }
      },

      // 清理旧记录
      cleanOldRecords: async (options: {
        olderThanDays?: number;
        keepCount?: number;
        targetSizeBytes?: number;
      }) => {
        const { service, isInitialized } = get();

        if (!isInitialized || !service) {
          throw new Error('服务未初始化');
        }

        try {
          set({ isLoading: true, error: null });

          const deletedCount = await service.cleanOldRecords(options);

          // 清理后重新加载列表与统计
          await get().loadItems();
          await get().loadStats();

          set({ isLoading: false });

          return deletedCount;
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : '清理旧记录失败';
          console.error('[AudioHistoryStore] Clean old records error:', error);
          set({
            error: errorMessage,
            isLoading: false,
          });
          throw error;
        }
      },

      // 验证和修复数据
      validateAndRepairData: async () => {
        const { service, isInitialized } = get();

        if (!isInitialized || !service) {
          throw new Error('服务未初始化');
        }

        try {
          set({ isLoading: true, error: null });

          const result = await service.validateAndRepairData();

          // 校验后重新加载列表与统计
          await get().loadItems();
          await get().loadStats();

          set({ isLoading: false });

          return result;
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : '验证数据失败';
          console.error('[AudioHistoryStore] Validate and repair error:', error);
          set({
            error: errorMessage,
            isLoading: false,
          });
          throw error;
        }
      },

      // 迁移数据
      migrateData: async () => {
        const { service, isInitialized } = get();

        if (!isInitialized || !service) {
          throw new Error('服务未初始化');
        }

        try {
          set({ isLoading: true, error: null });

          const result = await service.migrateData();

          // 迁移后重新加载列表与统计
          await get().loadItems();
          await get().loadStats();

          set({ isLoading: false });

          return result;
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : '数据迁移失败';
          console.error('[AudioHistoryStore] Migrate data error:', error);
          set({
            error: errorMessage,
            isLoading: false,
          });
          throw error;
        }
      },

      // 重置状态
      reset: () => {
        set({
          items: [],
          currentItem: null,
          filter: {},
          stats: null,
          isLoading: false,
          error: null,
          selectedIds: [],
          // 保持 isInitialized 和 service，因为它们可以被重用
        });
      },
    }),
    {
      name: 'audio-history-store',
    }
  )
);

// ==================== 选择器 Hooks ====================

/**
 * 获取全部历史记录的 Hook
 */
export const useHistoryItems = () => useAudioHistoryStore((state) => state.items);

/**
 * 获取当前记录的 Hook
 */
export const useCurrentHistoryItem = () => useAudioHistoryStore((state) => state.currentItem);

/**
 * 获取加载状态的 Hook
 */
export const useHistoryLoading = () => useAudioHistoryStore((state) => state.isLoading);

/**
 * 获取错误状态的 Hook
 */
export const useHistoryError = () => useAudioHistoryStore((state) => state.error);

/**
 * 获取已选中 ID 列表的 Hook
 */
export const useSelectedHistoryIds = () => useAudioHistoryStore((state) => state.selectedIds);

/**
 * 获取统计信息的 Hook
 */
export const useHistoryStats = () => useAudioHistoryStore((state) => state.stats);

/**
 * 获取筛选条件的 Hook
 */
export const useHistoryFilter = () => useAudioHistoryStore((state) => state.filter);

/**
 * 获取初始化状态的 Hook
 */
export const useHistoryInitialized = () => useAudioHistoryStore((state) => state.isInitialized);

/**
 * 获取全部动作的 Hook
 * 返回稳定引用以避免无限循环
 */
export const useHistoryActions = () => {
  const initializeService = useAudioHistoryStore((state) => state.initializeService);
  const loadItems = useAudioHistoryStore((state) => state.loadItems);
  const createItem = useAudioHistoryStore((state) => state.createItem);
  const updateItem = useAudioHistoryStore((state) => state.updateItem);
  const deleteItem = useAudioHistoryStore((state) => state.deleteItem);
  const deleteAudioItemOnly = useAudioHistoryStore((state) => state.deleteAudioItemOnly);
  const deleteSelectedItems = useAudioHistoryStore((state) => state.deleteSelectedItems);
  const updateProcessingStatus = useAudioHistoryStore((state) => state.updateProcessingStatus);
  const setCurrentItem = useAudioHistoryStore((state) => state.setCurrentItem);
  const setFilter = useAudioHistoryStore((state) => state.setFilter);
  const setSelectedIds = useAudioHistoryStore((state) => state.setSelectedIds);
  const toggleSelection = useAudioHistoryStore((state) => state.toggleSelection);
  const clearSelection = useAudioHistoryStore((state) => state.clearSelection);
  const selectAll = useAudioHistoryStore((state) => state.selectAll);
  const loadStats = useAudioHistoryStore((state) => state.loadStats);
  const getStorageInfo = useAudioHistoryStore((state) => state.getStorageInfo);
  const clearError = useAudioHistoryStore((state) => state.clearError);
  const clearAll = useAudioHistoryStore((state) => state.clearAll);
  const cleanOldRecords = useAudioHistoryStore((state) => state.cleanOldRecords);
  const validateAndRepairData = useAudioHistoryStore((state) => state.validateAndRepairData);
  const migrateData = useAudioHistoryStore((state) => state.migrateData);
  const reset = useAudioHistoryStore((state) => state.reset);

  return {
    initializeService,
    loadItems,
    createItem,
    updateItem,
    deleteItem,
    deleteAudioItemOnly,
    deleteSelectedItems,
    updateProcessingStatus,
    setCurrentItem,
    setFilter,
    setSelectedIds,
    toggleSelection,
    clearSelection,
    selectAll,
    loadStats,
    getStorageInfo,
    clearError,
    clearAll,
    cleanOldRecords,
    validateAndRepairData,
    migrateData,
    reset,
  };
};
