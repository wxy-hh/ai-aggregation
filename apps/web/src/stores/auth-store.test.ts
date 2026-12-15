import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthApiError } from '@/lib/api/auth';
import {
  createAuthStore,
  ensureValidAccessToken,
  useAuthStore,
  type AuthStatus,
} from './auth-store';

const refreshMock = vi.fn();
const getMeMock = vi.fn();
const loginMock = vi.fn();
const registerMock = vi.fn();
const logoutMock = vi.fn();

vi.mock('@/lib/api/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/auth')>();
  return {
    ...actual,
    authApi: {
      refresh: (...args: unknown[]) => refreshMock(...args),
      getMe: (...args: unknown[]) => getMeMock(...args),
      login: (...args: unknown[]) => loginMock(...args),
      register: (...args: unknown[]) => registerMock(...args),
      logout: (...args: unknown[]) => logoutMock(...args),
      forgotPassword: vi.fn(),
      resetPassword: vi.fn(),
    },
  };
});

const TEST_USER = {
  id: 'u1',
  username: 'test_user',
  email: 'test@example.com',
  name: '测试用户',
  avatar: null,
  role: 'user' as const,
  tokens: 20000,
  memorySearchEnabled: false,
  emailVerified: null,
};

function guardWouldRedirect(status: AuthStatus, isAuthenticated: boolean) {
  return status === 'ready' && !isAuthenticated;
}

describe('auth-store 会话深模块（无 localStorage 持久化 · 瞬态容错 · 原子状态收敛）', () => {
  beforeEach(() => {
    localStorage.clear();
    for (const mock of [refreshMock, getMeMock, loginMock, registerMock, logoutMock]) {
      mock.mockReset();
    }
  });

  it('初始状态为 bootstrapping 且不从 localStorage 读取伪登录快照', () => {
    localStorage.setItem(
      'ai-app-auth',
      JSON.stringify({ state: { user: TEST_USER, isAuthenticated: true }, version: 1 })
    );

    const store = createAuthStore({ enableCrossTabSync: false });
    expect(store.getState().status).toBe('bootstrapping');
    expect(store.getState().isAuthenticated).toBe(false);
    expect(store.getState().user).toBeNull();
  });

  it('无有效会话凭据时（401），initialize 置为 ready 且未登录并清理历史 localStorage 键', async () => {
    localStorage.setItem('ai-app-auth', 'legacy-dirty-snapshot');
    refreshMock.mockRejectedValue(
      new AuthApiError('缺少刷新令牌', { status: 401, kind: 'unauthorized' })
    );

    const store = createAuthStore({ enableCrossTabSync: false });
    await store.getState().initialize();

    expect(store.getState().status).toBe('ready');
    expect(store.getState().isAuthenticated).toBe(false);
    expect(store.getState().user).toBeNull();
    expect(localStorage.getItem('ai-app-auth')).toBeNull();
    expect(guardWouldRedirect(store.getState().status, store.getState().isAuthenticated)).toBe(true);
  });

  it('/refresh 一步返回 user 与 accessToken：initialize 仅 1 RTT 完成引导，无需再调用 getMe', async () => {
    refreshMock.mockResolvedValue({
      success: true,
      data: { accessToken: 'valid-token', user: TEST_USER },
    });

    const store = createAuthStore({ enableCrossTabSync: false });
    await store.getState().initialize();

    expect(refreshMock).toHaveBeenCalledTimes(1);
    expect(getMeMock).not.toHaveBeenCalled();
    expect(store.getState().status).toBe('ready');
    expect(store.getState().isAuthenticated).toBe(true);
    expect(store.getState().user?.username).toBe('test_user');
    expect(store.getState().accessToken).toBe('valid-token');
  });

  it('login 与 register 原子置 status 为 ready，且绝不写入 localStorage', async () => {
    loginMock.mockResolvedValue({
      success: true,
      data: { user: TEST_USER, accessToken: 'secret-token' },
    });

    const store = createAuthStore({ enableCrossTabSync: false });
    await store.getState().login('test_user', 'password123');

    expect(store.getState().status).toBe('ready');
    expect(store.getState().isAuthenticated).toBe(true);
    expect(store.getState().accessToken).toBe('secret-token');
    expect(localStorage.getItem('ai-app-auth')).toBeNull();

    // 已登录态紧接着调用 initialize 不再重复请求 /refresh
    await store.getState().initialize();
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it('运行期刷新遇到瞬态故障（503/超时）不清除已登录状态，遇到 401/403 才清空会话', async () => {
    loginMock.mockResolvedValue({
      success: true,
      data: { user: TEST_USER, accessToken: 'old-token' },
    });
    const store = createAuthStore({ enableCrossTabSync: false });
    await store.getState().login('test_user', 'password123');

    refreshMock.mockRejectedValueOnce(
      new AuthApiError('网络超时', { status: null, kind: 'transient' })
    );
    const transientRes = await store.getState().refreshSession();
    expect(transientRes).toMatchObject({ ok: false, reason: 'transient' });
    expect(store.getState().isAuthenticated).toBe(true);
    expect(store.getState().user?.id).toBe('u1');

    refreshMock.mockRejectedValueOnce(
      new AuthApiError('账号已停用', { status: 403, kind: 'forbidden' })
    );
    const forbiddenRes = await store.getState().refreshSession();
    expect(forbiddenRes).toMatchObject({ ok: false, reason: 'forbidden' });
    expect(store.getState().isAuthenticated).toBe(false);
    expect(store.getState().user).toBeNull();
  });

  it('并发多次 refreshSession 合并为唯一在途请求', async () => {
    let release!: () => void;
    refreshMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              success: true,
              data: { accessToken: 'shared-token', user: TEST_USER },
            });
        })
    );

    const store = createAuthStore({ enableCrossTabSync: false });
    const p1 = store.getState().refreshSession();
    const p2 = store.getState().refreshSession();

    expect(refreshMock).toHaveBeenCalledTimes(1);
    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toMatchObject({ ok: true, accessToken: 'shared-token' });
    expect(r2).toMatchObject({ ok: true, accessToken: 'shared-token' });
  });

  it('logout 立即同步清空内存并跳 /login?logout=1', async () => {
    logoutMock.mockResolvedValue({ success: true });
    const originalLocation = window.location;
    delete (window as unknown as { location?: unknown }).location;
    window.location = { href: '' } as unknown as string & Location;

    try {
      const store = createAuthStore({ enableCrossTabSync: false });
      store.setState({
        user: TEST_USER,
        accessToken: 'token',
        isAuthenticated: true,
        status: 'ready',
      });

      await store.getState().logout();

      expect(store.getState().isAuthenticated).toBe(false);
      expect(store.getState().user).toBeNull();
      expect(store.getState().accessToken).toBeNull();
      expect(window.location.href).toBe('/login?logout=1');
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
    }
  });

  it('BroadcastChannel 跨标签页登出同步：另一标签页收到 LOGOUT 立即清空内存态', async () => {
    const storeA = createAuthStore();
    const storeB = createAuthStore();

    storeB.setState({
      user: TEST_USER,
      accessToken: 'tab-b-token',
      isAuthenticated: true,
      status: 'ready',
    });

    storeA.getState().expireSession();
    // 原先未认证时直接发送的 BroadcastChannel 只在有效态才广播；模拟 storeA 也持有会话后登出
    storeA.setState({
      user: TEST_USER,
      accessToken: 'tab-a-token',
      isAuthenticated: true,
      status: 'ready',
    });
    storeA.getState().expireSession();

    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(storeB.getState().isAuthenticated).toBe(false);
    expect(storeB.getState().accessToken).toBeNull();
  });

  it('运行期 refreshSession 收到 401/403 时，即使先清本页状态也必须通过 BroadcastChannel 通知其余标签页登出，但未登录引导 401 不误广播', async () => {
    const storeA = createAuthStore();
    const storeB = createAuthStore();

    storeB.setState({
      user: TEST_USER as never,
      accessToken: 'tab-b-token',
      isAuthenticated: true,
      status: 'ready',
    });

    // 1. storeA 原本未登录（仅匿名首次探测遇到 401）：绝不误广播 LOGOUT 踢下线已登录的 storeB
    refreshMock.mockRejectedValueOnce(
      new AuthApiError('缺少刷新令牌', { status: 401, kind: 'unauthorized' })
    );
    await storeA.getState().refreshSession();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(storeB.getState().isAuthenticated).toBe(true);

    // 2. storeA 原本处于已登录态（仅 isAuthenticated=true 且 accessToken=null 也应算持有会话）：遇到 401 必须广播踢出 storeB
    storeA.setState({
      user: TEST_USER as never,
      accessToken: null,
      isAuthenticated: true,
      status: 'ready',
    });
    refreshMock.mockRejectedValueOnce(
      new AuthApiError('令牌已吊销', { status: 401, kind: 'unauthorized' })
    );
    await storeA.getState().refreshSession();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(storeA.getState().isAuthenticated).toBe(false);
    expect(storeB.getState().isAuthenticated).toBe(false);
    expect(storeB.getState().accessToken).toBeNull();

    // 3. storeA 仅残留 accessToken，refresh 遇 403 forbidden 同样广播同步登出 storeB
    storeB.setState({
      user: TEST_USER as never,
      accessToken: 'tab-b-token-2',
      isAuthenticated: true,
      status: 'ready',
    });
    storeA.setState({
      user: null,
      accessToken: 'stale-only-token',
      isAuthenticated: false,
      status: 'ready',
    });
    refreshMock.mockRejectedValueOnce(
      new AuthApiError('账号已停用', { status: 403, kind: 'forbidden' })
    );
    await storeA.getState().refreshSession();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(storeB.getState().isAuthenticated).toBe(false);
  });

  it('ensureValidAccessToken 识别残缺 JWT 与已过期 JWT 并发起刷新，同时复用未过期的合法无 exp JWT', async () => {
    const originalAtob = globalThis.atob;
    const atobSpy = vi.fn((val: string) => originalAtob(val));
    vi.stubGlobal('atob', atobSpy);

    try {
      // 只有 2 段、但第 2 段自带远未过期 exp（9999999999）的残缺 token 必须视为无效并发起刷新
      const twoPartTokenWithFutureExp = 'header.eyJleHAiOjk5OTk5OTk5OTl9';
      useAuthStore.setState({
        status: 'ready',
        isAuthenticated: true,
        user: TEST_USER as never,
        accessToken: twoPartTokenWithFutureExp,
      });
      refreshMock.mockResolvedValueOnce({
        success: true,
        data: { accessToken: 'repaired-jwt', user: TEST_USER },
      });

      expect(await ensureValidAccessToken()).toBe('repaired-jwt');
      expect(refreshMock).toHaveBeenCalledTimes(1);

      // 合法 3 段但 exp 已过期的 JWT 必须经过 atob 解析 exp 并触发刷新
      const expiredThreePartJwt = `header.${Buffer.from(JSON.stringify({ exp: 1 })).toString('base64url')}.sig`;
      refreshMock.mockReset();
      refreshMock.mockResolvedValueOnce({
        success: true,
        data: { accessToken: 'renewed-jwt', user: TEST_USER },
      });
      useAuthStore.setState({
        status: 'ready',
        isAuthenticated: true,
        user: TEST_USER as never,
        accessToken: expiredThreePartJwt,
      });

      expect(await ensureValidAccessToken()).toBe('renewed-jwt');
      expect(atobSpy).toHaveBeenCalled();
      expect(refreshMock).toHaveBeenCalledTimes(1);

      // 完整 3 段但未声明 exp 的 JWT 直接复用，不触发多余刷新
      refreshMock.mockReset();
      useAuthStore.setState({
        status: 'ready',
        isAuthenticated: true,
        user: TEST_USER as never,
        accessToken: 'header.e30.signature',
      });
      expect(await ensureValidAccessToken()).toBe('header.e30.signature');
      expect(refreshMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
