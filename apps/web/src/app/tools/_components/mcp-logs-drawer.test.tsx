import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { McpLogsDrawer } from './mcp-logs-drawer';

const mocks = vi.hoisted(() => ({
  fetchLogs: vi.fn(),
}));

vi.mock('@/lib/api/mcp-servers', () => ({
  fetchMcpServerLogs: mocks.fetchLogs,
}));

const sampleServer = {
  id: 'srv_1',
  userId: 'user_1',
  name: '受控 MCP',
  url: 'https://mcp.example.com/mcp',
  authHeaderName: null,
  hasAuthHeaderValue: false,
  isActive: true,
  discoveryStatus: 'succeeded' as const,
  discoveryError: null,
  snapshotVersion: 1,
  createdAt: '2026-12-25T08:00:00Z',
  updatedAt: '2026-12-25T08:00:00Z',
};

describe('McpLogsDrawer MCP 日志抽屉', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('诚实渲染 5 种结果态与统计概览，并在已恢复时隐藏活跃故障红条', async () => {
    mocks.fetchLogs.mockResolvedValueOnce({
      logs: [
        {
          id: 'l1',
          serverName: '受控 MCP',
          toolName: 'read_doc',
          hostname: 'mcp.example.com',
          eventType: 'call',
          outcome: 'success',
          snapshotVersion: 1,
          statusCode: 200,
          durationMs: 80,
          responseBytes: 120,
          errorKind: null,
          createdAt: '2026-12-25T10:00:00Z',
        },
        {
          id: 'l2',
          serverName: '受控 MCP',
          toolName: 'write_doc',
          hostname: 'mcp.example.com',
          eventType: 'pending_approval',
          outcome: 'pending_approval',
          snapshotVersion: 1,
          statusCode: null,
          durationMs: 0,
          responseBytes: 0,
          errorKind: null,
          createdAt: '2026-12-25T09:50:00Z',
        },
        {
          id: 'l3',
          serverName: '受控 MCP',
          toolName: 'read_doc',
          hostname: 'mcp.example.com',
          eventType: 'call',
          outcome: 'skipped',
          snapshotVersion: 1,
          statusCode: null,
          durationMs: 0,
          responseBytes: 0,
          errorKind: null,
          createdAt: '2026-12-25T09:40:00Z',
        },
        {
          id: 'l4',
          serverName: '受控 MCP',
          toolName: 'read_doc',
          hostname: 'mcp.example.com',
          eventType: 'blocked',
          outcome: 'blocked',
          snapshotVersion: 1,
          statusCode: null,
          durationMs: 5,
          responseBytes: 0,
          errorKind: 'outbound_blocked',
          createdAt: '2026-12-25T09:30:00Z',
        },
        {
          id: 'l5',
          serverName: '受控 MCP',
          toolName: 'read_doc',
          hostname: 'mcp.example.com',
          eventType: 'call',
          outcome: 'failed',
          snapshotVersion: 1,
          statusCode: 504,
          durationMs: 15000,
          responseBytes: 0,
          errorKind: 'timeout_or_aborted',
          createdAt: '2026-12-25T09:20:00Z',
        },
      ],
      total: 6,
      hasMore: true,
      stats: {
        totalCalls: 5,
        settledCalls: 3,
        successCount: 1,
        failedCount: 1,
        blockedCount: 1,
        pendingCount: 1,
        skippedCount: 1,
        successRate: 33.3,
        avgDurationMs: 5028,
        lastCalledAt: '2026-12-25T10:00:00Z',
        lastSuccessAt: '2026-12-25T10:00:00Z',
        lastFailureAt: '2026-12-25T09:20:00Z',
        lastErrorKind: 'timeout_or_aborted',
        lastErrorSummary: '请求超时或被中止',
      },
    });

    render(<McpLogsDrawer open onOpenChange={() => {}} server={sampleServer} />);

    const refreshBtn = screen.getByRole('button', { name: '刷新日志' });
    expect(refreshBtn).toHaveClass('min-h-[44px]', 'min-w-[44px]', 'p-0');
    expect(refreshBtn.parentElement).toHaveClass('pr-10');
    expect(await screen.findByText('成功')).toBeInTheDocument();
    expect(screen.getByText('待确认（未出站）')).toBeInTheDocument();
    expect(screen.getByText('已跳过（达上限）')).toBeInTheDocument();
    expect(screen.getByText('安全拦截（出站被拦截）')).toBeInTheDocument();
    expect(screen.getByText('失败（超时或中止）')).toBeInTheDocument();
    expect(screen.getByText('另有 1 待确认')).toBeInTheDocument();
    // 已恢复：不展示活跃故障红条
    expect(screen.queryByTestId('mcp-logs-active-error')).not.toBeInTheDocument();

    // 点击加载更多发起下一页请求
    mocks.fetchLogs.mockResolvedValueOnce({
      logs: [],
      total: 6,
      hasMore: false,
      stats: {
        totalCalls: 5,
        settledCalls: 3,
        successCount: 1,
        failedCount: 1,
        blockedCount: 1,
        pendingCount: 1,
        skippedCount: 1,
        successRate: 33.3,
        avgDurationMs: 5028,
        lastCalledAt: '2026-12-25T10:00:00Z',
        lastSuccessAt: '2026-12-25T10:00:00Z',
        lastFailureAt: '2026-12-25T09:20:00Z',
        lastErrorKind: 'timeout_or_aborted',
        lastErrorSummary: '请求超时或被中止',
      },
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /加载更多/ }));
    await waitFor(() => {
      expect(mocks.fetchLogs).toHaveBeenLastCalledWith('srv_1', { limit: 20, offset: 5 });
    });

    // 点击刷新按钮触发重新拉取首屏
    mocks.fetchLogs.mockResolvedValueOnce({
      logs: [],
      total: 6,
      hasMore: false,
      stats: {
        totalCalls: 5,
        settledCalls: 3,
        successCount: 1,
        failedCount: 1,
        blockedCount: 1,
        pendingCount: 1,
        skippedCount: 1,
        successRate: 33.3,
        avgDurationMs: 5028,
        lastCalledAt: '2026-12-25T10:00:00Z',
        lastSuccessAt: '2026-12-25T10:00:00Z',
        lastFailureAt: '2026-12-25T09:20:00Z',
        lastErrorKind: 'timeout_or_aborted',
        lastErrorSummary: '请求超时或被中止',
      },
    });
    await user.click(refreshBtn);
    await waitFor(() => {
      expect(mocks.fetchLogs).toHaveBeenLastCalledWith('srv_1', { limit: 20, offset: 0 });
    });
  });

  it('当前处于活跃故障态时展示红色故障提示', async () => {
    mocks.fetchLogs.mockResolvedValueOnce({
      logs: [],
      total: 0,
      hasMore: false,
      stats: {
        totalCalls: 1,
        settledCalls: 1,
        successCount: 0,
        failedCount: 1,
        blockedCount: 0,
        pendingCount: 0,
        skippedCount: 0,
        successRate: 0,
        avgDurationMs: 120,
        lastCalledAt: '2026-12-25T10:00:00Z',
        lastSuccessAt: null,
        lastFailureAt: '2026-12-25T10:00:00Z',
        lastErrorKind: 'call_failed',
        lastErrorSummary: '最近一次工具调用失败',
      },
    });

    render(<McpLogsDrawer open onOpenChange={() => {}} server={sampleServer} />);
    expect(await screen.findByTestId('mcp-logs-active-error')).toBeInTheDocument();
    expect(screen.getByTestId('mcp-logs-active-error')).toHaveTextContent('最近一次工具调用失败');
  });

  it('活跃故障时间等于最近成功时间时视为已恢复，不展示红条', async () => {
    mocks.fetchLogs.mockResolvedValueOnce({
      logs: [],
      total: 0,
      hasMore: false,
      stats: {
        totalCalls: 2,
        settledCalls: 2,
        successCount: 1,
        failedCount: 1,
        blockedCount: 0,
        pendingCount: 0,
        skippedCount: 0,
        successRate: 50,
        avgDurationMs: 100,
        lastCalledAt: '2026-12-25T10:00:00Z',
        lastSuccessAt: '2026-12-25T10:00:00Z',
        lastFailureAt: '2026-12-25T10:00:00Z',
        lastErrorKind: 'call_failed',
        lastErrorSummary: '最近一次工具调用失败',
      },
    });
    render(<McpLogsDrawer open onOpenChange={() => {}} server={sampleServer} />);
    await waitFor(() => {
      expect(screen.getByText('50%')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('mcp-logs-active-error')).not.toBeInTheDocument();
  });

  it('无失败记录时不展示活跃故障红条', async () => {
    mocks.fetchLogs.mockResolvedValueOnce({
      logs: [],
      total: 0,
      hasMore: false,
      stats: {
        totalCalls: 1,
        settledCalls: 1,
        successCount: 1,
        failedCount: 0,
        blockedCount: 0,
        pendingCount: 0,
        skippedCount: 0,
        successRate: 100,
        avgDurationMs: 50,
        lastCalledAt: '2026-12-25T10:00:00Z',
        lastSuccessAt: '2026-12-25T10:00:00Z',
        lastFailureAt: null,
        lastErrorKind: null,
        lastErrorSummary: '历史旧错误',
      },
    });
    render(<McpLogsDrawer open onOpenChange={() => {}} server={sampleServer} />);
    await waitFor(() => {
      expect(screen.getByText('100%')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('mcp-logs-active-error')).not.toBeInTheDocument();
  });

  it('首次加载与加载更多展示加载态', async () => {
    let resolveFirst!: (val: unknown) => void;
    let resolveMore!: (val: unknown) => void;
    const baseStats = {
      totalCalls: 2,
      settledCalls: 2,
      successCount: 2,
      failedCount: 0,
      blockedCount: 0,
      pendingCount: 0,
      skippedCount: 0,
      successRate: 100,
      avgDurationMs: 60,
      lastCalledAt: '2026-12-25T10:00:00Z',
      lastSuccessAt: '2026-12-25T10:00:00Z',
      lastFailureAt: null,
      lastErrorKind: null,
      lastErrorSummary: null,
    };

    mocks.fetchLogs
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveMore = resolve;
          })
      );

    render(<McpLogsDrawer open onOpenChange={() => {}} server={sampleServer} />);
    expect(screen.getByText('正在加载日志…')).toBeInTheDocument();

    resolveFirst({
      logs: [
        {
          id: 'l-first',
          serverName: '受控 MCP',
          toolName: 'read_doc',
          hostname: 'mcp.example.com',
          eventType: 'call',
          outcome: 'success',
          snapshotVersion: 1,
          statusCode: 200,
          durationMs: 60,
          responseBytes: 120,
          errorKind: null,
          createdAt: '2026-12-25T10:00:00Z',
        },
      ],
      total: 2,
      hasMore: true,
      stats: baseStats,
    });

    const moreBtn = await screen.findByRole('button', { name: /加载更多/ });
    const user = userEvent.setup();
    await user.click(moreBtn);
    expect(screen.getByRole('button', { name: '正在加载更多…' })).toBeDisabled();

    resolveMore({ logs: [], total: 2, hasMore: false, stats: baseStats });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: '正在加载更多…' })).not.toBeInTheDocument();
    });
  });

  it('请求失败时展示中文错误提示', async () => {
    mocks.fetchLogs.mockRejectedValueOnce(new Error('日志服务暂不可用'));
    render(<McpLogsDrawer open onOpenChange={() => {}} server={sampleServer} />);
    expect(await screen.findByText('日志服务暂不可用')).toBeInTheDocument();
  });
});
