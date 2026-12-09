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

  it('已调用的工具展示总调次、成功率与平均耗时徽标', () => {
    render(
      <ToolCard
        tool={mockTool}
        initialStats={
          {
            totalCalls: 42,
            successRate: 95.2,
            avgDurationMs: 168,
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

    expect(screen.getByText(/42/)).toBeInTheDocument();
    expect(screen.getByText(/95.2%/)).toBeInTheDocument();
    expect(screen.getByText(/168ms/)).toBeInTheDocument();
  });

  it('存在失败记录时展示最近失败中文原因', () => {
    render(
      <ToolCard
        tool={mockTool}
        initialStats={
          {
            totalCalls: 10,
            successRate: 80,
            avgDurationMs: 210,
            lastCalledAt: '2026-10-10T12:00:00.000Z',
            lastErrorSummary: '连接超时',
          } satisfies AgentToolStats
        }
        onEdit={onEdit}
        onDelete={onDelete}
        onToggleEnabled={onToggleEnabled}
        onViewLogs={onViewLogs}
      />
    );

    expect(screen.getByText(/连接超时/)).toBeInTheDocument();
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
