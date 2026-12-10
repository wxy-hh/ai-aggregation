'use client';

import { cn } from '@/lib/utils';

type SidebarAppLogoMarkProps = {
  className?: string;
  accentColor?: string;
};

/**
 * 方案 B · 纯净双轨接力环 SVG（已去除右下角溢出点）
 * 主弧跟随 currentColor；副弧固定取品牌 Interactive Accent（浅 #4A72F5），
 * 不再跟随路由模块主题色 —— 品牌标识是容器层里的恒定元素（ADR-0084 决策 5）。
 * 深色档由 `.dark .global-rail-island .brand-mark-accent` 提亮为 #7D98FF。
 */
export function SidebarAppLogoMark({ className, accentColor }: SidebarAppLogoMarkProps) {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      strokeWidth="2.2"
      strokeLinecap="round"
      aria-hidden="true"
      className={cn('h-[22px] w-[22px]', className)}
    >
      <path
        d="M15.5 7.5a5 5 0 0 0-7.07 0L6.3 9.63a5 5 0 0 0 7.07 7.07l.88-.88"
        stroke={accentColor ?? '#4a72f5'}
        className="brand-mark-accent"
      />
      <path
        d="M8.5 16.5a5 5 0 0 0 7.07 0l2.13-2.13a5 5 0 0 0-7.07-7.07l-.88.88"
        stroke="currentColor"
      />
    </svg>
  );
}

type SidebarAppLogoProps = {
  className?: string;
  accentColor?: string;
};

/**
 * 侧边栏品牌 Logo：42×42 瓷白微拟态圆角框（14px）+ 纯净双轨接力环
 */
export function SidebarAppLogo({ className, accentColor }: SidebarAppLogoProps) {
  return (
    <span
      className={cn(
        'relative inline-flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-[14px]',
        'bg-[linear-gradient(150deg,#ffffff_0%,#eef4fc_100%)] border border-slate-900/[0.07] text-[#1e293b]',
        'shadow-[0_10px_20px_-10px_rgba(30,58,138,0.22),inset_0_1px_1.5px_rgba(255,255,255,0.96)]',
        'dark:bg-[linear-gradient(150deg,#1d2740_0%,#111827_100%)] dark:border-white/[0.14] dark:text-[#f8fafc]',
        'dark:shadow-[0_10px_22px_-8px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.14)]',
        'transition-transform duration-200 ease-[var(--ease-out)]',
        '[@media(hover:hover)_and_(pointer:fine)]:group-hover:-translate-y-[1px]',
        '[@media(hover:hover)_and_(pointer:fine)]:group-hover:shadow-[0_12px_24px_-8px_rgba(15,23,42,0.16),inset_0_1px_1.5px_rgba(255,255,255,0.98)]',
        className
      )}
    >
      <SidebarAppLogoMark accentColor={accentColor} />
    </span>
  );
}
