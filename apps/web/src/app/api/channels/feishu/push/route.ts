import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, ErrorCode, handleAuthError } from '@/lib/api/responses';
import { pushWebMessageToFeishu } from '../../_lib/feishu-push';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const pushSchema = z.object({
  conversationId: z.string().trim().max(128).optional().nullable(),
  title: z.string().trim().max(120).optional(),
  userPrompt: z.string().max(4000).optional(),
  content: z.string().trim().min(1, '推送正文不能为空').max(64_000),
  images: z
    .array(
      z.object({
        url: z.string().trim().url(),
        prompt: z.string().optional(),
        size: z.string().optional(),
      })
    )
    .max(3)
    .optional(),
  citations: z.array(z.string()).max(20).optional(),
  artifacts: z.array(z.unknown()).max(10).optional(),
});

/** Web 端显式「推到飞书」接口 */
export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser(req);
    const rawBody = await req.json().catch(() => null);
    const parsed = pushSchema.safeParse(rawBody);
    if (!parsed.success) {
      return ApiError.badRequest('推送请求参数无效');
    }

    const result = await pushWebMessageToFeishu({
      userId: user.id,
      ...parsed.data,
    });

    if (!result.ok) {
      return NextResponse.json(
        {
          success: false,
          error: result.error,
          errorCode: ErrorCode.INVALID_REQUEST,
          code: result.code,
        },
        { status: 400 }
      );
    }

    return createSuccessResponse(
      {
        conversationId: result.conversationId,
        channelMessageId: result.channelMessageId,
        feishuMessageId: result.feishuMessageId,
      },
      '已推送到你的飞书私聊'
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[channels/feishu/push] 推回飞书失败:', error);
    return ApiError.internalError('推送到飞书失败，请稍后重试');
  }
}
