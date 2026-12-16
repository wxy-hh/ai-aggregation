import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  if (!process.env.DATABASE_URL) {
    process.env.DATABASE_URL = 'postgresql://weixiaoyu@localhost:5432/ai_aggregation';
  }
});

import { DEFAULT_FEISHU_INBOX_KB_NAME } from '@repo/shared';
import { prisma } from '../client';
import {
  countWeeklyChannelIngestDocs,
  deleteUserChannelBinding,
  getUserChannelBinding,
  listConnectedChannelBindings,
  resolveOrCreateDefaultKnowledgeBase,
  updateUserChannelBindingConfig,
  upsertUserChannelBinding,
} from '../channels';

describe('ChannelBindingStore 持久化、硬删兼容与默认库自愈', () => {
  let userAId: string;
  let userBId: string;
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  beforeAll(async () => {
    const userA = await prisma.user.create({
      data: { username: `ch_bind_a_${suffix}`, tokens: 10000 },
    });
    const userB = await prisma.user.create({
      data: { username: `ch_bind_b_${suffix}`, tokens: 10000 },
    });
    userAId = userA.id;
    userBId = userB.id;
  });

  afterAll(async () => {
    await prisma.user.deleteMany({
      where: { id: { in: [userAId, userBId] } },
    });
  });

  it('支持绑定创建/更新、查询、配置更新、连接列表与解绑', async () => {
    const appIdA = `cli_a_${suffix}`;
    const created = await upsertUserChannelBinding({
      userId: userAId,
      channelType: 'feishu',
      externalUserId: `ou_a_${suffix}`,
      tenantBrand: 'feishu',
      appId: appIdA,
      encryptedAppSecret: 'enc_secret_v1',
      status: 'connected',
    });

    expect(created.appId).toBe(appIdA);
    expect(created.p2pPlainTextBubble).toBe(false);

    const loaded = await getUserChannelBinding(userAId, 'feishu');
    expect(loaded?.id).toBe(created.id);

    const updated = await updateUserChannelBindingConfig(userAId, 'feishu', {
      p2pPlainTextBubble: true,
    });
    expect(updated?.p2pPlainTextBubble).toBe(true);

    const connectedList = await listConnectedChannelBindings('feishu');
    expect(connectedList.some((b) => b.id === created.id)).toBe(true);

    const deleted = await deleteUserChannelBinding(userAId, 'feishu');
    expect(deleted).toBe(true);
    expect(await getUserChannelBinding(userAId, 'feishu')).toBeNull();
  });

  it('硬删默认知识库（ADR-0090）后 defaultKbId 置空不级联删除绑定，并按 DefaultKbSelfHealing 自愈/懒创建', async () => {
    const kb1 = await prisma.knowledgeBase.create({
      data: { userId: userBId, name: '产品库' },
    });
    const kb2 = await prisma.knowledgeBase.create({
      data: { userId: userBId, name: '竞品库' },
    });

    const binding = await upsertUserChannelBinding({
      userId: userBId,
      channelType: 'feishu',
      externalUserId: `ou_b_${suffix}`,
      appId: `cli_b_${suffix}`,
      encryptedAppSecret: 'enc_b',
      defaultKbId: kb1.id,
      status: 'connected',
    });

    // 1. 有效默认库直接命中
    const direct = await resolveOrCreateDefaultKnowledgeBase(userBId, binding);
    expect(direct.id).toBe(kb1.id);
    expect(direct.autoCreated).toBe(false);

    // 2. 硬删 kb1 后，绑定保留且 defaultKbId 置空
    await prisma.knowledgeBase.delete({ where: { id: kb1.id } });
    const afterHardDelete = await getUserChannelBinding(userBId, 'feishu');
    expect(afterHardDelete).not.toBeNull();
    expect(afterHardDelete?.defaultKbId).toBeNull();

    // 3. 仍有活跃库 kb2：自动回退到 kb2 并自愈写回 defaultKbId
    const fallback = await resolveOrCreateDefaultKnowledgeBase(userBId, afterHardDelete!);
    expect(fallback.id).toBe(kb2.id);
    expect(fallback.autoCreated).toBe(false);
    const healed = await getUserChannelBinding(userBId, 'feishu');
    expect(healed?.defaultKbId).toBe(kb2.id);

    // 4. 删光所有知识库后（0 库）：首次入库自动懒创建「飞书收件箱」
    await prisma.knowledgeBase.delete({ where: { id: kb2.id } });
    const afterDeleteAll = await getUserChannelBinding(userBId, 'feishu');
    const lazyInbox = await resolveOrCreateDefaultKnowledgeBase(userBId, afterDeleteAll!);
    expect(lazyInbox.name).toBe(DEFAULT_FEISHU_INBOX_KB_NAME);
    expect(lazyInbox.autoCreated).toBe(true);

    const finalBinding = await getUserChannelBinding(userBId, 'feishu');
    expect(finalBinding?.defaultKbId).toBe(lazyInbox.id);
  });

  it('精确统计近 7 天经飞书入库的未软删文档数，且与 ChatSession 记忆清除隔离', async () => {
    const kb = await prisma.knowledgeBase.findFirstOrThrow({
      where: { userId: userBId, status: 'active' },
    });

    const now = new Date();
    const tenDaysAgo = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000);

    // 1. 命中：近 7 天且 metadata.channelType === 'feishu'
    await prisma.document.create({
      data: {
        knowledgeBaseId: kb.id,
        userId: userBId,
        name: '飞书文档1',
        storageKey: `docs/${userBId}/f1/v1/a.md`,
        status: 'ready',
        metadata: { channelType: 'feishu' },
        createdAt: now,
      },
    });
    // 2. 排除：已软删
    await prisma.document.create({
      data: {
        knowledgeBaseId: kb.id,
        userId: userBId,
        name: '飞书已删文档',
        storageKey: `docs/${userBId}/f2/v1/b.md`,
        status: 'ready',
        metadata: { channelType: 'feishu' },
        deletedAt: now,
        createdAt: now,
      },
    });
    // 3. 排除：超过 7 天
    await prisma.document.create({
      data: {
        knowledgeBaseId: kb.id,
        userId: userBId,
        name: '旧飞书文档',
        storageKey: `docs/${userBId}/f3/v1/c.md`,
        status: 'ready',
        metadata: { channelType: 'feishu' },
        createdAt: tenDaysAgo,
      },
    });
    // 4. 排除：Web 上传（无 channelType）
    await prisma.document.create({
      data: {
        knowledgeBaseId: kb.id,
        userId: userBId,
        name: 'Web上传文档',
        storageKey: `docs/${userBId}/w1/v1/d.md`,
        status: 'ready',
        metadata: {},
        createdAt: now,
      },
    });

    const weeklyCount = await countWeeklyChannelIngestDocs(userBId, 'feishu');
    expect(weeklyCount).toBe(1);

    // ADR-0058 隔离校验：建立 ChannelConversation 后删除全部 ChatSession，渠道会话不受影响
    const convId = `conv-ch-${suffix}`;
    await prisma.channelConversation.create({
      data: {
        id: convId,
        userId: userBId,
        channelType: 'feishu',
        externalChatId: 'oc_1',
        title: '渠道会话测试',
      },
    });
    await prisma.chatSession.deleteMany({ where: { userId: userBId } });
    const preserved = await prisma.channelConversation.findUnique({ where: { id: convId } });
    expect(preserved).not.toBeNull();
  });
});
