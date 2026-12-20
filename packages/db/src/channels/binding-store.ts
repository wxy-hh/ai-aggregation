/**
 * 渠道绑定持久化与默认知识库自愈仓储 (PRD-06 / ADR-0093)
 */

import type { PrismaClient, UserChannelBinding } from '@prisma/client';
import {
  DEFAULT_FEISHU_INBOX_KB_NAME,
  type ChannelPersistedStatus,
  type ChannelType,
} from '@repo/shared';
import { prisma } from '../client';

export type ChannelDbClient = PrismaClient;

export interface UpsertChannelBindingInput {
  userId: string;
  channelType: ChannelType;
  externalUserId?: string | null;
  tenantBrand?: string | null;
  appId: string;
  encryptedAppSecret: string;
  status?: ChannelPersistedStatus;
  disconnectReason?: string | null;
  defaultKbId?: string | null;
  p2pPlainTextBubble?: boolean;
  lastSyncAt?: Date | null;
}

export interface UpdateChannelBindingConfigPatch {
  defaultKbId?: string | null;
  p2pPlainTextBubble?: boolean;
  status?: ChannelPersistedStatus;
  disconnectReason?: string | null;
  externalUserId?: string | null;
  lastSyncAt?: Date | null;
}

export interface ResolvedDefaultKnowledgeBase {
  id: string;
  name: string;
  autoCreated: boolean;
}

/** 按用户与渠道类型查询绑定记录 */
export async function getUserChannelBinding(
  userId: string,
  channelType: ChannelType,
  db: ChannelDbClient = prisma
): Promise<UserChannelBinding | null> {
  return db.userChannelBinding.findUnique({
    where: {
      userId_channelType: { userId, channelType },
    },
  });
}

/** 创建或覆盖更新用户的渠道绑定 */
export async function upsertUserChannelBinding(
  input: UpsertChannelBindingInput,
  db: ChannelDbClient = prisma
): Promise<UserChannelBinding> {
  return db.userChannelBinding.upsert({
    where: {
      userId_channelType: {
        userId: input.userId,
        channelType: input.channelType,
      },
    },
    create: {
      userId: input.userId,
      channelType: input.channelType,
      externalUserId: input.externalUserId ?? null,
      tenantBrand: input.tenantBrand ?? null,
      appId: input.appId,
      encryptedAppSecret: input.encryptedAppSecret,
      status: input.status ?? 'connected',
      disconnectReason: input.disconnectReason ?? null,
      defaultKbId: input.defaultKbId ?? null,
      p2pPlainTextBubble: input.p2pPlainTextBubble ?? false,
      lastSyncAt: input.lastSyncAt ?? null,
    },
    update: {
      externalUserId: input.externalUserId ?? undefined,
      tenantBrand: input.tenantBrand ?? undefined,
      appId: input.appId,
      encryptedAppSecret: input.encryptedAppSecret,
      status: input.status ?? 'connected',
      disconnectReason: input.disconnectReason ?? null,
      ...(input.defaultKbId !== undefined ? { defaultKbId: input.defaultKbId } : {}),
      ...(input.p2pPlainTextBubble !== undefined
        ? { p2pPlainTextBubble: input.p2pPlainTextBubble }
        : {}),
      ...(input.lastSyncAt !== undefined ? { lastSyncAt: input.lastSyncAt } : {}),
    },
  });
}

/** 更新用户的渠道配置或状态（不存在返回 null） */
export async function updateUserChannelBindingConfig(
  userId: string,
  channelType: ChannelType,
  patch: UpdateChannelBindingConfigPatch,
  db: ChannelDbClient = prisma
): Promise<UserChannelBinding | null> {
  const existing = await getUserChannelBinding(userId, channelType, db);
  if (!existing) return null;

  return db.userChannelBinding.update({
    where: { id: existing.id },
    data: {
      ...(patch.defaultKbId !== undefined ? { defaultKbId: patch.defaultKbId } : {}),
      ...(patch.p2pPlainTextBubble !== undefined
        ? { p2pPlainTextBubble: patch.p2pPlainTextBubble }
        : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.disconnectReason !== undefined
        ? { disconnectReason: patch.disconnectReason }
        : {}),
      ...(patch.externalUserId !== undefined ? { externalUserId: patch.externalUserId } : {}),
      ...(patch.lastSyncAt !== undefined ? { lastSyncAt: patch.lastSyncAt } : {}),
    },
  });
}

/** 解绑用户的渠道授权；返回是否确实删除了记录 */
export async function deleteUserChannelBinding(
  userId: string,
  channelType: ChannelType,
  db: ChannelDbClient = prisma
): Promise<boolean> {
  const result = await db.userChannelBinding.deleteMany({
    where: { userId, channelType },
  });
  return result.count > 0;
}

/** 列出指定渠道全部处于已连接授权态的绑定（供 Worker 启动拉起长连接） */
export async function listConnectedChannelBindings(
  channelType: ChannelType,
  db: ChannelDbClient = prisma
): Promise<UserChannelBinding[]> {
  return db.userChannelBinding.findMany({
    where: {
      channelType,
      status: 'connected',
    },
    orderBy: { updatedAt: 'desc' },
  });
}

/** 统计近 7 天通过指定渠道入库且未软删除的文档篇数 */
export async function countWeeklyChannelIngestDocs(
  userId: string,
  channelType: ChannelType = 'feishu',
  db: ChannelDbClient = prisma
): Promise<number> {
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  return db.document.count({
    where: {
      userId,
      deletedAt: null,
      createdAt: { gte: sevenDaysAgo },
      metadata: {
        path: ['channelType'],
        equals: channelType,
      },
    },
  });
}

/**
 * DefaultKbSelfHealing（默认库自愈与懒创建，ADR-0093）：
 * 1. 若绑定已指向有效的活跃知识库，直接返回；
 * 2. 若默认库因 ADR-0090 硬删除而失效或未配置，但名下仍有活跃库，回退至最近更新的活跃库并自愈写回 defaultKbId；
 * 3. 若名下 0 个活跃知识库，则自动懒创建「飞书收件箱」默认库并写回 defaultKbId。
 */
export async function resolveOrCreateDefaultKnowledgeBase(
  userId: string,
  binding: Pick<UserChannelBinding, 'id' | 'defaultKbId'>,
  db: ChannelDbClient = prisma
): Promise<ResolvedDefaultKnowledgeBase> {
  return db.$transaction(async (tx) => {
    if (binding.defaultKbId) {
      const currentKb = await tx.knowledgeBase.findFirst({
        where: {
          id: binding.defaultKbId,
          userId,
          status: 'active',
        },
        select: { id: true, name: true },
      });
      if (currentKb) {
        return { id: currentKb.id, name: currentKb.name, autoCreated: false };
      }
    }

    const latestActiveKb = await tx.knowledgeBase.findFirst({
      where: { userId, status: 'active' },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, name: true },
    });

    if (latestActiveKb) {
      await tx.userChannelBinding.update({
        where: { id: binding.id },
        data: { defaultKbId: latestActiveKb.id },
      });
      return { id: latestActiveKb.id, name: latestActiveKb.name, autoCreated: false };
    }

    const createdKb = await tx.knowledgeBase.create({
      data: {
        userId,
        name: DEFAULT_FEISHU_INBOX_KB_NAME,
        description: '飞书随手转发资料自动归档的默认知识库',
        status: 'active',
      },
      select: { id: true, name: true },
    });

    await tx.userChannelBinding.update({
      where: { id: binding.id },
      data: { defaultKbId: createdKb.id },
    });

    return { id: createdKb.id, name: createdKb.name, autoCreated: true };
  });
}
