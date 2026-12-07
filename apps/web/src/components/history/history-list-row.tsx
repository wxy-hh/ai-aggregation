'use client';

import React from 'react';
import {
  ArrowRight,
  Bot,
  Film,
  GitCompareArrows,
  Image as ImageIcon,
  MessageSquare,
  Mic,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { HistoryItem, HistorySelectionProps } from '@/types/history';

type HistoryRowTone = 'mist-blue' | 'quiet-amber' | 'soft-peach' | 'dusk-violet' | 'quiet-green';

const DESTINY_LABELS: Record<string, string> = {
  bazi: '八字',
  ziwei: '紫微',
  qimen: '奇门',
  astrology: '星座',
  'bazi-compatibility': '合盘',
};

/** 各类型记录的视觉色域、副标签与图标口径（对齐 /home 五大域） */
const TYPE_META: Record<
  HistoryItem['type'],
  {
    label: string;
    tone: HistoryRowTone;
    monoSubtitle?: boolean;
    subtitle?: (item: HistoryItem) => string;
  }
> = {
  chat: {
    label: '对话',
    tone: 'mist-blue',
    subtitle: (item) => (item.type === 'chat' && item.mode === 'compare' ? '对比' : ''),
  },
  voice: {
    label: '语音',
    tone: 'quiet-amber',
    monoSubtitle: true,
    subtitle: (item) => (item.type === 'voice' ? item.duration : ''),
  },
  image: {
    label: '图片',
    tone: 'soft-peach',
  },
  video: {
    label: '视频',
    tone: 'dusk-violet',
    monoSubtitle: true,
    subtitle: (item) => (item.type === 'video' ? `${item.durationSec ?? 0}s` : ''),
  },
  destiny: {
    label: '命理',
    tone: 'quiet-green',
    subtitle: (item) =>
      item.type === 'destiny' ? (DESTINY_LABELS[item.subType] ?? item.subType) : '',
  },
  agent: {
    label: '智能体',
    tone: 'mist-blue',
  },
};

/** 清洗单行摘要中的原始 Markdown 语法，保留干净可读的正文 */
function formatListPreview(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/#{1,6}\s*/g, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+-\s+/g, ' · ')
    .replace(/\s+/g, ' ')
    .trim();
}

function renderTypeIcon(item: HistoryItem): React.ReactNode {
  if (item.type === 'chat' && item.mode === 'compare') {
    return <GitCompareArrows className="h-4 w-4" strokeWidth={1.9} />;
  }
  if (item.type === 'chat') {
    return <MessageSquare className="h-4 w-4" strokeWidth={1.9} />;
  }
  if (item.type === 'voice') {
    return <Mic className="h-4 w-4" strokeWidth={1.9} />;
  }
  if (item.type === 'image') {
    if (item.imageUrl) {
      return (
        <img
          src={item.imageUrl}
          alt=""
          aria-hidden="true"
          className="h-full w-full object-cover"
        />
      );
    }
    return <ImageIcon className="h-4 w-4" strokeWidth={1.9} />;
  }
  if (item.type === 'video') {
    return <Film className="h-4 w-4" strokeWidth={1.9} />;
  }
  if (item.type === 'destiny') {
    return <Sparkles className="h-4 w-4" strokeWidth={1.9} />;
  }
  return <Bot className="h-4 w-4" strokeWidth={1.9} />;
}

interface HistoryListRowProps extends HistorySelectionProps {
  item: HistoryItem;
  /** 单条删除 */
  onDelete?: (id: string) => void;
  /** 打开记录（选择态下不触发） */
  onOpen?: (item: HistoryItem) => void;
}

/**
 * 历史记录的通用列表行：
 * - 液态膜玻璃账本内的紧凑单行条目，按记录类型绑定 /home 五大域渐变光球与径向微光折射；
 * - 批量选择态下，左侧 38×38 图标原位让位给复选框（0px 横向位移，44×44 触控热区）；
 * - 桌面指针设备上删除按钮在行 hover / focus-within 时显现，触屏设备保持常显。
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
  const subtitle = meta.subtitle?.(item) ?? '';
  const preview = 'preview' in item ? formatListPreview(item.preview) : '';
  const model = 'model' in item ? item.model : '';
  const hasImageThumb = item.type === 'image' && Boolean(item.imageUrl);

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
      data-tone={meta.tone}
      data-selected={selected ? 'true' : 'false'}
      className={cn(
        'history-list-row group flex min-h-[64px] sm:min-h-[68px] w-full cursor-pointer items-center gap-2.5 sm:gap-3.5 px-3 py-3 sm:px-4 sm:pl-[18px] text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#4a72f5]/60',
        selected
          ? 'bg-[#5e84fb]/[0.065] dark:bg-[#5d7cfa]/[0.13]'
          : 'active:bg-slate-900/[0.035] dark:active:bg-white/[0.045]'
      )}
    >
      {/* 左侧 38×38 原位槽：正常态展示渐变光球/缩略图，管理态原位切换复选框（0px 位移） */}
      <div className="relative z-10 flex h-[38px] w-[38px] shrink-0 items-center justify-center">
        <div
          data-testid={`history-list-row-icon-${item.id}`}
          aria-hidden={selectionMode ? 'true' : undefined}
          className={cn(
            'history-orb flex h-[38px] w-[38px] items-center justify-center overflow-hidden text-white transition-[opacity,transform,filter] duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none',
            hasImageThumb ? 'rounded-xl' : 'rounded-full',
            `history-orb--${meta.tone}`,
            selectionMode && 'pointer-events-none scale-95 opacity-0 blur-[2px]'
          )}
        >
          {renderTypeIcon(item)}
        </div>

        {selectionMode && (
          // -inset-1 把复选框有效命中区扩展至 46×46（>=44px），同时保持与图标完全同心
          <label
            className="absolute -inset-1 flex cursor-pointer items-center justify-center"
            onClick={(event) => event.stopPropagation()}
          >
            <input
              type="checkbox"
              checked={selected ?? false}
              onChange={() => onToggleSelect?.(item.id)}
              aria-label={`选择记录 ${item.title}`}
              data-testid={`select-record-${item.id}`}
              className="h-[18px] w-[18px] cursor-pointer rounded accent-[#4a72f5]"
            />
          </label>
        )}
      </div>

      {/* 主内容列：标题 + 语义微标签 + 清洗后的单行摘要 */}
      <div className="relative z-10 min-w-0 flex-1 pr-1 sm:pr-2">
        <div className="flex items-center gap-2">
          <span className="truncate text-[14px] sm:text-[14.5px] font-semibold tracking-[-0.012em] text-slate-900 transition-colors duration-150 ease-[var(--ease-out)] dark:text-slate-50 [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-[#2f55d4] dark:[@media(hover:hover)_and_(pointer:fine)]:group-hover:text-[#8ea4ff]">
            {item.title}
          </span>
          {subtitle ? (
            <span
              className={cn(
                'history-subtag shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums',
                meta.monoSubtitle && 'font-mono'
              )}
            >
              {subtitle}
            </span>
          ) : null}
        </div>
        {preview ? (
          <p className="mt-0.5 max-w-[68ch] truncate text-xs sm:text-[12.5px] leading-relaxed text-slate-600 dark:text-night-muted">
            {preview}
          </p>
        ) : null}
      </div>

      {/* 右侧固定列宽元信息：模型胶囊 + 等宽时间 */}
      <div className="relative z-10 flex shrink-0 items-center gap-3 sm:gap-4">
        {model ? (
          <div className="hidden w-[112px] justify-end sm:flex">
            <span className="max-w-[112px] truncate rounded-full border border-slate-900/[0.075] bg-white/70 px-2.5 py-0.5 text-[11.5px] font-medium text-slate-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-night-muted">
              {model}
            </span>
          </div>
        ) : (
          <div className="hidden w-[112px] sm:block" aria-hidden="true" />
        )}
        <span className="w-auto sm:w-[68px] shrink-0 text-right text-[11.5px] sm:text-xs tabular-nums text-day-muted dark:text-night-faint">
          {item.date}
        </span>
      </div>

      {/* 尾部动作区：单条删除（桌面 hover 显现、触屏常显）+ 圆形箭头指示器 */}
      <div className="relative z-10 flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onDelete?.(item.id);
          }}
          aria-label={`删除记录 ${item.title}`}
          data-testid={`delete-record-${item.id}`}
          className={cn(
            'flex h-11 w-11 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-full text-day-muted transition-[opacity,color,background-color,transform] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.95] dark:text-night-faint',
            '[@media(hover:hover)_and_(pointer:fine)]:hover:bg-rose-500/10 [@media(hover:hover)_and_(pointer:fine)]:hover:text-rose-600 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:bg-rose-500/15 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:text-rose-400',
            selectionMode
              ? 'opacity-100'
              : 'opacity-100 [@media(hover:hover)_and_(pointer:fine)]:opacity-0 [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-100 [@media(hover:hover)_and_(pointer:fine)]:group-focus-within:opacity-100'
          )}
        >
          <Trash2 className="h-4 w-4" strokeWidth={1.8} />
        </button>

        <span
          aria-hidden="true"
          className={cn(
            'history-row-arrow hidden h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full sm:flex',
            selectionMode && 'opacity-25'
          )}
        >
          <ArrowRight className="h-3.5 w-3.5" strokeWidth={2} />
        </span>
      </div>
    </div>
  );
}
