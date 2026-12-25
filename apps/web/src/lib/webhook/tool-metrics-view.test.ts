/**
 * 工具观测指标与探测分级纯函数视图测试（T2 / ADR-0100 决策 2）
 */

import { describe, expect, it } from 'vitest';
import type { AgentToolStats } from '@/schemas/agent-tool.schema';
import {
  hasActiveToolFailure,
  resolveProbeLevel,
  resolveToolMetricCounts,
} from './tool-metrics-view';

function makeStats(overrides: Partial<AgentToolStats> = {}): AgentToolStats {
  return {
    totalCalls: 5,
    successRate: 80,
    avgDurationMs: 120,
    lastCalledAt: '2026-12-25T08:00:00.000Z',
    lastErrorSummary: 'HTTP 500 错误',
    ...overrides,
  };
}

describe('hasActiveToolFailure', () => {
  it('最近失败晚于最近成功时判定为当前故障', () => {
    expect(
      hasActiveToolFailure(
        makeStats({
          lastSuccessAt: '2026-12-25T07:00:00.000Z',
          lastFailureAt: '2026-12-25T08:00:00.000Z',
        })
      )
    ).toBe(true);
  });

  it('最近失败早于或等于最近成功时判定为已恢复（不亮红警）', () => {
    expect(
      hasActiveToolFailure(
        makeStats({
          lastSuccessAt: '2026-12-25T09:00:00.000Z',
          lastFailureAt: '2026-12-25T08:00:00.000Z',
        })
      )
    ).toBe(false);

    expect(
      hasActiveToolFailure(
        makeStats({
          lastSuccessAt: '2026-12-25T08:00:00.000Z',
          lastFailureAt: '2026-12-25T08:00:00.000Z',
        })
      )
    ).toBe(false);
  });

  it('仅有失败无成功记录且有摘要时判定为当前故障', () => {
    expect(
      hasActiveToolFailure(
        makeStats({
          lastSuccessAt: null,
          lastFailureAt: '2026-12-25T08:00:00.000Z',
        })
      )
    ).toBe(true);
  });

  it('无失败时间或无失败摘要时不亮红警', () => {
    expect(
      hasActiveToolFailure(
        makeStats({
          lastSuccessAt: null,
          lastFailureAt: null,
        })
      )
    ).toBe(false);

    expect(
      hasActiveToolFailure(
        makeStats({
          lastSuccessAt: '2026-12-25T07:00:00.000Z',
          lastFailureAt: '2026-12-25T08:00:00.000Z',
          lastErrorSummary: null,
        })
      )
    ).toBe(false);
  });

  it('历史快照未提供时间戳字段时向后兼容回退到 lastErrorSummary，仅单侧提供时间戳时不误判故障', () => {
    expect(hasActiveToolFailure(makeStats({ lastErrorSummary: '连接超时' }))).toBe(true);
    expect(hasActiveToolFailure(makeStats({ lastErrorSummary: null }))).toBe(false);
    expect(
      hasActiveToolFailure(
        makeStats({
          lastSuccessAt: '2026-12-25T08:00:00.000Z',
          lastFailureAt: undefined,
          lastErrorSummary: '历史错误',
        })
      )
    ).toBe(false);
    expect(
      hasActiveToolFailure(
        makeStats({
          lastSuccessAt: undefined,
          lastFailureAt: '2026-12-25T08:00:00.000Z',
          lastErrorSummary: '当前错误',
        })
      )
    ).toBe(true);
  });
});

describe('resolveToolMetricCounts', () => {
  it('优先读取显式拆解计数（含显式零值不被 totalCalls 覆盖）', () => {
    expect(
      resolveToolMetricCounts(
        makeStats({ totalCalls: 10, settledCalls: 6, pendingCount: 3, skippedCount: 1 })
      )
    ).toEqual({
      settledCalls: 6,
      pendingCount: 3,
      skippedCount: 1,
    });
    expect(
      resolveToolMetricCounts(
        makeStats({ totalCalls: 5, settledCalls: 0, pendingCount: 0, skippedCount: 5 })
      )
    ).toEqual({
      settledCalls: 0,
      pendingCount: 0,
      skippedCount: 5,
    });
  });

  it('历史快照缺省拆解字段时平滑回退到 totalCalls', () => {
    expect(resolveToolMetricCounts(makeStats({ totalCalls: 7 }))).toEqual({
      settledCalls: 7,
      pendingCount: 0,
      skippedCount: 0,
    });
  });
});

describe('resolveProbeLevel', () => {
  it('优先透传服务端返回的显式 level', () => {
    expect(resolveProbeLevel({ reachable: true, statusCode: 200, level: 'error' })).toBe('error');
    expect(resolveProbeLevel({ reachable: true, statusCode: 405, level: 'warning' })).toBe('warning');
    expect(resolveProbeLevel({ reachable: true, statusCode: 200, level: 'ok' })).toBe('ok');
  });

  it('缺省 level 时按 reachable 与 statusCode 稳定映射三态', () => {
    expect(resolveProbeLevel({ reachable: false, reason: '超时' })).toBe('error');
    expect(resolveProbeLevel({ reachable: true, statusCode: 200 })).toBe('ok');
    expect(resolveProbeLevel({ reachable: true, statusCode: 204 })).toBe('ok');

    for (const status of [400, 401, 403, 405, 415, 422]) {
      expect(resolveProbeLevel({ reachable: true, statusCode: status })).toBe('warning');
    }

    for (const status of [404, 429, 500, 502, 503]) {
      expect(resolveProbeLevel({ reachable: true, statusCode: status })).toBe('error');
    }
  });
});
