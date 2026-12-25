/**
 * 官方连接器列表接口（T7 / ADR-0101）
 * GET /api/connectors[?includeEnabledTools=1]
 */
import { NextRequest } from 'next/server';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';
import { enforceFeatureRateLimit, FEATURE_RATE_LIMITS } from '@/lib/rate-limit/feature-rate-limit';
import {
  getFeishuDocsConnectorDto,
  listEnabledFeishuDocTools,
} from '@/lib/connectors/connector-service';

export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser(req);
    const limited = await enforceFeatureRateLimit(req, FEATURE_RATE_LIMITS.connectorsManage, user.id);
    if (limited) return limited;

    const includeEnabledTools = req.nextUrl.searchParams.get('includeEnabledTools') === '1';
    const feishuDocs = await getFeishuDocsConnectorDto(user.id);

    return createSuccessResponse({
      connectors: [feishuDocs],
      ...(includeEnabledTools
        ? { enabledConnectorTools: feishuDocs.enabled ? listEnabledFeishuDocTools() : [] }
        : {}),
    });
  } catch (error) {
    if (error instanceof AuthError) return handleAuthError(error);
    console.error('[connectors] 获取连接器列表失败:', error);
    return ApiError.internalError('获取连接器状态失败，请稍后重试');
  }
}
