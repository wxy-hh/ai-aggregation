import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import type { ChannelSubscriptionSummary } from '@repo/shared';
import { ChannelSubscriptionsPanel } from './channel-subscriptions-panel';

const mockCreateSub = vi.fn();
const mockUpdateSub = vi.fn();
const mockDeleteSub = vi.fn();
const mockRunSub = vi.fn();
const mockToastSuccess = vi.fn();
const mockToastError = vi.fn();

vi.mock('@/lib/api/channels', () => ({
  createFeishuSubscription: (...args: unknown[]) => mockCreateSub(...args),
  updateFeishuSubscription: (...args: unknown[]) => mockUpdateSub(...args),
  deleteFeishuSubscription: (...args: unknown[]) => mockDeleteSub(...args),
  runFeishuSubscriptionNow: (...args: unknown[]) => mockRunSub(...args),
}));

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
    error: (...args: unknown[]) => mockToastError(...args),
  },
}));

function makeSummary(overrides: Partial<ChannelSubscriptionSummary> = {}): ChannelSubscriptionSummary {
  return {
    id: 'sub-1',
    channelType: 'feishu',
    title: '周五项目复盘周报',
    prompt: '汇总本周入库资料与工作台产出并生成周报图文卡片',
    frequency: 'weekly',
    dayOfWeek: 5,
    hour: 17,
    minute: 0,
    timezone: 'Asia/Shanghai',
    scheduleLabel: '每周五 17:00',
    status: 'active',
    pauseReason: null,
    consecutiveFailures: 0,
    helpfulCount: 3,
    noiseCount: 1,
    lastRunAt: '2026-12-16T09:00:00.000Z',
    lastRunStatus: 'success',
    lastError: null,
    nextRunAt: '2026-12-18T09:00:00.000Z',
    createdAt: '2026-12-15T00:00:00.000Z',
    updatedAt: '2026-12-16T09:00:00.000Z',
    ...overrides,
  };
}

describe('ChannelSubscriptionsPanel 飞书定时简报管理面板', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('空态支持自然语言一句话创建与结构化表单创建，并校验必填提示', async () => {
    const onChange = vi.fn();
    const created = makeSummary();
    mockCreateSub.mockResolvedValueOnce({ subscription: created });

    render(<ChannelSubscriptionsPanel subscriptions={[]} onSubscriptionsChange={onChange} />);

    expect(screen.getByTestId('subscriptions-count-badge')).toHaveTextContent('0 / 5');
    expect(screen.getByTestId('subscriptions-empty-state')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('create-subscription-toggle-btn'));
    // 空输入校验
    fireEvent.click(screen.getByTestId('submit-subscription-btn'));
    expect(screen.getByRole('alert')).toHaveTextContent('请输入定时简报的自然语言描述');

    // 点击快捷示例并提交
    fireEvent.click(screen.getByText(/填入示例 1/));
    fireEvent.click(screen.getByTestId('submit-subscription-btn'));

    await waitFor(() => {
      expect(mockCreateSub).toHaveBeenCalledWith({
        naturalText: '每周五 17:00 汇总我本周入库的资料和工作台产出，生成一份周报图文卡片推给我',
      });
      expect(onChange).toHaveBeenCalledWith([created]);
      expect(mockToastSuccess).toHaveBeenCalledWith('已创建飞书定时简报');
    });

    // 切换至结构化模式创建
    mockCreateSub.mockResolvedValueOnce({
      subscription: makeSummary({ id: 'sub-2', scheduleLabel: '每天 08:30' }),
    });
    fireEvent.click(screen.getByTestId('create-subscription-toggle-btn'));
    fireEvent.click(screen.getByRole('button', { name: '按周期与时间配置' }));
    fireEvent.change(screen.getByLabelText('简报名称（可选）'), { target: { value: '行业早报' } });
    fireEvent.change(screen.getByLabelText('推送周期'), { target: { value: 'weekly' } });
    fireEvent.change(screen.getByLabelText('每周日期'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('推送时间（东八区）'), { target: { value: '08:30' } });
    fireEvent.change(screen.getByLabelText('简报执行指令'), {
      target: { value: '结合知识库总结竞品新动态' },
    });
    fireEvent.click(screen.getByTestId('submit-subscription-btn'));

    await waitFor(() => {
      expect(mockCreateSub).toHaveBeenCalledWith({
        title: '行业早报',
        prompt: '结合知识库总结竞品新动态',
        frequency: 'weekly',
        dayOfWeek: 1,
        hour: 8,
        minute: 30,
      });
    });
  });

  it('列表展示反馈计数、暂停原因提示，并支持暂停/恢复、立即试跑、二次确认删除及 5 条上限禁用', async () => {
    const subs: ChannelSubscriptionSummary[] = [
      makeSummary({ id: 'sub-1', status: 'active' }),
      makeSummary({
        id: 'sub-2',
        title: '失败已暂停订阅',
        status: 'paused',
        pauseReason: '连续 3 次执行失败已自动暂停：飞书未连接',
      }),
    ];
    const onChange = vi.fn();
    const onRefreshOverview = vi.fn();

    mockRunSub.mockResolvedValueOnce({
      ok: true,
      status: 'approval_pending',
      feishuMessageId: 'om_apv',
      conversationId: 'conv-apv',
    });
    mockUpdateSub.mockResolvedValueOnce({
      subscription: makeSummary({ id: 'sub-1', status: 'paused' }),
    });
    mockDeleteSub.mockResolvedValueOnce({ deleted: true });

    const { rerender } = render(
      <ChannelSubscriptionsPanel
        subscriptions={subs}
        onSubscriptionsChange={onChange}
        onRefreshOverview={onRefreshOverview}
      />
    );

    expect(screen.getByTestId('subscriptions-count-badge')).toHaveTextContent('2 / 5');
    const firstCard = screen.getByTestId('subscription-item-sub-1');
    expect(firstCard).toHaveTextContent('每周五 17:00');
    // 验证东八区 24 小时制展示，不含「上午/下午」
    expect(firstCard).toHaveTextContent('17:00');
    expect(firstCard).not.toHaveTextContent(/上午|下午/);
    expect(firstCard).toHaveTextContent('3');
    expect(firstCard).toHaveTextContent('1');
    expect(screen.getByText(/连续 3 次执行失败已自动暂停/)).toBeInTheDocument();

    // 立即试跑（第一条）
    const runButtons = screen.getAllByRole('button', { name: /立即试跑/ });
    fireEvent.click(runButtons[0]!);
    await waitFor(() => {
      expect(mockRunSub).toHaveBeenCalledWith('sub-1');
      expect(mockToastSuccess).toHaveBeenCalledWith('简报已触发外部写操作，请在飞书审批卡片拍板');
      expect(onRefreshOverview).toHaveBeenCalled();
    });

    // 暂停第一条
    fireEvent.click(screen.getByRole('button', { name: '暂停' }));
    await waitFor(() => {
      expect(mockUpdateSub).toHaveBeenCalledWith('sub-1', { status: 'paused' });
      expect(mockToastSuccess).toHaveBeenCalledWith('已暂停定时简报');
    });

    // 二次确认删除第二条
    fireEvent.click(screen.getByRole('button', { name: '删除订阅 失败已暂停订阅' }));
    expect(screen.getByText('确认删除定时简报？')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() => {
      expect(mockDeleteSub).toHaveBeenCalledWith('sub-2');
      expect(mockToastSuccess).toHaveBeenCalledWith('已删除定时简报');
    });

    // 达到 5 条时禁用新建按钮并展示已达上限
    const fiveSubs = [1, 2, 3, 4, 5].map((i) => makeSummary({ id: `s-${i}`, title: `简报 ${i}` }));
    rerender(<ChannelSubscriptionsPanel subscriptions={fiveSubs} onSubscriptionsChange={onChange} />);
    expect(screen.getByTestId('subscriptions-count-badge')).toHaveTextContent('5 / 5');
    expect(screen.getByTestId('create-subscription-toggle-btn')).toBeDisabled();
    expect(screen.getByTestId('create-subscription-toggle-btn')).toHaveTextContent('已达 5 条上限');
  });
});
