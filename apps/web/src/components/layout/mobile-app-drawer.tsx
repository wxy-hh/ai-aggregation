'use client';

import React from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import { ChevronRight, CircleUserRound, Clock3, Compass, Palette, ShieldCheck } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useRouter } from 'next/navigation';
import { useAuthStore } from '@/stores/auth-store';
import { usePageEffectiveTheme } from '@/hooks/use-page-effective-theme';

interface MobileAppDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const QUICK_LINKS = [
  { href: '/destiny', label: '命理工作区', description: '八字、紫微斗数、奇门遁甲与星座寰宇', icon: Compass },
  { href: '/history', label: '命理档案', description: '查阅并恢复本地保存的命理推演档案', icon: Clock3 },
  { href: '/profile', label: '个人中心', description: '账号资料、配额余额与账户安全', icon: CircleUserRound },
  { href: '/admin/users', label: '系统用户管理', description: '查看用户列表、角色与额度配置', icon: ShieldCheck },
];

export function MobileAppDrawer({ open, onOpenChange }: MobileAppDrawerProps) {
  const router = useRouter();
  const user = useAuthStore((state) => state.user);
  const isAdmin = user?.role === 'admin';
  const isPageNight = usePageEffectiveTheme() === 'night';
  const links = QUICK_LINKS.filter((item) => item.href !== '/admin/users' || isAdmin);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showClose={false}
        className={cn(
          'inset-x-0 bottom-0 top-auto flex max-h-[min(78dvh,720px)] w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-t-[32px] rounded-b-none border p-0 shadow-2xl',
          isPageNight
            ? 'dark border-[#E7C873]/15 bg-[#0C1128]/95'
            : 'border-white/70 bg-white/95 dark:border-white/10 dark:bg-slate-900/95'
        )}
      >
        <div className="flex justify-center px-4 pb-2 pt-3">
          <div className="h-1.5 w-12 rounded-full bg-slate-200 dark:bg-slate-700" />
        </div>
        <div className="border-b border-slate-200/80 px-5 pb-4 dark:border-slate-800/80">
          <DialogTitle className="text-[18px] font-bold tracking-tight text-slate-900 dark:text-white">
            命理工作台
          </DialogTitle>
          <DialogDescription className="mt-1 text-sm leading-6 text-slate-500 dark:text-slate-400">
            选择命理功能或管理账户
          </DialogDescription>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 pb-[calc(env(safe-area-inset-bottom)+1.25rem)] pt-4">
          {links.map((item) => (
            <button
              key={item.href}
              type="button"
              onClick={() => {
                router.push(item.href);
                onOpenChange(false);
              }}
              className={cn(
                'flex min-h-11 w-full items-center justify-between rounded-2xl border border-slate-200/80 bg-white px-4 py-3.5 text-left shadow-sm transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900/80 dark:hover:bg-slate-800'
              )}
            >
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-300">
                  <item.icon className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">{item.label}</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">{item.description}</p>
                </div>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
            </button>
          ))}

          <div className="flex min-h-11 items-center justify-between rounded-2xl border border-slate-200/80 bg-white px-4 py-3.5 dark:border-slate-800 dark:bg-slate-900/80">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-amber-50 text-amber-600 dark:bg-amber-950/40 dark:text-amber-300">
                <Palette className="h-5 w-5" />
              </div>
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-white">主题切换</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">切换浅色或深色外观</p>
              </div>
            </div>
            <div className="flex h-11 w-11 items-center justify-center">
              <ThemeToggle className="flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300" />
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
