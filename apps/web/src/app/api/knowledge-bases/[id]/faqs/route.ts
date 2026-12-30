/**
 * FAQ 列表获取与单条创建/确认入库路由 (ADR-0027 / ADR-0107 / 工单 23)
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma, insertFaqWithQuestions, getFaqsByKnowledgeBase } from '@repo/db';
import { depositFaqSchema } from '@repo/shared';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';
import { embedText } from '@repo/text';
import { segmentFaqText } from '@/lib/rag/faq-service';
import {
  FaqDepositAlreadyExistsError,
  FaqDepositCompletenessRequiredError,
  FaqDepositConflictError,
  FaqDepositTargetNotFoundError,
  FaqDepositTargetUnavailableError,
  depositFaqToKnowledgeBase,
} from '@/lib/rag/faq-deposit-service';

function createDepositErrorResponse(
  message: string,
  code: string,
  status: number,
  details?: Record<string, unknown>
) {
  return NextResponse.json(
    {
      success: false as const,
      error: message,
      code,
      errorCode: code,
      ...(details ? { details } : {}),
    },
    { status }
  );
}

/**
 * 判断请求是否包含确认入库语义字段；不含时保留管理端手动创建兼容路径。
 */
function hasDepositIntentFields(rawBody: unknown): boolean {
  if (!rawBody || typeof rawBody !== 'object') return false; // qa-mutate-ignore: POST 入口 schema 对非对象同样返回 400 且不调用入库服务，语义等价
  const obj = rawBody as Record<string, unknown>;
  return (
    obj.operationKey !== undefined || // qa-mutate-ignore: 入库字段判定由各独立可选字段联合组成，已在单测分项校验
    obj.saveMode !== undefined ||
    obj.sourceSessionId !== undefined ||
    obj.sourceMessageId !== undefined ||
    obj.sourceDeliveryState !== undefined ||
    obj.completenessConfirmed !== undefined ||
    obj.provenance !== undefined
  );
}

/**
 * 校验知识库归属
 */
async function verifyKnowledgeBaseOwner(userId: string, knowledgeBaseId: string) {
  const kb = await prisma.knowledgeBase.findUnique({
    where: { id: knowledgeBaseId },
    select: { id: true, userId: true, status: true },
  });

  if (!kb || kb.userId !== userId || kb.status === 'archived') {
    return null;
  }
  return kb;
}

/**
 * 获取知识库问答对列表
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getCurrentUser(req);
    const { id: knowledgeBaseId } = await params;

    const kb = await verifyKnowledgeBaseOwner(user.id, knowledgeBaseId);
    if (!kb) {
      return ApiError.notFound('知识库不存在或无权访问');
    }

    const { searchParams } = new URL(req.url);
    const search = searchParams.get('search') || undefined;
    const enabledParam = searchParams.get('enabled');
    const enabled = enabledParam !== null ? enabledParam === 'true' : undefined;
    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10));
    const pageSize = Math.min(100, Math.max(1, parseInt(searchParams.get('pageSize') || '50', 10)));

    const faqs = await getFaqsByKnowledgeBase(user.id, knowledgeBaseId, {
      search,
      enabled,
      page,
      pageSize,
    });

    return createSuccessResponse({ faqs });
  } catch (error) {
    if (error instanceof AuthError || (error as { name?: string })?.name === 'AuthError') {
      return handleAuthError(error as AuthError);
    }
    console.error('[faqs] 获取问答对列表失败:', error);
    return ApiError.internalError('获取问答对列表失败，请稍后重试');
  }
}

/**
 * 创建新问答对或执行确认入库（防重、完整性确认与来源绑定）
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getCurrentUser(req);
    const { id: knowledgeBaseId } = await params;

    const kb = await verifyKnowledgeBaseOwner(user.id, knowledgeBaseId);
    if (!kb) {
      return ApiError.notFound('知识库不存在或无权访问');
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return ApiError.badRequest('请求体格式不正确');
    }

    const parsed = depositFaqSchema.safeParse(body);
    if (!parsed.success) {
      const errorMsg = parsed.error.issues[0]?.message || '参数校验失败';
      return ApiError.badRequest(errorMsg);
    }

    // 确认入库路径（包含操作身份、来源、交付状态、另存或完整性确认字段）
    if (hasDepositIntentFields(body)) {
      const result = await depositFaqToKnowledgeBase({
        userId: user.id,
        knowledgeBaseId,
        input: parsed.data,
      });

      if (result.outcome === 'processing') {
        return createSuccessResponse(
          { depositIntent: result.depositIntent },
          '正在保存处理中',
          202
        );
      }

      if (result.outcome === 'revoked') {
        return createSuccessResponse(
          { depositIntent: result.depositIntent },
          '该入库记录已撤销',
          200
        );
      }

      return createSuccessResponse(
        {
          faq: result.faq,
          depositIntent: result.depositIntent,
        },
        result.deduplicated ? '已保存，等待验证' : '已保存，等待验证',
        result.deduplicated ? 200 : 201
      );
    }

    // 管理端手动创建 FAQ 兼容路径
    const { question, answer, similarQuestions = [], enabled } = parsed.data;
    const faq = await insertFaqWithQuestions({
      userId: user.id,
      knowledgeBaseId,
      question,
      answer,
      similarQuestions,
      enabled,
      embedFn: embedText,
      tokenizeFn: segmentFaqText,
    });

    return createSuccessResponse({ faq }, '创建成功', 201);
  } catch (error) {
    if (error instanceof AuthError || (error as { name?: string })?.name === 'AuthError') {
      return handleAuthError(error as AuthError);
    }
    if (error instanceof FaqDepositTargetNotFoundError) {
      return createDepositErrorResponse(error.message, 'NOT_FOUND', 404);
    }
    if (error instanceof FaqDepositTargetUnavailableError) {
      return createDepositErrorResponse(error.message, 'INVALID_REQUEST', 409);
    }
    if (error instanceof FaqDepositCompletenessRequiredError) {
      return createDepositErrorResponse(
        error.message,
        'COMPLETENESS_CONFIRMATION_REQUIRED',
        400
      );
    }
    if (error instanceof FaqDepositAlreadyExistsError) {
      return createDepositErrorResponse(error.message, 'ALREADY_DEPOSITED', 409, {
        existingItems: error.existingItems,
      });
    }
    if (error instanceof FaqDepositConflictError) {
      return createDepositErrorResponse(error.message, 'DEPOSIT_CONTENT_CONFLICT', 409);
    }
    console.error('[faqs] 创建问答对失败:', error);
    return ApiError.internalError('创建问答对失败，请稍后重试');
  }
}
