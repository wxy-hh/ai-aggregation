// 核心布局组件
'use client';

import React, { ReactNode, Suspense, useCallback, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { GlobalSidebar } from './global-sidebar';
import { MobileHeader } from './mobile-header';
import { MobileBottomNav } from './mobile-bottom-nav';
import { MobileAppDrawer } from './mobile-app-drawer';
import { useAuth } from '@/hooks/use-auth';
import { usePageEffectiveTheme } from '@/hooks/use-page-effective-theme';

interface AppLayoutProps {
  children: ReactNode;
}

const SIDEBAR_COLLAPSE_STORAGE_KEY = 'global:sidebar-collapsed';

function readSidebarCollapsed(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function AppLayout({ children }: AppLayoutProps) {
  const { status } = useAuth();
  const pathname = usePathname();
  const pageTheme = usePageEffectiveTheme();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  useEffect(() => {
    setSidebarCollapsed(readSidebarCollapsed());
  }, []);

  const handleToggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        if (next) {
          localStorage.setItem(SIDEBAR_COLLAPSE_STORAGE_KEY, '1');
        } else {
          localStorage.removeItem(SIDEBAR_COLLAPSE_STORAGE_KEY);
        }
      } catch {
        // 隐私模式忽略
      }
      return next;
    });
  }, []);

  // 认证引导未结束：先显示加载态，避免用过期身份渲染工作台
  if (status !== 'ready') {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-[#f8faff] dark:bg-[#0A0B10]">
        <div className="text-center">
          <div className="mx-auto h-10 w-10 animate-spin rounded-full border-4 border-[#d7e2f3] border-t-[#3c6df3]" />
          <p className="mt-4 text-sm text-slate-500">加载中...</p>
        </div>
      </div>
    );
  }

  const navWidth = sidebarCollapsed ? '84px' : '248px';

  return (
    <div
      className={pageTheme === 'night' ? 'flex min-h-screen flex-col bg-[#0C1128] transition-colors duration-500 lg:flex-row' : 'flex min-h-screen flex-col bg-[#F5F7FA] dark:bg-[#0A0B10] transition-colors duration-500 lg:flex-row'}
      style={{
        ['--app-global-nav-w' as string]: navWidth,
        // 移动端固定顶栏/底栏的让位尺寸：main 内边距与需确定视口高度的命理页面共用同一来源
        ['--app-mobile-chrome-top' as string]: 'calc(env(safe-area-inset-top) + 4.5rem)',
        ['--app-mobile-chrome-bottom' as string]: 'calc(env(safe-area-inset-bottom) + 5.5rem)',
      }}
    >
      {/* 桌面全局导航：悬浮层（fixed）不占文档流，页面底色/环境光延伸到它下方；
          页面内容由 main 的左侧内边距让位（DESIGN.md §8.5） */}
      <div className="fixed inset-y-0 left-0 z-50 hidden w-[var(--app-global-nav-w)] transition-[width] duration-250 ease-[cubic-bezier(0.32,0.72,0,1)] lg:block">
        <Suspense fallback={<div className="h-screen w-full" />}>
          <GlobalSidebar
            collapsed={sidebarCollapsed}
            onToggleCollapse={handleToggleSidebar}
          />
        </Suspense>
      </div>

      <div className="contents lg:hidden">
        <MobileHeader pathname={pathname} />
      </div>

      <main className="relative flex min-h-screen flex-1 overflow-x-hidden pt-[var(--app-mobile-chrome-top)] pb-[var(--app-mobile-chrome-bottom)] lg:h-screen lg:overflow-hidden lg:pt-0 lg:pb-0 lg:pl-[var(--app-global-nav-w)] lg:transition-[padding-left] lg:duration-250 lg:ease-[cubic-bezier(0.32,0.72,0,1)]">
        {children}
      </main>

      <div className="lg:hidden">
        <MobileBottomNav pathname={pathname} onMoreClick={() => setDrawerOpen(true)} />
        <MobileAppDrawer open={drawerOpen} onOpenChange={setDrawerOpen} />
      </div>
    </div>
  );
}
