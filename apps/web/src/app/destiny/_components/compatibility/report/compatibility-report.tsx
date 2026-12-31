'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, Compass, MessageCircle, RefreshCw } from 'lucide-react';
import { cn } from '@/lib/utils';
import { GlassCard } from '../../layout/glass-card';
import {
  destinyPrimaryBtnClass,
  destinySecondaryBtnClass,
} from '../../layout/destiny-result-header';
import { RELATION_OPTIONS, SCORE_BAND_COPY } from '@repo/destiny-engine/compatibility/relation-copy';
import {
  computeRelationFeelScore,
  orderByFocusTags,
} from '@repo/destiny-engine/compatibility';
import type {
  CompatibilityChartFacts,
  CompatibilityReport,
  CompatibilityViewPayload,
  RelationType,
} from '../types';
import { CompatibilityShareEntry } from '../share/compatibility-share-entry';
import { reportBarClass, reportCardClass, UsefulReferenceCard } from './shared';
import { RomanceView } from './romance-view';
import { MarriageView } from './marriage-view';
import { FriendshipView } from './friendship-view';
import { PartnershipView } from './partnership-view';
import { buildScoreBasis } from '@repo/destiny-engine/compatibility';

type Props = {
  report: CompatibilityReport;
  activeRelation: RelationType;
  error?: string | null;
  onBack: () => void;
  onOpenMyBazi: () => void;
  onRelationChange: (next: RelationType) => void;
  onToggleAction: (actionId: string) => void;
  onRefill: () => void;
  /** 打开命理顾问追问抽屉（可带预填问题） */
  onOpenCopilot?: (presetQuestion?: string) => void;
  /** 当前关心的标签（受控，由工作区持有以便与表单 focusTags 同步） */
  focusTagsByRelation?: Partial<Record<RelationType, string[]>>;
  onToggleFocusTag?: (relation: RelationType, tag: string) => void;
};

/** 关系类型 → 摘要条徽章色 */
const RELATION_BADGE: Record<RelationType, string> = {
  romance: 'border-rose-200/50 bg-rose-500/10 text-rose-500 dark:border-rose-400/20 dark:bg-rose-400/15 dark:text-rose-300',
  marriage: 'border-indigo-200/50 bg-indigo-500/10 text-indigo-600 dark:border-indigo-400/20 dark:bg-indigo-400/15 dark:text-indigo-300',
  friendship: 'border-emerald-200/50 bg-emerald-500/10 text-emerald-600 dark:border-emerald-400/20 dark:bg-emerald-400/15 dark:text-emerald-300',
  partnership: 'border-violet-200/50 bg-violet-500/10 text-violet-600 dark:border-violet-400/20 dark:bg-violet-400/15 dark:text-violet-300',
};

/** 关心标签 → 对应六维 key（用于把关联维度排到前面并高亮） */
const FOCUS_DIM_MAP: Record<string, string[]> = {
  如何靠近: ['intimacy', 'expression'],
  总是误会: ['expression', 'repair'],
  该如何沟通: ['pace', 'expression'],
  关系下一步: ['stability', 'intimacy'],
  日常分工: ['chores', 'practical'],
  财务协作: ['finance'],
  家庭边界: ['boundary'],
  共同规划: ['vision'],
  如何更亲近: ['interest', 'support'],
  联系节奏: ['contact'],
  避免内耗: ['boundary', 'repair'],
  修复尴尬: ['repair'],
  如何分工: ['execution', 'alignment'],
  如何决策: ['decision'],
  如何反馈: ['feedback'],
  风险怎么谈: ['risk', 'credit'],
};

function orderDimensionsByFocus(
  dims: CompatibilityViewPayload['dimensions'],
  focusTags: string[]
) {
  const relevant = new Set<string>();
  focusTags.forEach((tag) => (FOCUS_DIM_MAP[tag] || []).forEach((k) => relevant.add(k)));
  return dims
    .map((d, index) => ({ d, index, rel: relevant.has(d.key) }))
    .sort((a, b) => (a.rel === b.rel ? a.index - b.index : a.rel ? -1 : 1))
    .map((x) => x.d);
}

/** 对当前视角载荷做前端「当前关心」重排与默认截取（零请求） */
function applyFocusToView(
  view: CompatibilityViewPayload,
  activeFocusTags: string[]
): CompatibilityViewPayload {
  return {
    ...view,
    needs: {
      self: orderByFocusTags(view.needs.self, activeFocusTags).slice(0, 3),
      partner: orderByFocusTags(view.needs.partner, activeFocusTags).slice(0, 3),
    },
    attractions: orderByFocusTags(view.attractions, activeFocusTags).slice(0, 3),
    frictions: orderByFocusTags(view.frictions, activeFocusTags).slice(0, 3),
    weeklyActions: orderByFocusTags(view.weeklyActions, activeFocusTags).slice(0, 2),
    dimensions: orderDimensionsByFocus(view.dimensions, activeFocusTags),
  };
}

/**
 * 合盘结果壳层（ADR-0093 零 AI）：
 * - 四个视角一次给全，点击标签即时切换，不发请求、不显示分视角 loading
 * - 总分走 computeRelationFeelScore(facts, relationType)（底分 + 视角修正），不含六维加权
 * - 六维只显示三档徽章与一句依据
 */
export function CompatibilityReportView({
  report,
  activeRelation,
  error,
  onBack,
  onOpenMyBazi,
  onRelationChange,
  onToggleAction,
  onRefill,
  onOpenCopilot,
  focusTagsByRelation,
  onToggleFocusTag,
}: Props) {
  const baseView = report.views[activeRelation];
  const facts = report.chartFacts;
  const feel = computeRelationFeelScore(facts, activeRelation);
  const band = SCORE_BAND_COPY[feel.scoreBand];
  const scoreBasis = useMemo(
    () => buildScoreBasis(facts, activeRelation, feel),
    [facts, activeRelation, feel]
  );
  const [whyOpen, setWhyOpen] = useState<string | null>(null);
  const [scoreShown, setScoreShown] = useState(0);
  const needsSectionRef = useRef<HTMLDivElement>(null);

  // 当前关心标签列表：优先受控值，缺省回退到报告携带的 focusTags（未匹配视角则空）
  const focusTags: string[] = useMemo(() => {
    if (focusTagsByRelation) {
      const relTags = focusTagsByRelation[activeRelation];
      return relTags && relTags.length > 0 ? relTags : [];
    }
    return report.focusTags;
  }, [focusTagsByRelation, activeRelation, report.focusTags]);

  // 当前视角所有可勾选关心标签（从池子 tag 字段去重保序）
  const tagOptions: string[] = useMemo(() => {
    const raw = baseView ? baseView.needs.self.map((n) => n.tag).filter((t): t is string => Boolean(t)) : [];
    return Array.from(new Set(raw));
  }, [baseView]);

  // 无外部受控重排回调时本地兜底状态（单测直接渲染也支持）
  const [localFocusByRel, setLocalFocusByRel] = useState<Partial<Record<RelationType, string[]>>>({});
  const effectiveFocusTags = useMemo(() => {
    if (focusTagsByRelation) return focusTags;
    if (Object.prototype.hasOwnProperty.call(localFocusByRel, activeRelation)) {
      return localFocusByRel[activeRelation] as string[];
    }
    return focusTags;
  }, [focusTagsByRelation, focusTags, localFocusByRel, activeRelation]);

  const effectiveTagOptions = tagOptions.length
    ? tagOptions
    : Array.from(new Set((baseView?.attractions || []).map((a) => a.tag).filter((t): t is string => Boolean(t))));

  const view = useMemo(
    () => (baseView ? applyFocusToView(baseView, effectiveFocusTags) : undefined),
    [baseView, effectiveFocusTags]
  );

  useEffect(() => {
    const prefersReduce =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduce) {
      setScoreShown(feel.score);
      return;
    }
    let frame = 0;
    const start = performance.now();
    const duration = 300;
    const target = feel.score;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / duration);
      setScoreShown(Math.round(target * p));
      if (p < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [feel.score]);

  useEffect(() => {
    setWhyOpen(null);
  }, [activeRelation]);

  const partnerLabel = report.partnerDisplayName || 'TA';

  const handleToggleTag = (tag: string) => {
    if (onToggleFocusTag) {
      onToggleFocusTag(activeRelation, tag);
    } else {
      setLocalFocusByRel((prev) => {
        const cur = prev[activeRelation] || focusTags;
        return {
          ...prev,
          [activeRelation]: cur.includes(tag) ? cur.filter((t) => t !== tag) : [tag, ...cur],
        };
      });
    }
  };

  // 第一个关心的标签对应的提示文案
  const firstTag = effectiveFocusTags[0];
  const firstFriction =
    (baseView?.frictions || []).find((f) => f.tag === firstTag) || baseView?.frictions?.[0];

  // 构造传给各视角子组件的 view（若有需要高亮关心的维度，在这里重新组装但保留各组件原有版式）
  const relationView = view;

  return (
    <div className="flex h-full min-h-0 w-full flex-col" data-testid="compat-report-root">
      <div className="min-h-0 flex-1 overflow-y-auto pr-1 custom-scrollbar">
        <div className="mx-auto flex w-full max-w-[1360px] flex-col gap-4 pb-24 sm:gap-5 lg:pb-6">
          {/* 顶栏：返回 + 标题 + 操作 */}
          <header
            className={cn(
              reportBarClass,
              'flex flex-wrap items-center justify-between gap-3'
            )}
          >
            <div className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                onClick={onBack}
                className="inline-flex h-11 min-w-[44px] items-center gap-1.5 rounded-xl px-2 text-sm font-medium text-slate-500 transition-all duration-200 hover:bg-white/70 hover:text-slate-700 dark:text-slate-300 dark:hover:bg-white/5"
              >
                <ArrowLeft className="h-4 w-4 shrink-0" />
                <span className="hidden sm:inline">返回</span>
              </button>
              <span className="hidden text-sm text-slate-300 dark:text-slate-600 sm:inline">/</span>
              <h1 className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100 sm:text-base">
                八字合盘
              </h1>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => onOpenCopilot?.()}
                className={cn(destinyPrimaryBtnClass, 'h-11 px-4 text-xs sm:text-sm')}
                data-testid="compat-open-copilot"
              >
                <MessageCircle className="mr-1.5 h-4 w-4" />
                问命理顾问
              </button>
              <CompatibilityShareEntry
                report={report}
                activeRelation={activeRelation}
              />
            </div>
          </header>

          {/* 双方资料摘要 + 当前关心 */}
          <div className={cn(reportBarClass, 'space-y-3')}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-wrap items-center gap-2.5 sm:gap-3">
                <div className="flex items-center gap-2">
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-blue-500 to-indigo-600 text-[11px] font-bold text-white">
                    我
                  </span>
                  <span className="text-sm font-bold text-slate-800 dark:text-slate-100">
                    {facts.self.name || '我'} × {partnerLabel}
                  </span>
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-rose-400 to-rose-500 text-[11px] font-bold text-white">
                    {partnerLabel.slice(0, 2)}
                  </span>
                </div>

                <span
                  className={cn(
                    'rounded-full border px-2.5 py-0.5 text-[11px] font-semibold',
                    RELATION_BADGE[activeRelation]
                  )}
                >
                  {RELATION_OPTIONS.find((r) => r.key === activeRelation)?.label}
                </span>

                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200/40 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:border-emerald-400/20 dark:text-emerald-300">
                  <Check className="h-3 w-3" />
                  双方资料完整
                </span>
              </div>

              <button
                type="button"
                onClick={onOpenMyBazi}
                className={cn(destinySecondaryBtnClass, 'h-11 px-3 text-xs sm:px-4 sm:text-sm')}
              >
                查看我的八字报告
              </button>
            </div>

            {effectiveTagOptions.length > 0 ? (
              <div className="space-y-2 border-t border-slate-200/60 pt-3 dark:border-white/5">
                <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
                  <span className="shrink-0 text-xs font-semibold text-slate-600 dark:text-slate-300">
                    当前关心（可多选，选中的排前面）：
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {effectiveTagOptions.map((tag) => {
                      const on = effectiveFocusTags.includes(tag);
                      return (
                        <button
                          key={tag}
                          type="button"
                          aria-pressed={on}
                          onClick={() => handleToggleTag(tag)}
                          className={cn(
                            'inline-flex min-h-11 items-center gap-1 rounded-full border px-3.5 text-xs font-semibold transition-colors',
                            on
                              ? 'border-[#5D7CFA]/45 bg-[#5D7CFA]/12 text-blue-700 dark:text-blue-200'
                              : 'border-slate-200 bg-white text-slate-600 hover:border-[#5D7CFA]/40 dark:border-white/10 dark:bg-slate-900/60 dark:text-slate-300'
                          )}
                        >
                          {on ? <Check className="h-3.5 w-3.5" /> : null}
                          {tag}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {firstTag && firstFriction ? (
                  <div
                    data-testid="compat-focus-tip"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#5D7CFA]/20 bg-[#5D7CFA]/[0.06] px-3.5 py-2"
                  >
                    <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-200">
                      <span className="font-semibold text-blue-700 dark:text-blue-300">关心「{firstTag}」：</span>
                      {firstFriction.action}
                    </p>
                    <button
                      type="button"
                      className="inline-flex h-11 shrink-0 items-center px-2 text-xs font-bold text-blue-700 dark:text-blue-300"
                      onClick={() => {
                        needsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                      }}
                    >
                      看详情 ↓
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* 关系类型 Tabs：四个视角均已就绪，点击立即切换 */}
          <div
            className={cn(
              'flex gap-1 rounded-2xl border border-white/50 bg-slate-200/45 p-1 dark:border-white/10 dark:bg-slate-900/50'
            )}
            role="tablist"
            aria-label="关系视角"
          >
            {RELATION_OPTIONS.map((opt) => {
              const active = activeRelation === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    if (!active) onRelationChange(opt.key);
                  }}
                  className={cn(
                    'relative min-h-[44px] min-w-[4.5rem] flex-1 rounded-xl px-3 py-2.5 text-sm font-semibold transition-all duration-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500/50',
                    active
                      ? 'bg-white text-blue-600 shadow-sm dark:bg-slate-800 dark:text-blue-400'
                      : 'text-slate-500 hover:bg-white/40 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-white/5 dark:hover:text-slate-200'
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {error ? (
            <div
              role="alert"
              className="rounded-2xl border border-rose-200/60 bg-rose-50/70 px-4 py-3 text-sm leading-relaxed text-rose-700 dark:border-rose-400/20 dark:bg-rose-950/40 dark:text-rose-200"
            >
              {error}
            </div>
          ) : null}

          {relationView ? (
            <div key={activeRelation} data-testid={`compat-view-${activeRelation}`}>
              {activeRelation === 'romance' ? (
                <RomanceView
                  view={relationView}
                  facts={facts}
                  band={band}
                  scoreBand={feel.scoreBand}
                  scoreShown={scoreShown}
                  baseScore={facts.score}
                  partnerLabel={partnerLabel}
                  whyOpen={whyOpen}
                  onToggleWhy={(id) => setWhyOpen((prev) => (prev === id ? null : id))}
                  onToggleAction={onToggleAction}
                  scoreBasis={scoreBasis}
                />
              ) : null}
              {activeRelation === 'marriage' ? (
                <MarriageView
                  view={relationView}
                  facts={facts}
                  band={band}
                  scoreBand={feel.scoreBand}
                  scoreShown={scoreShown}
                  baseScore={facts.score}
                  partnerLabel={partnerLabel}
                  whyOpen={whyOpen}
                  onToggleWhy={(id) => setWhyOpen((prev) => (prev === id ? null : id))}
                  onToggleAction={onToggleAction}
                  scoreBasis={scoreBasis}
                />
              ) : null}
              {activeRelation === 'friendship' ? (
                <FriendshipView
                  view={relationView}
                  facts={facts}
                  band={band}
                  scoreBand={feel.scoreBand}
                  scoreShown={scoreShown}
                  baseScore={facts.score}
                  partnerLabel={partnerLabel}
                  whyOpen={whyOpen}
                  onToggleWhy={(id) => setWhyOpen((prev) => (prev === id ? null : id))}
                  onToggleAction={onToggleAction}
                  scoreBasis={scoreBasis}
                />
              ) : null}
              {activeRelation === 'partnership' ? (
                <PartnershipView
                  view={relationView}
                  facts={facts}
                  band={band}
                  scoreBand={feel.scoreBand}
                  scoreShown={scoreShown}
                  baseScore={facts.score}
                  partnerLabel={partnerLabel}
                  whyOpen={whyOpen}
                  onToggleWhy={(id) => setWhyOpen((prev) => (prev === id ? null : id))}
                  onToggleAction={onToggleAction}
                  scoreBasis={scoreBasis}
                />
              ) : null}

              {/* 双方用神参考 + 彼此需求区锚点 */}
              <div ref={needsSectionRef} className="mt-4 scroll-mt-20" />
              <div className="grid grid-cols-12 gap-4 sm:gap-5">
                <UsefulReferenceCard facts={facts} />
                <div className="col-span-12 xl:col-span-8">
                  <NeedsPreviewCard view={relationView} selfName={facts.self.name} partnerLabel={partnerLabel} />
                </div>
              </div>

              <div className="mt-4 flex w-full justify-center">
                <button
                  type="button"
                  onClick={onRefill}
                  className="flex h-11 items-center justify-center gap-1.5 rounded-xl px-4 text-sm font-medium text-slate-500 transition hover:bg-white/50 dark:hover:bg-white/5"
                >
                  <RefreshCw className="h-4 w-4 shrink-0" aria-hidden />
                  <span>重新填写资料</span>
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {/* 移动端底部固定操作条（安全区适配）：仅底部保留主渐变按钮 */}
      <div
        className="fixed inset-x-0 bottom-0 z-20 flex items-center gap-3 border-t border-white/70 bg-white/90 px-4 pt-2.5 backdrop-blur-xl lg:hidden"
        style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}
      >
        <button
          type="button"
          onClick={() => onOpenMyBazi()}
          className={cn(destinySecondaryBtnClass, 'h-11 shrink-0 px-3 text-xs')}
        >
          我的八字
        </button>
        <button
          type="button"
          onClick={() => onOpenCopilot?.()}
          className={cn(destinyPrimaryBtnClass, 'h-11 flex-1 text-xs')}
        >
          <MessageCircle className="mr-1.5 h-4 w-4" />
          问命理顾问
        </button>
      </div>
    </div>
  );
}

/** 神煞/术语零出现；简洁复述彼此需求供「看详情」锚点直达 */
function NeedsPreviewCard({
  view,
  selfName,
  partnerLabel,
}: {
  view: CompatibilityViewPayload;
  selfName?: string;
  partnerLabel: string;
}) {
  return (
    <GlassCard variant="standard" className={cn(reportCardClass, 'h-full')}>
      <div className="mb-3 flex items-center gap-2">
        <Compass className="h-4 w-4 text-blue-500" />
        <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">
          当前优先关注 · 双方需要对照
        </h3>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <div className="mb-1.5 text-xs font-semibold text-blue-600 dark:text-blue-400">
            我（{selfName || '我'}）
          </div>
          {view.needs.self.map((n, i) => (
            <p key={i} className="mb-1 text-xs leading-relaxed text-slate-700 dark:text-slate-200">
              {n.text}
            </p>
          ))}
        </div>
        <div>
          <div className="mb-1.5 text-xs font-semibold text-rose-500">
            TA（{partnerLabel}）
          </div>
          {view.needs.partner.map((n, i) => (
            <p key={i} className="mb-1 text-xs leading-relaxed text-slate-700 dark:text-slate-200">
              {n.text}
            </p>
          ))}
        </div>
      </div>
    </GlassCard>
  );
}
