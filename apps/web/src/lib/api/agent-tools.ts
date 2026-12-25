/**
 * Agent 自定义 Webhook 工具 API 客户端（spec §4.3）
 *
 * 接口包含：
 * - fetchAgentTools: 获取当前用户的 Webhook 工具列表
 * - createAgentTool: 登记新 Webhook 工具
 * - updateAgentTool: 更新指定 Webhook 工具
 * - deleteAgentTool: 删除指定 Webhook 工具
 * - testAgentToolConnection: 握手级连通性探测
 */

import { authFetch } from './client';
import type {
  SanitizedAgentTool,
  WebhookParamItem,
  AgentToolStats,
  WebhookSigningMode,
  WebhookProbeLevel,
} from '@/schemas/agent-tool.schema';

export type {
  SanitizedAgentTool,
  WebhookParamItem,
  AgentToolStats,
  WebhookSigningMode,
  WebhookProbeLevel,
};
export type AgentToolParamItem = WebhookParamItem;

export interface CreateAgentToolDto {
  name: string;
  callName: string;
  description: string;
  url: string;
  method: 'GET' | 'POST';
  authHeaderName?: string | null;
  authHeaderValue?: string | null;
  params: WebhookParamItem[];
  enabled?: boolean;
  /** 调用前需用户确认；省略时服务端按 method 推导（POST 开、GET 关） */
  requiresApproval?: boolean;
  /** 可选 JSON 对象请求体模板（T1 / ADR-0100） */
  bodyTemplate?: string | null;
  /** 加签模式（T1 / ADR-0100） */
  signingMode?: WebhookSigningMode | null;
  /** 加签密钥明文入参（仅提交，服务端加密后永不回显） */
  signingSecret?: string | null;
  /** 自定义安全关键词（T1 / ADR-0100） */
  requiredKeyword?: string | null;
}

export interface UpdateAgentToolDto {
  name?: string;
  callName?: string;
  description?: string;
  url?: string;
  method?: 'GET' | 'POST';
  authHeaderName?: string | null;
  authHeaderValue?: string | null;
  params?: WebhookParamItem[];
  enabled?: boolean;
  requiresApproval?: boolean;
  bodyTemplate?: string | null;
  signingMode?: WebhookSigningMode | null;
  signingSecret?: string | null;
  requiredKeyword?: string | null;
}

export interface ProbeConnectionResult {
  reachable: boolean;
  statusCode?: number;
  durationMs?: number;
  reason?: string;
  /** 三态分级（T2 / ADR-0100 决策 2） */
  level?: WebhookProbeLevel;
  /** 面向用户的中文结果提示 */
  message?: string;
}

/** 带参试运行请求载荷 */
export interface DryRunAgentToolDto {
  toolId?: string | null;
  url: string;
  method: 'GET' | 'POST';
  authHeaderName?: string | null;
  authHeaderValue?: string | null;
  bodyTemplate?: string | null;
  signingMode?: WebhookSigningMode | null;
  signingSecret?: string | null;
  requiredKeyword?: string | null;
  sampleArgs?: Record<string, unknown>;
}

/** 带参试运行响应结果（脱敏预览 + 状态判据） */
export interface WebhookDryRunResult {
  ok: boolean;
  statusCode: number | null;
  durationMs: number;
  errorKind: string | null;
  summary: string;
  businessError: { code: number; friendlyReason: string } | null;
  requestPreview: {
    method: 'GET' | 'POST';
    url: string;
    headers: Record<string, string>;
    body: string | null;
  };
  responsePreview: string;
  responseTruncated: boolean;
}

/**
 * 封装 API 请求错误，携带字段级校验报错与错误码
 */
export class AgentToolApiError extends Error {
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
    this.name = 'AgentToolApiError';
    this.statusCode = statusCode;
    this.errorCode = errorCode;
    this.fieldErrors = fieldErrors;
  }
}

/**
 * 获取当前登录用户的 Webhook 工具列表。
 */
export async function fetchAgentTools(): Promise<SanitizedAgentTool[]> {
  const response = await authFetch('/api/agent-tools');

  if (!response.ok) {
    if (response.status === 429) {
      throw new AgentToolApiError('请求过于频繁，请稍后再试', 429, 'TOO_MANY_REQUESTS');
    }
    const payload = await response.json().catch(() => ({ error: '获取工具列表失败' }));
    throw new AgentToolApiError(
      payload.error || '获取工具列表失败',
      response.status,
      payload.errorCode
    );
  }

  const result = await response.json();
  return result.data?.tools || [];
}

/** 工具列表 + 调用指标的联合取数结果（ADR-0080） */
export interface AgentToolsWithStats {
  tools: SanitizedAgentTool[];
  /**
   * 各工具调用指标；**每个工具必有一项**（无调用记录的工具为零值形态）。
   *
   * `null` 表示**指标整体不可得**（服务端聚合失败），与「某工具零调用」是两种不同事实，
   * 不得互相冒充 —— 调用方须把 null 呈现为「指标暂不可用」而非零值。
   */
  stats: Record<string, AgentToolStats> | null;
}

/**
 * 一次请求取回工具列表与各工具调用指标（ADR-0080）。
 *
 * 卡片不再各自发起 stats 请求：单次加载的请求数由 `1 + N` 降为 1，
 * 读路径扇出不再挤占写操作配额。
 */
export async function fetchAgentToolsWithStats(): Promise<AgentToolsWithStats> {
  const response = await authFetch('/api/agent-tools?includeStats=1');

  if (!response.ok) {
    if (response.status === 429) {
      throw new AgentToolApiError('请求过于频繁，请稍后再试', 429, 'TOO_MANY_REQUESTS');
    }
    const payload = await response.json().catch(() => ({ error: '获取工具列表失败' }));
    throw new AgentToolApiError(
      payload.error || '获取工具列表失败',
      response.status,
      payload.errorCode
    );
  }

  const result = await response.json();
  return {
    tools: result.data?.tools || [],
    // null 原样透传：它表示「指标整体不可得」，不能被压成空 map（那与「零调用」无法区分）
    stats: result.data?.stats ?? null,
  };
}

/**
 * 创建新的自定义 Webhook 工具。
 */
export async function createAgentTool(data: CreateAgentToolDto): Promise<SanitizedAgentTool> {
  const response = await authFetch('/api/agent-tools', {
    method: 'POST',
    body: JSON.stringify(data),
  });

  if (!response.ok) {
    if (response.status === 429) {
      throw new AgentToolApiError('操作过于频繁，请稍后再试', 429, 'TOO_MANY_REQUESTS');
    }
    const payload = await response.json().catch(() => ({ error: '创建工具失败' }));
    const fieldErrors = payload.details?.errors as Record<string, string[]> | undefined;
    throw new AgentToolApiError(
      payload.error || '创建工具失败',
      response.status,
      payload.errorCode,
      fieldErrors
    );
  }

  const result = await response.json();
  return result.data.tool;
}

/**
 * 更新指定的 Webhook 工具。
 */
export async function updateAgentTool(
  id: string,
  data: UpdateAgentToolDto
): Promise<SanitizedAgentTool> {
  const response = await authFetch(`/api/agent-tools/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });

  if (!response.ok) {
    if (response.status === 429) {
      throw new AgentToolApiError('操作过于频繁，请稍后再试', 429, 'TOO_MANY_REQUESTS');
    }
    const payload = await response.json().catch(() => ({ error: '更新工具失败' }));
    const fieldErrors = payload.details?.errors as Record<string, string[]> | undefined;
    throw new AgentToolApiError(
      payload.error || '更新工具失败',
      response.status,
      payload.errorCode,
      fieldErrors
    );
  }

  const result = await response.json();
  return result.data.tool;
}

/**
 * 删除指定的 Webhook 工具。
 */
export async function deleteAgentTool(id: string): Promise<void> {
  const response = await authFetch(`/api/agent-tools/${id}`, {
    method: 'DELETE',
  });

  if (!response.ok) {
    if (response.status === 429) {
      throw new AgentToolApiError('操作过于频繁，请稍后再试', 429, 'TOO_MANY_REQUESTS');
    }
    const payload = await response.json().catch(() => ({ error: '删除工具失败' }));
    throw new AgentToolApiError(
      payload.error || '删除工具失败',
      response.status,
      payload.errorCode
    );
  }
}

/**
 * 测试 Webhook 工具的连通性。
 */
export async function testAgentToolConnection(id: string): Promise<ProbeConnectionResult> {
  const response = await authFetch(`/api/agent-tools/${id}/test`, {
    method: 'POST',
  });

  if (!response.ok) {
    if (response.status === 429) {
      const message = '操作过于频繁，请稍后再试';
      return {
        reachable: false,
        level: 'error',
        reason: message,
        message,
      };
    }
    const payload = await response.json().catch(() => ({ error: '测试连接失败' }));
    const message = payload.error || '测试连接失败，请稍后重试';
    return {
      reachable: false,
      level: 'error',
      reason: message,
      message,
    };
  }

  const result = await response.json();
  return result.data;
}

/**
 * 发起配置期带参试运行（T2 / ADR-0100 决策 2：不写入业务审计表）。
 */
export async function dryRunAgentTool(dto: DryRunAgentToolDto): Promise<WebhookDryRunResult> {
  const response = await authFetch('/api/agent-tools/dry-run', {
    method: 'POST',
    body: JSON.stringify(dto),
  });

  if (!response.ok) {
    if (response.status === 429) {
      throw new AgentToolApiError('试运行过于频繁，请稍后再试', 429, 'TOO_MANY_REQUESTS');
    }
    const payload = await response.json().catch(() => ({ error: '试运行失败' }));
    const fieldErrors = payload.details?.errors as Record<string, string[]> | undefined;
    throw new AgentToolApiError(
      payload.error || '试运行失败，请稍后重试',
      response.status,
      payload.errorCode,
      fieldErrors
    );
  }

  const result = await response.json();
  return result.data;
}

export interface AgentToolLogItem {
  id: string;
  method: string;
  statusCode: number | null;
  durationMs: number;
  outcome: string;
  errorKind: string | null;
  createdAt: string;
}

export interface AgentToolLogsResponse {
  logs: AgentToolLogItem[];
  total: number;
  hasMore: boolean;
}

/**
 * 获取指定 Webhook 工具的调用聚合统计数据（工单 03 / spec §4.4）
 */
export async function fetchAgentToolStats(id: string): Promise<AgentToolStats> {
  const response = await authFetch(`/api/agent-tools/${id}/stats`);

  if (!response.ok) {
    if (response.status === 429) {
      throw new AgentToolApiError('请求过于频繁，请稍后再试', 429, 'TOO_MANY_REQUESTS');
    }
    const payload = await response.json().catch(() => ({ error: '获取工具统计失败' }));
    throw new AgentToolApiError(
      payload.error || '获取工具统计失败',
      response.status,
      payload.errorCode
    );
  }

  const result = await response.json();
  return result.data;
}

/**
 * 倒序分页获取指定 Webhook 工具的历史调用审计记录（工单 03 / spec §4.4）
 */
export async function fetchAgentToolLogs(
  id: string,
  options?: { limit?: number; offset?: number }
): Promise<AgentToolLogsResponse> {
  const queryParams = new URLSearchParams();
  if (options?.limit !== undefined) {
    queryParams.set('limit', String(options.limit));
  }
  if (options?.offset !== undefined) {
    queryParams.set('offset', String(options.offset));
  }

  const queryStr = queryParams.toString();
  const url = `/api/agent-tools/${id}/logs${queryStr ? `?${queryStr}` : ''}`;

  const response = await authFetch(url);

  if (!response.ok) {
    if (response.status === 429) {
      throw new AgentToolApiError('请求过于频繁，请稍后再试', 429, 'TOO_MANY_REQUESTS');
    }
    const payload = await response.json().catch(() => ({ error: '获取调用日志失败' }));
    throw new AgentToolApiError(
      payload.error || '获取调用日志失败',
      response.status,
      payload.errorCode
    );
  }

  const result = await response.json();
  return result.data;
}

