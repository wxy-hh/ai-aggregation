/**
 * 无状态 Artifact 一键直发路由（T4 / ADR-0100 决策 5）
 *
 * 契约：
 * - POST /api/artifacts/dispatch
 * - 鉴权（401）→ 独立限流 artifactsDispatch（429）→ Schema 校验（400）→ dispatchArtifact（200 / 400 / 404）；
 * - 弹窗预览确认即显式人审；不新建服务端 Artifact 表；出站审计复用目标工具审计表。
 */

import { NextRequest } from 'next/server';
import crypto from 'node:crypto';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';
import { FEATURE_RATE_LIMITS, enforceFeatureRateLimit } from '@/lib/rate-limit/feature-rate-limit';
import { artifactDispatchSchema } from '@/schemas/artifact-dispatch.schema';
import { dispatchArtifact } from '@/lib/artifacts/dispatcher';

export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser(req);

    const limited = await enforceFeatureRateLimit(req, FEATURE_RATE_LIMITS.artifactsDispatch, user.id);
    if (limited) {
      return limited;
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return ApiError.badRequest('请求体格式不正确');
    }

    const parsed = artifactDispatchSchema.safeParse(body);
    if (!parsed.success) {
      return ApiError.badRequest('请求参数错误', 'INVALID_REQUEST', {
        errors: parsed.error.flatten().fieldErrors,
      });
    }

    const result = await dispatchArtifact(parsed.data, {
      userId: user.id,
      signal: req.signal,
      errorId: crypto.randomUUID(),
    });

    if (!result.ok) {
      if (result.httpStatus === 404) {
        return ApiError.notFound(result.error);
      }
      return ApiError.badRequest(result.error, 'INVALID_REQUEST');
    }

    return createSuccessResponse(
      {
        targetKind: result.targetKind,
        targetId: result.targetId,
        targetName: result.targetName,
        summary: result.summary,
        statusCode: result.statusCode,
        truncated: result.truncated,
        ...(result.url ? { url: result.url } : {}),
        ...(result.warnings ? { warnings: result.warnings } : {}),
      },
      `已发送至「${result.targetName}」`
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[artifacts/dispatch] 直发产物失败:', error);
    return ApiError.internalError('发送产物失败，请稍后重试');
  }
}
