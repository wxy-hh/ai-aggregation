'use client';

/**
 * 多模型选择器 — 并行对比的模型勾选入口
 *
 * 桌面端使用 origin-top-left 分组可搜索 Popover，移动端使用底部抽屉（rounded-t-[28px]）。
 * 触发器采用重叠模型图标栈 + 已选数量，与单聊左上角引擎槽保持统一交互语言。
 */

import { memo, useMemo, useState } from 'react';
import { Check, ChevronDown, Layers, Plus, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useIsMobile } from '@/hooks/use-is-mobile';
import {
  CHAT_MODEL_CATALOG,
  MAX_COMPARE_MODELS,
  MIN_COMPARE_MODELS,
} from '@/lib/constants/chat-models';
import { toModelKey } from '@/types/comparison';
import { useSelectedModels, useComparisonActions } from '@/stores/comparison-store';
import { ModelBrandIcon } from '@/components/chat/model-brand-icon';

// 可搜索分组模型勾选列表（桌面 Popover 与移动抽屉共用）
function ModelPickerList() {
  const selectedModels = useSelectedModels();
  const { toggleModel } = useComparisonActions();
  const [query, setQuery] = useState('');

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, typeof CHAT_MODEL_CATALOG>();
    for (const item of CHAT_MODEL_CATALOG) {
      if (
        q &&
        !item.label.toLowerCase().includes(q) &&
        !item.providerLabel.toLowerCase().includes(q) &&
        !item.model.toLowerCase().includes(q)
      ) {
        continue;
      }
      const arr = map.get(item.providerLabel) ?? [];
      arr.push(item);
      map.set(item.providerLabel, arr);
    }
    return Array.from(map.entries());
  }, [query]);

  const selectedKeys = useMemo(
    () => new Set(selectedModels.map((m) => toModelKey(m.provider, m.model))),
    [selectedModels]
  );
  const atMax = selectedModels.length >= MAX_COMPARE_MODELS;

  return (
    <div className="flex flex-col gap-2.5">
      {/* 搜索框：支持后续扩展 10+ 模型时快速定位 */}
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索模型或厂商…"
          aria-label="搜索对比模型"
          className="h-9 w-full rounded-xl border border-slate-900/[0.08] bg-slate-50/90 pl-8 pr-3 text-xs text-slate-900 outline-none caret-[#4a72f5] placeholder:text-slate-400 focus:border-[#4a72f5]/45 focus:bg-white dark:border-white/10 dark:bg-slate-900/90 dark:text-slate-100 dark:focus:border-[#7d98ff]/45"
        />
      </div>

      <div className="flex items-center justify-between px-1 text-[11px] text-slate-500 dark:text-slate-400">
        <span>勾选 {MIN_COMPARE_MODELS}–{MAX_COMPARE_MODELS} 个模型同屏对比</span>
        <span className="tabular-nums font-medium">
          已选 {selectedModels.length}/{MAX_COMPARE_MODELS}
        </span>
      </div>

      <div className="custom-scrollbar flex max-h-[260px] flex-col gap-2.5 overflow-y-auto pr-0.5">
        {groups.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-400">未找到匹配的模型</p>
        ) : (
          groups.map(([providerLabel, items]) => (
            <div key={providerLabel}>
              <p className="mb-1 px-1.5 text-[11px] font-semibold tracking-wider text-slate-400 dark:text-slate-500">
                {providerLabel}
              </p>
              <div className="flex flex-col gap-1">
                {items.map((item) => {
                  const key = toModelKey(item.provider, item.model);
                  const checked = selectedKeys.has(key);
                  const disabled = !checked && atMax;
                  return (
                    <button
                      key={key}
                      type="button"
                      disabled={disabled}
                      onClick={() => toggleModel(item)}
                      className={cn(
                        'flex min-h-[44px] lg:min-h-[36px] items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left text-[13px] transition-[background-color,color,transform] duration-[150ms] ease-out-expo active:scale-[0.98]',
                        checked
                          ? 'bg-[#5e84fb]/[0.11] font-semibold text-[#4a72f5] dark:bg-[#7d98ff]/[0.15] dark:text-[#7d98ff]'
                          : 'font-medium text-slate-700 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-slate-100/80 dark:text-slate-300 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:bg-white/[0.06]',
                        disabled && 'cursor-not-allowed opacity-40'
                      )}
                    >
                      <span
                        className={cn(
                          'flex h-4 w-4 shrink-0 items-center justify-center rounded-md border transition-colors',
                          checked
                            ? 'border-[#4a72f5] bg-[#4a72f5] text-white'
                            : 'border-slate-300 bg-white/80 dark:border-slate-600 dark:bg-slate-800/80'
                        )}
                      >
                        {checked && <Check className="h-3 w-3" strokeWidth={3} />}
                      </span>
                      <ModelBrandIcon provider={item.provider} modelName={item.label} size={15} />
                      <span className="flex-1 truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>

      {/* 并发成本提示 */}
      <div className="flex items-center gap-1.5 rounded-xl border border-[#5e84fb]/20 bg-[#5e84fb]/[0.07] px-3 py-2 text-[11px] text-[#4a72f5] dark:border-[#7d98ff]/25 dark:bg-[#7d98ff]/[0.12] dark:text-[#93c5fd]">
        <Layers className="h-3.5 w-3.5 shrink-0" />
        <span>
          将同时调用 {selectedModels.length} 个模型（{MIN_COMPARE_MODELS}–{MAX_COMPARE_MODELS} 个）
        </span>
      </div>
    </div>
  );
}

interface ModelSelectorProps {
  // 作为「添加模型」按钮样式（输入区 chip 末尾）时的紧凑形态
  variant?: 'header' | 'add';
}

export const ModelSelector = memo(function ModelSelector({ variant = 'header' }: ModelSelectorProps) {
  const isMobile = useIsMobile();
  const selectedModels = useSelectedModels();
  const [open, setOpen] = useState(false);

  const triggerLabel =
    variant === 'add' ? (
      <>
        <Plus className="h-3.5 w-3.5" />
        添加模型
      </>
    ) : (
      <>
        <span className="inline-flex items-center" aria-hidden="true">
          {selectedModels.slice(0, 4).map((m, idx) => (
            <span
              key={toModelKey(m.provider, m.model)}
              className={cn(
                'inline-flex h-5 w-5 items-center justify-center rounded-md border border-white bg-slate-50 shadow-sm dark:border-[#0f1420] dark:bg-slate-800',
                idx > 0 && '-ml-1.5'
              )}
            >
              <ModelBrandIcon provider={m.provider} modelName={m.label} size={13} />
            </span>
          ))}
        </span>
        <span className="truncate">已选 {selectedModels.length} 个模型</span>
        <ChevronDown
          className={cn(
            'h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform duration-[160ms] ease-out-expo',
            open && 'rotate-180 text-[#4a72f5]'
          )}
        />
      </>
    );

  const triggerClass = cn(
    'inline-flex items-center gap-1.5 select-none transition-[background-color,border-color,color,transform] duration-[150ms] ease-out-expo active:scale-[0.97]',
    variant === 'add'
      ? 'h-8 rounded-full border border-dashed border-slate-300 bg-white/40 px-3 text-xs font-medium text-slate-500 [@media(hover:hover)_and_(pointer:fine)]:hover:border-blue-300 [@media(hover:hover)_and_(pointer:fine)]:hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800/40 dark:text-slate-400'
      : 'min-h-[44px] lg:min-h-[36px] rounded-full border border-slate-900/[0.08] bg-white/90 px-3 text-xs font-semibold text-slate-700 shadow-[0_2px_6px_-2px_rgba(15,23,42,0.06)] dark:border-white/[0.09] dark:bg-[#121826] dark:text-slate-200 [@media(hover:hover)_and_(pointer:fine)]:hover:border-[#5e84fb]/[0.32] [@media(hover:hover)_and_(pointer:fine)]:hover:text-slate-900 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:text-white'
  );

  if (isMobile) {
    return (
      <>
        <button
          type="button"
          aria-label="选择对比模型"
          aria-expanded={open}
          onClick={() => setOpen(true)}
          className={triggerClass}
        >
          {triggerLabel}
        </button>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent className="inset-x-0 bottom-0 top-auto w-full max-w-none translate-x-0 translate-y-0 rounded-b-none rounded-t-[28px] border-0 bg-white p-5 pb-[calc(env(safe-area-inset-bottom,0px)+1.25rem)] data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom dark:bg-slate-950">
            <DialogHeader>
              <DialogTitle className="text-left text-base font-semibold">选择对比模型</DialogTitle>
            </DialogHeader>
            <div className="mt-3">
              <ModelPickerList />
            </div>
          </DialogContent>
        </Dialog>
      </>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label="选择对比模型" className={triggerClass}>
          {triggerLabel}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={8}
        className="origin-top-left w-[300px] rounded-[20px] border border-slate-900/[0.08] bg-white/95 p-3 shadow-[0_18px_40px_-12px_rgba(15,23,42,0.16),0_2px_6px_rgba(15,23,42,0.06)] backdrop-blur-xl animate-in fade-in zoom-in-95 duration-150 dark:border-white/10 dark:bg-[#121826]/95 dark:shadow-[0_24px_48px_-12px_rgba(0,0,0,0.7)]"
      >
        <ModelPickerList />
      </PopoverContent>
    </Popover>
  );
});
