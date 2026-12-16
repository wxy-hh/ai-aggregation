/**
 * 渠道会话按需导入详情接口
 * GET /api/channel-conversations/[id]
 */

import { NextRequest } from 'next/server';
import { getUserChannelConversationWithMessages } from '@repo/db';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getCurrentUser(req);
    const { id } = await context.params;
    const convId = typeof id === 'string' ? id.trim() : '';
    if (!convId) {
      return ApiError.notFound('会话不存在或无权访问');
    }

    const record = await getUserChannelConversationWithMessages(user.id, convId);
    if (!record) {
      return ApiError.notFound('会话不存在或无权访问');
    }

    return createSuccessResponse({
      conversation: {
        id: record.id,
        channelType: record.channelType,
        externalChatId: record.externalChatId,
        chatType: record.chatType,
        title: record.title,
        version: record.version,
        lastCompletedAt: record.lastCompletedAt?.toISOString() ?? null,
        createdAt: record.createdAt.toISOString(),
        updatedAt: record.updatedAt.toISOString(),
      },
      messages: record.messages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        versionNumber: m.versionNumber,
        attachments: m.attachments,
        artifacts: m.artifacts,
        citations: m.citations,
        createdAt: m.createdAt.toISOString(),
      })),
    });
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[channel-conversations] 读取渠道会话失败:', error);
    return ApiError.internalError('加载渠道会话失败');
  }
}
