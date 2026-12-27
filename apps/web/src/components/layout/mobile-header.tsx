'use client';

import React from 'react';
import { Sparkles } from 'lucide-react';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { useAstrologyNightResolved } from '@/stores/astrology-night-theme-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useZiweiThemeStore } from '@/stores/ziwei-theme-store';
import { resolveZiweiTheme } from '@/lib/utils/ziwei-theme';
import { cn } from '@/lib/utils';

interface MobileHeaderProps {
  pathname: string;
}

const PAGE_TITLES: Record<string, string> = {
  '/destiny': '命理工作区',
  '/history': '命理档案',
  '/profile': '个人中心',
  '/admin/users': '系统用户管理',
};

function getPageTitle(pathname: string) {
  const found = Object.keys(PAGE_TITLES).find((key) => pathname === key || pathname.startsWith(`${key}/`));
  return found ? PAGE_TITLES[found] : '命理工作台';
}

export function MobileHeader({ pathname }: MobileHeaderProps) {
  // 紫微结果态:顶栏随场景入夜(移动端唯一的全局 chrome,全宽白带会直接切断沉浸)
  // 须尊重解析后的昼/夜——白昼态结果页是亮玻璃,chrome 不能入夜(与桌面左栏同一判据)
  const ziweiNightInStore = useDestinyWorkspaceStore(
    (s) => s.activeModule === 'ziwei' && s.ziwei.step === 'result'
  );
  const ziweiThemePref = useZiweiThemeStore((s) => s.pref);
  const systemResolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const ziweiNight = ziweiNightInStore && resolveZiweiTheme(ziweiThemePref, systemResolvedTheme) === 'night';
  // 星座寰宇「夜幕观星」同理，但须尊重解析后的昼/夜——白昼态结果页是亮玻璃，chrome 不能入夜
  const astrologyNightScene = useDestinyWorkspaceStore(
    (s) =>
      s.activeModule === 'astrology' &&
      (s.astrology.step === 'result' ||
        (s.astrology.entryView === 'loading' && Boolean(s.astrology.error)))
  );
  const astrologyNightResolved = useAstrologyNightResolved();
  const astrologyNight = astrologyNightScene && astrologyNightResolved === 'night';
  const night = pathname.startsWith('/destiny') && (ziweiNight || astrologyNight);

  return (
    <header
      className={cn(
        'fixed inset-x-0 top-0 z-40 border-b px-4 pb-3 pt-[calc(env(safe-area-inset-top)+0.75rem)] backdrop-blur-xl',
        'transition-[background-color,border-color] duration-500',
        night
          ? 'border-[#E7C873]/15 bg-[#0C1128]/85'
          : 'border-slate-200/80 bg-white/[0.92] dark:border-slate-800/70 dark:bg-[#111218]/[0.92]'
      )}
    >
      <div className="flex items-center gap-3">
        <div
          className={cn(
            'flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-tr text-white shadow-lg transition-all duration-500',
            night
              ? 'from-[#8B5CF6] to-[#6D28D9] shadow-violet-500/30'
              : 'from-[#5D7CFA] to-[#8794FF] shadow-indigo-500/20'
          )}
        >
          <Sparkles className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <p
            className={cn(
              'text-sm font-semibold transition-colors duration-500',
              night ? 'font-song text-[#EDE7DA]' : 'text-slate-900 dark:text-white'
            )}
          >
            {getPageTitle(pathname)}
          </p>
          <p
            className={cn(
              'text-xs transition-colors duration-500',
              night ? 'text-[#8B87A0]' : 'text-slate-500 dark:text-slate-400'
            )}
          >
            命理工作台
          </p>
        </div>
      </div>

      {/* 夜态时向下延伸 8px 夜色,盖住 main 顶部留白(root 浅底)与固定顶栏之间约 7px 的浅色接缝 */}
      {night && <span className="absolute inset-x-0 -bottom-2 h-2 bg-[#0C1128]/85" aria-hidden />}
    </header>
  );
}
