/**
 * 官方连接器客户端 API 封装（T7 / ADR-0101）
 */
import { authFetch } from './client';
import type { EnabledConnectorToolItem } from '@/schemas/connector.schema';

export interface ConnectorToolMetaItem {
  name: string;
  displayName: string;
  requiresApproval: boolean;
}

export interface FeishuDocsConnectorDto {
  provider: 'feishu_docs';
  displayName: string;
  status: string;
  enabled: boolean;
  canEnable: boolean;
  scopeVerified: boolean;
  missingScopes: string[];
  message: string;
  actionHint: string | null;
  scopes: string[];
  tools: ConnectorToolMetaItem[];
}

export type ConnectorApiAction = 'enable' | 'disable' | 'recheck';

class ConnectorApiError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = 'ConnectorApiError';
  }
}

async function parseConnectorResponse<T>(res: Response): Promise<T> {
  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.success) {
    throw new ConnectorApiError(payload?.error || '请求失败，请稍后重试', res.status);
  }
  return payload.data as T;
}

export async function fetchConnectors(): Promise<FeishuDocsConnectorDto[]> {
  const res = await authFetch('/api/connectors');
  const data = await parseConnectorResponse<{ connectors: FeishuDocsConnectorDto[] }>(res);
  return data.connectors ?? []; // qa-mutate-ignore: data.connectors 为数组或脏响应 undefined/null，?? 与 || 均归一为 []
}

export async function updateConnector(
  provider: string,
  action: ConnectorApiAction
): Promise<FeishuDocsConnectorDto> {
  const res = await authFetch(`/api/connectors/${encodeURIComponent(provider)}`, {
    method: 'PATCH',
    body: JSON.stringify({ action }),
  });
  const data = await parseConnectorResponse<{ connector: FeishuDocsConnectorDto }>(res);
  return data.connector;
}

/** 懒加载当前已全局启用且就绪的官方连接器工具（失败静默降级为空数组） */
export async function fetchEnabledConnectorTools(): Promise<EnabledConnectorToolItem[]> {
  try {
    const res = await authFetch('/api/connectors?includeEnabledTools=1');
    if (!res.ok) return [];
    const result = await res.json().catch(() => null);
    return Array.isArray(result?.data?.enabledConnectorTools) ? result.data.enabledConnectorTools : [];
  } catch {
    return [];
  }
}
