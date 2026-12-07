'use client';

import React from 'react';
import { useRouter } from 'next/navigation';
import { ChatHistoryItem, HistorySelectionProps } from '@/types/history';
import { Trash2, GitCompareArrows } from 'lucide-react';
import { cn } from '@/lib/utils';
import { DerivationBadge } from './derivation-badge';

interface ChatHistoryCardProps extends HistorySelectionProps {
  item: ChatHistoryItem;
  onDelete?: (id: string) => void;
}

/**
 * 对话历史记录卡片组件
 * 点击后跳转到对话页面查看详细内容
 * 比较会话（mode==='compare'）重新打开时走 comparisonId，回 /chat 载入分支
 */
export function ChatHistoryCard({
  item,
  onDelete,
  selectionMode,
  selected,
  onToggleSelect,
}: ChatHistoryCardProps) {
  const router = useRouter();
  const isCompare = item.mode === 'compare';

  // 处理卡片点击，跳转到对话页面
  const handleClick = () => {
    if (isCompare && item.conversationId) {
      // 比较会话：回 /chat 切到对比模式并载入各模型分支
      router.push(`/chat?comparisonId=${item.conversationId}`);
    } else {
      // 单聊会话：使用 historyId 参数跳转到对话页面
      router.push(`/chat?historyId=${item.id}`);
    }
  };

  // 处理删除
  const handleDelete = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (onDelete) {
      onDelete(item.id);
    }
  };

  return (
    <div
      onClick={() => {
        // 选择态下整卡点击只切换选中，不跳转
        if (selectionMode) {
          onToggleSelect?.(item.id);
          return;
        }
        handleClick();
      }}
      data-selected={selectionMode && selected ? 'true' : 'false'}
      className={cn(
        'bg-white dark:bg-slate-800 rounded-2xl p-4 sm:p-6 border border-slate-100 dark:border-slate-700 hover:shadow-lg hover:border-blue-200 dark:hover:border-blue-900 transition-[border-color,box-shadow,background-color,transform] duration-200 ease-out active:scale-[0.985] cursor-pointer group flex flex-col relative',
        selectionMode &&
          selected &&
          'border-[#5e84fb]/[0.45] bg-[#5e84fb]/[0.05] dark:border-[#7d98ff]/[0.50] dark:bg-[#5d7cfa]/[0.10]'
      )}
    >
      {/* 删除按钮 */}
      <button
        onClick={handleDelete}
        aria-label={`删除记录 ${item.title}`}
        className={cn(
          'absolute top-4 right-4 p-1.5 bg-slate-100 dark:bg-slate-700 rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-100 dark:hover:bg-red-900/30 transition-[color,background-color,opacity,transform] duration-150 ease-out active:scale-[0.97]',
          selectionMode
            ? 'opacity-100'
            : 'opacity-100 [@media(hover:hover)_and_(pointer:fine)]:opacity-0 [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-100'
        )}
        title="删除"
      >
        <Trash2 className="w-4 h-4" />
      </button>

      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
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
          {isCompare ? (
            // 比较会话：蓝色对比图标
            <div className="w-8 h-8 rounded-lg bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center text-blue-600 dark:text-blue-400">
              <GitCompareArrows className="w-4 h-4" />
            </div>
          ) : (
            // 单聊会话：绿色对话图标
            <div className="w-8 h-8 rounded-lg bg-emerald-100 dark:bg-emerald-900/30 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z"
                />
              </svg>
            </div>
          )}
          <span className="text-xs font-bold text-slate-700 dark:text-slate-300">{item.model}</span>
        </div>
        <span className="text-xs text-slate-400 mr-8">{item.date}</span>
      </div>

      <h3 className="text-base font-bold text-slate-900 dark:text-white mb-2 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors line-clamp-1">
        {item.title}
      </h3>

      <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed line-clamp-3 mb-4">
        {item.preview}
      </p>

      <div className="flex items-center gap-2">
        {item.tags?.map((tag) => (
          <span
            key={tag}
            className="px-2 py-0.5 bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-400 text-xs rounded-md"
          >
            {tag}
          </span>
        ))}
      </div>

      <DerivationBadge item={item} />
    </div>
  );
}
