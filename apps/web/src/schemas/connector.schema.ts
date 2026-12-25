/**
 * 官方连接器接口请求契约（T7 / ADR-0101）
 */
import { z } from 'zod';

const CONNECTOR_PROVIDERS = ['feishu_docs'] as const;
export type ConnectorProviderKey = (typeof CONNECTOR_PROVIDERS)[number];

export const connectorProviderParamSchema = z.enum(CONNECTOR_PROVIDERS);

export const connectorActionSchema = z
  .object({
    action: z.enum(['enable', 'disable', 'recheck']),
  })
  .strict();

export type ConnectorActionInput = z.infer<typeof connectorActionSchema>;

/** 会话内可读的已启用官方连接器工具项（供 @工具 与会话面板使用） */
export interface EnabledConnectorToolItem {
  provider: ConnectorProviderKey;
  /** 模型侧工具名，如 feishu_read_doc */
  modelToolName: string;
  /** 中文展示名 */
  displayName: string;
  description: string;
  requiresApproval: boolean;
  serverName: string;
}
