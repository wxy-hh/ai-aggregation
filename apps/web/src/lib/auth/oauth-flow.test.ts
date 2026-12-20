import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => {
  process.env.AUTH_SECRET = 'test-secret-key-for-oauth-flow-tests-32-chars!!';
  return {
    cookieJar: new Map<string, string>(),
    cookieSetCalls: [] as Array<{ name: string; value: string; options?: Record<string, unknown> }>,
    oauthFindUnique: vi.fn(),
    oauthUpdate: vi.fn(),
    userFindUnique: vi.fn(),
    userCreate: vi.fn(),
    refreshTokenCreate: vi.fn(),
    getQQAccessToken: vi.fn(),
    getQQOpenId: vi.fn(),
    getQQUserInfo: vi.fn(),
  };
});

vi.mock('@/lib/auth/oauth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth/oauth')>();
  return {
    ...actual,
    getQQAccessToken: mocks.getQQAccessToken,
    getQQOpenId: mocks.getQQOpenId,
    getQQUserInfo: mocks.getQQUserInfo,
  };
});

vi.mock('@repo/db', () => ({
  prisma: {
    oAuthAccount: { findUnique: mocks.oauthFindUnique, update: mocks.oauthUpdate },
    user: { findUnique: mocks.userFindUnique, create: mocks.userCreate },
    refreshToken: { create: mocks.refreshTokenCreate },
  },
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      mocks.cookieJar.has(name) ? { name, value: mocks.cookieJar.get(name) } : undefined,
    set: (name: string, value: string, options?: Record<string, unknown>) => {
      mocks.cookieJar.set(name, value);
      mocks.cookieSetCalls.push({ name, value, options });
    },
  }),
}));

import {
  completeOAuthCallback,
  qqOAuthAdapter,
  startOAuthAuthorization,
  type OAuthProviderAdapter,
} from './oauth-flow';

const testAdapter: OAuthProviderAdapter = {
  provider: 'qq',
  displayName: 'QQ',
  notConfiguredMessage: 'QQ OAuth 未配置',
  getAuthUrl: (state) => `https://example.oauth/auth?state=${state}`,
  fetchProfile: vi.fn(async () => ({
    providerUserId: 'oid-1',
    nickname: 'Alice',
    avatar: 'https://example.com/a.png',
    accessToken: 'at-1',
    refreshToken: 'rt-1',
    expiresAt: new Date(Date.now() + 3600_000),
  })),
};

describe('oauth-flow 统一 OAuth 编排深模块', () => {
  beforeEach(() => {
    mocks.cookieJar.clear();
    mocks.cookieSetCalls = [];
    mocks.oauthFindUnique.mockReset();
    mocks.oauthUpdate.mockReset();
    mocks.userFindUnique.mockReset();
    mocks.userCreate.mockReset();
    mocks.refreshTokenCreate.mockReset();
    vi.mocked(testAdapter.fetchProfile).mockClear();

    mocks.userFindUnique.mockResolvedValue(null);
    mocks.refreshTokenCreate.mockResolvedValue({ id: 'rt_1' });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('startOAuthAuthorization 按渠道写入独立 state cookie 并安全过滤 redirect 意图', async () => {
    const req = new NextRequest('http://localhost/api/auth/oauth/qq?redirect=%2Fknowledge');
    const res = await startOAuthAuthorization(req, testAdapter);

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toMatch(/^https:\/\/example\.oauth\/auth\?state=/);

    const savedRaw = mocks.cookieJar.get('oauth_state_qq');
    expect(typeof savedRaw).toBe('string');
    const parsed = JSON.parse(savedRaw!);
    expect(parsed.redirect).toBe('/knowledge');

    // 恶意开放重定向会被剥离为 null
    const evilReq = new NextRequest('http://localhost/api/auth/oauth/qq?redirect=https://evil.com');
    await startOAuthAuthorization(evilReq, testAdapter);
    const evilParsed = JSON.parse(mocks.cookieJar.get('oauth_state_qq')!);
    expect(evilParsed.redirect).toBeNull();
  });

  it('静默建号遇到并发用户名 P2002 冲突时自动退避随机后缀重试并成功登录', async () => {
    mocks.oauthFindUnique.mockResolvedValue(null);
    mocks.userCreate
      .mockRejectedValueOnce({ code: 'P2002', meta: { target: ['username'] } })
      .mockResolvedValueOnce({ id: 'u_new', role: 'user', status: 'active' });

    const req = new NextRequest('http://localhost/api/auth/oauth/qq/callback?code=c1&state=s1');
    req.cookies.set('oauth_state_qq', JSON.stringify({ state: 's1', redirect: '/tools' }));
    req.headers.set('host', 'localhost:3030');

    const res = await completeOAuthCallback(req, testAdapter);

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('http://localhost:3030/tools');
    expect(mocks.userCreate).toHaveBeenCalledTimes(2);
    expect(mocks.refreshTokenCreate).toHaveBeenCalledTimes(1);
    expect(mocks.cookieJar.get('oauth_state_qq')).toBe('');
    expect(
      mocks.cookieSetCalls.find((c) => c.name === 'oauth_state_qq' && c.value === '')?.options
    ).toEqual({
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: '/api/auth/oauth',
      maxAge: 0,
    });
  });

  it('state 载荷为空字符串或非 P2002 / 非用户名 P2002 错误时按契约阻断，production 下清除 Cookie 开启 secure', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const emptyStateReq = new NextRequest('http://localhost/api/auth/oauth/qq/callback?code=c1&state=s1');
    emptyStateReq.cookies.set('oauth_state_qq', JSON.stringify({ state: '' }));
    emptyStateReq.headers.set('host', 'localhost:3030');

    const emptyStateRes = await completeOAuthCallback(emptyStateReq, testAdapter);
    expect(emptyStateRes.headers.get('location')).toBe(
      'http://localhost:3030/login?error=oauth_state_mismatch'
    );
    expect(
      mocks.cookieSetCalls.find((c) => c.name === 'oauth_state_qq' && c.value === '')?.options
    ).toMatchObject({ secure: true, maxAge: 0 });

    // 非 P2002 异常不重试
    mocks.oauthFindUnique.mockResolvedValue(null);
    mocks.userCreate.mockRejectedValueOnce(new Error('db down'));
    const dbErrReq = new NextRequest('http://localhost/api/auth/oauth/qq/callback?code=c1&state=s1');
    dbErrReq.cookies.set('oauth_state_qq', JSON.stringify({ state: 's1', redirect: null }));
    dbErrReq.headers.set('host', 'localhost:3030');

    const dbErrRes = await completeOAuthCallback(dbErrReq, testAdapter);
    expect(dbErrRes.headers.get('location')).toBe('http://localhost:3030/login?error=oauth_failed');
    expect(mocks.userCreate).toHaveBeenCalledTimes(1);

    // target 为非 username 字符串（如 email 约束）时不重试
    mocks.userCreate.mockReset();
    mocks.userCreate.mockRejectedValueOnce({ code: 'P2002', meta: { target: 'users_email_key' } });
    const emailConflictReq = new NextRequest(
      'http://localhost/api/auth/oauth/qq/callback?code=c1&state=s1'
    );
    emailConflictReq.cookies.set('oauth_state_qq', JSON.stringify({ state: 's1', redirect: null }));
    emailConflictReq.headers.set('host', 'localhost:3030');

    const emailConflictRes = await completeOAuthCallback(emailConflictReq, testAdapter);
    expect(emailConflictRes.headers.get('location')).toBe(
      'http://localhost:3030/login?error=oauth_failed'
    );
    expect(mocks.userCreate).toHaveBeenCalledTimes(1);

    // target 缺失时兜底视为用户名冲突并允许重试
    mocks.userCreate.mockReset();
    mocks.userCreate
      .mockRejectedValueOnce({ code: 'P2002', meta: {} })
      .mockResolvedValueOnce({ id: 'u_fallback', role: 'user', status: 'active' });
    const noTargetReq = new NextRequest(
      'http://localhost/api/auth/oauth/qq/callback?code=c1&state=s1'
    );
    noTargetReq.cookies.set('oauth_state_qq', JSON.stringify({ state: 's1', redirect: null }));
    noTargetReq.headers.set('host', 'localhost:3030');

    const noTargetRes = await completeOAuthCallback(noTargetReq, testAdapter);
    expect(noTargetRes.headers.get('location')).toBe('http://localhost:3030/chat');
    expect(mocks.userCreate).toHaveBeenCalledTimes(2);
  });

  it('qqOAuthAdapter.fetchProfile 优先取 figureurl_qq_2 并自动升级 http:// 头像协议', async () => {
    mocks.getQQAccessToken.mockResolvedValueOnce({
      access_token: 'qq-at',
      refresh_token: 'qq-rt',
      expires_in: '3600',
    });
    mocks.getQQOpenId.mockResolvedValueOnce('qq-oid-9');
    mocks.getQQUserInfo.mockResolvedValueOnce({
      nickname: '企鹅用户',
      figureurl_qq_2: 'http://thirdqq.qlogo.cn/qq2.png',
      figureurl_qq_1: '',
    });

    const profile = await qqOAuthAdapter.fetchProfile('qq-code');

    expect(profile.providerUserId).toBe('qq-oid-9');
    expect(profile.nickname).toBe('企鹅用户');
    expect(profile.avatar).toBe('https://thirdqq.qlogo.cn/qq2.png');
    const explicitTtlMs = profile.expiresAt.getTime() - Date.now();
    expect(explicitTtlMs).toBeGreaterThan(3_500_000);
    expect(explicitTtlMs).toBeLessThan(3_650_000);

    mocks.getQQAccessToken.mockResolvedValueOnce({
      access_token: 'qq-at-2',
      refresh_token: 'qq-rt-2',
      expires_in: '',
    });
    mocks.getQQOpenId.mockResolvedValueOnce('qq-oid-10');
    mocks.getQQUserInfo.mockResolvedValueOnce({
      nickname: '企鹅用户2',
      figureurl_qq_2: '',
      figureurl_1: 'https://thirdqq.qlogo.cn/qq1.png',
    });
    const fallbackProfile = await qqOAuthAdapter.fetchProfile('qq-code-2');
    expect(fallbackProfile.avatar).toBe('https://thirdqq.qlogo.cn/qq1.png');
    const defaultTtlMs = fallbackProfile.expiresAt.getTime() - Date.now();
    expect(defaultTtlMs).toBeGreaterThan(7_775_900_000);
    expect(defaultTtlMs).toBeLessThan(7_776_100_000);
  });
});
