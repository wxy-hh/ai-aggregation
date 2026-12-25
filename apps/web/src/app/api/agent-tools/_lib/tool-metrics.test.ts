/**
 * tool-metrics 聚合模块单元测试（ADR-0100 决策 2 / ADR-0080 §2 局部修订）
 *
 * 覆盖契约：
 * - toolIds 为空直接返回空 Map，零数据库查询；
 * - 无调用记录返回全零值形态（除零保护，successRate / avgDurationMs 为 null）；
 * - groupBy 孤儿行（toolId 为 null）与不在请求集合内的 latestFailures 安全跳过；
 * - pending_approval 与 skipped 均计入 totalCalls 与各自计数、刷新 lastCalledAt，
 *   但移出 settledCalls / successRate / avgDurationMs 分母与 lastSuccessAt / lastFailureAt；
 * - success / failed / blocked 计入 settledCalls 与均耗时（含 durationMs 为 null 兜底 0 与四舍五入），
 *   多条同态行准确取较晚时间戳；
 * - 先失败后成功（已恢复）准确输出双时间戳并保留 lastErrorSummary 原值；
 * - DISTINCT ON 原始 SQL 排除 'success'、pending_approval 与 skipped 参数；
 * - aggregateSingleToolMetrics 返回单工具聚合结果（空态与有记录态）。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  groupBy: vi.fn(),
  queryRaw: vi.fn(),
}));

vi.mock('@repo/db', () => ({
  prisma: {
    webhookToolCall: {
      groupBy: mocks.groupBy,
    },
    $queryRaw: mocks.queryRaw,
  },
}));

import { aggregateSingleToolMetrics, aggregateToolMetrics } from './tool-metrics';

const USER_ID = 'usr_metrics_1';
const TOOL_A = 'tool_a';
const TOOL_B = 'tool_b';

/** 构造 Prisma groupBy 分组聚合行 */
function makeGroupRow(
  toolId: string | null,
  outcome: string,
  count: number,
  durationSum: number | null,
  createdAt: Date | null
) {
  return {
    toolId,
    outcome,
    _count: { _all: count },
    _sum: { durationMs: durationSum },
    _max: { createdAt },
  };
}

describe('tool-metrics 指标聚合', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.groupBy.mockResolvedValue([]);
    mocks.queryRaw.mockResolvedValue([]);
  });

  it('toolIds 为空数组时直接返回空 Map 且不查询数据库', async () => {
    const result = await aggregateToolMetrics(USER_ID, []);

    expect(result.size).toBe(0);
    expect(mocks.groupBy).not.toHaveBeenCalled();
    expect(mocks.queryRaw).not.toHaveBeenCalled();
  });

  it('无调用记录时为每个传入工具返回零值形态', async () => {
    const result = await aggregateToolMetrics(USER_ID, [TOOL_A, TOOL_B]);

    expect(result.size).toBe(2);
    expect(result.get(TOOL_A)).toEqual({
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
    });
    expect(result.get(TOOL_B)).toEqual({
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
    });
  });

  it('忽略 groupBy 中 toolId 为 null 的孤儿行与 latestFailures 中未请求的工具', async () => {
    const t = new Date('2026-12-25T08:00:00.000Z');
    mocks.groupBy.mockResolvedValue([
      makeGroupRow(null, 'failed', 5, 1000, t),
      makeGroupRow(TOOL_A, 'success', 1, 120, t),
    ]);
    mocks.queryRaw.mockResolvedValue([
      { toolId: 'tool_unknown', outcome: 'failed', errorKind: 'timeout', statusCode: 504 },
    ]);

    const result = await aggregateToolMetrics(USER_ID, [TOOL_A]);

    expect(result.size).toBe(1);
    expect(result.get(TOOL_A)).toEqual({
      totalCalls: 1,
      settledCalls: 1,
      pendingCount: 0,
      skippedCount: 0,
      successRate: 100,
      avgDurationMs: 120,
      lastCalledAt: t.toISOString(),
      lastSuccessAt: t.toISOString(),
      lastFailureAt: null,
      lastErrorSummary: null,
    });
  });

  it('pending_approval 与 skipped 移出 settledCalls 与失败口径，仅存在它们时成功率与均耗时为 null', async () => {
    const tPending = new Date('2026-12-25T08:01:00.000Z');
    const tSkipped = new Date('2026-12-25T08:05:00.000Z');
    mocks.groupBy.mockResolvedValue([
      makeGroupRow(TOOL_A, 'pending_approval', 2, 0, tPending),
      makeGroupRow(TOOL_A, 'skipped', 3, 0, tSkipped),
    ]);

    const result = await aggregateToolMetrics(USER_ID, [TOOL_A]);

    expect(result.get(TOOL_A)).toEqual({
      totalCalls: 5,
      settledCalls: 0,
      pendingCount: 2,
      skippedCount: 3,
      successRate: null,
      avgDurationMs: null,
      lastCalledAt: tSkipped.toISOString(),
      lastSuccessAt: null,
      lastFailureAt: null,
      lastErrorSummary: null,
    });
  });

  it('混合 outcome 时准确汇总分母、durationMs 为 null 兜底、四舍五入与较晚时间戳', async () => {
    const tEarly = new Date('2026-12-25T07:00:00.000Z');
    const tMid = new Date('2026-12-25T08:00:00.000Z');
    const tLate = new Date('2026-12-25T09:00:00.000Z');
    const tLatest = new Date('2026-12-25T10:00:00.000Z');

    // 刻意交错时间顺序，确保比较分支双向覆盖（早→晚 与 晚→早）
    mocks.groupBy.mockResolvedValue([
      makeGroupRow(TOOL_A, 'success', 2, 300, tEarly),
      makeGroupRow(TOOL_A, 'success', 1, null, tLate),
      makeGroupRow(TOOL_A, 'blocked', 1, 50, tMid),
      makeGroupRow(TOOL_A, 'failed', 1, 200, tLatest),
      makeGroupRow(TOOL_A, 'pending_approval', 2, 0, tEarly),
      makeGroupRow(TOOL_A, 'skipped', 1, 0, tMid),
    ]);
    mocks.queryRaw.mockResolvedValue([
      { toolId: TOOL_A, outcome: 'failed', errorKind: 'http_error', statusCode: 500 },
    ]);

    const result = await aggregateToolMetrics(USER_ID, [TOOL_A]);

    // settledCalls = 2 + 1 + 1 + 1 = 5；successCalls = 3；3/5 = 60%；均耗 = (300+0+200+50)/5 = 110
    expect(result.get(TOOL_A)).toEqual({
      totalCalls: 8,
      settledCalls: 5,
      pendingCount: 2,
      skippedCount: 1,
      successRate: 60,
      avgDurationMs: 110,
      lastCalledAt: tLatest.toISOString(),
      lastSuccessAt: tLate.toISOString(),
      lastFailureAt: tLatest.toISOString(),
      lastErrorSummary: 'HTTP 500 错误',
    });

    // 验证另一时间顺序：先晚后早时不得被较早时间覆盖
    mocks.groupBy.mockResolvedValueOnce([
      makeGroupRow(TOOL_B, 'failed', 1, 100, tLate),
      makeGroupRow(TOOL_B, 'blocked', 1, 100, tEarly),
      makeGroupRow(TOOL_B, 'success', 1, 1, tMid),
      makeGroupRow(TOOL_B, 'success', 0, null, tEarly),
    ]);
    mocks.queryRaw.mockResolvedValueOnce([
      { toolId: TOOL_B, outcome: 'failed', errorKind: 'timeout', statusCode: 504 },
    ]);

    const resultB = await aggregateToolMetrics(USER_ID, [TOOL_B]);
    expect(resultB.get(TOOL_B)).toEqual({
      totalCalls: 3,
      settledCalls: 3,
      pendingCount: 0,
      skippedCount: 0,
      // 1/3 保留 1 位小数 = 33.3；均耗 = 201/3 = 67
      successRate: 33.3,
      avgDurationMs: 67,
      lastCalledAt: tLate.toISOString(),
      lastSuccessAt: tMid.toISOString(),
      lastFailureAt: tLate.toISOString(),
      lastErrorSummary: '连接超时',
    });
  });

  it('已恢复（失败早于成功）保留 lastErrorSummary 原值并核验 DISTINCT ON 过滤条件', async () => {
    const tFail = new Date('2026-12-25T07:00:00.000Z');
    const tSuccess = new Date('2026-12-25T09:00:00.000Z');
    mocks.groupBy.mockResolvedValue([
      makeGroupRow(TOOL_A, 'failed', 1, 100, tFail),
      makeGroupRow(TOOL_A, 'success', 2, 200, tSuccess),
    ]);
    mocks.queryRaw.mockResolvedValue([
      { toolId: TOOL_A, outcome: 'blocked', errorKind: 'blocked', statusCode: null },
    ]);

    const result = await aggregateToolMetrics(USER_ID, [TOOL_A]);
    const stats = result.get(TOOL_A);

    expect(stats?.lastFailureAt).toBe(tFail.toISOString());
    expect(stats?.lastSuccessAt).toBe(tSuccess.toISOString());
    expect(stats?.lastErrorSummary).toBe('安全策略拦截');

    // 验证 DISTINCT ON 模板 SQL 与参数包含全部过滤条件
    const callArgs = mocks.queryRaw.mock.calls[0] ?? [];
    const sqlTemplate = Array.isArray(callArgs[0]) ? callArgs[0].join(' ') : String(callArgs[0]);
    expect(sqlTemplate).toContain(`"outcome" <> 'success'`);
    expect(sqlTemplate.match(/"outcome"\s*<>/g)?.length).toBe(3);
    expect(callArgs).toContain('pending_approval');
    expect(callArgs).toContain('skipped');
    expect(callArgs).toContain(USER_ID);
  });

  it('groupBy 中 createdAt 为 null 时安全跳过时间更新且保留已有非空时间', async () => {
    mocks.groupBy.mockResolvedValue([
      makeGroupRow(TOOL_A, 'success', 1, 50, null),
      makeGroupRow(TOOL_A, 'failed', 1, 50, null),
    ]);

    const result = await aggregateToolMetrics(USER_ID, [TOOL_A]);

    expect(result.get(TOOL_A)?.settledCalls).toBe(2);
    expect(result.get(TOOL_A)?.lastCalledAt).toBeNull();
    expect(result.get(TOOL_A)?.lastSuccessAt).toBeNull();
    expect(result.get(TOOL_A)?.lastFailureAt).toBeNull();

    const tValid = new Date('2026-12-25T10:30:00.000Z');
    mocks.groupBy.mockResolvedValueOnce([
      makeGroupRow(TOOL_B, 'success', 1, 40, tValid),
      makeGroupRow(TOOL_B, 'success', 1, 20, null),
      makeGroupRow(TOOL_B, 'failed', 1, 30, tValid),
      makeGroupRow(TOOL_B, 'blocked', 1, 10, null),
    ]);

    const resultB = await aggregateToolMetrics(USER_ID, [TOOL_B]);
    expect(resultB.get(TOOL_B)?.lastSuccessAt).toBe(tValid.toISOString());
    expect(resultB.get(TOOL_B)?.lastFailureAt).toBe(tValid.toISOString());
    expect(resultB.get(TOOL_B)?.lastCalledAt).toBe(tValid.toISOString());
  });

  it('aggregateSingleToolMetrics 在空态与有记录态均准确返回单工具统计', async () => {
    const emptyStats = await aggregateSingleToolMetrics(USER_ID, TOOL_A);
    expect(emptyStats.totalCalls).toBe(0);
    expect(emptyStats.settledCalls).toBe(0);
    expect(emptyStats.successRate).toBeNull();

    const t = new Date('2026-12-25T11:00:00.000Z');
    mocks.groupBy.mockResolvedValueOnce([
      makeGroupRow(TOOL_A, 'success', 2, 100, t),
      makeGroupRow(TOOL_A, 'failed', 1, 200, t),
    ]);
    mocks.queryRaw.mockResolvedValueOnce([
      { toolId: TOOL_A, outcome: 'failed', errorKind: 'http_error', statusCode: 502 },
    ]);

    const stats = await aggregateSingleToolMetrics(USER_ID, TOOL_A);
    expect(stats).toEqual({
      totalCalls: 3,
      settledCalls: 3,
      pendingCount: 0,
      skippedCount: 0,
      successRate: 66.7,
      avgDurationMs: 100,
      lastCalledAt: t.toISOString(),
      lastSuccessAt: t.toISOString(),
      lastFailureAt: t.toISOString(),
      lastErrorSummary: 'HTTP 502 错误',
    });
  });
});
