/**
 * MCP 服务器健康态聚合与调用统计（ADR-0100 决策 4 · 严守 ADR-0064 §5）
 *
 * 安全与架构不变量：
 * 1. 健康态仅用于工作台卡片与 SessionToolsPanel 诚实展示及重测引导，
 *    绝不参与 decideMcpToolMount / mount.ts 的跨运行自动熔断；
 * 2. 指标口径对齐 T2 / ADR-0100：settledCalls = success + failed + blocked，
 *    pending_approval 与 skipped 均不计入成功率分母与故障判据；
 * 3. 单台服务器独立有界时间窗口与行数上限并发聚合，避免 N+1 与多服务器配额饥饿。
 */

import { prisma, type McpServerConfig } from '@repo/db';
import { evaluateMcpToolSupport } from '@/lib/agent/mcp/snapshot';
import type {
  McpDiscoveryStatus,
  McpServerHealthStatus,
  McpServerLogsStats,
  McpToolDefinition,
} from '@/lib/agent/mcp/contracts';
import { sanitizeMcpServer, type SanitizedMcpServer } from './serializer';

/** 指标统计默认时间窗口（天），防止历史审计表增长后全表扫描 */
const MCP_AUDIT_METRICS_WINDOW_DAYS = 30;
/** 批量服务器列表聚合中单台服务器的拉取上限（隔离配额，避免高频服务挤掉低频失败服务） */
const MCP_AUDIT_METRICS_BATCH_PER_SERVER_ROWS = 200;
/** 单服务器日志概览聚合的最大拉取行数 */
const MCP_AUDIT_METRICS_SINGLE_MAX_ROWS = 1000;

/** 计算指标统计窗口起始时间（最近 30 天） */
function getMetricsWindowStart(): Date {
  return new Date(Date.now() - MCP_AUDIT_METRICS_WINDOW_DAYS * 24 * 60 * 60 * 1000);
}

/** 将 MCP 审计错误类别映射为中文说明 */
export function formatMcpErrorKind(errorKind: string | null | undefined): string {
  switch (errorKind) {
    case 'outbound_blocked':
      return '出站目标被安全策略拦截';
    case 'response_too_large':
      return '响应体超过 200KB 上限';
    case 'timeout_or_aborted':
      return '请求超时或被中止';
    case 'auth_decrypt_failed':
      return '鉴权凭证解密失败';
    case 'discovery_failed':
      return '工具发现失败';
    case 'refresh_failed':
      return '工具刷新失败';
    case 'call_failed':
      return '最近一次工具调用失败';
    default:
      return errorKind ? `调用异常（${errorKind}）` : '最近一次调用失败';
  }
}

/** 从两个可空 ISO 时间戳中取较晚者（基于 Math.max 消除 > 与 >= 等价变异） */
function pickLaterIso(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return new Date(Math.max(Date.parse(a), Date.parse(b))).toISOString();
}

/** 安全将 Date / string 转为 ISO 字符串 */
function toIsoString(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

/**
 * 判定单个 MCP 服务器当前是否存在活跃调用故障（lastFailureAt > lastSuccessAt）。
 */
export function hasActiveMcpFailure(stats: {
  lastFailureAt: string | null;
  lastSuccessAt: string | null;
}): boolean {
  if (!stats.lastFailureAt) return false;
  if (!stats.lastSuccessAt) return true;
  return Date.parse(stats.lastFailureAt) > Date.parse(stats.lastSuccessAt);
}

/**
 * 依据发现状态与最近审计时间戳派生服务器健康态。
 */
export function deriveMcpServerHealth(input: {
  discoveryStatus: McpDiscoveryStatus;
  discoveryError: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastErrorKind: string | null;
}): { healthStatus: McpServerHealthStatus; healthError: string | null } {
  if (input.discoveryStatus === 'failed') {
    return {
      healthStatus: 'unhealthy',
      healthError: input.discoveryError || '最近一次工具发现失败',
    };
  }
  if (input.discoveryStatus === 'never') {
    return {
      healthStatus: 'unknown',
      healthError: null,
    };
  }
  if (hasActiveMcpFailure(input)) {
    return {
      healthStatus: 'unhealthy',
      healthError: formatMcpErrorKind(input.lastErrorKind),
    };
  }
  return {
    healthStatus: 'healthy',
    healthError: null,
  };
}

/** 构造空统计对象 */
function createEmptyStats(): McpServerLogsStats {
  return {
    totalCalls: 0,
    settledCalls: 0,
    successCount: 0,
    failedCount: 0,
    blockedCount: 0,
    pendingCount: 0,
    skippedCount: 0,
    successRate: null,
    avgDurationMs: null,
    lastCalledAt: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    lastErrorKind: null,
    lastErrorSummary: null,
  };
}

/** 将一批审计记录（可空）归并为统计桶 */
function accumulateAuditBucket(
  rows: Array<{
    outcome: string;
    durationMs: number;
    errorKind: string | null;
    createdAt: Date | string;
  }>
): McpServerLogsStats {
  const stats = createEmptyStats();
  let durationSum = 0;
  let lastErrorTimeMs = -1;

  for (const row of rows) {
    const iso = toIsoString(row.createdAt);
    const timeMs = iso ? Date.parse(iso) : -1;
    stats.totalCalls += 1;
    stats.lastCalledAt = pickLaterIso(stats.lastCalledAt, iso);

    if (row.outcome === 'pending_approval') {
      stats.pendingCount += 1;
      continue;
    }
    if (row.outcome === 'skipped') {
      stats.skippedCount += 1;
      continue;
    }

    stats.settledCalls += 1;
    durationSum += row.durationMs;

    if (row.outcome === 'success') {
      stats.successCount += 1;
      stats.lastSuccessAt = pickLaterIso(stats.lastSuccessAt, iso);
      continue;
    }

    if (row.outcome === 'blocked') {
      stats.blockedCount += 1;
    } else {
      stats.failedCount += 1;
    }
    stats.lastFailureAt = pickLaterIso(stats.lastFailureAt, iso);
    if (timeMs >= lastErrorTimeMs) {
      lastErrorTimeMs = timeMs;
      stats.lastErrorKind = row.errorKind;
      stats.lastErrorSummary = formatMcpErrorKind(row.errorKind);
    }
  }

  if (stats.settledCalls > 0) {
    stats.successRate = Math.round((stats.successCount / stats.settledCalls) * 1000) / 10;
    stats.avgDurationMs = Math.round(durationSum / stats.settledCalls);
  }

  return stats;
}

/**
 * 批量为 McpServerConfig 注入工具启用计数与聚合健康态（零 N+1；支持传入预取快照与策略避免重复查询）。
 */
export async function enrichMcpServersWithMetrics(
  userId: string,
  servers: McpServerConfig[],
  preloaded?: {
    snapshots?: Array<{ serverId: string; version: number; tools: unknown }>;
    policies?: Array<{ serverId: string; toolName: string; enabled: boolean }>;
  }
): Promise<SanitizedMcpServer[]> {
  if (servers.length === 0) return [];

  const serverIds = servers.map((server) => server.id);
  const windowStart = getMetricsWindowStart();
  const [snapshots, policies, perServerAudits] = await Promise.all([
    preloaded?.snapshots
      ? Promise.resolve(preloaded.snapshots)
      : prisma.mcpToolSnapshot.findMany({
          where: { userId, serverId: { in: serverIds } },
        }),
    preloaded?.policies
      ? Promise.resolve(preloaded.policies.filter((p) => p.enabled))
      : prisma.mcpToolPolicy.findMany({
          where: { userId, serverId: { in: serverIds }, enabled: true },
        }),
    Promise.all(
      serverIds.map((serverId) =>
        prisma.mcpAuditRecord.findMany({
          where: {
            userId,
            serverId,
            createdAt: { gte: windowStart },
          },
          select: {
            outcome: true,
            durationMs: true,
            errorKind: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'desc' },
          take: MCP_AUDIT_METRICS_BATCH_PER_SERVER_ROWS,
        })
      )
    ),
  ]);

  const snapshotByServer = new Map<string, McpToolDefinition[]>();
  for (const server of servers) {
    if (server.snapshotVersion === null) continue;
    const match = snapshots.find(
      (snap) => snap.serverId === server.id && snap.version === server.snapshotVersion
    );
    if (match) {
      snapshotByServer.set(
        server.id,
        Array.isArray(match.tools) ? (match.tools as unknown as McpToolDefinition[]) : []
      );
    }
  }

  const enabledToolNamesByServer = new Map<string, Set<string>>();
  for (const policy of policies) {
    const set = enabledToolNamesByServer.get(policy.serverId) ?? new Set<string>();
    set.add(policy.toolName);
    enabledToolNamesByServer.set(policy.serverId, set);
  }

  const auditsByServer = new Map<string, (typeof perServerAudits)[number]>();
  serverIds.forEach((id, idx) => {
    auditsByServer.set(id, perServerAudits[idx] ?? []);
  });

  return servers.map((server) => {
    const base = sanitizeMcpServer(server);
    const tools = snapshotByServer.get(server.id) ?? [];
    const enabledNames = enabledToolNamesByServer.get(server.id) ?? new Set<string>();
    const enabledToolCount = tools.filter(
      (tool) => enabledNames.has(tool.toolName) && evaluateMcpToolSupport(tool).supported
    ).length;

    const stats = accumulateAuditBucket(auditsByServer.get(server.id) ?? []);
    const health = deriveMcpServerHealth({
      discoveryStatus: base.discoveryStatus,
      discoveryError: base.discoveryError,
      lastSuccessAt: stats.lastSuccessAt,
      lastFailureAt: stats.lastFailureAt,
      lastErrorKind: stats.lastErrorKind,
    });

    return {
      ...base,
      enabledToolCount,
      totalToolCount: tools.length,
      healthStatus: health.healthStatus,
      healthError: health.healthError,
      settledCalls: stats.settledCalls,
      failedCalls: stats.failedCount + stats.blockedCount,
      lastSuccessAt: stats.lastSuccessAt,
      lastFailureAt: stats.lastFailureAt,
    };
  });
}

/**
 * 聚合单个 MCP 服务器的调用统计概览（供日志抽屉使用）。
 */
export async function aggregateSingleMcpServerStats(
  userId: string,
  serverId: string
): Promise<McpServerLogsStats> {
  const rows = await prisma.mcpAuditRecord.findMany({
    where: {
      userId,
      serverId,
      createdAt: { gte: getMetricsWindowStart() },
    },
    select: {
      outcome: true,
      durationMs: true,
      errorKind: true,
      createdAt: true,
    },
    orderBy: { createdAt: 'desc' },
    take: MCP_AUDIT_METRICS_SINGLE_MAX_ROWS,
  });
  return accumulateAuditBucket(rows);
}
