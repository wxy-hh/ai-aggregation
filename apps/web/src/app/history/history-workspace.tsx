'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { motion } from 'framer-motion';
import { cn } from '@/lib/utils';
import { AppLayout } from '@/components/layout/app-layout';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { DestinyHistoryCard } from '@/components/history/destiny-history-card';
import { HistoryMasonryGrid, HistoryMasonryItem } from '@/components/history/history-masonry-grid';
import { useHistoryStore } from '@/stores/history-store';
import { AuthGuard } from '@/components/auth/auth-guard';
import type { DestinyHistoryItem, DestinySubType } from '@/types/history';

type DestinyTabId = 'all' | DestinySubType;

const TABS: Array<{ id: DestinyTabId; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'bazi', label: '八字' },
  { id: 'bazi-compatibility', label: '合盘' },
  { id: 'ziwei', label: '紫微' },
  { id: 'qimen', label: '奇门' },
  { id: 'astrology', label: '星座' },
];

export default function HistoryWorkspace() {
  const items = useHistoryStore((state) => state.items);
  const isLoading = useHistoryStore((state) => state.isLoading);
  const filter = useHistoryStore((state) => state.filter);
  const setFilter = useHistoryStore((state) => state.setFilter);
  const deleteItem = useHistoryStore((state) => state.deleteItem);
  const router = useRouter();
  const searchParams = useSearchParams();
  const urlQuery = searchParams.get('q') ?? '';

  const [deleteId, setDeleteId] = useState<string | null>(null);
  const activeSubType = (filter.subType as DestinyTabId | undefined) ?? 'all'; // qa-mutate-ignore: filter.subType 类型仅含字符串，不含空串，?? 与 || 等价
  const searchQuery = filter.search ?? ''; // qa-mutate-ignore: 右侧为空字符串 '' 常量，?? 与 || 结果恒等

  useEffect(() => {
    if ((filter.search ?? '') !== urlQuery) { // qa-mutate-ignore: 右侧为空字符串常量，?? 与 || 结果恒等
      setFilter({ search: urlQuery });
    }
  }, [filter.search, setFilter, urlQuery]);

  const destinyItems = useMemo(() => {
    const map = new Map<string, DestinyHistoryItem>();
    for (const item of items) {
      if (item.type === 'destiny') map.set(item.id, item);
    }
    return Array.from(map.values()).sort(
      (a, b) => new Date(b.updatedAt || b.createdAt).getTime() - new Date(a.updatedAt || a.createdAt).getTime() // qa-mutate-ignore: updatedAt 由 ensureHistoryItemIdentity 保证非空 ISO 时间串，|| 与 ?? 等价
    );
  }, [items]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return destinyItems.filter((item) => {
      if (activeSubType !== 'all' && item.subType !== activeSubType) return false;
      if (!q) return true;
      return item.title.toLowerCase().includes(q) || (item.preview ?? '').toLowerCase().includes(q); // qa-mutate-ignore: 右侧回退值为空串常量，preview 非字符串默认值恒等
    });
  }, [destinyItems, activeSubType, searchQuery]);

  const setActiveTab = (id: DestinyTabId) => {
    setFilter({ type: 'all', subType: id });
  };

  const setSearchQuery = (search: string) => {
    setFilter({ search });
    const params = new URLSearchParams(searchParams.toString());
    if (search) params.set('q', search);
    else params.delete('q');
    const next = params.toString();
    router.replace(next ? `/history?${next}` : '/history', { scroll: false });
  };

  return (
    <AuthGuard>
      <AppLayout>
        <div className="flex h-full w-full flex-col overflow-hidden bg-slate-50 dark:bg-slate-950">
          <header className="flex flex-none items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-4 dark:border-slate-800 dark:bg-slate-900 md:px-6">
            <div className="flex items-center gap-3">
              <h1 className="text-lg font-bold text-slate-900 dark:text-white md:text-xl">命理档案库</h1>
              <Badge variant="secondary" className="border-0 bg-blue-100/50 text-xs text-blue-600 dark:bg-blue-900/30 dark:text-blue-300">
                {destinyItems.length} 份档案
              </Badge>
            </div>
          </header>

          <div className="flex flex-none flex-col gap-3 px-4 py-4 md:px-6">
            <div data-testid="history-tabs" className="flex w-full items-center gap-1 overflow-x-auto rounded-xl bg-slate-100 p-1 dark:bg-slate-900/50">
              {TABS.map((tab) => {
                const isActive = activeSubType === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={cn(
                      'relative flex h-11 shrink-0 items-center justify-center rounded-lg px-4 text-sm font-bold transition-colors sm:h-11',
                      isActive ? 'text-white' : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                    )}
                  >
                    {isActive && (
                      <motion.div layoutId="activeHistoryTab" className="absolute inset-0 rounded-lg bg-blue-600 shadow-sm" transition={{ type: 'spring', stiffness: 450, damping: 35 }} />
                    )}
                    <span className="relative z-10 whitespace-nowrap">{tab.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="relative max-w-md">
              <Input
                type="text"
                aria-label="搜索命理档案"
                placeholder="搜索命理档案..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="h-11 w-full rounded-xl border-slate-200 bg-white pl-4 pr-4 text-sm dark:border-slate-800 dark:bg-slate-900"
              />
            </div>
          </div>

          <div data-testid="destiny-history-grid" className="custom-scrollbar flex-1 overflow-y-auto px-4 pb-4 md:px-6 md:pb-6">
            {isLoading ? (
              <div className="flex h-64 items-center justify-center">
                <div className="h-8 w-8 animate-spin rounded-full border-4 border-blue-500 border-t-transparent" />
              </div>
            ) : filtered.length > 0 ? (
              <HistoryMasonryGrid>
                {filtered.map((item) => (
                  <HistoryMasonryItem key={item.id}>
                    <div
                      data-testid="destiny-history-card"
                      data-history-id={item.id}
                      data-sub-type={item.subType}
                      aria-label={`命理档案：${item.title}`}
                    >
                      <DestinyHistoryCard item={item} onDelete={(id) => setDeleteId(id)} />
                    </div>
                  </HistoryMasonryItem>
                ))}
              </HistoryMasonryGrid>
            ) : (
              <div className="flex h-64 flex-col items-center justify-center text-slate-400">
                <p>{searchQuery ? `没有找到与「${searchQuery}」相关的命理档案` : '暂无命理档案'}</p>
                <p className="mt-2 text-sm">完成一次命理推演后会自动保存在这里</p>
              </div>
            )}
          </div>

          <Dialog open={deleteId !== null} onOpenChange={(open) => { if (!open) setDeleteId(null); }}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>删除这份命理档案？</DialogTitle>
                <DialogDescription>删除后将从当前浏览器的本地档案库中移除，且无法恢复。</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="outline" onClick={() => setDeleteId(null)}>取消</Button>
                <Button
                  variant="destructive"
                  onClick={() => {
                    if (deleteId) deleteItem(deleteId);
                    setDeleteId(null);
                  }}
                >
                  确认删除
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </AppLayout>
    </AuthGuard>
  );
}
