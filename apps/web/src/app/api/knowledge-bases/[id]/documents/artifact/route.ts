/**
 * 对话产物沉淀至知识库 API (ADR-0034 / ADR-0108 / AGENT-KB-LOOP)
 *
 * 接口契约：
 * POST /api/knowledge-bases/[id]/documents/artifact
 * - 输入：{ artifactId, artifactVersion?, requestId?, title, content, type, tags?, sourceSessionId? }
 * - 鉴权：需要登录，严格校验知识库归属（ACL 越权 404）与活跃态（归档 409）
 * - 安全：单次内容 <= 30,000 字符硬截断校验
 * - 限额：单库有效文档最大 50 篇与用户有效切片配额在事务锁内校验，超限 429
 * - 状态语义：就绪返回 200（searchable: true），处理中/未就绪返回 202（searchable: false）
 */

import { NextRequest } from 'next/server';
import { prisma } from '@repo/db';
import { depositArtifactSchema } from '@repo/shared';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import {
  ApiError,
  createErrorResponse,
  createSuccessResponse,
  ErrorCode,
  handleAuthError,
} from '@/lib/api/responses';
import {
  ArtifactCapacityExceededError,
  ArtifactDepositConflictError,
  ArtifactTargetNotFoundError,
  ArtifactTargetUnavailableError,
  depositArtifactToKnowledgeBase,
} from '@/lib/rag/artifact-deposit-service';

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(req: NextRequest, context: RouteContext) {
  try {
    const user = await getCurrentUser(req);
    const { id: knowledgeBaseId } = await context.params;

    // 1. 严格校验知识库存在性、所有权与活跃状态（越权访问一律 404，归档返回 409）
    const kb = await prisma.knowledgeBase.findUnique({
      where: { id: knowledgeBaseId },
    });

    if (!kb || kb.userId !== user.id) {
      return ApiError.notFound('知识库不存在');
    }

    if (kb.status !== 'active') {
      return createErrorResponse(
        '该知识库已归档或不可用，暂停保存产物',
        ErrorCode.INVALID_REQUEST,
        409
      );
    }

    // 2. 解析与验证请求体
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return ApiError.badRequest('无效的 JSON 请求体');
    }

    const parseResult = depositArtifactSchema.safeParse(body);
    if (!parseResult.success) {
      const firstError = parseResult.error.errors[0]?.message || '请求参数格式错误';
      return ApiError.badRequest(firstError);
    }

    const input = parseResult.data;

    // 3. 执行幂等查重、锁内有效容量核对、租约领取与原子双版本发布
    const result = await depositArtifactToKnowledgeBase({
      userId: user.id,
      knowledgeBaseId,
      input,
    });

    const payload = {
      ...result.document,
      deliveryStage: result.deliveryStage,
      searchable: result.searchable,
      deduplicated: result.deduplicated,
      inProgress: result.inProgress,
      servingVersion: result.servingVersion,
    };

    if (result.inProgress || !result.searchable) {
      return createSuccessResponse(payload, '产物正在处理中，暂不可检索', 202);
    }

    return createSuccessResponse(payload);
  } catch (err: unknown) {
    if (err instanceof AuthError || (err as { name?: string })?.name === 'AuthError') {
      return handleAuthError(err as AuthError);
    }
    if (
      err instanceof ArtifactTargetNotFoundError ||
      (err as { name?: string })?.name === 'ArtifactTargetNotFoundError'
    ) {
      return ApiError.notFound((err as Error).message);
    }
    if (
      err instanceof ArtifactTargetUnavailableError ||
      (err as { name?: string })?.name === 'ArtifactTargetUnavailableError' ||
      err instanceof ArtifactDepositConflictError ||
      (err as { name?: string })?.name === 'ArtifactDepositConflictError'
    ) {
      return createErrorResponse((err as Error).message, ErrorCode.INVALID_REQUEST, 409);
    }
    if (
      err instanceof ArtifactCapacityExceededError ||
      (err as { name?: string })?.name === 'ArtifactCapacityExceededError'
    ) {
      return ApiError.tooManyRequests((err as Error).message);
    }
    console.error('[deposit-artifact] 接口处理异常:', err);
    return ApiError.internalError('产物沉淀至知识库失败，请稍后重试');
  }
}
