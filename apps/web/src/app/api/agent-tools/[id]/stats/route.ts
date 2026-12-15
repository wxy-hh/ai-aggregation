/**
 * 单个 Webhook 工具调用统计聚合路由（spec §4.4 / 工单 03）
 *
 * 接口契约：
 * - GET /api/agent-tools/[id]/stats：获取指定工具的聚合调用指标
 *   - 越权或工具不存在：返回 404
 *   - 无调用数据：除零保护，返回 totalCalls: 0 与 null 指标
 *   - 有调用数据：返回 totalCalls、successRate、avgDurationMs、lastCalledAt、lastErrorSummary
 *
 * 指标来源与列表端点**共用**共享聚合模块（ADR-0080），口径由代码结构保证唯一。
 */

import { NextRequest } from 'next/server';
import { prisma } from '@repo/db';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';
import { FEATURE_RATE_LIMITS, enforceFeatureRateLimit } from '@/lib/rate-limit/feature-rate-limit';
import { aggregateToolMetrics } from '../../_lib/tool-metrics';

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(req: NextRequest, context: RouteContext) {
  try {
    const user = await getCurrentUser(req);

    // 用户级限流（fail-closed：限流设施故障拒绝访问）
    const limited = await enforceFeatureRateLimit(req, FEATURE_RATE_LIMITS.agentToolsCrud, user.id);
    if (limited) {
      return limited;
    }

    const { id } = await context.params;

    // 校验工具存在性与归属权：不存在或越权访问他人工具一律返回 404
    const existing = await prisma.userWebhookTool.findUnique({
      where: { id },
    });
    if (!existing || existing.userId !== user.id) {
      return ApiError.notFound('工具不存在');
    }

    // 指标聚合与列表端点共用同一实现（ADR-0080）：口径由代码结构保证唯一，
    // 而非靠两处各自实现后比对断言对齐
    const aggregated = await aggregateToolMetrics(user.id, [id]);
    const stats = aggregated.get(id) ?? {
      totalCalls: 0,
      successRate: null,
      avgDurationMs: null,
      lastCalledAt: null,
      lastErrorSummary: null,
    };

    return createSuccessResponse(stats);
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[agent-tools/stats] 获取工具统计失败:', error);
    return ApiError.internalError('获取工具统计失败，请稍后重试');
  }
}
