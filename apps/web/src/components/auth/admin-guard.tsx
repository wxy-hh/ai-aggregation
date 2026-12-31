'use client';

import React, { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useRequireAuth } from '@/hooks/use-auth';
import { DEFAULT_AUTH_LANDING_PATH } from '@/lib/auth/route-policy';
import { AuthUnverifiedPanel } from './auth-unverified-panel';

interface AdminGuardProps {
  children: React.ReactNode;
}

/**
 * 管理员权限守卫。
 * - 未登录：useRequireAuth 自动重定向到 /login
 * - 已登录但非 admin：重定向到默认工作台（/chat）
 * - 待核验（status === 'unverified'）：显示原地重试面板，不跳转
 * - 认证引导未结束（status === 'bootstrapping'）：显示 loading 占位
 */
export function AdminGuard({ children }: AdminGuardProps) {
  const { isAdmin, status, isAuthenticated } = useRequireAuth();
  const router = useRouter();
  const isReady = status === 'ready';

  useEffect(() => {
    if (isReady && isAuthenticated && !isAdmin) {
      router.replace(DEFAULT_AUTH_LANDING_PATH);
    }
  }, [isReady, isAuthenticated, isAdmin, router]);

  if (status === 'unverified') {
    return <AuthUnverifiedPanel />;
  }

  // 引导未结束或未认证时显示 loading，useRequireAuth 会处理重定向
  if (!isReady || !isAuthenticated || !isAdmin) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-[#f8faff] dark:bg-[#0A0B10]">
        <div className="text-center">
          <div className="mx-auto h-10 w-10 animate-spin rounded-full border-4 border-[#d7e2f3] border-t-[#3c6df3]" />
          <p className="mt-4 text-sm text-slate-500">加载中...</p>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
