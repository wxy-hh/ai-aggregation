import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/auth/get-current-user', () => ({
  getCurrentUser: vi.fn(async () => ({ id: 'u_1', role: 'user' })),
}));

vi.mock('@/lib/billing/request-id', () => ({
  getBillingRequestId: vi.fn(() => 'req-hb'),
  createBillingRequestId: vi.fn(() => 'req-hb'),
}));

vi.mock('@repo/redis', () => ({
  getRedisClient: () => ({}),
  QimenAnalysisStore: class {
    initializeAnalysis = vi.fn();
    saveBaseResult = vi.fn();
  },
  WorkerHeartbeatStore: class {
    isHealthy = vi.fn(async () => false);
  },
}));

vi.mock('@repo/queue', () => ({
  qimenBaseQueue: { add: vi.fn() },
  qimenSectionQueue: { addBulk: vi.fn() },
}));

import { POST } from './route';

describe('奇门 start Worker 心跳守卫', () => {
  it('production 下 Worker 心跳不健康返回 503 且不返回 success=true', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      const res = await POST(
        new NextRequest('http://localhost/api/destiny/qimen/analyze/start', {
          method: 'POST',
          body: JSON.stringify({
            context: { datetime: '2026-11-10 12:00', location: '北京', chartMethod: 'time', longitude: 116.4 },
            question: {
              category: 'career',
              description: '近期事业发展方向与关键节点如何选择',
              focus: 'short_term',
              outputStyle: 'plain',
              outputLength: 'brief',
            },
          }),
        })
      );
      expect(res.status).toBe(503);
      expect((await res.json()).success).not.toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
