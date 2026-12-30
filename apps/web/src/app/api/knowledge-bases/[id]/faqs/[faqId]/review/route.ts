/**
 * 标准问答复核确认路由（工单 07 / ADR-0106）
 * 仅处理人工确认「可独立使用」动作：解除 pending_review、清空来源绑定并解绑依赖，
 * 绝不覆盖用户手动停用状态（enabled = false）。
 */

import { NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, confirmFaqIndependentUse } from '@repo/db';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import {
  ApiError,
  ErrorCode,
  createErrorResponse,
  createSuccessResponse,
  handleAuthError,
} from '@/lib/api/responses';

const reviewFaqSchema = z.object({
  action: z.literal('confirm_independent', {
    message: '不支持的复核操作',
  }),
  expectedEditRevision: z.number().int().positive('预期修订号必须为正整数').optional(),
});

/**
 * 确认标准问答脱离原来源独立使用
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; faqId: string }> }
) {
  try {
    const user = await getCurrentUser(req);
    const { id: knowledgeBaseId, faqId } = await params;

    const kb = await prisma.knowledgeBase.findUnique({
      where: { id: knowledgeBaseId },
      select: { id: true, userId: true, status: true },
    });

    if (!kb || kb.userId !== user.id || kb.status === 'archived') {
      return ApiError.notFound('知识库不存在或无权访问');
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return ApiError.badRequest('请求体格式不正确');
    }

    const parsed = reviewFaqSchema.safeParse(body);
    if (!parsed.success) {
      const errorMsg = parsed.error.issues[0]?.message || '参数校验失败';
      return ApiError.badRequest(errorMsg);
    }

    // 校验 faqId 归属路径参数指定的知识库，防止借其他活跃库 URL 绕过已归档库写冻结（ADR-0105 / ADR-0108）
    const existingFaq = await prisma.knowledgeFaq.findFirst({
      where: { id: faqId, userId: user.id, knowledgeBaseId },
      select: { id: true },
    });
    if (!existingFaq) {
      return ApiError.notFound('问答对不存在或无权操作');
    }

    const result = await confirmFaqIndependentUse({
      userId: user.id,
      faqId,
      expectedEditRevision: parsed.data.expectedEditRevision,
    });

    if (result.status === 'not_found') {
      return ApiError.notFound('问答对不存在或无权操作');
    }

    if (result.status === 'conflict') {
      return createErrorResponse(
        '条目已被其他操作修改，请刷新后重试',
        ErrorCode.INVALID_REQUEST,
        409,
        { currentEditRevision: result.currentEditRevision }
      );
    }

    return createSuccessResponse({ faq: result.faq }, '已确认独立使用');
  } catch (error) {
    if (error instanceof AuthError || (error as { name?: string })?.name === 'AuthError') {
      return handleAuthError(error as AuthError);
    }
    console.error('[faqs] 确认独立使用失败:', error);
    return ApiError.internalError('复核操作失败，请稍后重试');
  }
}
