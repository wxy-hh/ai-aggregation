/**
 * ToolLogsDrawer 调用记录抽屉组件测试（工单 03 / spec §4.4）
 *
 * 验证目标：
 * 1. 抽屉容器必须带有 [data-testid="tool-logs-drawer"]
 * 2. 展示健康概览（调用总数、成功率、平均耗时、最近错误摘要）
 * 3. 倒序展示单次审计明细（方法、状态码徽标、耗时、结果）
 * 4. 0 条记录时友好展示「暂无调用记录」空态
 * 5. 支持关闭抽屉操作
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ToolLogsDrawer } from './tool-logs-drawer';
import type { SanitizedAgentTool } from '@/lib/api/agent-tools';

const mockTool: SanitizedAgentTool = {
  id: 'tool_drawer_test_1',
  userId: 'user_1',
  name: '自动化流水线触发器',
  callName: 'trigger_ci',
  description: '触发外部 CI/CD 构建流水线',
  url: 'https://ci.example.com/build',
  method: 'POST',
  authHeaderName: 'X-Token',
  hasAuthHeaderValue: true,
  params: [],
  enabled: true,
  requiresApproval: true,
  createdAt: '2026-10-10T10:00:00.000Z',
  updatedAt: '2026-10-10T10:00:00.000Z',
};

const mockFetchStats = vi.fn();
const mockFetchLogs = vi.fn();

vi.mock('@/lib/api/agent-tools', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/agent-tools')>();
  return {
    ...actual,
    fetchAgentToolStats: (...args: unknown[]) => mockFetchStats(...args),
    fetchAgentToolLogs: (...args: unknown[]) => mockFetchLogs(...args),
  };
});

describe('ToolLogsDrawer 调用记录抽屉', () => {
  const onOpenChange = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('打开抽屉时具备 data-testid="tool-logs-drawer" 且展示健康概览', async () => {
    mockFetchStats.mockResolvedValueOnce({
      totalCalls: 18,
      successRate: 88.9,
      avgDurationMs: 240,
      lastCalledAt: '2026-10-10T15:30:00.000Z',
      lastErrorSummary: '连接超时',
    });
    mockFetchLogs.mockResolvedValueOnce({
      logs: [
        {
          id: 'log_1',
          method: 'POST',
          statusCode: 200,
          durationMs: 220,
          outcome: 'success',
          errorKind: null,
          createdAt: '2026-10-10T15:30:00.000Z',
        },
      ],
      total: 1,
      hasMore: false,
    });

    render(
      <ToolLogsDrawer
        open={true}
        onOpenChange={onOpenChange}
        tool={mockTool}
      />
    );

    const drawer = await screen.findByTestId('tool-logs-drawer');
    expect(drawer).toBeInTheDocument();

    // 标题与调用名
    expect(screen.getByText(/自动化流水线触发器/)).toBeInTheDocument();
    expect(screen.getByText(/wh_trigger_ci/)).toBeInTheDocument();

    // 健康概览指标
    await waitFor(() => {
      expect(screen.getByText(/18/)).toBeInTheDocument();
      expect(screen.getByText(/88.9%/)).toBeInTheDocument();
      expect(screen.getByText(/240ms/)).toBeInTheDocument();
      expect(screen.getByText(/连接超时/)).toBeInTheDocument();
    });

    // 列表项明细
    expect(screen.getByText('POST')).toBeInTheDocument();
    expect(screen.getByText('200')).toBeInTheDocument();
    expect(screen.getByText(/220ms/)).toBeInTheDocument();
  });

  it('无调用记录时友好展示「暂无调用记录」空态', async () => {
    mockFetchStats.mockResolvedValueOnce({
      totalCalls: 0,
      successRate: null,
      avgDurationMs: null,
      lastCalledAt: null,
      lastErrorSummary: null,
    });
    mockFetchLogs.mockResolvedValueOnce({
      logs: [],
      total: 0,
      hasMore: false,
    });

    render(
      <ToolLogsDrawer
        open={true}
        onOpenChange={onOpenChange}
        tool={mockTool}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('暂无调用记录')).toBeInTheDocument();
    });
  });

  it('点击关闭按钮触发 onOpenChange(false)', async () => {
    mockFetchStats.mockResolvedValueOnce({
      totalCalls: 0,
      successRate: null,
      avgDurationMs: null,
      lastCalledAt: null,
      lastErrorSummary: null,
    });
    mockFetchLogs.mockResolvedValueOnce({
      logs: [],
      total: 0,
      hasMore: false,
    });

    render(
      <ToolLogsDrawer
        open={true}
        onOpenChange={onOpenChange}
        tool={mockTool}
      />
    );

    const closeBtn = await screen.findByRole('button', { name: /关闭/i });
    fireEvent.click(closeBtn);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  describe('initialStats 铺底（ADR-0080）', () => {
    /** 自取请求悬而不决，用于观察自取返回前的首屏 */
    function pendingSelfFetch() {
      mockFetchStats.mockReturnValue(new Promise(() => {}));
      mockFetchLogs.mockReturnValue(new Promise(() => {}));
    }

    it('自取返回前先用列表快照铺底，不出现「-」空档', () => {
      pendingSelfFetch();

      render(
        <ToolLogsDrawer
          open={true}
          onOpenChange={onOpenChange}
          tool={mockTool}
          initialStats={{
            totalCalls: 12,
            successRate: 75,
            avgDurationMs: 180,
            lastCalledAt: '2026-10-10T15:30:00.000Z',
            lastErrorSummary: '连接超时',
          }}
        />
      );

      const health = screen.getByTestId('tool-logs-health');
      expect(health).toHaveTextContent('12');
      expect(screen.getByText('75%')).toBeInTheDocument();
      expect(screen.getByText('180ms')).toBeInTheDocument();
      expect(screen.getByText(/最近失败原因：连接超时/)).toBeInTheDocument();
    });

    it('自取返回后以自取的最新值为准，覆盖列表快照', async () => {
      mockFetchStats.mockResolvedValueOnce({
        totalCalls: 20,
        successRate: 90,
        avgDurationMs: 240,
        lastCalledAt: '2026-10-11T15:30:00.000Z',
        lastErrorSummary: null,
      });
      mockFetchLogs.mockResolvedValueOnce({
        logs: [],
        total: 0,
        hasMore: false,
      });

      render(
        <ToolLogsDrawer
          open={true}
          onOpenChange={onOpenChange}
          tool={mockTool}
          initialStats={{
            totalCalls: 12,
            successRate: 75,
            avgDurationMs: 180,
            lastCalledAt: '2026-10-10T15:30:00.000Z',
            lastErrorSummary: null,
          }}
        />
      );

      await waitFor(() => {
        expect(screen.getByTestId('tool-logs-health')).toHaveTextContent('20');
      });
      expect(screen.getByText('90%')).toBeInTheDocument();
    });

    it('无列表快照时首屏显示占位符「-」', () => {
      pendingSelfFetch();

      render(
        <ToolLogsDrawer
          open={true}
          onOpenChange={onOpenChange}
          tool={mockTool}
        />
      );

      expect(screen.getByTestId('tool-logs-health')).toHaveTextContent('-');
    });

    it('无最近失败原因时不渲染该提示条（不得出现空的红条）', async () => {
      mockFetchStats.mockResolvedValueOnce({
        totalCalls: 12,
        successRate: 100,
        avgDurationMs: 130,
        lastCalledAt: '2026-10-10T15:30:00.000Z',
        lastErrorSummary: null,
      });
      mockFetchLogs.mockResolvedValueOnce({ logs: [], total: 0, hasMore: false });

      render(
        <ToolLogsDrawer
          open={true}
          onOpenChange={onOpenChange}
          tool={mockTool}
        />
      );

      await waitFor(() => {
        expect(screen.getByTestId('tool-logs-health')).toHaveTextContent('12');
      });
      expect(screen.queryByText(/最近失败原因/)).not.toBeInTheDocument();
    });
  });

  describe('切换工具时的在途请求守卫', () => {
    it('上一轮自取在途时切换工具，旧响应不得落到新工具上', async () => {
      const otherTool: SanitizedAgentTool = { ...mockTool, id: 'tool_drawer_test_2', name: '另一个工具' };

      // 首轮自取延迟返回；第二轮立即返回，值为 99
      let resolveFirst: ((value: unknown) => void) | undefined;
      mockFetchStats
        .mockReturnValueOnce(
          new Promise((resolve) => {
            resolveFirst = resolve;
          })
        )
        .mockResolvedValueOnce({
          totalCalls: 99,
          successRate: null,
          avgDurationMs: null,
          lastCalledAt: null,
          lastErrorSummary: null,
        });
      mockFetchLogs.mockResolvedValue({ logs: [], total: 0, hasMore: false });

      const { rerender } = render(
        <ToolLogsDrawer
          open={true}
          onOpenChange={onOpenChange}
          tool={mockTool}
        />
      );

      // 切换到另一个工具：触发第二轮自取
      rerender(
        <ToolLogsDrawer
          open={true}
          onOpenChange={onOpenChange}
          tool={otherTool}
        />
      );

      // 第二轮（当前工具）的结果先落地
      await waitFor(() => {
        expect(screen.getByTestId('tool-logs-health')).toHaveTextContent('99');
      });

      // 首轮（旧工具）的响应此刻才回来 —— 必须被丢弃，不得覆盖当前工具的数值
      resolveFirst?.({
        totalCalls: 11,
        successRate: null,
        avgDurationMs: null,
        lastCalledAt: null,
        lastErrorSummary: null,
      });

      await waitFor(() => {
        expect(screen.getByTestId('tool-logs-health')).toHaveTextContent('99');
      });
      expect(screen.getByTestId('tool-logs-health')).not.toHaveTextContent('11');
    });

    it('自取失败时展示错误文案，不静默吞错', async () => {
      mockFetchStats.mockRejectedValueOnce(new Error('获取统计失败'));
      mockFetchLogs.mockRejectedValueOnce(new Error('获取记录失败'));

      render(
        <ToolLogsDrawer
          open={true}
          onOpenChange={onOpenChange}
          tool={mockTool}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('获取统计失败')).toBeInTheDocument();
      });
    });

    it('被取代的旧请求失败时，不得把错误写到当前工具上', async () => {
      const otherTool: SanitizedAgentTool = { ...mockTool, id: 'tool_drawer_test_2', name: '另一个工具' };

      // 首轮自取以失败告终（延迟）；第二轮正常返回
      let rejectFirst: ((reason: unknown) => void) | undefined;
      mockFetchStats
        .mockReturnValueOnce(
          new Promise((_resolve, reject) => {
            rejectFirst = reject;
          })
        )
        .mockResolvedValueOnce({
          totalCalls: 99,
          successRate: null,
          avgDurationMs: null,
          lastCalledAt: null,
          lastErrorSummary: null,
        });
      mockFetchLogs.mockResolvedValue({ logs: [], total: 0, hasMore: false });

      const { rerender } = render(
        <ToolLogsDrawer
          open={true}
          onOpenChange={onOpenChange}
          tool={mockTool}
        />
      );

      rerender(
        <ToolLogsDrawer
          open={true}
          onOpenChange={onOpenChange}
          tool={otherTool}
        />
      );

      await waitFor(() => {
        expect(screen.getByTestId('tool-logs-health')).toHaveTextContent('99');
      });

      // 首轮（旧工具）此刻失败 —— 错误不得落到当前工具上
      rejectFirst?.(new Error('旧工具的统计请求失败'));

      await waitFor(() => {
        expect(screen.getByTestId('tool-logs-health')).toHaveTextContent('99');
      });
      expect(screen.queryByText('旧工具的统计请求失败')).not.toBeInTheDocument();
    });
  });

  it('准确渲染 business_error / keyword_missing / template_error 中文错误明细', async () => {
    mockFetchStats.mockResolvedValueOnce({
      totalCalls: 3,
      successRate: 0,
      avgDurationMs: 20,
      lastCalledAt: '2026-10-10T15:30:00.000Z',
      lastErrorSummary: '上游业务报错',
    });
    mockFetchLogs.mockResolvedValueOnce({
      logs: [
        {
          id: 'log_biz',
          method: 'POST',
          statusCode: 200,
          durationMs: 30,
          outcome: 'failed',
          errorKind: 'business_error',
          createdAt: '2026-10-10T15:30:00.000Z',
        },
        {
          id: 'log_kw',
          method: 'POST',
          statusCode: null,
          durationMs: 2,
          outcome: 'failed',
          errorKind: 'keyword_missing',
          createdAt: '2026-10-10T15:29:00.000Z',
        },
        {
          id: 'log_tpl',
          method: 'POST',
          statusCode: null,
          durationMs: 1,
          outcome: 'failed',
          errorKind: 'template_error',
          createdAt: '2026-10-10T15:28:00.000Z',
        },
      ],
      total: 3,
      hasMore: false,
    });

    render(<ToolLogsDrawer open={true} onOpenChange={onOpenChange} tool={mockTool} />);

    await waitFor(() => {
      expect(screen.getByText(/失败（上游业务报错）/)).toBeInTheDocument();
      expect(screen.getByText(/失败（未包含必填关键词）/)).toBeInTheDocument();
      expect(screen.getByText(/失败（请求体模板渲染失败）/)).toBeInTheDocument();
    });
  });
});
