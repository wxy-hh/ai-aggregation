'use client';

import React, { type ComponentType } from 'react';
import Image, { type StaticImageData } from 'next/image';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import {
  Clock,
  LayoutGrid,
  PanelLeftClose,
  PanelLeftOpen,
  Shield,
  User,
} from 'lucide-react';
import qimendunjiaIcon from '@/assets/image/qimendunjia.svg';
import ziweiIcon from '@/assets/image/ziwei.svg';
import { cn } from '@/lib/utils';
import { ThemeToggle } from '../theme/theme-toggle';
import { useAuthStore } from '@/stores/auth-store';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useZiweiThemeStore } from '@/stores/ziwei-theme-store';
import { resolveZiweiTheme } from '@/lib/utils/ziwei-theme';
import { useAstrologyNightResolved } from '@/stores/astrology-night-theme-store';
import { SidebarAppLogo } from '@/components/layout/sidebar-app-logo';
import type { DestinyModuleKey } from '@/app/destiny/_components/layout/left-nav';

type NavIconProps = {
  className?: string;
  active?: boolean;
  night?: boolean;
};

function AssetImageIcon({
  className,
  src,
  active = false,
  night = false,
}: {
  className?: string;
  src: StaticImageData;
  active?: boolean;
  night?: boolean;
}) {
  return (
    <Image
      src={src}
      alt=""
      width={20}
      height={20}
      aria-hidden="true"
      className={cn(
        className,
        'select-none object-contain',
        active
          ? 'brightness-0 invert'
          : night
            ? 'opacity-85 [filter:brightness(0)_saturate(100%)_invert(78%)_sepia(8%)_hue-rotate(210deg)]'
            : 'opacity-85 [filter:brightness(0)_saturate(100%)_invert(36%)_sepia(16%)_saturate(610%)_hue-rotate(181deg)_brightness(93%)_contrast(88%)] dark:opacity-85 dark:[filter:brightness(0)_saturate(100%)_invert(78%)_sepia(10%)_hue-rotate(195deg)]'
      )}
    />
  );
}

const ZiweiChartIcon: ComponentType<NavIconProps> = ({ className, active, night }) => (
  <AssetImageIcon src={ziweiIcon} className={className} active={active} night={night} />
);

const QimenJiugongIcon: ComponentType<NavIconProps> = ({ className, active, night }) => (
  <AssetImageIcon src={qimendunjiaIcon} className={className} active={active} night={night} />
);

const BaziGridIcon: ComponentType<NavIconProps> = ({ className }) => (
  <LayoutGrid className={className} strokeWidth={1.9} />
);

const AstrologyChartIcon: ComponentType<NavIconProps> = ({ className }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    className={className}
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="8.5" />
    <circle cx="12" cy="12" r="3.6" />
    <path d="M3.5 12h4.8M15.7 12h4.8" />
    <path d="M12 3.5v4.8M12 15.7v4.8" />
    <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" />
  </svg>
);

const DESTINY_MODULE_ITEMS: Array<{
  key: DestinyModuleKey;
  href: string;
  label: string;
  icon: ComponentType<NavIconProps>;
  iconClassName?: string;
}> = [
  { key: 'bazi', href: '/destiny?tab=bazi', label: '八字格局精批', icon: BaziGridIcon },
  {
    key: 'ziwei',
    href: '/destiny?tab=ziwei',
    label: '紫微斗数排盘',
    icon: ZiweiChartIcon,
    iconClassName: 'h-5 w-5',
  },
  {
    key: 'qimen',
    href: '/destiny?tab=qimen',
    label: '奇门遁甲演化',
    icon: QimenJiugongIcon,
    iconClassName: 'h-5 w-5',
  },
  { key: 'astrology', href: '/destiny?tab=astrology', label: '星座寰宇', icon: AstrologyChartIcon },
];

export interface GlobalSidebarProps {
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}

function resolveTabKey(tab: string | null | undefined): DestinyModuleKey | null {
  if (tab === 'bazi-compatibility') return 'bazi';
  if (tab === 'bazi' || tab === 'ziwei' || tab === 'qimen' || tab === 'astrology') {
    return tab;
  }
  return null;
}

export function GlobalSidebar({ collapsed = false, onToggleCollapse }: GlobalSidebarProps) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const user = useAuthStore((state) => state.user);
  const storeActiveModule = useDestinyWorkspaceStore((s) => s.activeModule);
  const setActiveModule = useDestinyWorkspaceStore((s) => s.setActiveModule);

  const ziweiInResult = useDestinyWorkspaceStore((s) => s.ziwei.step === 'result');
  const ziweiThemePref = useZiweiThemeStore((s) => s.pref);
  const systemResolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const ziweiTheme = resolveZiweiTheme(ziweiThemePref, systemResolvedTheme);

  const astrologyNightScene = useDestinyWorkspaceStore(
    (s) =>
      s.astrology.step === 'result' ||
      (s.astrology.entryView === 'loading' && Boolean(s.astrology.error))
  );
  const astrologyNightResolved = useAstrologyNightResolved();

  const displayName = user?.name?.trim() || '个人中心';
  const avatarSrc = user?.avatar?.trim() || null;
  const isAdmin = user?.role === 'admin';

  const isDestinyRoute = pathname === '/destiny' || pathname.startsWith('/destiny/');
  const isHistoryRoute = pathname === '/history' || pathname.startsWith('/history/');

  const tabFromUrl = resolveTabKey(searchParams?.get('tab'));
  const currentDestinyModule: DestinyModuleKey =
    storeActiveModule ?? tabFromUrl ?? 'bazi';

  const night =
    isDestinyRoute &&
    ((currentDestinyModule === 'ziwei' && ziweiInResult && ziweiTheme === 'night') ||
      (currentDestinyModule === 'astrology' &&
        astrologyNightScene &&
        astrologyNightResolved === 'night'));

  return (
    <aside
      className={cn(
        'relative z-50 flex h-screen w-full shrink-0 select-none flex-col py-4 pl-3 pr-2',
        'transition-[width] duration-250 ease-[cubic-bezier(0.32,0.72,0,1)]'
      )}
    >
      {/* 统一 G-2 浮空玻璃壳（单侧栏方案 A，含顶部 1px 高光线） */}
      <div
        className={cn(
          'relative flex h-full w-full flex-col overflow-hidden rounded-[26px] border px-3 py-4',
          'backdrop-blur-xl backdrop-saturate-150 transition-[background-color,border-color,box-shadow] duration-300',
          night
            ? 'border-[#E7C873]/15 bg-[#0C1128]/85 shadow-[0_20px_40px_-16px_rgba(3,6,18,0.7),0_0_40px_rgba(139,92,246,0.10)]'
            : 'border-white/60 bg-white/65 shadow-[0_14px_34px_-12px_rgba(15,23,42,0.09),inset_0_1px_0_rgba(255,255,255,0.85)] dark:border-white/10 dark:bg-slate-900/65 dark:shadow-[0_18px_38px_-14px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.08)]'
        )}
      >
        {night ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[#E7C873]/50 to-transparent"
          />
        ) : null}

        {/* 顶部品牌行 + 收起/展开按钮 */}
        <div
          className={cn(
            'mb-5 flex items-center gap-2',
            collapsed ? 'flex-col justify-center px-0' : 'justify-between px-1'
          )}
        >
          <Link
            href="/destiny"
            aria-label="命理工作台"
            className={cn(
              'group flex min-h-10 min-w-0 items-center gap-2.5 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.98]',
              collapsed && 'justify-center'
            )}
          >
            <SidebarAppLogo className="h-9 w-9" />
            {!collapsed && (
              <span
                className={cn(
                  'truncate text-[15px] font-bold tracking-[-0.02em]',
                  night
                    ? 'font-song text-[#EDE7DA]'
                    : 'bg-gradient-to-r from-[#4969E9] via-[#5D7CFA] to-[#7D91FF] bg-clip-text text-transparent dark:from-blue-300 dark:via-indigo-300 dark:to-indigo-300'
                )}
              >
                命理工作台
              </span>
            )}
          </Link>

          {onToggleCollapse ? (
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
              aria-expanded={!collapsed}
              title={collapsed ? '展开侧边栏' : '收起侧边栏'}
              className={cn(
                'flex h-8 w-8 shrink-0 items-center justify-center rounded-xl transition-[background-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.95]',
                night
                  ? 'text-[#8B87A0] hover:bg-white/10 hover:text-[#E7C873]'
                  : 'text-slate-500 hover:bg-indigo-500/10 hover:text-[#4969E9] dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-indigo-300'
              )}
            >
              {collapsed ? (
                <PanelLeftOpen className="h-4 w-4" strokeWidth={2} />
              ) : (
                <PanelLeftClose className="h-4 w-4" strokeWidth={2} />
              )}
            </button>
          ) : null}
        </div>

        {/* 主导航：命理推演 + 记录与沉淀 */}
        <nav
          aria-label="主导航"
          className="flex flex-1 flex-col gap-5 overflow-y-auto sidebar-scrollbar py-0.5"
        >
          <div className="flex flex-col gap-1">
            {!collapsed && (
              <div
                className={cn(
                  'px-3 pb-1.5 text-[11px] font-semibold tracking-[0.04em]',
                  night ? 'text-[#6E6A86]' : 'text-day-muted dark:text-night-faint'
                )}
              >
                命理推演
              </div>
            )}

            {DESTINY_MODULE_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = isDestinyRoute && currentDestinyModule === item.key;

              return (
                <Link
                  key={item.key}
                  href={item.href}
                  title={collapsed ? item.label : undefined}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => {
                    if (isDestinyRoute) {
                      setActiveModule(item.key);
                    }
                  }}
                  className={cn(
                    'group flex h-11 items-center rounded-[14px] text-[14px] font-medium',
                    'transition-[background-color,color,box-shadow,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]',
                    collapsed ? 'mx-auto w-11 justify-center px-0' : 'w-full gap-3 px-3',
                    active
                      ? night
                        ? 'bg-gradient-to-r from-[#8B5CF6] to-[#6D28D9] font-semibold text-white shadow-[0_8px_20px_-6px_rgba(139,92,246,0.55)]'
                        : 'bg-gradient-to-r from-[#5D7CFA] to-[#7D91FF] font-semibold text-white shadow-[0_8px_20px_-6px_rgba(93,124,250,0.48)]'
                      : night
                        ? 'text-[#B9B3CC] hover:bg-white/10 hover:text-[#EDE7DA]'
                        : 'text-slate-600 hover:bg-[#5D7CFA]/[0.08] hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/[0.08] dark:hover:text-white'
                  )}
                >
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center">
                    <Icon
                      className={item.iconClassName ?? 'h-[18px] w-[18px]'}
                      active={active}
                      night={night}
                    />
                  </span>
                  {!collapsed && <span className="truncate">{item.label}</span>}
                </Link>
              );
            })}
          </div>

          <div className="flex flex-col gap-1">
            {!collapsed && (
              <div
                className={cn(
                  'px-3 pb-1.5 text-[11px] font-semibold tracking-[0.04em]',
                  night ? 'text-[#6E6A86]' : 'text-day-muted dark:text-night-faint'
                )}
              >
                记录与沉淀
              </div>
            )}

            <Link
              href="/history"
              title={collapsed ? '命理档案' : undefined}
              aria-current={isHistoryRoute ? 'page' : undefined}
              className={cn(
                'group flex h-11 items-center rounded-[14px] text-[14px] font-medium',
                'transition-[background-color,color,box-shadow,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]',
                collapsed ? 'mx-auto w-11 justify-center px-0' : 'w-full gap-3 px-3',
                isHistoryRoute
                  ? 'bg-gradient-to-r from-[#5D7CFA] to-[#7D91FF] font-semibold text-white shadow-[0_8px_20px_-6px_rgba(93,124,250,0.48)]'
                  : night
                    ? 'text-[#B9B3CC] hover:bg-white/10 hover:text-[#EDE7DA]'
                    : 'text-slate-600 hover:bg-[#5D7CFA]/[0.08] hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/[0.08] dark:hover:text-white'
              )}
            >
              <span className="flex h-5 w-5 shrink-0 items-center justify-center">
                <Clock className="h-[18px] w-[18px]" strokeWidth={1.9} />
              </span>
              {!collapsed && <span className="truncate">命理档案</span>}
            </Link>
          </div>
        </nav>

        {/* 底部紧凑工具栏：管理 / 主题 / 个人中心 */}
        <div
          className={cn(
            'mt-auto flex items-center border-t pt-3',
            night ? 'border-white/10' : 'border-slate-200/60 dark:border-white/10',
            collapsed ? 'flex-col gap-2.5' : 'justify-between gap-2'
          )}
        >
          <div className={cn('flex items-center gap-1', collapsed && 'flex-col gap-2')}>
            {isAdmin && (
              <Link
                href="/admin/users"
                aria-label="系统用户管理"
                title="系统用户管理"
                className={cn(
                  'flex h-9 w-9 items-center justify-center rounded-xl border transition-[background-color,color,transform] duration-150 active:scale-[0.95]',
                  pathname.startsWith('/admin/users')
                    ? 'border-transparent bg-gradient-to-br from-[#5D7CFA] to-[#7D91FF] text-white shadow-sm'
                    : night
                      ? 'border-white/10 bg-white/5 text-[#B9B3CC] hover:bg-white/10 hover:text-[#E7C873]'
                      : 'border-white/40 bg-white/40 text-slate-500 hover:bg-white/80 hover:text-[#5D7CFA] dark:border-slate-700/40 dark:bg-slate-800/40 dark:text-slate-400 dark:hover:text-indigo-300'
                )}
              >
                <Shield className="h-4 w-4" />
              </Link>
            )}

            <ThemeToggle
              className={cn(
                'flex h-9 w-9 items-center justify-center rounded-xl border transition-[background-color,color,transform] duration-150 active:scale-[0.95]',
                night
                  ? 'border-white/10 bg-white/5 text-[#B9B3CC] hover:bg-white/10 hover:text-[#E7C873]'
                  : 'border-white/40 bg-white/40 text-slate-500 hover:bg-white/80 hover:text-[#5D7CFA] dark:border-slate-700/40 dark:bg-slate-800/40 dark:text-slate-400 dark:hover:text-indigo-300'
              )}
            />
          </div>

          <Link
            href="/profile"
            aria-label={displayName}
            title={collapsed ? displayName : undefined}
            className={cn(
              'group flex min-w-0 items-center gap-2 rounded-full transition-[background-color,transform] duration-150 active:scale-[0.97]',
              collapsed
                ? 'p-0.5'
                : night
                  ? 'max-w-[136px] py-1 pl-1 pr-2.5 hover:bg-white/10'
                  : 'max-w-[136px] py-1 pl-1 pr-2.5 hover:bg-[#5D7CFA]/[0.08] dark:hover:bg-white/[0.08]'
            )}
          >
            <div
              className={cn(
                'flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full border-2 bg-white text-slate-700 shadow-sm dark:bg-slate-800 dark:text-slate-100',
                pathname.startsWith('/profile')
                  ? 'border-[#7E96FF]'
                  : 'border-white/70 dark:border-slate-700/70'
              )}
            >
              {avatarSrc ? (
                <img src={avatarSrc} alt={`${displayName}头像`} className="h-full w-full object-cover" />
              ) : (
                <User className="h-4 w-4" />
              )}
            </div>
            {!collapsed && (
              <span
                className={cn(
                  'truncate text-xs font-semibold',
                  night ? 'text-[#EDE7DA]' : 'text-slate-700 dark:text-slate-200'
                )}
              >
                {displayName}
              </span>
            )}
          </Link>
        </div>
      </div>
    </aside>
  );
}
