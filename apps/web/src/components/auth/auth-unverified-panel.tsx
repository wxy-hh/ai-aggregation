'use client';

import React, { useState } from 'react';
import { Loader2, RefreshCw, WifiOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuthStore } from '@/stores/auth-store';

/**
 * 待核验状态面板（US-6）：首次认证核验遇瞬态故障时在原地展示，由用户手动点击重试。
 * 不主动发起任何刷新请求，不跳转登录页，不渲染受保护工作台内容。
 */
export function AuthUnverifiedPanel() {
  const retryVerification = useAuthStore((s) => s.retryVerification);
  // 按钮 disabled 绑定该状态，重试 Promise 未结束前按钮不可点击
  const [retrying, setRetrying] = useState(false);

  const handleRetry = async () => {
    setRetrying(true);
    try {
      await retryVerification();
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div
      data-testid="auth-unverified-panel"
      className="flex min-h-[100dvh] w-full items-center justify-center bg-background px-4 py-8 text-foreground"
      style={{ paddingBottom: 'calc(2rem + env(safe-area-inset-bottom))' }}
    >
      <div
        role="status"
        aria-live="polite"
        className="w-full max-w-md rounded-2xl border border-border bg-card p-6 text-center shadow-[0_4px_12px_-2px_rgba(15,23,42,0.04)] sm:p-8"
      >
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <WifiOff className="h-6 w-6" aria-hidden="true" />
        </div>
        <h1 className="text-xl font-bold text-foreground">暂时无法核验登录状态</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          网络或服务暂时异常，请检查网络后重试。你的登录凭证不会被清除。
        </p>
        <Button
          type="button"
          data-testid="auth-unverified-retry"
          disabled={retrying}
          onClick={() => void handleRetry()}
          size="lg"
          className="mt-6 h-11 min-w-[112px] px-8"
        >
          {retrying ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              重试中…
            </>
          ) : (
            <>
              <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />
              重试
            </>
          )}
        </Button>
      </div>
    </div>
  );
}
