import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { ChannelDbClient, ChannelSubscription } from '@repo/db';

const mockUpsertScheduler = vi.fn(async () => ({}));
const mockQueueClose = vi.fn(async () => undefined);

vi.mock('bullmq', () => ({
  Worker: class FakeWorker {
    name: string;
    constructor(name: string) {
      this.name = name;
    }
  },
  Queue: class FakeQueue {
    upsertJobScheduler = mockUpsertScheduler;
    close = mockQueueClose;
  },
}));

import {
  CHANNEL_BRIEFING_SCHEDULER_ID,
  processChannelBriefingTick,
  registerChannelBriefingSchedule,
} from './channel-briefing';

function makeDueSub(id: string, userId = 'u-1'): ChannelSubscription {
  return {
    id,
    userId,
    channelType: 'feishu',
    title: `简报 ${id}`,
    prompt: '汇总本周工作产出',
    frequency: 'daily',
    dayOfWeek: null,
    hour: 9,
    minute: 0,
    timezone: 'Asia/Shanghai',
    targetChatId: null,
    status: 'active',
    pauseReason: null,
    consecutiveFailures: 0,
    helpfulCount: 0,
    noiseCount: 0,
    lastRunAt: null,
    lastRunStatus: null,
    lastError: null,
    nextRunAt: new Date('2026-12-18T01:00:00.000Z'),
    createdAt: new Date('2026-12-17T00:00:00.000Z'),
    updatedAt: new Date('2026-12-17T00:00:00.000Z'),
  };
}

describe('channel-briefing 定时巡检调度 Worker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('无到期订阅时直接跳过内网 HTTP 调用', async () => {
    const db = {
      channelSubscription: {
        findMany: vi.fn(async () => []),
      },
    } as unknown as ChannelDbClient;
    const fetchFn = vi.fn();

    const summary = await processChannelBriefingTick({
      db,
      fetchFn: fetchFn as unknown as typeof fetch,
      nowFn: () => new Date('2026-12-18T01:05:00.000Z'),
    });

    expect(summary).toEqual({ claimed: 0, succeeded: 0, failed: 0 });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('CAS 抢占多条到期订阅，成功触发内网端点且单条异常不阻塞后续投递与失败记数', async () => {
    const sub1 = makeDueSub('sub-ok', 'u-1');
    const sub2 = makeDueSub('sub-http500', 'u-2');
    const sub3 = makeDueSub('sub-throw', 'u-3');

    const updateFn = vi.fn(async () => ({ ...sub2, consecutiveFailures: 1 }));
    const db = {
      channelSubscription: {
        findMany: vi.fn(async () => [sub1, sub2, sub3]),
        updateMany: vi.fn(async () => ({ count: 1 })),
        findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
          where.id === 'sub-http500' ? sub2 : sub3
        ),
        update: updateFn,
      },
    } as unknown as ChannelDbClient;

    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { subscriptionId: string };
      expect(init?.headers).toMatchObject({
        Authorization: 'Bearer worker-internal-secret',
      });
      if (body.subscriptionId === 'sub-ok') {
        return new Response(JSON.stringify({ ok: true, status: 'success' }), { status: 200 });
      }
      if (body.subscriptionId === 'sub-http500') {
        return new Response(JSON.stringify({ error: '服务重启中' }), { status: 503 });
      }
      throw new Error('ECONNREFUSED');
    });

    const summary = await processChannelBriefingTick({
      db,
      fetchFn: fetchFn as unknown as typeof fetch,
      webInternalUrl: 'http://127.0.0.1:3030/',
      internalSecret: 'worker-internal-secret',
      nowFn: () => new Date('2026-12-18T01:05:00.000Z'),
    });

    expect(summary).toEqual({ claimed: 3, succeeded: 1, failed: 2 });
    expect(fetchFn).toHaveBeenCalledTimes(3);
    // HTTP 503 与网络异常两条均应触发 Worker 兜底失败回写
    expect(updateFn).toHaveBeenCalledTimes(2);
  });

  it('registerChannelBriefingSchedule 注册东八区每分钟幂等调度并在 finally 关闭临时队列', async () => {
    await registerChannelBriefingSchedule();
    expect(mockUpsertScheduler).toHaveBeenCalledWith(
      CHANNEL_BRIEFING_SCHEDULER_ID,
      { pattern: '* * * * *', tz: 'Asia/Shanghai' },
      expect.objectContaining({ name: 'channel-briefing-tick' })
    );
    expect(mockQueueClose).toHaveBeenCalledTimes(1);
  });
});
