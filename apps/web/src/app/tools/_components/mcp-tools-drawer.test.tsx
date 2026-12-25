/**
 * MCP 工具列表抽屉组件测试（工单 03 / ADR-0064 §5）
 *
 * 验证目标：
 * - 展示工具名称、描述与参数摘要
 * - 新发现工具默认停用（开关关闭）
 * - 不受支持的工具标记原因且不可启用
 * - 「允许自动执行」文案明确表示信任参数出站
 * - 切换白名单开关会调用更新接口
 * - 启用工具达上限时展示明确错误
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { McpToolsDrawer } from './mcp-tools-drawer';

const mocks = vi.hoisted(() => ({
  fetchToolsDetail: vi.fn(),
  updatePolicy: vi.fn(),
  batchEnableReadOnly: vi.fn(),
  dryRunTool: vi.fn(),
}));

vi.mock('@/lib/api/mcp-servers', () => ({
  fetchMcpServerToolsDetail: mocks.fetchToolsDetail,
  updateMcpToolPolicy: mocks.updatePolicy,
  enableAllReadOnlyMcpTools: mocks.batchEnableReadOnly,
  dryRunMcpTool: mocks.dryRunTool,
}));

const readTool = {
  toolName: 'read_value',
  description: '读取一个受控值',
  inputSummary: [
    { name: 'key', type: 'string', required: true },
    { name: 'limit', type: 'number', required: false },
  ],
  annotations: { readOnlyHint: true },
  modelToolName: 'mcp_srv_1_read_value',
  supported: true,
  enabled: false,
  allowAutoExecute: false,
};

const unsupportedTool = {
  toolName: 'remote_ref_tool',
  description: '参数含远程引用',
  inputSummary: [],
  annotations: null,
  modelToolName: 'mcp_srv_1_remote_ref_tool',
  supported: false,
  supportReason: '工具参数 Schema 含远程引用，该工具不受支持',
  enabled: false,
  allowAutoExecute: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetchToolsDetail.mockResolvedValue({
    tools: [readTool, unsupportedTool],
    globalEnabledCount: 2,
    globalEnabledLimit: 8,
  });
  mocks.updatePolicy.mockResolvedValue({
    toolName: 'read_value',
    enabled: true,
    allowAutoExecute: false,
  });
  mocks.batchEnableReadOnly.mockResolvedValue({
    updatedTools: ['read_value'],
    globalEnabledCount: 3,
    globalEnabledLimit: 8,
    skippedAlreadyEnabled: false,
  });
  mocks.dryRunTool.mockResolvedValue({
    ok: true,
    statusCode: 200,
    durationMs: 36,
    responseBytes: 64,
    summary: '执行成功',
    outputPreview: '{"value":"hello"}',
    truncated: false,
    errorKind: null,
  });
});

describe('McpToolsDrawer MCP 工具列表', () => {
  it('展示工具名称、描述与参数摘要', async () => {
    render(<McpToolsDrawer open serverId="srv_1" onOpenChange={() => {}} />);

    expect(await screen.findByText('read_value')).toBeTruthy();
    expect(screen.getByText('读取一个受控值')).toBeTruthy();
    expect(screen.getByText('key')).toBeTruthy();
    expect(screen.getByText('必填')).toBeTruthy();
  });

  it('新发现工具默认停用', async () => {
    render(<McpToolsDrawer open serverId="srv_1" onOpenChange={() => {}} />);

    await screen.findByText('read_value');
    const toggle = screen.getByRole('switch', { name: /启用 read_value/ });
    expect(toggle.getAttribute('data-state')).toBe('unchecked');
  });

  it('不受支持的工具标记原因且不渲染启用开关', async () => {
    render(<McpToolsDrawer open serverId="srv_1" onOpenChange={() => {}} />);

    expect(await screen.findByText(/该工具不受支持/)).toBeTruthy();
    expect(screen.queryByRole('switch', { name: /启用 remote_ref_tool/ })).toBeNull();
  });

  it('「允许自动执行」文案明确表示信任参数出站', async () => {
    render(<McpToolsDrawer open serverId="srv_1" onOpenChange={() => {}} />);

    await screen.findByText('read_value');
    expect(screen.getByText(/信任把模型生成的参数发送至该服务/)).toBeTruthy();
  });

  it('切换白名单开关会调用更新接口', async () => {
    const user = userEvent.setup();
    render(<McpToolsDrawer open serverId="srv_1" onOpenChange={() => {}} />);

    await screen.findByText('read_value');
    await user.click(screen.getByRole('switch', { name: /启用 read_value/ }));

    await waitFor(() => {
      expect(mocks.updatePolicy).toHaveBeenCalledWith('srv_1', {
        toolName: 'read_value',
        enabled: true,
      });
    });
  });

  it('顶部合并单条安全警示、展示 readOnlyHint 服务方声明徽章、支持原子批量启用只读工具与试运行', async () => {
    const user = userEvent.setup();
    render(<McpToolsDrawer open serverId="srv_1" onOpenChange={() => {}} />);

    await screen.findByText('read_value');
    // 顶部单条安全警示（不逐条重复）
    expect(screen.getAllByText(/信任把模型生成的参数发送至该服务/)).toHaveLength(1);
    expect(screen.getByText('只读建议（服务方声明）')).toBeInTheDocument();
    expect(screen.getByText('全局已启用 2 / 8 个工具')).toBeInTheDocument();

    // 一键启用全部只读工具（验证加载态禁用与完成后恢复）
    let resolveBatch!: (val: unknown) => void;
    mocks.batchEnableReadOnly.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveBatch = resolve;
        })
    );
    await user.click(screen.getByRole('button', { name: /一键启用全部只读工具/ }));
    expect(screen.getByRole('button', { name: '启用中…' })).toBeDisabled();
    resolveBatch({
      updatedTools: ['read_value'],
      globalEnabledCount: 3,
      globalEnabledLimit: 8,
      skippedAlreadyEnabled: false,
    });
    await waitFor(() => {
      expect(mocks.batchEnableReadOnly).toHaveBeenCalledWith('srv_1');
      expect(screen.getByRole('button', { name: /一键启用全部只读工具/ })).not.toBeDisabled();
    });
    expect(await screen.findByText('全局已启用 3 / 8 个工具')).toBeInTheDocument();

    // 展开试运行面板并验证默认模板、收起/重展保留自定义 JSON 与零落库试运行
    await user.click(screen.getByRole('button', { name: '试运行' }));
    expect(await screen.findByText(/不会写入调用日志/)).toBeInTheDocument();
    const argsInput = screen.getByLabelText('read_value 试运行参数 JSON');
    expect(argsInput).toHaveValue('{\n  "key": ""\n}');
    fireEvent.change(argsInput, { target: { value: '{"key":"demo"}' } });
    // 再次点击收起，第三次点击重展，应保留已输入的自定义 JSON
    await user.click(screen.getByRole('button', { name: '试运行' }));
    expect(screen.queryByLabelText('read_value 试运行参数 JSON')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '试运行' }));
    const reopenedInput = screen.getByLabelText('read_value 试运行参数 JSON');
    expect(reopenedInput).toHaveValue('{"key":"demo"}');
    await user.click(screen.getByRole('button', { name: '立即试运行' }));

    await waitFor(() => {
      expect(mocks.dryRunTool).toHaveBeenCalledWith('srv_1', {
        toolName: 'read_value',
        args: { key: 'demo' },
      });
    });
    expect(await screen.findByText('{"value":"hello"}')).toBeInTheDocument();
  });

  it('批量启用均已启用时不重复递增计数；试运行非法 JSON 本地拦截不发请求', async () => {
    const user = userEvent.setup();
    mocks.batchEnableReadOnly.mockResolvedValueOnce({
      updatedTools: [],
      globalEnabledCount: 2,
      globalEnabledLimit: 8,
      skippedAlreadyEnabled: true,
    });
    render(<McpToolsDrawer open serverId="srv_1" onOpenChange={() => {}} />);

    await screen.findByText('read_value');
    await user.click(screen.getByRole('button', { name: /一键启用全部只读工具/ }));
    await waitFor(() => {
      expect(mocks.batchEnableReadOnly).toHaveBeenCalledWith('srv_1');
    });
    expect(screen.getByText('全局已启用 2 / 8 个工具')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /试运行/ }));
    const argsInput = screen.getByLabelText('read_value 试运行参数 JSON');
    fireEvent.change(argsInput, { target: { value: '{broken' } });
    await user.click(screen.getByRole('button', { name: '立即试运行' }));
    expect(await screen.findByText('参数必须是合法的 JSON 对象格式')).toBeInTheDocument();
    expect(mocks.dryRunTool).not.toHaveBeenCalled();

    // 切回合法 JSON 时清除错误；再传数组时拒绝
    fireEvent.change(argsInput, { target: { value: '[]' } });
    await user.click(screen.getByRole('button', { name: '立即试运行' }));
    expect(await screen.findByText('参数顶层必须是 JSON 对象（{ ... }）')).toBeInTheDocument();
    expect(mocks.dryRunTool).not.toHaveBeenCalled();
  });

  it('启用失败时展示服务端返回的中文错误', async () => {
    const user = userEvent.setup();
    mocks.updatePolicy.mockRejectedValue(new Error('启用的 MCP 工具已达 8 个上限，请先停用部分工具'));
    render(<McpToolsDrawer open serverId="srv_1" onOpenChange={() => {}} />);

    await screen.findByText('read_value');
    await user.click(screen.getByRole('switch', { name: /启用 read_value/ }));

    expect(
      await screen.findByText('启用的 MCP 工具已达 8 个上限，请先停用部分工具')
    ).toBeInTheDocument();
  });

  it('无受支持的只读候选工具时不渲染批量启用按钮', async () => {
    mocks.fetchToolsDetail.mockResolvedValueOnce({
      tools: [
        { ...unsupportedTool, annotations: { readOnlyHint: true } },
        { ...readTool, toolName: 'write_value', annotations: { readOnlyHint: false } },
      ],
      globalEnabledCount: 0,
      globalEnabledLimit: 8,
    });
    render(<McpToolsDrawer open serverId="srv_1" onOpenChange={() => {}} />);

    await screen.findByText('write_value');
    expect(screen.queryByRole('button', { name: /一键启用全部只读工具/ })).not.toBeInTheDocument();
  });

  it('加载失败时展示重试入口', async () => {
    mocks.fetchToolsDetail.mockRejectedValue(new Error('获取工具列表失败'));
    render(<McpToolsDrawer open serverId="srv_1" onOpenChange={() => {}} />);

    expect(await screen.findByText('获取工具列表失败')).toBeInTheDocument();
  });
});
