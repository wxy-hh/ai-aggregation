import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockExecuteBriefing = vi.fn();

vi.mock('@/app/api/channels/_lib/briefing-runner', () => ({
  executeFeishuSubscriptionBriefing: (...args: unknown[]) => mockExecuteBriefing(...args),
}));

import { POST } from './route';

describe('/api/internal/feishu/run-briefing POST', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('Fail-Closed 鉴权：未配置返回 503，口令错误返回 401，参数缺失返回 400', async () => {
    const prev = process.env.INTERNAL_CHANNEL_SECRET;
    try {
      delete process.env.INTERNAL_CHANNEL_SECRET;
      const res503 = await POST(
        new Request('http://localhost/api/internal/feishu/run-briefing', {
          method: 'POST',
          body: JSON.stringify({ userId: 'u1', subscriptionId: 'sub1' }),
        })
      );
      expect(res503.status).toBe(503);

      process.env.INTERNAL_CHANNEL_SECRET = 'internal-shared-secret-test';
      const res401 = await POST(
        new Request('http://localhost/api/internal/feishu/run-briefing', {
          method: 'POST',
          headers: { Authorization: 'Bearer invalid-secret' },
          body: JSON.stringify({ userId: 'u1', subscriptionId: 'sub1' }),
        })
      );
      expect(res401.status).toBe(401);

      const res400 = await POST(
        new Request('http://localhost/api/internal/feishu/run-briefing', {
          method: 'POST',
          headers: { Authorization: 'Bearer internal-shared-secret-test' },
          body: JSON.stringify({ userId: '' }),
        })
      );
      expect(res400.status).toBe(400);
    } finally {
      if (prev === undefined) delete process.env.INTERNAL_CHANNEL_SECRET;
      else process.env.INTERNAL_CHANNEL_SECRET = prev;
    }
  });

  it('鉴权与参数合法时按 trigger=schedule 调用执行器并返回执行结果', async () => {
    const prev = process.env.INTERNAL_CHANNEL_SECRET;
    process.env.INTERNAL_CHANNEL_SECRET = 'internal-shared-secret-test';
    mockExecuteBriefing.mockResolvedValueOnce({
      ok: true,
      status: 'success',
      feishuMessageId: 'om_sched_1',
      conversationId: 'conv-s1',
    });

    try {
      const res = await POST(
        new Request('http://localhost/api/internal/feishu/run-briefing', {
          method: 'POST',
          headers: { Authorization: 'Bearer internal-shared-secret-test' },
          body: JSON.stringify({ userId: 'u1', subscriptionId: 'sub1' }),
        })
      );
      expect(res.status).toBe(200);
      expect(mockExecuteBriefing).toHaveBeenCalledWith({
        userId: 'u1',
        subscriptionId: 'sub1',
        trigger: 'schedule',
      });
      expect(await res.json()).toEqual({
        ok: true,
        status: 'success',
        feishuMessageId: 'om_sched_1',
        conversationId: 'conv-s1',
      });
    } finally {
      if (prev === undefined) delete process.env.INTERNAL_CHANNEL_SECRET;
      else process.env.INTERNAL_CHANNEL_SECRET = prev;
    }
  });
});
