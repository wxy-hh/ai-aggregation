'use client';

import React from 'react';
import { Trash2, GitCompareArrows } from 'lucide-react';
import type { HistoryItem, HistorySelectionProps } from '@/types/history';

/** 各类型记录的图标与副标题：副标题是类型特有信息在紧凑行里的唯一落点 */
const TYPE_META: Record<
  HistoryItem['type'],
  { label: string; subtitle?: (item: HistoryItem) => string }
> = {
  chat: { label: '对话' },
  voice: { label: '语音', subtitle: (item) => (item.type === 'voice' ? item.duration : '') },
  image: { label: '图片' },
  video: { label: '视频', subtitle: (item) => (item.type === 'video' ? `${item.durationSec ?? 0}s` : '') },
  destiny: {
    label: '命理',
    subtitle: (item) => (item.type === 'destiny' ? item.subType : ''),
  },
  agent: { label: '智能体' },
};

interface HistoryListRowProps extends HistorySelectionProps {
  item: HistoryItem;
  /** 单条删除 */
  onDelete?: (id: string) => void;
  /** 打开记录（选择态下不触发） */
  onOpen?: (item: HistoryItem) => void;
}

/**
 * 历史记录的通用列表行：一套行覆盖全部类型（类型图标 + 标题 + 摘要 + 模型 + 时间 + 单删）。
 * 类型差异只体现在图标与副标题上，不为单个类型另立专用行。
 */
export function HistoryListRow({
  item,
  selectionMode,
  selected,
  onToggleSelect,
  onDelete,
  onOpen,
}: HistoryListRowProps) {
  const meta = TYPE_META[item.type];
  const isCompare = item.type === 'chat' && item.mode === 'compare';

  const handleClick = () => {
    if (selectionMode) {
      onToggleSelect?.(item.id);
      return;
    }
    onOpen?.(item);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={handleClick}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          handleClick();
        }
      }}
      data-testid={`history-list-row-${item.id}`}
      data-selected={selected ? 'true' : 'false'}
      className={[
        'group flex min-h-[52px] w-full cursor-pointer items-center gap-3 rounded-2xl border bg-white px-3 py-1 text-left transition-[background-color,border-color,box-shadow] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.985] dark:bg-slate-800',
        selected
          ? 'border-[#5e84fb]/[0.45] bg-[#5e84fb]/[0.06] shadow-[0_8px_20px_-14px_rgba(74,114,245,0.35)] dark:border-[#7d98ff]/[0.50] dark:bg-[#5d7cfa]/[0.12]'
          : 'border-slate-100 hover:border-slate-200 dark:border-slate-700 dark:hover:border-slate-600',
      ].join(' ')}
    >
      {selectionMode && (
        // label 包裹：把 16px 复选框的有效命中区扩到 44×44（input 是替换元素，伪元素扩展无效）
        <label
          className="-m-3.5 flex shrink-0 cursor-pointer items-center justify-center p-3.5"
          onClick={(event) => event.stopPropagation()}
        >
          <input
            type="checkbox"
            checked={selected ?? false}
            onChange={() => onToggleSelect?.(item.id)}
            aria-label={`选择记录 ${item.title}`}
            data-testid={`select-record-${item.id}`}
            className="h-4 w-4 cursor-pointer accent-[#4a72f5]"
          />
        </label>
      )}

      <div
        data-testid={`history-list-row-icon-${item.id}`}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-300"
      >
        {isCompare ? <GitCompareArrows className="h-4 w-4" /> : <span className="text-[11px] font-semibold">{meta.label}</span>}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-semibold text-slate-900 dark:text-white">
            {item.title}
          </span>
          {meta.subtitle?.(item) ? (
            <span className="shrink-0 text-[11px] text-slate-400 dark:text-slate-500">
              {meta.subtitle(item)}
            </span>
          ) : null}
        </div>
        <p className="truncate text-xs text-slate-500 dark:text-slate-400">
          {'preview' in item ? item.preview : ''}
        </p>
      </div>

      <span className="hidden shrink-0 text-xs text-slate-400 dark:text-slate-500 sm:inline">
        {'model' in item ? item.model : ''}
      </span>
      <span className="shrink-0 text-xs text-slate-400 dark:text-slate-500">{item.date}</span>

      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          onDelete?.(item.id);
        }}
        aria-label={`删除记录 ${item.title}`}
        data-testid={`delete-record-${item.id}`}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-[color,background-color,transform] duration-[160ms] ease-[var(--ease-out)] hover:bg-rose-100 hover:text-rose-500 active:scale-[0.97] dark:hover:bg-rose-900/30"
      >
        <Trash2 className="h-4 w-4" />
      </button>
    </div>
  );
}
