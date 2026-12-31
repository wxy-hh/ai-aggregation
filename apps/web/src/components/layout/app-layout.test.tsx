import '@testing-library/jest-dom/vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppLayout } from './app-layout';

const replaceMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: replaceMock }),
  usePathname: () => '/profile',
}));

vi.mock('./global-sidebar', () => ({
  GlobalSidebar: () => <div data-testid="global-sidebar" />,
}));

vi.mock('./mobile-header', () => ({
  MobileHeader: () => <div data-testid="mobile-header" />,
}));

vi.mock('./mobile-bottom-nav', () => ({
  MobileBottomNav: () => <div data-testid="mobile-bottom-nav" />,
}));

vi.mock('./mobile-app-drawer', () => ({
  MobileAppDrawer: () => <div data-testid="mobile-app-drawer" />,
}));

vi.mock('@/lib/api/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/auth')>();
  return {
    ...actual,
    authApi: {
      refresh: vi.fn(() => new Promise(() => {})),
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

describe('AppLayout 单一认证门禁 (AuthGate)', () => {
  beforeEach(() => {
    replaceMock.mockReset();
  });

  it('ready 但未认证时阻断渲染子工作台并重定向到登录页，杜绝“幽灵工作台”', async () => {
    useAuthStore.setState({
      status: 'ready',
      isAuthenticated: false,
      user: null,
      accessToken: null,
    });

    render(
      <AppLayout>
        <div data-testid="secret-workspace">工作台内容</div>
      </AppLayout>
    );

    expect(screen.queryByTestId('secret-workspace')).not.toBeInTheDocument();
    expect(screen.getByText('加载中...')).toBeInTheDocument();

    await waitFor(() => {
      expect(replaceMock).toHaveBeenCalledWith(expect.stringMatching(/^\/login/));
    });
  });

  it('bootstrapping 期间展示加载占位且不渲染工作台内容', () => {
    useAuthStore.setState({
      status: 'bootstrapping',
      isAuthenticated: false,
      user: null,
      accessToken: null,
    });

    render(
      <AppLayout>
        <div data-testid="secret-workspace">工作台内容</div>
      </AppLayout>
    );

    expect(screen.queryByTestId('secret-workspace')).not.toBeInTheDocument();
    expect(replaceMock).not.toHaveBeenCalled();
  });

  it('unverified（首次核验遇瞬态故障）时渲染原地重试面板，不跳登录页也不渲染工作台内容', () => {
    useAuthStore.setState({
      status: 'unverified',
      isAuthenticated: false,
      user: null,
      accessToken: null,
      ownerUserId: null,
      identityChangeReason: null,
    });

    render(
      <AppLayout>
        <div data-testid="secret-workspace">工作台内容</div>
      </AppLayout>
    );

    expect(screen.getByTestId('auth-unverified-panel')).toBeInTheDocument();
    expect(screen.getByTestId('auth-unverified-retry')).toBeInTheDocument();
    expect(screen.queryByTestId('secret-workspace')).not.toBeInTheDocument();
    expect(screen.queryByText('加载中...')).not.toBeInTheDocument();
    expect(replaceMock).not.toHaveBeenCalled();
  });

  it('ready 且已认证时渲染受保护工作台内容', () => {
    useAuthStore.setState({
      status: 'ready',
      isAuthenticated: true,
      user: {
        id: 'u1',
        username: 'alice',
        email: null,
        name: null,
        avatar: null,
        role: 'user',
        emailVerified: null,
      },
      accessToken: 'token-1',
    });

    render(
      <AppLayout>
        <div data-testid="secret-workspace">工作台内容</div>
      </AppLayout>
    );

    expect(screen.getByTestId('secret-workspace')).toBeInTheDocument();
    expect(replaceMock).not.toHaveBeenCalled();
  });
});
