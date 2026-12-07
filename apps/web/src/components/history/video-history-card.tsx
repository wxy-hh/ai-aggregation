'use client';

import React, { useState } from 'react';
import { VideoHistoryItem, HistorySelectionProps } from '@/types/history';
import { Trash2, Play } from 'lucide-react';
import { cn } from '@/lib/utils';
import { DerivationBadge } from './derivation-badge';

interface VideoHistoryCardProps extends HistorySelectionProps {
  item: VideoHistoryItem;
  onDelete?: (id: string) => void;
  /**
   * 卡片形态：'masonry' 用比例容器（瀑布流视图），'card' 用固定预览高度（等高网格视图）。
   */
  variant?: 'masonry' | 'card';
}

/**
 * 视频历史记录卡片组件（REQ-013）
 * 支持播放预览与删除，含接力派生来源展示
 */
export function VideoHistoryCard({
  item,
  onDelete,
  selectionMode,
  selected,
  onToggleSelect,
  variant = 'masonry',
}: VideoHistoryCardProps) {
  const [videoError, setVideoError] = useState(false);

  const handleDelete = (e: React.MouseEvent) => {
    e.stopPropagation();
    onDelete?.(item.id);
  };

  return (
    <div
      onClick={() => {
        // 选择态下整卡点击只切换选中
        if (selectionMode) {
          onToggleSelect?.(item.id);
        }
      }}
      data-selected={selectionMode && selected ? 'true' : 'false'}
      className={cn(
        'group relative flex flex-col overflow-hidden rounded-2xl border border-slate-100 bg-white transition-[border-color,box-shadow,background-color,transform] duration-200 ease-out active:scale-[0.985] hover:border-blue-200 hover:shadow-lg dark:border-slate-700 dark:bg-slate-800 dark:hover:border-blue-900',
        selectionMode &&
          selected &&
          'border-[#5e84fb]/[0.45] ring-2 ring-[#5e84fb]/[0.30] dark:border-[#7d98ff]/[0.50] dark:ring-[#7d98ff]/[0.35]'
      )}
    >
      {/* 删除按钮 */}
      <button
        onClick={handleDelete}
        aria-label={`删除记录 ${item.title}`}
        className={cn(
          'absolute right-3 top-3 z-10 rounded-lg bg-black/40 p-1.5 text-white/70 opacity-100 backdrop-blur-md transition-[color,background-color,opacity,transform] duration-150 ease-out active:scale-[0.97] hover:bg-red-500/30 hover:text-red-400',
          selectionMode
            ? 'opacity-100'
            : 'opacity-100 [@media(hover:hover)_and_(pointer:fine)]:opacity-0 [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-100'
        )}
        title="删除"
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>

      {selectionMode && (
        // label 包裹：把 16px 复选框的有效命中区扩到 44×44（input 是替换元素，伪元素扩展无效）
        <label
          className="absolute left-1 top-1 z-10 flex cursor-pointer items-center justify-center p-3.5"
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
        className={cn(
          'relative overflow-hidden bg-slate-100 dark:bg-slate-900',
          variant === 'card' ? 'h-44 flex-1' : 'aspect-video'
        )}
      >
        {!videoError && item.videoUrl ? (
          <video
            src={item.videoUrl}
            controls
            playsInline
            preload="metadata"
            className="absolute inset-0 h-full w-full object-cover"
            onError={() => setVideoError(true)}
          />
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-400">
            <Play className="h-10 w-10 opacity-30" />
            <span className="text-xs font-medium opacity-50">视频已过期</span>
          </div>
        )}

        {/* 模型标签 */}
        <div className="absolute left-3 top-3">
          <div className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-black/40 px-2 py-1 text-[10px] font-medium text-white backdrop-blur-md">
            {item.model}
          </div>
        </div>

        {/* 日期标签 */}
        <div className="absolute right-3 top-3 opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100">
          <span className="rounded bg-black/40 px-1.5 py-0.5 text-[10px] text-white/80 backdrop-blur-md">
            {item.date}
          </span>
        </div>
      </div>

      {/* 描述区域 */}
      <div className="p-4">
        <p className="line-clamp-2 text-sm font-medium leading-relaxed text-slate-600 dark:text-slate-300">
          {item.preview || item.prompt}
        </p>
        <DerivationBadge item={item} />
      </div>
    </div>
  );
}
