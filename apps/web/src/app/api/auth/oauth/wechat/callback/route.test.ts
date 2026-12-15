import { beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'crypto';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => {
  process.env.AUTH_SECRET = 'test-secret-key-for-oauth-callback-tests-32-chars!!';
  return {
    cookieJar: new Map<string, string>(),
    oauthFindUnique: vi.fn(),
    oauthUpdate: vi.fn(),
    userCreate: vi.fn(),
    refreshTokenCreate: vi.fn(),
    getWechatAccessToken: vi.fn(),
    getWechatUserInfo: vi.fn(),
  };
});

vi.mock('@repo/db', () => ({
  prisma: {
    oAuthAccount: { findUnique: mocks.oauthFindUnique, update: mocks.oauthUpdate },
    user: { create: mocks.userCreate, findUnique: vi.fn() },
    refreshToken: { create: mocks.refreshTokenCreate },
  },
}));

vi.mock('@/lib/auth/oauth', () => ({
  generateOAuthState: vi.fn(() => 'state-1'),
  getWechatAuthUrl: vi.fn(() => 'https://open.weixin.qq.com/connect/qrconnect?state=state-1'),
  getWechatAccessToken: mocks.getWechatAccessToken,
  getWechatUserInfo: mocks.getWechatUserInfo,
  getQQAuthUrl: vi.fn(),
  getQQAccessToken: vi.fn(),
  getQQOpenId: vi.fn(),
  getQQUserInfo: vi.fn(),
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      mocks.cookieJar.has(name) ? { name, value: mocks.cookieJar.get(name) } : undefined,
    set: (name: string, value: string) => {
      mocks.cookieJar.set(name, value);
    },
  }),
}));

import { GET } from './route';

function callbackRequest(
  query = '?code=code-1&state=state-1',
  cookieState: string | null = 'state-1',
  redirectPath: string | null = null
) {
  const req = new NextRequest(`http://localhost/api/auth/oauth/wechat/callback${query}`, {
    method: 'GET',
  });
  if (cookieState) {
    req.cookies.set(
      'oauth_state_wechat',
      JSON.stringify({ state: cookieState, redirect: redirectPath })
    );
  }
  req.headers.set('host', 'app.example.com');
  return req;
}

function sha256(value: string) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

describe('GET /api/auth/oauth/wechat/callback', () => {
  beforeEach(() => {
    mocks.cookieJar.clear();
    for (const mock of [
      mocks.oauthFindUnique,
      mocks.oauthUpdate,
      mocks.userCreate,
      mocks.refreshTokenCreate,
      mocks.getWechatAccessToken,
      mocks.getWechatUserInfo,
    ]) {
      mock.mockReset();
    }

    mocks.getWechatAccessToken.mockResolvedValue({ access_token: 'wx-token', openid: 'openid-1' });
    mocks.getWechatUserInfo.mockResolvedValue({ openid: 'openid-1', nickname: '微信用户' });
    mocks.oauthUpdate.mockResolvedValue({ id: 'oauth_1' });
    mocks.refreshTokenCreate.mockResolvedValue({ id: 'token_1' });
  });

  it('已绑定账号被停用时拒绝签发会话，清 state 并重定向回登录页', async () => {
    mocks.oauthFindUnique.mockResolvedValue({
      id: 'oauth_1',
      user: { id: 'user_1', role: 'user', status: 'disabled' },
    });

    const response = await GET(callbackRequest());

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(
      'https://app.example.com/login?error=account_disabled'
    );
    expect(mocks.cookieJar.get('oauth_state_wechat')).toBe('');
    expect(mocks.refreshTokenCreate).not.toHaveBeenCalled();
    expect(mocks.oauthUpdate).not.toHaveBeenCalled();
  });

  it('state 不匹配时同样清除 oauth_state_wechat cookie', async () => {
    const response = await GET(callbackRequest('?code=code-1&state=wrong-state', 'state-1'));

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(
      'https://app.example.com/login?error=oauth_state_mismatch'
    );
    expect(mocks.cookieJar.get('oauth_state_wechat')).toBe('');
  });

  it('已绑定账号正常时签发会话并默认跳 /chat，不写入废弃的 auth_kind', async () => {
    mocks.oauthFindUnique.mockResolvedValue({
      id: 'oauth_1',
      user: { id: 'user_1', role: 'user', status: 'active' },
    });

    const response = await GET(callbackRequest());

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://app.example.com/chat');
    expect(mocks.refreshTokenCreate).toHaveBeenCalledTimes(1);

    const plainToken = mocks.cookieJar.get('refresh_token');
    const stored = mocks.refreshTokenCreate.mock.calls[0][0].data.token as string;
    expect(plainToken).toBeTruthy();
    expect(stored).not.toBe(plainToken);
    expect(stored).toBe(sha256(plainToken!));
    expect(mocks.cookieJar.get('auth_kind')).toBeUndefined();
  });

  it('携带安全 redirect 时登录后透传回跳目标', async () => {
    mocks.oauthFindUnique.mockResolvedValue({
      id: 'oauth_1',
      user: { id: 'user_1', role: 'user', status: 'active' },
    });

    const response = await GET(callbackRequest('?code=code-1&state=state-1', 'state-1', '/tools'));

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://app.example.com/tools');
  });
});
