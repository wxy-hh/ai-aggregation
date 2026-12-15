import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  refreshTokenCreate: vi.fn(),
  refreshTokenFindUnique: vi.fn(),
  refreshTokenUpdate: vi.fn(),
  refreshTokenDeleteMany: vi.fn(),
  setRefreshTokenCookie: vi.fn(),
  clearRefreshTokenCookie: vi.fn(),
  getRefreshTokenFromCookie: vi.fn(),
  generateRefreshToken: vi.fn(),
  hashRefreshToken: vi.fn((token: string) => `hash:${token}`),
  signAccessToken: vi.fn((userId: string, role: string) => `access:${userId}:${role}`),
}));

vi.mock('@repo/db', () => ({
  prisma: {
    refreshToken: {
      create: mocks.refreshTokenCreate,
      findUnique: mocks.refreshTokenFindUnique,
      update: mocks.refreshTokenUpdate,
      deleteMany: mocks.refreshTokenDeleteMany,
    },
  },
}));

vi.mock('@/lib/auth/jwt', () => ({
  REFRESH_TOKEN_EXPIRES: 2592000,
  setRefreshTokenCookie: mocks.setRefreshTokenCookie,
  clearRefreshTokenCookie: mocks.clearRefreshTokenCookie,
  getRefreshTokenFromCookie: mocks.getRefreshTokenFromCookie,
  generateRefreshToken: mocks.generateRefreshToken,
  hashRefreshToken: mocks.hashRefreshToken,
  signAccessToken: mocks.signAccessToken,
}));

import {
  issueUserSession,
  refreshUserSession,
  revokeCurrentSession,
  toAuthUserDto,
} from './session';

describe('session 会话生命周期深模块', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.generateRefreshToken.mockReturnValue('plain-refresh-token');
    mocks.refreshTokenCreate.mockResolvedValue({ id: 'rt-1' });
    mocks.refreshTokenUpdate.mockResolvedValue({ id: 'rt-1' });
    mocks.refreshTokenDeleteMany.mockResolvedValue({ count: 1 });
    mocks.setRefreshTokenCookie.mockResolvedValue(undefined);
    mocks.clearRefreshTokenCookie.mockResolvedValue(undefined);
  });

  describe('toAuthUserDto', () => {
    it('应正确序列化 Date 时间字段并规范化可选字段', () => {
      const createdAt = new Date('2026-01-02T03:04:05.000Z');
      const emailVerified = new Date('2026-02-03T04:05:06.000Z');

      const dto = toAuthUserDto({
        id: 'u-1',
        username: 'alice',
        email: 'alice@example.com',
        name: 'Alice',
        avatar: 'https://cdn.example.com/a.png',
        role: 'admin',
        tokens: 1200,
        memorySearchEnabled: true,
        emailVerified,
        createdAt,
      });

      expect(dto).toEqual({
        id: 'u-1',
        username: 'alice',
        email: 'alice@example.com',
        name: 'Alice',
        avatar: 'https://cdn.example.com/a.png',
        role: 'admin',
        tokens: 1200,
        memorySearchEnabled: true,
        emailVerified: '2026-02-03T04:05:06.000Z',
        createdAt: '2026-01-02T03:04:05.000Z',
      });
    });

    it('应透传字符串时间戳并为缺省字段填充安全默认值', () => {
      const dto = toAuthUserDto({
        id: 'u-2',
        username: 'bob',
        role: 'user',
        emailVerified: '2026-03-01T00:00:00.000Z',
        createdAt: '2026-03-01T00:00:00.000Z',
      });

      expect(dto).toEqual({
        id: 'u-2',
        username: 'bob',
        email: null,
        name: null,
        avatar: null,
        role: 'user',
        tokens: 0,
        memorySearchEnabled: false,
        emailVerified: '2026-03-01T00:00:00.000Z',
        createdAt: '2026-03-01T00:00:00.000Z',
      });

      const emptyDto = toAuthUserDto({
        id: 'u-3',
        username: 'carol',
        role: 'user',
      });
      expect(emptyDto.emailVerified).toBeNull();
      expect(emptyDto.createdAt).toBe(new Date(0).toISOString());
    });
  });

  describe('issueUserSession', () => {
    it('应将 Refresh Token 摘要落库并以明文写入 httpOnly Cookie', async () => {
      const result = await issueUserSession('u-1', 'admin');
      const expectedHash = mocks.hashRefreshToken('plain-refresh-token');

      expect(mocks.signAccessToken).toHaveBeenCalledWith('u-1', 'admin');
      expect(mocks.hashRefreshToken).toHaveBeenCalledWith('plain-refresh-token');
      expect(mocks.refreshTokenCreate).toHaveBeenCalledWith({
        data: {
          userId: 'u-1',
          token: expectedHash,
          expiresAt: expect.any(Date),
        },
      });
      expect(mocks.setRefreshTokenCookie).toHaveBeenCalledWith(
        'plain-refresh-token',
        result.expiresAt
      );
      expect(result.accessToken).toBe('access:u-1:admin');
      expect(result.expiresAt.getTime()).toBeGreaterThan(Date.now());
    });
  });

  describe('refreshUserSession', () => {
    const baseUser = {
      id: 'u-1',
      username: 'alice',
      email: 'alice@example.com',
      name: 'Alice',
      avatar: null,
      role: 'user',
      tokens: 500,
      memorySearchEnabled: false,
      emailVerified: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      status: 'active',
    };

    it('缺少 refresh_token Cookie 时应直接返回 401 且不查库', async () => {
      mocks.getRefreshTokenFromCookie.mockResolvedValue(undefined);

      const res = await refreshUserSession();

      expect(res).toEqual({ ok: false, status: 401, message: '缺少刷新令牌' });
      expect(mocks.refreshTokenFindUnique).not.toHaveBeenCalled();
    });

    it('数据库中无对应令牌记录时应清除 Cookie 并返回 401', async () => {
      mocks.getRefreshTokenFromCookie.mockResolvedValue('missing-token');
      mocks.refreshTokenFindUnique.mockResolvedValue(null);

      const res = await refreshUserSession();

      expect(res).toEqual({ ok: false, status: 401, message: '刷新令牌已过期，请重新登录' });
      expect(mocks.refreshTokenDeleteMany).not.toHaveBeenCalled();
      expect(mocks.clearRefreshTokenCookie).toHaveBeenCalledTimes(1);
    });

    it('令牌已过期时应删除数据库记录、清除 Cookie 并返回 401', async () => {
      mocks.getRefreshTokenFromCookie.mockResolvedValue('expired-token');
      mocks.refreshTokenFindUnique.mockResolvedValue({
        id: 'rt-exp',
        expiresAt: new Date(Date.now() - 10_000),
        user: baseUser,
      });

      const res = await refreshUserSession();

      expect(res).toEqual({ ok: false, status: 401, message: '刷新令牌已过期，请重新登录' });
      expect(mocks.refreshTokenDeleteMany).toHaveBeenCalledWith({ where: { id: 'rt-exp' } });
      expect(mocks.clearRefreshTokenCookie).toHaveBeenCalledTimes(1);
    });

    it('关联用户不存在时应清理记录、清除 Cookie 并返回 401', async () => {
      mocks.getRefreshTokenFromCookie.mockResolvedValue('orphan-token');
      mocks.refreshTokenFindUnique.mockResolvedValue({
        id: 'rt-orphan',
        expiresAt: new Date(Date.now() + 25 * 86400 * 1000),
        user: null,
      });

      const res = await refreshUserSession();

      expect(res).toEqual({ ok: false, status: 401, message: '用户不存在' });
      expect(mocks.refreshTokenDeleteMany).toHaveBeenCalledWith({ where: { id: 'rt-orphan' } });
      expect(mocks.clearRefreshTokenCookie).toHaveBeenCalledTimes(1);
    });

    it('账号已被停用时应删除令牌、清除 Cookie 并返回 403', async () => {
      mocks.getRefreshTokenFromCookie.mockResolvedValue('disabled-token');
      mocks.refreshTokenFindUnique.mockResolvedValue({
        id: 'rt-dis',
        expiresAt: new Date(Date.now() + 25 * 86400 * 1000),
        user: { ...baseUser, status: 'disabled' },
      });

      const res = await refreshUserSession();

      expect(res).toEqual({ ok: false, status: 403, message: '账号已被停用，请联系管理员' });
      expect(mocks.refreshTokenDeleteMany).toHaveBeenCalledWith({ where: { id: 'rt-dis' } });
      expect(mocks.clearRefreshTokenCookie).toHaveBeenCalledTimes(1);
    });

    it('剩余有效期充裕（>15天）时应幂等签发 accessToken 且不顺延过期时间', async () => {
      mocks.getRefreshTokenFromCookie.mockResolvedValue('valid-fresh');
      mocks.refreshTokenFindUnique.mockResolvedValue({
        id: 'rt-valid',
        expiresAt: new Date(Date.now() + 25 * 86400 * 1000),
        user: baseUser,
      });

      const res = await refreshUserSession();

      expect(res).toEqual({
        ok: true,
        accessToken: 'access:u-1:user',
        user: {
          id: 'u-1',
          username: 'alice',
          email: 'alice@example.com',
          name: 'Alice',
          avatar: null,
          role: 'user',
          tokens: 500,
          memorySearchEnabled: false,
          emailVerified: null,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      });
      expect(mocks.refreshTokenFindUnique).toHaveBeenCalledWith({
        where: { token: mocks.hashRefreshToken('valid-fresh') },
        include: {
          user: {
            select: expect.objectContaining({ status: true }),
          },
        },
      });
      expect(mocks.refreshTokenUpdate).not.toHaveBeenCalled();
      expect(mocks.setRefreshTokenCookie).not.toHaveBeenCalled();
    });

    it('剩余有效期不足 15 天时应顺延数据库过期时间并用同一原令牌续写 Cookie', async () => {
      mocks.getRefreshTokenFromCookie.mockResolvedValue('aging-token');
      mocks.refreshTokenFindUnique.mockResolvedValue({
        id: 'rt-aging',
        expiresAt: new Date(Date.now() + 5 * 86400 * 1000),
        user: { ...baseUser, role: 'admin' },
      });

      const res = await refreshUserSession();

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.accessToken).toBe('access:u-1:admin');
        expect(res.user.role).toBe('admin');
      }
      expect(mocks.refreshTokenUpdate).toHaveBeenCalledWith({
        where: { id: 'rt-aging' },
        data: { expiresAt: expect.any(Date) },
      });
      expect(mocks.setRefreshTokenCookie).toHaveBeenCalledWith('aging-token', expect.any(Date));
    });
  });

  describe('revokeCurrentSession', () => {
    it('存在 Cookie 时应清除 Cookie 并按摘要删除数据库会话记录', async () => {
      mocks.getRefreshTokenFromCookie.mockResolvedValue('active-token');
      const expectedHash = mocks.hashRefreshToken('active-token');

      await revokeCurrentSession();

      expect(mocks.clearRefreshTokenCookie).toHaveBeenCalledTimes(1);
      expect(mocks.refreshTokenDeleteMany).toHaveBeenCalledWith({
        where: { token: expectedHash },
      });
    });

    it('没有 Cookie 时应只清除 Cookie 且不查询数据库', async () => {
      mocks.getRefreshTokenFromCookie.mockResolvedValue(undefined);

      await revokeCurrentSession();

      expect(mocks.clearRefreshTokenCookie).toHaveBeenCalledTimes(1);
      expect(mocks.refreshTokenDeleteMany).not.toHaveBeenCalled();
    });

    it('删库遇到非预期异常时仅记录日志而不抛出中断登出', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      mocks.getRefreshTokenFromCookie.mockRejectedValueOnce(new Error('cookie read fail'));
      mocks.clearRefreshTokenCookie.mockRejectedValueOnce(new Error('cookie clear fail'));

      await expect(revokeCurrentSession()).resolves.toBeUndefined();

      mocks.getRefreshTokenFromCookie.mockResolvedValue('active-token');
      mocks.refreshTokenDeleteMany.mockRejectedValueOnce(new Error('unexpected failure'));
      await expect(revokeCurrentSession()).resolves.toBeUndefined();
      expect(errorSpy).toHaveBeenCalledWith('登出清理 refresh token 失败:', 'unexpected failure');

      errorSpy.mockClear();
      mocks.refreshTokenDeleteMany.mockRejectedValueOnce(new Error("Can't reach database server"));
      await expect(revokeCurrentSession()).resolves.toBeUndefined();
      expect(errorSpy).not.toHaveBeenCalled();

      errorSpy.mockRestore();
    });
  });
});
