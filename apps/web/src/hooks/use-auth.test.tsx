import '@testing-library/jest-dom/vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthApiError } from '@/lib/api/auth';

const pushMock = vi.fn();
const replaceMock = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: replaceMock }),
}));

const refreshMock = vi.fn();
const loginMock = vi.fn();
vi.mock('@/lib/api/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/auth')>();
  return {
    ...actual,
    authApi: {
      refresh: (...args: unknown[]) => refreshMock(...args),
      getMe: vi.fn(),
      login: (...args: unknown[]) => loginMock(...args),
      register: vi.fn(),
      logout: vi.fn(),
      forgotPassword: vi.fn(),
      resetPassword: vi.fn(),
    },
  };
});

import { useAuthStore } from '@/stores/auth-store';
import { useRedirectRealUserToHome, useRequireAuth } from './use-auth';

/** 水合一致性探针：只暴露 hook 的跳转判定结果，避免把登录页视觉结构耦合进测试 */
function HydrationProbe() {
  const isRedirecting = useRedirectRealUserToHome();
  return <div data-testid="auth-redirect-probe">{isRedirecting ? 'spinner' : 'form'}</div>;
}

const originalLocation = window.location;

function setMockUrl(url: string) {
  delete (window as unknown as { location?: unknown }).location;
  window.location = new URL(url) as unknown as string & Location;
}

const pendingRefreshResolvers: Array<() => void> = [];

function createPendingRefresh() {
  return new Promise<{ success: boolean }>((resolve) => {
    pendingRefreshResolvers.push(() => resolve({ success: false }));
  });
}

async function flushPendingRefreshes() {
  const resolvers = pendingRefreshResolvers.splice(0);
  if (!resolvers.length) return;
  await act(async () => {
    for (const r of resolvers) r();
  });
}

describe('useRequireAuth 的跳转时机', () => {
  beforeEach(() => {
    pushMock.mockReset();
    replaceMock.mockReset();
    refreshMock.mockReset();
    refreshMock.mockImplementation(() => createPendingRefresh());
    useAuthStore.setState({
      ownerUserId: null,
      identityChangeReason: null,
      isAuthenticated: false,
      user: null,
      accessToken: null,
    });
  });

  afterEach(async () => {
    await flushPendingRefreshes();
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  });

  it('引导进行中不跳转，迁移到 ready 且未认证后使用 replace 携来源路径跳 /login', async () => {
    setMockUrl('http://localhost:3030/profile?tab=usage');
    useAuthStore.setState({
      status: 'bootstrapping',
      isAuthenticated: false,
      user: null,
      accessToken: null,
    });

    renderHook(() => useRequireAuth());
    await act(async () => {});

    expect(replaceMock).not.toHaveBeenCalled();

    act(() => {
      useAuthStore.setState({ status: 'ready' });
    });

    await waitFor(() =>
      expect(replaceMock).toHaveBeenCalledWith('/login?redirect=%2Fprofile%3Ftab%3Dusage')
    );
  });

  it('ready 且已认证时不跳转，且精确映射 isAdmin 布尔标志', async () => {
    useAuthStore.setState({
      status: 'ready',
      isAuthenticated: true,
      user: { id: 'u1', username: 'test_user', role: 'user' } as never,
      accessToken: 'token',
    });

    const { result, rerender } = renderHook(() => useRequireAuth());
    await act(async () => {});

    expect(replaceMock).not.toHaveBeenCalled();
    expect(result.current.isAdmin).toBe(false);

    act(() => {
      useAuthStore.setState({
        user: { id: 'u1', username: 'admin_user', role: 'admin' } as never,
      });
    });
    rerender();
    expect(result.current.isAdmin).toBe(true);
  });

  it('因身份变化（换账号或跨标签页登出）进入未认证时，不再发客户端 router.replace', async () => {
    setMockUrl('http://localhost:3030/profile?tab=usage');
    useAuthStore.setState({
      status: 'ready',
      isAuthenticated: false,
      user: null,
      accessToken: null,
      ownerUserId: 'u1',
      identityChangeReason: 'remote-logout',
    });

    renderHook(() => useRequireAuth());
    await act(async () => {});

    expect(replaceMock).not.toHaveBeenCalled();
  });

  it('无归属页面进入 ready 且未认证（无身份变化原因）仍按原逻辑发客户端 router.replace', async () => {
    setMockUrl('http://localhost:3030/profile');
    useAuthStore.setState({
      status: 'ready',
      isAuthenticated: false,
      user: null,
      accessToken: null,
      ownerUserId: null,
      identityChangeReason: null,
    });

    renderHook(() => useRequireAuth());
    await act(async () => {});

    await waitFor(() => expect(replaceMock).toHaveBeenCalledWith('/login?redirect=%2Fprofile'));
  });
  it('unverified（待核验）状态下 useRequireAuth 不发 router.replace，挂载 initialize 也不自动重试刷新', async () => {
    setMockUrl('http://localhost:3030/history');
    refreshMock.mockRejectedValueOnce(
      new AuthApiError('服务暂时不可用', { status: 503, kind: 'transient' })
    );
    useAuthStore.setState({
      status: 'bootstrapping',
      isAuthenticated: false,
      user: null,
      accessToken: null,
      ownerUserId: null,
      identityChangeReason: null,
    });
    // 先完成一次真实引导进入 unverified，再挂载 hook（模拟导航到受保护页）
    await useAuthStore.getState().initialize();
    expect(useAuthStore.getState().status).toBe('unverified');
    refreshMock.mockClear();

    renderHook(() => useRequireAuth());
    await act(async () => {});

    expect(replaceMock).not.toHaveBeenCalled();
    expect(refreshMock).not.toHaveBeenCalled();
    expect(useAuthStore.getState().status).toBe('unverified');
  });
});

describe('useRedirectRealUserToHome（登录页自动回跳与致命竞态回归保护）', () => {
  beforeEach(() => {
    pushMock.mockReset();
    replaceMock.mockReset();
    refreshMock.mockReset();
    loginMock.mockReset();
    useAuthStore.setState({ ownerUserId: null, identityChangeReason: null });
    setMockUrl('http://localhost:3030/login');
  });

  afterEach(async () => {
    await flushPendingRefreshes();
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  });

  it('引导未结束时显示跳转占位但不发起 replace', async () => {
    refreshMock.mockImplementation(() => createPendingRefresh());
    useAuthStore.setState({ status: 'bootstrapping', isAuthenticated: false, user: null });

    const { result } = renderHook(() => useRedirectRealUserToHome());
    await act(async () => {});

    expect(replaceMock).not.toHaveBeenCalled();
    expect(result.current).toBe(true);
  });

  it('挂载初始即已认证（无 redirect 参数）：默认 replace 至 /chat 并展示跳转占位', async () => {
    useAuthStore.setState({
      status: 'ready',
      isAuthenticated: true,
      user: { id: 'u2', username: 'real_user' } as never,
      accessToken: 'token',
    });

    const { result } = renderHook(() => useRedirectRealUserToHome());
    await act(async () => {});

    await waitFor(() => expect(replaceMock).toHaveBeenCalledWith('/chat'));
    expect(result.current).toBe(true);
  });

  it('未登录用户停留在登录页：不跳转、直接渲染表单', async () => {
    useAuthStore.setState({
      status: 'ready',
      isAuthenticated: false,
      user: null,
      accessToken: null,
    });

    const { result } = renderHook(() => useRedirectRealUserToHome());
    await act(async () => {});

    expect(replaceMock).not.toHaveBeenCalled();
    expect(result.current).toBe(false);
  });

  it('回归锁死：带 ?redirect=%2Fprofile 进入登录页并完成真实 login() 后，绝不原地清空认证态', async () => {
    setMockUrl('http://localhost:3030/login?redirect=%2Fprofile');
    refreshMock.mockRejectedValueOnce(
      new AuthApiError('缺少刷新令牌', { status: 401, kind: 'unauthorized' })
    );
    loginMock.mockResolvedValueOnce({
      success: true,
      data: {
        user: { id: 'u3', username: 'alice', role: 'user', email: null, name: null, avatar: null, emailVerified: null },
        accessToken: 'fresh-login-token',
      },
    });

    // 模拟从未登录引导结束状态进入登录页
    useAuthStore.setState({
      status: 'ready',
      isAuthenticated: false,
      user: null,
      accessToken: null,
    });

    const { result } = renderHook(() => useRedirectRealUserToHome());
    await act(async () => {});
    expect(result.current).toBe(false);

    // 用户在登录页提交账密并登录成功
    await act(async () => {
      await useAuthStore.getState().login('alice', 'password123');
    });

    // 核心断言：刚登录成功的会话绝对不能被 Hook 反杀清空
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().accessToken).toBe('fresh-login-token');
    expect(useAuthStore.getState().user?.username).toBe('alice');
    expect(replaceMock).not.toHaveBeenCalled();
  });

  it('回归锁死：带 ?logout=1 进入登录页后跳过远端刷新、显示表单，且立即重新 login() 不清空状态', async () => {
    setMockUrl('http://localhost:3030/login?logout=1');
    loginMock.mockResolvedValueOnce({
      success: true,
      data: {
        user: { id: 'u3', username: 'alice', role: 'user', email: null, name: null, avatar: null, emailVerified: null },
        accessToken: 'relogin-token',
      },
    });

    useAuthStore.setState({
      status: 'bootstrapping',
      isAuthenticated: false,
      user: null,
      accessToken: null,
    });

    const initializeSpy = vi.spyOn(useAuthStore.getState(), 'initialize');
    const { result } = renderHook(() => useRedirectRealUserToHome());
    await act(async () => {});

    expect(initializeSpy).toHaveBeenCalledWith({ skipRemoteCheck: true });
    expect(refreshMock).not.toHaveBeenCalled();
    expect(replaceMock).not.toHaveBeenCalled();
    expect(result.current).toBe(false);
    initializeSpy.mockRestore();

    await act(async () => {
      await useAuthStore.getState().login('alice', 'password123');
    });

    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().accessToken).toBe('relogin-token');
  });

  it('带 ?logout=0 时不作为登出流，正常执行远端认证引导', async () => {
    setMockUrl('http://localhost:3030/login?logout=0');
    refreshMock.mockResolvedValueOnce({
      success: true,
      data: {
        user: { id: 'u9', username: 'bob', role: 'user' },
        accessToken: 'still-active',
      },
    });

    useAuthStore.setState({
      status: 'bootstrapping',
      isAuthenticated: false,
      user: null,
      accessToken: null,
    });
    const initializeSpy = vi.spyOn(useAuthStore.getState(), 'initialize');

    const { result } = renderHook(() => useRedirectRealUserToHome());
    await act(async () => {});

    expect(initializeSpy).toHaveBeenCalledWith();
    await waitFor(() => expect(replaceMock).toHaveBeenCalledWith('/chat'));
    expect(result.current).toBe(true);
    initializeSpy.mockRestore();
  });

  it('解析 URL 查询参数异常时回退为非登出流并正常执行认证引导', async () => {
    const OriginalURLSearchParams = globalThis.URLSearchParams;
    vi.stubGlobal(
      'URLSearchParams',
      class {
        constructor() {
          throw new Error('search parse failed');
        }
      }
    );

    try {
      useAuthStore.setState({
        status: 'bootstrapping',
        isAuthenticated: false,
        user: null,
        accessToken: null,
      });
      refreshMock.mockImplementationOnce(() => createPendingRefresh());
      const initializeSpy = vi.spyOn(useAuthStore.getState(), 'initialize');

      const { result } = renderHook(() => useRedirectRealUserToHome());
      await act(async () => {});

      expect(initializeSpy).toHaveBeenCalledWith();
      expect(result.current).toBe(true);
      initializeSpy.mockRestore();
    } finally {
      vi.stubGlobal('URLSearchParams', OriginalURLSearchParams);
    }
  });

  it('SSR 首帧与带 redirect 参数的客户端水合首帧一致，不产生 hydration 错误', async () => {
    refreshMock.mockImplementation(() => createPendingRefresh());
    useAuthStore.setState({
      status: 'bootstrapping',
      isAuthenticated: false,
      user: null,
      accessToken: null,
    });

    const originalWindow = globalThis.window;
    vi.stubGlobal('window', undefined);
    const serverHtml = renderToString(<HydrationProbe />);
    vi.stubGlobal('window', originalWindow);

    expect(serverHtml).toContain('spinner');

    setMockUrl('http://localhost:3030/login?redirect=%2Fknowledge');

    const container = document.createElement('div');
    container.innerHTML = serverHtml;
    const hydrationErrors: unknown[] = [];
    let root: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      root = hydrateRoot(container, <HydrationProbe />, {
        onRecoverableError: (error) => hydrationErrors.push(error),
        onUncaughtError: (error) => hydrationErrors.push(error),
      });
    });

    expect(
      hydrationErrors.filter((error) =>
        String(error).includes('Hydration failed because the server rendered')
      )
    ).toHaveLength(0);

    act(() => root?.unmount());
  });

  it('认证服务暂时故障（首次引导 503 → unverified）：照常显示表单、不自动重试，表单 login 成功后绝不触发第二次自动跳转', async () => {
    setMockUrl('http://localhost:3030/login?redirect=%2Fhistory');
    refreshMock.mockRejectedValueOnce(
      new AuthApiError('服务暂时不可用', { status: 503, kind: 'transient' })
    );
    loginMock.mockResolvedValueOnce({
      success: true,
      data: {
        user: { id: 'u3', username: 'alice', role: 'user', email: null, name: null, avatar: null, emailVerified: null },
        accessToken: 'login-after-unverified-token',
      },
    });

    useAuthStore.setState({
      status: 'bootstrapping',
      isAuthenticated: false,
      user: null,
      accessToken: null,
      ownerUserId: null,
      identityChangeReason: null,
    });

    const { result, rerender } = renderHook(() => useRedirectRealUserToHome());
    await act(async () => {});
    rerender();

    expect(useAuthStore.getState().status).toBe('unverified');
    expect(result.current).toBe(false);
    expect(refreshMock).toHaveBeenCalledTimes(1);
    expect(replaceMock).not.toHaveBeenCalled();

    // 用户在登录表单提交账密登录成功：Hook 不额外自动跳转，只由表单自身的跳转逻辑跳一次
    await act(async () => {
      await useAuthStore.getState().login('alice', 'password123');
    });
    rerender();

    expect(useAuthStore.getState().status).toBe('ready');
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().ownerUserId).toBe('u3');
    expect(result.current).toBe(false);
    expect(replaceMock).not.toHaveBeenCalled();
  });

  it('unverified 状态下已挂载登录页收到已登录结论也不自动跳走（初始门禁已让位于手动表单）', async () => {
    setMockUrl('http://localhost:3030/login');
    useAuthStore.setState({
      status: 'unverified',
      isAuthenticated: false,
      user: null,
      accessToken: null,
      ownerUserId: null,
      identityChangeReason: null,
    });

    const { result } = renderHook(() => useRedirectRealUserToHome());
    await act(async () => {});

    expect(result.current).toBe(false);
    expect(refreshMock).not.toHaveBeenCalled();
    expect(replaceMock).not.toHaveBeenCalled();
  });
});
