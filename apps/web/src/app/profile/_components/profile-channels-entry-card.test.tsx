import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { ProfileChannelsEntryCard } from './profile-channels-entry-card';

const mockFetchOverview = vi.fn();

vi.mock('@/lib/api/channels', () => ({
  fetchChannelsOverview: (...args: unknown[]) => mockFetchOverview(...args),
}));

describe('个人中心「消息渠道」入口卡片', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('整卡渲染为指向 /channels 的链接并展示飞书实时在线状态', async () => {
    mockFetchOverview.mockResolvedValueOnce({
      feishu: {
        channelType: 'feishu',
        status: 'connected',
        connectionOnline: true,
      },
      knowledgeBases: [],
    });

    render(<ProfileChannelsEntryCard />);

    const link = screen.getByRole('link', { name: '前往消息渠道管理' });
    expect(link).toHaveAttribute('href', '/channels');
    await waitFor(() => {
      expect(screen.getByText('飞书实时在线')).toBeInTheDocument();
    });
  });

  it('查询失败时静默降级为未连接提示，不阻断渲染', async () => {
    mockFetchOverview.mockRejectedValueOnce(new Error('network error'));

    render(<ProfileChannelsEntryCard />);

    await waitFor(() => {
      expect(screen.getByText('未连接')).toBeInTheDocument();
    });
  });

  it('卸载后延迟返回的查询结果不会触发状态回写，且正确渲染离线/待审批/已断开徽标', async () => {
    let resolveDeferred!: (v: unknown) => void;
    mockFetchOverview.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveDeferred = resolve;
      })
    );
    const consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { unmount } = render(<ProfileChannelsEntryCard />);
    unmount();
    resolveDeferred({
      feishu: { channelType: 'feishu', status: 'connected', connectionOnline: true },
      knowledgeBases: [],
    });
    await Promise.resolve();
    expect(consoleErrSpy).not.toHaveBeenCalled();
    consoleErrSpy.mockRestore();

    for (const [status, connectionOnline, label] of [
      ['connected', false, '飞书已连接'],
      ['pending_approval', false, '待审批'],
      ['disconnected', false, '已断开'],
    ] as const) {
      mockFetchOverview.mockResolvedValueOnce({
        feishu: { channelType: 'feishu', status, connectionOnline },
        knowledgeBases: [],
      });
      const view = render(<ProfileChannelsEntryCard />);
      await waitFor(() => {
        expect(screen.getByText(label)).toBeInTheDocument();
      });
      view.unmount();
    }
  });
});
