import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  currentUser: null as null | { id: string; role: string },
  getOwnerId: vi.fn(),
  getAllStatuses: vi.fn(),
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

vi.mock('@repo/redis', () => ({
  getRedisClient: () => ({}),
  QimenAnalysisStore: class {
    getOwnerId = mocks.getOwnerId;
    getAllStatuses = mocks.getAllStatuses;
  },
}));

import { GET } from './route';

describe('GET /api/destiny/qimen/analyze/status 鉴权与归属校验（US-9, US-10）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUser = { id: 'user_a', role: 'user' };
    mocks.getOwnerId.mockResolvedValue('user_a');
    mocks.getAllStatuses.mockResolvedValue({ baseResult: 'completed', strategyOverview: 'pending' });
  });

  it('未登录请求返回 401 且不读取任务状态', async () => {
    mocks.currentUser = null;
    const res = await GET(new NextRequest('http://localhost/api/destiny/qimen/analyze/status?analysisId=task_1'));
    expect(res.status).toBe(401);
    expect((await res.json()).success).toBe(false);
    expect(mocks.getAllStatuses).not.toHaveBeenCalled();
  });

  it('有归属记录但状态不存在时返回 404 且 success 为 false', async () => {
    mocks.getAllStatuses.mockResolvedValueOnce(null);
    const res = await GET(new NextRequest('http://localhost/api/destiny/qimen/analyze/status?analysisId=gone'));
    expect(res.status).toBe(404);
    expect((await res.json()).success).toBe(false);
  });

  it('缺少 analysisId 返回 400', async () => {
    const res = await GET(new NextRequest('http://localhost/api/destiny/qimen/analyze/status'));
    expect(res.status).toBe(400);
    expect((await res.json()).success).toBe(false);
  });

  it('本人查询返回 200 且 statuses 结构与加固前一致', async () => {
    const res = await GET(new NextRequest('http://localhost/api/destiny/qimen/analyze/status?analysisId=task_1'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      success: true,
      analysisId: 'task_1',
      statuses: { baseResult: 'completed', strategyOverview: 'pending' },
    });
  });

  it('查询属于他人的任务返回 404 且不返回状态数据', async () => {
    mocks.getOwnerId.mockResolvedValue('user_b');
    const res = await GET(new NextRequest('http://localhost/api/destiny/qimen/analyze/status?analysisId=task_1'));
    expect(res.status).toBe(404);
    expect((await res.json()).success).toBe(false);
    expect(mocks.getAllStatuses).not.toHaveBeenCalled();
  });

  it('查询无归属记录的历史任务返回 404', async () => {
    mocks.getOwnerId.mockResolvedValue(null);
    const res = await GET(new NextRequest('http://localhost/api/destiny/qimen/analyze/status?analysisId=legacy_1'));
    expect(res.status).toBe(404);
    expect((await res.json()).success).toBe(false);
    expect(mocks.getAllStatuses).not.toHaveBeenCalled();
  });
});
