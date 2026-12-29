'use client';

import React, { useMemo } from 'react';
import { Compass } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { DestinyLifeDimension, LifeDimensionLevel, PartialDestinyReport } from '../types';
import { GlassCard } from '../layout/glass-card';
import {
  getLifeDimensionDisplaySummary,
  LIFE_DIMENSION_LEVEL_TEXT,
  LIFE_DIMENSION_META,
  resolveLifeDimensionsForDisplay,
} from './life-dimension-meta';

const LEVEL_BADGE_CLASS: Record<LifeDimensionLevel, string> = {
  caution: 'border border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-700/40 dark:bg-amber-950/50 dark:text-amber-200',
  steady: 'bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-200',
  strong: 'bg-[#EEF2FF] text-[#3C58D8] dark:bg-indigo-950/60 dark:text-indigo-200',
};

function LifeDimensionRow({ dimension }: { dimension: DestinyLifeDimension }) {
  const meta = LIFE_DIMENSION_META[dimension.key];
  const label = dimension.label?.trim() || meta.label;

  return (
    <article
      className={cn(
        'rounded-2xl border border-slate-200/55 bg-white/50 px-3 py-3',
        'dark:border-white/[0.07] dark:bg-slate-900/35 sm:px-3.5 sm:py-3.5'
      )}
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">{label}</h3>
          <span
            data-testid={`life-dim-level-${dimension.key}`}
            className={cn('rounded-full px-2.5 py-1 text-xs font-bold leading-none', LEVEL_BADGE_CLASS[dimension.level])}
          >
            {LIFE_DIMENSION_LEVEL_TEXT[dimension.level]}
          </span>
        </div>
        <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">{meta.hint}</p>
      </div>
      <p className="mt-2.5 text-xs leading-5 text-slate-600 dark:text-slate-300">
        {getLifeDimensionDisplaySummary(dimension)}
      </p>
    </article>
  );
}

export function LifeSummaryCard({
  lifeDimensions,
  lifeDimensionHighlights,
  className,
}: {
  lifeDimensions?: PartialDestinyReport['lifeDimensions'];
  lifeDimensionHighlights?: PartialDestinyReport['lifeDimensionHighlights'];
  /** 保留可选入参兼容调用方签名，不再由前端五行占比推分 */
  baziBasis?: PartialDestinyReport['baziBasis'];
  hasTenGodSection?: boolean;
  className?: string;
}) {
  const derivedDimensions = useMemo(
    () => resolveLifeDimensionsForDisplay(lifeDimensions),
    [lifeDimensions]
  );

  if (!derivedDimensions) return null;

  return (
    <GlassCard className={cn('p-4 sm:p-6', className)}>
      <div className="flex items-center gap-2.5">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/60 bg-white/70 shadow-sm dark:border-white/10 dark:bg-slate-800/60">
          <Compass className="h-4 w-4 text-[#5D7CFA]" aria-hidden />
        </div>
        <div className="min-w-0">
          <h2 className="font-heading text-lg font-bold leading-tight text-slate-900 dark:text-slate-100">
            人生五维
          </h2>
          <p className="mt-0.5 text-xs leading-5 text-slate-500 dark:text-slate-400">
            按十神落点与刑冲合害判断，分较强、平稳、需留意三档，每档附一句依据。
          </p>
        </div>
      </div>

      <div className="mt-4 space-y-2.5 sm:space-y-3">
        {derivedDimensions.map((d) => (
          <LifeDimensionRow key={d.key} dimension={d} />
        ))}
      </div>

      {lifeDimensionHighlights?.strength?.trim() || lifeDimensionHighlights?.caution?.trim() ? (
        <div className="mt-4 space-y-2 rounded-2xl bg-slate-50/80 px-3 py-3 dark:bg-slate-900/40">
          {lifeDimensionHighlights?.strength?.trim() ? (
            <p className="text-xs leading-5 text-slate-600 dark:text-slate-300">
              {derivedDimensions.some((d) => d.level === 'strong') ? (
                <span className="font-bold text-emerald-700 dark:text-emerald-300">相对顺手：</span>
              ) : (
                <span className="font-bold text-slate-700 dark:text-slate-200">整体节奏：</span>
              )}
              {lifeDimensionHighlights.strength}
            </p>
          ) : null}
          {lifeDimensionHighlights?.caution?.trim() ? (
            <p className="text-xs leading-5 text-slate-600 dark:text-slate-300">
              <span className="font-bold text-amber-700 dark:text-amber-200">可以多做一步：</span>
              {lifeDimensionHighlights.caution}
            </p>
          ) : null}
        </div>
      ) : null}
    </GlassCard>
  );
}
