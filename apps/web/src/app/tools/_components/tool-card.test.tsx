/**
 * ToolCard 单元与交互测试（工单 03 · ADR-0080）
 *
 * 验证目标：
 * 1. 0 次调用时展示「暂无调用数据」空态占位
 * 2. 有调用时展示紧凑指标徽标（总调次、成功率、平均耗时）
 * 3. 有失败时展示最近失败原因中文标签
 * 4. 指标不可得时展示「指标暂不可用」，且不冒充「暂无调用数据」
 * 5. 提供「调用记录」按钮并能响应点击事件
 *
 * 实现说明（ADR-0080）：卡片不再自行发起 stats 请求 —— 指标随列表一次下发，
 * 因此用例改为**以 props 驱动渲染**（initialStats），并断言卡片**不发任何网络请求**。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ToolCard } from './tool-card';
import type { SanitizedAgentTool, AgentToolStats } from '@/lib/api/agent-tools';

const mockTool: SanitizedAgentTool = {
  id: 'tool_card_test_1',
  userId: 'user_1',
  name: '高德天气查询',
  callName: 'gaode_weather',
  description: '查询城市的实时天气',
  url: 'https://api.example.com/weather',
  method: 'POST',
  authHeaderName: null,
  hasAuthHeaderValue: false,
  params: [],
  enabled: true,
  requiresApproval: true,
  createdAt: '2026-10-10T10:00:00.000Z',
  updatedAt: '2026-10-10T10:00:00.000Z',
};

/** 捕获组件渲染期间发出的所有网络请求（卡片不应自行取数） */
const fetchSpy = vi.spyOn(global, 'fetch');

describe('ToolCard 观测回流指标展示', () => {
  const onEdit = vi.fn();
  const onDelete = vi.fn();
  const onToggleEnabled = vi.fn().mockResolvedValue(undefined);
  const onViewLogs = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    fetchSpy.mockReset();
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify({ success: true, data: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
  });

  it('未调用的工具（0次调用）展示「暂无调用数据」空态', () => {
    render(
      <ToolCard
        tool={mockTool}
        initialStats={
          {
            totalCalls: 0,
            successRate: null,
            avgDurationMs: null,
            lastCalledAt: null,
            lastErrorSummary: null,
          } satisfies AgentToolStats
        }
        onEdit={onEdit}
        onDelete={onDelete}
        onToggleEnabled={onToggleEnabled}
        onViewLogs={onViewLogs}
      />
    );

    expect(screen.getByText(/暂无调用数据/)).toBeInTheDocument();
    expect(screen.queryByText(/指标暂不可用/)).not.toBeInTheDocument();
  });

  it('已调用的工具展示拆解后的已执行次数、成功率与平均耗时徽标', () => {
    render(
      <ToolCard
        tool={mockTool}
        initialStats={
          {
            totalCalls: 45,
            settledCalls: 42,
            pendingCount: 3,
            skippedCount: 0,
            successRate: 95.2,
            avgDurationMs: 168,
            lastCalledAt: '2026-10-10T12:00:00.000Z',
            lastSuccessAt: '2026-10-10T12:00:00.000Z',
            lastFailureAt: null,
            lastErrorSummary: null,
          } satisfies AgentToolStats
        }
        onEdit={onEdit}
        onDelete={onDelete}
        onToggleEnabled={onToggleEnabled}
        onViewLogs={onViewLogs}
      />
    );

    expect(screen.getByTestId('tool-metrics-badge')).toHaveTextContent('已执行 42 次');
    expect(screen.getByTestId('tool-metrics-badge')).toHaveTextContent('另有 3 次待确认');
    expect(screen.getByTestId('tool-metrics-badge')).not.toHaveTextContent('已跳过');
    expect(screen.getByText(/95.2%/)).toBeInTheDocument();
    expect(screen.getByText(/168ms/)).toBeInTheDocument();
  });

  it('已存在已执行记录且同时有 skipped（无 pending）时仅显示已执行次数，不额外提示跳过', () => {
    render(
      <ToolCard
        tool={mockTool}
        initialStats={
          {
            totalCalls: 5,
            settledCalls: 2,
            pendingCount: 0,
            skippedCount: 3,
            successRate: 100,
            avgDurationMs: 110,
            lastCalledAt: '2026-10-10T12:00:00.000Z',
            lastSuccessAt: '2026-10-10T12:00:00.000Z',
            lastFailureAt: null,
            lastErrorSummary: null,
          } satisfies AgentToolStats
        }
        onEdit={onEdit}
        onDelete={onDelete}
        onToggleEnabled={onToggleEnabled}
        onViewLogs={onViewLogs}
      />
    );

    expect(screen.getByTestId('tool-metrics-badge')).toHaveTextContent('已执行 2 次');
    expect(screen.getByTestId('tool-metrics-badge')).not.toHaveTextContent('已跳过');
    expect(screen.getByTestId('tool-metrics-badge')).not.toHaveTextContent('待确认');
  });

  it('仅有 skipped 记录时诚实展示已执行 0 次并提示跳过数，不亮红警', () => {
    render(
      <ToolCard
        tool={mockTool}
        initialStats={
          {
            totalCalls: 2,
            settledCalls: 0,
            pendingCount: 0,
            skippedCount: 2,
            successRate: null,
            avgDurationMs: null,
            lastCalledAt: '2026-10-10T12:00:00.000Z',
            lastSuccessAt: null,
            lastFailureAt: null,
            lastErrorSummary: null,
          } satisfies AgentToolStats
        }
        onEdit={onEdit}
        onDelete={onDelete}
        onToggleEnabled={onToggleEnabled}
        onViewLogs={onViewLogs}
      />
    );

    expect(screen.getByTestId('tool-metrics-badge')).toHaveTextContent('已执行 0 次');
    expect(screen.getByTestId('tool-metrics-badge')).toHaveTextContent('另有 2 次已跳过');
    expect(screen.queryByText(/最近失败/)).not.toBeInTheDocument();
  });

  it('存在当前未恢复故障时展示最近失败中文原因，已恢复时彻底隐藏红警', () => {
    const { rerender } = render(
      <ToolCard
        tool={mockTool}
        initialStats={
          {
            totalCalls: 10,
            settledCalls: 10,
            pendingCount: 0,
            skippedCount: 0,
            successRate: 80,
            avgDurationMs: 210,
            lastCalledAt: '2026-10-10T12:00:00.000Z',
            lastSuccessAt: '2026-10-10T11:00:00.000Z',
            lastFailureAt: '2026-10-10T12:00:00.000Z',
            lastErrorSummary: '连接超时',
          } satisfies AgentToolStats
        }
        onEdit={onEdit}
        onDelete={onDelete}
        onToggleEnabled={onToggleEnabled}
        onViewLogs={onViewLogs}
      />
    );

    expect(screen.getByText(/最近失败：连接超时/)).toBeInTheDocument();
    expect(screen.getByTestId('tool-metrics-badge')).not.toHaveTextContent('已跳过');

    // 后续调用成功 → lastFailureAt < lastSuccessAt → 红警隐藏
    rerender(
      <ToolCard
        tool={mockTool}
        initialStats={
          {
            totalCalls: 11,
            settledCalls: 11,
            pendingCount: 0,
            skippedCount: 0,
            successRate: 81.8,
            avgDurationMs: 195,
            lastCalledAt: '2026-10-10T13:00:00.000Z',
            lastSuccessAt: '2026-10-10T13:00:00.000Z',
            lastFailureAt: '2026-10-10T12:00:00.000Z',
            lastErrorSummary: '连接超时',
          } satisfies AgentToolStats
        }
        onEdit={onEdit}
        onDelete={onDelete}
        onToggleEnabled={onToggleEnabled}
        onViewLogs={onViewLogs}
      />
    );

    expect(screen.queryByText(/最近失败/)).not.toBeInTheDocument();
  });

  it('握手测试三态分级：ok 绿标、warning 琥珀标附「去试运行」、error 红标不报绿字', async () => {
    const onDryRun = vi.fn();
    render(
      <ToolCard
        tool={mockTool}
        initialStats={{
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
        }}
        onEdit={onEdit}
        onDelete={onDelete}
        onToggleEnabled={onToggleEnabled}
        onViewLogs={onViewLogs}
        onDryRun={onDryRun}
      />
    );

    const testBtn = screen.getByRole('button', { name: '测试连接' });

    // 1. 405 warning 态 -> 琥珀色提示 + 去试运行按钮
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            reachable: true,
            statusCode: 405,
            durationMs: 32,
            level: 'warning',
            message: '地址可达（HTTP 405），建议改用带参试运行验证',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    fireEvent.click(testBtn);
    const dryRunBtn = await screen.findByRole('button', { name: '去试运行' });
    expect(screen.queryByText(/连通成功/)).not.toBeInTheDocument();
    expect(screen.getByTestId('tool-probe-result')).toHaveAttribute('data-level', 'warning');
    expect(screen.getByTestId('tool-probe-result')).toHaveClass('bg-amber-50');
    fireEvent.click(dryRunBtn);
    expect(onDryRun).toHaveBeenCalledWith(mockTool);

    // 2. 200 业务错误 error 态 -> 红色提示，绝不显示连通成功
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            reachable: true,
            statusCode: 200,
            durationMs: 28,
            level: 'error',
            message: '钉钉机器人 AccessToken 无效或已失效，请检查 Webhook 地址',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    fireEvent.click(testBtn);
    expect(await screen.findByText(/AccessToken 无效/)).toBeInTheDocument();
    expect(screen.queryByText(/连通成功/)).not.toBeInTheDocument();
    expect(screen.getByTestId('tool-probe-result')).toHaveAttribute('data-level', 'error');
    expect(screen.getByTestId('tool-probe-result')).toHaveClass('bg-rose-50');

    // 3. 200 正常 ok 态 -> 绿色提示
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            reachable: true,
            statusCode: 200,
            durationMs: 18,
            level: 'ok',
            message: '地址可达且响应正常',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    fireEvent.click(testBtn);
    expect(await screen.findByText(/连通正常 · HTTP 200 · 耗时 18ms/)).toBeInTheDocument();
    expect(screen.getByTestId('tool-probe-result')).toHaveAttribute('data-level', 'ok');
    expect(screen.getByTestId('tool-probe-result')).toHaveClass('bg-emerald-50');
  });

  it('指标不可得时展示「指标暂不可用」，且不冒充「暂无调用数据」', () => {
    render(
      <ToolCard
        tool={mockTool}
        onEdit={onEdit}
        onDelete={onDelete}
        onToggleEnabled={onToggleEnabled}
        onViewLogs={onViewLogs}
      />
    );

    expect(screen.getByTestId('tool-metrics-unavailable')).toBeInTheDocument();
    expect(screen.getByText(/指标暂不可用/)).toBeInTheDocument();
    expect(screen.queryByText(/暂无调用数据/)).not.toBeInTheDocument();
  });

  it('卡片渲染不发起任何网络请求（指标随列表下发）', () => {
    render(
      <ToolCard
        tool={mockTool}
        initialStats={
          {
            totalCalls: 5,
            successRate: 100,
            avgDurationMs: 90,
            lastCalledAt: '2026-10-10T12:00:00.000Z',
            lastErrorSummary: null,
          } satisfies AgentToolStats
        }
        onEdit={onEdit}
        onDelete={onDelete}
        onToggleEnabled={onToggleEnabled}
        onViewLogs={onViewLogs}
      />
    );

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('点击「调用记录」按钮触发 onViewLogs 回调', () => {
    render(
      <ToolCard
        tool={mockTool}
        initialStats={
          {
            totalCalls: 5,
            successRate: 100,
            avgDurationMs: 90,
            lastCalledAt: '2026-10-10T12:00:00.000Z',
            lastErrorSummary: null,
          } satisfies AgentToolStats
        }
        onEdit={onEdit}
        onDelete={onDelete}
        onToggleEnabled={onToggleEnabled}
        onViewLogs={onViewLogs}
      />
    );

    const logsBtn = screen.getByRole('button', { name: /调用记录/ });
    expect(logsBtn).toBeInTheDocument();
    fireEvent.click(logsBtn);
    expect(onViewLogs).toHaveBeenCalledWith(mockTool);
  });
});
