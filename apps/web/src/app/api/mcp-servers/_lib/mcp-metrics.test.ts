import { describe, expect, it, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  snapshotFindMany: vi.fn(),
  policyFindMany: vi.fn(),
  auditFindMany: vi.fn(),
}));

vi.mock('@repo/db', () => ({
  prisma: {
    mcpToolSnapshot: { findMany: mocks.snapshotFindMany },
    mcpToolPolicy: { findMany: mocks.policyFindMany },
    mcpAuditRecord: { findMany: mocks.auditFindMany },
  },
}));

import {
  aggregateSingleMcpServerStats,
  deriveMcpServerHealth,
  enrichMcpServersWithMetrics,
  formatMcpErrorKind,
  hasActiveMcpFailure,
} from './mcp-metrics';

describe('MCP 服务器健康态聚合与指标计算（mcp-metrics）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.snapshotFindMany.mockResolvedValue([]);
    mocks.policyFindMany.mockResolvedValue([]);
    mocks.auditFindMany.mockResolvedValue([]);
  });

  it('formatMcpErrorKind 正确映射常见错误类别与兜底文案', () => {
    expect(formatMcpErrorKind('outbound_blocked')).toContain('安全策略');
    expect(formatMcpErrorKind('response_too_large')).toContain('200KB');
    expect(formatMcpErrorKind('timeout_or_aborted')).toContain('超时');
    expect(formatMcpErrorKind('auth_decrypt_failed')).toContain('解密');
    expect(formatMcpErrorKind('discovery_failed')).toContain('发现失败');
    expect(formatMcpErrorKind('refresh_failed')).toContain('刷新失败');
    expect(formatMcpErrorKind('call_failed')).toContain('调用失败');
    expect(formatMcpErrorKind('weird_err')).toContain('weird_err');
    expect(formatMcpErrorKind(null)).toContain('调用失败');
  });

  it('deriveMcpServerHealth 与 hasActiveMcpFailure 覆盖全部健康态与恢复边界', () => {
    expect(
      deriveMcpServerHealth({
        discoveryStatus: 'failed',
        discoveryError: '握手失败',
        lastSuccessAt: '2026-12-25T10:00:00.000Z',
        lastFailureAt: null,
        lastErrorKind: null,
      })
    ).toEqual({ healthStatus: 'unhealthy', healthError: '握手失败' });

    expect(
      deriveMcpServerHealth({
        discoveryStatus: 'failed',
        discoveryError: null,
        lastSuccessAt: null,
        lastFailureAt: null,
        lastErrorKind: null,
      })
    ).toEqual({ healthStatus: 'unhealthy', healthError: '最近一次工具发现失败' });

    expect(
      deriveMcpServerHealth({
        discoveryStatus: 'never',
        discoveryError: null,
        lastSuccessAt: null,
        lastFailureAt: null,
        lastErrorKind: null,
      })
    ).toEqual({ healthStatus: 'unknown', healthError: null });

    // 发现成功但最近调用失败晚于最近成功 → unhealthy
    expect(
      deriveMcpServerHealth({
        discoveryStatus: 'succeeded',
        discoveryError: null,
        lastSuccessAt: '2026-12-25T09:00:00.000Z',
        lastFailureAt: '2026-12-25T10:00:00.000Z',
        lastErrorKind: 'timeout_or_aborted',
      })
    ).toEqual({ healthStatus: 'unhealthy', healthError: '请求超时或被中止' });

    // 发现成功且从未成功但有失败 → unhealthy
    expect(
      hasActiveMcpFailure({
        lastSuccessAt: null,
        lastFailureAt: '2026-12-25T10:00:00.000Z',
      })
    ).toBe(true);

    // 已恢复：失败时间 <= 成功时间 → healthy
    expect(
      deriveMcpServerHealth({
        discoveryStatus: 'succeeded',
        discoveryError: null,
        lastSuccessAt: '2026-12-25T10:00:00.000Z',
        lastFailureAt: '2026-12-25T10:00:00.000Z',
        lastErrorKind: 'call_failed',
      })
    ).toEqual({ healthStatus: 'healthy', healthError: null });

    expect(hasActiveMcpFailure({ lastSuccessAt: null, lastFailureAt: null })).toBe(false);
  });

  it('enrichMcpServersWithMetrics 仅统计当前快照中受支持且已启用工具，并聚合健康态', async () => {
    const server = {
      id: 'srv-1',
      userId: 'u1',
      name: '测试 MCP',
      url: 'https://mcp.example.com/mcp',
      authHeaderName: 'Authorization',
      authHeaderValueEnc: 'enc-value',
      isActive: true,
      discoveryStatus: 'succeeded',
      discoveryError: null,
      snapshotVersion: 2,
      configFingerprint: 'fp-2',
      createdAt: new Date('2026-12-25T08:00:00.000Z'),
      updatedAt: new Date('2026-12-25T08:00:00.000Z'),
    };
    mocks.snapshotFindMany.mockResolvedValueOnce([
      {
        serverId: 'srv-1',
        version: 2,
        tools: [
          {
            toolName: 'read_doc',
            description: '读文档',
            inputSchema: { type: 'object', properties: {} },
            annotations: { readOnlyHint: true },
            modelToolName: 'mcp_srv1_read_doc',
          },
          {
            toolName: 'bad_tool',
            description: '含远程引用不受支持',
            inputSchema: { type: 'object', $ref: 'https://evil.example.com/s.json' },
            annotations: null,
            modelToolName: 'mcp_srv1_bad_tool',
          },
          {
            toolName: 'write_doc',
            description: '写文档',
            inputSchema: { type: 'object', properties: {} },
            annotations: null,
            modelToolName: 'mcp_srv1_write_doc',
          },
        ],
      },
    ]);
    mocks.policyFindMany.mockResolvedValueOnce([
      { serverId: 'srv-1', toolName: 'read_doc', enabled: true },
      { serverId: 'srv-1', toolName: 'bad_tool', enabled: true },
      { serverId: 'srv-1', toolName: 'removed_tool', enabled: true },
    ]);
    mocks.auditFindMany.mockResolvedValueOnce([
      {
        serverId: 'srv-1',
        outcome: 'failed',
        durationMs: 200,
        errorKind: 'timeout_or_aborted',
        createdAt: new Date('2026-12-25T10:00:00.000Z'),
      },
      {
        serverId: 'srv-1',
        outcome: 'success',
        durationMs: 100,
        errorKind: null,
        createdAt: new Date('2026-12-25T09:00:00.000Z'),
      },
      {
        serverId: 'srv-1',
        outcome: 'pending_approval',
        durationMs: 0,
        errorKind: null,
        createdAt: new Date('2026-12-25T10:05:00.000Z'),
      },
      {
        serverId: 'srv-1',
        outcome: 'skipped',
        durationMs: 0,
        errorKind: null,
        createdAt: new Date('2026-12-25T10:06:00.000Z'),
      },
    ]);

    const result = await enrichMcpServersWithMetrics('u1', [server]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: 'srv-1',
      hasAuthHeaderValue: true,
      enabledToolCount: 1,
      totalToolCount: 3,
      healthStatus: 'unhealthy',
      healthError: '请求超时或被中止',
      settledCalls: 2,
      failedCalls: 1,
    });
    expect(mocks.auditFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: 'u1',
          serverId: 'srv-1',
          createdAt: { gte: expect.any(Date) },
        }),
        take: 200,
      })
    );

    // 多台服务器按单台 serverId 独立隔离 take: 200，防止高频服务挤掉低频失败服务导致误判 healthy
    mocks.auditFindMany.mockClear();
    const busyServer = { ...server, id: 'srv-busy', name: '高频服务' };
    const quietServer = { ...server, id: 'srv-quiet', name: '低频故障服务' };
    mocks.auditFindMany.mockImplementation(async ({ where }: { where: { serverId: string } }) => {
      if (where.serverId === 'srv-quiet') {
        return [
          {
            outcome: 'failed',
            durationMs: 300,
            errorKind: 'timeout_or_aborted',
            createdAt: new Date('2026-12-25T10:00:00.000Z'),
          },
        ];
      }
      return Array.from({ length: 200 }, (_, idx) => ({
        outcome: 'success',
        durationMs: 10,
        errorKind: null,
        createdAt: new Date(Date.parse('2026-12-25T10:00:00.000Z') + idx * 1000),
      }));
    });
    const multiResult = await enrichMcpServersWithMetrics('u1', [busyServer, quietServer]);
    expect(mocks.auditFindMany).toHaveBeenCalledTimes(2);
    expect(mocks.auditFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ serverId: 'srv-busy', createdAt: { gte: expect.any(Date) } }),
        take: 200,
      })
    );
    expect(mocks.auditFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ serverId: 'srv-quiet', createdAt: { gte: expect.any(Date) } }),
        take: 200,
      })
    );
    expect(multiResult[0]).toMatchObject({ id: 'srv-busy', healthStatus: 'healthy', settledCalls: 200 });
    expect(multiResult[1]).toMatchObject({
      id: 'srv-quiet',
      healthStatus: 'unhealthy',
      healthError: '请求超时或被中止',
      settledCalls: 1,
    });

    expect(await enrichMcpServersWithMetrics('u1', [])).toEqual([]);
  });

  it('aggregateSingleMcpServerStats 排除 pending_approval 与 skipped，blocked 计入失败口径', async () => {
    mocks.auditFindMany.mockResolvedValueOnce([
      { outcome: 'success', durationMs: 100, errorKind: null, createdAt: '2026-12-25T09:00:00.000Z' },
      { outcome: 'blocked', durationMs: 20, errorKind: 'outbound_blocked', createdAt: '2026-12-25T09:30:00.000Z' },
      { outcome: 'failed', durationMs: 180, errorKind: 'call_failed', createdAt: '2026-12-25T10:00:00.000Z' },
      { outcome: 'pending_approval', durationMs: 0, errorKind: null, createdAt: '2026-12-25T10:05:00.000Z' },
      { outcome: 'skipped', durationMs: 0, errorKind: null, createdAt: '2026-12-25T10:06:00.000Z' },
    ]);

    const stats = await aggregateSingleMcpServerStats('u1', 'srv-1');
    expect(stats).toEqual({
      totalCalls: 5,
      settledCalls: 3,
      successCount: 1,
      failedCount: 1,
      blockedCount: 1,
      pendingCount: 1,
      skippedCount: 1,
      successRate: 33.3,
      avgDurationMs: 100,
      lastCalledAt: '2026-12-25T10:06:00.000Z',
      lastSuccessAt: '2026-12-25T09:00:00.000Z',
      lastFailureAt: '2026-12-25T10:00:00.000Z',
      lastErrorKind: 'call_failed',
      lastErrorSummary: '最近一次工具调用失败',
    });
    expect(mocks.auditFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: 'u1',
          serverId: 'srv-1',
          createdAt: { gte: expect.any(Date) },
        }),
        take: 1000,
      })
    );
  });
});
