'use client';

import React from 'react';
import Link from 'next/link';
import { Clock, Compass, MoreHorizontal, User } from 'lucide-react';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { useAstrologyNightResolved } from '@/stores/astrology-night-theme-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useZiweiThemeStore } from '@/stores/ziwei-theme-store';
import { resolveZiweiTheme } from '@/lib/utils/ziwei-theme';
import { cn } from '@/lib/utils';

interface MobileBottomNavProps {
  pathname: string;
  onMoreClick: () => void;
}

const PRIMARY_NAV_ITEMS = [
  { href: '/destiny', label: '命理', icon: Compass },
  { href: '/history', label: '档案', icon: Clock },
  { href: '/profile', label: '我的', icon: User },
];

function isActive(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function MobileBottomNav({ pathname, onMoreClick }: MobileBottomNavProps) {
  // 紫微结果态:底栏随场景入夜；须尊重解析后的昼/夜——白昼态结果页是亮玻璃,底栏不能入夜
  const ziweiNightInStore = useDestinyWorkspaceStore(
    (s) => s.activeModule === 'ziwei' && s.ziwei.step === 'result'
  );
  const ziweiThemePref = useZiweiThemeStore((s) => s.pref);
  const systemResolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const ziweiNight = ziweiNightInStore && resolveZiweiTheme(ziweiThemePref, systemResolvedTheme) === 'night';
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
    <nav
      aria-label="移动端底部导航"
      className={cn(
        'fixed inset-x-0 bottom-0 z-40 border-t px-2 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] pt-2 backdrop-blur-xl',
        'transition-[background-color,border-color] duration-500',
        night
          ? 'border-[#E7C873]/15 bg-[#0C1128]/90'
          : 'border-slate-200/80 bg-white/[0.94] dark:border-slate-800/70 dark:bg-[#111218]/[0.94]'
      )}
    >
      <div className="grid grid-cols-4 gap-1">
        {PRIMARY_NAV_ITEMS.map((item) => {
          const active = isActive(pathname, item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex min-h-16 flex-col items-center justify-center gap-1 rounded-2xl px-2 py-2 text-xs font-medium transition-colors',
                active
                  ? night
                    ? 'bg-[#A78BFA]/15 text-[#C4B5FD]'
                    : 'bg-[#EEF2FF] text-[#4E67E6] dark:bg-slate-800/90 dark:text-[#9BADFF]'
                  : night
                    ? 'text-[#8B87A0]'
                    : 'text-slate-500 dark:text-slate-400'
              )}
            >
              <item.icon className="h-5 w-5" />
              <span>{item.label}</span>
            </Link>
          );
        })}

        <button
          type="button"
          aria-label="更多"
          onClick={onMoreClick}
          className={cn(
            'flex min-h-16 flex-col items-center justify-center gap-1 rounded-2xl px-2 py-2 text-xs font-medium transition-colors',
            night ? 'text-[#8B87A0]' : 'text-slate-500 dark:text-slate-400'
          )}
        >
          <MoreHorizontal className="h-5 w-5" />
          <span>更多</span>
        </button>
      </div>
    </nav>
  );
}
