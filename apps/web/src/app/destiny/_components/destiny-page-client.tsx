'use client';

import React from 'react';
import { useEffect, useRef, useState } from 'react';
import { BaziWorkspace } from './bazi-workspace';
import { ZiweiWorkspace } from './ziwei-workspace';
import { QimenWorkspace } from './qimen-workspace';
import { AstrologyWorkspace } from './astrology-workspace';
import { QimenLoadingAnimation } from './qimen-loading-animation';
import type { DestinyModuleKey } from './layout/left-nav';
import { DestinyDesktopNav } from './layout/destiny-desktop-nav';
import { DestinyNavProvider, useDestinyNav } from './layout/destiny-nav-context';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useZiweiThemeStore } from '@/stores/ziwei-theme-store';
import { resolveZiweiTheme } from '@/lib/utils/ziwei-theme';
import { useAstrologyNightResolved } from '@/stores/astrology-night-theme-store';
import { cn } from '@/lib/utils';
import { useBreakpoint } from '@/hooks/use-breakpoint';

export function DestinyPageClient({ initialTab }: { initialTab?: string }) {
  const [activeModule, setActiveModule] = useState<DestinyModuleKey>(() => {
    // 合盘档案从历史进入：tab=bazi-compatibility 时落到八字工作区
    if (initialTab === 'bazi-compatibility') return 'bazi';
    if (
      initialTab === 'bazi' ||
      initialTab === 'ziwei' ||
      initialTab === 'qimen' ||
      initialTab === 'astrology'
    )
      return initialTab;
    return 'bazi';
  });
  // 同步激活模块到全局 store,供命理域外的全局 chrome(移动端顶栏/底栏)感知场景
  const setActiveModuleInStore = useDestinyWorkspaceStore((s) => s.setActiveModule);
  useEffect(() => {
    setActiveModuleInStore(activeModule);
    return () => setActiveModuleInStore(null);
  }, [activeModule, setActiveModuleInStore]);
  // 模型切换只在填表步骤显示，结果页不显示；八字合盘层是覆盖式全屏视图，同样隐藏
  const isFormStep = useDestinyWorkspaceStore(
    (s) => s[activeModule].step === 'form' && !s[activeModule].compatActive
  );
  // 紫微结果态:仅夜幕主题时移动端分段控件入夜;白昼与八字/奇门一致
  const ziweiInResult = useDestinyWorkspaceStore((s) => s.ziwei.step === 'result');
  const ziweiThemePref = useZiweiThemeStore((s) => s.pref);
  const systemResolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const ziweiTheme = resolveZiweiTheme(ziweiThemePref, systemResolvedTheme);
  const isZiweiNight = activeModule === 'ziwei' && ziweiInResult && ziweiTheme === 'night';
  // 星座寰宇「夜幕观星」同理：结果页与失败恢复卡入夜时，分段控件同步入夜保持可读
  const astrologyNightScene = useDestinyWorkspaceStore(
    (s) =>
      s.astrology.step === 'result' ||
      (s.astrology.entryView === 'loading' && Boolean(s.astrology.error))
  );
  const astrologyNightResolved = useAstrologyNightResolved();
  const isAstrologyNight =
    activeModule === 'astrology' &&
    astrologyNightScene &&
    astrologyNightResolved === 'night';
  const isResultNight = isZiweiNight || isAstrologyNight;
  const [qimenLoading, setQimenLoading] = useState(false);
  const [baziLoading, setBaziLoading] = useState(false);
  const [ziweiLoading, setZiweiLoading] = useState(false);

  const scrollByModuleRef = useRef<Partial<Record<DestinyModuleKey, number>>>({});
  const lastActiveModuleRef = useRef<DestinyModuleKey>(activeModule);
  const breakpoint = useBreakpoint();
  const isCompactLayout = breakpoint !== 'desktop';

  // 滚动位置管理
  useEffect(() => {
    const onScroll = () => {
      scrollByModuleRef.current[activeModule] = window.scrollY;
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [activeModule]);

  useEffect(() => {
    const prev = lastActiveModuleRef.current;
    if (prev === activeModule) return;

    scrollByModuleRef.current[prev] = window.scrollY;

    const nextY = scrollByModuleRef.current[activeModule] ?? 0;
    window.requestAnimationFrame(() => {
      window.scrollTo({ top: nextY, behavior: 'auto' });
    });

    lastActiveModuleRef.current = activeModule;
  }, [activeModule]);


  // 所有工作区始终挂载，仅通过 CSS 显隐切换，确保后台请求不中断
  const workspaceElements = (
    <>
      <div className={cn('h-full w-full', activeModule !== 'bazi' && 'hidden')}>
        <BaziWorkspace
          isActive={activeModule === 'bazi'}
          activeModule={activeModule}
          onModuleChange={setActiveModule}
          onLoadingChange={setBaziLoading}
        />
      </div>
      <div className={cn('h-full w-full', activeModule !== 'ziwei' && 'hidden')}>
        <ZiweiWorkspace isActive={activeModule === 'ziwei'} onLoadingChange={setZiweiLoading} />
      </div>
      <div className={cn('h-full w-full', activeModule !== 'qimen' && 'hidden')}>
        <QimenWorkspace isActive={activeModule === 'qimen'} onLoadingChange={setQimenLoading} />
      </div>
      <div className={cn('h-full w-full', activeModule !== 'astrology' && 'hidden')}>
        <AstrologyWorkspace isActive={activeModule === 'astrology'} />
      </div>
    </>
  );

  if (isCompactLayout) {
    const mobileTabs = [
      { key: 'bazi' as const, label: '八字' },
      { key: 'ziwei' as const, label: '紫微' },
      { key: 'qimen' as const, label: '奇门' },
      { key: 'astrology' as const, label: '星座' },
    ];

    return (
      <div
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-transparent"
        style={{ minHeight: '100dvh' }}
      >
        {/* 移动端分段控件(紫微/星座结果态入夜) */}
        <div
          className={cn(
            'sticky top-0 z-20 border-b px-4 py-3 backdrop-blur-2xl backdrop-saturate-150 transition-[background-color,border-color] duration-500',
            isResultNight
              ? 'border-[#E7C873]/15 bg-[#0C1128]/85'
              : 'border-white/50 bg-white/75 dark:border-white/10 dark:bg-slate-900/75'
          )}
        >
          <div
            className={cn(
              'rounded-[999px] p-1 transition-colors duration-500',
              isResultNight ? 'bg-white/5' : 'bg-slate-100/80 dark:bg-slate-800/80'
            )}
          >
            <div className="grid grid-cols-4 gap-1">
              {mobileTabs.map((tab) => {
                const active = activeModule === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setActiveModule(tab.key)}
                    className={cn(
                      'rounded-[999px] px-4 py-2 text-sm font-semibold transition-all duration-200',
                      active
                        ? isResultNight
                          ? 'bg-[#A78BFA]/15 text-[#C4B5FD] shadow-[0_0_16px_rgba(139,92,246,0.25)]'
                          : 'bg-white text-[#5D7CFA] shadow-sm dark:bg-slate-700 dark:text-[#9BADFF]'
                        : isResultNight
                          ? 'text-[#8B87A0] hover:text-[#C9C4D8]'
                          : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                    )}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>
          {/* 模型切换已移入各术数表单标题行右侧（移动端），此处不再单独占顶栏一行 */}
        </div>

        <div className="relative min-h-0 flex-1 overflow-hidden">
          {workspaceElements}

          {activeModule === 'qimen' && qimenLoading ? (
            <div
              className="fixed inset-x-0 z-10 overflow-hidden bg-white/70 backdrop-blur-[10px] backdrop-saturate-150 dark:bg-slate-950/70"
              style={{
                top: 'calc(env(safe-area-inset-top) + 4.5rem)',
                bottom: 'calc(env(safe-area-inset-bottom) + 5.5rem)',
              }}
            >
              <div className="h-full w-full">
                <QimenLoadingAnimation
                  variant="inline"
                  intensity="low"
                  subMessage="按九宫、八门与九星节奏推进推演"
                />
              </div>
            </div>
          ) : null}
        </div>

      </div>
    );
  }

  const isLoading =
    activeModule === 'bazi'
      ? baziLoading
      : activeModule === 'ziwei'
        ? ziweiLoading
        : activeModule === 'qimen'
          ? qimenLoading
          : false;

  return (
    <DestinyNavProvider>
      <DestinyDesktopLayout
        activeModule={activeModule}
        onModuleChange={setActiveModule}
        isLoading={isLoading}
        qimenLoading={qimenLoading}
        workspaceElements={workspaceElements}
        isFormStep={isFormStep}
      />
    </DestinyNavProvider>
  );
}

function DestinyDesktopLayout({
  activeModule,
  onModuleChange,
  isLoading,
  qimenLoading,
  workspaceElements,
  isFormStep,
}: {
  activeModule: DestinyModuleKey;
  onModuleChange: (key: DestinyModuleKey) => void;
  isLoading: boolean;
  qimenLoading: boolean;
  workspaceElements: React.ReactNode;
  isFormStep: boolean;
}) {
  const { navOffsetPx } = useDestinyNav();

  return (
    <div
      className="relative h-full flex-1 overflow-hidden"
      style={{ ['--destiny-nav-offset' as string]: `${navOffsetPx}px` }}
    >
      <DestinyDesktopNav
        activeModule={activeModule}
        onModuleChange={onModuleChange}
        disabled={isLoading}
      />

      <div className="h-full w-full">
        {workspaceElements}

        {activeModule === 'qimen' && qimenLoading && (
          <div className="absolute inset-0 z-[35] overflow-hidden">
            <div className="relative h-full w-full bg-white/10 backdrop-blur-[14px] backdrop-saturate-150 dark:bg-slate-950/20">
              <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_18%_20%,rgba(255,255,255,0.2),transparent_30%),radial-gradient(circle_at_82%_18%,rgba(133,167,255,0.12),transparent_34%),linear-gradient(90deg,rgba(255,255,255,0.12)_0%,rgba(255,255,255,0.06)_20%,rgba(255,255,255,0.02)_32%,rgba(255,255,255,0)_46%)]" />
              <div className="pointer-events-none absolute inset-y-0 left-[var(--destiny-nav-offset,304px)] hidden w-20 -translate-x-4 bg-gradient-to-r from-white/10 via-white/[0.04] to-transparent blur-2xl lg:block" />
              <div className="relative h-full w-full transition-[padding-left] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] lg:pl-[var(--destiny-nav-offset,304px)]">
                <QimenLoadingAnimation />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
