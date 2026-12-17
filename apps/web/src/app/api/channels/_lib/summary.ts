/**
 * 渠道概览 DTO 构造与知识库选项查询（绝不暴露密钥）
 */

import {
  countWeeklyChannelIngestDocs,
  getUserChannelBinding,
  prisma,
  updateUserChannelBindingConfig,
  type UserChannelBinding,
} from '@repo/db';
import {
  deriveChannelViewStatus,
  FEISHU_PERSONAL_TENANT_ERROR_CODE,
  maskAppId,
  type ChannelHealthHeartbeat,
  type ChannelKnowledgeBaseOption,
  type ChannelsOverviewResponse,
  type FeishuChannelSummary,
} from '@repo/shared';
import { decryptChannelSecret } from '@repo/shared/server';
import { publishFeishuBindingEvent, readFeishuBindingHealth } from './binding-sync';
import { verifyFeishuAppCredentials } from './feishu-client';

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

/** 聚合返回 `/api/channels` 所需的完整概览（若处于待审批态则按需探测是否已放行） */
export async function buildChannelsOverview(userId: string): Promise<ChannelsOverviewResponse> {
  const [initialBinding, weeklyIngestCount, knowledgeBases] = await Promise.all([
    getUserChannelBinding(userId, 'feishu'),
    countWeeklyChannelIngestDocs(userId, 'feishu'),
    loadChannelKnowledgeBases(userId),
  ]);

  let binding = initialBinding;
  if (binding && binding.status === 'pending_approval') {
    try {
      const appSecret = decryptChannelSecret(binding.encryptedAppSecret);
      const verification = await verifyFeishuAppCredentials({
        appId: binding.appId,
        appSecret,
      });
      if (verification.ok) {
        const activated = await updateUserChannelBindingConfig(userId, 'feishu', {
          status: 'connected',
          disconnectReason: null,
          lastSyncAt: new Date(),
        });
        if (activated) {
          binding = activated;
          await publishFeishuBindingEvent({
            action: 'upsert',
            bindingId: activated.id,
            userId,
            at: Date.now(),
            isNewBinding: true,
          }).catch(() => undefined);
        }
      } else if (
        !verification.pendingApproval &&
        verification.code === FEISHU_PERSONAL_TENANT_ERROR_CODE
      ) {
        const rejected = await updateUserChannelBindingConfig(userId, 'feishu', {
          status: 'disconnected',
          disconnectReason: verification.error,
        });
        if (rejected) {
          binding = rejected;
        }
      }
    } catch {
      // 密钥解密或瞬态网络异常时保持 pending_approval 态，避免阻塞概览页
    }
  }

  const heartbeat = binding ? await readFeishuBindingHealth(binding.id) : null;

  return {
    feishu: toFeishuChannelSummary(binding, heartbeat, weeklyIngestCount),
    knowledgeBases,
  };
}
