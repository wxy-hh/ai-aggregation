'use client';

import React from 'react';
import { AppLayout } from '@/components/layout/app-layout';
import { useState, useCallback, useEffect, useMemo } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { cn } from '@/lib/utils';
import { ChatHistoryCard } from '@/components/history/chat-history-card';
import { VoiceHistoryCard } from '@/components/history/voice-history-card';
import { ImageHistoryCard } from '@/components/history/image-history-card';
import { VideoHistoryCard } from '@/components/history/video-history-card';
import { DestinyHistoryCard } from '@/components/history/destiny-history-card';
import { AgentRunHistoryView } from '@/components/history/agent-run-history-view';
import { HistoryMasonryGrid, HistoryMasonryItem } from '@/components/history/history-masonry-grid';
import { HistoryListRow } from '@/components/history/history-list-row';
import { HistoryDeleteDialog } from '@/components/history/history-delete-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useHistoryStore } from '@/stores/history-store';
import { useConversationsStore } from '@/stores/conversations-store';
import {
  countHistoryStats,
  filterHistoryItems,
  mergeHistoryWithConversations,
} from '@/lib/history/project-conversations';
import { conversationOrchestrator } from '@/stores/conversation-orchestrator';
import { AuthGuard } from '@/components/auth/auth-guard';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import type { HistoryItem, HistoryType, ImageHistoryItem, VideoHistoryItem } from '@/types/history';

const tabs = [
  { id: 'all', label: '全部' },
  { id: 'chat', label: '对话' },
  { id: 'voice', label: '语音' },
  { id: 'image', label: '图片' },
  { id: 'video', label: '视频' },
  { id: 'destiny', label: '命理' },
  { id: 'agent', label: '智能体' },
];

/** 媒体类视图：保留瀑布流以适配多比例媒体，不提供列表视图 */
const MEDIA_TABS = new Set<HistoryType>(['image', 'video']);

export default function HistoryWorkspace() {
  const [previewItem, setPreviewItem] = useState<ImageHistoryItem | VideoHistoryItem | null>(null);
  const [deleteTargets, setDeleteTargets] = useState<HistoryItem[]>([]);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isHydrated, setIsHydrated] = useState(false);
  /** 批量选择态：只有显式入口可进入，进入后勾选控件常驻 */
  const [selectionMode, setSelectionMode] = useState(false);
  /** 已选记录 id 集合：跨筛选保留，但批量操作只作用于当前可见项 */
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

  // 从 store 获取状态和操作
  const filter = useHistoryStore((state) => state.filter);
  const items = useHistoryStore((state) => state.items);
  const isLoading = useHistoryStore((state) => state.isLoading);
  // 订阅水合完成态：Dexie 异步水合会更新 items 但不改 filter/isLoading，
  // 页面若不订阅则水合完成后不会重渲染，历史记录将一直显示为空
  const isHistoryInitialized = useHistoryStore((state) => state.isInitialized);
  const setFilter = useHistoryStore((state) => state.setFilter);
  const conversations = useConversationsStore((state) => state.conversations);
  const conversationsLoaded = useConversationsStore((state) => state.isLoaded);
  const router = useRouter();
  const searchParams = useSearchParams();
  const urlQuery = searchParams.get('q') ?? '';

  const activeTab = filter.type || 'all';
  const searchQuery = filter.search || '';

  /**
   * 视图切换是页面级状态：初始值取自 URL（刷新后保持用户上次的选择），
   * 切换时同步写回 URL，便于分享与回退。
   */
  const [viewMode, setViewModeState] = useState<'grid' | 'list'>(() =>
    searchParams.get('view') === 'list' ? 'list' : 'grid'
  );

  const setViewMode = useCallback(
    (mode: 'grid' | 'list') => {
      setViewModeState(mode);
      const params = new URLSearchParams(searchParams.toString());
      if (mode === 'list') params.set('view', 'list');
      else params.delete('view');
      const next = params.toString();
      router.replace(next ? `/history?${next}` : '/history', { scroll: false });
    },
    [searchParams, router]
  );

  const setActiveTab = (type: string) => {
    setFilter({ type: type as HistoryType | 'all' });
  };

  const setSearchQuery = (search: string) => {
    setFilter({ search });
    const params = new URLSearchParams(searchParams.toString());
    if (search) params.set('q', search);
    else params.delete('q');
    const next = params.toString();
    router.replace(next ? `/history?${next}` : '/history', { scroll: false });
  };

  useEffect(() => {
    setIsHydrated(true);
  }, []);

  useEffect(() => {
    if ((filter.search ?? '') !== urlQuery) {
      setFilter({ search: urlQuery });
    }
  }, [filter.search, setFilter, urlQuery]);

  // Esc 立即退出多选态（键盘触发不加延迟动画）
  useEffect(() => {
    if (!selectionMode) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // 确认弹窗打开时，Esc 归弹窗处理，不连带退出多选态并清空已选
        if (document.querySelector('[role="dialog"]')) return;
        event.preventDefault();
        setSelectionMode(false);
        setSelectedIds(new Set());
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectionMode]);

  const mergedHistory = useMemo(
    () => mergeHistoryWithConversations(items, conversations),
    [conversations, items]
  );

  const historyReady = isHydrated && isHistoryInitialized && conversationsLoaded;
  const filteredHistory = historyReady
    ? filterHistoryItems(mergedHistory, { type: activeTab, search: searchQuery })
    : [];
  const stats = historyReady
    ? countHistoryStats(mergedHistory)
    : {
        total: 0,
        chat: 0,
        voice: 0,
        image: 0,
        video: 0,
        destiny: 0,
      };

  const isMediaTab = MEDIA_TABS.has(activeTab as HistoryType);
  const showViewToggle = activeTab !== 'agent' && !isMediaTab;
  const useListView = !isMediaTab && viewMode === 'list';

  // ============ 批量选择 ============
  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  /** 已选且当前可见的记录：批量操作与计数都只认这一部分 */
  const visibleSelectedItems = useMemo(
    () => filteredHistory.filter((item) => selectedIds.has(item.id)),
    [filteredHistory, selectedIds]
  );

  const selectAllVisible = useCallback(() => {
    // 合并而非替换：被筛选或搜索隐藏的已选项保留在集合中
    setSelectedIds((previous) => {
      const next = new Set(previous);
      filteredHistory.forEach((item) => next.add(item.id));
      return next;
    });
  }, [filteredHistory]);

  const clearSelection = useCallback(() => {
    // 只取消当前可见项的选中，被筛选或搜索隐藏的已选项保留
    setSelectedIds((previous) => {
      const next = new Set(previous);
      filteredHistory.forEach((item) => next.delete(item.id));
      return next;
    });
  }, [filteredHistory]);

  const exitSelectionMode = useCallback(() => {
    setSelectionMode(false);
    setSelectedIds(new Set());
  }, []);

  // 批量操作条的出入场：入场 200ms、退场 150ms（退场快于入场）；reduce-motion 下只保留淡入淡出
  const [dockMounted, setDockMounted] = useState(false);
  const [dockVisible, setDockVisible] = useState(false);

  useEffect(() => {
    if (visibleSelectedItems.length > 0) {
      setDockMounted(true);
      const timer = setTimeout(() => setDockVisible(true), 0);
      return () => clearTimeout(timer);
    }
    setDockVisible(false);
    const timer = setTimeout(() => setDockMounted(false), 150);
    return () => clearTimeout(timer);
  }, [visibleSelectedItems.length]);

  // ============ 删除 ============
  // 处理删除历史记录（单删与批量删共用同一个确认弹窗）
  const handleDeleteItem = useCallback((id: string) => {
    const item = useHistoryStore.getState().getItemById(id);
    const projected = mergedHistory.find((entry) => entry.id === id);
    const target = item ?? projected;
    if (!target) return;
    setDeleteTargets([target]);
  }, [mergedHistory]);

  const handleBatchDelete = useCallback(() => {
    if (visibleSelectedItems.length === 0) return;
    setDeleteTargets(visibleSelectedItems);
  }, [visibleSelectedItems]);

  const confirmDelete = useCallback(async () => {
    const ids = deleteTargets.map((item) => item.id);
    if (ids.length === 0) return;
    setIsDeleting(true);
    try {
      if (ids.length === 1) {
        // 单删：传播（会话、音频侧、接力失效）由编排模块按单条契约执行
        await conversationOrchestrator.deleteHistoryItem(ids[0]);
      } else {
        await conversationOrchestrator.deleteHistoryItems(ids);
      }
      toast.success(`已删除 ${ids.length} 条记录`);
      setDeleteTargets([]);
      setSelectedIds(new Set());
      setSelectionMode(false);
    } finally {
      setIsDeleting(false);
    }
  }, [deleteTargets]);

  // 处理媒体下载（图片与视频共用）
  const handleDownloadMedia = useCallback(async (item: ImageHistoryItem | VideoHistoryItem) => {
    try {
      // 获取媒体数据
      const sourceUrl = item.type === 'video' ? item.videoUrl : item.imageUrl;
      const response = await fetch(sourceUrl);
      const blob = await response.blob();

      // 创建下载链接
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      const extension = item.type === 'video' ? 'mp4' : 'png';
      link.download = `${item.title || 'media'}-${Date.now()}.${extension}`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
    } catch (error) {
      console.error('下载媒体失败:', error);
      // 备用方案：直接打开新窗口
      window.open(item.type === 'video' ? item.videoUrl : item.imageUrl, '_blank');
    }
  }, []);

  /** 打开记录：与卡片一致的唤起路径（视频记录内联播放，无唤起路径） */
  const handleOpenItem = useCallback(
    (item: HistoryItem) => {
      if (item.type === 'chat') {
        if (item.mode === 'compare' && item.conversationId) {
          router.push(`/chat?comparisonId=${item.conversationId}`);
        } else {
          router.push(`/chat?historyId=${item.id}`);
        }
        return;
      }
      if (item.type === 'voice') {
        router.push(`/voice?historyId=${item.id}`);
        return;
      }
      if (item.type === 'image' || item.type === 'video') {
        // 图片与视频都进入媒体预览；视频在列表视图里没有其它唤起路径
        setPreviewItem(item);
        return;
      }
      if (item.type === 'destiny') {
        // 合盘档案挂在八字工作区恢复，tab 映射到 bazi 并保留 historyId
        const tab = item.subType === 'bazi-compatibility' ? 'bazi' : item.subType;
        router.push(`/destiny?tab=${tab}&historyId=${item.id}`);
      }
    },
    [router]
  );

  /** 渲染单张卡片：卡片视图与瀑布流视图共用，接入统一的选择态入参 */
  const renderCard = (item: HistoryItem): React.ReactNode => {
    const selectionProps = {
      selectionMode,
      selected: selectedIds.has(item.id),
      onToggleSelect: toggleSelect,
    };

    if (item.type === 'chat') {
      return <ChatHistoryCard key={item.id} item={item} onDelete={handleDeleteItem} {...selectionProps} />;
    }
    if (item.type === 'voice') {
      return <VoiceHistoryCard key={item.id} item={item} onDelete={handleDeleteItem} {...selectionProps} />;
    }
    if (item.type === 'image') {
      return (
        <ImageHistoryCard
          key={item.id}
          item={item}
          onPreview={setPreviewItem}
          onDelete={handleDeleteItem}
          variant={isMediaTab ? 'masonry' : 'card'}
          {...selectionProps}
        />
      );
    }
    if (item.type === 'video') {
      return (
        <VideoHistoryCard
          key={item.id}
          item={item}
          onDelete={handleDeleteItem}
          variant={isMediaTab ? 'masonry' : 'card'}
          {...selectionProps}
        />
      );
    }
    if (item.type === 'destiny') {
      return <DestinyHistoryCard key={item.id} item={item} onDelete={handleDeleteItem} {...selectionProps} />;
    }
    return null;
  };

  return (
    <AuthGuard>
      <AppLayout>
      <div className="flex w-full h-full bg-slate-50 dark:bg-slate-950 overflow-hidden flex-col">
        {/* 第一层：页头（标题 + 总数徽章 ｜ 视图切换 + 批量管理） */}
        <header
          data-testid="history-header"
          className="flex-none border-b border-slate-200 dark:border-slate-800 px-4 py-3 md:px-6"
        >
          <div className="flex items-center justify-between gap-3">
            <h1 className="flex min-w-0 items-center gap-2 text-lg font-bold text-slate-900 dark:text-white md:text-xl">
              生成历史
              <Badge
                variant="secondary"
                className="shrink-0 whitespace-nowrap rounded px-2 py-0.5 text-xs font-normal text-blue-600 dark:text-blue-300"
              >
                {stats.total} 条记录
              </Badge>
            </h1>

            <div className="flex items-center gap-2">
              {showViewToggle && (
                <div
                  role="group"
                  aria-label="视图切换"
                  data-testid="history-view-toggle"
                  className="flex items-center gap-0.5 rounded-xl bg-slate-100 p-0.5 dark:bg-slate-900/60"
                >
                  <button
                    type="button"
                    onClick={() => setViewMode('grid')}
                    aria-pressed={viewMode === 'grid'}
                    data-testid="history-view-grid"
                    className={cn(
                      'min-h-[44px] lg:min-h-[36px] rounded-lg px-3 text-xs font-semibold transition-[background-color,color] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97]',
                      viewMode === 'grid'
                        ? 'bg-white text-[#2f55d4] shadow-[0_4px_12px_-8px_rgba(74,114,245,0.35)] dark:bg-[#121826] dark:text-[#8ea4ff]'
                        : 'text-slate-600 dark:text-slate-400'
                    )}
                  >
                    卡片
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('list')}
                    aria-pressed={viewMode === 'list'}
                    data-testid="history-view-list"
                    className={cn(
                      'min-h-[44px] lg:min-h-[36px] rounded-lg px-3 text-xs font-semibold transition-[background-color,color] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97]',
                      viewMode === 'list'
                        ? 'bg-white text-[#2f55d4] shadow-[0_4px_12px_-8px_rgba(74,114,245,0.35)] dark:bg-[#121826] dark:text-[#8ea4ff]'
                        : 'text-slate-600 dark:text-slate-400'
                    )}
                  >
                    列表
                  </button>
                </div>
              )}

              {activeTab !== 'agent' && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    if (selectionMode) {
                      exitSelectionMode();
                    } else {
                      setSelectionMode(true);
                    }
                  }}
                  data-testid="history-batch-manage-button"
                  className="min-h-[44px] rounded-xl px-3 text-xs font-bold text-slate-700 transition-colors dark:text-slate-200"
                >
                  {selectionMode ? '完成' : '批量管理'}
                </Button>
              )}
            </div>
          </div>
        </header>

        {/* 第二层：工具条（分类 Tab ｜ 搜索） */}
        <div className="flex-none px-4 py-3 md:px-6">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            {/* 选项卡 */}
            <div
              data-testid="history-tabs"
              className="bg-slate-100 dark:bg-slate-900/50 p-1 rounded-xl flex items-center gap-1 w-full md:w-auto overflow-x-auto hide-scrollbar"
            >
              {tabs.map((tab) => {
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={cn(
                      // 移动端按内容宽度排布并横向滑动，热区 ≥44px
                      'relative px-4 md:px-6 rounded-lg text-sm font-bold shrink-0 flex items-center justify-center transition-[background-color,color,box-shadow] duration-[160ms] ease-[var(--ease-out)] outline-none select-none active:scale-[0.97] h-11 sm:h-9',
                      isActive
                        ? 'bg-white text-[#2f55d4] shadow-[0_6px_18px_-12px_rgba(74,114,245,0.30)] dark:bg-[#121826] dark:text-[#8ea4ff]'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                    )}
                  >
                    {/* 左侧 3px 品牌强调竖条：与 /chat 侧栏、/knowledge 导航项同一套激活语言 */}
                    {isActive && (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-full bg-[linear-gradient(180deg,#64d6ea,#4a72f5)]"
                      />
                    )}
                    <span className="relative z-10 flex items-center whitespace-nowrap">
                      {tab.label}
                      {tab.id !== 'all' && stats[tab.id as keyof typeof stats] !== undefined && (
                        <span className={cn('ml-1.5 text-xs', isActive ? 'opacity-90' : 'opacity-60')}>
                          ({stats[tab.id as keyof typeof stats]})
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* 搜索：仅非智能体 Tab（本地历史资产流）展示 */}
            {activeTab !== 'agent' && (
              <div className="relative w-full md:max-w-xs">
                <svg
                  className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                  />
                </svg>
                <Input
                  type="text"
                  placeholder={activeTab === 'image' ? '搜索提示词...' : '搜索历史记录...'}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-10 pr-11 py-2 bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 rounded-xl text-sm focus-visible:ring-blue-500/20 focus-visible:border-blue-500 h-11 transition-[border-color,box-shadow] duration-200 ease-out"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="清空搜索"
                    data-testid="history-search-clear"
                    className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-xl text-slate-400 transition-colors duration-[160ms] ease-[var(--ease-out)] hover:text-slate-700 active:scale-[0.97] dark:hover:text-slate-200"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* 内容展示区：批量操作条挂载时留出底部空间，末行卡片不被压住 */}
        <div
          className={cn(
            'flex-1 overflow-y-auto px-4 md:px-6 custom-scrollbar transition-[padding-bottom] duration-[200ms] ease-[var(--ease-out)] motion-reduce:transition-none',
            dockMounted
              ? 'pb-[calc(var(--app-mobile-chrome-bottom)+7rem)] lg:pb-24'
              : 'pb-4 md:pb-6'
          )}
        >
          {activeTab === 'agent' ? (
            <AgentRunHistoryView />
          ) : !historyReady || isLoading ? (
            <div className="flex items-center justify-center h-64">
              <div className="animate-spin w-8 h-8 border-4 border-blue-500 border-t-transparent rounded-full" />
            </div>
          ) : useListView ? (
            <div className="flex flex-col gap-2" data-testid="history-list-view">
              {filteredHistory.map((item) => (
                <HistoryListRow
                  key={item.id}
                  item={item}
                  selectionMode={selectionMode}
                  selected={selectedIds.has(item.id)}
                  onToggleSelect={toggleSelect}
                  onDelete={handleDeleteItem}
                  onOpen={handleOpenItem}
                />
              ))}
            </div>
          ) : isMediaTab ? (
            <HistoryMasonryGrid variant={activeTab === 'image' ? 'image' : 'default'}>
              {filteredHistory.map((item) => (
                <HistoryMasonryItem key={item.id}>{renderCard(item)}</HistoryMasonryItem>
              ))}
            </HistoryMasonryGrid>
          ) : (
            <div
              data-testid="history-card-grid"
              className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 items-stretch"
            >
              {filteredHistory.map((item) => renderCard(item))}
            </div>
          )}

          {historyReady && !isLoading && activeTab !== 'agent' && filteredHistory.length === 0 && (
            <div className="flex flex-col items-center justify-center h-64 text-slate-400">
              <svg
                className="w-16 h-16 mb-4 opacity-20"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M19 11H5m14 0a7 7 0 01-7 7m7 7v1m0-1a7 7 0 01-7-7m7 7h-4m4 0a7 7 0 01-3 6M9 18h.01M9 18a7 7 0 11-7-7"
                />
              </svg>
              <p>{searchQuery ? `没有和「${searchQuery}」有关的记录` : '没有找到相关历史记录'}</p>
              <p className="text-sm mt-2">
                {searchQuery ? '搜索词会留在这里，可以改词或清空后再看全部' : '开始使用 AI 功能来创建您的第一条记录'}
              </p>
            </div>
          )}
        </div>

        {/* 批量操作条：仅在存在可见已选项时出现；层级高于底部导航、低于确认弹窗 */}
        {dockMounted && (
          <div
            className={cn(
              'pointer-events-none fixed inset-x-0 bottom-0 z-50 flex justify-center px-3 pb-[calc(var(--app-mobile-chrome-bottom)+0.5rem)] lg:pb-6 transition-[transform,opacity] duration-[150ms] ease-[var(--ease-out)] motion-reduce:transition-none',
              dockVisible ? 'translate-y-0 opacity-100 duration-[200ms]' : 'translate-y-full opacity-0'
            )}
          >
            <div
              data-testid="history-batch-action-bar"
              className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1.5 rounded-2xl border border-white/70 bg-white/90 px-2.5 py-2 shadow-[0_18px_42px_-18px_rgba(30,58,138,0.28)] backdrop-blur-xl dark:border-white/[0.13] dark:bg-[#0f1420]/90"
            >
              <span
                className="shrink-0 px-1 text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-200"
                data-testid="history-batch-selected-count"
              >
                已选 {visibleSelectedItems.length} 条
              </span>
              <button
                type="button"
                onClick={selectAllVisible}
                data-testid="history-batch-select-all"
                className="min-h-[44px] shrink-0 rounded-xl px-2.5 text-xs font-semibold text-slate-600 transition-colors duration-[160ms] ease-[var(--ease-out)] hover:text-slate-900 active:scale-[0.97] dark:text-slate-300 dark:hover:text-white"
              >
                全选当前 ({filteredHistory.length})
              </button>
              <button
                type="button"
                onClick={clearSelection}
                data-testid="history-batch-clear-selection"
                className="min-h-[44px] shrink-0 rounded-xl px-2.5 text-xs font-semibold text-slate-600 transition-colors duration-[160ms] ease-[var(--ease-out)] hover:text-slate-900 active:scale-[0.97] dark:text-slate-300 dark:hover:text-white"
              >
                取消全选
              </button>
              <button
                type="button"
                onClick={exitSelectionMode}
                data-testid="history-batch-cancel"
                className="min-h-[44px] shrink-0 rounded-xl px-2.5 text-xs font-semibold text-slate-600 transition-colors duration-[160ms] ease-[var(--ease-out)] hover:text-slate-900 active:scale-[0.97] dark:text-slate-300 dark:hover:text-white"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleBatchDelete}
                data-testid="history-batch-delete"
                className="min-h-[44px] shrink-0 rounded-xl bg-rose-500 px-3 text-xs font-semibold text-white transition-[opacity,transform] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97]"
              >
                批量删除 ({visibleSelectedItems.length})
              </button>
            </div>
          </div>
        )}

        {/* 预览弹窗 */}
        {previewItem && (
          <div
            data-testid="history-preview-overlay"
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200"
            onClick={() => setPreviewItem(null)}
          >
            {/* 统一的浮动关闭按钮 */}
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setPreviewItem(null)}
              className="absolute top-6 right-6 md:top-10 md:right-10 z-[60] p-2 md:p-3 text-white/70 hover:text-white transition-[background-color,color,transform,box-shadow] duration-200 ease-out bg-white/10 hover:bg-white/20 rounded-full backdrop-blur-xl border border-white/20 active:scale-[0.97] shadow-2xl h-12 w-12"
              title="关闭预览"
            >
              <svg
                className="w-6 h-6 md:w-8 md:h-8"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </Button>

            <div
              // h-full 而非 100dvh：遮罩自带 p-4 内边距，100dvh 会溢出被上下各裁 16px，导致底部操作按钮不可达
              className="relative w-full h-full max-w-none bg-white dark:bg-slate-900 rounded-none overflow-hidden shadow-2xl flex flex-col md:max-w-5xl md:max-h-[90vh] md:h-auto md:flex-row md:rounded-3xl transform animate-in zoom-in-95 duration-200 border border-white/10"
              onClick={(e) => e.stopPropagation()}
            >
              {/* 左侧：图片容器（移动端固定 45dvh，避免 flex-1 无上限把信息面板挤没；桌面端维持 flex-1） */}
              <div className="flex-none h-[45dvh] md:h-auto md:flex-1 bg-slate-100 dark:bg-slate-950 flex items-center justify-center overflow-hidden md:min-h-0">
                {previewItem.type === 'video' ? (
                  <video
                    src={previewItem.videoUrl}
                    controls
                    playsInline
                    preload="metadata"
                    className="max-w-full max-h-full object-contain"
                  />
                ) : (
                  <img
                    src={previewItem.imageUrl}
                    alt={previewItem.title}
                    className="max-w-full max-h-full object-contain"
                  />
                )}
              </div>

              {/* 右侧：信息面板（内容区独立滚动，按钮行固定不随长 prompt 被推出屏幕） */}
              <div className="w-full md:w-80 flex flex-col flex-1 min-h-0 bg-white dark:bg-slate-900 border-t md:border-t-0 md:border-l border-slate-100 dark:border-slate-800">
                <div className="p-4 md:p-6 flex-1 min-h-0 overflow-y-auto">
                  <div className="flex items-center justify-between mb-4">
                    <Badge
                      variant="outline"
                      className="px-2.5 py-1 bg-blue-100 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 text-xs font-bold rounded-lg border-blue-200 dark:border-blue-800/50"
                    >
                      {previewItem.model}
                    </Badge>
                    <span className="text-xs text-slate-400 font-medium">{previewItem.date}</span>
                  </div>

                  <h2 className="text-xl font-bold text-slate-900 dark:text-white mb-6 leading-tight">
                    {previewItem.title || '生成图片'}
                  </h2>

                  <div className="space-y-6">
                    <div>
                      <h3 className="text-[11px] font-bold text-slate-400 uppercase tracking-[0.1em] mb-3">
                        Prompt 描述
                      </h3>
                      <div className="p-4 bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-700/50 text-sm text-slate-600 dark:text-slate-300 rounded-2xl leading-relaxed italic">
                        “{'prompt' in previewItem ? previewItem.prompt : ''}”
                      </div>
                    </div>
                  </div>
                </div>

                <div className="shrink-0 p-4 md:p-6 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 gap-3 bg-slate-50/50 dark:bg-slate-800/20">
                  <Button
                    variant="outline"
                    onClick={() => handleDownloadMedia(previewItem)}
                    className="gap-2 bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-bold hover:bg-slate-50 dark:hover:bg-slate-750 shadow-sm"
                  >
                    <svg
                      className="w-4 h-4"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M4 16v1a4 4 0 004 4h10a4 4 0 004-4v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
                      />
                    </svg>
                    下载
                  </Button>
                  <Button className="gap-2 bg-blue-600 text-white font-bold hover:bg-blue-700 shadow-lg shadow-blue-500/25">
                    <svg
                      className="w-4 h-4"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3.003 3.003 0 103.316-2.684M11.684 13.342c.202.404.316.858.316 1.342m0-2.684a3.003 3.003 0 10-3.316 2.684"
                      />
                    </svg>
                    分享
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 删除二次确认弹窗（单删与批量删共用） */}
        <HistoryDeleteDialog
          items={deleteTargets}
          deleting={isDeleting}
          onOpenChange={(open) => {
            if (!open && !isDeleting) {
              setDeleteTargets([]);
            }
          }}
          onConfirm={() => {
            void confirmDelete();
          }}
        />
      </div>
    </AppLayout>
    </AuthGuard>
  );
}
