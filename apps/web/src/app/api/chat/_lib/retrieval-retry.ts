/**
 * 单轮分库补查接口处理器工厂（工单 19 / ADR-0105）
 *
 * 独立于 /api/chat 主流：全程不调用 QuotaSession.reserve、不结算原回答、不调用生成模型。
 */

import { z } from 'zod';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { getRateLimiter } from '@repo/redis';
import { logger } from '@repo/logger';
import { executeTurnRetrievalRetry } from '@/lib/chat/turn-retrieval-retry';

const documentTargetSchema = z.object({
  knowledgeBaseId: z.string().trim().min(1),
  documentId: z.string().trim().min(1),
  documentVersion: z.number().int().positive().optional(),
  documentName: z.string().trim().min(1).optional(),
});

const conditionItemSchema = z.object({
  key: z.string().trim().min(1),
  value: z.unknown(),
});

const priorCitationSchema = z.object({
  knowledgeBaseId: z.string().trim().min(1).optional(),
  documentId: z.string().trim().min(1).optional(),
  documentVersion: z.number().int().positive().optional(),
});

const retrievalRetryBodySchema = z.object({
  query: z.string().trim().min(1, '补查提问不能为空'),
  failedKnowledgeBaseIds: z
    .array(z.string().trim().min(1))
    .min(1, '待补查的失败知识库列表不能为空'),
  retryMode: z.enum(['failed_kbs', 'chunks_only']),
  documentTargets: z.array(documentTargetSchema).optional(),
  explicitConditions: z.array(conditionItemSchema).optional(),
  inferredConditions: z.array(conditionItemSchema).optional(),
  appliedExplicitFilter: z.record(z.string(), z.unknown()).optional(),
  appliedInferredFilter: z.record(z.string(), z.unknown()).optional(),
  priorCitations: z.array(priorCitationSchema).optional(),
  topK: z.number().int().min(1).max(20).optional(),
});

/** 构造补查过滤条件透传参数：仅在客户端显式传了对应字段时带该键（全未传返回 undefined 走原解析） */
function buildAppliedFiltersArg(
  explicitFilter?: Record<string, unknown>,
  inferredFilter?: Record<string, unknown>
): { explicitFilter?: Record<string, unknown>; inferredFilter?: Record<string, unknown> } | undefined {
  const hasExplicit = typeof explicitFilter !== 'undefined';
  const hasInferred = typeof inferredFilter !== 'undefined';
  if (!hasExplicit && !hasInferred) return undefined;
  return {
    ...(hasExplicit ? { explicitFilter } : {}),
    ...(hasInferred ? { inferredFilter } : {}),
  };
}

/** 限流器最小契约 */
interface RateLimiterLike {
  check(userId: string): Promise<{ allowed: boolean; remaining: number; reset: number }>;
}

/** 分库补查处理器依赖注入 */
export interface RetrievalRetryHandlerDeps {
  getCurrentUserFn?: (req: Request) => Promise<{ id: string; email?: string | null }>;
  getRateLimiterFn?: () => RateLimiterLike;
  executeRetryFn?: typeof executeTurnRetrievalRetry;
}

function jsonResponse(data: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * 创建 POST /api/chat/retrieval-retry 处理器
 */
export function createRetrievalRetryHandler(deps: RetrievalRetryHandlerDeps = {}) {
  const resolveUser = deps.getCurrentUserFn ?? getCurrentUser; // qa-mutate-ignore: 函数或 undefined，?? 与 || 等价
  const resolveRateLimiter = deps.getRateLimiterFn ?? getRateLimiter; // qa-mutate-ignore: 函数或 undefined，?? 与 || 等价
  const executeRetry = deps.executeRetryFn ?? executeTurnRetrievalRetry; // qa-mutate-ignore: 函数或 undefined，?? 与 || 等价

  return async function handleRetrievalRetry(request: Request): Promise<Response> {
    let user: { id: string };
    try {
      user = await resolveUser(request);
    } catch (error) {
      if (error instanceof AuthError) {
        const status = error.code === 'FORBIDDEN' ? 403 : 401;
        return jsonResponse({ ok: false, error: error.message || '请先登录后重试' }, status);
      }
      return jsonResponse({ ok: false, error: '鉴权失败，请重新登录' }, 401);
    }

    // 限流检查（设施故障时 fail-open 放行并留痕）
    try {
      const rateLimiter = resolveRateLimiter();
      const result = await rateLimiter.check(user.id);
      if (!result.allowed) {
        return jsonResponse(
          { ok: false, error: '补查请求过于频繁，请稍后再试' },
          429
        );
      }
    } catch (error) {
      logger.warn('[retrieval-retry] 限流检查异常，已放行请求', {
        userId: user.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ ok: false, error: '请求体不是合法的 JSON' }, 400);
    }

    const parsed = retrievalRetryBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message ?? '请求参数不合法'; // qa-mutate-ignore: 校验错误文案为非空字符串或 undefined，?? 与 || 等价
      return jsonResponse({ ok: false, error: firstIssue }, 400);
    }

    try {
      const retry = await executeRetry({
        userId: user.id,
        query: parsed.data.query,
        failedKnowledgeBaseIds: parsed.data.failedKnowledgeBaseIds,
        retryMode: parsed.data.retryMode,
        documentTargets: parsed.data.documentTargets,
        explicitConditions: parsed.data.explicitConditions as
          | Parameters<typeof executeTurnRetrievalRetry>[0]['explicitConditions']
          | undefined,
        inferredConditions: parsed.data.inferredConditions as
          | Parameters<typeof executeTurnRetrievalRetry>[0]['inferredConditions']
          | undefined,
        appliedFilters: buildAppliedFiltersArg(
          parsed.data.appliedExplicitFilter,
          parsed.data.appliedInferredFilter
        ),
        priorCitations: parsed.data.priorCitations,
        topK: parsed.data.topK,
      });
      return jsonResponse({ ok: true, retry }, 200);
    } catch (error) {
      logger.error(
        '[retrieval-retry] 分库补查执行失败',
        error instanceof Error ? error : new Error(String(error)),
        { userId: user.id }
      );
      return jsonResponse(
        {
          ok: false,
          error: error instanceof Error ? error.message : '分库补查执行失败，请稍后重试',
        },
        400
      );
    }
  };
}
