'use client';

/**
 * astrology-insights-section.tsx —— 结果页洞察轨段落（星盘档案校准状态 + 分享海报入口 + 星语问答入口）
 *
 * 承接首屏右侧 4 栏洞察轨全部内容：
 * 1. 移动端折叠壳 MobileCollapse（私有下沉，移动端收为一行摘要，sm 起常显）
 * 2. 星盘档案校准状态卡（含 statusOpen 下沉折叠态与重新测算入口）
 * 3. 分享星语海报卡（脱敏海报预览弹层入口，主轴缺失时折叠壳同步跳过渲染）
 * 4. 星语问答卡（桌面内联面板 / 移动端底部抽屉，撑满本轨剩余高度）
 */

import { useMemo, useState } from 'react';
import {
  ChevronDown,
  MessageCircleQuestion,
  Orbit,
  RotateCcw,
  Share2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { AstrologyChartFacts, PlanetBody } from '@/lib/astrology/chart-facts';
import type { AstrologyChartAnalysis } from '@/lib/astrology/chart-analysis';
import type { ModuleId, ModuleReading } from '@/lib/astrology/interpretation';
import { AstrologyQaEntry } from './astrology-qa';
import { AstrologyShareEntry, isAstrologyShareAvailable } from './astrology-share-entry';
import { RailCardSkeleton } from './astrology-skeletons';
import type { AstrologyFormData } from '../astrology-types';

/* ---------- 移动端折叠 ---------- */

/**
 * 移动端折叠壳（洞察轨密度）：屏幕小于 sm 时默认收为一行摘要（标题 + 折叠箭头，触摸热区 44px），
 * sm 起摘要行隐藏、内容常显——桌面端保持现状展开，只有移动端默认折叠。
 * hidden：内容自身会整块隐藏时（如主轴缺失的分享入口），摘要行必须同步跳过渲染，
 * 否则移动端点开是一个空壳。
 * className / bodyClassName：给外壳与内容层补桌面端布局类（如星语问答卡在洞察轨里撑满剩余高度）。
 */
function MobileCollapse({
  title,
  hint,
  icon: Icon,
  hidden = false,
  className,
  bodyClassName,
  children,
}: {
  title: string;
  hint?: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  hidden?: boolean;
  /** 外壳附加类（桌面端撑满时使用） */
  className?: string;
  /** 内容层附加类（与外壳同为伸缩容器，内容卡才能占满剩余高度） */
  bodyClassName?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (hidden) return null;
  return (
    <div className={className}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex min-h-11 w-full items-center gap-2.5 rounded-2xl border border-slate-200/80 bg-white px-4 py-2.5 text-left transition-colors hover:border-indigo-300/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5D7CFA] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent dark:border-white/10 dark:bg-[#0D1226] sm:hidden"
      >
        <Icon className="h-4 w-4 shrink-0 text-indigo-500 dark:text-indigo-300" strokeWidth={1.9} />
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-sm font-bold',
            open ? 'text-day-muted dark:text-night-faint' : 'text-slate-900 dark:text-white'
          )}
        >
          {open ? '收起' : title}
        </span>
        {!open && hint && (
          <span className="shrink-0 text-[11px] font-medium text-day-muted dark:text-night-faint">
            {hint}
          </span>
        )}
        <ChevronDown
          className={cn(
            'h-4 w-4 shrink-0 text-day-muted transition-transform duration-200 dark:text-night-faint',
            open && 'rotate-180'
          )}
          strokeWidth={2.2}
        />
      </button>
      <div className={cn(open ? 'mt-2.5 sm:mt-0' : 'hidden sm:block', bodyClassName)}>
        {children}
      </div>
    </div>
  );
}

export type AstrologyInsightsSectionProps = {
  chartFacts: AstrologyChartFacts;
  analysis: AstrologyChartAnalysis | null;
  formData: AstrologyFormData;
  headlineReading: { text: string } | null;
  fullHeadline: string;
  modulesArrived: boolean;
  modules: ModuleReading[];
  onRecalculate: () => void;
  onLocateBody: (body: PlanetBody | null) => void;
  onLocateModule: (id: ModuleId) => void;
};

export function AstrologyInsightsSection({
  chartFacts,
  analysis,
  formData,
  headlineReading,
  fullHeadline,
  modulesArrived,
  modules,
  onRecalculate,
  onLocateBody,
  onLocateModule,
}: AstrologyInsightsSectionProps) {
  /** 移动端校准状态卡的折叠态（<sm 默认收起，桌面端不使用该状态） */
  const [statusOpen, setStatusOpen] = useState(false);

  const withHouses = chartFacts.dataCompleteness === 'with-houses';
  const degradeReason = chartFacts.factStability.houses.reason;

  /** 分享入口可用性：与 AstrologyShareEntry 内部同一判定（主轴缺失即整卡隐藏），
   *  折叠壳据此同步跳过渲染，避免移动端留下「点开即空」的死入口 */
  const shareAvailable = useMemo(
    () => (chartFacts ? isAstrologyShareAvailable(chartFacts, fullHeadline, formData.name) : false),
    [chartFacts, fullHeadline, formData.name]
  );

  return (
    <aside
      className="order-4 min-w-0 space-y-4 xl:order-2 xl:col-span-4 xl:flex xl:flex-col"
      aria-label="洞察轨"
    >
      {/* 紧凑工具条：校准状态摘要 + 重新测算 + 分享海报合并为一行 ~52px 卡片，让 AI 星语问答紧贴其下（A-U3） */}
      <div
        data-testid="astrology-rail-tools"
        className="flex flex-col rounded-2xl border border-slate-200/80 bg-white/95 px-3 py-1.5 dark:border-white/10 dark:bg-[#0D1226]/90"
      >
        <div className="flex min-h-[44px] items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setStatusOpen((v) => !v)}
            aria-expanded={statusOpen}
            className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg px-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5D7CFA]"
          >
            <Orbit className="h-4 w-4 shrink-0 text-indigo-500 dark:text-indigo-300" strokeWidth={1.9} />
            <span className="truncate text-xs font-medium text-slate-700 dark:text-slate-200">
              {withHouses ? '含十二宫完整盘' : '稳定行星盘（无四轴宫位）'}
            </span>
            <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 text-day-muted transition-transform dark:text-night-muted', statusOpen && 'rotate-180')} aria-hidden />
          </button>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onRecalculate}
              aria-label="修改资料重新测算"
              className="inline-flex min-h-11 items-center gap-1 rounded-full px-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 focus-visible:outline-none dark:text-slate-300 dark:hover:bg-white/10"
            >
              <RotateCcw className="h-3.5 w-3.5" strokeWidth={2} />
              <span className="hidden sm:inline">重算</span>
            </button>
            {shareAvailable && (
              <AstrologyShareEntry facts={chartFacts} headline={fullHeadline} name={formData.name} compact />
            )}
          </div>
        </div>
        {statusOpen ? (
          <p data-testid="astrology-calibration-detail" className="pb-2 pt-1 text-xs leading-relaxed text-day-muted dark:text-night-muted">
            {withHouses
              ? '当前为含宫位完整盘：行星、十二宫、四轴与主要相位已全部精确校准。'
              : degradeReason === 'unstable-in-range'
                ? '约时按无宫位行星盘呈现：四轴与宫位在所选时段内不稳定，仅呈现高稳定事实。'
                : '当前为无宫位行星盘：呈现整日内稳定的行星星座与主要相位。补充出生时间可解锁完整四轴与十二宫。'}
          </p>
        ) : null}
      </div>

      {/* 3. AI 星语问答（桌面内联面板 / 移动端底部抽屉，引用可定位；唯一消耗额度的 AI 功能） */}
      {!modulesArrived ? (
        <RailCardSkeleton />
      ) : (
        <MobileCollapse
          title="AI 星语问答"
          hint="按次计费"
          icon={MessageCircleQuestion}
          className="xl:flex xl:min-h-0 xl:flex-1 xl:flex-col"
          bodyClassName="xl:flex xl:min-h-0 xl:flex-1 xl:flex-col"
        >
          <AstrologyQaEntry
            facts={chartFacts}
            analysis={analysis}
            modules={modules}
            onLocateBody={onLocateBody}
            onLocateModule={onLocateModule}
          />
        </MobileCollapse>
      )}
    </aside>
  );
}
