'use client';

/**
 * destiny-copilot-drawer.tsx —— 四模块共享追问抽屉壳、上下文胶囊条与输入坞（UI 报告 C-3）
 *
 * 收敛点：
 * - 外框统一 §8.4 遮罩与 G-3 玻璃抽屉，桌面右侧抽屉 / <1024px 底部抽屉（max-lg:!top-auto 贴底 + 安全区）；
 * - 顶栏上下文统一为「一行白话摘要 + 详情 ▾ 展开 badge 胶囊列表」，不直接裸露带等号的长串 prompt；
 * - 输入坞统一提供 ≥44px 高对比「停止生成」按钮（Square 图标）与输入框上方说明小字；
 * - 支持 tone="ziwei" 保留紫微 zw-dialog 紫金变量作用域，避免深底浅字落到白玻璃上。
 */

import React, { useState } from 'react';
import { Send, SendHorizontal, Square, X } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

export interface CopilotContextBarProps {
  summary?: string;
  badges?: string[];
  /** 展开详情时附加展示的精炼摘要文本（默认回退 summary） */
  detailText?: string;
  /** 额外插入展开区下方的自定义内容（如当前聚焦宫位徽标） */
  extra?: React.ReactNode;
}

/** 顶部可折叠上下文条：默认一行摘要，点「详情」展开 badge 胶囊列表（空 badges 回退纯文本） */
export function CopilotContextBar({ summary = '', badges = [], detailText, extra }: CopilotContextBarProps) {
  const [open, setOpen] = useState(false);
  const cleanBadges = badges.map((b) => b.trim()).filter(Boolean);
  const detailTrimmed = detailText ? detailText.trim() : '';
  const hasContent = [cleanBadges.length !== 0, summary.trim() !== '', detailTrimmed !== '', Boolean(extra)].some(Boolean);

  return (
    <div className="mt-1 text-xs leading-relaxed">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {summary.trim() ? (
          <span className="min-w-0 flex-1 truncate text-slate-600 group-data-[copilot-tone=ziwei]/drawer:text-[color:var(--zw-text-2b)] dark:text-slate-300 group-data-[copilot-tone=ziwei]/drawer:dark:text-[color:var(--zw-text-2b)]" data-testid="copilot-brief-summary">
            {summary}
          </span>
        ) : null}
        {hasContent ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 font-semibold text-[#4969E9] hover:bg-indigo-50 group-data-[copilot-tone=ziwei]/drawer:text-[color:var(--zw-violet-soft)] group-data-[copilot-tone=ziwei]/drawer:hover:bg-[color:var(--zw-surface-3)] dark:text-[#9BADFF] dark:hover:bg-white/10 group-data-[copilot-tone=ziwei]/drawer:dark:text-[color:var(--zw-violet-soft)]"
          >
            {open ? '收起详情' : '详情'}
            <span aria-hidden>{open ? '▴' : '▾'}</span>
          </button>
        ) : null}
      </div>
      {open ? (
        <div className="mt-1.5 space-y-1.5">
        {cleanBadges.length !== 0 ? (
          <ul data-testid="copilot-context-badges" className="flex flex-wrap gap-1.5">
            {cleanBadges.map((badge, idx) => (
              <li
                key={`${badge}-${idx}`}
                data-context-badge="true"
                className="inline-flex max-w-full items-center rounded-full border border-indigo-200/70 bg-indigo-50/80 px-2.5 py-1 text-xs font-semibold text-indigo-700 group-data-[copilot-tone=ziwei]/drawer:border-[color:var(--zw-border-15)] group-data-[copilot-tone=ziwei]/drawer:bg-[color:var(--zw-surface-3)] group-data-[copilot-tone=ziwei]/drawer:text-[color:var(--zw-text-2b)] dark:border-white/15 dark:bg-white/10 dark:text-slate-100 group-data-[copilot-tone=ziwei]/drawer:dark:border-[color:var(--zw-border-15)] group-data-[copilot-tone=ziwei]/drawer:dark:bg-[color:var(--zw-surface-3)] group-data-[copilot-tone=ziwei]/drawer:dark:text-[color:var(--zw-text-2b)]"
              >
                {badge}
              </li>
            ))}
          </ul>
        ) : null}
        {(detailText || summary.trim()) ? (
          <p data-testid="copilot-context-detail-text" className="break-words rounded-xl bg-slate-50 p-2 text-xs leading-relaxed text-slate-600 group-data-[copilot-tone=ziwei]/drawer:bg-[color:var(--zw-surface-3)] group-data-[copilot-tone=ziwei]/drawer:text-[color:var(--zw-text-2b)] dark:bg-white/[0.04] dark:text-slate-300 group-data-[copilot-tone=ziwei]/drawer:dark:bg-[color:var(--zw-surface-3)] group-data-[copilot-tone=ziwei]/drawer:dark:text-[color:var(--zw-text-2b)]">
            {detailText?.trim() ? detailText : summary}
          </p>
        ) : null}
        </div>
      ) : null}
      {extra}
    </div>
  );
}

export interface CopilotComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  streaming: boolean;
  onStop?: () => void;
  inputLabel: string;
  placeholder?: string;
  hint?: string;
  disabled?: boolean;
  inputClassName?: string;
  formTestId?: string;
  /** 默认 textarea；星座内联单行输入传 input */
  inputElement?: 'textarea' | 'input';
  maxLength?: number;
  submitAriaLabel?: string;
  stopAriaLabel?: string;
  stopLabel?: string;
}

/** 共享输入坞：输入框 + 发送 / 高对比「停止」按钮（流式时替换发送位），输入框上方小字说明 */
export function CopilotComposer({
  value,
  onChange,
  onSubmit,
  streaming,
  onStop,
  inputLabel,
  placeholder = '输入你的问题（1000 字以内）',
  hint,
  disabled = false,
  inputClassName,
  formTestId,
  inputElement = 'textarea',
  maxLength = 1000,
  submitAriaLabel,
  stopAriaLabel = '停止生成',
  stopLabel = '停止生成',
}: CopilotComposerProps) {
  const canSend = value.trim().length > 0 && !disabled && !streaming;
  return (
    <form
      data-testid={formTestId}
      onSubmit={(e) => {
        e.preventDefault();
        if (canSend) onSubmit();
      }}
      className="shrink-0 border-t border-slate-200/60 px-3 pt-2 pb-[calc(0.75rem+env(safe-area-inset-bottom))] dark:border-white/10"
    >
      {hint !== '' ? (
        <p className="mb-1.5 text-[11px] text-day-muted group-data-[copilot-tone=ziwei]/drawer:text-[color:var(--zw-text-3)] dark:text-night-faint group-data-[copilot-tone=ziwei]/drawer:dark:text-[color:var(--zw-text-3)]">
          {hint || '对话仅保留在当前页面 · 每次提问按账号额度计费'}
        </p>
      ) : null}
      <div className="flex items-end gap-2">
        {inputElement === 'input' ? (
          <input
            type="text"
            aria-label={inputLabel}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={placeholder}
            maxLength={maxLength}
            disabled={disabled}
            className={cn(
              'h-11 min-w-0 flex-1 rounded-full border border-slate-200/90 bg-white/70 px-4 text-base text-slate-800 placeholder:text-day-muted focus:outline-none focus:ring-2 focus:ring-indigo-400/40 sm:text-sm dark:border-white/[0.12] dark:bg-white/[0.05] dark:text-slate-100',
              inputClassName
            )}
          />
        ) : (
          <textarea
            aria-label={inputLabel}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={placeholder}
            maxLength={maxLength}
            rows={2}
            className={cn(
              'min-h-[44px] flex-1 resize-none rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-base text-slate-800 outline-none lg:text-sm placeholder:text-slate-400 focus:border-indigo-400 group-data-[copilot-tone=ziwei]/drawer:border-[color:var(--zw-border-subtle)] group-data-[copilot-tone=ziwei]/drawer:bg-[color:var(--zw-surface-3)] group-data-[copilot-tone=ziwei]/drawer:text-[color:var(--zw-text-1)] dark:border-white/10 dark:bg-slate-900 dark:text-slate-100',
              inputClassName
            )}
          />
        )}
        {streaming ? (
          <button
            type="button"
            aria-label={stopAriaLabel}
            onClick={() => onStop?.()}
            className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border border-slate-300 bg-slate-100 px-4 text-sm font-semibold text-slate-800 hover:bg-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/40 dark:border-white/20 dark:bg-white/10 dark:text-white"
          >
            <Square className="h-3.5 w-3.5 fill-current" aria-hidden />
            <span>{stopLabel}</span>
          </button>
        ) : (
          <button
            type="submit"
            aria-label={submitAriaLabel}
            disabled={!canSend}
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-full bg-gradient-to-r from-blue-600 to-indigo-600 px-4 text-sm font-semibold text-white shadow-sm hover:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/40 disabled:opacity-50"
          >
            {submitAriaLabel ? <SendHorizontal className="h-4 w-4" aria-hidden /> : <Send className="h-4 w-4" aria-hidden />}
            {submitAriaLabel ? null : <span>发送</span>}
          </button>
        )}
      </div>
    </form>
  );
}

export interface DestinyCopilotDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  subtitle?: string;
  contextSummary?: string;
  contextBadges?: string[];
  contextDetailText?: string;
  contextExtra?: React.ReactNode;
  /** 顶栏下方横向预设问题区（可选） */
  toolbar?: React.ReactNode;
  children: React.ReactNode;
  /** 直接传 <CopilotComposer /> 节点作为底部输入坞（若 children 自带输入坞可不传） */
  footer?: React.ReactNode;
  tone?: 'default' | 'ziwei';
  testId?: string;
  closeLabel?: string;
}

/** 共享追问抽屉壳：统一外框/遮罩/顶栏上下文与底部输入坞插槽 */
export function DestinyCopilotDrawer({
  open,
  onOpenChange,
  title,
  subtitle,
  contextSummary,
  contextBadges,
  contextDetailText,
  contextExtra,
  toolbar,
  children,
  footer,
  tone = 'default',
  testId = 'destiny-copilot-drawer',
  closeLabel = '关闭追问抽屉',
}: DestinyCopilotDrawerProps) {
  const isZiwei = tone === 'ziwei';
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showClose={false}
        contentAnimation="none"
        overlayClassName="bg-slate-950/50 backdrop-blur-md"
        data-testid={testId}
        data-copilot-tone={tone}
        style={{ left: 'auto', transform: 'none' }}
        className={cn(
          'group/drawer fixed flex w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 p-0',
          'bg-white/95 backdrop-blur-2xl dark:bg-[#0D1226]/95',
          // <1024px 底部抽屉（max-lg:!top-auto 覆盖 DialogContent 默认 top-[50%]），lg: 右侧抽屉
          'max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:!top-auto max-lg:h-[85dvh] max-lg:max-h-[85dvh] max-lg:rounded-t-[28px] max-lg:rounded-b-none max-lg:border-t max-lg:border-slate-200/80 max-lg:pb-[env(safe-area-inset-bottom)] max-lg:shadow-[0_-24px_64px_-36px_rgba(15,23,42,0.38)]',
          'lg:fixed lg:inset-y-0 lg:bottom-auto lg:left-auto lg:right-0 lg:h-dvh lg:w-[560px] lg:max-w-[calc(100vw-2rem)] lg:rounded-none lg:rounded-l-[24px] lg:border-l lg:border-slate-200/80 lg:dark:border-white/10',
          isZiwei ? 'zw-dialog' : ''
        )}
      >
        <div
          className={cn(
            'border-b px-4 py-4',
            isZiwei ? 'border-[color:var(--zw-border-subtle)]' : 'border-slate-200/70 dark:border-white/10'
          )}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <DialogTitle className={cn('text-sm font-bold', isZiwei ? 'text-[color:var(--zw-text-1)]' : 'text-slate-900 dark:text-slate-100')}>
                {title}
              </DialogTitle>
              {subtitle ? (
                <DialogDescription className={cn('mt-1 text-xs leading-relaxed', isZiwei ? 'text-[color:var(--zw-text-3)]' : 'text-day-muted dark:text-night-muted')}>
                  {subtitle}
                </DialogDescription>
              ) : (
                <DialogDescription className="sr-only">{title}</DialogDescription>
              )}
              {(contextSummary || (contextBadges && contextBadges.length > 0) || contextDetailText || contextExtra) ? (
                <CopilotContextBar summary={contextSummary} badges={contextBadges} detailText={contextDetailText} extra={contextExtra} />
              ) : null}
            </div>
            <button
              type="button"
              aria-label={closeLabel}
              onClick={() => onOpenChange(false)}
              className="inline-flex h-11 w-11 min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/30 dark:text-slate-300 dark:hover:bg-white/10"
            >
              <X className="h-5 w-5" aria-hidden />
              <span className="sr-only">关闭</span>
            </button>
          </div>
          {toolbar ? <div className="mt-2">{toolbar}</div> : null}
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
        {footer}
      </DialogContent>
    </Dialog>
  );
}
