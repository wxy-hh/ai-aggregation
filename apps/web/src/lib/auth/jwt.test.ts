import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const cookieSetSpy = vi.fn();

vi.mock('next/headers', () => ({
  cookies: async () => ({
    set: cookieSetSpy,
    get: vi.fn(),
  }),
}));

import {
  COOKIE_NAME,
  REFRESH_TOKEN_EXPIRES,
  clearRefreshTokenCookie,
  setRefreshTokenCookie,
  signAccessToken,
  verifyAccessToken,
} from './jwt';

beforeAll(() => {
  process.env.AUTH_SECRET = 'test-secret-key-for-jwt-tests-minimum-32-chars!!';
});

describe('signAccessToken / verifyAccessToken & Cookie 生命周期辅助', () => {
  afterEach(() => {
    cookieSetSpy.mockReset();
    vi.unstubAllEnvs();
  });

  it('签发并验证有效的 access token', () => {
    const token = signAccessToken('user-123', 'user');
    const payload = verifyAccessToken(token);

    expect(payload.userId).toBe('user-123');
    expect(payload.role).toBe('user');
    expect(REFRESH_TOKEN_EXPIRES).toBe(2592000);
  });

  it('能验证不同的角色', () => {
    const token = signAccessToken('admin-001', 'admin');
    const payload = verifyAccessToken(token);

    expect(payload.userId).toBe('admin-001');
    expect(payload.role).toBe('admin');
  });

  it('setRefreshTokenCookie 与 clearRefreshTokenCookie 随 NODE_ENV 正确设置安全 Cookie 属性', async () => {
    const expiresAt = new Date('2026-12-31T00:00:00.000Z');
    vi.stubEnv('NODE_ENV', 'test');

    await setRefreshTokenCookie('plain-rt', expiresAt);
    expect(cookieSetSpy).toHaveBeenCalledWith(COOKIE_NAME, 'plain-rt', {
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: '/',
      expires: expiresAt,
    });

    await clearRefreshTokenCookie();
    expect(cookieSetSpy).toHaveBeenLastCalledWith(COOKIE_NAME, '', {
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
    });

    vi.stubEnv('NODE_ENV', 'production');
    await setRefreshTokenCookie('prod-rt', expiresAt);
    expect(cookieSetSpy).toHaveBeenLastCalledWith(COOKIE_NAME, 'prod-rt', {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      expires: expiresAt,
    });

    await clearRefreshTokenCookie();
    expect(cookieSetSpy).toHaveBeenLastCalledWith(COOKIE_NAME, '', {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
    });
  });
});

describe('verifyAccessToken', () => {
  it('对无效的 token 抛出异常', () => {
    expect(() => verifyAccessToken('invalid-token')).toThrow();
  });

  it('对伪造的 token 抛出异常', () => {
    const fakeToken = 'eyJhbGciOiJIUzI1NiJ9.fake.fake';
    expect(() => verifyAccessToken(fakeToken)).toThrow();
  });

  it('对空字符串抛出异常', () => {
    expect(() => verifyAccessToken('')).toThrow();
  });
});
