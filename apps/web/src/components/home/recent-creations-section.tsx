'use client';

import React, { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowRight,
  Bot,
  Clock,
  Image as ImageIcon,
  MessageSquare,
  Mic,
  Plus,
  Search,
  Sparkles,
  Video as VideoIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { formatRelativeTime } from '@/lib/utils/history-helpers';
import {
  getHistoryItemHref,
  pickRecentHistoryItems,
  RECENT_CREATION_TYPE_META,
} from '@/lib/utils/recent-creation-nav';
import {
  useHistoryInitialized,
  useHistoryItems,
  useHistoryLoading,
} from '@/stores/history-store';
import { useConversationsStore } from '@/stores/conversations-store';
import {
  filterHistoryItems,
  mergeHistoryWithConversations,
} from '@/lib/history/project-conversations';
import {
  isHistoryType,
  type HistoryItem,
  type HistoryType,
  type ImageHistoryItem,
} from '@/types/history';

const TYPE_ICONS: Record<HistoryType, React.ComponentType<{ className?: string }>> = {
  chat: MessageSquare,
  voice: Mic,
  image: ImageIcon,
  video: VideoIcon,
  agent: Bot,
};

/** 未知历史类型的兜底展示配置，防止遗留或异常类型触发运行时异常 */
const FALLBACK_TYPE_META = {
  label: '记录',
  accent: 'text-slate-600 dark:text-slate-400',
  chip: 'bg-slate-100 text-slate-700 dark:bg-slate-800/60 dark:text-slate-300',
  iconBg: 'bg-slate-100/80 dark:bg-slate-800/50',
};

type RecentCreationsSectionProps = {
  className?: string;
};

export function RecentCreationsSection({ className }: RecentCreationsSectionProps) {
  const router = useRouter();
  const items = useHistoryItems();
  const isInitialized = useHistoryInitialized();
  const isLoading = useHistoryLoading();
  const conversations = useConversationsStore((state) => state.conversations);
  const conversationsLoaded = useConversationsStore((state) => state.isLoaded);
  const createConversation = useConversationsStore((state) => state.createConversation);

  const [previewImage, setPreviewImage] = useState<ImageHistoryItem | null>(null);
  const [query, setQuery] = useState('');

  const supportedItems = useMemo(
    () => items.filter((item) => Boolean(item) && isHistoryType(item.type)),
    [items]
  );
  const mergedItems = useMemo(
    () => mergeHistoryWithConversations(supportedItems, conversations),
    [supportedItems, conversations]
  );
  const matchedItems = useMemo(
    () => filterHistoryItems(mergedItems, { search: query }),
    [mergedItems, query]
  );
  const recentItems = useMemo(() => {
    if (!isInitialized || !conversationsLoaded) return [];
    return query.trim() ? matchedItems.slice(0, 8) : pickRecentHistoryItems(matchedItems, 3);
  }, [conversationsLoaded, isInitialized, matchedItems, query]);

  const handleOpenItem = useCallback(
    (item: HistoryItem) => {
      if (item.type === 'image') {
        setPreviewImage(item);
        return;
      }
      const href = getHistoryItemHref(item);
      if (href) router.push(href);
    },
    [router]
  );

  const handleNewProject = useCallback(() => {
    createConversation();
    router.push('/chat?new=true');
  }, [createConversation, router]);

  const recordsReady = isInitialized && conversationsLoaded;
  const showSkeleton = !recordsReady || (isLoading && recentItems.length === 0);

  const submitSearch = useCallback(() => {
    const keyword = query.trim();
    router.push(keyword ? `/history?q=${encodeURIComponent(keyword)}` : '/history');
  }, [query, router]);

  return (
    <section className={cn('space-y-4', className)}>
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-lg sm:text-xl font-bold flex items-center gap-2 text-slate-900 dark:text-white">
            <Clock className="w-5 h-5 text-blue-500" />
            最近创作
          </h2>
          <p className="mt-1 text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            来自统一历史记录，点击继续上次创作
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0 text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
          asChild
        >
          <Link
            href={query.trim() ? `/history?q=${encodeURIComponent(query.trim())}` : '/history'}
            className="flex items-center gap-1"
          >
            查看全部
            <ArrowRight className="w-4 h-4" />
          </Link>
        </Button>
      </div>

      <form
        className="relative"
        onSubmit={(event) => {
          event.preventDefault();
          submitSearch();
        }}
      >
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索对话、标题或内容"
          aria-label="搜索最近创作"
          className="h-11 w-full rounded-xl border border-slate-200/80 bg-white py-2 pl-9 pr-3 text-sm text-slate-700 outline-none transition-[border-color,box-shadow] duration-fast placeholder:text-slate-400 focus:border-primary focus:ring-2 focus:ring-primary/20 dark:border-slate-700/60 dark:bg-slate-900/70 dark:text-slate-200"
        />
      </form>

      <div
        data-testid="recent-creations-grid"
        className="grid grid-cols-2 gap-3 sm:gap-4 lg:gap-6 xl:grid-cols-4"
      >
        {showSkeleton &&
          Array.from({ length: 3 }).map((_, index) => (
            <RecentCreationSkeleton key={`skeleton-${index}`} />
          ))}

        {!showSkeleton &&
          recentItems.map((item) => (
            <RecentCreationCard
              key={item.id}
              item={item}
              onOpen={() => handleOpenItem(item)}
            />
          ))}

        {!showSkeleton && recentItems.length === 0 && <RecentCreationEmpty query={query.trim()} />}

        <button
          type="button"
          onClick={handleNewProject}
          className={cn(
            'min-w-0 w-full',
            'flex min-h-[156px] sm:min-h-[168px] flex-col items-center justify-center gap-3 rounded-2xl',
            'border border-dashed border-slate-200 dark:border-slate-700',
            'bg-white/40 dark:bg-slate-900/20',
            'text-slate-500 dark:text-slate-400',
            'select-none transition-[border-color,background-color,color,transform] duration-fast ease-out-expo',
            '[@media(hover:hover)_and_(pointer:fine)]:hover:border-blue-300 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-blue-50/60 [@media(hover:hover)_and_(pointer:fine)]:hover:text-blue-600',
            'dark:[@media(hover:hover)_and_(pointer:fine)]:hover:border-blue-700 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:bg-blue-950/20 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:text-blue-400',
            'active:scale-[0.97]'
          )}
        >
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white shadow-sm dark:bg-slate-800">
            <Plus className="h-5 w-5" />
          </span>
          <span className="text-sm font-medium">新建对话</span>
        </button>
      </div>

      <Dialog open={!!previewImage} onOpenChange={(open) => !open && setPreviewImage(null)}>
        <DialogContent className="max-w-3xl border-slate-200/80 bg-white/95 p-0 backdrop-blur-xl dark:border-slate-700/80 dark:bg-slate-900/95">
          {previewImage ? (
            <>
              <DialogHeader className="px-5 pt-5 pb-0">
                <DialogTitle className="line-clamp-1 text-left">{previewImage.title}</DialogTitle>
              </DialogHeader>
              <div className="px-5 pb-5 pt-3">
                <div className="overflow-hidden rounded-xl bg-slate-100 dark:bg-slate-950">
                  <img
                    src={previewImage.imageUrl}
                    alt={previewImage.title}
                    className="max-h-[60vh] w-full object-contain"
                  />
                </div>
                <p className="mt-3 line-clamp-2 text-sm text-slate-500 dark:text-slate-400">
                  {previewImage.prompt}
                </p>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button size="sm" asChild>
                    <Link href="/image">继续绘图</Link>
                  </Button>
                  <Button size="sm" variant="outline" asChild>
                    <Link href="/history">在历史中查看</Link>
                  </Button>
                </div>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function RecentCreationCard({
  item,
  onOpen,
}: {
  item: HistoryItem;
  onOpen: () => void;
}) {
  const meta = RECENT_CREATION_TYPE_META[item.type] ?? FALLBACK_TYPE_META;
  const Icon = TYPE_ICONS[item.type] ?? Sparkles;
  const preview = 'preview' in item && item.preview ? item.preview : '暂无预览';

  return (
    <button
      type="button"
      data-testid="recent-creation-card"
      onClick={onOpen}
      className={cn(
        'min-w-0 w-full text-left',
        'group flex h-full flex-col overflow-hidden rounded-2xl',
        'border border-slate-200/80 dark:border-slate-800/80',
        'bg-white/70 dark:bg-slate-900/50 backdrop-blur-md',
        'shadow-sm select-none transition-[transform,box-shadow,border-color] duration-200 ease-out-expo',
        '[@media(hover:hover)_and_(pointer:fine)]:hover:-translate-y-1 [@media(hover:hover)_and_(pointer:fine)]:hover:border-blue-200 [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-[0_12px_28px_-12px_rgba(59,130,246,0.22)]',
        'dark:[@media(hover:hover)_and_(pointer:fine)]:hover:border-blue-800/60',
        'active:scale-[0.97]'
      )}
    >
      <div className="relative aspect-[16/10] w-full overflow-hidden bg-slate-50 dark:bg-slate-950/80">
        {item.type === 'image' && 'imageUrl' in item && item.imageUrl ? (
          <img
            src={item.imageUrl}
            alt={item.title}
            className="h-full w-full object-cover transition-transform duration-200 ease-out-expo [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.03]"
          />
        ) : (
          <div className="flex h-full flex-col justify-end p-3 pt-9 sm:p-4 sm:pt-10">
            <p className="line-clamp-3 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              {preview}
            </p>
          </div>
        )}

        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-black/25 to-transparent" />

        <span
          data-testid="recent-creation-type-badge"
          className={cn(
            'absolute left-2.5 top-2.5 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium backdrop-blur-md sm:left-3 sm:top-3',
            item.type === 'image' ? 'bg-black/45 text-white' : meta.chip
          )}
        >
          <Icon className="h-3 w-3" />
          {meta.label}
        </span>
      </div>

      <div className="flex flex-1 flex-col gap-1 p-3 pt-2.5 sm:p-4 sm:pt-3">
        <h3 className="line-clamp-1 text-sm font-semibold text-slate-800 dark:text-slate-100">
          {item.title}
        </h3>
        <div className="mt-auto flex items-center justify-between gap-2 text-xs text-slate-400">
          <span className="truncate">{formatRelativeTime(item.updatedAt || item.createdAt)}</span>
          <span
            className={cn(
              'shrink-0 font-medium opacity-80 transition-opacity duration-fast [@media(hover:hover)_and_(pointer:fine)]:opacity-0 [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-100',
              meta.accent
            )}
          >
            继续
          </span>
        </div>
      </div>
    </button>
  );
}

function RecentCreationEmpty({ query }: { query: string }) {
  return (
    <div
      className={cn(
        'min-w-0 w-full col-span-2 xl:col-span-3',
        'flex flex-col justify-center rounded-2xl border border-slate-200/70 dark:border-slate-800/70',
        'bg-white/50 dark:bg-slate-900/30 px-5 py-8 backdrop-blur-sm'
      )}
    >
      <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-500 dark:bg-blue-950/40">
        <Sparkles className="h-5 w-5" />
      </div>
      <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
        {query ? `没有和「${query}」有关的记录` : '还没有创作记录'}
      </p>
      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
        {query
          ? '换个词，或回到对话继续上次的会话'
          : '完成一次对话、语音转写或图像生成后，会在这里自动出现'}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        {query ? (
          <Button size="sm" variant="outline" asChild>
            <Link href={`/history?q=${encodeURIComponent(query)}`}>在历史中查看</Link>
          </Button>
        ) : null}
        <Button size="sm" variant="outline" asChild>
          <Link href="/chat?new=true">去对话</Link>
        </Button>
        <Button size="sm" variant="outline" asChild>
          <Link href="/voice">去转写</Link>
        </Button>
        <Button size="sm" variant="outline" asChild>
          <Link href="/image">去绘图</Link>
        </Button>
      </div>
    </div>
  );
}

function RecentCreationSkeleton() {
  return (
    <div className="min-w-0 w-full overflow-hidden rounded-2xl border border-slate-200/60 dark:border-slate-800/60 bg-white/60 dark:bg-slate-900/40">
      <div className="aspect-[16/10] animate-pulse bg-slate-100 dark:bg-slate-800/80" />
      <div className="space-y-2 p-4">
        <div className="h-4 w-2/3 animate-pulse rounded bg-slate-100 dark:bg-slate-800" />
        <div className="h-3 w-1/3 animate-pulse rounded bg-slate-100 dark:bg-slate-800" />
      </div>
    </div>
  );
}

/** 侧边栏最近文件列表（同样来自统一历史，支持搜索过滤） */
export function RecentFilesSidebarList({ query = '' }: { query?: string }) {
  const items = useHistoryItems();
  const isInitialized = useHistoryInitialized();
  const conversations = useConversationsStore((state) => state.conversations);
  const conversationsLoaded = useConversationsStore((state) => state.isLoaded);
  const supportedItems = useMemo(
    () => items.filter((item) => Boolean(item) && isHistoryType(item.type)),
    [items]
  );
  const recentItems = useMemo(() => {
    if (!isInitialized || !conversationsLoaded) return [];
    return pickRecentHistoryItems(
      filterHistoryItems(mergeHistoryWithConversations(supportedItems, conversations), {
        search: query,
      }),
      4
    );
  }, [conversations, conversationsLoaded, isInitialized, supportedItems, query]);
  const router = useRouter();

  if (!isInitialized || !conversationsLoaded) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-9 animate-pulse rounded-lg bg-slate-100/80 dark:bg-slate-800/50" />
        ))}
      </div>
    );
  }

  if (recentItems.length === 0) {
    return (
      <p className="px-2 py-1 text-xs text-slate-400">
        {query.trim() ? '未找到匹配的最近文件' : '暂无最近文件，开始创作后会出现在这里'}
      </p>
    );
  }

  return (
    <div className="space-y-1">
      {recentItems.map((item) => {
        const meta = RECENT_CREATION_TYPE_META[item.type] ?? FALLBACK_TYPE_META;
        const Icon = TYPE_ICONS[item.type] ?? Sparkles;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              if (item.type === 'image') {
                router.push('/history');
                return;
              }
              const href = getHistoryItemHref(item);
              if (href) router.push(href);
            }}
            className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left select-none transition-[background-color,transform] duration-fast ease-out-expo hover:bg-slate-100/80 active:scale-[0.98] dark:hover:bg-slate-800/50"
          >
            <span className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-lg', meta.iconBg, meta.accent)}>
              <Icon className="h-3.5 w-3.5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm text-slate-600 dark:text-slate-300">{item.title}</span>
              <span className="block text-[10px] text-slate-400">{formatRelativeTime(item.updatedAt || item.createdAt)}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
