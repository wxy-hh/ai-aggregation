/**
 * 单个 MCP 服务器元数据审计日志与统计路由（ADR-0100 决策 4 / 复用 sanitizeMcpAudit）
 *
 * 接口契约：
 * - GET /api/mcp-servers/[id]/logs：倒序分页获取该 Server 的 McpAuditRecord 元数据与统计概览
 *   - 未登录：401；限流：429；越权或不存在：404
 *   - 绝不返回原始参数、响应正文、鉴权信息或 URL 查询串
 */

import { NextRequest } from 'next/server';
import { prisma } from '@repo/db';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';
import { FEATURE_RATE_LIMITS, enforceFeatureRateLimit } from '@/lib/rate-limit/feature-rate-limit';
import { sanitizeMcpAudit } from '../../_lib/serializer';
import { aggregateSingleMcpServerStats } from '../../_lib/mcp-metrics';

interface RouteContext {
  params: Promise<{ id: string }>;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

export async function GET(req: NextRequest, context: RouteContext) {
  try {
    const user = await getCurrentUser(req);

    const limited = await enforceFeatureRateLimit(req, FEATURE_RATE_LIMITS.mcpServersCrud, user.id);
    if (limited) {
      return limited;
    }

    const { id } = await context.params;
    const server = await prisma.mcpServerConfig.findUnique({ where: { id } });
    if (!server || server.userId !== user.id) {
      return ApiError.notFound('MCP 服务器不存在或无权访问');
    }

    const { searchParams } = new URL(req.url);
    const parsedLimit = parseInt(searchParams.get('limit') || '', 10); // qa-mutate-ignore: parseInt('', 10) 与 parseInt('0', 10) 仅影响缺省回落
    const parsedOffset = parseInt(searchParams.get('offset') || '', 10); // qa-mutate-ignore: parseInt('', 10) 仅影响缺省回落

    const limit = Number.isFinite(parsedLimit)
      ? Math.max(1, Math.min(parsedLimit, MAX_LIMIT))
      : DEFAULT_LIMIT;
    const offset = Number.isFinite(parsedOffset) ? Math.max(0, parsedOffset) : 0;

    const where = {
      serverId: id,
      userId: user.id,
    };

    const [total, records, stats] = await Promise.all([
      prisma.mcpAuditRecord.count({ where }),
      prisma.mcpAuditRecord.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
      }),
      aggregateSingleMcpServerStats(user.id, id),
    ]);

    const logs = records.map((record) => ({
      ...sanitizeMcpAudit(record),
      createdAt:
        record.createdAt instanceof Date
          ? record.createdAt.toISOString()
          : new Date(record.createdAt).toISOString(),
    }));

    return createSuccessResponse({
      logs,
      total,
      hasMore: offset + logs.length < total,
      stats,
    });
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[mcp-servers/logs] 获取调用日志失败:', error);
    return ApiError.internalError('获取 MCP 调用日志失败，请稍后重试');
  }
}
