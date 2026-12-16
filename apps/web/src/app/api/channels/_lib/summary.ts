/**
 * 渠道概览 DTO 构造与知识库选项查询（绝不暴露密钥）
 */

import {
  countWeeklyChannelIngestDocs,
  getUserChannelBinding,
  prisma,
  type UserChannelBinding,
} from '@repo/db';
import {
  deriveChannelViewStatus,
  maskAppId,
  type ChannelHealthHeartbeat,
  type ChannelKnowledgeBaseOption,
  type ChannelsOverviewResponse,
  type FeishuChannelSummary,
} from '@repo/shared';
import { readFeishuBindingHealth } from './binding-sync';

/** 把绑定实体投影为对外安全的渠道摘要（严禁回传密文或明文 App Secret） */
export function toFeishuChannelSummary(
  binding: UserChannelBinding | null,
  heartbeat: ChannelHealthHeartbeat | null,
  weeklyIngestCount: number
): FeishuChannelSummary {
  const derived = deriveChannelViewStatus(binding, heartbeat);
  return {
    channelType: 'feishu',
    status: derived.status,
    connectionOnline: derived.connectionOnline,
    disconnectReason: derived.disconnectReason,
    appIdMasked: binding ? maskAppId(binding.appId) : null,
    externalUserId: binding?.externalUserId ?? null,
    tenantBrand: binding?.tenantBrand ?? null,
    defaultKbId: binding?.defaultKbId ?? null,
    p2pPlainTextBubble: binding?.p2pPlainTextBubble ?? false,
    lastSyncAt: binding?.lastSyncAt ? binding.lastSyncAt.toISOString() : null,
    weeklyIngestCount,
  };
}

/** 加载用户当前活跃知识库列表供配置选择器消费 */
async function loadChannelKnowledgeBases(
  userId: string
): Promise<ChannelKnowledgeBaseOption[]> {
  const rows = await prisma.knowledgeBase.findMany({
    where: { userId, status: 'active' },
    include: {
      _count: {
        select: {
          documents: {
            where: { deletedAt: null },
          },
        },
      },
    },
    orderBy: { updatedAt: 'desc' },
  });

  return rows.map((kb) => ({
    id: kb.id,
    name: kb.name,
    documentCount: kb._count.documents,
  }));
}

/** 聚合返回 `/api/channels` 所需的完整概览 */
export async function buildChannelsOverview(userId: string): Promise<ChannelsOverviewResponse> {
  const [binding, weeklyIngestCount, knowledgeBases] = await Promise.all([
    getUserChannelBinding(userId, 'feishu'),
    countWeeklyChannelIngestDocs(userId, 'feishu'),
    loadChannelKnowledgeBases(userId),
  ]);

  const heartbeat = binding ? await readFeishuBindingHealth(binding.id) : null;

  return {
    feishu: toFeishuChannelSummary(binding, heartbeat, weeklyIngestCount),
    knowledgeBases,
  };
}
