import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => {
  process.env.AUTH_SECRET = 'test-secret-key-for-artifact-dispatch-32c!';
  return {
    userFindUnique: vi.fn(),
    check: vi.fn(),
    dispatchArtifact: vi.fn(),
  };
});

vi.mock('@repo/db', () => ({
  prisma: {
    user: { findUnique: mocks.userFindUnique },
  },
}));

vi.mock('@repo/redis', () => ({
  getRedisClient: () => ({
    get: vi.fn(async () => null),
    del: vi.fn(async () => 0),
    incr: vi.fn(async () => 1),
    expire: vi.fn(async () => 1),
  }),
}));

vi.mock('@repo/shared/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@repo/shared/server')>();
  class FakeRateLimiter {
    check = mocks.check;
  }
  return { ...actual, RateLimiter: FakeRateLimiter };
});

vi.mock('@/lib/artifacts/dispatcher', () => ({
  dispatchArtifact: mocks.dispatchArtifact,
}));

import { POST } from './route';
import { signAccessToken } from '@/lib/auth/jwt';

function createReq(
  body: Record<string, unknown>,
  token: string | null = signAccessToken('user_1', 'user')
) {
  return new NextRequest('http://localhost/api/artifacts/dispatch', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-real-ip': '203.0.113.30',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

const VALID_BODY = {
  artifactId: 'art-1',
  title: '调研报告',
  content: '# 核心结论\n\n详细内容',
  type: 'markdown',
  targetKind: 'webhook',
  targetId: 'wh-1',
};

describe('POST /api/artifacts/dispatch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.check.mockResolvedValue({ allowed: true, remaining: 19, reset: 0 });
    mocks.userFindUnique.mockResolvedValue({ id: 'user_1', username: 'u1', role: 'user' });
  });

  it('未登录返回 401，限流返回 429，非法 image 类型返回 400', async () => {
    expect((await POST(createReq(VALID_BODY, null))).status).toBe(401);

    mocks.check.mockResolvedValueOnce({ allowed: false, remaining: 0, reset: 60 });
    expect((await POST(createReq(VALID_BODY))).status).toBe(429);

    expect((await POST(createReq({ ...VALID_BODY, type: 'image' }))).status).toBe(400);
    expect(mocks.dispatchArtifact).not.toHaveBeenCalled();
  });

  it('正常直发返回 200；目标不存在映射 404；业务失败映射 400', async () => {
    mocks.dispatchArtifact.mockResolvedValueOnce({
      ok: true,
      targetKind: 'webhook',
      targetId: 'wh-1',
      targetName: '飞书群机器人',
      summary: '发送成功（HTTP 200）',
      statusCode: 200,
      truncated: false,
    });
    const okRes = await POST(createReq(VALID_BODY));
    const okPayload = await okRes.json();
    expect(okRes.status).toBe(200);
    expect(okPayload.data).toMatchObject({ targetName: '飞书群机器人', statusCode: 200 });

    mocks.dispatchArtifact.mockResolvedValueOnce({
      ok: false,
      httpStatus: 404,
      error: '目标工具不存在或无权访问',
    });
    expect((await POST(createReq(VALID_BODY))).status).toBe(404);

    mocks.dispatchArtifact.mockResolvedValueOnce({
      ok: false,
      httpStatus: 400,
      error: '该工具已停用',
    });
    expect((await POST(createReq(VALID_BODY))).status).toBe(400);
  });
});
