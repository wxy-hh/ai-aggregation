/**
 * MCP 服务器配置的前端 API 客户端（工单 02 / ADR-0064 §2）
 *
 * 纪律：
 * - 鉴权头取值永不出现在请求体之外的地方：更新时仅在用户实际填写时携带；
 * - 错误统一转为带中文文案的异常，供 UI 直接展示。
 */

import { authFetch } from './client';

/** 用户可见的 MCP 服务器配置 */
export interface SanitizedMcpServer {
  id: string;
  userId: string;
  name: string;
  url: string;
  authHeaderName: string | null;
  hasAuthHeaderValue: boolean;
  isActive: boolean;
  discoveryStatus: 'never' | 'succeeded' | 'failed';
  discoveryError: string | null;
  snapshotVersion: number | null;
  enabledToolCount?: number;
  totalToolCount?: number;
  healthStatus?: 'healthy' | 'unhealthy' | 'unknown';
  healthError?: string | null;
  settledCalls?: number;
  failedCalls?: number;
  lastSuccessAt?: string | null;
  lastFailureAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 会话内可读的已启用 MCP 工具项（由服务端全局白名单派生） */
export interface EnabledMcpToolItem {
  serverId: string;
  serverName: string;
  toolName: string;
  description: string;
  modelToolName: string;
  allowAutoExecute: boolean;
  serverHealthStatus?: 'healthy' | 'unhealthy' | 'unknown';
  serverHealthError?: string | null;
}

/** MCP 元数据审计日志条目（脱敏输出） */
export interface McpAuditLogItem {
  id: string;
  serverName: string | null;
  toolName: string | null;
  hostname: string;
  eventType: 'discover' | 'refresh' | 'call' | 'pending_approval' | 'blocked';
  outcome: 'success' | 'failed' | 'skipped' | 'blocked' | 'pending_approval';
  snapshotVersion: number | null;
  statusCode: number | null;
  durationMs: number;
  responseBytes: number;
  errorKind: string | null;
  createdAt: string;
}

/** MCP 服务器调用统计概览 */
export interface McpServerLogsStats {
  totalCalls: number;
  settledCalls: number;
  successCount: number;
  failedCount: number;
  blockedCount: number;
  pendingCount: number;
  skippedCount: number;
  successRate: number | null;
  avgDurationMs: number | null;
  lastCalledAt: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastErrorKind: string | null;
  lastErrorSummary: string | null;
}

/** MCP 单工具受控试运行结果 */
export interface McpDryRunResult {
  ok: boolean;
  statusCode: number | null;
  durationMs: number;
  responseBytes: number;
  summary: string;
  outputPreview: string;
  truncated: boolean;
  errorKind: string | null;
}

/** 创建入参 */
export interface CreateMcpServerDto {
  name: string;
  url: string;
  authHeaderName?: string | null;
  authHeaderValue?: string | null;
  transport?: 'http';
}

/** 更新入参 */
export interface UpdateMcpServerDto {
  name?: string;
  url?: string;
  authHeaderName?: string | null;
  /** undefined 保持不变；"" 或 null 表示清除 */
  authHeaderValue?: string | null;
  isActive?: boolean;
}

/** API 错误 */
export class McpServerApiError extends Error {
  statusCode: number;
  errorCode?: string;
  fieldErrors?: Record<string, string[]>;

  constructor(
    message: string,
    statusCode: number,
    errorCode?: string,
    fieldErrors?: Record<string, string[]>
  ) {
    super(message);
    this.name = 'McpServerApiError';
    this.statusCode = statusCode;
    this.errorCode = errorCode;
    this.fieldErrors = fieldErrors;
  }
}

/** 解析错误响应为带中文文案的异常 */
async function toApiError(response: Response): Promise<never> {
  if (response.status === 429) {
    throw new McpServerApiError('请求过于频繁，请稍后再试', 429, 'TOO_MANY_REQUESTS');
  }
  const payload = await response.json().catch(() => ({ error: '请求失败，请稍后重试' }));
  const fieldErrors = payload.details?.errors as Record<string, string[]> | undefined;
  const firstFieldMessage = fieldErrors
    ? Object.values(fieldErrors)
        .flat()
        .find((msg): msg is string => typeof msg === 'string' && msg.trim().length > 0)
    : undefined;
  throw new McpServerApiError(
    firstFieldMessage || payload.error || '请求失败，请稍后重试',
    response.status,
    payload.errorCode,
    fieldErrors
  );
}

/** 获取当前用户的 MCP 服务器列表 */
export async function fetchMcpServers(): Promise<SanitizedMcpServer[]> {
  const response = await authFetch('/api/mcp-servers');
  if (!response.ok) await toApiError(response);
  const result = await response.json();
  return result.data?.servers ?? [];
}

/** 懒加载当前用户所有已在全局白名单启用且可挂载的 MCP 工具（失败静默降级为空数组） */
export async function fetchEnabledMcpTools(): Promise<EnabledMcpToolItem[]> {
  try {
    const response = await authFetch('/api/mcp-servers?includeEnabledTools=1');
    if (!response.ok) return [];
    const result = await response.json().catch(() => null);
    return Array.isArray(result?.data?.enabledTools) ? result.data.enabledTools : [];
  } catch {
    return [];
  }
}

/** 登记新的 MCP 服务器 */
export async function createMcpServer(
  data: CreateMcpServerDto
): Promise<SanitizedMcpServer> {
  const response = await authFetch('/api/mcp-servers', {
    method: 'POST',
    body: JSON.stringify(data),
  });
  if (!response.ok) await toApiError(response);
  const result = await response.json();
  return result.data.server;
}

/** 更新 MCP 服务器配置 */
export async function updateMcpServer(
  id: string,
  data: UpdateMcpServerDto
): Promise<SanitizedMcpServer> {
  const response = await authFetch(`/api/mcp-servers/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
  if (!response.ok) await toApiError(response);
  const result = await response.json();
  return result.data.server;
}

/** 删除 MCP 服务器配置 */
export async function deleteMcpServer(id: string): Promise<void> {
  const response = await authFetch(`/api/mcp-servers/${id}`, { method: 'DELETE' });
  if (!response.ok) await toApiError(response);
}

/** 用户可见的 MCP 工具条目 */
export interface McpToolItem {
  toolName: string;
  description: string;
  /** 入参契约摘要（参数名、类型、是否必填） */
  inputSummary: Array<{ name: string; type: string; required: boolean }>;
  annotations: Record<string, unknown> | null;
  modelToolName: string;
  /** 是否受平台支持 */
  supported: boolean;
  /** 不支持原因（中文） */
  supportReason?: string;
  /** 是否加入白名单 */
  enabled: boolean;
  /** 是否允许自动执行 */
  allowAutoExecute: boolean;
}

/** 更新工具策略入参 */
export interface UpdateMcpToolPolicyDto {
  toolName: string;
  enabled?: boolean;
  allowAutoExecute?: boolean;
}

/** 工具列表详情响应（含全局已启用数量与上限） */
export interface McpServerToolsResponse {
  tools: McpToolItem[];
  globalEnabledCount: number;
  globalEnabledLimit: number;
}

/** 获取指定 MCP 服务器的工具列表、各自策略与全局启用配额 */
export async function fetchMcpServerToolsDetail(
  serverId: string
): Promise<McpServerToolsResponse> {
  const response = await authFetch(`/api/mcp-servers/${serverId}/tools`);
  if (!response.ok) await toApiError(response);
  const result = await response.json();
  return {
    tools: result.data?.tools ?? [], // qa-mutate-ignore: 仅在缺省时回落空数组，?? 与 || 等价
    globalEnabledCount:
      typeof result.data?.globalEnabledCount === 'number' ? result.data.globalEnabledCount : 0,
    globalEnabledLimit:
      typeof result.data?.globalEnabledLimit === 'number' ? result.data.globalEnabledLimit : 8, // qa-mutate-ignore: 非 number 类型统一回落默认上限 8
  };
}

/** 获取指定 MCP 服务器的工具列表与各自策略 */
export async function fetchMcpServerTools(serverId: string): Promise<McpToolItem[]> {
  const detail = await fetchMcpServerToolsDetail(serverId);
  return detail.tools;
}

/** 一键启用当前快照中全部只读且受支持的工具（绝不联动 allowAutoExecute） */
export async function enableAllReadOnlyMcpTools(serverId: string): Promise<{
  updatedTools: string[];
  globalEnabledCount: number;
  globalEnabledLimit: number;
  skippedAlreadyEnabled: boolean;
}> {
  const response = await authFetch(`/api/mcp-servers/${serverId}/tools`, {
    method: 'PATCH',
    body: JSON.stringify({ action: 'enable_read_only_batch' }),
  });
  if (!response.ok) await toApiError(response);
  const result = await response.json();
  return result.data;
}

/** 获取指定 MCP 服务器的脱敏审计日志与统计概览 */
export async function fetchMcpServerLogs(
  serverId: string,
  options?: { limit?: number; offset?: number }
): Promise<{
  logs: McpAuditLogItem[];
  total: number;
  hasMore: boolean;
  stats: McpServerLogsStats;
}> {
  const params = new URLSearchParams();
  if (options?.limit !== undefined) params.set('limit', String(options.limit));
  if (options?.offset !== undefined) params.set('offset', String(options.offset));
  const query = params.toString();
  const response = await authFetch(`/api/mcp-servers/${serverId}/logs${query ? `?${query}` : ''}`);
  if (!response.ok) await toApiError(response);
  const result = await response.json();
  return result.data;
}

/** 发起零落库的 MCP 单工具受控试运行 */
export async function dryRunMcpTool(
  serverId: string,
  data: { toolName: string; args: Record<string, unknown> }
): Promise<McpDryRunResult> {
  const response = await authFetch(`/api/mcp-servers/${serverId}/tools/dry-run`, {
    method: 'POST',
    body: JSON.stringify(data),
  });
  if (!response.ok) await toApiError(response);
  const result = await response.json();
  return result.data;
}

/** 更新单个 MCP 工具的白名单与审批策略 */
export async function updateMcpToolPolicy(
  serverId: string,
  data: UpdateMcpToolPolicyDto
): Promise<{ toolName: string; enabled: boolean; allowAutoExecute: boolean }> {
  const response = await authFetch(`/api/mcp-servers/${serverId}/tools`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
  if (!response.ok) await toApiError(response);
  const result = await response.json();
  return result.data;
}

/** 刷新 MCP 服务器的工具定义 */
export async function refreshMcpServerTools(
  id: string
): Promise<{ server: SanitizedMcpServer; tools?: unknown[] }> {
  const response = await authFetch(`/api/mcp-servers/${id}/refresh`, { method: 'POST' });
  if (!response.ok) await toApiError(response);
  const result = await response.json();
  return result.data;
}
