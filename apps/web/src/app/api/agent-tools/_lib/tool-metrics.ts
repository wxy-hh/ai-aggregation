/**
 * Webhook 工具调用指标聚合（ADR-0100 决策 2 局部取代 ADR-0080 §2）
 *
 * 契约：
 * 1. 列表端点与单工具端点**共用**本模块 —— 指标口径由代码结构保证唯一，而非靠约定或测试断言对齐。
 * 2. 口径（T2 / ADR-0100 决策 2）：
 *    - totalCalls：全部记录之和（含 pending_approval 与 skipped）；
 *    - settledCalls：实际已结算记录（success / failed / blocked，排除 pending_approval 与 skipped）；
 *    - pendingCount / skippedCount：未出站中间态与上限跳过各自独立计数；
 *    - successRate / avgDurationMs：分母仅取 settledCalls（0 时为 null）；
 *    - lastCalledAt：全部记录的 createdAt 最大值；
 *    - lastSuccessAt / lastFailureAt：最近一次 success 与最近一次 failed/blocked 的时间；
 *    - lastErrorSummary：最近一条真实失败/拦截（failed / blocked）记录的中文摘要，不因已恢复抹零。
 *    pending_approval 规则源自 ADR-0041；skipped 移出失败口径规则源自 ADR-0100 决策 2。
 * 3. 聚合下沉到数据库层：计数与时间由一次 groupBy 得出；「每个工具最近一条真实失败/拦截记录」
 *    用 Postgres DISTINCT ON 取得（groupBy 无法表达组内明细），避免全量加载。
 *
 * 本模块位于 app 层：它直接访问数据库，服务端路由专用；客户端只消费其产出的只读指标。
 */

import { prisma } from '@repo/db';
import { formatToolCallErrorSummary } from './observability';
import type { AgentToolStats } from '@/schemas/agent-tool.schema';

/** 待审批中间态（ADR-0041）：计入总调次，但不计入成功率与均耗时分母 */
const PENDING_APPROVAL = 'pending_approval';

/** 达单轮调用上限跳过（ADR-0100 决策 2）：未出站，计入总调次与 skippedCount，不计入失败口径 */
const SKIPPED = 'skipped';

/** 单工具单 outcome 的分组聚合行（Prisma groupBy 形状） */
interface OutcomeAggregateRow {
  toolId: string | null;
  outcome: string;
  _count: { _all: number };
  _sum: { durationMs: number | null };
  _max: { createdAt: Date | null };
}

/** 每个工具最近一条真实失败/拦截记录（DISTINCT ON 形状） */
interface LatestFailureRow {
  toolId: string;
  outcome: string;
  errorKind: string | null;
  statusCode: number | null;
}

/** 取两个时间中的较晚者；任一为空时返回另一方 */
function pickLaterDate(current: Date | null, candidate: Date | null): Date | null {
  if (!candidate) return current;
  if (!current) return candidate;
  return new Date(Math.max(current.getTime(), candidate.getTime()));
}

/** 无调用记录时的零值指标（与单工具端点的除零保护响应及前端新建补零一致） */
function createEmptyAgentToolStats(): AgentToolStats {
  return {
    totalCalls: 0,
    settledCalls: 0,
    pendingCount: 0,
    skippedCount: 0,
    successRate: null,
    avgDurationMs: null,
    lastCalledAt: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    lastErrorSummary: null,
  };
}

/**
 * 聚合指定工具的调用指标。
 *
 * @param userId 调用方用户 id（所有查询都在此维度内收敛）
 * @param toolIds 要聚合的工具 id 列表
 * @returns toolId → 指标 的映射；**每个传入的 toolId 必有一项**（无调用记录的工具为零值形态）
 */
export async function aggregateToolMetrics(
  userId: string,
  toolIds: string[]
): Promise<Map<string, AgentToolStats>> {
  const result = new Map<string, AgentToolStats>();
  if (toolIds.length === 0) return result;

  // 每个工具先落零值形态，保证「每个工具必有一项」的契约
  for (const toolId of toolIds) {
    result.set(toolId, createEmptyAgentToolStats());
  }

  const [groups, latestFailures] = await Promise.all([
    prisma.webhookToolCall.groupBy({
      by: ['toolId', 'outcome'],
      where: { userId, toolId: { in: toolIds } },
      _count: { _all: true },
      _sum: { durationMs: true },
      _max: { createdAt: true },
    }),
    prisma.$queryRaw<LatestFailureRow[]>`
      SELECT DISTINCT ON ("toolId") "toolId", "outcome", "errorKind", "statusCode"
      FROM "webhook_tool_calls"
      WHERE "userId" = ${userId}
        AND "toolId" = ANY(${toolIds}::text[])
        AND "outcome" <> 'success'
        AND "outcome" <> ${PENDING_APPROVAL}
        AND "outcome" <> ${SKIPPED}
      ORDER BY "toolId", "createdAt" DESC
    `,
  ]);

  // 分组聚合 → 按 outcome 归并到工具维度
  const byTool = new Map<
    string,
    {
      totalCalls: number;
      settledCalls: number;
      pendingCount: number;
      skippedCount: number;
      successCalls: number;
      settledDurationSum: number;
      lastCalledAt: Date | null;
      lastSuccessAt: Date | null;
      lastFailureAt: Date | null;
    }
  >();

  for (const row of groups as OutcomeAggregateRow[]) {
    // toolId 可空（工具删除后审计记录保留），空值不属于任何当前工具
    if (!row.toolId) continue;

    const bucket = byTool.get(row.toolId) ?? {
      totalCalls: 0,
      settledCalls: 0,
      pendingCount: 0,
      skippedCount: 0,
      successCalls: 0,
      settledDurationSum: 0,
      lastCalledAt: null,
      lastSuccessAt: null,
      lastFailureAt: null,
    };

    bucket.totalCalls += row._count._all;
    const createdAt = row._max.createdAt;

    if (row.outcome === PENDING_APPROVAL) {
      bucket.pendingCount += row._count._all;
    } else if (row.outcome === SKIPPED) {
      bucket.skippedCount += row._count._all;
    } else {
      // 仅 success / failed / blocked 计入已结算分母
      bucket.settledCalls += row._count._all;
      bucket.settledDurationSum += row._sum.durationMs ?? 0;
      if (row.outcome === 'success') {
        bucket.successCalls += row._count._all;
        bucket.lastSuccessAt = pickLaterDate(bucket.lastSuccessAt, createdAt);
      } else {
        bucket.lastFailureAt = pickLaterDate(bucket.lastFailureAt, createdAt);
      }
    }

    if (createdAt && (!bucket.lastCalledAt || createdAt > bucket.lastCalledAt)) {
      bucket.lastCalledAt = createdAt;
    }

    byTool.set(row.toolId, bucket);
  }

  for (const [toolId, bucket] of byTool) {
    const successRate =
      bucket.settledCalls === 0
        ? null
        : Math.round((bucket.successCalls / bucket.settledCalls) * 100 * 10) / 10;
    const avgDurationMs =
      bucket.settledCalls === 0
        ? null
        : Math.round(bucket.settledDurationSum / bucket.settledCalls);

    result.set(toolId, {
      totalCalls: bucket.totalCalls,
      settledCalls: bucket.settledCalls,
      pendingCount: bucket.pendingCount,
      skippedCount: bucket.skippedCount,
      successRate,
      avgDurationMs,
      lastCalledAt: bucket.lastCalledAt ? bucket.lastCalledAt.toISOString() : null,
      lastSuccessAt: bucket.lastSuccessAt ? bucket.lastSuccessAt.toISOString() : null,
      lastFailureAt: bucket.lastFailureAt ? bucket.lastFailureAt.toISOString() : null,
      lastErrorSummary: null,
    });
  }

  // 最近失败摘要：每个工具最近一条真实失败/拦截记录（不含 pending_approval 与 skipped）
  for (const row of latestFailures) {
    const stats = result.get(row.toolId);
    if (!stats) continue;
    stats.lastErrorSummary = formatToolCallErrorSummary({
      errorKind: row.errorKind,
      statusCode: row.statusCode,
      outcome: row.outcome,
    });
  }

  return result;
}

/**
 * 聚合单个工具的调用指标（供单工具 /stats 路由复用，消除冗余兜底分支）。
 */
export async function aggregateSingleToolMetrics(
  userId: string,
  toolId: string
): Promise<AgentToolStats> {
  const aggregated = await aggregateToolMetrics(userId, [toolId]);
  return aggregated.get(toolId) as AgentToolStats;
}
