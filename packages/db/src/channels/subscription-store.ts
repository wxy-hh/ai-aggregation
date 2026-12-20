/**
 * 渠道定时简报订阅（ChannelSubscription）仓储与到期原子抢占（PRD-06 场景 4 / ADR-0095）
 */

import type { ChannelSubscription } from '@prisma/client';
import {
  CHANNEL_SUBSCRIPTION_AUTO_PAUSE_FAILURES,
  CHANNEL_SUBSCRIPTION_DEFAULT_TIMEZONE,
  CHANNEL_SUBSCRIPTION_MAX_PER_USER,
  computeNextSubscriptionRunAt,
  type ChannelSubscriptionFeedbackAction,
  type ChannelSubscriptionFrequency,
  type ChannelSubscriptionLastRunStatus,
  type ChannelSubscriptionStatus,
  type ChannelType,
} from '@repo/shared';
import { prisma } from '../client';
import type { ChannelDbClient } from './binding-store';

export interface CreateChannelSubscriptionRepoInput {
  userId: string;
  channelType?: ChannelType;
  title: string;
  prompt: string;
  frequency: ChannelSubscriptionFrequency;
  dayOfWeek?: number | null;
  hour: number;
  minute: number;
  timezone?: string;
  targetChatId?: string | null;
  nextRunAt: Date;
}

export type CreateChannelSubscriptionRepoResult =
  | { ok: true; subscription: ChannelSubscription }
  | { ok: false; code: 'SUBSCRIPTION_LIMIT_REACHED'; message: string };

export interface UpdateChannelSubscriptionRepoPatch {
  title?: string;
  prompt?: string;
  frequency?: ChannelSubscriptionFrequency;
  dayOfWeek?: number | null;
  hour?: number;
  minute?: number;
  status?: ChannelSubscriptionStatus;
  pauseReason?: string | null;
  nextRunAt?: Date;
}

export interface RecentWorkspaceDigestContext {
  recentDocuments: Array<{
    id: string;
    name: string;
    knowledgeBaseName: string;
    createdAt: Date;
  }>;
  recentConversations: Array<{
    id: string;
    title: string;
    updatedAt: Date;
  }>;
}

/** 列出当前用户名下订阅列表（按创建时间正序，跨用户严格隔离） */
export async function listUserChannelSubscriptions(
  userId: string,
  channelType: ChannelType = 'feishu',
  db: ChannelDbClient = prisma
): Promise<ChannelSubscription[]> {
  return db.channelSubscription.findMany({
    where: { userId, channelType },
    orderBy: { createdAt: 'asc' },
  });
}

/** 按 userId + id 查询单条订阅（跨用户返回 null） */
export async function getUserChannelSubscription(
  userId: string,
  subscriptionId: string,
  db: ChannelDbClient = prisma
): Promise<ChannelSubscription | null> {
  return db.channelSubscription.findFirst({
    where: { id: subscriptionId, userId },
  });
}

/** 创建订阅（事务内硬检查每用户 5 条上限） */
export async function createUserChannelSubscription(
  input: CreateChannelSubscriptionRepoInput,
  db: ChannelDbClient = prisma
): Promise<CreateChannelSubscriptionRepoResult> {
  const channelType = input.channelType ?? 'feishu';
  return db.$transaction(async (tx) => {
    const existingCount = await tx.channelSubscription.count({
      where: { userId: input.userId, channelType },
    });
    if (existingCount >= CHANNEL_SUBSCRIPTION_MAX_PER_USER) {
      return {
        ok: false,
        code: 'SUBSCRIPTION_LIMIT_REACHED',
        message: `每位用户最多同时保留 ${CHANNEL_SUBSCRIPTION_MAX_PER_USER} 条定时简报订阅，请先清理不需要的订阅后再新建。`,
      };
    }

    const subscription = await tx.channelSubscription.create({
      data: {
        userId: input.userId,
        channelType,
        title: input.title,
        prompt: input.prompt,
        frequency: input.frequency,
        dayOfWeek: input.frequency === 'weekly' ? (input.dayOfWeek ?? 5) : null,
        hour: input.hour,
        minute: input.minute,
        timezone: input.timezone ?? CHANNEL_SUBSCRIPTION_DEFAULT_TIMEZONE,
        targetChatId: input.targetChatId ?? null,
        status: 'active',
        nextRunAt: input.nextRunAt,
      },
    });

    return { ok: true, subscription };
  });
}

/** 更新订阅配置或启停状态（恢复为 active 时重置连续失败计数与暂停原因） */
export async function updateUserChannelSubscription(
  userId: string,
  subscriptionId: string,
  patch: UpdateChannelSubscriptionRepoPatch,
  db: ChannelDbClient = prisma
): Promise<ChannelSubscription | null> {
  const existing = await getUserChannelSubscription(userId, subscriptionId, db);
  if (!existing) return null;

  const nextFrequency = patch.frequency ?? (existing.frequency as ChannelSubscriptionFrequency);
  const nextDayOfWeek =
    nextFrequency === 'weekly'
      ? (patch.dayOfWeek !== undefined ? (patch.dayOfWeek ?? 5) : (existing.dayOfWeek ?? 5))
      : null;
  const nextHour = patch.hour ?? existing.hour;
  const nextMinute = patch.minute ?? existing.minute;
  const scheduleChanged =
    patch.frequency !== undefined ||
    patch.dayOfWeek !== undefined ||
    patch.hour !== undefined ||
    patch.minute !== undefined ||
    (patch.status === 'active' && existing.status !== 'active');

  const computedNextRunAt =
    patch.nextRunAt ??
    (scheduleChanged
      ? computeNextSubscriptionRunAt({
          frequency: nextFrequency,
          dayOfWeek: nextDayOfWeek,
          hour: nextHour,
          minute: nextMinute,
          timezone: existing.timezone,
        })
      : undefined);

  return db.channelSubscription.update({
    where: { id: existing.id },
    data: {
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.prompt !== undefined ? { prompt: patch.prompt } : {}),
      ...(patch.frequency !== undefined ? { frequency: patch.frequency } : {}),
      dayOfWeek: nextDayOfWeek,
      ...(patch.hour !== undefined ? { hour: patch.hour } : {}),
      ...(patch.minute !== undefined ? { minute: patch.minute } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.status === 'active'
        ? { consecutiveFailures: 0, pauseReason: null }
        : patch.pauseReason !== undefined
          ? { pauseReason: patch.pauseReason }
          : {}),
      ...(computedNextRunAt ? { nextRunAt: computedNextRunAt } : {}),
    },
  });
}

/** 按 userId 隔离删除订阅 */
export async function deleteUserChannelSubscription(
  userId: string,
  subscriptionId: string,
  db: ChannelDbClient = prisma
): Promise<boolean> {
  const result = await db.channelSubscription.deleteMany({
    where: { id: subscriptionId, userId },
  });
  return result.count > 0;
}

/** 记录简报卡片按钮/文字反馈，或一键暂停订阅 */
export async function recordChannelSubscriptionFeedback(
  userId: string,
  subscriptionId: string,
  action: ChannelSubscriptionFeedbackAction,
  db: ChannelDbClient = prisma
): Promise<ChannelSubscription | null> {
  const existing = await getUserChannelSubscription(userId, subscriptionId, db);
  if (!existing) return null;

  if (action === 'helpful') {
    return db.channelSubscription.update({
      where: { id: existing.id },
      data: { helpfulCount: { increment: 1 } },
    });
  }
  if (action === 'noise') {
    return db.channelSubscription.update({
      where: { id: existing.id },
      data: { noiseCount: { increment: 1 } },
    });
  }
  return db.channelSubscription.update({
    where: { id: existing.id },
    data: {
      status: 'paused',
      pauseReason: '用户通过简报卡片主动暂停订阅',
    },
  });
}

/**
 * 原子条件抢占到期的定时订阅（CAS `status='active' AND nextRunAt=row.nextRunAt`）：
 * 抢占时同步把 `nextRunAt` 推进至下个周期，彻底避免 Worker 多实例并发重复投递。
 */
export async function claimDueChannelSubscriptions(
  now: Date = new Date(),
  computeNextFn: (
    schedule: {
      frequency: ChannelSubscriptionFrequency;
      dayOfWeek?: number | null;
      hour: number;
      minute: number;
      timezone?: string;
    },
    fromDate?: Date
  ) => Date = computeNextSubscriptionRunAt,
  limit = 10,
  db: ChannelDbClient = prisma
): Promise<ChannelSubscription[]> {
  const candidates = await db.channelSubscription.findMany({
    where: {
      status: 'active',
      nextRunAt: { lte: now },
    },
    orderBy: { nextRunAt: 'asc' },
    take: Math.min(Math.max(1, limit), 50),
  });

  const claimed: ChannelSubscription[] = [];
  for (const row of candidates) {
    const nextRunAt = computeNextFn(
      {
        frequency: row.frequency as ChannelSubscriptionFrequency,
        dayOfWeek: row.dayOfWeek,
        hour: row.hour,
        minute: row.minute,
        timezone: row.timezone,
      },
      now
    );

    const cas = await db.channelSubscription.updateMany({
      where: {
        id: row.id,
        status: 'active',
        nextRunAt: row.nextRunAt,
      },
      data: { nextRunAt },
    });

    if (cas.count === 1) {
      claimed.push({
        ...row,
        nextRunAt,
      });
    }
  }

  return claimed;
}

/** 回写订阅单次执行状态；连续失败达到 3 次自动置为 paused 防止打扰 */
export async function markChannelSubscriptionRunResult(
  input: {
    userId: string;
    subscriptionId: string;
    status: ChannelSubscriptionLastRunStatus;
    error?: string | null;
    runAt?: Date;
  },
  db: ChannelDbClient = prisma
): Promise<{ autoPaused: boolean; subscription: ChannelSubscription | null }> {
  const existing = await getUserChannelSubscription(input.userId, input.subscriptionId, db);
  if (!existing) {
    return { autoPaused: false, subscription: null };
  }

  const runAt = input.runAt ?? new Date();
  if (input.status !== 'failed') {
    const updated = await db.channelSubscription.update({
      where: { id: existing.id },
      data: {
        lastRunAt: runAt,
        lastRunStatus: input.status,
        lastError: null,
        consecutiveFailures: 0,
      },
    });
    return { autoPaused: false, subscription: updated };
  }

  const nextFailures = existing.consecutiveFailures + 1;
  const shouldAutoPause = nextFailures >= CHANNEL_SUBSCRIPTION_AUTO_PAUSE_FAILURES;
  const safeError = (input.error?.trim() || '定时简报执行未成功').slice(0, 500);

  const updated = await db.channelSubscription.update({
    where: { id: existing.id },
    data: {
      lastRunAt: runAt,
      lastRunStatus: 'failed',
      lastError: safeError,
      consecutiveFailures: nextFailures,
      ...(shouldAutoPause
        ? {
            status: 'paused',
            pauseReason: `连续 ${nextFailures} 次执行失败已自动暂停：${safeError}`,
          }
        : {}),
    },
  });

  return { autoPaused: shouldAutoPause, subscription: updated };
}

/** 查询用户指定时间窗内近期入库文档与工作台/渠道产出标题，作为定时简报上下文 */
export async function loadRecentUserWorkspaceDigestContext(
  userId: string,
  sinceDate: Date,
  db: ChannelDbClient = prisma
): Promise<RecentWorkspaceDigestContext> {
  const [docs, convs] = await Promise.all([
    db.document.findMany({
      where: {
        userId,
        deletedAt: null,
        createdAt: { gte: sinceDate },
      },
      orderBy: { createdAt: 'desc' },
      take: 15,
      select: {
        id: true,
        name: true,
        createdAt: true,
        knowledgeBase: {
          select: { name: true },
        },
      },
    }),
    db.channelConversation.findMany({
      where: {
        userId,
        updatedAt: { gte: sinceDate },
      },
      orderBy: { updatedAt: 'desc' },
      take: 8,
      select: {
        id: true,
        title: true,
        updatedAt: true,
      },
    }),
  ]);

  return {
    recentDocuments: docs.map((d) => ({
      id: d.id,
      name: d.name,
      knowledgeBaseName: d.knowledgeBase?.name ?? '默认知识库',
      createdAt: d.createdAt,
    })),
    recentConversations: convs,
  };
}
