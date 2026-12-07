'use client';

import React, { useState } from 'react';
import { ImageHistoryItem, HistorySelectionProps } from '@/types/history';
import { Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { DerivationBadge } from './derivation-badge';

interface ImageHistoryCardProps extends HistorySelectionProps {
  item: ImageHistoryItem;
  onPreview?: (item: ImageHistoryItem) => void;
  onDelete?: (id: string) => void;
  /**
   * 卡片形态：'masonry' 用比例容器（瀑布流视图），'card' 用固定预览高度（等高网格视图）。
   * 等高网格里比例容器高度不可控，会在行内留下填不满的空档。
   */
  variant?: 'masonry' | 'card';
}

/**
 * 图片历史记录卡片组件
 * 支持预览、下载和删除功能
 */
export function ImageHistoryCard({
  item,
  onPreview,
  onDelete,
  selectionMode,
  selected,
  onToggleSelect,
  variant = 'masonry',
}: ImageHistoryCardProps) {
  const [imageError, setImageError] = useState(false);

  // 处理图片下载
  const handleDownload = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      // 获取图片数据
      const response = await fetch(item.imageUrl);
      const blob = await response.blob();

      // 创建下载链接
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${item.title || 'image'}-${Date.now()}.png`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
    } catch (error) {
      console.error('下载图片失败:', error);
      // 备用方案：直接打开新窗口
      window.open(item.imageUrl, '_blank');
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
        // 选择态下整卡点击只切换选中；日常态沿用原有行为（预览由卡片上的预览按钮触发）
        if (selectionMode) {
          onToggleSelect?.(item.id);
        }
      }}
      data-selected={selectionMode && selected ? 'true' : 'false'}
      className={cn(
        'bg-white dark:bg-slate-800 rounded-2xl overflow-hidden border border-slate-100 dark:border-slate-700 hover:shadow-lg hover:border-blue-200 dark:hover:border-blue-900 transition-[border-color,box-shadow,background-color,transform] duration-200 ease-out active:scale-[0.985] cursor-pointer group flex flex-col relative',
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
          'absolute top-3 right-12 z-10 p-1.5 bg-black/40 backdrop-blur-md rounded-lg text-white/70 hover:text-red-400 hover:bg-red-500/30 transition-[color,background-color,opacity,transform] duration-150 ease-out active:scale-[0.97]',
          selectionMode
            ? 'opacity-100'
            : 'opacity-100 [@media(hover:hover)_and_(pointer:fine)]:opacity-0 [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-100'
        )}
        title="删除"
      >
        <Trash2 className="w-3.5 h-3.5" />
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
          variant === 'card' ? 'h-44 flex-1' : 'aspect-square'
        )}
      >
        {/* 使用 img 标签显示图片，支持 base64 和 URL */}
        {!imageError && item.imageUrl ? (
          <img
            src={item.imageUrl}
            alt={item.title || '生成的图片'}
            className="absolute inset-0 w-full h-full object-cover transition-transform duration-700 group-hover:scale-105"
            onError={() => setImageError(true)}
          />
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-400 gap-2">
            <svg
              className="w-12 h-12 opacity-30"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
              />
            </svg>
            <span className="text-xs font-medium opacity-50">图片已过期</span>
          </div>
        )}

        {/* 悬浮操作栏 */}
        <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity flex flex-col justify-end p-3 md:p-4">
          <div className="flex items-center gap-2">
            <button
              onClick={handleDownload}
              className="p-2 bg-white/20 backdrop-blur-md rounded-lg text-white hover:bg-white/30 transition-colors"
              title="下载"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
                />
              </svg>
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation();
                // 选择态下不打开图片预览，改为切换选中
                if (selectionMode) {
                  onToggleSelect?.(item.id);
                  return;
                }
                onPreview?.(item);
              }}
              className="p-2 bg-white/20 backdrop-blur-md rounded-lg text-white hover:bg-white/30 transition-colors"
              title="预览"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                />
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"
                />
              </svg>
            </button>
          </div>
        </div>

        {/* 模型标签 */}
        <div className="absolute top-3 left-3">
          <div className="flex items-center gap-1.5 px-2 py-1 bg-black/40 backdrop-blur-md rounded-lg text-white text-[10px] font-medium border border-white/10">
            <svg
              className="w-3 h-3 text-purple-400"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
              />
            </svg>
            {item.model}
          </div>
        </div>

        {/* 日期标签 */}
        <div className="absolute top-3 right-3 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity">
          <span className="text-[10px] text-white/80 bg-black/40 backdrop-blur-md px-1.5 py-0.5 rounded">
            {item.date}
          </span>
        </div>
      </div>

      {/* 描述区域 */}
      <div className="p-4">
        <p className="text-sm text-slate-600 dark:text-slate-300 line-clamp-2 leading-relaxed font-medium">
          {item.preview || item.prompt}
        </p>
        <DerivationBadge item={item} />
      </div>
    </div>
  );
}
