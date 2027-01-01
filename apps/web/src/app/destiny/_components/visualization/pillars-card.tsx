'use client';

import React from 'react';
import { cn } from '@/lib/utils';
import type { FiveElementKey, PartialDestinyReport, BaZiPillar } from '../types';
import { GlassCard } from '../layout/glass-card';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { HelpCircle } from 'lucide-react';

const elementText: Record<FiveElementKey, string> = {
  metal: 'text-amber-800 dark:text-amber-300',
  wood: 'text-emerald-800 dark:text-emerald-300',
  water: 'text-slate-700 dark:text-slate-300',
  fire: 'text-rose-700 dark:text-rose-300',
  earth: 'text-stone-700 dark:text-stone-300',
};

export function PillarsCard({
  pillars,
  balanceInsight,
  patternHighlights,
  baziBasis,
}: {
  pillars?: PartialDestinyReport['pillars'];
  balanceInsight?: PartialDestinyReport['balanceInsight'];
  patternHighlights?: PartialDestinyReport['patternHighlights'];
  baziBasis?: PartialDestinyReport['baziBasis'];
}) {
  const balanceInsightTitle = balanceInsight?.title?.trim() || '';
  const balanceInsightValue = balanceInsight?.value?.trim() || '';
  const balanceInsightTooltip = balanceInsight?.tooltip?.trim() || '';
  const hasBalanceInsight = Boolean(
    balanceInsightTitle && balanceInsightValue && balanceInsightTooltip
  );

  return (
    <GlassCard className="shrink-0 p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-heading text-lg font-bold text-slate-900 dark:text-slate-100">
            四柱命盘
          </h2>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
            点击各柱查看藏干与十神详解
          </p>
        </div>

        {hasBalanceInsight ? (
          <ClickHintPopover align="end" title={balanceInsightTitle} body={balanceInsightTooltip}>
            <button
              type="button"
              aria-label={`查看${balanceInsightTitle}说明`}
              className={cn(
                'shrink-0 rounded-xl border border-slate-200/60 bg-white/60 px-2.5 py-2 text-right',
                'transition-colors hover:border-blue-200/80 hover:bg-blue-50/80',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5D7CFA]/40',
                'dark:border-white/10 dark:bg-slate-800/50 dark:hover:border-blue-500/30 dark:hover:bg-blue-950/30'
              )}
            >
              <div className="text-xs font-bold leading-tight tracking-wide text-slate-600 dark:text-slate-300">
                {balanceInsightTitle}
              </div>
              <div className="mt-1 flex items-center justify-end gap-1.5">
                <span className="text-sm font-bold text-slate-700 dark:text-slate-200">
                  {balanceInsightValue}
                </span>
                <span className="inline-flex items-center gap-0.5 text-xs text-slate-600 dark:text-slate-300">
                  <HelpCircle className="h-3 w-3 shrink-0" aria-hidden />
                  点击查看
                </span>
              </div>
            </button>
          </ClickHintPopover>
        ) : (
          <div className="shrink-0 text-right">
            <div className="text-xs text-slate-300 dark:text-slate-600 font-bold tracking-[0.18em] uppercase">
              旺衰解析
            </div>
            <div className="mt-2 h-4 w-16 rounded bg-slate-200/70 dark:bg-slate-700/50" />
          </div>
        )}
      </div>

      <div className="mt-4 sm:mt-6 grid grid-cols-4 gap-2 sm:gap-4">
        {(pillars && pillars.length > 0
          ? pillars
          : Array.from({ length: 4 }).map((_, idx) => ({
              label: ['年柱', '月柱', '日柱', '时柱'][idx],
            }))
        ).map((p, idx) => {
          if (!('stem' in p)) {
            return (
              <div
                key={p.label}
                className="min-w-0 rounded-xl bg-white/60 px-2 py-3 text-center dark:bg-slate-800/40"
              >
                <div className="text-xs font-semibold text-slate-600 dark:text-slate-300">{p.label}</div>
                <div className="mt-2 h-16 animate-pulse rounded bg-slate-200/70 dark:bg-slate-700/50" />
              </div>
            );
          }
          const pillar = p as BaZiPillar;
          const basis = baziBasis?.pillars?.find((item) => item.label === pillar.label);
          const isFocus = idx === 2;
          const god = isFocus ? '日主' : basis?.stemTenGod || extractTenGodLabel(pillar.tooltip);

          // 每列拉伸至同高。藏干从上往下排，纳音贴底，少一项也不挤乱下一行。
          const pillarContent = (
            <span
              className={cn(
                'flex h-full min-w-0 flex-col items-center gap-1 rounded-xl px-1 py-3 text-xs leading-5 sm:px-2 sm:py-4',
                'text-slate-700 dark:text-slate-200',
                isFocus
                  ? 'bg-indigo-50 ring-2 ring-inset ring-[#5D7CFA] dark:bg-indigo-950/60'
                  : 'bg-white/60 dark:bg-slate-800/60',
                pillar.tooltip && 'transition-colors duration-200 hover:bg-blue-50 active:bg-blue-100 dark:hover:bg-slate-700 dark:active:bg-slate-600'
              )}
            >
              <span className="font-semibold">{pillar.label}</span>
              <span className={cn('min-h-5 font-semibold', isFocus && 'text-indigo-700 dark:text-indigo-200')}>
                {god}
              </span>
              <span className={cn('flex flex-col items-center gap-1 text-2xl font-bold leading-8 sm:text-3xl', elementText[pillar.element])}>
                <span className="font-song">{pillar.stem}</span>
                <span className="font-song">{pillar.branch}</span>
              </span>
              <span className={cn('inline-flex items-center gap-1 font-semibold', elementText[pillar.element])}>
                <ElementDot element={pillar.element} />
                {elementLabel(pillar.element)}
              </span>
              {basis?.hiddenStems?.length ? (
                <span className="flex w-full flex-col items-center border-t border-slate-200 pt-1 dark:border-white/10">
                  {basis.hiddenStems.map((hs) => (
                    <span key={hs.type} className="inline-flex flex-wrap justify-center gap-x-1">
                      <span className="font-semibold">{hs.stem}</span>
                      <span>{hs.tenGod}</span>
                    </span>
                  ))}
                </span>
              ) : null}
              {basis?.sound && (
                <span className="mt-auto pt-1 text-slate-600 dark:text-slate-300">{basis.sound}</span>
              )}
            </span>
          );

          if (!pillar.tooltip) {
            return <div key={pillar.label}>{pillarContent}</div>;
          }

          return (
            <Popover key={pillar.label}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className="min-h-11 min-w-0 w-full rounded-xl text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5D7CFA]/30 dark:focus-visible:ring-[#5D7CFA]/50"
                >
                  {pillarContent}
                </button>
              </PopoverTrigger>
              <PopoverContent
                className={cn(
                  'w-72 rounded-2xl border border-slate-200/90 dark:border-white/10 bg-white/[0.88] dark:bg-slate-900/90 backdrop-blur-[26px] backdrop-saturate-150',
                  'ring-1 ring-[#5D7CFA]/[0.12] dark:ring-[#5D7CFA]/20',
                  'shadow-[0_28px_70px_-30px_rgba(15,23,42,0.45)] dark:shadow-[0_28px_70px_-30px_rgba(0,0,0,0.55)]',
                  'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
                  'data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95'
                )}
                side="top"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    深度解析：{pillar.label}
                  </div>
                  {hasBalanceInsight && (
                    <span className="rounded-full border border-slate-200/80 dark:border-white/10 bg-slate-50/90 dark:bg-slate-800/60 px-2.5 py-1 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                      命局重心 {balanceInsightValue}
                    </span>
                  )}
                </div>
                <div className="mt-2 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">{pillar.tooltip}</div>
                {(() => {
                  if (!basis?.hiddenStems?.length) return null;
                  return (
                    <div className="mt-3 border-t border-slate-100 dark:border-white/5 pt-3">
                      <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-2">藏干</div>
                      <div className="flex flex-wrap gap-1.5">
                        {basis.hiddenStems.map((hs) => (
                          <span
                            key={`${pillar.label}-${hs.stem}-${hs.type}`}
                            className="inline-flex items-center gap-1 rounded-full border border-slate-200/80 dark:border-white/10 bg-slate-50 dark:bg-slate-800/50 px-2 py-0.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300"
                          >
                            {hs.stem}
                            <span className="text-slate-600 dark:text-slate-300 font-normal">{hs.tenGod}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  );
                })()}
              </PopoverContent>
            </Popover>
          );
        })}
      </div>

      {patternHighlights && patternHighlights.length > 0 && (
        <div className="mt-4 sm:mt-6 border-t border-slate-200/60 pt-4 dark:border-white/10">
          <p className="mb-2.5 text-xs text-slate-600 dark:text-slate-300">
            格局要点
            <span className="mx-1.5 text-slate-600 dark:text-slate-300" aria-hidden>
              ·
            </span>
            点击标签查看说明
          </p>
          <div className="flex flex-wrap gap-2">
            {patternHighlights.map((item) => (
              <LegendDot key={item.label} label={item.label} tooltip={item.tooltip} />
            ))}
          </div>
        </div>
      )}
    </GlassCard>
  );
}

function ElementDot({ element }: { element: FiveElementKey }) {
  const colors: Record<FiveElementKey, string> = {
    metal: 'bg-amber-500',
    wood: 'bg-emerald-500',
    water: 'bg-blue-500',
    fire: 'bg-rose-500',
    earth: 'bg-stone-500',
  };
  return <span className={cn('h-1.5 w-1.5 rounded-full shrink-0', colors[element])} />;
}

function elementLabel(k: FiveElementKey) {
  switch (k) {
    case 'metal':
      return '金';
    case 'wood':
      return '木';
    case 'water':
      return '水';
    case 'fire':
      return '火';
    case 'earth':
      return '土';
  }
}

/** 从 tooltip 文本中提取十神关键词（如"比劫助身"等四字短语） */
function extractTenGodLabel(tooltip?: string): string {
  if (!tooltip) return '';
  // 尝试匹配常用十神关键词
  const match = tooltip.match(/([一-龥]{2,6}(?:助身|生身|帮身|克身|耗身|泄身|制身))/);
  return match?.[1] ?? '';
}

function LegendDot({ label, tooltip }: { label: string; tooltip: string }) {
  return (
    <ClickHintPopover title={label} body={tooltip}>
      <button
        type="button"
        aria-label={`查看${label}说明`}
        aria-haspopup="dialog"
        className={cn(
          'inline-flex min-h-11 items-center gap-1.5 rounded-full border px-2.5 py-1.5',
          'border-slate-200/70 bg-white/85 text-[11px] font-semibold text-slate-600 sm:text-xs',
          'transition-colors',
          'hover:border-blue-200/80 hover:bg-blue-50/90 hover:text-blue-700',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5D7CFA]/40',
          'dark:border-white/10 dark:bg-slate-800/70 dark:text-slate-300',
          'dark:hover:border-blue-500/30 dark:hover:bg-blue-950/40 dark:hover:text-blue-300'
        )}
      >
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#5D7CFA]/70" aria-hidden />
        <span>{label}</span>
        <HelpCircle className="h-3.5 w-3.5 shrink-0 text-slate-600 dark:text-slate-300" aria-hidden />
      </button>
    </ClickHintPopover>
  );
}

/** 点击触发说明弹层，避免悬停时多个浮层争抢焦点 */
function ClickHintPopover({
  title,
  body,
  children,
  align = 'center',
}: {
  title: string;
  body: string;
  children: React.ReactNode;
  align?: 'center' | 'end';
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        align={align}
        side="top"
        sideOffset={8}
        onOpenAutoFocus={(event) => event.preventDefault()}
        className={cn(
          'z-[80] w-72 max-w-[calc(100vw-2rem)] rounded-2xl border border-slate-200 p-3 text-left',
          'bg-white dark:border-white/10 dark:bg-slate-900',
          'shadow-[0_28px_70px_-30px_rgba(15,23,42,0.35)] dark:shadow-[0_28px_70px_-30px_rgba(0,0,0,0.55)]',
          'ring-1 ring-slate-200/80 dark:ring-white/10'
        )}
      >
        <span className="block text-sm font-bold text-slate-900 dark:text-slate-100">{title}</span>
        <span className="mt-2 block text-sm leading-relaxed text-slate-600 dark:text-slate-300">{body}</span>
      </PopoverContent>
    </Popover>
  );
}
