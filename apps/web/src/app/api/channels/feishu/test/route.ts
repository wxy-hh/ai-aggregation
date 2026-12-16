/**
 * 飞书渠道连通性测试消息接口
 * POST /api/channels/feishu/test
 */

import { NextRequest } from 'next/server';
import { getUserChannelBinding, updateUserChannelBindingConfig } from '@repo/db';
import { decryptChannelSecret } from '@repo/shared/server';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';
import { buildFeishuTestCard, sendFeishuCardMessage } from '../../_lib/feishu-client';

export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser(req);
    const binding = await getUserChannelBinding(user.id, 'feishu');
    if (!binding) {
      return ApiError.notFound('尚未绑定飞书渠道');
    }

    if (!binding.externalUserId) {
      return ApiError.badRequest(
        '当前手动绑定尚未记录你的飞书 Open ID；请先在飞书给机器人发一条「帮助」，或填写 Open ID 后再发送测试消息'
      );
    }

    const appSecret = decryptChannelSecret(binding.encryptedAppSecret);
    const sentAtLabel = new Intl.DateTimeFormat('zh-CN', {
      hour12: false,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(new Date());

    const result = await sendFeishuCardMessage({
      appId: binding.appId,
      appSecret,
      receiveId: binding.externalUserId,
      receiveIdType: 'open_id',
      card: buildFeishuTestCard(sentAtLabel),
    });

    if (!result.ok) {
      return ApiError.badRequest(result.error);
    }

    await updateUserChannelBindingConfig(user.id, 'feishu', {
      lastSyncAt: new Date(),
    });

    return createSuccessResponse(
      { messageId: result.messageId },
      '测试消息已发送至你的飞书私聊，请注意查收'
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[channels/feishu/test] 发送测试消息失败:', error);
    return ApiError.internalError('发送测试消息失败，请稍后重试');
  }
}
