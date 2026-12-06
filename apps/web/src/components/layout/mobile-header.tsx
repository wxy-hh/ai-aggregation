'use client';

import React from 'react';
import { APP_CONFIGS } from './apps-modal';
import { SidebarAppLogoMark } from './sidebar-app-logo';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { useAstrologyNightResolved } from '@/stores/astrology-night-theme-store';
import { cn } from '@/lib/utils';

interface MobileHeaderProps {
  pathname: string;
}

const PAGE_TITLES: Record<string, string> = {
  '/home': '首页',
  '/history': '历史记录',
  '/profile': '个人中心',
  '/admin/users': '系统用户管理',
};

function getPageTitle(pathname: string) {
  const matchedApp = APP_CONFIGS.find((app) => pathname.startsWith(app.href));

  if (matchedApp) {
    return matchedApp.label;
  }

  return PAGE_TITLES[pathname] ?? 'AI Studio';
}

export function MobileHeader({ pathname }: MobileHeaderProps) {
  // 紫微结果态:顶栏随场景入夜(移动端唯一的全局 chrome,全宽白带会直接切断沉浸)
  const ziweiNightInStore = useDestinyWorkspaceStore(
    (s) => s.activeModule === 'ziwei' && s.ziwei.step === 'result'
  );
  // 星座寰宇「夜幕观星」同理，但须尊重解析后的昼/夜——白昼态结果页是亮玻璃，chrome 不能入夜
  const astrologyNightScene = useDestinyWorkspaceStore(
    (s) =>
      s.activeModule === 'astrology' &&
      (s.astrology.step === 'result' ||
        (s.astrology.entryView === 'loading' && Boolean(s.astrology.error)))
  );
  const astrologyNightResolved = useAstrologyNightResolved();
  const astrologyNight = astrologyNightScene && astrologyNightResolved === 'night';
  const night = pathname.startsWith('/destiny') && (ziweiNightInStore || astrologyNight);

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
            'flex h-10 w-10 items-center justify-center rounded-[14px] border transition-all duration-300',
            night
              ? 'border-[#E7C873]/25 bg-[#191d38] text-[#EDE7DA] shadow-violet-500/20'
              : 'border-slate-900/[0.07] bg-[linear-gradient(150deg,#ffffff_0%,#eef4fc_100%)] text-[#1e293b] shadow-[0_8px_18px_-10px_rgba(30,58,138,0.22),inset_0_1px_1.5px_rgba(255,255,255,0.96)] dark:border-white/[0.14] dark:bg-[linear-gradient(150deg,#1d2740_0%,#111827_100%)] dark:text-[#f8fafc]'
          )}
        >
          <SidebarAppLogoMark
            className="h-5 w-5"
            accentColor={night ? '#E7C873' : '#4a72f5'}
          />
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
            AI 聚合工作台
          </p>
        </div>
      </div>

      {/* 夜态时向下延伸 8px 夜色,盖住 main 顶部留白(root 浅底)与固定顶栏之间约 7px 的浅色接缝 */}
      {night && <span className="absolute inset-x-0 -bottom-2 h-2 bg-[#0C1128]/85" aria-hidden />}
    </header>
  );
}
