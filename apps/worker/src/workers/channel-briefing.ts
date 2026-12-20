/**
 * 渠道定时简报巡检调度 Worker（PRD-06 场景 4 / ADR-0095）
 *
 * 每分钟巡检一次到期的 ChannelSubscription（固定 Asia/Shanghai 口径），
 * 通过数据库 CAS 原子抢占后调用 Web 受保护内网端点 `/api/internal/feishu/run-briefing` 执行并投递卡片。
 */

import { Queue, Worker } from 'bullmq';
import {
  claimDueChannelSubscriptions,
  markChannelSubscriptionRunResult,
  prisma,
  type ChannelDbClient,
} from '@repo/db';
import { computeNextSubscriptionRunAt } from '@repo/shared';
import { resolveBullMQConnectionOptions } from '@repo/shared/server';
import { logger } from '@repo/logger';
import { resolveWebInternalUrl } from '../feishu/chat-delivery';

const CHANNEL_BRIEFING_QUEUE_NAME = 'channel-briefing';
export const CHANNEL_BRIEFING_SCHEDULER_ID = 'channel-briefing-minute-tick';

export interface ProcessChannelBriefingTickDeps {
  db?: ChannelDbClient;
  fetchFn?: typeof fetch;
  webInternalUrl?: string;
  internalSecret?: string;
  nowFn?: () => Date;
  limit?: number;
}

export interface ChannelBriefingTickSummary {
  claimed: number;
  succeeded: number;
  failed: number;
}

/** 单次巡检到期定时简报订阅并触发投递（支持测试注入 DB 与 fetchFn） */
export async function processChannelBriefingTick(
  deps: ProcessChannelBriefingTickDeps = {}
): Promise<ChannelBriefingTickSummary> {
  const db = deps.db ?? prisma;
  const fetchFn = deps.fetchFn ?? fetch;
  const now = (deps.nowFn ?? (() => new Date()))();
  const webInternalUrl = resolveWebInternalUrl(deps.webInternalUrl);
  const internalSecret =
    deps.internalSecret ??
    process.env.INTERNAL_CHANNEL_SECRET?.trim() ??
    '';

  const claimed = await claimDueChannelSubscriptions(
    now,
    computeNextSubscriptionRunAt,
    deps.limit ?? 10,
    db
  );

  if (claimed.length === 0) {
    return { claimed: 0, succeeded: 0, failed: 0 };
  }

  let succeeded = 0;
  let failed = 0;

  for (const sub of claimed) {
    try {
      const response = await fetchFn(`${webInternalUrl}/api/internal/feishu/run-briefing`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(internalSecret ? { Authorization: `Bearer ${internalSecret}` } : {}),
        },
        body: JSON.stringify({
          userId: sub.userId,
          subscriptionId: sub.id,
        }),
      });

      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
      } | null;

      if (response.ok && payload?.ok) {
        succeeded += 1;
      } else {
        failed += 1;
        // 非 2xx 或未落库失败状态时兜底记录失败，避免 Web 不可达导致漏计连续失败次数
        if (!response.ok) {
          await markChannelSubscriptionRunResult(
            {
              userId: sub.userId,
              subscriptionId: sub.id,
              status: 'failed',
              error: payload?.error || `内网简报接口返回 HTTP ${response.status}`,
              runAt: now,
            },
            db
          );
        }
      }
    } catch (error) {
      failed += 1;
      const errMsg = error instanceof Error ? error.message : String(error);
      logger.error(
        `触发定时简报执行异常 (subscriptionId=${sub.id})`,
        error instanceof Error ? error : new Error(errMsg)
      );
      await markChannelSubscriptionRunResult(
        {
          userId: sub.userId,
          subscriptionId: sub.id,
          status: 'failed',
          error: errMsg,
          runAt: now,
        },
        db
      );
    }
  }

  return {
    claimed: claimed.length,
    succeeded,
    failed,
  };
}

/** 消费定时简报巡检任务的 BullMQ Worker */
export const channelBriefingWorker = new Worker(
  CHANNEL_BRIEFING_QUEUE_NAME,
  async () => {
    return processChannelBriefingTick();
  },
  {
    // 必须关闭 autorun：构造期自动 run 会让 isRunning() 恒为 true，
    // 从而命中 index.ts 的「先关闭再 run」分支并在已关闭连接上二次 run，
    // 抛出未监听的 error 事件导致 Worker 进程崩溃、飞书长连接无从建立。
    autorun: false,
    connection: resolveBullMQConnectionOptions(process.env),
    concurrency: 1,
  }
);

/** 注册每分钟巡检一次的幂等 BullMQ Job Scheduler（Asia/Shanghai） */
export async function registerChannelBriefingSchedule(): Promise<void> {
  const queue = new Queue(CHANNEL_BRIEFING_QUEUE_NAME, {
    connection: resolveBullMQConnectionOptions(process.env),
  });

  try {
    await queue.upsertJobScheduler(
      CHANNEL_BRIEFING_SCHEDULER_ID,
      {
        pattern: '* * * * *',
        tz: 'Asia/Shanghai',
      },
      {
        name: 'channel-briefing-tick',
        data: {},
        opts: {
          removeOnComplete: 20,
          removeOnFail: 20,
        },
      }
    );
    logger.info('[ChannelBriefing] 已注册定时简报分钟级巡检调度 (* * * * * / Asia/Shanghai)');
  } finally {
    await queue.close();
  }
}
