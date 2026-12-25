import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { FEISHU_PERSONAL_TENANT_ERROR_MESSAGE } from '@repo/shared';
import { ChannelsWorkspace } from './channels-workspace';

const mockFetchOverview = vi.fn();
const mockCreateQr = vi.fn();
const mockPollQr = vi.fn();
const mockBindManual = vi.fn();
const mockUpdateConfig = vi.fn();
const mockSendTest = vi.fn();
const mockUnbind = vi.fn();
const mockCreateSub = vi.fn();
const mockUpdateSub = vi.fn();
const mockDeleteSub = vi.fn();
const mockRunSub = vi.fn();

vi.mock('@/lib/api/channels', () => ({
  fetchChannelsOverview: (...args: unknown[]) => mockFetchOverview(...args),
  createFeishuQrSession: (...args: unknown[]) => mockCreateQr(...args),
  pollFeishuQrSession: (...args: unknown[]) => mockPollQr(...args),
  bindFeishuManual: (...args: unknown[]) => mockBindManual(...args),
  updateFeishuChannelConfig: (...args: unknown[]) => mockUpdateConfig(...args),
  sendFeishuTestMessage: (...args: unknown[]) => mockSendTest(...args),
  unbindFeishuChannel: (...args: unknown[]) => mockUnbind(...args),
  createFeishuSubscription: (...args: unknown[]) => mockCreateSub(...args),
  updateFeishuSubscription: (...args: unknown[]) => mockUpdateSub(...args),
  deleteFeishuSubscription: (...args: unknown[]) => mockDeleteSub(...args),
  runFeishuSubscriptionNow: (...args: unknown[]) => mockRunSub(...args),
}));

vi.mock('qrcode', () => ({
  default: {
    toDataURL: vi.fn().mockResolvedValue('data:image/png;base64,fake-qr'),
  },
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const BASE_KBS = [
  { id: 'kb_1', name: '产品定位库', documentCount: 3 },
  { id: 'kb_2', name: '竞品分析库', documentCount: 5 },
];

describe('/channels 工作台四态与扫码五态交互', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCreateQr.mockResolvedValue({
      sessionId: 'qr_sess_1',
      qrUrl: 'https://open.feishu.cn/qr/demo',
      pairCode: 'GBRS-T2CN',
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      expireInSeconds: 600,
    });
    mockPollQr.mockResolvedValue({
      sessionId: 'qr_sess_1',
      status: 'ready',
    });
  });

  it('未连接态隐藏已连接主卡，展示飞书主入口与规划中多渠道矩阵，且不存在手动状态切换控件', async () => {
    mockFetchOverview.mockResolvedValueOnce({
      feishu: {
        channelType: 'feishu',
        status: 'unbound',
        connectionOnline: false,
        disconnectReason: null,
        appIdMasked: null,
        externalUserId: null,
        tenantBrand: null,
        defaultKbId: null,
        p2pPlainTextBubble: true,
        lastSyncAt: null,
        weeklyIngestCount: 0,
      },
      knowledgeBases: BASE_KBS,
    });

    render(<ChannelsWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('feishu-unbound-card')).toBeInTheDocument();
    });

    expect(screen.queryByTestId('connected-channel-card')).not.toBeInTheDocument();
    expect(screen.getByText('钉钉机器人')).toBeInTheDocument();
    expect(screen.getByText('企业微信')).toBeInTheDocument();
    expect(screen.getByText('个人微信')).toBeInTheDocument();
    // 绝不渲染原型预览用的手动状态切换器
    expect(screen.queryByText(/演示状态切换|切换状态/i)).not.toBeInTheDocument();
    // 未连接时不渲染定时简报管理区
    expect(screen.queryByTestId('channel-subscriptions-panel')).not.toBeInTheDocument();
  });

  it('打开扫码弹窗后展示二维码、倒计时与配对码，并支持折叠手动接入及 21001 拦截提示', async () => {
    mockFetchOverview.mockResolvedValue({
      feishu: {
        channelType: 'feishu',
        status: 'unbound',
        connectionOnline: false,
        disconnectReason: null,
        appIdMasked: null,
        externalUserId: null,
        tenantBrand: null,
        defaultKbId: null,
        p2pPlainTextBubble: true,
        lastSyncAt: null,
        weeklyIngestCount: 0,
      },
      knowledgeBases: BASE_KBS,
    });
    mockBindManual.mockRejectedValueOnce(new Error(FEISHU_PERSONAL_TENANT_ERROR_MESSAGE));

    render(<ChannelsWorkspace />);
    const scanBtn = await screen.findByTestId('feishu-scan-connect-btn');
    fireEvent.click(scanBtn);

    await waitFor(() => {
      expect(screen.getByTestId('feishu-qr-modal')).toBeInTheDocument();
      expect(screen.getByAltText('飞书授权二维码')).toBeInTheDocument();
      expect(screen.getByTestId('feishu-qr-countdown')).toHaveTextContent('有效期剩余');
      expect(screen.getByText('GBRS-T2CN')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('feishu-manual-toggle'));
    fireEvent.change(screen.getByLabelText('App ID'), { target: { value: 'cli_personal' } });
    fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: 'sec_bad' } });
    fireEvent.click(screen.getByRole('button', { name: '校验并连接飞书' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('21001');
    });
  });

  it('已连接态展示实时在线、统计数据，支持实时保存配置、发送测试消息与二次确认解绑', async () => {
    const connectedSummary = {
      channelType: 'feishu' as const,
      status: 'connected' as const,
      connectionOnline: true,
      disconnectReason: null,
      appIdMasked: 'cli_a1****7890',
      externalUserId: 'ou_demo',
      tenantBrand: 'feishu',
      defaultKbId: 'kb_1',
      p2pPlainTextBubble: true,
      lastSyncAt: '2026-12-16T01:00:00.000Z',
      weeklyIngestCount: 7,
    };
    mockFetchOverview.mockResolvedValue({
      feishu: connectedSummary,
      knowledgeBases: BASE_KBS,
      subscriptions: [
        {
          id: 'sub_ws_1',
          channelType: 'feishu',
          title: '每周竞品复盘',
          prompt: '汇总本周资料与竞品变化',
          frequency: 'weekly',
          dayOfWeek: 5,
          hour: 17,
          minute: 0,
          timezone: 'Asia/Shanghai',
          scheduleLabel: '每周五 17:00',
          status: 'active',
          pauseReason: null,
          consecutiveFailures: 0,
          helpfulCount: 1,
          noiseCount: 0,
          lastRunAt: null,
          lastRunStatus: null,
          lastError: null,
          nextRunAt: '2026-12-18T09:00:00.000Z',
          createdAt: '2026-12-17T00:00:00.000Z',
          updatedAt: '2026-12-17T00:00:00.000Z',
        },
      ],
    });
    mockUpdateConfig.mockResolvedValueOnce({
      feishu: { ...connectedSummary, defaultKbId: 'kb_2' },
    });
    mockSendTest.mockResolvedValueOnce({ messageId: 'om_1' });
    mockUnbind.mockResolvedValueOnce({ unbound: true });

    render(<ChannelsWorkspace />);

    await waitFor(() => {
      expect(screen.getByTestId('feishu-status-badge')).toHaveTextContent('实时在线');
      expect(screen.getByText('cli_a1****7890', { exact: false })).toBeInTheDocument();
      expect(screen.getByTestId('channels-remote-approval-banner')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: '管理外部工具' })).toHaveAttribute('href', '/tools');
      expect(screen.getByTestId('channel-subscriptions-panel')).toBeInTheDocument();
      expect(screen.getByTestId('subscriptions-count-badge')).toHaveTextContent('1 / 5');
      expect(screen.getByText('每周竞品复盘')).toBeInTheDocument();
    });

    // 长连接在线时不得显示「当前不可用」提示条
    expect(screen.queryByTestId('feishu-unavailable-notice')).not.toBeInTheDocument();

    // 实时切换默认知识库并在途禁用选择器
    let resolveKbPatch!: (v: unknown) => void;
    mockUpdateConfig.mockReturnValueOnce(new Promise((r) => (resolveKbPatch = r)));
    const kbSelect = screen.getByTestId('channels-default-kb-select');
    expect(kbSelect).not.toBeDisabled();
    fireEvent.change(kbSelect, { target: { value: 'kb_2' } });
    expect(kbSelect).toBeDisabled();
    resolveKbPatch({ feishu: { ...connectedSummary, defaultKbId: 'kb_2' } });
    await waitFor(() => {
      expect(mockUpdateConfig).toHaveBeenCalledWith({ defaultKbId: 'kb_2' });
      expect(kbSelect).not.toBeDisabled();
    });

    // 发送测试消息
    fireEvent.click(screen.getByRole('button', { name: '发一条测试消息' }));
    await waitFor(() => {
      expect(mockSendTest).toHaveBeenCalledTimes(1);
    });

    // 二次确认解绑
    fireEvent.click(screen.getByRole('button', { name: '解绑' }));
    expect(screen.getByText('确认解绑飞书渠道？')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认解绑' }));
    await waitFor(() => {
      expect(mockUnbind).toHaveBeenCalledTimes(1);
    });
  });

  it('待审批与已断开态展示对应真实状态提示与引导操作', async () => {
    mockFetchOverview.mockResolvedValueOnce({
      feishu: {
        channelType: 'feishu',
        status: 'pending_approval',
        connectionOnline: false,
        disconnectReason: null,
        appIdMasked: 'cli_a1****7890',
        externalUserId: 'ou_1',
        tenantBrand: 'feishu',
        defaultKbId: null,
        p2pPlainTextBubble: true,
        lastSyncAt: null,
        weeklyIngestCount: 0,
      },
      knowledgeBases: BASE_KBS,
    });

    const { unmount } = render(<ChannelsWorkspace />);
    await waitFor(() => {
      expect(screen.getByTestId('feishu-status-badge')).toHaveTextContent('待管理员审批');
    });
    // 待审批态不得渲染「当前不可用」提示条（该提示条仅属于已授权但长连接未就绪）
    expect(screen.queryByTestId('feishu-unavailable-notice')).not.toBeInTheDocument();
    unmount();

    mockFetchOverview.mockResolvedValueOnce({
      feishu: {
        channelType: 'feishu',
        status: 'disconnected',
        connectionOnline: false,
        disconnectReason: '应用凭据已重置，请重新扫码',
        appIdMasked: 'cli_a1****7890',
        externalUserId: 'ou_1',
        tenantBrand: 'feishu',
        defaultKbId: null,
        p2pPlainTextBubble: true,
        lastSyncAt: null,
        weeklyIngestCount: 0,
      },
      knowledgeBases: BASE_KBS,
    });

    render(<ChannelsWorkspace />);
    await waitFor(() => {
      expect(screen.getByTestId('feishu-status-badge')).toHaveTextContent('已断开');
      expect(screen.getByText(/应用凭据已重置，请重新扫码/)).toBeInTheDocument();
    });
    // 已断开态不得渲染「当前不可用」提示条（该提示条仅属于已授权但长连接未就绪）
    expect(screen.queryByTestId('feishu-unavailable-notice')).not.toBeInTheDocument();
  });

  it('首屏加载提示、加载失败重试恢复与非法同步时间兜底显示', async () => {
    let resolveFirst!: (val: unknown) => void;
    mockFetchOverview.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFirst = resolve;
      })
    );
    render(<ChannelsWorkspace />);
    expect(screen.getByText('正在加载渠道连接状态...')).toBeInTheDocument();
    resolveFirst({
      feishu: {
        channelType: 'feishu',
        status: 'connected',
        connectionOnline: false,
        disconnectReason: null,
        appIdMasked: 'cli_a1****7890',
        externalUserId: null,
        tenantBrand: 'feishu',
        defaultKbId: null,
        p2pPlainTextBubble: false,
        lastSyncAt: 'invalid-iso-date',
        weeklyIngestCount: 0,
      },
      knowledgeBases: BASE_KBS,
    });
    await waitFor(() => {
      expect(screen.getByTestId('feishu-status-badge')).toHaveTextContent('已授权 · 长连接未就绪');
      expect(screen.getByTestId('feishu-status-badge')).toHaveTextContent('当前不可用');
      expect(screen.getByText(/最近同步：尚未同步/)).toBeInTheDocument();
    });

    // 长连接未就绪时必须明示当前不可用并给出排查方向
    expect(screen.getByTestId('feishu-unavailable-notice')).toHaveTextContent('当前不可用');
    expect(screen.getByTestId('feishu-unavailable-notice')).toHaveTextContent(
      '请确认 Worker 服务已启动'
    );

    // 有效 ISO 时间在 24 小时制下不含 上午/下午
    mockFetchOverview.mockResolvedValueOnce({
      feishu: {
        channelType: 'feishu',
        status: 'connected',
        connectionOnline: true,
        disconnectReason: null,
        appIdMasked: 'cli_a1****7890',
        externalUserId: null,
        tenantBrand: 'feishu',
        defaultKbId: null,
        p2pPlainTextBubble: false,
        lastSyncAt: '2026-12-16T07:30:00.000Z',
        weeklyIngestCount: 0,
      },
      knowledgeBases: BASE_KBS,
    });
    const syncView = render(<ChannelsWorkspace />);
    await waitFor(() => {
      const syncNodes = syncView.getAllByText(/最近同步：/);
      const latest = syncNodes[syncNodes.length - 1]!;
      expect(latest.textContent).not.toContain('尚未同步');
      expect(latest.textContent).not.toMatch(/上午|下午/);
    });
    syncView.unmount();

    // 请求失败展示错误提示条并关闭加载动画，支持点击重试恢复
    mockFetchOverview.mockRejectedValueOnce(new Error('服务暂不可用'));
    const { unmount } = render(<ChannelsWorkspace />);
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('服务暂不可用');
      expect(screen.queryByText('正在加载渠道连接状态...')).not.toBeInTheDocument();
    });
    mockFetchOverview.mockResolvedValueOnce({
      feishu: {
        channelType: 'feishu',
        status: 'unbound',
        connectionOnline: false,
        disconnectReason: null,
        appIdMasked: null,
        externalUserId: null,
        tenantBrand: null,
        defaultKbId: null,
        p2pPlainTextBubble: true,
        lastSyncAt: null,
        weeklyIngestCount: 0,
      },
      knowledgeBases: BASE_KBS,
    });
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => {
      expect(screen.getByTestId('feishu-unbound-card')).toBeInTheDocument();
    });
    unmount();
  });

  it('页头展示前往 /tools 我的工具的互导入口', async () => {
    mockFetchOverview.mockResolvedValueOnce({
      feishu: {
        channelType: 'feishu',
        status: 'unbound',
        connectionOnline: false,
        disconnectReason: null,
        appIdMasked: null,
        externalUserId: null,
        tenantBrand: null,
        defaultKbId: null,
        p2pPlainTextBubble: true,
        lastSyncAt: null,
        weeklyIngestCount: 0,
      },
      knowledgeBases: BASE_KBS,
    });
    render(<ChannelsWorkspace />);
    const link = await screen.findByRole('link', { name: /前往我的工具/ });
    expect(link).toHaveAttribute('href', '/tools');
  });
});
