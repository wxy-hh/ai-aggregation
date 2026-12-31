import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthApiError } from '@/lib/api/auth';

const replaceMock = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: replaceMock }),
  usePathname: () => '/history',
}));

vi.mock('@/components/layout/global-sidebar', () => ({
  GlobalSidebar: () => <div data-testid="global-sidebar" />,
}));
vi.mock('@/components/layout/mobile-header', () => ({
  MobileHeader: () => <div data-testid="mobile-header" />,
}));
vi.mock('@/components/layout/mobile-bottom-nav', () => ({
  MobileBottomNav: () => <div data-testid="mobile-bottom-nav" />,
}));
vi.mock('@/components/layout/mobile-app-drawer', () => ({
  MobileAppDrawer: () => <div data-testid="mobile-app-drawer" />,
}));

const refreshMock = vi.fn();
vi.mock('@/lib/api/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/auth')>();
  return {
    ...actual,
    authApi: {
      refresh: (...args: unknown[]) => refreshMock(...args),
      getMe: vi.fn(),
      login: vi.fn(),
      register: vi.fn(),
      logout: vi.fn(),
      forgotPassword: vi.fn(),
      resetPassword: vi.fn(),
    },
  };
});

import { useAuthStore } from '@/stores/auth-store';
import { AuthUnverifiedPanel } from './auth-unverified-panel';
import { AuthGuard } from './auth-guard';
import { AdminGuard } from './admin-guard';
import { AppLayout } from '@/components/layout/app-layout';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const USER = {
  id: 'u1',
  username: 'alice',
  email: null,
  name: null,
  avatar: null,
  role: 'user',
  emailVerified: null,
};

describe('AuthUnverifiedPanel 与各认证门禁在 unverified 下的行为（US-6）', () => {
  beforeEach(() => {
    replaceMock.mockReset();
    refreshMock.mockReset();
    sessionStorage.clear();
    useAuthStore.setState({
      status: 'unverified',
      isAuthenticated: false,
      user: null,
      accessToken: null,
      ownerUserId: null,
      identityChangeReason: null,
      sessionEpoch: 0,
    });
  });

  it('面板展示中文说明与 ≥44×44 重试按钮，在途禁用并显示「重试中…」，连续点击只触发 1 次刷新', async () => {
    const pending = deferred<never>();
    refreshMock.mockReturnValueOnce(pending.promise);

    render(<AuthUnverifiedPanel />);

    expect(screen.getByTestId('auth-unverified-panel')).toBeInTheDocument();
    expect(screen.getByText(/暂时无法核验登录状态/)).toBeInTheDocument();
    expect(screen.getByText(/请检查网络后重试/)).toBeInTheDocument();

    const button = screen.getByTestId('auth-unverified-retry');
    expect(button).toBeEnabled();
    expect(button.className).toMatch(/h-11|min-h-\[44px\]|min-h-11/);

    fireEvent.click(button);
    await waitFor(() => {
      expect(screen.getByTestId('auth-unverified-retry')).toBeDisabled();
    });
    expect(screen.getByTestId('auth-unverified-retry')).toHaveTextContent('重试中');

    fireEvent.click(screen.getByTestId('auth-unverified-retry'));
    expect(refreshMock).toHaveBeenCalledTimes(1);

    pending.reject(new AuthApiError('仍不可用', { status: 503, kind: 'transient' }));
    await waitFor(() => {
      expect(screen.getByTestId('auth-unverified-retry')).toBeEnabled();
    });
    expect(useAuthStore.getState().status).toBe('unverified');
    expect(screen.getByTestId('auth-unverified-panel')).toBeInTheDocument();
  });

  it('AppLayout / AuthGuard / AdminGuard 在 unverified 时统一渲染面板，不渲染子内容也不跳转', () => {
    const first = render(
      <AppLayout>
        <div data-testid="secret-workspace">工作台</div>
      </AppLayout>
    );
    expect(screen.getByTestId('auth-unverified-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('secret-workspace')).not.toBeInTheDocument();
    expect(replaceMock).not.toHaveBeenCalled();
    first.unmount();

    const { unmount } = render(
      <AuthGuard fallback={<div data-testid="fallback-loading" />}>
        <div data-testid="guard-secret">受保护</div>
      </AuthGuard>
    );
    expect(screen.getByTestId('auth-unverified-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('guard-secret')).not.toBeInTheDocument();
    expect(screen.queryByTestId('fallback-loading')).not.toBeInTheDocument();
    expect(replaceMock).not.toHaveBeenCalled();
    unmount();

    render(
      <AdminGuard>
        <div data-testid="admin-secret">管理台</div>
      </AdminGuard>
    );
    expect(screen.getByTestId('auth-unverified-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('admin-secret')).not.toBeInTheDocument();
    expect(replaceMock).not.toHaveBeenCalled();
  });

  it('在 AppLayout 点击重试恢复成功后，停留在当前路由并恢复渲染 children，不触发 router.replace', async () => {
    refreshMock.mockResolvedValueOnce({
      success: true,
      data: { accessToken: 'recovered-token', user: USER },
    });

    render(
      <AppLayout>
        <div data-testid="secret-workspace">工作台内容</div>
      </AppLayout>
    );
    expect(screen.queryByTestId('secret-workspace')).not.toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId('auth-unverified-retry'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('secret-workspace')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('auth-unverified-panel')).not.toBeInTheDocument();
    expect(useAuthStore.getState().ownerUserId).toBe('u1');
    expect(replaceMock).not.toHaveBeenCalled();
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it('unverified 下点击重试遇 401 回到 ready 未认证，门禁恢复既有跳登录页规则并保留来源 redirect', async () => {
    delete (window as unknown as { location?: unknown }).location;
    window.location = new URL('http://localhost:3030/history') as unknown as string & Location;
    refreshMock.mockRejectedValueOnce(new AuthApiError('令牌失效', { status: 401, kind: 'unauthorized' }));

    render(
      <AppLayout>
        <div data-testid="secret-workspace">工作台内容</div>
      </AppLayout>
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId('auth-unverified-retry'));
    });

    await waitFor(() => {
      expect(useAuthStore.getState().status).toBe('ready');
      expect(useAuthStore.getState().isAuthenticated).toBe(false);
      expect(replaceMock).toHaveBeenCalledWith(expect.stringMatching(/^\/login\?redirect=/));
    });
    expect(screen.queryByTestId('auth-unverified-panel')).not.toBeInTheDocument();
  });
});
