'use client';

import React from 'react';
import { APP_CONFIGS } from './apps-modal';
import { SidebarAppLogoMark } from './sidebar-app-logo';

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
  return (
    <header className="fixed inset-x-0 top-0 z-40 border-b border-slate-200/80 bg-white/[0.92] px-4 pb-3 pt-[calc(env(safe-area-inset-top)+0.75rem)] backdrop-blur-xl dark:border-slate-800/70 dark:bg-[#111218]/[0.92]">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-[14px] border border-slate-900/[0.07] bg-[linear-gradient(150deg,#ffffff_0%,#eef4fc_100%)] text-[#1e293b] shadow-[0_8px_18px_-10px_rgba(30,58,138,0.22),inset_0_1px_1.5px_rgba(255,255,255,0.96)] dark:border-white/[0.14] dark:bg-[linear-gradient(150deg,#1d2740_0%,#111827_100%)] dark:text-[#f8fafc]">
          <SidebarAppLogoMark className="h-5 w-5" accentColor="#4a72f5" />
        </div>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-900 dark:text-white">
            {getPageTitle(pathname)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">AI 聚合工作台</p>
        </div>
      </div>
    </header>
  );
}
