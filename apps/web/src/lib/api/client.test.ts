import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthApiError } from '@/lib/api/auth';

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

const originalLocation = window.location;

function setBrowserUrl(url: string) {
  const parsed = new URL(url);
  delete (window as unknown as { location?: unknown }).location;
  window.location = {
    pathname: parsed.pathname,
    search: parsed.search,
    href: parsed.href,
  } as unknown as string & Location;
}

describe('rawAuthFetch + 真实 authStore 联动', () => {
  beforeEach(() => {
    refreshMock.mockReset();
    setBrowserUrl('http://localhost:3030/profile?tab=usage');
    useAuthStore.setState({
      user: TEST_USER,
      accessToken: 'test-token',
      status: 'ready',
      isAuthenticated: true,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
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
});

describe('authFetch', () => {
  beforeEach(() => {
    refreshMock.mockReset();
    useAuthStore.setState({
      user: TEST_USER,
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
