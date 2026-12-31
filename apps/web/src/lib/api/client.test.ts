import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthApiError } from '@/lib/api/auth';

const refreshMock = vi.fn();
const loginMock = vi.fn();
const logoutMock = vi.fn();

vi.mock('@/lib/api/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/auth')>();
  return {
    ...actual,
    authApi: {
      refresh: (...args: unknown[]) => refreshMock(...args),
      getMe: vi.fn(),
      login: (...args: unknown[]) => loginMock(...args),
      register: vi.fn(),
      logout: (...args: unknown[]) => logoutMock(...args),
      forgotPassword: vi.fn(),
      resetPassword: vi.fn(),
    },
  };
});

import { useAuthStore } from '@/stores/auth-store';
import { authFetch, rawAuthFetch } from './client';

const TEST_USER = {
  id: 'u1',
  username: 'alice',
  email: null,
  name: null,
  avatar: null,
  role: 'user',
  emailVerified: null,
};

const OTHER_USER = {
  ...TEST_USER,
  id: 'u2',
  username: 'bob',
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

const originalLocation = window.location;

function setBrowserUrl(url: string) {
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

describe('rawAuthFetch + 真实 authStore 联动', () => {
  beforeEach(() => {
    sessionStorage.clear();
    refreshMock.mockReset();
    loginMock.mockReset();
    logoutMock.mockReset();
    setBrowserUrl('http://localhost:3030/profile?tab=usage');
    useAuthStore.setState({
      user: TEST_USER,
      ownerUserId: 'u1',
      identityChangeReason: null,
      accessToken: 'test-token',
      status: 'ready',
      isAuthenticated: true,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    useAuthStore.setState({ ownerUserId: null, identityChangeReason: null });
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  });

  it('附加 Authorization 头和默认 Content-Type 发送请求', async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(JSON.stringify({ ok: true }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await rawAuthFetch('/api/test');

    expect(res.status).toBe(200);
    const callHeaders = fetchMock.mock.calls[0]?.[1]?.headers as Headers;
    expect(callHeaders.get('Authorization')).toBe('Bearer test-token');
    expect(callHeaders.get('Content-Type')).toBe('application/json');
  });

  it('首屏 bootstrapping 期请求先等待引导就绪再携带新凭证发出，零盲发 401', async () => {
    let releaseRefresh!: () => void;
    refreshMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseRefresh = () =>
            resolve({
              success: true,
              data: { accessToken: 'boot-token', user: TEST_USER },
            });
        })
    );

    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(JSON.stringify({ ok: true }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    // 模拟刚刷新页面：status='bootstrapping'、无 accessToken，业务请求先启动
    useAuthStore.setState({
      user: null,
      accessToken: null,
      status: 'bootstrapping',
      isAuthenticated: false,
    });
    // 让 pendingBootstrap 进入在途态
    const bootstrapPromise = useAuthStore.getState().initialize();
    const requestPromise = rawAuthFetch('/api/test');

    await Promise.resolve();
    // 引导尚未完成前，绝不盲发无头请求撞 401
    expect(fetchMock).not.toHaveBeenCalled();

    releaseRefresh();
    await bootstrapPromise;
    const res = await requestPromise;

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const callHeaders = fetchMock.mock.calls[0]?.[1]?.headers as Headers;
    expect(callHeaders.get('Authorization')).toBe('Bearer boot-token');
  });

  it('运行期 401 时刷新令牌成功并用新凭证重试一次', async () => {
    refreshMock.mockResolvedValueOnce({
      success: true,
      data: { accessToken: 'new-token', user: TEST_USER },
    });

    let call = 0;
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => {
      call += 1;
      if (call === 1) return new Response(null, { status: 401 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await rawAuthFetch('/api/test');

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retryHeaders = fetchMock.mock.calls[1]?.[1]?.headers as Headers;
    expect(retryHeaders.get('Authorization')).toBe('Bearer new-token');
  });

  it('401 刷新遇到瞬态故障（503/网络超时）绝不清会话、绝不跳转登录页', async () => {
    refreshMock.mockRejectedValueOnce(
      new AuthApiError('网络超时', { status: null, kind: 'transient' })
    );
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 401 })));

    const res = await rawAuthFetch('/api/test');

    expect(res.status).toBe(401);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().accessToken).toBe('test-token');
    expect(window.location.href).not.toContain('/login');
  });

  it('首屏 bootstrapping 期，普通自定义头仍等待引导，显式 Authorization 头直接透传不等待', async () => {
    let releaseRefresh!: () => void;
    refreshMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseRefresh = () =>
            resolve({
              success: true,
              data: { accessToken: 'boot-token', user: TEST_USER },
            });
        })
    );

    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(JSON.stringify({ ok: true }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    useAuthStore.setState({
      user: null,
      accessToken: null,
      status: 'bootstrapping',
      isAuthenticated: false,
    });
    const bootstrapPromise = useAuthStore.getState().initialize();

    const explicitPromise = rawAuthFetch('/api/explicit', {
      headers: { Authorization: 'Bearer explicit-token' },
    });
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const customHeaderPromise = rawAuthFetch('/api/custom', {
      headers: { 'X-Custom': '1' },
    });
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    releaseRefresh();
    await bootstrapPromise;
    await explicitPromise;
    await customHeaderPromise;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const customHeaders = fetchMock.mock.calls[1]?.[1]?.headers as Headers;
    expect(customHeaders.get('Authorization')).toBe('Bearer boot-token');
  });

  it('显式 Authorization 命中 401 且此时存在在途引导时，等待引导完成后用新令牌重试一次', async () => {
    let releaseRefresh!: () => void;
    refreshMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseRefresh = () =>
            resolve({
              success: true,
              data: { accessToken: 'recovered-boot-token', user: TEST_USER },
            });
        })
    );

    let call = 0;
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => {
      call += 1;
      if (call === 1) return new Response(null, { status: 401 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    useAuthStore.setState({
      user: null,
      accessToken: null,
      status: 'bootstrapping',
      isAuthenticated: false,
    });
    const bootstrapPromise = useAuthStore.getState().initialize();
    const requestPromise = rawAuthFetch('/api/protected', {
      headers: { Authorization: 'Bearer stale-explicit' },
    });

    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    releaseRefresh();
    await bootstrapPromise;
    const res = await requestPromise;

    expect(res.status).toBe(200);
    expect(refreshMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retryHeaders = fetchMock.mock.calls[1]?.[1]?.headers as Headers;
    expect(retryHeaders.get('Authorization')).toBe('Bearer recovered-boot-token');
  });

  it('未预先挂载引导且处于 bootstrapping 时命中 401，会触发 store.initialize 并收敛 status 至 ready', async () => {
    refreshMock.mockResolvedValueOnce({
      success: true,
      data: { accessToken: 'lazy-boot-token', user: TEST_USER },
    });
    let call = 0;
    const fetchMock = vi.fn(async () => {
      call += 1;
      if (call === 1) return new Response(null, { status: 401 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    useAuthStore.setState({
      user: null,
      accessToken: null,
      status: 'bootstrapping',
      isAuthenticated: false,
    });

    const res = await rawAuthFetch('/api/lazy-init');

    expect(res.status).toBe(200);
    expect(useAuthStore.getState().status).toBe('ready');
    expect(useAuthStore.getState().accessToken).toBe('lazy-boot-token');
  });

  it('401 刷新确认会话失效（401）时清空状态并携来源 redirect 意图跳回登录页', async () => {
    refreshMock.mockRejectedValueOnce(
      new AuthApiError('刷新令牌已过期', { status: 401, kind: 'unauthorized' })
    );
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 401 })));

    const res = await rawAuthFetch('/api/test');

    expect(res.status).toBe(401);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(window.location.href).toBe('/login?redirect=%2Fprofile%3Ftab%3Dusage');
  });

  it('甲发出请求后本页登录乙：触发换号整页跳 /chat，甲迟到的 401 不重发也不覆盖跳转落点', async () => {
    loginMock.mockResolvedValueOnce({
      success: true,
      data: { user: OTHER_USER, accessToken: 'token-b' },
    });
    const pendingResponse = deferred<Response>();
    const fetchMock = vi.fn(() => pendingResponse.promise);
    vi.stubGlobal('fetch', fetchMock);

    const requestPromise = rawAuthFetch('/api/orders');
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await useAuthStore.getState().login('bob', 'password-b');
    expect(window.location.href).toBe('/chat');
    expect(useAuthStore.getState().accessToken).not.toBe('token-b');

    pendingResponse.resolve(new Response(null, { status: 401 }));
    const res = await requestPromise;

    expect(res.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(refreshMock).not.toHaveBeenCalled();
    expect(window.location.href).toBe('/chat');
  });

  it('乙第三方登录无广播：刷新返回乙时不写入乙并整页跳 /chat，甲迟到的 401 不以乙身份重发', async () => {
    const pendingResponse = deferred<Response>();
    const fetchMock = vi.fn(() => pendingResponse.promise);
    vi.stubGlobal('fetch', fetchMock);

    const requestPromise = rawAuthFetch('/api/orders');
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 服务端 Cookie 已被其他页面的第三方登录换成乙；本页刷新返回乙时按换账号处理
    refreshMock.mockResolvedValueOnce({
      success: true,
      data: { accessToken: 'token-b', user: OTHER_USER },
    });
    await useAuthStore.getState().refreshSession();

    expect(useAuthStore.getState().user?.id ?? null).not.toBe('u2');
    expect(useAuthStore.getState().accessToken).not.toBe('token-b');
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(window.location.href).toBe('/chat');

    pendingResponse.resolve(new Response(null, { status: 401 }));
    const res = await requestPromise;

    expect(res.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(window.location.href).toBe('/chat');
  });

  it('乙第三方登录无广播：甲的 401 触发的刷新返回乙时，不写入乙、跳 /chat 且不以乙令牌重发原请求', async () => {
    const loc = setBrowserUrl('http://localhost:3030/profile?tab=usage');
    refreshMock.mockResolvedValueOnce({
      success: true,
      data: { accessToken: 'token-b', user: OTHER_USER },
    });
    const fetchMock = vi.fn(async () => new Response(null, { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await rawAuthFetch('/api/orders');

    expect(res.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().user?.id ?? null).not.toBe('u2');
    expect(useAuthStore.getState().accessToken).not.toBe('token-b');
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(loc.replace).toHaveBeenCalledTimes(1);
    expect(loc.replace).toHaveBeenCalledWith('/chat');
  });

  it('本页登出后旧请求迟到的 401 不重发、不刷新也不覆盖登出落点', async () => {
    logoutMock.mockResolvedValue({ success: true });
    const pendingResponse = deferred<Response>();
    const fetchMock = vi.fn(() => pendingResponse.promise);
    vi.stubGlobal('fetch', fetchMock);

    const requestPromise = rawAuthFetch('/api/orders');
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await useAuthStore.getState().logout();
    expect(window.location.href).toBe('/login?logout=1');

    pendingResponse.resolve(new Response(null, { status: 401 }));
    const res = await requestPromise;

    expect(res.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(refreshMock).not.toHaveBeenCalled();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().user).toBeNull();
    expect(window.location.href).toBe('/login?logout=1');
  });

  it('测试直接 setState 换人或清空会话（不触发 store 方法）：迟到 401 同样不重发不跳转', async () => {
    // 1. setState 直接换成乙（代次未手动递增，靠 userId 快照识别）
    const pendingB = deferred<Response>();
    const fetchMock = vi.fn(() => pendingB.promise);
    vi.stubGlobal('fetch', fetchMock);

    const reqB = rawAuthFetch('/api/direct-set-b');
    await Promise.resolve();

    useAuthStore.setState({
      user: OTHER_USER,
      accessToken: 'token-b',
      isAuthenticated: true,
      status: 'ready',
    });
    pendingB.resolve(new Response(null, { status: 401 }));
    const resB = await reqB;

    expect(resB.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(refreshMock).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user?.id).toBe('u2');

    // 2. setState 直接清空为登出态
    useAuthStore.setState({
      user: TEST_USER,
      accessToken: 'test-token',
      isAuthenticated: true,
      status: 'ready',
    });
    const pendingOut = deferred<Response>();
    fetchMock.mockReturnValueOnce(pendingOut.promise);
    const reqOut = rawAuthFetch('/api/direct-set-out');
    await Promise.resolve();

    useAuthStore.setState({ user: null, accessToken: null, isAuthenticated: false });
    pendingOut.resolve(new Response(null, { status: 401 }));
    const resOut = await reqOut;

    expect(resOut.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(refreshMock).not.toHaveBeenCalled();
    expect(window.location.href).not.toContain('/login');
  });

  it('收到跨标签页 LOGOUT 广播后，本页跳跳过探测的登录页且旧请求迟到 401 不重发也不覆盖落点', async () => {
    const pendingResponse = deferred<Response>();
    const fetchMock = vi.fn(() => pendingResponse.promise);
    vi.stubGlobal('fetch', fetchMock);

    const requestPromise = rawAuthFetch('/api/cross-tab');
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const sender = new BroadcastChannel('ai-aggregation-auth-sync');
    sender.postMessage({ type: 'LOGOUT' });
    await new Promise((resolve) => setTimeout(resolve, 30));
    sender.close();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(window.location.href).toBe('/login?logout=1&redirect=%2Fprofile%3Ftab%3Dusage');

    pendingResponse.resolve(new Response(null, { status: 401 }));
    const res = await requestPromise;

    expect(res.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(refreshMock).not.toHaveBeenCalled();
    expect(window.location.href).toBe('/login?logout=1&redirect=%2Fprofile%3Ftab%3Dusage');
  });

  it('同账号并发请求同时过期：共用一次刷新，每个请求最多重试一次且不重载', async () => {
    refreshMock.mockResolvedValue({
      success: true,
      data: { accessToken: 'shared-new-token', user: TEST_USER },
    });

    const perUrlCount = new Map<string, number>();
    const fetchMock = vi.fn(async (url: string) => {
      const count = (perUrlCount.get(url) ?? 0) + 1;
      perUrlCount.set(url, count);
      if (count === 1) return new Response(null, { status: 401 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const results = await Promise.all([
      rawAuthFetch('/api/p1'),
      rawAuthFetch('/api/p2'),
      rawAuthFetch('/api/p3'),
    ]);

    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(refreshMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(useAuthStore.getState().accessToken).toBe('shared-new-token');
  });

  it('续期重试后仍为 401 时直接返回该 401，不无限重试也不额外刷新', async () => {
    refreshMock.mockResolvedValue({
      success: true,
      data: { accessToken: 'still-rejected', user: TEST_USER },
    });
    const fetchMock = vi.fn(async () => new Response(null, { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await rawAuthFetch('/api/still-401');

    expect(res.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });
});

describe('authFetch', () => {
  beforeEach(() => {
    sessionStorage.clear();
    useAuthStore.setState({ ownerUserId: null, identityChangeReason: null });
    refreshMock.mockReset();
    useAuthStore.setState({
      user: TEST_USER,
      ownerUserId: 'u1',
      accessToken: 'test-token',
      status: 'ready',
      isAuthenticated: true,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('遇到 402 + QUOTA_LIMIT_REACHED 时触发全局事件', async () => {
    const dispatchSpy = vi.spyOn(window, 'dispatchEvent');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ code: 'QUOTA_LIMIT_REACHED' }), { status: 402 }))
    );

    await authFetch('/api/test');

    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    const event = dispatchSpy.mock.calls[0][0] as Event;
    expect(event.type).toBe('quota-exhausted');
  });

  it('遇到 402 + QUOTA_INSUFFICIENT 时也触发全局事件', async () => {
    const dispatchSpy = vi.spyOn(window, 'dispatchEvent');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ code: 'QUOTA_INSUFFICIENT' }), { status: 402 }))
    );

    await authFetch('/api/test');

    expect(dispatchSpy).toHaveBeenCalledTimes(1);
  });

  it('遇到 402 但 code 无关时不触发事件', async () => {
    const dispatchSpy = vi.spyOn(window, 'dispatchEvent');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ code: 'OTHER_ERROR' }), { status: 402 }))
    );

    await authFetch('/api/test');

    expect(dispatchSpy).not.toHaveBeenCalled();
  });

  it('遇到 429 + QUOTA_LIMIT_REACHED 时也触发全局事件', async () => {
    const dispatchSpy = vi.spyOn(window, 'dispatchEvent');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ code: 'QUOTA_LIMIT_REACHED' }), { status: 429 }))
    );

    await authFetch('/api/test');

    expect(dispatchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('rawAuthFetch 迟到失效结果不覆盖新会话', () => {
  const originalLoc = window.location;
  afterEach(() => {
    useAuthStore.setState({ ownerUserId: null, identityChangeReason: null });
    Object.defineProperty(window, 'location', { configurable: true, value: originalLoc });
    vi.unstubAllGlobals();
  });

  it('旧刷新在途期间乙已登录，随后旧刷新返回 401 时本页不跳登录页', async () => {
    setBrowserUrl('http://localhost:3030/profile');

    useAuthStore.setState({ user: TEST_USER, accessToken: 'old-token', status: 'ready', isAuthenticated: true });
    // 真实刷新在途时模拟乙登录写回 store，然后旧刷新抛出 401
    refreshMock.mockImplementationOnce(async () => {
      useAuthStore.setState({ user: { ...TEST_USER, id: 'u2' }, accessToken: 'u2-token' });
      throw new AuthApiError('未授权', { status: 401, kind: 'unauthorized' });
    });
    const fetchMock = vi.fn(async () => new Response(null, { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await rawAuthFetch('/api/late-unauthorized');

    expect(res.status).toBe(401);
    expect(window.location.href).toBe('http://localhost:3030/profile');
  });
});

describe('rawAuthFetch 刷新缺少访问令牌', () => {
  const originalLoc = window.location;
  afterEach(() => {
    useAuthStore.setState({ ownerUserId: null, identityChangeReason: null });
    Object.defineProperty(window, 'location', { configurable: true, value: originalLoc });
    vi.unstubAllGlobals();
  });

  it('刷新返回 200 但缺少 accessToken 时清空会话并跳转登录页', async () => {
    setBrowserUrl('http://localhost:3030/profile');
    useAuthStore.setState({ user: TEST_USER, accessToken: 'old-token', status: 'ready', isAuthenticated: true });
    refreshMock.mockReset();
    refreshMock.mockResolvedValueOnce({ success: true, data: { user: TEST_USER } });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 401 })));

    await rawAuthFetch('/api/no-token');

    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(window.location.href).toContain('/login');
  });
});

describe('待核验状态（unverified）下的 401 请求拦截', () => {
  const originalLoc = window.location;
  afterEach(() => {
    vi.restoreAllMocks();
    useAuthStore.setState({
      status: 'ready',
      ownerUserId: null,
      identityChangeReason: null,
      user: null,
      accessToken: null,
      isAuthenticated: false,
    });
    Object.defineProperty(window, 'location', { configurable: true, value: originalLoc });
    vi.unstubAllGlobals();
  });

  it('unverified 状态下业务请求收到 401：直接返回原 401，不触发 initialize 或 refreshSession，不跳登录页', async () => {
    setBrowserUrl('http://localhost:3030/history');
    useAuthStore.setState({
      user: null,
      ownerUserId: null,
      identityChangeReason: null,
      accessToken: null,
      status: 'unverified',
      isAuthenticated: false,
    });
    refreshMock.mockReset();
    const initSpy = vi.spyOn(useAuthStore.getState(), 'initialize');
    const refreshSpy = vi.spyOn(useAuthStore.getState(), 'refreshSession');
    const fetchMock = vi.fn(async () => new Response(null, { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await rawAuthFetch('/api/conversations');
    await rawAuthFetch('/api/conversations', { headers: { Authorization: 'Bearer explicit' } });

    // 即便 unverified 状态下内存仍残留 user 字段，也绝不触发刷新或引导
    useAuthStore.setState({ user: TEST_USER, accessToken: null });
    await rawAuthFetch('/api/conversations', { headers: { Authorization: 'Bearer explicit' } });
    useAuthStore.setState({ user: null });

    expect(res.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(refreshMock).not.toHaveBeenCalled();
    expect(refreshSpy).not.toHaveBeenCalled();
    expect(initSpy).not.toHaveBeenCalled();
    expect(useAuthStore.getState().status).toBe('unverified');
    expect(window.location.href).toBe('http://localhost:3030/history');
  });
});

describe('引导期发出请求期间被写入他人身份', () => {

  it('发出时无身份、代次未变但 user 被直接改为乙时，甲的迟到 401 不重发', async () => {
    setBrowserUrl('http://localhost:3030/profile');
    useAuthStore.setState({ user: null, accessToken: null, status: 'ready', isAuthenticated: false });
    refreshMock.mockReset();
    const fetchMock = vi.fn(async () => {
      useAuthStore.setState({ user: { ...TEST_USER, id: 'u2' }, accessToken: 'u2-token', isAuthenticated: true });
      return new Response(null, { status: 401 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await rawAuthFetch('/api/anon-then-other-user');

    expect(res.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(refreshMock).not.toHaveBeenCalled();
  });
});
