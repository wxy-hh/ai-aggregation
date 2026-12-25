/**
 * Webhook 工具调用指标与握手探测三态视图纯函数（T2 / ADR-0100 决策 2）
 *
 * 纪律：零 Node/Prisma 依赖，供前端卡片、日志抽屉与单元测试共同消费，
 * 确保「是否当前故障」「已执行与待确认拆解」「探测绿/琥珀/红分级」只有单一口径。
 */

import type { AgentToolStats, WebhookProbeLevel } from '@/schemas/agent-tool.schema';

/** 握手探测结果最小可读形状（兼容历史不含 level/message 的夹具） */
export interface ProbeLevelInput {
  reachable: boolean;
  statusCode?: number;
  level?: WebhookProbeLevel;
  reason?: string;
}

/** 仅接受 POST/鉴权/参数时常见且不代表地址失效的 HTTP 状态码 */
const PROBE_WARNING_STATUS_CODES = new Set([400, 401, 403, 405, 415, 422]);

/**
 * 判断工具当前是否仍处于故障告警态。
 *
 * - 当快照包含 lastFailureAt 或 lastSuccessAt 时，仅当存在失败摘要且
 *   （从未成功过 或 最近失败晚于最近成功）返回 true；已恢复的历史失败返回 false。
 * - 若为未提供时间戳的旧快照，向后兼容回退到 Boolean(lastErrorSummary)。
 */
export function hasActiveToolFailure(stats: AgentToolStats): boolean {
  if (stats.lastFailureAt !== undefined || stats.lastSuccessAt !== undefined) {
    if (!stats.lastFailureAt || !stats.lastErrorSummary) {
      return false;
    }
    if (!stats.lastSuccessAt) {
      return true;
    }
    return Date.parse(stats.lastFailureAt) > Date.parse(stats.lastSuccessAt);
  }
  return Boolean(stats.lastErrorSummary);
}

/**
 * 统一解析工具调次拆解计数（历史快照缺省增量字段时平滑回退到 totalCalls）。
 */
export function resolveToolMetricCounts(stats: AgentToolStats): {
  settledCalls: number;
  pendingCount: number;
  skippedCount: number;
} {
  return {
    settledCalls: stats.settledCalls ?? stats.totalCalls,
    pendingCount: stats.pendingCount ?? 0, // qa-mutate-ignore: 默认值为 0，?? 与 || 语义完全等价
    skippedCount: stats.skippedCount ?? 0, // qa-mutate-ignore: 默认值为 0，?? 与 || 语义完全等价
  };
}

/**
 * 将握手探测结果归一化为绿（ok）/ 琥珀（warning）/ 红（error）三态等级。
 */
export function resolveProbeLevel(result: ProbeLevelInput): WebhookProbeLevel {
  if (result.level) {
    return result.level;
  }
  if (!result.reachable) {
    return 'error';
  }
  const code = result.statusCode;
  if (code !== undefined && PROBE_WARNING_STATUS_CODES.has(code)) {
    return 'warning';
  }
  if (code !== undefined && (code < 200 || code >= 300)) {
    return 'error';
  }
  return 'ok';
}
