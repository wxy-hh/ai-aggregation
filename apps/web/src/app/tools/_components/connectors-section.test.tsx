import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

const mocks = vi.hoisted(() => ({
  fetchConnectors: vi.fn(),
  updateConnector: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock('@/lib/api/connectors', () => ({
  fetchConnectors: (...args: unknown[]) => mocks.fetchConnectors(...args),
  updateConnector: (...args: unknown[]) => mocks.updateConnector(...args),
}));

vi.mock('@/app/channels/_components/feishu-connect-modal', () => ({
  FeishuConnectModal: (props: { open: boolean; includeDocsScopes?: boolean }) =>
    props.open ? (
      <div data-testid="mock-connect-modal" data-include-docs-scopes={props.includeDocsScopes ? 'true' : 'false'} />
    ) : null,
}));

import { ConnectorsSection } from './connectors-section';

function makeDto(overrides: Record<string, unknown> = {}) {
  return {
    provider: 'feishu_docs',
    displayName: '飞书云文档',
    status: 'unbound',
    enabled: false,
    canEnable: false,
    scopeVerified: true,
    missingScopes: [],
    message: '尚未绑定飞书应用。',
    actionHint: 'bind_channel',
    scopes: ['drive:drive', 'docs:document.content:read', 'wiki:node:read'],
    tools: [
      { name: 'feishu_read_doc', displayName: '读取飞书文档', requiresApproval: false },
      { name: 'feishu_create_doc', displayName: '新建飞书云文档', requiresApproval: true },
    ],
    ...overrides,
  };
}

describe('ConnectorsSection 官方连接器分区', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('未绑定飞书时展示绑定引导与前往渠道入口，启用按钮不可用', async () => {
    mocks.fetchConnectors.mockResolvedValue([makeDto()]);
    render(<ConnectorsSection />);

    expect(await screen.findByTestId('connector-status')).toHaveTextContent('尚未绑定');
    expect(screen.getByTestId('connector-enable-btn')).toBeDisabled();
    const links = screen.getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(links).toContain('/channels');
  });

  it('缺权限时列出缺失权限名并提供「扫码补充权限」按钮，点击后打开授权弹窗', async () => {
    mocks.fetchConnectors.mockResolvedValue([
      makeDto({ status: 'missing_scopes', missingScopes: ['drive:drive', 'wiki:node:read'], actionHint: 'grant_scopes' }),
    ]);
    render(<ConnectorsSection />);

    await screen.findByTestId('connector-status');
    expect(screen.getByText('drive:drive')).toBeInTheDocument();
    expect(screen.getByText('wiki:node:read')).toBeInTheDocument();
    const grantBtn = screen.getByTestId('connector-grant-scopes-btn');
    expect(grantBtn).toBeEnabled();
    await userEvent.click(grantBtn);
    // 打开扫码弹窗（含手动指引并列展示）
    await waitFor(() => {
      expect(screen.getByTestId('mock-connect-modal')).toHaveAttribute('data-include-docs-scopes', 'true');
      expect(screen.getByText(/创建新版本并发布应用/)).toBeInTheDocument();
    });
  });

  it('就绪未启用时点击启用调用接口并刷新卡片状态', async () => {
    mocks.fetchConnectors.mockResolvedValue([
      makeDto({ status: 'ready_to_enable', canEnable: true, actionHint: null, message: '飞书绑定已就绪' }),
    ]);
    mocks.updateConnector.mockResolvedValue(makeDto({ status: 'enabled', enabled: true, message: '已启用' }));
    render(<ConnectorsSection />);

    const btn = await screen.findByTestId('connector-enable-btn');
    expect(btn).toBeEnabled();
    await userEvent.click(btn);
    await waitFor(() => {
      expect(mocks.updateConnector).toHaveBeenCalledWith('feishu_docs', 'enable');
    });
    await waitFor(() => {
      expect(screen.getByTestId('connector-status')).toHaveTextContent('已启用');
    });
  });

  it('已启用时展示两个工具及审批标注，并提供停用按钮', async () => {
    mocks.fetchConnectors.mockResolvedValue([
      makeDto({ status: 'enabled', enabled: true, canEnable: false, actionHint: null, message: '已启用' }),
    ]);
    mocks.updateConnector.mockResolvedValue(makeDto({ enabled: false }));
    render(<ConnectorsSection />);

    await screen.findByText('读取飞书文档');
    expect(screen.getByText('新建飞书云文档')).toBeInTheDocument();
    expect(screen.getByText(/需审批/)).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('connector-disable-btn'));
    await waitFor(() => {
      expect(mocks.updateConnector).toHaveBeenCalledWith('feishu_docs', 'disable');
    });
  });

  it('权限未核对警示在 scopeVerified=false 时展示', async () => {
    mocks.fetchConnectors.mockResolvedValue([
      makeDto({ status: 'enabled', enabled: true, scopeVerified: false, message: '已启用' }),
    ]);
    render(<ConnectorsSection />);
    expect(await screen.findByText(/权限未核对/)).toBeInTheDocument();
  });

  it('所有主操作按钮触控热区不小于 44px', async () => {
    mocks.fetchConnectors.mockResolvedValue([
      makeDto({ status: 'ready_to_enable', canEnable: true, actionHint: null }),
    ]);
    render(<ConnectorsSection />);
    await screen.findByTestId('connector-enable-btn');
    for (const testId of ['connector-enable-btn', 'connector-recheck-btn']) {
      expect(screen.getByTestId(testId).className).toContain('h-11');
    }
  });

  it('加载未完成时显示加载中提示；弹窗与手动指引默认收起；启用与停用弹出不同文案', async () => {
    let resolveFetch!: (v: unknown[]) => void;
    mocks.fetchConnectors.mockImplementationOnce(
      () => new Promise((res) => { resolveFetch = res; })
    );
    const { unmount } = render(<ConnectorsSection />);
    expect(screen.getByText('正在加载官方连接器…')).toBeInTheDocument();
    // 首屏弹窗与手动指引都不渲染
    expect(screen.queryByTestId('mock-connect-modal')).not.toBeInTheDocument();

    resolveFetch([
      makeDto({ status: 'ready_to_enable', canEnable: true, message: '飞书绑定已就绪，请启用' }),
    ]);
    await screen.findByText('飞书绑定已就绪，请启用');
    expect(screen.queryByText(/创建新版本并发布应用/)).not.toBeInTheDocument();
    unmount();

    const toastSpy = await import('sonner');
    mocks.fetchConnectors.mockResolvedValue([
      makeDto({ status: 'ready_to_enable', canEnable: true, message: '就绪' }),
    ]);
    mocks.updateConnector.mockResolvedValue(makeDto({ status: 'enabled', enabled: true, message: '已启用' }));
    render(<ConnectorsSection />);
    await userEvent.click(await screen.findByTestId('connector-enable-btn'));
    await waitFor(() => {
      expect(toastSpy.toast.success).toHaveBeenCalledWith('官方连接器已启用');
    });

    mocks.updateConnector.mockResolvedValueOnce(makeDto({ status: 'unbound', enabled: false, message: '未绑定' }));
    await userEvent.click(await screen.findByTestId('connector-disable-btn'));
    await waitFor(() => {
      expect(toastSpy.toast.success).toHaveBeenCalledWith('官方连接器已停用');
    });
  });

  it('加载中（pending）时「重新检查」按钮禁用；请求结束恢复可用', async () => {
    let resolveFetch!: (v: unknown[]) => void;
    mocks.fetchConnectors.mockImplementationOnce(() => new Promise((res) => { resolveFetch = res; }));
    render(<ConnectorsSection />);
    const recheckBtn = await screen.findByTestId('connector-recheck-btn');
    expect(recheckBtn).toBeDisabled();

    resolveFetch([makeDto()]);
    await waitFor(() => expect(recheckBtn).toBeEnabled());

    // busy 时按钮禁用：点击启用让 updateConnector 挂起
    mocks.fetchConnectors.mockResolvedValueOnce([makeDto({ status: 'ready_to_enable', canEnable: true, message: '就绪' })]);
  });

  it('enable 请求进行中（busy）时「重新检查」按钮禁用', async () => {
    mocks.fetchConnectors.mockResolvedValueOnce([makeDto({ status: 'ready_to_enable', canEnable: true, message: '就绪' })]);
    let resolvePatch!: (v: unknown) => void;
    mocks.updateConnector.mockImplementationOnce(() => new Promise((res) => { resolvePatch = res; }));
    render(<ConnectorsSection />);
    const enableBtn = await screen.findByTestId('connector-enable-btn');
    await userEvent.click(enableBtn);
    const recheckBtn = screen.getByTestId('connector-recheck-btn');
    await waitFor(() => expect(recheckBtn).toBeDisabled());
    resolvePatch(makeDto({ status: 'enabled', enabled: true }));
    await waitFor(() => expect(recheckBtn).toBeEnabled());
  });
});
