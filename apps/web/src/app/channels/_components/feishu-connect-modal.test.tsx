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

  it('移动端底部抽屉支持手势下拉关闭、短拉回弹、上拉忽略与减动效适配，桌面端不触发拖拽关闭', async () => {
    const onOpenChange = vi.fn();
    const prevWidth = window.innerWidth;
    const prevMatchMedia = window.matchMedia;

    try {
      Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
      window.matchMedia = vi.fn().mockReturnValue({
        matches: false,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }) as unknown as typeof window.matchMedia;

      const { rerender } = render(
        <FeishuConnectModal open onOpenChange={onOpenChange} knowledgeBases={KBS} />
      );

      await waitFor(() => {
        expect(screen.getByTestId('feishu-drawer-handle')).toBeInTheDocument();
      });

      const handle = screen.getByTestId('feishu-drawer-handle');
      const modalEl = screen.getByTestId('feishu-qr-modal');

      // 0. 初始非拖拽态，且未 pointerDown 直接 pointerMove 不会触发位移或关闭
      expect(modalEl.className).not.toMatch(/(?:^|\s)transition-none(?:\s|$)/);
      fireEvent.pointerMove(handle, { pointerId: 1, clientY: 260, pointerType: 'touch' });
      expect(modalEl.style.transform).toBe('');
      fireEvent.pointerUp(handle, { pointerId: 1, clientY: 260, pointerType: 'touch' });
      expect(onOpenChange).not.toHaveBeenCalled();

      // 1. 向下短拉 20px 并松手：拖拽中带 transition-none，松手不关闭并复位
      fireEvent.pointerDown(handle, { pointerId: 1, clientY: 100, pointerType: 'touch' });
      expect(modalEl.className).toMatch(/(?:^|\s)transition-none(?:\s|$)/);
      fireEvent.pointerMove(handle, { pointerId: 1, clientY: 120, pointerType: 'touch' });
      expect(modalEl.style.transform).toBe('translateY(20px)');
      fireEvent.pointerUp(handle, { pointerId: 1, clientY: 120, pointerType: 'touch' });
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(modalEl.style.transform).toBe('');
      expect(modalEl.className).not.toMatch(/(?:^|\s)transition-none(?:\s|$)/);

      // 1.5 拖拽中外部突然关闭弹层再重开，拖拽态被重置，直接 pointerMove 不残留关闭
      fireEvent.pointerDown(handle, { pointerId: 9, clientY: 100, pointerType: 'touch' });
      expect(modalEl.className).toMatch(/(?:^|\s)transition-none(?:\s|$)/);
      rerender(<FeishuConnectModal open={false} onOpenChange={onOpenChange} knowledgeBases={KBS} />);
      rerender(<FeishuConnectModal open onOpenChange={onOpenChange} knowledgeBases={KBS} />);
      await waitFor(() => {
        expect(screen.getByTestId('feishu-drawer-handle')).toBeInTheDocument();
      });
      const currentHandle = screen.getByTestId('feishu-drawer-handle');
      const currentModal = screen.getByTestId('feishu-qr-modal');
      expect(currentModal.className).not.toMatch(/(?:^|\s)transition-none(?:\s|$)/);
      fireEvent.pointerMove(currentHandle, { pointerId: 9, clientY: 280, pointerType: 'touch' });
      expect(currentModal.style.transform).toBe('');
      fireEvent.pointerUp(currentHandle, { pointerId: 9, clientY: 280, pointerType: 'touch' });
      expect(onOpenChange).not.toHaveBeenCalled();

      // 2. 向上拖拽与 cancel 不关闭
      fireEvent.pointerDown(currentHandle, { pointerId: 2, clientY: 200, pointerType: 'touch' });
      fireEvent.pointerMove(currentHandle, { pointerId: 2, clientY: 150, pointerType: 'touch' });
      expect(currentModal.style.transform).toBe('');
      fireEvent.pointerCancel(currentHandle, { pointerId: 2, clientY: 150, pointerType: 'touch' });
      expect(onOpenChange).not.toHaveBeenCalled();

      // 3. 向下拖拽 >= 80px 关闭抽屉
      fireEvent.pointerDown(currentHandle, { pointerId: 3, clientY: 100, pointerType: 'touch' });
      fireEvent.pointerMove(currentHandle, { pointerId: 3, clientY: 210, pointerType: 'touch' });
      expect(currentModal.style.transform).toBe('translateY(110px)');
      fireEvent.pointerUp(currentHandle, { pointerId: 3, clientY: 210, pointerType: 'touch' });
      expect(onOpenChange).toHaveBeenCalledWith(false);

      // 4. prefers-reduced-motion 下不设置 inline transform，仍支持下拉关闭
      onOpenChange.mockClear();
      window.matchMedia = vi.fn().mockReturnValue({
        matches: true,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }) as unknown as typeof window.matchMedia;

      rerender(<FeishuConnectModal open onOpenChange={onOpenChange} knowledgeBases={KBS} />);
      const reducedHandle = screen.getByTestId('feishu-drawer-handle');
      fireEvent.pointerDown(reducedHandle, { pointerId: 4, clientY: 100, pointerType: 'touch' });
      fireEvent.pointerMove(reducedHandle, { pointerId: 4, clientY: 200, pointerType: 'touch' });
      expect(screen.getByTestId('feishu-qr-modal').style.transform).toBe('');
      fireEvent.pointerUp(reducedHandle, { pointerId: 4, clientY: 200, pointerType: 'touch' });
      expect(onOpenChange).toHaveBeenCalledWith(false);

      // 5. 桌面端（>=1024）不触发拖拽关闭
      onOpenChange.mockClear();
      Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
      fireEvent.pointerDown(reducedHandle, { pointerId: 5, clientY: 100, pointerType: 'mouse', button: 0 });
      fireEvent.pointerMove(reducedHandle, { pointerId: 5, clientY: 260, pointerType: 'mouse', button: 0 });
      fireEvent.pointerUp(reducedHandle, { pointerId: 5, clientY: 260, pointerType: 'mouse', button: 0 });
      expect(onOpenChange).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: prevWidth, configurable: true });
      window.matchMedia = prevMatchMedia;
    }
  });

  it('扫码轮询与手动接入返回 pending_approval 时展示待审批首配说明并隐藏测试消息按钮；缺少 binding 时停留在扫码态', async () => {
    vi.useFakeTimers();
    const onConnected = vi.fn();

    // 1. 扫码轮询：缺 binding 或非终态（如 ready）即使带 binding 也不误入首配态；pending_approval 带 binding 时展示等待管理员审批
    mockPollQr
      .mockResolvedValueOnce({ sessionId: 'sess-1', status: 'connected', binding: null })
      .mockResolvedValueOnce({
        sessionId: 'sess-1',
        status: 'ready',
        binding: {
          channelType: 'feishu',
          status: 'connected',
          connectionOnline: false,
          disconnectReason: null,
          appIdMasked: 'cli_noop',
          externalUserId: null,
          tenantBrand: 'feishu',
          defaultKbId: 'kb-1',
          p2pPlainTextBubble: false,
          lastSyncAt: null,
          weeklyIngestCount: 0,
        },
      })
      .mockResolvedValueOnce({
        sessionId: 'sess-1',
        status: 'pending_approval',
        binding: {
          channelType: 'feishu',
          status: 'pending_approval',
          connectionOnline: false,
          disconnectReason: '等待管理员审批',
          appIdMasked: 'cli_qr****0001',
          externalUserId: null,
          tenantBrand: 'feishu',
          defaultKbId: 'kb-1',
          p2pPlainTextBubble: false,
          lastSyncAt: null,
          weeklyIngestCount: 0,
        },
      });

    const qrView = render(<FeishuConnectModal open onOpenChange={vi.fn()} knowledgeBases={KBS} onConnected={onConnected} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.queryByText('已提交授权，等待管理员审批')).not.toBeInTheDocument();
    expect(screen.queryByText('飞书已连接，完成首项配置')).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.queryByText('已提交授权，等待管理员审批')).not.toBeInTheDocument();
    expect(screen.queryByText('飞书已连接，完成首项配置')).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByText('已提交授权，等待管理员审批')).toBeInTheDocument();
    expect(mockToastSuccess).toHaveBeenCalledWith('飞书应用已提交，等待企业管理员审批放行');
    qrView.unmount();
    vi.useRealTimers();
    onConnected.mockClear();

    // 2. 手动接入返回 pending_approval
    mockBindManual.mockResolvedValueOnce({
      feishu: {
        channelType: 'feishu',
        status: 'pending_approval',
        connectionOnline: false,
        disconnectReason: '等待管理员审批',
        appIdMasked: 'cli_pa****0001',
        externalUserId: 'ou_pa',
        tenantBrand: 'feishu',
        defaultKbId: 'kb-1',
        p2pPlainTextBubble: false,
        lastSyncAt: null,
        weeklyIngestCount: 0,
      },
    });

    render(
      <FeishuConnectModal
        open
        onOpenChange={vi.fn()}
        knowledgeBases={KBS}
        initialMode="manual"
        onConnected={onConnected}
      />
    );

    fireEvent.change(screen.getByLabelText('App ID'), { target: { value: 'cli_pa' } });
    fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: 'sec_pa' } });
    fireEvent.click(screen.getByRole('button', { name: '校验并连接飞书' }));

    await waitFor(() => {
      expect(screen.getByText('已提交授权，等待管理员审批')).toBeInTheDocument();
    });
    expect(screen.getByText('等待企业管理员审批')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '发一条测试消息' })).not.toBeInTheDocument();
    expect(onConnected).toHaveBeenCalled();

    const drawerHeader = screen.getByTestId('feishu-drawer-header');
    expect(drawerHeader.className).toContain('touch-none');
    expect(drawerHeader.className).toContain('select-none');
  });

  it('includeDocsScopes=true 时透传给 createFeishuQrSession，默认不传参数', async () => {
    mockCreateQr.mockReset();
    mockCreateQr.mockResolvedValue({ sessionId: 's1', qrUrl: 'https://open.feishu.cn/qr/1', pairCode: 'ABCD-1234', expiresAt: new Date(Date.now() + 60000).toISOString(), expireInSeconds: 600 });
    const { unmount } = render(<FeishuConnectModal open={true} onOpenChange={() => {}} knowledgeBases={[]} includeDocsScopes={true} />);
    await waitFor(() => expect(mockCreateQr).toHaveBeenCalledWith({ includeDocsScopes: true }));
    unmount();

    mockCreateQr.mockClear();
    render(<FeishuConnectModal open={true} onOpenChange={() => {}} knowledgeBases={[]} />);
    await waitFor(() => expect(mockCreateQr).toHaveBeenCalledWith(undefined));
  });
});
