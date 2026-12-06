'use client';

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';
import { Clock, Shield, Activity } from 'lucide-react';
import { ThemeToggle } from '../theme/theme-toggle';
import { AppsModal, APP_CONFIGS, type AppId } from './apps-modal';
import { AnimatePresence, motion } from 'framer-motion';
import { usePinnedApps, useShowAppsModal, useUIActions } from '@/stores/ui-store';
import { useAuthStore } from '@/stores/auth-store';
import { SidebarAppLogo } from '@/components/layout/sidebar-app-logo';
import { toast } from 'sonner';

type ModuleTheme = {
  a: string;
  b: string;
  rgb: string;
  shortLabel?: string;
};

const MODULE_THEMES: Record<string, ModuleTheme> = {
  home: { a: '#64d6ea', b: '#5e84fb', rgb: '94, 132, 251', shortLabel: '首页' },
  chat: { a: '#64d6ea', b: '#4a72f5', rgb: '94, 132, 251', shortLabel: '对话' },
  knowledge: { a: '#8ccf9f', b: '#347d5b', rgb: '52, 125, 91', shortLabel: '知识库' },
  image: { a: '#f8a79c', b: '#d85289', rgb: '216, 82, 137', shortLabel: '生图' },
  video: { a: '#b89eff', b: '#7360ee', rgb: '115, 96, 238', shortLabel: '视频' },
  voice: { a: '#f7be63', b: '#cc5e28', rgb: '204, 94, 40', shortLabel: '语音' },
  tools: { a: '#f7be63', b: '#cc5e28', rgb: '204, 94, 40', shortLabel: '工具' },
  resume: { a: '#8ccf9f', b: '#347d5b', rgb: '52, 125, 91', shortLabel: '简历' },
  labs: { a: '#b89eff', b: '#7360ee', rgb: '115, 96, 238', shortLabel: '实验' },
  feedback: { a: '#f7be63', b: '#cc5e28', rgb: '204, 94, 40', shortLabel: '反馈' },
};

const DEFAULT_THEME: ModuleTheme = MODULE_THEMES.chat;

/** 现代双态图标（Outline ↔ Duotone），与原型 index.html SVG 完全一致 */
function RailDuotoneIcon({ id }: { id: string }) {
  switch (id) {
    case 'home':
      return (
        <svg
          width="20"
          height="20"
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
          width="20"
          height="20"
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
    case 'knowledge':
      return (
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path className="ico-duotone" d="M12 3.5L3.5 7.8L12 12.1L20.5 7.8L12 3.5Z" />
          <path d="M3.5 12.2L12 16.5L20.5 12.2" />
          <path d="M3.5 16.4L12 20.5L20.5 16.4" />
        </svg>
      );
    case 'image':
      return (
        <svg
          width="20"
          height="20"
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
    case 'video':
      return (
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect className="ico-duotone" x="3.5" y="4.5" width="17" height="15" rx="4.2" />
          <path
            className="ico-solid"
            d="M10.2 9.4c0-.65.72-1.04 1.26-.7l4.2 2.6c.52.32.52 1.08 0 1.4l-4.2 2.6c-.54.34-1.26-.05-1.26-.7V9.4Z"
          />
        </svg>
      );
    default:
      return null;
  }
}

const utilBtnCls =
  'w-[38px] h-[38px] rounded-[12px] border border-white/75 bg-white/65 shadow-[0_4px_10px_-6px_rgba(15,23,42,0.10),inset_0_1px_0_rgba(255,255,255,0.92)] text-slate-600 inline-flex items-center justify-center transition-[transform,color,border-color,background-color,box-shadow] duration-150 ease-[var(--ease-out)] active:scale-[0.94] dark:bg-slate-800/60 dark:border-white/10 dark:text-slate-300 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-white [@media(hover:hover)_and_(pointer:fine)]:hover:border-[#5e84fb]/30 [@media(hover:hover)_and_(pointer:fine)]:hover:text-[#4a72f5] [@media(hover:hover)_and_(pointer:fine)]:hover:-translate-y-[1px] [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-[0_8px_16px_-8px_rgba(74,114,245,0.30)] dark:[@media(hover:hover)_and_(pointer:fine)]:hover:bg-slate-800/95 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:text-[#93c5fd]';

export function GlobalSidebar() {
  const pathname = usePathname();
  const user = useAuthStore((state) => state.user);

  const pinnedApps = usePinnedApps();
  const showAppsModal = useShowAppsModal();
  const { addPinnedApp, removePinnedApp, setAppsModal } = useUIActions();

  const displayName = user?.name?.trim() || '个人中心';
  const avatarSrc = user?.avatar?.trim() || null;
  const [avatarFailed, setAvatarFailed] = useState(false);

  useEffect(() => {
    setAvatarFailed(false);
  }, [avatarSrc]);

  // 底部悬浮毛玻璃快捷栈状态（非对称进出 180ms / 125ms）
  const [isQuickStackOpen, setIsQuickStackOpen] = useState(false);
  const footerRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 左侧 3×14px 滑动定位针与环境光位置
  const navRef = useRef<HTMLElement | null>(null);
  const itemRefs = useRef<Record<string, HTMLElement | null>>({});
  const [indicatorY, setIndicatorY] = useState<number | null>(null);

  const isActivePath = (href: string) => {
    if (href === '/home') return pathname === '/home' || pathname === '/';
    return pathname.startsWith(href);
  };

  const activeNavId = useMemo(() => {
    if (pathname === '/home' || pathname === '/') return 'home';
    for (const appId of pinnedApps) {
      const app = APP_CONFIGS.find((a) => a.id === appId);
      if (app && pathname.startsWith(app.href)) return app.id;
    }
    const matchedAny = APP_CONFIGS.find((a) => pathname.startsWith(a.href));
    return matchedAny?.id ?? 'chat';
  }, [pathname, pinnedApps]);

  const activeTheme = MODULE_THEMES[activeNavId] ?? DEFAULT_THEME;

  useLayoutEffect(() => {
    const activeEl = itemRefs.current[activeNavId];
    if (activeEl) {
      setIndicatorY(activeEl.offsetTop);
    } else {
      setIndicatorY(null);
    }
  }, [activeNavId, pinnedApps]);

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (footerRef.current && !footerRef.current.contains(event.target as Node)) {
        setIsQuickStackOpen(false);
      }
    };
    document.addEventListener('click', handleOutsideClick);
    return () => {
      document.removeEventListener('click', handleOutsideClick);
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  const handleTogglePin = (id: AppId) => {
    const appConfig = APP_CONFIGS.find((a) => a.id === id);
    const appName = appConfig?.label || '应用';

    if (pinnedApps.includes(id)) {
      removePinnedApp(id);
      toast.info(`已从导航栏移除「${appName}」`);
    } else {
      addPinnedApp(id);
      toast.success(`已添加「${appName}」至导航栏`);
    }
  };

  const hasValidAvatar = Boolean(avatarSrc) && !avatarFailed;

  return (
    <>
      <aside
        aria-label="主导航"
        className="global-rail-island fixed top-[14px] bottom-[14px] left-[12px] z-45 flex w-[84px] flex-col items-center rounded-[28px] px-[8px] pt-[18px] pb-[16px] select-none transition-[background-color,border-color,box-shadow] duration-[220ms] ease-out"
        style={
          {
            '--rail-accent-a': activeTheme.a,
            '--rail-accent-b': activeTheme.b,
            '--rail-glow-rgb': activeTheme.rgb,
          } as React.CSSProperties
        }
      >
        {/* 侧栏内部跟随激活模块的柔光弥散层 */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0 overflow-hidden rounded-[inherit]"
        >
          <div
            className="absolute -left-5 top-0 h-[124px] w-[124px] rounded-full transition-[transform,opacity] duration-[260ms] ease-[var(--ease-in-out)]"
            style={{
              background: `radial-gradient(circle, rgba(${activeTheme.rgb}, 0.22) 0%, transparent 70%)`,
              transform: `translateY(${(indicatorY ?? 14) + 58}px)`,
            }}
          />
        </div>

        {/* 顶部纯净品牌标识：方案 B 双轨接力环 + 低饱和中性灰 AI STUDIO 字标 */}
        <Link
          href="/home"
          aria-label="返回首页"
          title="返回首页 /home"
          className="group relative z-10 mb-[18px] flex flex-col items-center gap-[7px] active:scale-[0.96] transition-transform duration-[140ms] ease-[var(--ease-out)]"
        >
          <SidebarAppLogo accentColor={activeTheme.b} />
          <span className="text-[9.5px] font-semibold uppercase leading-none tracking-[0.12em] text-[#64748b] dark:text-[#94a3b8]">
            AI Studio
          </span>
        </Link>

        {/* 独立瓷砖导航栈 + 左侧 3×14px 物理滑动定位针 */}
        <nav
          ref={navRef}
          className="sidebar-scrollbar relative z-10 flex w-full flex-1 flex-col items-center gap-[10px] overflow-y-auto overflow-x-visible"
        >
          {indicatorY !== null && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -left-[6px] top-[14px] h-[14px] w-[3px] rounded-full transition-transform duration-[240ms] ease-[var(--ease-in-out)]"
              style={{
                background: `linear-gradient(180deg, ${activeTheme.a}, ${activeTheme.b})`,
                transform: `translateY(${indicatorY}px)`,
              }}
            />
          )}

          {/* 首页固定入口 */}
          <div
            ref={(el) => {
              itemRefs.current.home = el;
            }}
            className="w-full"
          >
            <Link
              href="/home"
              className={cn(
                'rail-nav-item relative z-10 flex w-full flex-col items-center gap-[5px]',
                isActivePath('/home') && 'is-active'
              )}
              style={
                {
                  '--item-a': MODULE_THEMES.home.a,
                  '--item-b': MODULE_THEMES.home.b,
                  '--item-rgb': MODULE_THEMES.home.rgb,
                } as React.CSSProperties
              }
            >
              <span className="rail-tile-box">
                <RailDuotoneIcon id="home" />
              </span>
              <span className="rail-nav-caption text-[10.5px] font-medium leading-none tracking-[0.01em] text-[#64748b] transition-colors duration-[180ms] dark:text-[#94a3b8]">
                首页
              </span>
            </Link>
          </div>

          {/* 动态固定应用项 */}
          <AnimatePresence mode="popLayout">
            {pinnedApps.map((appId: AppId) => {
              const app = APP_CONFIGS.find((a) => a.id === appId);
              if (!app) return null;

              const active = isActivePath(app.href);
              const theme = MODULE_THEMES[app.id] ?? DEFAULT_THEME;
              const customIcon = RailDuotoneIcon({ id: app.id });
              const caption = theme.shortLabel ?? app.label;

              return (
                <motion.div
                  key={app.id}
                  ref={(el) => {
                    itemRefs.current[app.id] = el;
                  }}
                  layout
                  initial={{ opacity: 0, scale: 0.9, y: 8 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.9, x: -12 }}
                  transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
                  className="w-full"
                >
                  <Link
                    href={app.href}
                    title={app.label}
                    className={cn(
                      'rail-nav-item relative z-10 flex w-full flex-col items-center gap-[5px]',
                      active && 'is-active'
                    )}
                    style={
                      {
                        '--item-a': theme.a,
                        '--item-b': theme.b,
                        '--item-rgb': theme.rgb,
                      } as React.CSSProperties
                    }
                  >
                    <span className="rail-tile-box">
                      {customIcon ?? <app.icon className="h-5 w-5" strokeWidth={1.85} />}
                    </span>
                    <span className="rail-nav-caption line-clamp-1 px-0.5 text-center text-[10.5px] font-medium leading-none tracking-[0.01em] text-[#64748b] transition-colors duration-[180ms] dark:text-[#94a3b8]">
                      {caption}
                    </span>
                  </Link>
                </motion.div>
              );
            })}
          </AnimatePresence>

          {/* 更多应用 + 按钮（悬停 90° 旋转微动效） */}
          <motion.button
            layout
            type="button"
            onClick={() => setAppsModal(true)}
            aria-label="打开应用中心"
            title="更多应用"
            className="group mt-[2px] flex h-[40px] w-[40px] shrink-0 items-center justify-center rounded-[14px] border border-dashed border-slate-500/30 bg-white/40 text-slate-500 transition-[transform,background-color,border-color,color,box-shadow] duration-200 ease-[var(--ease-out)] active:scale-[0.95] dark:border-slate-400/25 dark:bg-slate-800/35 dark:text-slate-400 [@media(hover:hover)_and_(pointer:fine)]:hover:border-solid [@media(hover:hover)_and_(pointer:fine)]:hover:border-[#4a72f5]/35 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-white/90 [@media(hover:hover)_and_(pointer:fine)]:hover:text-[#4a72f5] [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-[0_8px_18px_-10px_rgba(74,114,245,0.34)] dark:[@media(hover:hover)_and_(pointer:fine)]:hover:border-[#7d98ff]/35 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:bg-slate-800/85 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:text-[#93c5fd]"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              className="transition-transform duration-[240ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:rotate-90"
              aria-hidden="true"
            >
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </motion.button>
        </nav>

        {/* 底部用户头像锚点 + 悬停/点击向上弹出的悬浮毛玻璃快捷栈 */}
        <div
          ref={footerRef}
          className={cn(
            'relative z-20 mt-auto flex w-full flex-col items-center pt-[10px]',
            isQuickStackOpen && 'rail-footer-open'
          )}
          onPointerEnter={(e) => {
            if (e.pointerType !== 'mouse') return;
            if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
            setIsQuickStackOpen(true);
          }}
          onPointerLeave={(e) => {
            if (e.pointerType !== 'mouse') return;
            closeTimerRef.current = setTimeout(() => setIsQuickStackOpen(false), 140);
          }}
        >
          <div
            role="menu"
            aria-label="快捷工具"
            className="rail-quick-stack absolute bottom-[calc(100%+4px)] left-1/2 flex flex-col items-center gap-[8px] rounded-[18px] p-[8px]"
          >
            {user?.role === 'admin' && (
              <>
                <Link
                  href="/admin/eval"
                  aria-label="打开评测中枢"
                  title="评测中枢"
                  className={cn(
                    utilBtnCls,
                    pathname.startsWith('/admin/eval') &&
                      'border-[#5e84fb]/35 bg-[#eef4ff] text-[#4a72f5] dark:bg-[#1e2d52] dark:text-[#93c5fd]'
                  )}
                >
                  <Activity className="h-[17px] w-[17px]" />
                </Link>
                <Link
                  href="/admin/users"
                  aria-label="打开系统用户管理"
                  title="系统用户管理"
                  className={cn(
                    utilBtnCls,
                    pathname.startsWith('/admin/users') &&
                      'border-[#5e84fb]/35 bg-[#eef4ff] text-[#4a72f5] dark:bg-[#1e2d52] dark:text-[#93c5fd]'
                  )}
                >
                  <Shield className="h-[17px] w-[17px]" />
                </Link>
              </>
            )}

            <Link
              href="/history"
              aria-label="历史记录"
              title="历史记录"
              className={cn(
                utilBtnCls,
                pathname.startsWith('/history') &&
                  'border-[#5e84fb]/35 bg-[#eef4ff] text-[#4a72f5] dark:bg-[#1e2d52] dark:text-[#93c5fd]'
              )}
            >
              <Clock className="h-[17px] w-[17px]" />
            </Link>

            <ThemeToggle className={cn(utilBtnCls, '[&_svg]:h-[17px] [&_svg]:w-[17px]')} />
          </div>

          <Link
            href="/profile"
            aria-label="打开个人中心"
            title={`${displayName} · 悬停展开快捷工具`}
            onClick={() => setIsQuickStackOpen(false)}
            className={cn(
              'relative flex h-[42px] w-[42px] items-center justify-center overflow-hidden rounded-[14px] border transition-[transform,box-shadow,border-color] duration-200 ease-[var(--ease-out)] active:scale-[0.95]',
              hasValidAvatar
                ? 'border-transparent bg-white shadow-[0_8px_18px_-10px_rgba(15,23,42,0.24)] dark:bg-slate-900'
                : 'border-[#4a72f5]/[0.18] bg-[linear-gradient(145deg,#eef4ff_0%,#dce8ff_100%)] text-[#4a72f5] shadow-[0_8px_18px_-10px_rgba(74,114,245,0.28),inset_0_1px_1px_rgba(255,255,255,0.92)] dark:border-[#7d98ff]/[0.24] dark:bg-[linear-gradient(145deg,#1d2842_0%,#141c30_100%)] dark:text-[#8aa4ff] dark:shadow-[0_8px_18px_-10px_rgba(0,0,0,0.55),inset_0_1px_1px_rgba(255,255,255,0.10)]',
              pathname === '/profile' &&
                'ring-2 ring-[#4a72f5]/40 dark:ring-[#7d98ff]/45',
              '[@media(hover:hover)_and_(pointer:fine)]:hover:-translate-y-[1px] [@media(hover:hover)_and_(pointer:fine)]:hover:scale-[1.03] [@media(hover:hover)_and_(pointer:fine)]:hover:border-[#4a72f5]/35 [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-[0_12px_24px_-8px_rgba(74,114,245,0.38)]'
            )}
          >
            {hasValidAvatar ? (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={avatarSrc!}
                  alt={`${displayName}头像`}
                  onError={() => setAvatarFailed(true)}
                  className="h-full w-full object-cover"
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 rounded-[inherit] shadow-[inset_0_0_0_1px_rgba(15,23,42,0.08)] dark:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.14)]"
                />
              </>
            ) : (
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <circle cx="12" cy="8.4" r="3.8" fillOpacity="0.92" />
                <path
                  d="M5.2 19.6c1.1-3.5 3.6-5.2 6.8-5.2s5.7 1.7 6.8 5.2a.8.8 0 0 1-.76 1.05H5.96a.8.8 0 0 1-.76-1.05z"
                  fillOpacity="0.46"
                />
              </svg>
            )}
          </Link>
        </div>
      </aside>

      <AppsModal
        isOpen={showAppsModal}
        onClose={() => setAppsModal(false)}
        pinnedApps={pinnedApps}
        onTogglePin={handleTogglePin}
      />
    </>
  );
}
