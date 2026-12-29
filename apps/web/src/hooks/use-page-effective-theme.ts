'use client';

import { useEffect, useState } from 'react';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { useZiweiThemeStore } from '@/stores/ziwei-theme-store';
import { useAstrologyNightThemeStore } from '@/stores/astrology-night-theme-store';
import { useSettingsStore } from '@/stores/settings-store';
import { resolveZiweiTheme } from '@/lib/utils/ziwei-theme';
import { resolveAstrologyNightTheme } from '@/lib/utils/astrology-night-theme';

export type PageEffectiveTheme = 'day' | 'night' | null;

function readLocationSnapshot(): { pathname: string; tab: string | null } {
  if (typeof window === 'undefined') return { pathname: '', tab: null };
  return {
    pathname: window.location.pathname,
    tab: new URLSearchParams(window.location.search).get('tab'),
  };
}

/**
 * 页面有效主题（供外层框架 chrome 判断是否跟随当前页面入夜/转亮）。
 * - 仅在命理工作区且当前激活学科为紫微结果步时返回紫微解析出的 'day' | 'night'。
 * - 星座结果步（或仪式 loading 出错态）按星座契约解析：全局暗恒夜幕；全局亮时手动偏好优先。
 * - 其他情况一律返回 null：外层框架跟随全局主题（切到八字/奇门、回表单、离开命理页立即恢复）。
 * - 直接读 window.location（监听 popstate 与 pushState/replaceState），不用 usePathname/useSearchParams：
 *   既不触发 next build 的 Suspense 要求，也不依赖调用方测试里 next/navigation 的 mock 项。
 */
export function usePageEffectiveTheme(): PageEffectiveTheme {
  const storeModule = useDestinyWorkspaceStore((s) => s.activeModule);
  const ziweiStep = useDestinyWorkspaceStore((s) => s.ziwei.step);
  const astrologyStep = useDestinyWorkspaceStore((s) => s.astrology.step);
  const astrologyEntryView = useDestinyWorkspaceStore((s) => s.astrology.entryView);
  const astrologyError = useDestinyWorkspaceStore((s) => s.astrology.error);
  const ziweiPref = useZiweiThemeStore((s) => s.pref);
  const astrologyPref = useAstrologyNightThemeStore((s) => s.pref);
  const resolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const [loc, setLoc] = useState(readLocationSnapshot);

  useEffect(() => {
    let mounted = true;
    const applySnapshot = () => {
      if (!mounted) return;
      const next = readLocationSnapshot();
      setLoc((prev) => (prev.pathname === next.pathname && prev.tab === next.tab ? prev : next));
    };
    // Next.js 的 HistoryUpdater 在 useInsertionEffect 内调用 pushState/replaceState；
    // 推迟到微任务再 setState，避免在插入阶段调度更新（同时合并同一轮的多次 history 调用）。
    let scheduled = false;
    const scheduleSync = () => {
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        applySnapshot();
      });
    };
    applySnapshot();
    const origPush = window.history.pushState;
    const origReplace = window.history.replaceState;
    window.history.pushState = function (...args) {
      const r = origPush.apply(this, args);
      scheduleSync();
      return r;
    };
    window.history.replaceState = function (...args) {
      const r = origReplace.apply(this, args);
      scheduleSync();
      return r;
    };
    window.addEventListener('popstate', scheduleSync);
    return () => {
      mounted = false;
      window.history.pushState = origPush;
      window.history.replaceState = origReplace;
      window.removeEventListener('popstate', scheduleSync);
    };
  }, []);

  const onDestiny = loc.pathname === '/destiny' || loc.pathname.startsWith('/destiny/');
  const effectiveModule = storeModule || loc.tab;
  if (!onDestiny) return null;
  if (effectiveModule === 'ziwei' && ziweiStep === 'result') {
    return resolveZiweiTheme(ziweiPref, resolvedTheme);
  }
  const astrologyNightScene =
    astrologyStep === 'result' || (astrologyEntryView === 'loading' && Boolean(astrologyError));
  if (effectiveModule === 'astrology' && astrologyNightScene) {
    return resolveAstrologyNightTheme(astrologyPref, resolvedTheme);
  }
  return null;
}

/**
 * 外层框架 chrome 统一入夜布尔：紫微与星座结果态共用同一判定入口，
 * 消除各导航/壳组件各自拼接 astrologyNightScene 导致的漂移。
 */
export function useDestinyChromeNight(): boolean {
  return usePageEffectiveTheme() === 'night';
}
