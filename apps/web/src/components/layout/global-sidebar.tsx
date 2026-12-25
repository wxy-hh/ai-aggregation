'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';
import { Clock, Compass, Shield, User } from 'lucide-react';
import { ThemeToggle } from '../theme/theme-toggle';
import { useAuthStore } from '@/stores/auth-store';
import { SidebarAppLogo } from '@/components/layout/sidebar-app-logo';

const MAIN_NAV_ITEMS = [
  { href: '/destiny', label: '命理', icon: Compass },
  { href: '/history', label: '命理档案', icon: Clock },
];

export function GlobalSidebar() {
  const pathname = usePathname();
  const user = useAuthStore((state) => state.user);
  const displayName = user?.name?.trim() || '个人中心';
  const avatarSrc = user?.avatar?.trim() || null;
  const isAdmin = user?.role === 'admin';

  const isActive = (path: string) => pathname === path || pathname.startsWith(`${path}/`);

  return (
    <aside className="relative z-50 flex h-screen w-[100px] shrink-0 select-none flex-col items-center py-6">
      <div className="pointer-events-none absolute inset-y-4 left-2.5 right-2.5 rounded-[28px] border border-white/50 bg-white/60 shadow-[0_20px_40px_-15px_rgba(59,130,246,0.12)] backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/60" />

      <div className="relative z-10 flex h-full w-full flex-col items-center">
        <Link
          href="/destiny"
          aria-label="命理工作台"
          className="mb-8 flex min-h-11 flex-col items-center gap-2 px-2 transition-transform duration-200 hover:scale-[1.02]"
        >
          <SidebarAppLogo />
          <span className="bg-gradient-to-r from-blue-600 via-indigo-600 to-indigo-500 bg-clip-text text-[11px] font-semibold leading-tight text-transparent dark:from-blue-300 dark:via-indigo-300 dark:to-indigo-300">
            命理工作台
          </span>
        </Link>

        <nav aria-label="主导航" className="flex w-full flex-1 flex-col gap-3 px-3">
          {MAIN_NAV_ITEMS.map((item) => {
            const active = isActive(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className="group flex min-h-11 w-full flex-col items-center gap-1 py-1"
              >
                <div
                  className={cn(
                    'flex h-11 w-11 items-center justify-center rounded-xl transition-colors duration-200',
                    active
                      ? 'bg-gradient-to-br from-[#5D7CFA] to-[#7D91FF] text-white shadow-lg shadow-indigo-500/35'
                      : 'border border-white/40 bg-white/40 text-slate-500 hover:bg-white/80 hover:text-[#5D7CFA] dark:border-slate-700/40 dark:bg-slate-800/40 dark:text-slate-400'
                  )}
                >
                  <item.icon className="h-5 w-5" strokeWidth={2} />
                </div>
                <span
                  className={cn(
                    'text-[11px] font-medium leading-tight',
                    active ? 'text-[#4E67E6] dark:text-[#9BADFF]' : 'text-slate-500 dark:text-slate-400'
                  )}
                >
                  {item.label}
                </span>
              </Link>
            );
          })}
        </nav>

        <div className="mt-auto flex w-full flex-col items-center gap-3 px-3 pb-4">
          {isAdmin && (
            <Link
              href="/admin/users"
              aria-label="系统用户管理"
              className={cn(
                'flex h-11 w-11 items-center justify-center rounded-xl border transition-colors',
                pathname.startsWith('/admin/users')
                  ? 'border-transparent bg-gradient-to-br from-[#5D7CFA] to-[#7D91FF] text-white'
                  : 'border-white/40 bg-white/40 text-slate-500 hover:text-[#5D7CFA] dark:border-slate-700/40 dark:bg-slate-800/40 dark:text-slate-400'
              )}
            >
              <Shield className="h-5 w-5" />
            </Link>
          )}

          <div className="flex h-11 w-11 items-center justify-center">
            <ThemeToggle className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/40 bg-white/40 text-slate-500 hover:text-[#5D7CFA] dark:border-slate-700/40 dark:bg-slate-800/40 dark:text-slate-400" />
          </div>

          <Link
            href="/profile"
            aria-label={displayName}
            className="group relative flex min-h-11 flex-col items-center gap-1"
          >
            <div
              className={cn(
                'flex h-12 w-12 items-center justify-center overflow-hidden rounded-full border-2 bg-white text-slate-700 shadow-sm dark:bg-slate-800 dark:text-slate-100',
                pathname.startsWith('/profile') ? 'border-[#7E96FF]' : 'border-white/70 dark:border-slate-700/70'
              )}
            >
              {avatarSrc ? (
                <img src={avatarSrc} alt={`${displayName}头像`} className="h-full w-full object-cover" />
              ) : (
                <User className="h-5 w-5" />
              )}
            </div>
          </Link>
        </div>
      </div>
    </aside>
  );
}
