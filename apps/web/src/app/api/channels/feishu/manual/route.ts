/**
 * 手动接入飞书自建应用接口（高级兜底）
 * POST /api/channels/feishu/manual
 */

import { NextRequest } from 'next/server';
import {
  countWeeklyChannelIngestDocs,
  getUserChannelBinding,
  prisma,
  upsertUserChannelBinding,
} from '@repo/db';
import { manualFeishuBindingSchema } from '@repo/shared';
import { encryptChannelSecret } from '@repo/shared/server';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';
import { verifyFeishuAppCredentials } from '../../_lib/feishu-client';
import { publishFeishuBindingEvent } from '../../_lib/binding-sync';
import { toFeishuChannelSummary } from '../../_lib/summary';

export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser(req);

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return ApiError.badRequest('请求体格式不正确');
    }

    const parsed = manualFeishuBindingSchema.safeParse(body);
    if (!parsed.success) {
      const msg = parsed.error.errors[0]?.message || '请填写完整的 App ID 与 App Secret';
      return ApiError.badRequest(msg);
    }

    if (typeof parsed.data.defaultKbId === 'string') {
      const kb = await prisma.knowledgeBase.findFirst({
        where: {
          id: parsed.data.defaultKbId,
          userId: user.id,
          status: 'active',
        },
        select: { id: true },
      });
      if (!kb) {
        return ApiError.notFound('指定的默认知识库不存在或无权限');
      }
    }

    const verification = await verifyFeishuAppCredentials({
      appId: parsed.data.appId,
      appSecret: parsed.data.appSecret,
    });

    if (!verification.ok && !verification.pendingApproval) {
      return ApiError.badRequest(verification.error);
    }

    const existingBinding = await getUserChannelBinding(user.id, 'feishu');
    const persistedStatus = verification.ok ? 'connected' : 'pending_approval';
    const encryptedAppSecret = encryptChannelSecret(parsed.data.appSecret);
    const saved = await upsertUserChannelBinding({
      userId: user.id,
      channelType: 'feishu',
      externalUserId: parsed.data.externalUserId ?? null,
      tenantBrand: 'feishu',
      appId: parsed.data.appId,
      encryptedAppSecret,
      status: persistedStatus,
      disconnectReason: verification.ok ? null : verification.error,
      defaultKbId: parsed.data.defaultKbId ?? undefined,
      lastSyncAt: new Date(),
    });

    await publishFeishuBindingEvent({
      action: 'upsert',
      bindingId: saved.id,
      userId: user.id,
      at: Date.now(),
      ...(persistedStatus === 'connected' && !existingBinding ? { isNewBinding: true } : {}),
    });

    const weeklyCount = await countWeeklyChannelIngestDocs(user.id, 'feishu');
    return createSuccessResponse(
      { feishu: toFeishuChannelSummary(saved, null, weeklyCount) },
      persistedStatus === 'connected'
        ? '飞书自建应用接入成功'
        : '飞书应用已提交，等待企业管理员审批放行'
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[channels/feishu/manual] 手动接入失败:', error);
    return ApiError.internalError('接入飞书应用失败，请稍后重试');
  }
}
