/**
 * MCP 服务器配置响应脱敏序列化（工单 02 / ADR-0064 §2）
 *
 * 安全纪律：
 * - 永不向客户端下发鉴权头取值密文；
 * - 永不回显明文密钥；
 * - 仅提供 hasAuthHeaderValue 标识凭证是否已配置，供前端编辑态展示状态。
 */

import type { McpServerConfig } from '@repo/db';
import type {
  McpAuditEventType,
  McpAuditOutcome,
  McpDiscoveryStatus,
  McpServerHealthStatus,
} from '@/lib/agent/mcp/contracts';

/** 用户可见的 MCP 服务器配置 */
export interface SanitizedMcpServer {
  id: string;
  userId: string;
  name: string;
  url: string;
  authHeaderName: string | null;
  hasAuthHeaderValue: boolean;
  isActive: boolean;
  discoveryStatus: McpDiscoveryStatus;
  discoveryError: string | null;
  snapshotVersion: number | null;
  /** 当前有效快照中已启用且受支持的工具数（可选增量字段） */
  enabledToolCount?: number;
  /** 当前有效快照工具总数（可选增量字段） */
  totalToolCount?: number;
  /** 聚合健康态（仅用于展示与重测引导，不参与跨运行自动熔断） */
  healthStatus?: McpServerHealthStatus;
  /** 异常健康态的中文原因 */
  healthError?: string | null;
  /** 已结算调次（success + failed + blocked） */
  settledCalls?: number;
  /** 失败/拦截调次（failed + blocked） */
  failedCalls?: number;
  /** 最近成功时间戳 */
  lastSuccessAt?: string | null;
  /** 最近失败/拦截时间戳 */
  lastFailureAt?: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

/**
 * 将数据库实体脱敏输出为安全的用户可见格式。
 *
 * @param server 数据库查询出的 McpServerConfig 记录
 */
export function sanitizeMcpServer(server: McpServerConfig): SanitizedMcpServer {
  return {
    id: server.id,
    userId: server.userId,
    name: server.name,
    url: server.url,
    authHeaderName: server.authHeaderName,
    hasAuthHeaderValue: Boolean(server.authHeaderValueEnc),
    isActive: server.isActive,
    discoveryStatus: server.discoveryStatus as McpDiscoveryStatus,
    discoveryError: server.discoveryError,
    snapshotVersion: server.snapshotVersion,
    createdAt: server.createdAt,
    updatedAt: server.updatedAt,
  };
}

/** MCP 元数据审计的用户可见摘要（运营视图） */
export interface McpAuditSummary {
  id: string;
  serverName: string | null;
  toolName: string | null;
  hostname: string;
  eventType: McpAuditEventType;
  outcome: McpAuditOutcome;
  snapshotVersion: number | null;
  statusCode: number | null;
  durationMs: number;
  responseBytes: number;
  errorKind: string | null;
  createdAt: Date | string;
}

/** 审计记录脱敏输出（仅含非敏感元数据，绝不返回原始参数、正文、密钥或查询串） */
export function sanitizeMcpAudit(record: {
  id: string;
  serverName: string | null;
  toolName: string | null;
  hostname: string;
  eventType: string;
  outcome: string;
  snapshotVersion?: number | null;
  statusCode?: number | null;
  durationMs: number;
  responseBytes?: number;
  errorKind?: string | null;
  createdAt: Date | string;
}): McpAuditSummary {
  return {
    id: record.id,
    serverName: record.serverName,
    toolName: record.toolName,
    hostname: record.hostname,
    eventType: record.eventType as McpAuditEventType,
    outcome: record.outcome as McpAuditOutcome,
    snapshotVersion: record.snapshotVersion ?? null,
    statusCode: record.statusCode ?? null,
    durationMs: record.durationMs,
    responseBytes: record.responseBytes ?? 0,
    errorKind: record.errorKind ?? null,
    createdAt: record.createdAt,
  };
}
