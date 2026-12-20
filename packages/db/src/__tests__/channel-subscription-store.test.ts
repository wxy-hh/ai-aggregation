import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  if (!process.env.DATABASE_URL) {
    process.env.DATABASE_URL = 'postgresql://weixiaoyu@localhost:5432/ai_aggregation';
  }
});

import { CHANNEL_SUBSCRIPTION_MAX_PER_USER, computeNextSubscriptionRunAt } from '@repo/shared';
import { prisma } from '../client';
import {
  claimDueChannelSubscriptions,
  createUserChannelSubscription,
  deleteUserChannelSubscription,
  getUserChannelSubscription,
  listUserChannelSubscriptions,
  loadRecentUserWorkspaceDigestContext,
  markChannelSubscriptionRunResult,
  recordChannelSubscriptionFeedback,
  updateUserChannelSubscription,
} from '../channels';

describe('ChannelSubscriptionStore 持久化、5条限额、CAS抢占与3次失败自动暂停', () => {
  let userAId: string;
  let userBId: string;
  let kbId: string;
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  beforeAll(async () => {
    const userA = await prisma.user.create({
      data: { username: `ch_sub_a_${suffix}`, tokens: 10000 },
    });
    const userB = await prisma.user.create({
      data: { username: `ch_sub_b_${suffix}`, tokens: 10000 },
    });
    userAId = userA.id;
    userBId = userB.id;

    const kb = await prisma.knowledgeBase.create({
      data: {
        userId: userAId,
        name: `简报测试库_${suffix}`,
      },
    });
    kbId = kb.id;
  });

  afterAll(async () => {
    await prisma.user.deleteMany({
      where: { id: { in: [userAId, userBId] } },
    });
  });

  it('严格执行单用户 5 条上限与跨用户 ACL 隔离', async () => {
    const createdIds: string[] = [];
    for (let i = 1; i <= CHANNEL_SUBSCRIPTION_MAX_PER_USER; i += 1) {
      const res = await createUserChannelSubscription({
        userId: userAId,
        channelType: 'feishu',
        title: `简报订阅 ${i}`,
        prompt: `测试定时简报指令 ${i}`,
        frequency: 'daily',
        hour: 9,
        minute: i,
        nextRunAt: new Date(Date.now() + 60 * 60 * 1000),
      });
      expect(res.ok).toBe(true);
      if (res.ok) createdIds.push(res.subscription.id);
    }

    // 第 6 条必须被事务拒绝
    const sixth = await createUserChannelSubscription({
      userId: userAId,
      channelType: 'feishu',
      title: '第 6 条超限订阅',
      prompt: '应当被拒绝',
      frequency: 'daily',
      hour: 10,
      minute: 0,
      nextRunAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    expect(sixth.ok).toBe(false);
    if (!sixth.ok) {
      expect(sixth.code).toBe('SUBSCRIPTION_LIMIT_REACHED');
    }

    // 跨用户隔离：userB 看不到、改不动、删不掉 userA 的订阅
    const firstId = createdIds[0]!;
    expect(await getUserChannelSubscription(userBId, firstId)).toBeNull();
    expect(await updateUserChannelSubscription(userBId, firstId, { status: 'paused' })).toBeNull();
    expect(await recordChannelSubscriptionFeedback(userBId, firstId, 'helpful')).toBeNull();
    expect(await deleteUserChannelSubscription(userBId, firstId)).toBe(false);

    // 清理后允许再次创建
    expect(await deleteUserChannelSubscription(userAId, firstId)).toBe(true);
    const listA = await listUserChannelSubscriptions(userAId, 'feishu');
    expect(listA).toHaveLength(CHANNEL_SUBSCRIPTION_MAX_PER_USER - 1);
  });

  it('CAS 原子抢占防止多实例重复触发，连续失败 3 次自动暂停并在恢复时清零', async () => {
    const dueTime = new Date(Date.now() - 2 * 60 * 1000);
    const subRes = await createUserChannelSubscription({
      userId: userBId,
      channelType: 'feishu',
      title: '多实例抢占验证',
      prompt: '每周五汇总进度',
      frequency: 'daily',
      hour: 9,
      minute: 0,
      nextRunAt: dueTime,
    });
    expect(subRes.ok).toBe(true);
    if (!subRes.ok) return;
    const subId = subRes.subscription.id;

    // 并发两路抢占，只允许合计 1 次命中该 subId
    const [claim1, claim2] = await Promise.all([
      claimDueChannelSubscriptions(new Date(), computeNextSubscriptionRunAt, 20),
      claimDueChannelSubscriptions(new Date(), computeNextSubscriptionRunAt, 20),
    ]);
    const hits = [...claim1, ...claim2].filter((r) => r.id === subId);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.nextRunAt.getTime()).toBeGreaterThan(Date.now());

    // 连续失败 1 次、2 次保持 active，第 3 次自动暂停
    const f1 = await markChannelSubscriptionRunResult({
      userId: userBId,
      subscriptionId: subId,
      status: 'failed',
      error: '网络抖动',
    });
    expect(f1.autoPaused).toBe(false);
    expect(f1.subscription?.consecutiveFailures).toBe(1);

    const f2 = await markChannelSubscriptionRunResult({
      userId: userBId,
      subscriptionId: subId,
      status: 'failed',
      error: '上游超时',
    });
    expect(f2.autoPaused).toBe(false);
    expect(f2.subscription?.consecutiveFailures).toBe(2);

    const f3 = await markChannelSubscriptionRunResult({
      userId: userBId,
      subscriptionId: subId,
      status: 'failed',
      error: '飞书鉴权失败',
    });
    expect(f3.autoPaused).toBe(true);
    expect(f3.subscription?.status).toBe('paused');
    expect(f3.subscription?.pauseReason).toContain('连续 3 次执行失败');

    // 恢复为 active 时必须清零失败计数与 pauseReason
    const resumed = await updateUserChannelSubscription(userBId, subId, { status: 'active' });
    expect(resumed?.status).toBe('active');
    expect(resumed?.consecutiveFailures).toBe(0);
    expect(resumed?.pauseReason).toBeNull();

    // 反馈计数与卡片一键暂停
    const afterHelpful = await recordChannelSubscriptionFeedback(userBId, subId, 'helpful');
    expect(afterHelpful?.helpfulCount).toBe(1);
    const afterNoise = await recordChannelSubscriptionFeedback(userBId, subId, 'noise');
    expect(afterNoise?.noiseCount).toBe(1);
    const afterPause = await recordChannelSubscriptionFeedback(userBId, subId, 'pause');
    expect(afterPause?.status).toBe('paused');
  });

  it('loadRecentUserWorkspaceDigestContext 仅聚合时间窗内未删除文档与渠道会话', async () => {
    const recentDoc = await prisma.document.create({
      data: {
        userId: userAId,
        knowledgeBaseId: kbId,
        name: '近期竞品调研.md',
        storageKey: `test/recent_${suffix}.md`,
        status: 'ready',
      },
    });
    const deletedDoc = await prisma.document.create({
      data: {
        userId: userAId,
        knowledgeBaseId: kbId,
        name: '已删草稿.md',
        storageKey: `test/deleted_${suffix}.md`,
        status: 'ready',
        deletedAt: new Date(),
      },
    });
    const conv = await prisma.channelConversation.create({
      data: {
        id: `conv-sub-${suffix}`,
        userId: userAId,
        channelType: 'feishu',
        title: '产品海报创作',
        chatType: 'p2p',
      },
    });

    const ctx = await loadRecentUserWorkspaceDigestContext(
      userAId,
      new Date(Date.now() - 24 * 60 * 60 * 1000)
    );

    expect(ctx.recentDocuments.some((d) => d.id === recentDoc.id)).toBe(true);
    expect(ctx.recentDocuments.some((d) => d.id === deletedDoc.id)).toBe(false);
    expect(ctx.recentConversations.some((c) => c.id === conv.id)).toBe(true);
  });
});
