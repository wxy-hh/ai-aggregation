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
const mockDryRunAgentTool = vi.fn();

vi.mock('@/lib/api/agent-tools', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/agent-tools')>();
  return {
    ...actual,
    createAgentTool: (...args: unknown[]) => mockCreateAgentTool(...args),
    updateAgentTool: (...args: unknown[]) => mockUpdateAgentTool(...args),
    dryRunAgentTool: (...args: unknown[]) => mockDryRunAgentTool(...args),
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

  it('7. 抽屉统一以「带参试运行」取代原无参握手测试，支持新建草稿直跑与脱敏预览展示', async () => {
    mockDryRunAgentTool.mockResolvedValueOnce({
      ok: true,
      statusCode: 200,
      durationMs: 42,
      errorKind: null,
      summary: '调用成功 (HTTP 200)',
      businessError: null,
      requestPreview: {
        method: 'POST',
        url: 'https://open.feishu.cn/open-apis/bot/v2/hook/demo?token=***',
        headers: { 'Content-Type': 'application/json' },
        body: '{\n  "text": "告警：测试"\n}',
      },
      responsePreview: '{\n  "code": 0\n}',
      responseTruncated: false,
    });

    render(
      <ToolDrawer
        open
        onOpenChange={vi.fn()}
        tool={null}
        initialTemplate={TOOL_TEMPLATES.feishu_bot}
        onSaved={vi.fn()}
      />
    );

    expect(screen.queryByRole('button', { name: '测试连接' })).not.toBeInTheDocument();
    expect(screen.getByTestId('tool-dry-run-panel')).toBeInTheDocument();
    expect(screen.getByText(/不写入调用日志/)).toBeInTheDocument();

    fireEvent.change(
      screen.getByPlaceholderText(TOOL_TEMPLATES.feishu_bot.urlPlaceholder),
      { target: { value: 'https://open.feishu.cn/open-apis/bot/v2/hook/demo' } }
    );
    fireEvent.change(screen.getByLabelText('试运行参数 text'), {
      target: { value: '告警：测试' },
    });
    fireEvent.click(screen.getByRole('button', { name: '立即试运行' }));

    await waitFor(() => expect(mockDryRunAgentTool).toHaveBeenCalledTimes(1));
    expect(mockDryRunAgentTool.mock.calls[0][0]).toMatchObject({
      url: 'https://open.feishu.cn/open-apis/bot/v2/hook/demo',
      method: 'POST',
      sampleArgs: { text: '告警：测试' },
    });
    expect(await screen.findByText(/试运行成功 · HTTP 200 · 耗时 42ms/)).toBeInTheDocument();
    expect(screen.getByText(/token=\*\*\*/)).toBeInTheDocument();
    expect(screen.getByText(/"code": 0/)).toBeInTheDocument();
  });

  it('8. 编辑态试运行透传 toolId 与 undefined 凭证复用服务端密文，业务错误显式标红且支持 initialFocusDryRun', async () => {
    const editedTool: SanitizedAgentTool = {
      id: 'tool-edit-dry',
      userId: 'user-1',
      name: '钉钉告警',
      callName: 'ding_alert',
      description: '发送告警',
      url: 'https://oapi.dingtalk.com/robot/send?access_token=saved',
      method: 'POST',
      authHeaderName: 'Authorization',
      hasAuthHeaderValue: true,
      params: [
        { name: 'count', type: 'number', required: false, description: '数量' },
        { name: 'urgent', type: 'boolean', required: false, description: '加急' },
      ],
      enabled: true,
      requiresApproval: true,
      signingMode: 'dingtalk_hmac',
      hasSigningSecret: true,
      createdAt: '2026-12-22T00:00:00.000Z',
      updatedAt: '2026-12-22T00:00:00.000Z',
    };

    mockDryRunAgentTool.mockResolvedValueOnce({
      ok: false,
      statusCode: 200,
      durationMs: 55,
      errorKind: 'business_error',
      summary: '钉钉机器人安全校验未通过',
      businessError: { code: 310000, friendlyReason: '钉钉机器人安全校验未通过' },
      requestPreview: {
        method: 'POST',
        url: 'https://oapi.dingtalk.com/robot/send?access_token=***',
        headers: { Authorization: '***' },
        body: '{\n  "count": 3,\n  "urgent": true\n}',
      },
      responsePreview: '{"errcode":310000}',
      responseTruncated: false,
    });

    render(
      <ToolDrawer
        open
        onOpenChange={vi.fn()}
        tool={editedTool}
        initialFocusDryRun={true}
        onSaved={vi.fn()}
      />
    );

    expect(screen.queryByRole('button', { name: '测试连接' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('试运行参数 count'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('switch', { name: '试运行参数 urgent' }));
    fireEvent.click(screen.getByRole('button', { name: '立即试运行' }));

    await waitFor(() => expect(mockDryRunAgentTool).toHaveBeenCalledTimes(1));
    expect(mockDryRunAgentTool.mock.calls[0][0]).toMatchObject({
      toolId: 'tool-edit-dry',
      authHeaderValue: undefined,
      signingSecret: undefined,
      sampleArgs: { count: 3, urgent: true },
    });
    expect(await screen.findByText(/试运行失败：钉钉机器人安全校验未通过/)).toBeInTheDocument();
    expect(screen.getByText(/业务错误码 310000/)).toBeInTheDocument();
  });

  it('9. initialFocusDryRun 仅在抽屉打开且标记为 true 时滚动定位；必填 boolean 未拨动默认传 false', async () => {
    const scrollSpy = vi.fn();
    const origScroll = Element.prototype.scrollIntoView;
    const origRaf = window.requestAnimationFrame;
    Element.prototype.scrollIntoView = scrollSpy;
    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    };

    try {
      const boolTool: SanitizedAgentTool = {
        id: 'tool-bool-dry',
        userId: 'user-1',
        name: '布尔工具',
        callName: 'bool_tool',
        description: '布尔参数测试',
        url: 'https://api.example.com/bool',
        method: 'POST',
        authHeaderName: null,
        hasAuthHeaderValue: false,
        params: [{ name: 'confirm', type: 'boolean', required: true, description: '确认' }],
        enabled: true,
        requiresApproval: true,
        createdAt: '2026-12-22T00:00:00.000Z',
        updatedAt: '2026-12-22T00:00:00.000Z',
      };

      // open=true 但未传 initialFocusDryRun -> 不滚动
      const { rerender } = render(
        <ToolDrawer open onOpenChange={vi.fn()} tool={boolTool} onSaved={vi.fn()} />
      );
      expect(scrollSpy).not.toHaveBeenCalled();

      // open=false 且 initialFocusDryRun=true -> 不滚动
      rerender(
        <ToolDrawer open={false} onOpenChange={vi.fn()} tool={boolTool} initialFocusDryRun onSaved={vi.fn()} />
      );
      expect(scrollSpy).not.toHaveBeenCalled();

      // open=true 且 initialFocusDryRun=true -> 触发滚动 1 次
      rerender(
        <ToolDrawer open onOpenChange={vi.fn()} tool={boolTool} initialFocusDryRun onSaved={vi.fn()} />
      );
      await waitFor(() => expect(scrollSpy).toHaveBeenCalledTimes(1));

      // 必填 boolean 参数未拨动开关时应显式传 false
      mockDryRunAgentTool.mockResolvedValueOnce({
        ok: true,
        statusCode: 200,
        durationMs: 12,
        errorKind: null,
        summary: '调用成功 (HTTP 200)',
        businessError: null,
        requestPreview: { method: 'POST', url: boolTool.url, headers: {}, body: '{"confirm":false}' },
        responsePreview: 'ok',
        responseTruncated: false,
      });
      fireEvent.click(screen.getByRole('button', { name: '立即试运行' }));
      await waitFor(() => expect(mockDryRunAgentTool).toHaveBeenCalledTimes(1));
      expect(mockDryRunAgentTool.mock.calls[0][0].sampleArgs).toEqual({ confirm: false });
    } finally {
      Element.prototype.scrollIntoView = origScroll;
      window.requestAnimationFrame = origRaf;
    }
  });

  it('10. cURL 预填回填 bodyTemplate、解除 callName 误锁并保护已有英文调用名；AI 草稿展示 headersGuide、降级条与实时占位 URL 提示', () => {
    const { rerender } = render(
      <ToolDrawer
        open
        onOpenChange={vi.fn()}
        tool={null}
        initialPrefill={{
          name: '',
          callName: 'repos',
          description: '获取仓库列表',
          url: 'https://api.github.com/user/repos',
          method: 'POST',
          params: [],
          bodyTemplate: JSON.stringify({ msg_type: 'text', content: { text: '{{text}}' } }),
          lockCallName: false,
          source: 'curl',
        }}
        onSaved={vi.fn()}
      />
    );

    // 不再硬编码「cURL 导入工具」
    const nameInput = screen.getByPlaceholderText('例如：城市天气查询') as HTMLInputElement;
    expect(nameInput.value).toBe('');
    // bodyTemplate 正确回填
    const tplInput = screen.getByLabelText('请求体模板（JSON 对象）') as HTMLTextAreaElement;
    expect(tplInput.value).toContain('{{text}}');
    // 纯中文输入不把已有英文 callName=repos 降级为随机 tool_xxxx
    fireEvent.change(nameInput, { target: { value: '仓库列表' } });
    const callNameInput = screen.getByPlaceholderText('例如：query_weather') as HTMLInputElement;
    expect(callNameInput.value).toBe('repos');
    // 输入合法英文名称则联动更新（证明未误锁 isManualCallName）
    fireEvent.change(nameInput, { target: { value: 'github_repos' } });
    expect(callNameInput.value).toBe('github_repos');

    // 切换至 AI 草稿预填：展示 fallbackNotice、headersGuide 与占位 URL 警示，替换真实域名后警示消失
    rerender(
      <ToolDrawer
        open
        onOpenChange={vi.fn()}
        tool={null}
        initialPrefill={{
          name: '天气查询',
          callName: 'query_weather',
          description: '查天气',
          url: 'https://api.example.com/weather',
          method: 'POST',
          params: [],
          headersGuide: '请在 Authorization 填入 API_KEY',
          fallbackUsed: true,
          fallbackNotice: 'AI 生成暂不可用，已使用本地规则草稿兜底',
          lockCallName: true,
          source: 'ai_draft',
        }}
        onSaved={vi.fn()}
      />
    );

    expect((screen.getByPlaceholderText('例如：城市天气查询') as HTMLInputElement).value).toBe('天气查询');
    expect(screen.getByTestId('draft-fallback-notice')).toHaveTextContent('本地规则草稿兜底');
    expect(screen.getByTestId('headers-guide-hint')).toHaveTextContent('请在 Authorization 填入 API_KEY');
    expect(screen.getByTestId('placeholder-url-warning')).toBeInTheDocument();

    const urlInput = screen.getByPlaceholderText('https://api.example.com/webhook');
    fireEvent.change(urlInput, { target: { value: 'https://open.feishu.cn/open-apis/bot/v2/hook/real' } });
    expect(screen.queryByTestId('placeholder-url-warning')).not.toBeInTheDocument();

    // 当初始 callName 为空且未锁定时，输入纯中文名称仍应生成 tool_ 建议
    rerender(
      <ToolDrawer
        open
        onOpenChange={vi.fn()}
        tool={null}
        initialPrefill={{
          name: '',
          callName: '',
          description: '空调用名',
          url: 'https://open.feishu.cn/open-apis/bot/v2/hook/real',
          method: 'POST',
          params: [],
          lockCallName: false,
          source: 'curl',
        }}
        onSaved={vi.fn()}
      />
    );
    fireEvent.change(screen.getByPlaceholderText('例如：城市天气查询'), {
      target: { value: '纯中文工具' },
    });
    expect((screen.getByPlaceholderText('例如：query_weather') as HTMLInputElement).value).toMatch(/^tool_/);
  });
});
