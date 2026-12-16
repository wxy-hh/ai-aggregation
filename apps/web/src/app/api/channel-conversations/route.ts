/**
 * 渠道会话列表接口（供 Web `/chat` 侧边栏静默同步飞书近期会话）
 * GET /api/channel-conversations
 */

import { NextRequest } from 'next/server';
import { listUserChannelConversations } from '@repo/db';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser(req);
    const records = await listUserChannelConversations(user.id, 20);

    return createSuccessResponse({
      conversations: records.map((record) => ({
        id: record.id,
        channelType: record.channelType,
        externalChatId: record.externalChatId,
        chatType: record.chatType,
        title: record.title,
        version: record.version,
        lastCompletedAt: record.lastCompletedAt?.toISOString() ?? null,
        createdAt: record.createdAt.toISOString(),
        updatedAt: record.updatedAt.toISOString(),
      })),
    });
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[channel-conversations] 查询渠道会话列表失败:', error);
    return ApiError.internalError('加载渠道会话列表失败');
  }
}
