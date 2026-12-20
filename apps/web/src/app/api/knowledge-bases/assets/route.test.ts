import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  currentUser: { id: 'user_1', username: 'testuser' } as { id: string; username: string } | null,
  storageDownload: vi.fn(),
}));

vi.mock('@/lib/auth/get-current-user', () => ({
  getCurrentUser: vi.fn(async () => {
    if (!mocks.currentUser) {
      const { AuthError } = await import('@/lib/auth/errors');
      throw new AuthError('未授权访问', 'UNAUTHORIZED');
    }
    return mocks.currentUser;
  }),
}));

vi.mock('@repo/storage', () => ({
  createStorageProvider: vi.fn(() => ({
    download: mocks.storageDownload,
  })),
}));

import { GET } from './route';

describe('GET /api/knowledge-bases/assets (知识库持久化配图认证读取)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUser = { id: 'user_1', username: 'testuser' };
  });

  it('未登录请求返回 401', async () => {
    mocks.currentUser = null;
    const req = new NextRequest(
      'http://localhost:3030/api/knowledge-bases/assets?key=docs/user_1/url-1/v1/assets/img-1-aaaa1111.png'
    );
    const res = await GET(req);
    expect(res.status).toBe(401);
  });

  it('跨用户资产 key 或路径穿越一律返回 404 且绝不读取存储', async () => {
    for (const badKey of [
      'docs/user_other/url-1/v1/assets/img-1-aaaa1111.png',
      'docs/user_1/../user_other/v1/assets/img-1-aaaa1111.png',
      'docs/user_1/url-1/v1/content.md',
    ]) {
      const req = new NextRequest(
        `http://localhost:3030/api/knowledge-bases/assets?key=${encodeURIComponent(badKey)}`
      );
      const res = await GET(req);
      expect(res.status).toBe(404);
    }
    expect(mocks.storageDownload).not.toHaveBeenCalled();
  });

  it('合法归属配图返回 200、正确 MIME 与 nosniff 防嗅探头', async () => {
    const assetKey = 'docs/user_1/url-1/v1/assets/img-1-abcd1234.png';
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    mocks.storageDownload.mockResolvedValueOnce(pngBytes);

    const req = new NextRequest(
      `http://localhost:3030/api/knowledge-bases/assets?key=${encodeURIComponent(assetKey)}`
    );
    const res = await GET(req);

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/png');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(mocks.storageDownload).toHaveBeenCalledWith(assetKey);
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf).toEqual(pngBytes);
  });
});
