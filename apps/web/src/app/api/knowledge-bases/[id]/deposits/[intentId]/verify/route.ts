/**
 * 保存后独立核验与重试 API（工单 25 / ADR-0107）
 *
 * POST /api/knowledge-bases/[id]/deposits/[intentId]/verify
 * - 请求体：{ customQuery?: string, expectedFact?: { value?: string, unit?: string, condition?: string } }（均可选）
 * - 约束：仅触发检索核验与重试，0 资产写入、0 hitCount 递增
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';
import {
  DepositVerificationConflictError,
  DepositVerificationNotFoundError,
  verifyKnowledgeDepositIntent,
} from '@/lib/chat/deposit-verification-service';

const expectedFactSchema = z
  .object({
    value: z.string().max(120, '预期值过长').optional(),
    unit: z.string().max(40, '预期单位过长').optional(),
    condition: z.string().max(120, '适用条件过长').optional(),
  })
  .strict();

const verifyDepositRequestSchema = z
  .object({
    customQuery: z.string().max(500, '补充核验问题过长').optional(),
    expectedFact: expectedFactSchema.optional(),
  })
  .strict();

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; intentId: string }> }
) {
  try {
    const user = await getCurrentUser(req);
    const { id: knowledgeBaseId, intentId } = await params;

    let rawBody: unknown = {};
    const rawText = await req.text();
    if (rawText.trim().length > 0) {
      try {
        rawBody = JSON.parse(rawText);
      } catch {
        return ApiError.badRequest('请求体 JSON 格式不正确');
      }
    }

    const parsed = verifyDepositRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return ApiError.badRequest(parsed.error.issues[0]?.message || '核验请求参数不正确');
    }

    const result = await verifyKnowledgeDepositIntent({
      userId: user.id,
      knowledgeBaseId,
      intentId,
      customQuery: parsed.data.customQuery,
      expectedFact: parsed.data.expectedFact,
    });

    return createSuccessResponse(result);
  } catch (err: unknown) {
    if (err instanceof AuthError || (err as { name?: string })?.name === 'AuthError') {
      return handleAuthError(err as AuthError);
    }
    if (
      err instanceof DepositVerificationNotFoundError ||
      (err as { name?: string })?.name === 'DepositVerificationNotFoundError'
    ) {
      return ApiError.notFound((err as Error).message);
    }
    if (
      err instanceof DepositVerificationConflictError ||
      (err as { name?: string })?.name === 'DepositVerificationConflictError'
    ) {
      const conflictErr = err as DepositVerificationConflictError;
      return NextResponse.json(
        {
          success: false as const,
          error: conflictErr.message,
          code: conflictErr.code,
          errorCode: conflictErr.code,
        },
        { status: 409 }
      );
    }
    console.error('[deposit-verify] 核验接口处理异常:', err);
    return ApiError.internalError('核验失败，请稍后重试');
  }
}
