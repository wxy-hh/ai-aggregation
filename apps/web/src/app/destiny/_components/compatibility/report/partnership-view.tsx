'use client';

import React from 'react';
import {
  Briefcase,
  MessageCircle,
  Shield,
  Sparkles,
} from 'lucide-react';
import { GlassCard } from '../../layout/glass-card';
import { RELATION_HERO_TITLE } from '@repo/destiny-engine/compatibility/relation-copy';
import {
  AttractionsList,
  FrictionsList,
  NeedsColumn,
  PrimaryActionBanner,
  RelationDuoScoreVisual,
  RelationHero,
  RelationViewProps,
  RhythmTimeline,
  DimensionLevelBadge,
  buildScoreHintText,
  reportCardClass,
  reportHeroRowClass,
} from './shared';
import { cn } from '@/lib/utils';

/**
 * 合作视角：专业决策 + 风险共识
 * - 首屏 ornate 双人主视觉（石墨蓝 × 紫折线，决策路径感）
 * - 六维矩阵 / 仪表盘语感
 * - 强调决策权、执行、风险边界
 */
export function PartnershipView({
  view,
  facts,
  band,
  scoreBand,
  scoreShown,
  baseScore,
  partnerLabel,
  whyOpen,
  onToggleWhy,
  onToggleAction,
  scoreBasis,
}: RelationViewProps) {
  const primaryAction = view.weeklyActions?.[0];
  const title =
    scoreBand === 'high' ? RELATION_HERO_TITLE.partnership : band.title;
  const hintText = buildScoreHintText(
    `${band.hint}（命盘底分 ${baseScore}）`,
    facts.scoreHints
  );

  // 服务端已按当前关心排前：只在与服务端排序不同的 key 上保持稳定顺序
  const ordered = view.dimensions;

  const topRisk = view.frictions[0];
  const topStrength = view.attractions[0];

  return (
    <div className="grid grid-cols-12 gap-4 sm:gap-5">
      {/* 首屏：hero + KPI 侧栏等高 */}
      <div className={reportHeroRowClass}>
        <RelationHero
          variant="ornate"
          toneClass={cn(
            'border-slate-200/60 bg-gradient-to-br from-white/75 via-slate-50/50 to-violet-50/30',
            'shadow-[0_20px_40px_-15px_rgba(51,65,85,0.14),0_8px_20px_-10px_rgba(139,92,246,0.1)]',
            'supports-[backdrop-filter]:from-white/60 supports-[backdrop-filter]:via-slate-50/40',
            'dark:border-slate-500/20 dark:from-slate-900/85 dark:via-slate-900/70 dark:to-violet-950/25',
            'hover:border-slate-300/70 hover:shadow-[0_24px_48px_-18px_rgba(51,65,85,0.2),0_10px_24px_-12px_rgba(139,92,246,0.12)]',
            'dark:hover:border-slate-400/30'
          )}
          eyebrow={
            <div className="mb-2 inline-flex items-center gap-1.5 rounded-full border border-slate-200/60 bg-slate-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600 backdrop-blur-sm backdrop-saturate-150 dark:border-slate-400/20 dark:bg-slate-400/15 dark:text-slate-300">
              <Briefcase className="h-3 w-3" />
              协作决策台
            </div>
          }
          title={title}
          oneLiner={view.oneLiner}
          hintText={hintText}
          scoreBasis={scoreBasis}
          whyOpen={whyOpen}
          onToggleWhy={onToggleWhy}
          visual={
            <RelationDuoScoreVisual
              theme="partnership"
              score={scoreShown}
              selfLabel="我"
              partnerLabel={partnerLabel.slice(0, 2)}
              selfPillar={facts.self.pillars.find((x) => x.label === '日柱')?.name}
              partnerPillar={facts.partner.pillars.find((x) => x.label === '日柱')?.name}
              scoreLabel="协作指数"
              baseScore={baseScore}
            />
          }
        />

        <div className="col-span-12 grid h-full grid-cols-1 gap-3 sm:grid-cols-2 xl:col-span-4 xl:grid-cols-1">
          <GlassCard
            variant="standard"
            className={cn(
              reportCardClass,
              'flex h-full flex-col border-violet-100/60 dark:border-violet-400/10'
            )}
          >
            <div className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-violet-500">
              <Sparkles className="h-3.5 w-3.5" />
              互补战力
            </div>
            <div className="text-sm font-bold text-slate-800 dark:text-slate-100">
              {topStrength?.title ?? '优势待补充'}
            </div>
            <p className="mt-1.5 flex-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              {topStrength?.detail ?? '生成后将展示最突出的互补点。'}
            </p>
          </GlassCard>
          <GlassCard
            variant="standard"
            className={cn(
              reportCardClass,
              'flex h-full flex-col border-orange-100/60 dark:border-orange-400/10'
            )}
          >
            <div className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-orange-500">
              <Shield className="h-3.5 w-3.5" />
              首要风险边界
            </div>
            <div className="text-sm font-bold text-slate-800 dark:text-slate-100">
              {topRisk?.trigger ?? '风险待补充'}
            </div>
            <p className="mt-1.5 flex-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              {topRisk?.action || topRisk?.reaction || '生成后将展示优先协商点。'}
            </p>
          </GlassCard>
        </div>
      </div>

      {/* 六维矩阵仪表盘 */}
      <GlassCard
        variant="standard"
        className={cn(reportCardClass, 'col-span-12')}
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">
            协作能力矩阵
          </h3>
          <span className="text-[11px] text-slate-400">
            目标 · 决策 · 执行 · 反馈 · 风险 · 信用
          </span>
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {ordered.map((d) => {
            return (
              <div
                key={d.key}
                data-testid={`dim-tile-${d.key}`}
                className="rounded-2xl border border-slate-200/75 bg-white/85 p-4 dark:border-white/10 dark:bg-slate-900/70"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100">
                    {d.label}
                  </div>
                  <DimensionLevelBadge level={d.level} dimKey={d.key} />
                </div>
                {d.note ? (
                  <p className="mt-2.5 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                    {d.note}
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>
      </GlassCard>

      {/* 分工 + 节奏 */}
      <GlassCard
        variant="standard"
        className={cn(reportCardClass, 'col-span-12 lg:col-span-5')}
      >
        <h3 className="mb-4 text-sm font-bold text-slate-800 dark:text-slate-100">
          谁更适合负责什么
        </h3>
        <div className="grid grid-cols-2 gap-4">
          <NeedsColumn
            title="我"
            tone="violet"
            items={view.needs.self.map((n) => ({
              title: n.text,
              detail: n.why,
            }))}
          />
          <NeedsColumn
            title="TA"
            tone="indigo"
            items={view.needs.partner.map((n) => ({
              title: n.text,
              detail: n.why,
            }))}
          />
        </div>
      </GlassCard>

      <GlassCard
        variant="standard"
        className={cn(reportCardClass, 'col-span-12 lg:col-span-7')}
      >
        <div className="mb-4 flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-violet-500/[0.12] text-violet-600">
            <MessageCircle className="h-3.5 w-3.5" />
          </span>
          <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">
            协作推进节奏
          </h3>
        </div>
        <RhythmTimeline rhythm={view.rhythm} layout="horizontal" />
      </GlassCard>

      <GlassCard
        variant="standard"
        className={cn(reportCardClass, 'col-span-12 lg:col-span-6')}
      >
        <h3 className="mb-4 text-sm font-bold text-slate-800 dark:text-slate-100">
          互补战力
        </h3>
        <AttractionsList
          attractions={view.attractions}
          whyOpen={whyOpen}
          onToggleWhy={onToggleWhy}
          iconWrapClass="bg-violet-500/10 text-violet-600 dark:text-violet-400"
        />
      </GlassCard>

      <GlassCard
        variant="standard"
        className={cn(reportCardClass, 'col-span-12 lg:col-span-6')}
      >
        <h3 className="mb-4 text-sm font-bold text-slate-800 dark:text-slate-100">
          协作摩擦点
        </h3>
        <FrictionsList
          frictions={view.frictions}
          whyOpen={whyOpen}
          onToggleWhy={onToggleWhy}
          iconAClass="bg-slate-500/10 text-slate-600 dark:text-slate-300"
          iconBClass="bg-orange-500/10 text-orange-500"
        />
      </GlassCard>

      <PrimaryActionBanner
        title="本周可推进的协作动作"
        action={primaryAction}
        onToggleAction={onToggleAction}
        disclaimers={view.disclaimers}
        doneClass="bg-gradient-to-br from-slate-600 to-violet-600 text-white shadow-[0_8px_16px_-6px_rgba(100,116,139,0.55)]"
        idleClass="border-2 border-violet-500/40 bg-violet-50/80 text-violet-600 backdrop-blur-sm backdrop-saturate-150 hover:scale-105 dark:border-violet-400/40 dark:bg-violet-500/10 dark:text-violet-300"
      />
    </div>
  );
}
