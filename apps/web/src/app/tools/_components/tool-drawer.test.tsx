/**
 * ToolDrawer 工具设置表单测试：「调用前需要我确认」开关（AGENT-HITL-ACTION / ADR-0041，qa-plan TC11）
 *
 * 1. 抽屉含「调用前需要我确认」开关；
 * 2. 新建工具选择 POST 时开关默认打开；
 * 3. 新建工具选择 GET 时开关默认关闭；
 * 4. 用户手动关闭开关后提交，提交载荷中的审批字段为 false。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ToolDrawer } from './tool-drawer';
import { TOOL_TEMPLATES } from './tool-templates';
import type { SanitizedAgentTool } from '@/lib/api/agent-tools';

const mockCreateAgentTool = vi.fn();
const mockUpdateAgentTool = vi.fn();

vi.mock('@/lib/api/agent-tools', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/agent-tools')>();
  return {
    ...actual,
    createAgentTool: (...args: unknown[]) => mockCreateAgentTool(...args),
    updateAgentTool: (...args: unknown[]) => mockUpdateAgentTool(...args),
  };
});
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const SWITCH_NAME = '调用前需要我确认';

function renderDrawer(tool?: SanitizedAgentTool) {
  return render(
    <ToolDrawer open onOpenChange={vi.fn()} tool={tool ?? null} onSaved={vi.fn()} />
  );
}

describe('ToolDrawer：调用前需要我确认开关 (TC11)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('1. 抽屉含「调用前需要我确认」开关 (TC11-1)', () => {
    renderDrawer();

    expect(screen.getByRole('switch', { name: SWITCH_NAME })).toBeInTheDocument();
    expect(screen.getByText(/确认前不会向外发送请求/)).toBeInTheDocument();
  });

  it('2. 新建工具选择 POST 时开关默认打开 (TC11-2)', () => {
    renderDrawer();

    fireEvent.click(screen.getByRole('button', { name: 'POST' }));

    expect(screen.getByRole('switch', { name: SWITCH_NAME })).toBeChecked();
  });

  it('3. 新建工具选择 GET 时开关默认关闭 (TC11-3)', () => {
    renderDrawer();

    fireEvent.click(screen.getByRole('button', { name: 'GET' }));

    expect(screen.getByRole('switch', { name: SWITCH_NAME })).not.toBeChecked();
  });

  it('4. 用户手动关闭开关后提交，载荷中的 requiresApproval 为 false (TC11-4)', async () => {
    mockCreateAgentTool.mockResolvedValueOnce({ id: 'tool-new' });
    renderDrawer();

    fireEvent.change(screen.getByPlaceholderText('例如：城市天气查询'), { target: { value: '通知群聊' } });
    fireEvent.change(screen.getByPlaceholderText('例如：query_weather'), { target: { value: 'notify_group' } });
    fireEvent.change(screen.getByPlaceholderText(/告诉模型什么时候该用这个工具/), {
      target: { value: '需要把结果通知到群里时调用' },
    });
    fireEvent.change(screen.getByPlaceholderText('https://api.example.com/webhook'), {
      target: { value: 'https://hooks.example.com/notify' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'POST' }));
    const toggle = screen.getByRole('switch', { name: SWITCH_NAME });
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: '保存工具' }));

    await waitFor(() => expect(mockCreateAgentTool).toHaveBeenCalledTimes(1));
    expect(mockCreateAgentTool.mock.calls[0][0]).toMatchObject({
      method: 'POST',
      requiresApproval: false,
      signingMode: 'none',
      bodyTemplate: null,
      requiredKeyword: null,
    });
  });

  it('5. 高级协议设置：非法 JSON 就地报错；编辑态加密加签密钥不回显并支持一键清除', async () => {
    const editedTool: SanitizedAgentTool = {
      id: 'tool-signed-1',
      userId: 'user-1',
      name: '飞书告警',
      callName: 'feishu_alert',
      description: '发送飞书告警',
      url: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc',
      method: 'POST',
      authHeaderName: null,
      hasAuthHeaderValue: false,
      params: [{ name: 'text', type: 'string', required: true, description: '正文' }],
      enabled: true,
      requiresApproval: true,
      bodyTemplate: JSON.stringify({ msg_type: 'text', content: { text: '{{text}}' } }),
      signingMode: 'feishu_hmac',
      hasSigningSecret: true,
      requiredKeyword: '告警',
      createdAt: '2026-12-22T00:00:00.000Z',
      updatedAt: '2026-12-22T00:00:00.000Z',
    };
    mockUpdateAgentTool.mockResolvedValueOnce(editedTool);
    renderDrawer(editedTool);

    // 密钥输入框为空且展示已配置提示（绝不回显明文）
    const secretInput = screen.getByLabelText('加签密钥（Secret）') as HTMLInputElement;
    expect(secretInput.value).toBe('');
    expect(screen.getByText(/已配置加密密钥/)).toBeInTheDocument();

    // 输入非法 JSON 实时报错并阻止提交
    const tplInput = screen.getByLabelText('请求体模板（JSON 对象）') as HTMLTextAreaElement;
    expect(tplInput.value).toBe(editedTool.bodyTemplate);
    fireEvent.change(tplInput, { target: { value: '{broken' } });
    expect(screen.getByText(/合法的 JSON/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存工具' }));
    expect(mockUpdateAgentTool).not.toHaveBeenCalled();

    // 恢复合法 JSON、点清除密钥后保存，载荷中 signingSecret 为空串
    fireEvent.change(tplInput, {
      target: { value: JSON.stringify({ msg_type: 'text', content: { text: '{{text}}' } }) },
    });
    fireEvent.click(screen.getByRole('button', { name: '清除密钥' }));
    expect(screen.getByText('保存后将清除已存密钥')).toBeInTheDocument();

    // 此时若仍启用加签但未填新密钥，提交应拦截报错
    fireEvent.click(screen.getByRole('button', { name: '保存工具' }));
    expect(screen.getByText('启用平台加签时必须填写加签密钥')).toBeInTheDocument();
    expect(mockUpdateAgentTool).not.toHaveBeenCalled();

    // 输入新密钥后保存成功
    fireEvent.click(screen.getByRole('button', { name: '撤销' }));
    fireEvent.click(screen.getByRole('button', { name: '保存工具' }));
    await waitFor(() => expect(mockUpdateAgentTool).toHaveBeenCalledTimes(1));
    expect(mockUpdateAgentTool.mock.calls[0][1]).toMatchObject({
      signingMode: 'feishu_hmac',
      requiredKeyword: '告警',
    });
    expect(mockUpdateAgentTool.mock.calls[0][1].signingSecret).toBeUndefined();
  });

  it('6. 传入模板预填 bodyTemplate 与安全提示；切换 GET 时展示提示并在提交时清空协议配置', async () => {
    mockCreateAgentTool.mockResolvedValueOnce({ id: 'tool-tpl-1' });
    const prevEdited: SanitizedAgentTool = {
      id: 'tool-prev-1',
      userId: 'user-1',
      name: '旧工具',
      callName: 'prev_tool',
      description: '旧工具描述',
      url: 'https://open.feishu.cn/open-apis/bot/v2/hook/prev',
      method: 'POST',
      authHeaderName: null,
      hasAuthHeaderValue: false,
      params: [{ name: 'text', type: 'string', required: true, description: '正文' }],
      enabled: true,
      requiresApproval: true,
      signingMode: 'feishu_hmac',
      hasSigningSecret: true,
      createdAt: '2026-12-22T00:00:00.000Z',
      updatedAt: '2026-12-22T00:00:00.000Z',
    };
    const { rerender } = render(
      <ToolDrawer open onOpenChange={vi.fn()} tool={prevEdited} onSaved={vi.fn()} />
    );
    // 先在编辑态点击「清除密钥」，再切至模板新建态确认状态被正确重置
    fireEvent.click(screen.getByRole('button', { name: '清除密钥' }));
    rerender(
      <ToolDrawer
        open
        onOpenChange={vi.fn()}
        tool={null}
        initialTemplate={TOOL_TEMPLATES.feishu_bot}
        onSaved={vi.fn()}
      />
    );

    const tplInput = screen.getByLabelText('请求体模板（JSON 对象）') as HTMLTextAreaElement;
    expect(tplInput.value).toBe(TOOL_TEMPLATES.feishu_bot.bodyTemplate);
    expect(screen.getByText(TOOL_TEMPLATES.feishu_bot.securityHint)).toBeInTheDocument();
    expect(screen.queryByText('保存后将清除已存密钥')).not.toBeInTheDocument();

    // 若 clearSigningSecret 未被重置，切换 feishu_hmac 时仍会残留「保存后将清除已存密钥」警告
    fireEvent.click(screen.getByRole('combobox', { name: '平台加签模式' }));
    fireEvent.click(screen.getByRole('option', { name: /飞书签名校验/ }));
    expect(screen.queryByText('保存后将清除已存密钥')).not.toBeInTheDocument();
    expect(screen.getByLabelText('加签密钥（Secret）')).toBeInTheDocument();

    // 填入 HTTPS 地址并切换 GET
    fireEvent.change(
      screen.getByPlaceholderText(TOOL_TEMPLATES.feishu_bot.urlPlaceholder),
      { target: { value: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-get' } }
    );
    fireEvent.click(screen.getByRole('button', { name: 'GET' }));
    expect(screen.getByText(/请求体模板与平台加签仅适用于 POST 请求/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '保存工具' }));
    await waitFor(() => expect(mockCreateAgentTool).toHaveBeenCalledTimes(1));
    expect(mockCreateAgentTool.mock.calls[0][0]).toMatchObject({
      method: 'GET',
      bodyTemplate: null,
      signingMode: 'none',
      signingSecret: null,
    });
  });
});
