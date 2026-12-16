import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FeishuConnectModal } from './feishu-connect-modal';

const {
  mockCreateQr,
  mockPollQr,
  mockBindManual,
  mockUpdateConfig,
  mockSendTest,
  mockQrToDataUrl,
  mockToastSuccess,
  mockToastError,
} = vi.hoisted(() => ({
  mockCreateQr: vi.fn(),
  mockPollQr: vi.fn(),
  mockBindManual: vi.fn(),
  mockUpdateConfig: vi.fn(),
  mockSendTest: vi.fn(),
  mockQrToDataUrl: vi.fn(),
  mockToastSuccess: vi.fn(),
  mockToastError: vi.fn(),
}));

vi.mock('@/lib/api/channels', () => ({
  createFeishuQrSession: (...args: unknown[]) => mockCreateQr(...args),
  pollFeishuQrSession: (...args: unknown[]) => mockPollQr(...args),
  bindFeishuManual: (...args: unknown[]) => mockBindManual(...args),
  updateFeishuChannelConfig: (...args: unknown[]) => mockUpdateConfig(...args),
  sendFeishuTestMessage: (...args: unknown[]) => mockSendTest(...args),
}));

vi.mock('qrcode', () => ({
  default: {
    toDataURL: (...args: unknown[]) => mockQrToDataUrl(...args),
  },
}));

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
    error: (...args: unknown[]) => mockToastError(...args),
  },
}));

const KBS = [
  { id: 'kb-1', name: '产品资料库', documentCount: 3 },
  { id: 'kb-2', name: '设计规范库', documentCount: 1 },
];

describe('FeishuConnectModal 扫码与首配弹层状态机', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockQrToDataUrl.mockResolvedValue('data:image/png;base64,ZmFrZQ==');
    mockCreateQr.mockResolvedValue({
      sessionId: 'sess-1',
      qrUrl: 'https://open.feishu.cn/qr/1',
      pairCode: 'CODE-9527',
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      expireInSeconds: 600,
    });
    mockPollQr.mockResolvedValue({ sessionId: 'sess-1', status: 'ready' });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('扫码态展示加载中后渲染二维码与配对码支持复制，支持 initialMode=manual 表单校验与接入', async () => {
    let resolveQr!: (val: unknown) => void;
    mockCreateQr.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveQr = resolve;
      })
    );

    const onConnected = vi.fn();
    const view1 = render(
      <FeishuConnectModal
        open
        onOpenChange={vi.fn()}
        knowledgeBases={KBS}
        onConnected={onConnected}
      />
    );

    expect(screen.getByText('正在生成安全授权码...')).toBeInTheDocument();

    resolveQr({
      sessionId: 'sess-loading-done',
      qrUrl: 'https://open.feishu.cn/qr/done',
      pairCode: 'PAIR-1234',
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      expireInSeconds: 600,
    });

    await waitFor(() => {
      expect(screen.getByAltText('飞书授权二维码')).toBeInTheDocument();
    });
    expect(screen.getByText('PAIR-1234')).toBeInTheDocument();

    // 复制配对码
    const writeTextSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextSpy },
      configurable: true,
    });
    const copyBtn = screen.getByRole('button', { name: '复制配对码' });
    expect(copyBtn.querySelector('.text-emerald-500')).not.toBeInTheDocument();
    fireEvent.click(copyBtn);
    await waitFor(() => {
      expect(writeTextSpy).toHaveBeenCalledWith('PAIR-1234');
      expect(copyBtn.querySelector('.text-emerald-500')).toBeInTheDocument();
    });
    view1.unmount();

    // initialMode="manual" 不触发 createFeishuQrSession 且不渲染二维码加载提示，校验必填项并接入后进入首配
    mockCreateQr.mockClear();
    let resolveManual!: (v: unknown) => void;
    mockBindManual.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveManual = resolve;
      })
    );

    render(
      <FeishuConnectModal
        open
        onOpenChange={vi.fn()}
        knowledgeBases={KBS}
        initialMode="manual"
        onConnected={onConnected}
      />
    );

    expect(mockCreateQr).not.toHaveBeenCalled();
    expect(screen.queryByText('正在生成安全授权码...')).not.toBeInTheDocument();

    // 空提交报错
    fireEvent.click(screen.getByRole('button', { name: '校验并连接飞书' }));
    expect(screen.getByRole('alert')).toHaveTextContent('请填写完整的 App ID 与 App Secret');

    fireEvent.change(screen.getByLabelText('App ID'), { target: { value: 'cli_manual_1' } });
    fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: 'sec_manual_1' } });
    fireEvent.click(screen.getByRole('button', { name: '校验并连接飞书' }));
    expect(screen.getByRole('button', { name: /正在校验租户与机器人能力/ })).toBeDisabled();

    const connectedSummary = {
      channelType: 'feishu' as const,
      status: 'connected' as const,
      connectionOnline: true,
      disconnectReason: null,
      appIdMasked: 'cli_ma****al_1',
      externalUserId: 'ou_m1',
      tenantBrand: 'feishu',
      defaultKbId: 'kb-1',
      p2pPlainTextBubble: true,
      lastSyncAt: null,
      weeklyIngestCount: 0,
    };
    resolveManual({ feishu: connectedSummary });

    await waitFor(() => {
      expect(screen.getByText('飞书已连接，完成首项配置')).toBeInTheDocument();
    });

    // 首配知识库选择器的 savingKb 禁用态与发测试消息的 sendingTest 禁用态
    let resolveKb!: (v: unknown) => void;
    mockUpdateConfig.mockReturnValueOnce(new Promise((r) => (resolveKb = r)));
    const kbSelect = screen.getByLabelText('默认入库知识库');
    expect(kbSelect).not.toBeDisabled();
    fireEvent.change(kbSelect, { target: { value: 'kb-2' } });
    expect(kbSelect).toBeDisabled();
    resolveKb({ feishu: { ...connectedSummary, defaultKbId: 'kb-2' } });
    await waitFor(() => {
      expect(kbSelect).not.toBeDisabled();
    });

    let resolveTest!: (v: unknown) => void;
    mockSendTest.mockReturnValueOnce(new Promise((r) => (resolveTest = r)));
    const sendTestBtn = screen.getByRole('button', { name: '发一条测试消息' });
    fireEvent.click(sendTestBtn);
    expect(sendTestBtn).toBeDisabled();
    resolveTest({ messageId: 'om_t1' });
    await waitFor(() => {
      expect(sendTestBtn).not.toBeDisabled();
    });
  });

  it('轮询扫码状态流转（scanned_waiting -> connected）与倒计时归零过期提示', async () => {
    vi.useFakeTimers();
    mockCreateQr.mockResolvedValueOnce({
      sessionId: 'sess-flow',
      qrUrl: 'https://open.feishu.cn/qr/flow',
      pairCode: 'FLOW-0001',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      expireInSeconds: 60,
    });
    mockPollQr
      .mockResolvedValueOnce({ sessionId: 'sess-flow', status: 'scanned_waiting' })
      .mockResolvedValueOnce({
        sessionId: 'sess-flow',
        status: 'connected',
        binding: {
          channelType: 'feishu',
          status: 'connected',
          connectionOnline: true,
          disconnectReason: null,
          appIdMasked: 'cli_fl****0001',
          externalUserId: 'ou_f1',
          tenantBrand: 'feishu',
          defaultKbId: null,
          p2pPlainTextBubble: true,
          lastSyncAt: null,
          weeklyIngestCount: 0,
        },
      });

    const flowView = render(<FeishuConnectModal open onOpenChange={vi.fn()} knowledgeBases={KBS} />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByText('已扫码，请在手机确认')).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByText('飞书已连接，完成首项配置')).toBeInTheDocument();
    flowView.unmount();

    // 倒计时归零进入 expired 状态
    mockCreateQr.mockResolvedValueOnce({
      sessionId: 'sess-exp',
      qrUrl: 'https://open.feishu.cn/qr/exp',
      pairCode: 'EXPI-0001',
      expiresAt: new Date(Date.now() + 1000).toISOString(),
      expireInSeconds: 1,
    });
    render(<FeishuConnectModal open onOpenChange={vi.fn()} knowledgeBases={KBS} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });
    expect(screen.getByText('二维码已过期')).toBeInTheDocument();
  });

  it('组件卸载后迟到的手动接入成功回调绝不触发 onConnected', async () => {
    let resolveDeferredManual!: (val: unknown) => void;
    mockBindManual.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveDeferredManual = resolve;
      })
    );
    const onConnectedSpy = vi.fn();
    const { unmount } = render(
      <FeishuConnectModal
        open
        onOpenChange={vi.fn()}
        knowledgeBases={KBS}
        initialMode="manual"
        onConnected={onConnectedSpy}
      />
    );

    fireEvent.change(screen.getByLabelText('App ID'), { target: { value: 'cli_unmount' } });
    fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: 'sec_unmount' } });
    fireEvent.click(screen.getByRole('button', { name: '校验并连接飞书' }));

    unmount();
    resolveDeferredManual({
      feishu: {
        channelType: 'feishu',
        status: 'connected',
        connectionOnline: true,
        disconnectReason: null,
        appIdMasked: 'cli_un****ount',
        externalUserId: 'ou_u1',
        tenantBrand: 'feishu',
        defaultKbId: null,
        p2pPlainTextBubble: true,
        lastSyncAt: null,
        weeklyIngestCount: 0,
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(onConnectedSpy).not.toHaveBeenCalled();
  });
});