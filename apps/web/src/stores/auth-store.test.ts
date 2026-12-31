import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

const OTHER_USER = {
  ...TEST_USER,
  id: 'u2',
  username: 'other_user',
  name: '另一用户',
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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

  describe('会话代次与迟到刷新边界（US-4 / US-5）', () => {
    it('同账号刷新续期不递增代次，登出与显式换人登录递增代次', async () => {
      const store = createAuthStore({ enableCrossTabSync: false });
      store.setState({
        user: TEST_USER,
        accessToken: 'old-token',
        isAuthenticated: true,
        status: 'ready',
      });
      const initialEpoch = store.getState().sessionEpoch;

      refreshMock.mockResolvedValueOnce({
        success: true,
        data: { accessToken: 'renewed-token', user: TEST_USER },
      });
      await store.getState().refreshSession();
      expect(store.getState().sessionEpoch).toBe(initialEpoch);

      loginMock.mockResolvedValueOnce({
        success: true,
        data: { user: TEST_USER, accessToken: 'relogin-token' },
      });
      await store.getState().login('test_user', 'password123');
      expect(store.getState().sessionEpoch).toBeGreaterThan(initialEpoch);

      const afterReloginEpoch = store.getState().sessionEpoch;
      store.getState().expireSession();
      expect(store.getState().sessionEpoch).toBeGreaterThan(afterReloginEpoch);
    });

    it('登出后旧刷新迟到成功不写回令牌、不恢复已登出状态', async () => {
      const pending = deferred<{ success: boolean; data: { accessToken: string; user: typeof TEST_USER } }>();
      refreshMock.mockReturnValueOnce(pending.promise);
      logoutMock.mockResolvedValue({ success: true });

      const store = createAuthStore({ enableCrossTabSync: false });
      store.setState({
        user: TEST_USER,
        accessToken: 'token-a',
        isAuthenticated: true,
        status: 'ready',
      });
      const originalLocation = window.location;
      delete (window as unknown as { location?: unknown }).location;
      window.location = { href: '' } as unknown as string & Location;

      try {
        const refreshPromise = store.getState().refreshSession();
        await store.getState().logout();
        pending.resolve({
          success: true,
          data: { accessToken: 'late-token-a', user: TEST_USER },
        });
        const result = await refreshPromise;

        expect(result.ok).toBe(false);
        expect(store.getState().isAuthenticated).toBe(false);
        expect(store.getState().user).toBeNull();
        expect(store.getState().accessToken).toBeNull();
      } finally {
        Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
      }
    });

    it('换人后旧刷新迟到成功与迟到 401 均不影响新账号，也不广播 LOGOUT 误伤其他标签页', async () => {
      const storeB = createAuthStore();
      storeB.setState({
        user: OTHER_USER as never,
        accessToken: 'tab-b-token-b',
        isAuthenticated: true,
        status: 'ready',
      });

      const storeA = createAuthStore();
      storeA.setState({
        user: TEST_USER,
        accessToken: 'token-a',
        isAuthenticated: true,
        status: 'ready',
      });

      // 1. 迟到成功不写回
      const lateSuccess = deferred<{ success: boolean; data: { accessToken: string; user: typeof TEST_USER } }>();
      refreshMock.mockReturnValueOnce(lateSuccess.promise);
      const p1 = storeA.getState().refreshSession();

      loginMock.mockResolvedValueOnce({
        success: true,
        data: { user: OTHER_USER, accessToken: 'token-b' },
      });
      await storeA.getState().login('other_user', 'password456');

      lateSuccess.resolve({ success: true, data: { accessToken: 'late-token-a', user: TEST_USER } });
      expect((await p1).ok).toBe(false);
      expect(storeA.getState().user?.id).toBe('u2');
      expect(storeA.getState().accessToken).toBe('token-b');

      // 2. 迟到 401 不清新会话、不广播 LOGOUT
      const late401 = deferred<never>();
      refreshMock.mockReturnValueOnce(late401.promise);
      const p2 = storeA.getState().refreshSession();

      loginMock.mockResolvedValueOnce({
        success: true,
        data: { user: OTHER_USER, accessToken: 'token-b2' },
      });
      await storeA.getState().login('other_user', 'password456');

      late401.reject(new AuthApiError('旧令牌失效', { status: 401, kind: 'unauthorized' }));
      expect((await p2).ok).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(storeA.getState().user?.id).toBe('u2');
      expect(storeA.getState().accessToken).toBe('token-b2');
      expect(storeA.getState().isAuthenticated).toBe(true);
      expect(storeB.getState().isAuthenticated).toBe(true);
      expect(storeB.getState().accessToken).toBe('tab-b-token-b');
    });

    it('单飞刷新不跨代次复用：登出或换人后的新调用方拿到新刷新而非旧在途 Promise', async () => {
      const first = deferred<{ success: boolean; data: { accessToken: string; user: typeof TEST_USER } }>();
      refreshMock.mockReturnValueOnce(first.promise);
      const store = createAuthStore({ enableCrossTabSync: false });
      store.setState({
        user: TEST_USER,
        accessToken: 'token-a',
        isAuthenticated: true,
        status: 'ready',
      });

      const oldCall = store.getState().refreshSession();

      loginMock.mockResolvedValueOnce({
        success: true,
        data: { user: OTHER_USER, accessToken: 'token-b' },
      });
      await store.getState().login('other_user', 'password456');

      refreshMock.mockResolvedValueOnce({
        success: true,
        data: { accessToken: 'fresh-token-b', user: OTHER_USER },
      });
      const newCall = store.getState().refreshSession();
      // 先释放旧在途请求，确保复用旧 Promise 的错误实现以断言失败暴露而非超时
      first.resolve({ success: true, data: { accessToken: 'late-token-a', user: TEST_USER } });
      const [oldResult, newResult] = await Promise.all([oldCall, newCall]);

      expect(refreshMock).toHaveBeenCalledTimes(2);
      expect(oldResult.ok).toBe(false);
      expect(newResult).toMatchObject({ ok: true, accessToken: 'fresh-token-b' });
      expect(store.getState().accessToken).toBe('fresh-token-b');
    });

    it('引导刷新在途时用户显式登录乙，旧引导刷新迟到 401 或 transient 都不清乙会话', async () => {
      // 1. 旧引导刷新迟到 401
      const boot401 = deferred<never>();
      refreshMock.mockReturnValueOnce(boot401.promise);
      loginMock.mockResolvedValueOnce({
        success: true,
        data: { user: OTHER_USER, accessToken: 'token-b' },
      });

      const storeA = createAuthStore({ enableCrossTabSync: false });
      const initA = storeA.getState().initialize();
      await storeA.getState().login('other_user', 'password456');
      boot401.reject(new AuthApiError('引导 Cookie 已失效', { status: 401, kind: 'unauthorized' }));
      await initA;

      expect(storeA.getState().isAuthenticated).toBe(true);
      expect(storeA.getState().user?.id).toBe('u2');
      expect(storeA.getState().accessToken).toBe('token-b');

      // 2. 旧引导刷新迟到 transient 503：initialize 不得把已建立的新会话置空
      const boot503 = deferred<never>();
      refreshMock.mockReturnValueOnce(boot503.promise);
      loginMock.mockResolvedValueOnce({
        success: true,
        data: { user: OTHER_USER, accessToken: 'token-b3' },
      });

      const storeB = createAuthStore({ enableCrossTabSync: false });
      const initB = storeB.getState().initialize();
      await storeB.getState().login('other_user', 'password456');
      boot503.reject(new AuthApiError('服务暂时不可用', { status: 503, kind: 'transient' }));
      await initB;

      expect(storeB.getState().isAuthenticated).toBe(true);
      expect(storeB.getState().user?.id).toBe('u2');
      expect(storeB.getState().accessToken).toBe('token-b3');
      expect(storeB.getState().status).toBe('ready');
    });

    it('fetchUser 的 /me 迟到结果不覆盖已切换的新账号，迟到 401 也不误清新账号会话', async () => {
      const meLate = deferred<{ success: boolean; data: { user: typeof TEST_USER } }>();
      getMeMock.mockReturnValueOnce(meLate.promise);

      const store = createAuthStore({ enableCrossTabSync: false });
      store.setState({
        user: TEST_USER,
        accessToken: 'token-a',
        isAuthenticated: true,
        status: 'ready',
      });

      const fetchUserPromise = store.getState().fetchUser();

      loginMock.mockResolvedValueOnce({
        success: true,
        data: { user: OTHER_USER, accessToken: 'token-b' },
      });
      await store.getState().login('other_user', 'password456');

      meLate.resolve({ success: true, data: { user: TEST_USER } });
      await fetchUserPromise;

      expect(store.getState().user?.id).toBe('u2');
      expect(store.getState().accessToken).toBe('token-b');

      // 迟到 401 分支：先挂起旧 getMe，再换号，再返回 401
      const meLate401 = deferred<never>();
      getMeMock.mockReturnValueOnce(meLate401.promise);
      const fetchUser401Promise = store.getState().fetchUser();

      loginMock.mockResolvedValueOnce({
        success: true,
        data: { user: OTHER_USER, accessToken: 'token-b2' },
      });
      await store.getState().login('other_user', 'password456');

      meLate401.reject(new AuthApiError('令牌过期', { status: 401, kind: 'unauthorized' }));
      await fetchUser401Promise;

      expect(store.getState().user?.id).toBe('u2');
      expect(store.getState().accessToken).toBe('token-b2');
      expect(store.getState().isAuthenticated).toBe(true);
    });

    it('收到他人 SESSION_ACTIVE 广播：有归属时整页跳 /chat 且不刷新；同账号广播不跳转也不递增代次', async () => {
      const bus = installIsolatedBroadcastChannel();
      const originalLocation = window.location;
      const loc = mockBrowserLocation();
      const store = createAuthStore();
      store.setState({
        user: TEST_USER,
        ownerUserId: 'u1',
        accessToken: 'token-a',
        isAuthenticated: true,
        status: 'ready',
      });
      const initialEpoch = store.getState().sessionEpoch;

      try {
        bus.emitToLast({ type: 'SESSION_ACTIVE', userId: 'u2' });

        expect(store.getState().sessionEpoch).toBeGreaterThan(initialEpoch);
        expect(loc.replace).toHaveBeenCalledWith('/chat');
        expect(refreshMock).not.toHaveBeenCalled();

        // 同账号 SESSION_ACTIVE 不跳转、不递增代次
        const loc2 = mockBrowserLocation();
        const store2 = createAuthStore();
        store2.setState({ user: TEST_USER, ownerUserId: 'u1', accessToken: 'token-a', isAuthenticated: true, status: 'ready' });
        const epochAfterSwitch = store2.getState().sessionEpoch;
        bus.emitToLast({ type: 'SESSION_ACTIVE', userId: 'u1' });

        expect(loc2.replace).not.toHaveBeenCalled();
        expect(store2.getState().sessionEpoch).toBe(epochAfterSwitch);
      } finally {
        vi.unstubAllGlobals();
        Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
      }
    });

    it('收到跨标签页 LOGOUT 广播后，在途刷新迟到成功不写回也不恢复登录', async () => {
      const pending = deferred<{ success: boolean; data: { accessToken: string; user: typeof TEST_USER } }>();
      refreshMock.mockReturnValueOnce(pending.promise);

      const store = createAuthStore();
      store.setState({
        user: TEST_USER as never,
        accessToken: 'token-a',
        isAuthenticated: true,
        status: 'ready',
      });

      const refreshPromise = store.getState().refreshSession();
      const sender = new BroadcastChannel('ai-aggregation-auth-sync');
      sender.postMessage({ type: 'LOGOUT' });
      await new Promise((resolve) => setTimeout(resolve, 30));
      sender.close();

      expect(store.getState().isAuthenticated).toBe(false);

      pending.resolve({ success: true, data: { accessToken: 'late-token-a', user: TEST_USER } });
      expect((await refreshPromise).ok).toBe(false);
      expect(store.getState().isAuthenticated).toBe(false);
      expect(store.getState().accessToken).toBeNull();
    });

    it('ensureValidAccessToken 在刷新在途期间换人时返回 null，不返回新账号令牌', async () => {
      const pending = deferred<{ success: boolean; data: { accessToken: string; user: typeof TEST_USER } }>();
      refreshMock.mockReturnValueOnce(pending.promise);
      useAuthStore.setState({
        user: TEST_USER as never,
        accessToken: 'expired-token',
        isAuthenticated: true,
        status: 'ready',
      });

      const tokenPromise = ensureValidAccessToken();
      useAuthStore.getState().expireSession();
      pending.resolve({ success: true, data: { accessToken: 'late-token', user: TEST_USER } });

      expect(await tokenPromise).toBeNull();
      useAuthStore.setState({ status: 'ready' });
    });
  });
});

const CITATION_RETURN_KEY = 'ai-agg:citation-return-state:v1';

function mockBrowserLocation(url = 'http://localhost:3030/profile?tab=usage') {
  const parsed = new URL(url);
  const loc = {
    pathname: parsed.pathname,
    search: parsed.search,
    href: parsed.href,
    replace: vi.fn((nextUrl: string) => {
      const next = new URL(nextUrl, parsed.origin);
      loc.pathname = next.pathname;
      loc.search = next.search;
      loc.href = nextUrl.startsWith('http') ? nextUrl : `${next.pathname}${next.search}`;
    }),
    assign: vi.fn(),
  };
  delete (window as unknown as { location?: unknown }).location;
  window.location = loc as unknown as string & Location;
  return loc;
}

/** 极简模拟广播通道：每条测试内只向指定 store 的实例手动投递，避免全局残留监听器串扰 */
function installIsolatedBroadcastChannel() {
  const channels: Array<{
    postMessage: ReturnType<typeof vi.fn>;
    addEventListener: (type: string, cb: (event: MessageEvent) => void) => void;
    close: () => void;
    emit: (data: unknown) => void;
  }> = [];
  class FakeBroadcastChannel {
    private listeners: Array<(event: MessageEvent) => void> = [];
    postMessage = vi.fn();
    constructor() {
      channels.push({
        postMessage: this.postMessage,
        addEventListener: (_type, cb) => this.listeners.push(cb),
        close: () => {},
        emit: (data) => this.listeners.forEach((cb) => cb({ data } as MessageEvent)),
      });
    }
    addEventListener(type: string, cb: (event: MessageEvent) => void) {
      if (type === 'message') this.listeners.push(cb);
    }
    close() {}
  }
  vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
  return {
    emitToLast: (data: unknown) => channels[channels.length - 1]?.emit(data),
    emitAll: (data: unknown) => channels.forEach((c) => c.emit(data)),
  };
}

describe('页面归属与身份变化整页跳转（US-3 / 工单 02）', () => {
  const originalLocation = window.location;

  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    for (const mock of [refreshMock, getMeMock, loginMock, registerMock, logoutMock]) {
      mock.mockReset();
    }
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    useAuthStore.setState({
      ownerUserId: null,
      identityChangeReason: null,
      user: null,
      accessToken: null,
      isAuthenticated: false,
      status: 'ready',
      sessionEpoch: 0,
    });
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  });

  it('首次成功认证建立 ownerUserId 后不再改变，同账号续期不跳转也不写提示', async () => {
    const loc = mockBrowserLocation();
    refreshMock.mockResolvedValueOnce({
      success: true,
      data: { accessToken: 'token-a', user: TEST_USER },
    });
    const store = createAuthStore({ enableCrossTabSync: false });
    await store.getState().initialize();

    expect(store.getState().ownerUserId).toBe('u1');

    refreshMock.mockResolvedValueOnce({
      success: true,
      data: { accessToken: 'token-a2', user: TEST_USER },
    });
    await store.getState().refreshSession();
    expect(store.getState().ownerUserId).toBe('u1');
    expect(store.getState().isAuthenticated).toBe(true);
    expect(loc.replace).not.toHaveBeenCalled();
    expect(window.location.href).toBe('http://localhost:3030/profile?tab=usage');
    expect(sessionStorage.getItem('ai-agg:auth-redirect-notice')).toBeNull();
  });

  it('skipRemoteCheck 初始化不建立归属、不触发身份变化跳转', async () => {
    const loc = mockBrowserLocation('http://localhost:3030/login?logout=1');
    const store = createAuthStore({ enableCrossTabSync: false });
    await store.getState().initialize({ skipRemoteCheck: true });

    expect(store.getState().ownerUserId).toBeNull();
    expect(store.getState().isAuthenticated).toBe(false);
    expect(refreshMock).not.toHaveBeenCalled();
    expect(loc.replace).not.toHaveBeenCalled();
  });

  it('刷新返回另一账号时不写入乙、清掉本页身份并整页跳 /chat，清除引用返回位置且写入一次性中文提示', async () => {
    const loc = mockBrowserLocation();
    sessionStorage.setItem(CITATION_RETURN_KEY, JSON.stringify({ conversationId: 'c1', scrollTop: 10 }));
    const store = createAuthStore({ enableCrossTabSync: false });
    store.setState({
      user: TEST_USER,
      ownerUserId: 'u1',
      accessToken: 'token-a',
      isAuthenticated: true,
      status: 'ready',
    });

    refreshMock.mockResolvedValueOnce({
      success: true,
      data: { accessToken: 'token-b', user: OTHER_USER },
    });
    const res = await store.getState().refreshSession();

    expect(res.ok).toBe(false);
    expect(store.getState().user?.id ?? null).not.toBe('u2');
    expect(store.getState().accessToken).not.toBe('token-b');
    expect(store.getState().isAuthenticated).toBe(false);
    expect(loc.replace).toHaveBeenCalledTimes(1);
    expect(loc.replace).toHaveBeenCalledWith('/chat');
    expect(window.location.href).toBe('/chat');
    expect(sessionStorage.getItem(CITATION_RETURN_KEY)).toBeNull();
    expect(sessionStorage.getItem('ai-agg:auth-redirect-notice')).toBeTruthy();

    // 防二次跳转：再次触发换号或登出均不再重复跳转
    await store.getState().refreshSession();
    store.getState().expireSession();
    expect(loc.replace).toHaveBeenCalledTimes(1);
  });

  it('login / register / fetchUser 返回他人时不写入且整页跳 /chat', async () => {
    // login 返回他人
    const locLogin = mockBrowserLocation();
    loginMock.mockResolvedValueOnce({ success: true, data: { user: OTHER_USER, accessToken: 'token-b' } });
    const storeLogin = createAuthStore({ enableCrossTabSync: false });
    storeLogin.setState({ user: TEST_USER, ownerUserId: 'u1', accessToken: 'token-a', isAuthenticated: true, status: 'ready' });
    await storeLogin.getState().login('other_user', 'password123');
    expect(storeLogin.getState().user?.id ?? null).not.toBe('u2');
    expect(storeLogin.getState().accessToken).not.toBe('token-b');
    expect(storeLogin.getState().isAuthenticated).toBe(false);
    expect(storeLogin.getState().ownerUserId).toBe('u1');
    expect(locLogin.replace).toHaveBeenCalledTimes(1);
    expect(locLogin.replace).toHaveBeenCalledWith('/chat');

    // register 返回他人
    const locRegister = mockBrowserLocation();
    registerMock.mockResolvedValueOnce({ success: true, data: { user: OTHER_USER, accessToken: 'token-b' } });
    const storeRegister = createAuthStore({ enableCrossTabSync: false });
    storeRegister.setState({ user: TEST_USER, ownerUserId: 'u1', accessToken: 'token-a', isAuthenticated: true, status: 'ready' });
    await storeRegister.getState().register({ username: 'other_user', password: 'password123' } as never);
    expect(storeRegister.getState().accessToken).not.toBe('token-b');
    expect(storeRegister.getState().isAuthenticated).toBe(false);
    expect(locRegister.replace).toHaveBeenCalledWith('/chat');

    // fetchUser (/me) 返回他人
    const locMe = mockBrowserLocation();
    getMeMock.mockResolvedValueOnce({ success: true, data: { user: OTHER_USER } });
    const storeMe = createAuthStore({ enableCrossTabSync: false });
    storeMe.setState({ user: TEST_USER, ownerUserId: 'u1', accessToken: 'token-a', isAuthenticated: true, status: 'ready' });
    await storeMe.getState().fetchUser();
    expect(storeMe.getState().user?.id ?? null).not.toBe('u2');
    expect(storeMe.getState().isAuthenticated).toBe(false);
    expect(locMe.replace).toHaveBeenCalledTimes(1);
    expect(locMe.replace).toHaveBeenCalledWith('/chat');
  });

  it('本页主动 logout：不提前跳转，等 logout 接口结束后跳 /login?logout=1 且不写提示', async () => {
    const loc = mockBrowserLocation();
    const logoutDeferred = deferred<{ success: boolean }>();
    logoutMock.mockReturnValueOnce(logoutDeferred.promise);
    const store = createAuthStore({ enableCrossTabSync: false });
    store.setState({ user: TEST_USER, ownerUserId: 'u1', accessToken: 'token-a', isAuthenticated: true, status: 'ready' });

    const p = store.getState().logout();
    expect(loc.replace).not.toHaveBeenCalled();

    logoutDeferred.resolve({ success: true });
    await p;

    expect(loc.replace).toHaveBeenCalledTimes(1);
    expect(loc.replace).toHaveBeenCalledWith('/login?logout=1');
    expect(window.location.href).toBe('/login?logout=1');
    expect(sessionStorage.getItem('ai-agg:auth-redirect-notice')).toBeNull();
    // 再次 expireSession 都不覆盖主动登出落点
    loc.replace.mockClear();
    store.getState().expireSession();
    expect(loc.replace).not.toHaveBeenCalled();
  });

  it('收到跨标签页 LOGOUT：有归属时清状态并跳带 logout=1 与来源路径的登录页（不等 refresh），无归属时不跳', async () => {
    const bus = installIsolatedBroadcastChannel();
    mockBrowserLocation();
    const store = createAuthStore();
    store.setState({ user: TEST_USER, ownerUserId: 'u1', accessToken: 'token-a', isAuthenticated: true, status: 'ready' });

    bus.emitToLast({ type: 'LOGOUT' });

    expect(store.getState().isAuthenticated).toBe(false);
    expect(window.location.href).toBe('/login?logout=1&redirect=%2Fprofile%3Ftab%3Dusage');
    expect(refreshMock).not.toHaveBeenCalled();

    // 无归属页面（如已在登录页）收到 LOGOUT 不跳转
    mockBrowserLocation('http://localhost:3030/login?logout=1');
    const anonStore = createAuthStore();
    bus.emitToLast({ type: 'LOGOUT' });
    expect(anonStore.getState().ownerUserId).toBeNull();
    expect(window.location.href).toBe('http://localhost:3030/login?logout=1');
  });

  it('收到他人 SESSION_ACTIVE 广播：有归属时立即跳 /chat 不等刷新；同账号 SESSION_ACTIVE 不跳转不递增代次', async () => {
    const bus = installIsolatedBroadcastChannel();
    mockBrowserLocation();
    const store = createAuthStore();
    store.setState({ user: TEST_USER, ownerUserId: 'u1', accessToken: 'token-a', isAuthenticated: true, status: 'ready' });

    bus.emitToLast({ type: 'SESSION_ACTIVE', userId: 'u2' });

    expect(refreshMock).not.toHaveBeenCalled();
    expect(window.location.href).toBe('/chat');
    expect(sessionStorage.getItem('ai-agg:auth-redirect-notice')).toBeTruthy();

    // 同账号 SESSION_ACTIVE：不跳转、不递增代次
    mockBrowserLocation();
    const store2 = createAuthStore();
    store2.setState({ user: TEST_USER, ownerUserId: 'u1', accessToken: 'token-a', isAuthenticated: true, status: 'ready' });
    const epoch = store2.getState().sessionEpoch;
    bus.emitToLast({ type: 'SESSION_ACTIVE', userId: 'u1' });

    expect(window.location.href).toBe('http://localhost:3030/profile?tab=usage');
    expect(store2.getState().sessionEpoch).toBe(epoch);
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it('本页刷新确认失效（401）有归属时跳携来源路径的登录页（不带 logout=1）并只跳一次', async () => {
    const loc = mockBrowserLocation();
    refreshMock.mockRejectedValue(new AuthApiError('令牌失效', { status: 401, kind: 'unauthorized' }));
    const store = createAuthStore({ enableCrossTabSync: false });
    store.setState({ user: TEST_USER, ownerUserId: 'u1', accessToken: 'token-a', isAuthenticated: true, status: 'ready' });

    const res = await store.getState().refreshSession();
    expect(res).toMatchObject({ ok: false, reason: 'unauthorized' });
    expect(store.getState().isAuthenticated).toBe(false);
    expect(window.location.href).toBe('/login?redirect=%2Fprofile%3Ftab%3Dusage');
    expect(loc.replace).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('ai-agg:auth-redirect-notice')).toBeTruthy();
  });

  it('ensureValidAccessToken 在已有 ownerUserId 且 !isAuthenticated（身份变化中）时返回 null 且不发起刷新', async () => {
    mockBrowserLocation();
    useAuthStore.setState({
      user: null,
      accessToken: null,
      ownerUserId: 'u1',
      isAuthenticated: false,
      status: 'ready',
    });
    try {
      expect(await ensureValidAccessToken()).toBeNull();
      expect(refreshMock).not.toHaveBeenCalled();
    } finally {
      useAuthStore.setState({ ownerUserId: null, user: null, accessToken: null, isAuthenticated: false, status: 'ready' });
    }
  });
});

describe('待核验状态与原地重试（US-6 · 工单 03）', () => {
  const originalLocation = window.location;

  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    for (const mock of [refreshMock, getMeMock, loginMock, registerMock, logoutMock]) {
      mock.mockReset();
    }
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  });

  it('首次引导 503/断网（transient）进入 unverified 且不落归属、不清会话代次、不被 finally 覆盖为 ready', async () => {
    mockBrowserLocation('http://localhost:3030/history');
    refreshMock.mockRejectedValueOnce(new AuthApiError('服务暂时不可用', { status: 503, kind: 'transient' }));

    const store = createAuthStore({ enableCrossTabSync: false });
    const initialEpoch = store.getState().sessionEpoch;
    await store.getState().initialize();

    expect(store.getState().status).toBe('unverified');
    expect(store.getState().isAuthenticated).toBe(false);
    expect(store.getState().user).toBeNull();
    expect(store.getState().accessToken).toBeNull();
    expect(store.getState().ownerUserId).toBeNull();
    expect(store.getState().identityChangeReason).toBeNull();
    expect(store.getState().sessionEpoch).toBe(initialEpoch);
    expect(guardWouldRedirect(store.getState().status, store.getState().isAuthenticated)).toBe(false);
  });

  it('unverified 状态下组件挂载调用 initialize() 不再发起远端刷新，force 或 retryVerification() 才重试且只增 1 次刷新', async () => {
    mockBrowserLocation('http://localhost:3030/history');
    refreshMock.mockRejectedValueOnce(new AuthApiError('服务暂时不可用', { status: 503, kind: 'transient' }));
    const store = createAuthStore({ enableCrossTabSync: false });

    await store.getState().initialize();
    expect(store.getState().status).toBe('unverified');
    expect(refreshMock).toHaveBeenCalledTimes(1);

    // 组件挂载触发的普通 initialize() 不得自动重试
    await store.getState().initialize();
    await store.getState().initialize();
    expect(refreshMock).toHaveBeenCalledTimes(1);

    // 手动重试仍 transient：留在 unverified，再点可再试
    refreshMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await store.getState().retryVerification();
    expect(refreshMock).toHaveBeenCalledTimes(2);
    expect(store.getState().status).toBe('unverified');
    expect(store.getState().isAuthenticated).toBe(false);

    // 服务恢复后重试成功：进入 ready 已认证并建立归属，停留在原 URL
    refreshMock.mockResolvedValueOnce({ success: true, data: { accessToken: 'token-ok', user: TEST_USER } });
    await store.getState().retryVerification();
    expect(refreshMock).toHaveBeenCalledTimes(3);
    expect(store.getState().status).toBe('ready');
    expect(store.getState().isAuthenticated).toBe(true);
    expect(store.getState().accessToken).toBe('token-ok');
    expect(store.getState().ownerUserId).toBe('u1');
    expect(window.location.href).toBe('http://localhost:3030/history');
  });

  it('首次引导 401/403 仍落 ready 未认证；unverified 下重试遇 401/403 回到 ready 未认证', async () => {
    mockBrowserLocation('http://localhost:3030/history');
    refreshMock.mockRejectedValueOnce(new AuthApiError('未登录', { status: 401, kind: 'unauthorized' }));
    const store401 = createAuthStore({ enableCrossTabSync: false });
    await store401.getState().initialize();
    expect(store401.getState().status).toBe('ready');
    expect(store401.getState().isAuthenticated).toBe(false);

    // unverified 下手动重试遇到 401：回到 ready 未认证（无归属不触发整页跳转）
    const storeRetry401 = createAuthStore({ enableCrossTabSync: false });
    refreshMock.mockRejectedValueOnce(new AuthApiError('503', { status: 503, kind: 'transient' }));
    await storeRetry401.getState().initialize();
    expect(storeRetry401.getState().status).toBe('unverified');

    refreshMock.mockRejectedValueOnce(new AuthApiError('未登录', { status: 401, kind: 'unauthorized' }));
    await storeRetry401.getState().retryVerification();
    expect(storeRetry401.getState().status).toBe('ready');
    expect(storeRetry401.getState().isAuthenticated).toBe(false);

    refreshMock.mockRejectedValueOnce(new AuthApiError('停用', { status: 403, kind: 'forbidden' }));
    const store403 = createAuthStore({ enableCrossTabSync: false });
    await store403.getState().initialize();
    expect(store403.getState().status).toBe('ready');
    expect(store403.getState().isAuthenticated).toBe(false);
  });

  it('unverified 页面（ownerUserId 为 null）收到 LOGOUT 广播不整页跳转，也不卡在 unverified', async () => {
    const bus = installIsolatedBroadcastChannel();
    mockBrowserLocation('http://localhost:3030/history');
    refreshMock.mockRejectedValueOnce(new AuthApiError('503', { status: 503, kind: 'transient' }));
    const store = createAuthStore();
    await store.getState().initialize();
    expect(store.getState().status).toBe('unverified');

    bus.emitToLast({ type: 'LOGOUT' });
    expect(store.getState().status).toBe('ready');
    expect(store.getState().isAuthenticated).toBe(false);
    expect(store.getState().identityChangeReason).toBeNull();
    expect(window.location.href).toBe('http://localhost:3030/history');
  });

  it('重试在途期间用户在登录表单登录成功，迟到的重试结果（成功或 transient）不覆盖新会话', async () => {
    mockBrowserLocation('http://localhost:3030/login');
    refreshMock.mockRejectedValueOnce(new AuthApiError('503', { status: 503, kind: 'transient' }));
    const store = createAuthStore({ enableCrossTabSync: false });
    await store.getState().initialize();
    expect(store.getState().status).toBe('unverified');

    const lateRetry = deferred<{ success: boolean; data: { accessToken: string; user: typeof OTHER_USER } }>();
    refreshMock.mockReturnValueOnce(lateRetry.promise);
    const retryPromise = store.getState().retryVerification();

    loginMock.mockResolvedValueOnce({
      success: true,
      data: { user: OTHER_USER, accessToken: 'manual-login-token' },
    });
    await store.getState().login('other_user', 'password456');

    lateRetry.resolve({ success: true, data: { accessToken: 'late-retry-token', user: TEST_USER } });
    const res = await retryPromise;

    expect(res).toMatchObject({ ok: false, reason: 'stale' });
    expect(store.getState().status).toBe('ready');
    expect(store.getState().isAuthenticated).toBe(true);
    expect(store.getState().accessToken).toBe('manual-login-token');
    expect(store.getState().ownerUserId).toBe('u2');
  });

  it('unverified 状态下任意路径的刷新成功都回到 ready（规格：任何一次刷新成功回到 ready）', async () => {
    mockBrowserLocation('http://localhost:3030/history');
    refreshMock.mockRejectedValueOnce(new AuthApiError('503', { status: 503, kind: 'transient' }));
    const store = createAuthStore({ enableCrossTabSync: false });
    await store.getState().initialize();
    expect(store.getState().status).toBe('unverified');

    refreshMock.mockResolvedValueOnce({ success: true, data: { accessToken: 'direct-token', user: TEST_USER } });
    const res = await store.getState().refreshSession();
    expect(res.ok).toBe(true);
    expect(store.getState().status).toBe('ready');
    expect(store.getState().isAuthenticated).toBe(true);
  });

  it('unverified 下 ensureValidAccessToken 返回 null 且不静默发起刷新', async () => {
    refreshMock.mockReset();
    useAuthStore.setState({ status: 'unverified', isAuthenticated: false, user: null, accessToken: null, ownerUserId: null });

    expect(await ensureValidAccessToken()).toBeNull();
    expect(refreshMock).not.toHaveBeenCalled();
    useAuthStore.setState({ status: 'ready' });
  });

  it('unverified 下收到异标签页 SESSION_ACTIVE 广播会触发核验，成功后进入 ready', async () => {
    const bus = installIsolatedBroadcastChannel();
    mockBrowserLocation('http://localhost:3030/history');
    refreshMock.mockRejectedValueOnce(new AuthApiError('503', { status: 503, kind: 'transient' }));
    const store = createAuthStore();
    await store.getState().initialize();
    expect(store.getState().status).toBe('unverified');

    refreshMock.mockResolvedValueOnce({ success: true, data: { accessToken: 'tab-token', user: TEST_USER } });
    bus.emitToLast({ type: 'SESSION_ACTIVE', userId: 'u1' });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(refreshMock).toHaveBeenCalledTimes(2);
    expect(store.getState().status).toBe('ready');
    expect(store.getState().isAuthenticated).toBe(true);
  });
});

describe('刷新响应缺少访问令牌', () => {
  it('已登录时刷新 200 但未返回 accessToken，视为未授权并清空会话返回未登录态', async () => {
    const store = createAuthStore({ enableCrossTabSync: false });
    store.setState({ user: TEST_USER as never, accessToken: 'old', isAuthenticated: true, status: 'ready' });
    refreshMock.mockReset();
    refreshMock.mockResolvedValueOnce({ success: true, data: { user: TEST_USER } });

    const res = await store.getState().refreshSession();

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe('unauthorized');
    }
    expect(store.getState().isAuthenticated).toBe(false);
    expect(store.getState().user).toBeNull();
  });
});

describe('刷新在途期间直接写入新用户身份', () => {
  it('起始无用户，在途期间直接 setState 写入乙后旧刷新返回 401，不清除乙的会话', async () => {
    const store = createAuthStore({ enableCrossTabSync: false });
    store.setState({ user: null, accessToken: null, isAuthenticated: false, status: 'ready' });
    let rejectRefresh!: (err: unknown) => void;
    refreshMock.mockReset();
    refreshMock.mockImplementationOnce(
      () => new Promise((_resolve, reject) => { rejectRefresh = reject; })
    );

    const pending = store.getState().refreshSession();
    store.setState({ user: { ...TEST_USER, id: 'u2' } as never, accessToken: 'u2-token', isAuthenticated: true });
    rejectRefresh(new AuthApiError('未授权', { status: 401, kind: 'unauthorized' }));
    const res = await pending;

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('stale');
    expect(store.getState().user?.id).toBe('u2');
    expect(store.getState().isAuthenticated).toBe(true);
  });
});

describe('身份变化整页跳转守卫', () => {
  const originalLocation = window.location;
  afterEach(() => {
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  });

  it('本页无归属（ownerUserId 为 null）时会话失效不触发整页跳转', () => {
    const replaceMock = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { href: 'http://localhost:3030/login', replace: replaceMock, pathname: '/login', search: '' },
    });
    const store = createAuthStore({ enableCrossTabSync: false });
    store.setState({ ownerUserId: null, user: null, isAuthenticated: false, accessToken: null, status: 'ready' });

    store.getState().expireSession();

    expect(replaceMock).not.toHaveBeenCalled();
    expect(store.getState().identityChangeReason).toBeNull();
  });

  it('已通过刷新建立归属后再次收到失效信号只跳转一次且不覆盖首个原因', async () => {
    const replaceMock = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { href: 'http://localhost:3030/history', replace: replaceMock, pathname: '/history', search: '' },
    });
    const store = createAuthStore({ enableCrossTabSync: false });
    refreshMock.mockReset();
    refreshMock.mockResolvedValueOnce({
      success: true,
      data: { user: TEST_USER, accessToken: 'token-1' },
    });
    await store.getState().initialize();
    expect(store.getState().ownerUserId).toBe('u1');

    store.getState().expireSession();
    store.getState().expireSession();

    expect(replaceMock).toHaveBeenCalledTimes(1);
    expect(store.getState().identityChangeReason).toBe('session-expired');
  });
});

describe('F1：刷新响应缺少 user 时的归属可确认性', () => {
  it('已建立归属的页面收到仅有 accessToken 而无 user 的刷新响应时不写回令牌、不改认证状态', async () => {
    const store = createAuthStore({ enableCrossTabSync: false });
    await (async () => {
      refreshMock.mockReset();
      refreshMock.mockResolvedValueOnce({ success: true, data: { accessToken: 'token-a', user: TEST_USER } });
      await store.getState().initialize();
    })();
    const beforeToken = store.getState().accessToken;
    const beforeOwner = store.getState().ownerUserId;
    expect(beforeOwner).toBe('u1');

    refreshMock.mockResolvedValueOnce({ success: true, data: { accessToken: 'token-unknown-owner' } });
    const res = await store.getState().refreshSession();

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('transient');
    expect(store.getState().accessToken).toBe(beforeToken);
    expect(store.getState().isAuthenticated).toBe(true);
    expect(store.getState().ownerUserId).toBe('u1');
  });

  it('首屏尚无身份与归属时允许写入刷新令牌并由 initialize 补拉 /me 确认用户', async () => {
    const store = createAuthStore({ enableCrossTabSync: false });
    refreshMock.mockReset();
    refreshMock.mockResolvedValueOnce({ success: true, data: { accessToken: 'boot-token-no-user' } });
    getMeMock.mockReset();
    getMeMock.mockResolvedValueOnce({ success: true, data: { user: TEST_USER } });

    await store.getState().initialize();

    expect(store.getState().isAuthenticated).toBe(true);
    expect(store.getState().ownerUserId).toBe('u1');
  });
});
