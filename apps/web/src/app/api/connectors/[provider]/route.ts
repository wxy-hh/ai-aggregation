/**
 * 官方连接器启停与重新检查接口（T7 / ADR-0101）
 * PATCH /api/connectors/[provider]
 */
import { NextRequest } from 'next/server';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';
import { enforceFeatureRateLimit, FEATURE_RATE_LIMITS } from '@/lib/rate-limit/feature-rate-limit';
import { applyFeishuDocsConnectorAction } from '@/lib/connectors/connector-service';
import { connectorActionSchema, connectorProviderParamSchema } from '@/schemas/connector.schema';

export async function PATCH(req: NextRequest, context: { params: Promise<{ provider: string }> }) {
  try {
    const user = await getCurrentUser(req);
    const limited = await enforceFeatureRateLimit(req, FEATURE_RATE_LIMITS.connectorsManage, user.id);
    if (limited) return limited;

    const { provider: rawProvider } = await context.params;
    const provider = connectorProviderParamSchema.safeParse(rawProvider);
    if (!provider.success) {
      return ApiError.notFound('连接器不存在');
    }

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return ApiError.badRequest('请求体格式不正确');
    }
    const parsed = connectorActionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return ApiError.badRequest('操作类型不合法，仅支持 enable、disable、recheck');
    }

    const result = await applyFeishuDocsConnectorAction(user.id, parsed.data.action);
    if (!result.ok) {
      return ApiError.badRequest(result.error, undefined, { ...(result.data as unknown as Record<string, unknown>) });
    }
    return createSuccessResponse({ connector: result.data });
  } catch (error) {
    if (error instanceof AuthError) return handleAuthError(error);
    console.error('[connectors] 操作连接器失败:', error);
    return ApiError.internalError('操作连接器失败，请稍后重试');
  }
}
