'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuthStore } from '@/stores/auth-store';
import { useShallow } from 'zustand/shallow';
import { buildLoginRedirectPath, resolvePostAuthTarget } from '@/lib/auth/route-policy';

/** 内部认证状态 Hook：统一供守卫调用 */
function useAuth(options?: { skipRemoteCheck?: boolean }) {
  const { user, isAuthenticated, status, accessToken } = useAuthStore(
    useShallow((s) => ({
      user: s.user,
      isAuthenticated: s.isAuthenticated,
      status: s.status,
      accessToken: s.accessToken,
    }))
  );

  const login = useAuthStore((s) => s.login);
  const register = useAuthStore((s) => s.register);
  const logout = useAuthStore((s) => s.logout);
  const initialize = useAuthStore((s) => s.initialize);
  const refreshAccessToken = useAuthStore((s) => s.refreshAccessToken);
  const skipRemoteCheck = Boolean(options?.skipRemoteCheck);

  useEffect(() => {
    void initialize({ skipRemoteCheck });
  }, [initialize, skipRemoteCheck]);

  return {
    user,
    isAuthenticated,
    /** 认证引导状态：'bootstrapping' 表示还没有结论（不能当成未登录），'ready' 表示 isAuthenticated 可信 */
    status,
    accessToken,
    isAdmin: user?.role === 'admin',
    login,
    register,
    logout,
    refreshAccessToken,
  };
}

/** 要求用户已登录，否则重定向到 /login 并携带来源路径 */
export function useRequireAuth() {
  const auth = useAuth();
  const identityChangeReason = useAuthStore((s) => s.identityChangeReason);
  const { isAuthenticated, status } = auth;
  const router = useRouter();

  useEffect(() => {
    // 身份变化（换账号/跨标签页登出/本页失效/主动登出）统一交给 store 的整页跳转，避免客户端 router 抢先导航
    if (identityChangeReason) return;
    if (status === 'ready' && !isAuthenticated) {
      const currentPath =
        typeof window !== 'undefined' ? window.location.pathname + window.location.search : '';
      router.replace(buildLoginRedirectPath(currentPath));
    }
  }, [status, isAuthenticated, identityChangeReason, router]);

  return auth;
}

/** 仅获取 accessToken，用于底层非 fetch 调用方 */
export function useAccessToken() {
  return useAuthStore((s) => s.accessToken);
}

/**
 * 登录页的已认证用户自动重定向规则。
 *
 * 严格隔离「挂载初始引导结果」与「用户随后在登录表单主动提交登录」：
 * - `?logout=1` 到达时跳过远端探测直接显示登录表单，绝不在随后登录成功时反向清空状态
 * - 非登出到达时执行一次初始引导；仅当挂载初始引导本身确认已登录时，才自动回跳目标页
 *
 * @returns 是否处于引导加载或自动跳转中——调用方据此展示占位，避免表单闪烁
 */
export function useRedirectRealUserToHome() {
  const status = useAuthStore((s) => s.status);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const initialize = useAuthStore((s) => s.initialize);
  const router = useRouter();

  const [parsedQuery, setParsedQuery] = useState<{
    isLogoutFlow: boolean;
    redirectTarget: string | null;
  } | null>(null);
  // 锁死初始检查判定：一旦引导结论落地为“未登录”或属于显式登出流，本 Hook 立即让出控制权，
  // 绝不干扰后续在登录页提交表单的跳转流程，也绝不反杀清空登录态。
  const initialGateResolvedRef = useRef(false);
  const [isAutoRedirecting, setIsAutoRedirecting] = useState(false);

  useEffect(() => {
    try {
      const searchParams = new URLSearchParams(window.location.search);
      const logoutParam = searchParams.get('logout');
      const hasLogout = logoutParam !== null && logoutParam !== '0';
      setParsedQuery({
        isLogoutFlow: hasLogout,
        redirectTarget: searchParams.get('redirect'),
      });
    } catch {
      setParsedQuery({
        isLogoutFlow: false,
        redirectTarget: null,
      });
    }
  }, []);

  useEffect(() => {
    if (!parsedQuery) return;

    if (parsedQuery.isLogoutFlow) {
      void initialize({ skipRemoteCheck: true });
      return;
    }

    void initialize();
  }, [parsedQuery, initialize]);

  useEffect(() => {
    if (!parsedQuery || parsedQuery.isLogoutFlow || initialGateResolvedRef.current) return;
    if (status === 'unverified') {
      // 待核验状态直接让位给登录表单：锁死初始自动门禁，确保随后用户在表单 login() 成功后不触发第二次自动跳转
      initialGateResolvedRef.current = true;
      return;
    }
    if (status !== 'ready') return;

    initialGateResolvedRef.current = true;
    if (isAuthenticated) {
      setIsAutoRedirecting(true);
      router.replace(resolvePostAuthTarget(parsedQuery.redirectTarget));
    }
  }, [parsedQuery, status, isAuthenticated, router]);

  if (!parsedQuery) {
    return true;
  }

  if (parsedQuery.isLogoutFlow) {
    return false;
  }

  if (status === 'unverified') {
    return false;
  }

  return status === 'bootstrapping' || isAutoRedirecting;
}
