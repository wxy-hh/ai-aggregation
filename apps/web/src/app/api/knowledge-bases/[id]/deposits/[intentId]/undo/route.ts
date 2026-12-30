/**
 * 确认入库原子撤销路由（工单 26 / ADR-0107）
 *
 * 接口契约：
 * POST /api/knowledge-bases/[id]/deposits/[intentId]/undo
 * - 200 OK：撤销成功 / 已撤销幂等 / 目标已删除
 * - 409 Conflict：DEPOSIT_ASSET_MODIFIED（附 manageUrl） / DEPOSIT_IN_PROGRESS / DEPOSIT_NOT_SAVED
 * - 404 Not Found：不存在或跨用户越权
 */

import { NextRequest, NextResponse } from 'next/server';
import { AuthError } from '@/lib/auth/errors';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';
import {
  DepositUndoInProgressError,
  DepositUndoModifiedError,
  DepositUndoNotFoundError,
  DepositUndoNotSavedError,
  undoKnowledgeDeposit,
} from '@/lib/rag/deposit-undo-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ id: string; intentId: string }>;
}

/**
 * 原子撤销从对话确认入库且未经人工修改的标准问答或文档。
 */
export async function POST(req: NextRequest, context: RouteContext) {
  try {
    const user = await getCurrentUser(req);
    const { id: knowledgeBaseId, intentId } = await context.params;

    const queryConvId = req.nextUrl.searchParams.get('conversationId')?.trim() || undefined;
    let bodyConvId: string | undefined;
    try {
      const body = (await req.json()) as { conversationId?: unknown } | null;
      if (body && typeof body.conversationId === 'string' && body.conversationId.trim()) {
        bodyConvId = body.conversationId.trim();
      }
    } catch {
      // 允许空请求体或非 JSON 空提交，忽略解析异常
    }

    const result = await undoKnowledgeDeposit({
      userId: user.id,
      knowledgeBaseId,
      intentId,
      conversationId: bodyConvId ?? queryConvId, // qa-mutate-ignore: 非空字符串或 undefined，?? 与 || 等价
    });

    return createSuccessResponse(result.data, result.message);
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    if (error instanceof DepositUndoNotFoundError) {
      return ApiError.notFound(error.message);
    }
    if (error instanceof DepositUndoModifiedError) {
      return NextResponse.json(
        {
          success: false as const,
          error: error.message,
          code: error.code,
          errorCode: error.code,
          details: error.details,
        },
        { status: 409 }
      );
    }
    if (error instanceof DepositUndoInProgressError || error instanceof DepositUndoNotSavedError) {
      return NextResponse.json(
        {
          success: false as const,
          error: error.message,
          code: error.code,
          errorCode: error.code,
        },
        { status: 409 }
      );
    }
    console.error('[knowledge-bases/deposits/[intentId]/undo] 撤销入库失败:', error);
    return ApiError.internalError('撤销入库失败，请稍后重试');
  }
}
