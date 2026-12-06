'use client';

import React from 'react';
import Link from 'next/link';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { useAstrologyNightResolved } from '@/stores/astrology-night-theme-store';
import { cn } from '@/lib/utils';

interface MobileBottomNavProps {
  pathname: string;
  onMoreClick: () => void;
}

type NavItemConfig = {
  id: 'home' | 'chat' | 'image' | 'voice';
  href: string;
  label: string;
  a: string;
  b: string;
  rgb: string;
};

const PRIMARY_NAV_ITEMS: NavItemConfig[] = [
  { id: 'home', href: '/home', label: '首页', a: '#64d6ea', b: '#5e84fb', rgb: '94, 132, 251' },
  { id: 'chat', href: '/chat', label: '对话', a: '#64d6ea', b: '#4a72f5', rgb: '94, 132, 251' },
  { id: 'image', href: '/image', label: '生图', a: '#f8a79c', b: '#d85289', rgb: '216, 82, 137' },
  { id: 'voice', href: '/voice', label: '语音', a: '#f7be63', b: '#cc5e28', rgb: '204, 94, 40' },
];

/** 与桌面悬浮玻璃岛同源的现代双态图标（Outline ↔ Duotone） */
function MobileDuotoneIcon({ id }: { id: NavItemConfig['id'] }) {
  switch (id) {
    case 'home':
      return (
        <svg
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect className="ico-duotone" x="3.5" y="3.5" width="7" height="7" rx="2.2" />
          <rect className="ico-duotone" x="13.5" y="3.5" width="7" height="7" rx="3.5" />
          <rect className="ico-duotone" x="3.5" y="13.5" width="7" height="7" rx="2.2" />
          <rect className="ico-solid" x="13.5" y="13.5" width="7" height="7" rx="2.2" />
        </svg>
      );
    case 'chat':
      return (
        <svg
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path
            className="ico-duotone"
            d="M12 3.5c4.97 0 9 3.47 9 7.75 0 4.28-4.03 7.75-9 7.75-1.18 0-2.31-.2-3.35-.56L4.2 20.2l1.12-3.42C3.86 15.42 3 13.43 3 11.25 3 6.97 7.03 3.5 12 3.5Z"
          />
          <circle cx="8.5" cy="11.25" r="1.05" fill="currentColor" stroke="none" />
          <circle cx="12" cy="11.25" r="1.05" fill="currentColor" stroke="none" />
          <circle cx="15.5" cy="11.25" r="1.05" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'image':
      return (
        <svg
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect className="ico-duotone" x="3.5" y="4" width="17" height="16" rx="4.2" />
          <circle className="ico-solid" cx="9" cy="9.2" r="1.8" />
          <path d="M4.5 16.6c2.6-2.8 5.2-3.2 7.4-1.2 1.8 1.6 3.5 1.3 5.2-.6 1.1-1.2 2.1-1.2 3.2-.2" />
        </svg>
      );
    case 'voice':
      return (
        <svg
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect className="ico-duotone" x="9" y="3.5" width="6" height="11" rx="3" />
          <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0" />
          <line x1="12" y1="18" x2="12" y2="20.5" />
          <line x1="9" y1="20.5" x2="15" y2="20.5" />
        </svg>
      );
  }
}

function isActive(pathname: string, href: string) {
  if (href === '/home') {
    return pathname === '/' || pathname === '/home';
  }
  return pathname.startsWith(href);
}

export function MobileBottomNav({ pathname, onMoreClick }: MobileBottomNavProps) {
  // 紫微结果态:底栏随场景入夜,与顶栏一起消除全宽白色接缝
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

  const activeItem =
    PRIMARY_NAV_ITEMS.find((item) => isActive(pathname, item.href)) ?? PRIMARY_NAV_ITEMS[1];

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40 px-3 pb-[calc(env(safe-area-inset-bottom)+10px)]">
      <nav
        aria-label="移动端底部导航"
        className={cn(
          'pointer-events-auto relative mx-auto max-w-md rounded-[24px] px-2 py-1.5 select-none transition-[background-color,border-color,box-shadow] duration-[220ms] ease-out',
          night
            ? 'border border-[#E7C873]/20 bg-[#0C1128]/90 shadow-[0_18px_40px_-14px_rgba(0,0,0,0.75)] backdrop-blur-2xl'
            : 'global-rail-island'
        )}
        style={
          {
            '--rail-accent-a': activeItem.a,
            '--rail-accent-b': activeItem.b,
            '--rail-glow-rgb': activeItem.rgb,
          } as React.CSSProperties
        }
      >
        <div className="relative z-10 grid grid-cols-5 items-center gap-1">
          {PRIMARY_NAV_ITEMS.map((item) => {
            const active = isActive(pathname, item.href);

            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'rail-nav-item relative flex min-h-[54px] flex-col items-center justify-center gap-1 rounded-[16px] py-1',
                  active && !night && 'is-active'
                )}
                style={
                  {
                    '--item-a': item.a,
                    '--item-b': item.b,
                    '--item-rgb': item.rgb,
                  } as React.CSSProperties
                }
              >
                <span
                  className={cn(
                    'rail-tile-box !h-[36px] !w-[36px] !rounded-[12px]',
                    night &&
                      (active
                        ? '!border-[#A78BFA]/40 !bg-[#A78BFA]/20 !text-[#E9D5FF]'
                        : '!border-white/10 !bg-white/[0.06] !text-[#8B87A0]')
                  )}
                >
                  <MobileDuotoneIcon id={item.id} />
                </span>
                <span
                  className={cn(
                    'rail-nav-caption text-[10.5px] font-medium leading-none tracking-[0.01em] transition-colors duration-[180ms]',
                    night
                      ? active
                        ? 'font-semibold text-[#E9D5FF]'
                        : 'text-[#8B87A0]'
                      : 'text-[#64748b] dark:text-[#94a3b8]'
                  )}
                >
                  {item.label}
                </span>

                {/* 底部极细模块主题定位针（呼应桌面端 3×14px 左侧定位针） */}
                {active && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute -bottom-[2px] h-[2.5px] w-[14px] rounded-full"
                    style={{
                      background: night
                        ? 'linear-gradient(90deg, #C4B5FD, #A78BFA)'
                        : `linear-gradient(90deg, ${item.a}, ${item.b})`,
                    }}
                  />
                )}
              </Link>
            );
          })}

          {/* 更多应用入口：与桌面端虚线圆角 + 瓷砖呼应 */}
          <button
            type="button"
            aria-label="更多"
            onClick={onMoreClick}
            className="flex min-h-[54px] flex-col items-center justify-center gap-1 rounded-[16px] py-1 transition-transform duration-[120ms] ease-[var(--ease-out)] active:scale-[0.95]"
          >
            <span
              className={cn(
                'flex h-[36px] w-[36px] items-center justify-center rounded-[12px] border border-dashed transition-colors',
                night
                  ? 'border-[#8B87A0]/35 bg-white/[0.04] text-[#8B87A0]'
                  : 'border-slate-500/30 bg-white/45 text-slate-500 dark:border-slate-400/25 dark:bg-slate-800/40 dark:text-slate-400'
              )}
            >
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </span>
            <span
              className={cn(
                'text-[10.5px] font-medium leading-none tracking-[0.01em]',
                night ? 'text-[#8B87A0]' : 'text-[#64748b] dark:text-[#94a3b8]'
              )}
            >
              更多
            </span>
          </button>
        </div>
      </nav>
    </div>
  );
}
