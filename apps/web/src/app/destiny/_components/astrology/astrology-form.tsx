'use client';

/**
 * astrology-form.tsx —— 星座单屏出生资料表单（ADR-0095 批次 2：两步合并为单屏）
 *
 * 职责：
 * - 一屏展示出生日期（含昵称、太阳星座预览、关注主题）与出生时间/城市全部字段，无 formStep 跳步；
 * - 唯一主按钮「绘制我的星盘」统一触发日期 + 时间精度 + 城市校验，失败按首错顺序滚动并聚焦；
 * - 右侧（移动端为上方紧凑条）示例星盘预览随已填日期滑动太阳位置（其余星体为示例状态）；
 * - 移动端主按钮吸底避开全局底部导航并适配安全区，桌面为正常流内 CTA（避免被玻璃壳 backdrop-filter 劫持）。
 */

import { useEffect, useMemo, useRef } from 'react';
import { ChevronLeft, Grid3x3, Sparkles, SunMoon, Waypoints } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { SAMPLE_CHART_ACCURATE } from '@/lib/astrology/sample-chart';
import { astrologySession } from '@/lib/astrology/chart-request';
import { approximateSunLongitude, approximateSunSign } from '@/lib/astrology/solar-longitude';
import { DestinyPageScaffold } from '../layout/destiny-page-scaffold';
import { AstrologyChartWheel, ZODIAC_CN } from './astrology-chart-wheel';
import { AstrologyCtaButton } from './astrology-cta-button';
import { AstrologyWheel } from './astrology-wheel';
import { AstrologyStarfield } from './astrology-starfield';
import { AstrologyBirthDateSection, AstrologyTimeCitySection } from './astrology-form-sections';
import { isValidBirthDate } from '@repo/destiny-engine/astrology/form-profile';
import { validateAstrologyStep1, validateAstrologyStep2 } from './astrology-mappers';
import type { AstrologyFormData } from '../astrology-types';

const DELIVERABLES = [
  { icon: SunMoon, title: '大三要素解读', text: '太阳、月亮与上升的性格底色' },
  { icon: Grid3x3, title: '十二宫位', text: '人生各领域的位置分布' },
  { icon: Waypoints, title: '相位关系', text: '星体之间的互动模式' },
] as const;

/** 校验失败时按首错优先级滚动并聚焦对应控件（date → birthTime → approximateSlot → location） */
function focusFirstAstrologyError(
  errors: Partial<Record<keyof AstrologyFormData, string>>,
  root: HTMLElement
): void {
  const selectors: Array<{ key: keyof AstrologyFormData; selector: string }> = [
    { key: 'birthDate', selector: '#astrology-birth-year' },
    { key: 'birthTime', selector: '#astrology-birth-hour' },
    { key: 'approximateSlot', selector: '[role="radiogroup"][aria-label="大约时段"] [role="radio"][aria-checked="true"], [role="radiogroup"][aria-label="大约时段"] [role="radio"]' },
    { key: 'location', selector: '#astrology-city-input' },
  ];
  for (const item of selectors) {
    if (errors[item.key]) {
      const target = root.querySelector<HTMLElement>(item.selector);
      if (target) {
        target.scrollIntoView({ block: 'center', behavior: 'auto' });
        target.focus();
      }
      return;
    }
  }
}

export function AstrologyForm() {
  const { formData, fieldErrors, blockingLoading, setWorkspaceState } =
    useDestinyWorkspaceStore(
      useShallow((s) => ({
        formData: s.astrology.formData,
        fieldErrors: s.astrology.fieldErrors,
        blockingLoading: s.astrology.blockingLoading,
        setWorkspaceState: s.setWorkspaceState,
      }))
    );
  const rootRef = useRef<HTMLDivElement>(null);
  const pendingFocusRef = useRef<symbol | null>(null);

  useEffect(() => {
    if (pendingFocusRef.current === null) return;
    pendingFocusRef.current = null;
    const container = rootRef.current;
    if (container) focusFirstAstrologyError(fieldErrors, container);
  }, [fieldErrors]);

  /** 预览盘：真实计算域冻结示例盘（sample-chart.ts）；日期合法后太阳节点经 planetOverrides 滑向真实星座 */
  const sampleFacts = SAMPLE_CHART_ACCURATE;
  const dateReady = isValidBirthDate(formData.birthDate);
  const sunOverride = useMemo(
    () => (dateReady ? { sun: approximateSunLongitude(formData.birthDate as { year: number; month: number; day: number }) } : undefined),
    [dateReady, formData.birthDate]
  );
  const sunSignName = formData.birthDate
    ? (dateReady ? ZODIAC_CN[approximateSunSign(formData.birthDate)] : null)
    : null;

  /** 修改字段时同步清除该字段的内联错误（修正后红色平滑过渡回平台蓝） */
  const patch = (p: Partial<AstrologyFormData>) => {
    setWorkspaceState('astrology', (cur) => {
      const nextErrors = { ...cur.fieldErrors };
      for (const k of Object.keys(p) as Array<keyof AstrologyFormData>) {
        delete nextErrors[k];
      }
      const touchesTime =
        'birthDate' in p || 'birthTime' in p || 'location' in p || 'timePrecision' in p;
      const nextForm: AstrologyFormData = { ...cur.formData, ...p };
      if (touchesTime && !('localTimeDisambiguation' in p)) {
        nextForm.localTimeDisambiguation = null;
      }
      return { formData: nextForm, fieldErrors: nextErrors };
    });
  };

  /** 单屏唯一提交：合并日期与时间/城市校验，通过后进入真实排盘与仪式链路 */
  const submit = () => {
    const errors: Partial<Record<string, string>> = {
      ...validateAstrologyStep1(formData),
      ...validateAstrologyStep2(formData),
    };
    if (Object.keys(errors).length > 0) {
      pendingFocusRef.current = Symbol('focus-first-error');
      setWorkspaceState('astrology', {
        fieldErrors: errors as Partial<Record<keyof AstrologyFormData, string>>,
        step: 'form',
      });
      return;
    }
    void astrologySession.submit(formData).catch(() => {});
  };

  const backToHome = () => {
    astrologySession.abort('返回首页');
    setWorkspaceState('astrology', { entryView: 'home' });
  };

  return (
    <DestinyPageScaffold withNavOffset tone="cosmos">
      <AstrologyStarfield />

      <div ref={rootRef} className="relative z-10 h-full min-h-0 overflow-y-auto form-scrollbar">
        <div className="mx-auto flex min-h-full w-full max-w-6xl flex-col px-5 pt-4 pb-[calc(7.5rem+env(safe-area-inset-bottom))] sm:px-8 sm:pt-6 lg:pb-10">
          {/* 顶部：返回链 + 本地免费标注 */}
          <header className="flex items-center justify-between">
            <button
              type="button"
              onClick={backToHome}
              className="-ml-2 flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm font-medium text-slate-500 transition-colors hover:text-indigo-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5D7CFA] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent dark:text-night-muted dark:hover:text-indigo-200"
            >
              <ChevronLeft className="h-4 w-4" strokeWidth={2} />
              星座寰宇
            </button>
            <span className="rounded-full border border-indigo-200/80 bg-white/80 px-3 py-1 text-xs font-semibold text-indigo-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-indigo-200">
              本地免费排盘
            </span>
          </header>

          <div className="mt-4 grid flex-1 items-start gap-8 sm:mt-6 xl:grid-cols-[1.15fr_0.85fr] xl:gap-10">
            {/* 单屏表单卡：左列出生日期，右列出生时间与城市 */}
            <section className="min-w-0 rounded-[28px] border border-white/60 bg-white/85 p-5 shadow-[0_24px_64px_-24px_rgba(30,41,82,0.25)] dark:border-white/10 dark:bg-[#0D1226]/[0.92] sm:p-7">
              <h1 className="font-heading text-2xl font-bold tracking-tight text-slate-900 dark:text-white sm:text-[1.7rem]">
                填写出生资料
              </h1>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-night-muted">
                输入公历生日、出生时间与城市，本地排出你的本命星盘
              </p>

              <div className="mt-6 grid items-start gap-7 lg:grid-cols-2">
                <div>
                  <h2 className="mb-4 text-xs font-semibold uppercase tracking-wide text-day-muted dark:text-night-muted">
                    你的出生日期
                  </h2>
                  <AstrologyBirthDateSection formData={formData} fieldErrors={fieldErrors} disabled={blockingLoading} onPatch={patch} />
                </div>
                <div>
                  <h2 className="mb-4 text-xs font-semibold uppercase tracking-wide text-day-muted dark:text-night-muted">
                    出生时间与城市
                  </h2>
                  <AstrologyTimeCitySection formData={formData} fieldErrors={fieldErrors} disabled={blockingLoading} onPatch={patch} />
                </div>
              </div>
            </section>

            {/* 视觉区：移动端在上（紧凑横条），桌面右列 sticky 持续展示 */}
            <aside className="order-first xl:order-last xl:self-start xl:sticky xl:top-6">
              <div className="flex items-center gap-4 rounded-2xl border border-white/60 bg-white/60 px-4 py-3 dark:border-white/10 dark:bg-white/[0.04] xl:hidden">
                <div className="w-20 shrink-0 rounded-full bg-white/85 p-1 ring-1 ring-indigo-200/60 dark:bg-white/[0.07] dark:ring-indigo-300/20">
                  <AstrologyChartWheel facts={sampleFacts} planetOverrides={sunOverride} />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
                    {sunSignName ? `太阳在${sunSignName} · 预览示例盘` : '示例星盘预览'}
                  </p>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500 dark:text-night-muted">
                    {sunSignName ? '其余星体为示例状态' : '填完日期后太阳将滑向你的星座'}
                  </p>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-indigo-500 dark:text-indigo-300">
                    你将获得：大三要素解读 · 十二宫位 · 相位关系
                  </p>
                </div>
              </div>

              <div className="hidden xl:block">
                <div className="relative mx-auto w-full max-w-[22rem]">
                  <div aria-hidden className="absolute inset-[6%] rounded-full bg-indigo-400/10 blur-2xl dark:bg-indigo-500/15" />
                  <AstrologyWheel
                    facts={sampleFacts}
                    planetOverrides={sunOverride}
                    className="relative"
                  />
                </div>
                <p className="relative z-10 mt-3 text-center text-xs leading-relaxed text-slate-500 dark:text-night-muted">
                  {sunSignName ? (
                    <>
                      太阳已滑入<span className="font-semibold text-indigo-500 dark:text-indigo-300">{sunSignName}</span>
                      {' · 其余星体为示例状态'}
                    </>
                  ) : (
                    '示例星盘 · 填完阳历日期后，太阳将滑向你的星座'
                  )}
                </p>

                <div className="mt-5 rounded-2xl border border-slate-200/80 bg-white/70 p-5 shadow-sm dark:border-white/10 dark:bg-[#0B1026]/75">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-bold tracking-wider text-slate-700 dark:text-slate-200">你将获得的星盘报告</p>
                    <span className="rounded-full border border-indigo-200/80 bg-indigo-50/80 px-2 py-0.5 text-[10px] font-semibold text-indigo-600 dark:border-indigo-400/20 dark:bg-indigo-400/10 dark:text-indigo-300">
                      本地即时生成
                    </span>
                  </div>
                  <ul className="mt-3.5 space-y-3">
                    {DELIVERABLES.map((d) => (
                      <li key={d.title} className="flex items-center gap-3">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-indigo-100/90 bg-white/80 text-indigo-500 shadow-sm dark:border-indigo-300/15 dark:bg-white/5 dark:text-indigo-300">
                          <d.icon className="h-4 w-4" strokeWidth={1.9} />
                        </span>
                        <span>
                          <span className="block text-sm font-bold text-slate-800 dark:text-slate-100">{d.title}</span>
                          <span className="mt-0.5 block text-xs text-slate-500 dark:text-night-muted">{d.text}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </aside>
          </div>

          {/* 主操作位：移动端 fixed 抬升避开全局底部导航；lg 起恢复流内右对齐，避免玻璃壳劫持 fixed */}
          <div className="fixed inset-x-0 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-20 px-5 pb-2 pt-2 sm:px-8 lg:static lg:mt-6 lg:px-0 lg:pb-2">
            <div data-testid="astrology-submit-bar" className="flex max-w-md items-center gap-3 rounded-2xl border border-slate-200/80 bg-white/95 p-3 shadow-[0_-8px_32px_-8px_rgba(15,23,42,0.12)] lg:ml-auto lg:max-w-lg dark:border-white/10 dark:bg-[#0B1024]/95">
              {formData.timePrecision === 'unknown' && (
                <span className="shrink-0 text-xs text-day-muted dark:text-night-faint">
                  将生成无宫位本命盘
                </span>
              )}
              <AstrologyCtaButton
                size="lg"
                onClick={submit}
                disabled={blockingLoading}
                className="group h-12 min-h-12 flex-1 hover:shadow-[0_16px_40px_-8px_rgba(109,93,246,0.6)] focus-visible:ring-offset-2 dark:focus-visible:ring-offset-0"
              >
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-white/30 to-transparent motion-reduce:hidden"
                  style={{ animation: 'acw-cta-shine 3.8s ease-in-out 0.6s infinite' }}
                />
                <Sparkles className="h-[18px] w-[18px]" strokeWidth={2} />
                绘制我的星盘
              </AstrologyCtaButton>
            </div>
          </div>
        </div>
      </div>
    </DestinyPageScaffold>
  );
}
