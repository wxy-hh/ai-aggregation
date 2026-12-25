import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  currentUser: null as null | { id: string; role: string },
  getOwnerId: vi.fn(),
  getBaseResult: vi.fn(),
  getSectionResult: vi.fn(),
  getSectionStatus: vi.fn(),
  waitForSection: vi.fn(),
  getSectionError: vi.fn(),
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
    getBaseResult = mocks.getBaseResult;
    getSectionResult = mocks.getSectionResult;
    getSectionStatus = mocks.getSectionStatus;
    waitForSection = mocks.waitForSection;
    getSectionError = mocks.getSectionError;
  },
}));

import { GET } from './route';

function callSection(key: string, analysisId = 'task_1') {
  return GET(
    new NextRequest(`http://localhost/api/destiny/qimen/analyze/sections/${key}?analysisId=${analysisId}`),
    { params: Promise.resolve({ sectionKey: key }) }
  );
}

describe('GET /api/destiny/qimen/analyze/sections/[sectionKey] 鉴权与归属校验（US-9, US-10）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUser = { id: 'user_a', role: 'user' };
    mocks.getOwnerId.mockResolvedValue('user_a');
    mocks.getBaseResult.mockResolvedValue({ chartMeta: { dun: '阳遁' } });
    mocks.getSectionResult.mockResolvedValue({ strategy: '大吉' });
    mocks.getSectionStatus.mockResolvedValue('completed');
    mocks.getSectionError.mockResolvedValue(null);
    mocks.waitForSection.mockResolvedValue({ status: 'completed', data: { strategy: '大吉' } });
  });

  it('未登录请求分区结果返回 401，且不触发分区等待', async () => {
    mocks.currentUser = null;
    const res = await callSection('baseResult');
    expect(res.status).toBe(401);
    expect(mocks.waitForSection).not.toHaveBeenCalled();
    expect(mocks.getBaseResult).not.toHaveBeenCalled();
    expect(mocks.getSectionResult).not.toHaveBeenCalled();
  });

  it('本人查询 baseResult 成功返回 200', async () => {
    const res = await callSection('baseResult');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
  });

  it('他人任务返回 404 且不触发分区等待或结果读取', async () => {
    mocks.getOwnerId.mockResolvedValue('user_b');
    for (const key of ['baseResult', 'strategyOverview', 'timingWindows', 'chartSummary']) {
      const res = await callSection(key, 'other_user_task');
      expect(res.status).toBe(404);
      expect((await res.json()).success).toBe(false);
    }
    expect(mocks.waitForSection).not.toHaveBeenCalled();
    expect(mocks.getBaseResult).not.toHaveBeenCalled();
    expect(mocks.getSectionResult).not.toHaveBeenCalled();
  });

  it('无归属记录的历史任务返回 404', async () => {
    mocks.getOwnerId.mockResolvedValue(null);
    const res = await callSection('strategyOverview', 'legacy_task');
    expect(res.status).toBe(404);
    expect(mocks.waitForSection).not.toHaveBeenCalled();
  });

  it('非法 sectionKey 在本人归属确认后返回 400', async () => {
    const res = await callSection('invalid_section');
    expect(res.status).toBe(400);
  });

  it('baseResult 失败且错误文案为空字符串时保留空字符串（?? 语义而非 || 默认值）', async () => {
    mocks.getBaseResult.mockResolvedValueOnce(null);
    mocks.getSectionStatus.mockResolvedValueOnce('failed');
    mocks.getSectionError.mockResolvedValueOnce('');
    const res = await callSection('baseResult');
    const body = await res.json();
    expect(body.error).toBe('');
  });

  it('本人查询分区状态为 pending 时返回 202，status 非 pending 非 failed 返回对应 404/失败详情', async () => {
    mocks.getBaseResult.mockResolvedValueOnce(null);
    mocks.getSectionStatus.mockResolvedValueOnce('pending');
    const pendingRes = await callSection('baseResult');
    expect(pendingRes.status).toBe(202);

    mocks.getBaseResult.mockResolvedValueOnce(null);
    mocks.getSectionStatus.mockResolvedValueOnce('failed');
    mocks.getSectionError.mockResolvedValueOnce('起局失败详情');
    const failRes = await callSection('baseResult');
    expect(failRes.status).toBe(200);
    const failBody = await failRes.json();
    expect(failBody.status).toBe('failed');
    expect(failBody.success).toBe(false);

    // 分区（非 baseResult）未命中缓存且等待超时 pending
    mocks.getSectionResult.mockResolvedValueOnce(null);
    mocks.waitForSection.mockResolvedValueOnce({ status: 'pending' });
    const secPending = await callSection('strategyOverview');
    expect(secPending.status).toBe(202);
  });
});

