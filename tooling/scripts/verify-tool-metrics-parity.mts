/**
 * 工具调用指标口径等价性核验（ADR-0080）
 *
 * 背景：共享聚合模块把「每个工具最近一条已结算非成功记录」下沉为 Postgres
 * `DISTINCT ON` 原始 SQL（`app/api/agent-tools/_lib/tool-metrics.ts`）。该 SQL 在
 * 单元测试中始终被 `queryRaw` mock 替身取代，列名、`::text[]` 强制转换与
 * `ORDER BY` 的细微错误只会在生产暴露。
 *
 * 本脚本在**真实数据库**上做只读核验（不写库、不改数据）：
 * 对每个用户的每个工具，把两条路径的产出逐字段比对——
 * - 旧路径：`findMany` 全量拉取后在内存聚合（改动前的单工具 stats 端点实现）
 * - 新路径：`groupBy` 分组聚合 + `DISTINCT ON` 最近失败（共享聚合模块实现）
 *
 * 退出码：0 = 全部一致；1 = 存在不一致（打印差异明细）。
 *
 * 运行：
 *   npx tsx --tsconfig apps/web/tsconfig.json tooling/scripts/verify-tool-metrics-parity.mts
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** 待审批中间态（ADR-0041）：计入总调次，不计入成功率与均耗时分母 */
const PENDING_APPROVAL = 'pending_approval';

/** 环境变量加载（与既有 verify-* 脚本同源） */
function loadEnv(): void {
  const envPaths = [
    resolve(process.cwd(), 'apps/web/.env.local'),
    resolve(process.cwd(), '.env.local'),
    resolve(process.cwd(), 'packages/db/.env'),
  ];
  for (const envPath of envPaths) {
    if (!existsSync(envPath)) continue;
    for (const line of readFileSync(envPath, 'utf-8').split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) process.env[key] = val;
    }
  }
}
loadEnv();

// 与既有 verify-* 脚本同源：直接引入 workspace 包的源码入口（避免包名解析）
const { prisma } = await import('../../packages/db/src/index');

interface Stats {
  totalCalls: number;
  successRate: number | null;
  avgDurationMs: number | null;
  lastCalledAt: string | null;
  lastErrorSummary: string | null;
}

/** 失败摘要转换（与 `_lib/observability.ts` 同口径，此处独立实现以免依赖应用层别名） */
function summarize(errorKind: string | null, statusCode: number | null): string {
  if (errorKind === 'timeout') return '连接超时';
  if (errorKind === 'tls') return '证书校验失败';
  if (errorKind === 'dns') return '域名无法解析';
  if (errorKind === 'blocked') return '安全策略拦截';
  if (errorKind === 'auth_error') return '鉴权凭证错误';
  if (statusCode && statusCode >= 400) return `HTTP ${statusCode} 错误`;
  if (errorKind === 'http_error') return '接口响应异常';
  return '调用失败';
}

/** 旧路径：findMany 全量拉取后内存聚合（改动前的单工具 stats 端点实现） */
async function oldPath(userId: string, toolId: string): Promise<Stats> {
  const calls = await prisma.webhookToolCall.findMany({
    where: { toolId, userId },
    orderBy: { createdAt: 'desc' },
  });

  if (calls.length === 0) {
    return {
      totalCalls: 0,
      successRate: null,
      avgDurationMs: null,
      lastCalledAt: null,
      lastErrorSummary: null,
    };
  }

  const settled = calls.filter((call) => call.outcome !== PENDING_APPROVAL);
  const settledCount = settled.length;
  const successCalls = settled.filter((call) => call.outcome === 'success').length;

  const latestFailure = settled.find((call) => call.outcome !== 'success');

  return {
    totalCalls: calls.length,
    successRate:
      settledCount === 0 ? null : Math.round((successCalls / settledCount) * 100 * 10) / 10,
    avgDurationMs:
      settledCount === 0
        ? null
        : Math.round(settled.reduce((acc, call) => acc + (call.durationMs || 0), 0) / settledCount),
    lastCalledAt: calls[0].createdAt.toISOString(),
    lastErrorSummary: latestFailure
      ? summarize(latestFailure.errorKind, latestFailure.statusCode)
      : null,
  };
}

/** 新路径：groupBy 分组聚合 + DISTINCT ON 最近失败（共享聚合模块实现） */
async function newPath(userId: string, toolIds: string[]): Promise<Map<string, Stats>> {
  const result = new Map<string, Stats>();
  for (const toolId of toolIds) {
    result.set(toolId, {
      totalCalls: 0,
      successRate: null,
      avgDurationMs: null,
      lastCalledAt: null,
      lastErrorSummary: null,
    });
  }

  const [groups, latestFailures] = await Promise.all([
    prisma.webhookToolCall.groupBy({
      by: ['toolId', 'outcome'],
      where: { userId, toolId: { in: toolIds } },
      _count: { _all: true },
      _sum: { durationMs: true },
      _max: { createdAt: true },
    }),
    prisma.$queryRaw<Array<{ toolId: string; errorKind: string | null; statusCode: number | null }>>`
      SELECT DISTINCT ON ("toolId") "toolId", "outcome", "errorKind", "statusCode"
      FROM "webhook_tool_calls"
      WHERE "userId" = ${userId}
        AND "toolId" = ANY(${toolIds}::text[])
        AND "outcome" <> 'success'
        AND "outcome" <> ${PENDING_APPROVAL}
      ORDER BY "toolId", "createdAt" DESC
    `,
  ]);

  interface Bucket {
    totalCalls: number;
    settledCalls: number;
    successCalls: number;
    settledDurationSum: number;
    lastCalledAt: Date | null;
  }
  const byTool = new Map<string, Bucket>();
  for (const row of groups as Array<{
    toolId: string | null;
    outcome: string;
    _count: { _all: number };
    _sum: { durationMs: number | null };
    _max: { createdAt: Date | null };
  }>) {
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
    if (row.outcome !== PENDING_APPROVAL) {
      bucket.settledCalls += row._count._all;
      bucket.settledDurationSum += row._sum.durationMs ?? 0;
      if (row.outcome === 'success') bucket.successCalls += row._count._all;
    }
    const createdAt = row._max.createdAt;
    if (createdAt && (!bucket.lastCalledAt || createdAt > bucket.lastCalledAt)) {
      bucket.lastCalledAt = createdAt;
    }
    byTool.set(row.toolId, bucket);
  }

  for (const [toolId, bucket] of byTool) {
    result.set(toolId, {
      totalCalls: bucket.totalCalls,
      successRate:
        bucket.settledCalls === 0
          ? null
          : Math.round((bucket.successCalls / bucket.settledCalls) * 100 * 10) / 10,
      avgDurationMs:
        bucket.settledCalls === 0
          ? null
          : Math.round(bucket.settledDurationSum / bucket.settledCalls),
      lastCalledAt: bucket.lastCalledAt ? bucket.lastCalledAt.toISOString() : null,
      lastErrorSummary: null,
    });
  }

  for (const row of latestFailures) {
    const stats = result.get(row.toolId);
    if (!stats) continue;
    stats.lastErrorSummary = summarize(row.errorKind, row.statusCode);
  }

  return result;
}

async function main(): Promise<void> {
  const users = await prisma.user.findMany({ select: { id: true } });
  let checked = 0;
  let mismatched = 0;

  for (const user of users) {
    const tools = await prisma.userWebhookTool.findMany({
      where: { userId: user.id },
      select: { id: true },
    });
    if (tools.length === 0) continue;

    const toolIds = tools.map((tool) => tool.id);
    const newStats = await newPath(user.id, toolIds);

    for (const toolId of toolIds) {
      const oldStats = await oldPath(user.id, toolId);
      const nextStats = newStats.get(toolId);
      checked += 1;
      if (JSON.stringify(oldStats) !== JSON.stringify(nextStats)) {
        mismatched += 1;
        console.error(`口径不一致 user=${user.id} tool=${toolId}`);
        console.error(`  旧路径: ${JSON.stringify(oldStats)}`);
        console.error(`  新路径: ${JSON.stringify(nextStats)}`);
      }
    }
  }

  console.log(`核验工具数=${checked} 不一致=${mismatched}`);
  if (mismatched > 0) {
    process.exitCode = 1;
  }
}

await main();
await prisma.$disconnect();
