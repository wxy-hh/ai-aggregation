'use client';

import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Sparkles } from 'lucide-react';
import { mergeRelations } from '@repo/shared/bazi-analysis/relations';
import { cn } from '@/lib/utils';
import type { FiveElementKey, PartialDestinyReport } from '../types';
import { GlassCard } from '../layout/glass-card';

const STRENGTH_LABEL: Record<string, string> = {
  strong: '身强',
  slightlyStrong: '身偏强',
  balanced: '平和',
  slightlyWeak: '身偏弱',
  weak: '身弱',
};

const ELEMENT_LABEL: Record<FiveElementKey, string> = {
  metal: '金',
  wood: '木',
  water: '水',
  fire: '火',
  earth: '土',
};

/** 刑冲合害与神煞的温和释义标签（只描述结构与落点，不下吉凶断语） */
const RELATION_SCOPE_LABEL: Record<string, string> = {
  原局: '原局',
  大运: '大运',
  流年: '流年',
  流年大运: '岁运',
};

type Basis = NonNullable<PartialDestinyReport['baziBasis']>;

export function BaziAnalysisCard({
  baziBasis,
  className,
}: {
  baziBasis: Basis;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [prevBasis, setPrevBasis] = useState(baziBasis);
  if (prevBasis !== baziBasis) {
    setPrevBasis(baziBasis);
    setOpen(false);
  }
  const analysis = baziBasis.analysis;

  if (!analysis) return null;
  // 同一关系落在多组柱位时合并成一行，条数按合并后计
  const relations = mergeRelations(analysis.relations);
  const shenShaNotes = (baziBasis as Basis & { shenShaNotes?: Array<{ name: string; title: string; body: string; action: string; originalLabel: string }> }).shenShaNotes || [];

  const deLingText = [analysis.strength.deLing ? '得令' : '失令'];
  if (analysis.strength.deDi) deLingText.push('得地');
  if (analysis.strength.deShi) deLingText.push('得势');

  const shenShaNames = analysis.shenSha.map((s) => s.name).join('、');

  return (
    <GlassCard data-testid="bazi-analysis-card" className={cn('shrink-0 p-4 sm:p-5', className)}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-heading text-base font-bold text-slate-900 dark:text-slate-100 sm:text-lg">
            命盘判定
          </h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            由排盘算法直接计算，同一生辰结果一致
          </p>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
        <SummaryTile
          label="身强弱"
          value={STRENGTH_LABEL[analysis.strength.level] || analysis.strength.level}
          detail={deLingText.join(' · ')}
        />
        <SummaryTile
          label="八字格局"
          value={analysis.structure.name}
          detail={analysis.structure.formation || '传统取格参考'}
        />
        <SummaryTile
          label="用神"
          value={ELEMENT_LABEL[analysis.useful.element]}
          detail="子平扶抑调候口径，仅供参考"
        />
        <SummaryTile
          label="旬空"
          value={analysis.voidBranches.join('、') || '无'}
          detail="以日柱查旬空支"
        />
      </div>

      {shenShaNotes.length > 0 ? (
        <div className="mt-4 space-y-2" data-testid="shensha-friendly-list">
          <div className="text-xs font-bold text-slate-700 dark:text-slate-200">神煞怎么看（传统标记参考）</div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {shenShaNotes.map((note) => (
              <div
                key={`${note.name}-${note.title}`}
                className="rounded-xl border border-white/60 bg-white/70 px-3 py-2.5 dark:border-white/10 dark:bg-slate-900/50"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-sm font-bold text-slate-800 dark:text-slate-100">{note.title}</span>
                  <span className="text-[10px] text-slate-400 dark:text-slate-500">{note.originalLabel || note.name}</span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">{note.body}</p>
                <p className="mt-1.5 text-[11px] font-semibold text-[#3C58D8] dark:text-[#9BADFF]">可以这样做：{note.action}</p>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="mt-3 rounded-xl bg-slate-50/80 px-3 py-2.5 text-xs text-slate-600 dark:bg-slate-800/40 dark:text-slate-300">
        <span className="font-semibold text-slate-700 dark:text-slate-200">十二长生</span>
        <span className="font-semibold text-slate-700 dark:text-slate-200">：</span>
        <span> {analysis.dayMasterStages.join(' · ')}</span>
        <span className="ml-1 text-slate-400 dark:text-slate-500">（年 · 月 · 日 · 时）</span>
        <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
          <span>神煞</span><span>：{shenShaNames || '未命中常用神煞'}</span>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
          <span className="mr-1 font-semibold text-slate-600 dark:text-slate-300">刑冲合害</span>
          {relations.length > 0 ? (
            relations.slice(0, 5).map((r, idx) => (
              <span
                key={`${r.type}-${idx}`}
                className="rounded-md bg-white/80 px-1.5 py-0.5 text-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                {r.text}
              </span>
            ))
          ) : (
            <span>原局四柱之间无明显刑冲合害</span>
          )}
          {relations.length > 5 ? <span>等 {relations.length} 项</span> : null}
        </div>
      </div>

      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors',
          'border-slate-200/80 bg-white/70 text-slate-600 hover:text-[#5D7CFA]',
          'dark:border-white/10 dark:bg-slate-800/70 dark:text-slate-300 dark:hover:text-[#9BADFF]'
        )}
      >
        {open ? '收起判定明细' : '查看判定明细'}
        {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
      </button>

      {open ? (
        <div className="mt-4 space-y-4">
          <section>
            <h4 className="text-sm font-bold text-slate-800 dark:text-slate-100">刑冲合害</h4>
            {relations.length > 0 ? (
              <ul className="mt-2 flex flex-wrap gap-2">
                {relations.map((r, idx) => (
                  <li
                    key={`${r.type}-${idx}`}
                    className="inline-flex min-h-8 items-center rounded-lg bg-slate-100/90 px-2.5 text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  >
                    <span className="font-semibold">{r.text}</span>
                    <span className="ml-1.5 text-[11px] text-slate-400 dark:text-slate-400">
                      {r.positionGroups.join('、')} · {RELATION_SCOPE_LABEL[r.scope] || r.scope}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">原局四柱之间无明显刑冲合害</p>
            )}
          </section>

          <section>
            <h4 className="text-sm font-bold text-slate-800 dark:text-slate-100">神煞</h4>
            {analysis.shenSha.length > 0 ? (
              <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                {analysis.shenSha.map((s) => (
                  <li
                    key={s.name}
                    className="rounded-xl border border-white/60 bg-white/70 px-3 py-2 dark:border-white/10 dark:bg-slate-900/50"
                  >
                    <div className="flex items-center gap-1 text-xs font-bold text-slate-800 dark:text-slate-100">
                      <Sparkles className="h-3 w-3 text-[#5D7CFA]" aria-hidden />
                      {s.name}
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      落位：{s.positions.join('、')}
                      {s.branches.length ? `（${s.branches.join('、')}）` : ''}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">未命中常用神煞</p>
            )}
          </section>
        </div>
      ) : null}
    </GlassCard>
  );
}

function SummaryTile({
  label,
  value,
  detail,
}: {
  label: string;
  value: string;
  detail: string;
}) {
  return (
    <div className="rounded-xl border border-white/60 bg-white/70 px-3 py-2.5 dark:border-white/10 dark:bg-slate-900/50">
      <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">{label}</div>
      <div className="mt-1 break-words text-base font-bold leading-snug text-slate-900 dark:text-slate-100">
        {value}
      </div>
      <div className="mt-0.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">{detail}</div>
    </div>
  );
}
