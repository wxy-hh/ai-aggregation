/**
 * Webhook 工具调用指标聚合（ADR-0080）
 *
 * 契约：
 * 1. 列表端点与单工具端点**共用**本模块 —— 指标口径由代码结构保证唯一，而非靠约定或测试断言对齐。
 * 2. 口径原样继承既有单工具端点实现（`[id]/stats/route.ts`），逐字段锁定：
 *    - totalCalls：含 pending_approval；
 *    - successRate：分母为已结算数（排除 pending_approval，计入 skipped / blocked），分子为 outcome==='success'；
 *    - avgDurationMs：仅对已结算记录取均值；
 *    - lastCalledAt：全部记录的 createdAt 最大值（含 pending_approval）；
 *    - lastErrorSummary：最近一条「已结算且非 success」记录的中文摘要。
 *    pending_approval 的排除规则源自 ADR-0041：等待用户确认的中间态不是调用结果。
 * 3. 聚合下沉到数据库层：四个字段由一次 groupBy 得出；「每个工具最近一条已结算非成功记录」
 *    用 Postgres DISTINCT ON 取得（groupBy 无法表达组内明细）。纯 Prisma 替代方案
 *    （findMany 拉全部失败记录后 JS 去重）行数无界，正是本模块要消除的无上限加载模式。
 *
 * 本模块位于 app 层：它直接访问数据库，服务端路由专用；客户端只消费其产出的只读指标。
 */

import { prisma } from '@repo/db';
import { formatToolCallErrorSummary } from './observability';
import type { AgentToolStats } from '@/schemas/agent-tool.schema';

/** 待审批中间态（ADR-0041）：计入总调次，但不计入成功率与均耗时分母 */
const PENDING_APPROVAL = 'pending_approval';

/** 单工具单 outcome 的分组聚合行（Prisma groupBy 形状） */
interface OutcomeAggregateRow {
  toolId: string | null;
  outcome: string;
  _count: { _all: number };
  _sum: { durationMs: number | null };
  _max: { createdAt: Date | null };
}

/** 每个工具最近一条「已结算且非 success」记录（DISTINCT ON 形状） */
interface LatestFailureRow {
  toolId: string;
  outcome: string;
  errorKind: string | null;
  statusCode: number | null;
}

/** 无调用记录时的零值指标（与既有单工具端点的除零保护响应一致） */
function emptyStats(): AgentToolStats {
  return {
    totalCalls: 0,
    successRate: null,
    avgDurationMs: null,
    lastCalledAt: null,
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
    result.set(toolId, emptyStats());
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
      ORDER BY "toolId", "createdAt" DESC
    `,
  ]);

  // 分组聚合 → 按 outcome 归并到工具维度
  const byTool = new Map<
    string,
    {
      totalCalls: number;
      settledCalls: number;
      successCalls: number;
      settledDurationSum: number;
      lastCalledAt: Date | null;
    }
  >();

  for (const row of groups as OutcomeAggregateRow[]) {
    // toolId 可空（工具删除后审计记录保留），空值不属于任何当前工具
    if (!row.toolId) continue;

    const bucket = byTool.get(row.toolId) ?? {
      totalCalls: 0,
      settledCalls: 0,
      successCalls: 0,
      settledDurationSum: 0,
      lastCalledAt: null,
    };

    bucket.totalCalls += row._count._all;

    // pending_approval 只计入总调次，不计入成功率与均耗时分母
    if (row.outcome !== PENDING_APPROVAL) {
      bucket.settledCalls += row._count._all;
      bucket.settledDurationSum += row._sum.durationMs ?? 0;
      if (row.outcome === 'success') {
        bucket.successCalls += row._count._all;
      }
    }

    const createdAt = row._max.createdAt;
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
      successRate,
      avgDurationMs,
      lastCalledAt: bucket.lastCalledAt ? bucket.lastCalledAt.toISOString() : null,
      lastErrorSummary: null,
    });
  }

  // 最近失败摘要：每个工具最近一条「已结算且非 success」记录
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
