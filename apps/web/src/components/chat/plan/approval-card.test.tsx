import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { ApprovalCard, redactWebhookToken } from './approval-card';
import type { MessageApproval } from '@/lib/agent/approval-display';

const baseApproval: MessageApproval = {
  callId: 'call-1',
  toolName: 'wh_notify',
  host: 'hooks.example.com',
  params: { message: '发布完成', count: 2, urgent: true },
  token: 'signed-token-abc',
  expiresAt: Date.now() + 10 * 60 * 1000,
  status: 'pending',
};

describe('ApprovalCard 展示与交互 (TC07)', () => {
  const onConfirm = vi.fn();
  const onReject = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('1. 待确认态展示工具名、目标域名与每个参数的名称和值 (TC07-1)', () => {
    render(<ApprovalCard approval={baseApproval} onConfirm={onConfirm} onReject={onReject} />);

    expect(screen.getByText('wh_notify')).toBeInTheDocument();
    expect(screen.getByText('hooks.example.com')).toBeInTheDocument();
    expect(screen.getByText('message')).toBeInTheDocument();
    expect(screen.getByText('发布完成')).toBeInTheDocument();
    expect(screen.getByText('count')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText('urgent')).toBeInTheDocument();
    expect(screen.getByText('true')).toBeInTheDocument();
  });

  it('2. 点击「确认执行」调用 onConfirm 1 次且入参含调用 ID (TC07-2)', () => {
    render(<ApprovalCard approval={baseApproval} onConfirm={onConfirm} onReject={onReject} />);

    fireEvent.click(screen.getByRole('button', { name: '确认执行' }));

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith('call-1');
  });

  it('3. 快速连点「确认执行」两次只触发 1 次，按钮随即禁用 (TC07-3)', () => {
    render(<ApprovalCard approval={baseApproval} onConfirm={onConfirm} onReject={onReject} />);

    const button = screen.getByRole('button', { name: '确认执行' });
    fireEvent.click(button);
    fireEvent.click(button);

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '确认执行' })).toBeDisabled();
  });

  it('4. 点击「拒绝」调用 onReject 1 次且 onConfirm 为 0 次 (TC07-4)', () => {
    render(<ApprovalCard approval={baseApproval} onConfirm={onConfirm} onReject={onReject} />);

    fireEvent.click(screen.getByRole('button', { name: '拒绝' }));

    expect(onReject).toHaveBeenCalledTimes(1);
    expect(onReject).toHaveBeenCalledWith('call-1');
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('5. 已拒绝态展示「已拒绝」且不渲染确认与拒绝按钮 (TC07-5)', () => {
    render(
      <ApprovalCard
        approval={{ ...baseApproval, status: 'rejected' }}
        onConfirm={onConfirm}
        onReject={onReject}
      />
    );

    expect(screen.getByText('已拒绝')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认执行' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '拒绝' })).not.toBeInTheDocument();
  });

  it('6. 已失效态展示「已失效」与重新提出需求的提示，不渲染按钮 (TC07-6)', () => {
    render(
      <ApprovalCard
        approval={{ ...baseApproval, status: 'expired' }}
        onConfirm={onConfirm}
        onReject={onReject}
      />
    );

    expect(screen.getByText('已失效')).toBeInTheDocument();
    expect(screen.getByText(/重新提出需求/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认执行' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '拒绝' })).not.toBeInTheDocument();
  });

  it('7. 过期时间已过的待确认卡片渲染为已失效态 (TC07-7)', () => {
    render(
      <ApprovalCard
        approval={{ ...baseApproval, status: 'pending', expiresAt: Date.now() - 1000 }}
        onConfirm={onConfirm}
        onReject={onReject}
      />
    );

    expect(screen.getByText('已失效')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认执行' })).not.toBeInTheDocument();
  });

  it('8. 确认后状态回退为待确认，按钮解除禁用并可再次确认 (TC07-8)', () => {
    const { rerender } = render(
      <ApprovalCard approval={baseApproval} onConfirm={onConfirm} onReject={onReject} />
    );
    fireEvent.click(screen.getByRole('button', { name: '确认执行' }));
    rerender(
      <ApprovalCard
        approval={{ ...baseApproval, status: 'confirmed' }}
        onConfirm={onConfirm}
        onReject={onReject}
      />
    );
    rerender(<ApprovalCard approval={baseApproval} onConfirm={onConfirm} onReject={onReject} />);

    const button = screen.getByRole('button', { name: '确认执行' });
    expect(button).not.toBeDisabled();
    fireEvent.click(button);
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });

  it('9. 确认请求未发出（返回 skipped）时按钮解除禁用，可再次确认 (TC07-9)', async () => {
    onConfirm.mockReturnValueOnce('skipped');
    render(<ApprovalCard approval={baseApproval} onConfirm={onConfirm} onReject={onReject} />);

    fireEvent.click(screen.getByRole('button', { name: '确认执行' }));

    await waitFor(() => expect(screen.getByRole('button', { name: '确认执行' })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: '确认执行' }));
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });
});

  it('10. 已确认态提供「编辑并重发一条」显式入口，点击触发回调（终态锁定，ADR-0083）', () => {
    const onEditResend = vi.fn();
    render(
      <ApprovalCard
        approval={{ ...baseApproval, status: 'confirmed' }}
        onConfirm={vi.fn()}
        onReject={vi.fn()}
        onEditResend={onEditResend}
      />
    );
    const btn = screen.getByTestId('approval-edit-resend');
    fireEvent.click(btn);
    expect(onEditResend).toHaveBeenCalledTimes(1);
    // 显式提示会再发一条新消息，不留给用户猜
    expect(btn.textContent).toContain('再发一条新消息');
  });

describe('ApprovalCard MCP 标识、倒计时与窄屏热区（工单 05 / TC03）', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('携带 serverName 时展示 [MCP: Server] 徽标，渲染 10 分钟倒数计时并在到期后转已失效', () => {
    vi.useFakeTimers();
    const fixedNow = 1_700_000_000_000;
    vi.setSystemTime(fixedNow);

    const mcpApproval = {
      ...baseApproval,
      toolName: 'mcp_srv_1_write_value',
      serverName: '受控测试服务',
      host: 'mcp.example.com',
      expiresAt: fixedNow + 10 * 60 * 1000,
    } as MessageApproval & { serverName?: string };

    render(<ApprovalCard approval={mcpApproval} onConfirm={vi.fn()} onReject={vi.fn()} />);

    const card = screen.getByTestId('approval-card');
    expect(card.textContent).toContain('[MCP: 受控测试服务]');
    expect(screen.getByTestId('approval-countdown').textContent).toContain('10:00');

    // 推进 1 秒：倒计时减少
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId('approval-countdown').textContent).toContain('09:59');

    // 确认/拒绝按钮保持至少 44x44 热区类
    const rejectBtn = screen.getByTestId('approval-reject');
    const confirmBtn = screen.getByTestId('approval-confirm');
    expect(rejectBtn.className).toContain('min-h-[44px]');
    expect(rejectBtn.className).toContain('min-w-[44px]');
    expect(confirmBtn.className).toContain('min-h-[44px]');
    expect(confirmBtn.className).toContain('min-w-[44px]');

    // 推进超过 10 分钟：卡片转已失效
    act(() => {
      vi.advanceTimersByTime(10 * 60 * 1000 + 1000);
    });
    expect(card).toHaveAttribute('data-status', 'expired');
    expect(screen.getByText('已失效')).toBeInTheDocument();
  });

  it('MCP 审批参数规范化序列化超过 8,000 字符时渲染中文超限提示且不渲染「确认执行」按钮（TC10-5）', () => {
    const oversizedApproval = {
      ...baseApproval,
      toolName: 'mcp_srv_1_write_value',
      serverName: '受控测试服务',
      host: 'mcp.example.com',
      // {"v":"..."} 为 8 字符，总数 8,001
      params: { v: 'a'.repeat(8001 - 8) },
    } as MessageApproval & { serverName?: string };

    render(<ApprovalCard approval={oversizedApproval} onConfirm={vi.fn()} onReject={vi.fn()} />);

    const hint = screen.getByTestId('approval-param-limit-error');
    expect(hint.textContent).toContain('8,000');
    expect(screen.queryByRole('button', { name: '确认执行' })).not.toBeInTheDocument();
  });

  it('飞书 text 消息展示所见即所得正文预览，而非原始 JSON 参数（只读）', () => {
    const feishuApproval = {
      ...baseApproval,
      toolName: 'wh_feishu_bot',
      host: 'open.feishu.cn',
      params: { msg_type: 'text', content: JSON.stringify({ text: '【报告】\n结论一\nhttps://app.example.com/chat?historyId=c&artifactId=a' }) },
    };
    render(<ApprovalCard approval={feishuApproval} onConfirm={vi.fn()} onReject={vi.fn()} />);
    const preview = screen.getByTestId('approval-preview-text');
    expect(preview.textContent).toContain('【报告】');
    expect(preview.textContent).toContain('结论一');
    // 不再展示原始 msg_type/content JSON
    expect(screen.queryByText('msg_type')).not.toBeInTheDocument();
    // 无可编辑输入框
    expect(preview.querySelector('input, textarea')).toBeNull();
  });

  it('Webhook URL token 脱敏：保留前 4 位，其余打码', () => {
    expect(redactWebhookToken('https://open.feishu.cn/open-apis/bot/v2/hook/1a47edf9-1234-5678'))
      .toBe('https://open.feishu.cn/open-apis/bot/v2/hook/1a47****');
    expect(redactWebhookToken('https://example.com/hook/abcdef12'))
      .toBe('https://example.com/hook/abcd****');
  });
});

describe('ApprovalCard 单卡闭环 (A1) 与飞书就地编辑/补发 (B1 / ADR-0092)', () => {
  const feishuPending: MessageApproval = {
    callId: 'call-f1',
    toolName: 'wh_feishu_bot',
    toolDisplayName: '飞书群机器人',
    host: 'open.feishu.cn',
    params: { msg_type: 'text', content: JSON.stringify({ text: '【报告】\n初始飞书正文' }) },
    token: 'tok-feishu',
    expiresAt: Date.now() + 10 * 60 * 1000,
    status: 'pending',
  };

  it('待确认态展示中文工具名、发前编辑改稿后确认传递 editedText，清空正文禁用确认', () => {
    const onConfirm = vi.fn();
    render(<ApprovalCard approval={feishuPending} onConfirm={onConfirm} onReject={vi.fn()} />);

    expect(screen.getByText('飞书群机器人')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('approval-edit-inline'));
    const textarea = screen.getByTestId('approval-edit-textarea') as HTMLTextAreaElement;
    expect(textarea.value).toBe('【报告】\n初始飞书正文');
    expect(screen.getByTestId('approval-edit-bytes').textContent).toContain('/ 20 KB');

    // 清空文本，即使切回完成编辑，确认按钮仍禁用（防绕过 Bug 回归）
    fireEvent.change(textarea, { target: { value: '   ' } });
    expect(screen.getByTestId('approval-confirm')).toBeDisabled();
    fireEvent.click(screen.getByTestId('approval-edit-inline'));
    expect(screen.getByTestId('approval-edit-empty-warning')).toBeInTheDocument();
    expect(screen.getByTestId('approval-confirm')).toBeDisabled();

    // 恢复编辑后填写超 20 KB 同样禁用
    fireEvent.click(screen.getByTestId('approval-edit-inline'));
    const textareaAgain = screen.getByTestId('approval-edit-textarea');
    fireEvent.change(textareaAgain, { target: { value: '超'.repeat(7000) } });
    expect(screen.getByTestId('approval-confirm')).toBeDisabled();

    // 改为合法正文后点确认，传递 { editedText }
    fireEvent.change(textareaAgain, { target: { value: '【报告】\n人工微调正文' } });
    expect(screen.getByTestId('approval-confirm')).not.toBeDisabled();
    fireEvent.click(screen.getByTestId('approval-confirm'));
    expect(onConfirm).toHaveBeenCalledWith('call-f1', { editedText: '【报告】\n人工微调正文' });
  });

  it('单卡成功回执：展示人话回执、时间与耗时，折叠正文与技术详情，并支持卡内带原文补发或让 AI 改写', async () => {
    const onResendFeishu = vi.fn(async () => ({ ok: true, summary: '调用成功 (HTTP 200)' }));
    const onEditResend = vi.fn();
    const succeededApproval: MessageApproval = {
      ...feishuPending,
      status: 'confirmed',
      execution: {
        state: 'succeeded',
        summary: '调用成功 (HTTP 200)',
        durationMs: 420,
        completedAt: new Date(2026, 11, 15, 16, 8).getTime(),
        sentText: '【报告】\n已发送终稿正文',
      },
    };

    render(
      <ApprovalCard
        approval={succeededApproval}
        onConfirm={vi.fn()}
        onReject={vi.fn()}
        onResendFeishu={onResendFeishu}
        onEditResend={onEditResend}
      />
    );

    const receipt = screen.getByTestId('approval-receipt');
    expect(receipt.textContent).toContain('已发送到「飞书群机器人」');
    expect(receipt.textContent).toContain('0.4s');
    // 正文与技术详情默认折叠
    expect(screen.queryByTestId('approval-sent-content')).not.toBeInTheDocument();
    expect(screen.queryByTestId('approval-tech-details')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('approval-toggle-content'));
    expect(screen.getByTestId('approval-sent-content').textContent).toContain('已发送终稿正文');
    fireEvent.click(screen.getByTestId('approval-toggle-tech'));
    expect(screen.getByTestId('approval-tech-details').textContent).toContain('wh_feishu_bot');

    // 打开补发编辑面板：显式警示不覆盖旧消息、预填已发送正文
    fireEvent.click(screen.getByTestId('approval-edit-resend'));
    const panel = screen.getByTestId('approval-resend-panel');
    expect(panel.textContent).toContain('不会覆盖已送达的那条');
    const resendInput = screen.getByTestId('approval-resend-textarea') as HTMLTextAreaElement;
    expect(resendInput.value).toBe('【报告】\n已发送终稿正文');

    // 让 AI 重新改写触发 onEditResend
    fireEvent.click(screen.getByTestId('approval-ask-ai-rewrite'));
    expect(onEditResend).toHaveBeenCalledTimes(1);

    // 提交直发补发
    fireEvent.change(resendInput, { target: { value: '【报告】\n直发补发新版' } });
    fireEvent.click(screen.getByTestId('approval-resend-submit'));
    await waitFor(() => expect(onResendFeishu).toHaveBeenCalledWith('【报告】\n直发补发新版'));
  });

  it('单卡失败回执直接展示人话失败原因并提供直发重发', () => {
    const failedApproval: MessageApproval = {
      ...feishuPending,
      status: 'confirmed',
      execution: {
        state: 'failed',
        summary: '飞书机器人安全设置「自定义关键词」未命中',
        durationMs: 180,
        completedAt: Date.now(),
        sentText: '缺关键词的文本',
      },
    };
    render(
      <ApprovalCard
        approval={failedApproval}
        onConfirm={vi.fn()}
        onReject={vi.fn()}
        onResendFeishu={vi.fn(async () => ({ ok: true, summary: 'ok' }))}
      />
    );
    const receipt = screen.getByTestId('approval-receipt');
    expect(receipt.textContent).toContain('发送到「飞书群机器人」失败');
    expect(receipt.textContent).toContain('自定义关键词');
    expect(screen.getByTestId('approval-edit-resend').textContent).toContain('修改并重新发送');
  });

  it('耗时 0ms 与 1024 字节格式化边界精确渲染', () => {
    // 1. 待确认态恰等于 1024 字节时显示 KB 而非 B（验证 < 1024 边界）
    const baseTextLen = Buffer.byteLength(
      JSON.stringify({ msg_type: 'text', content: JSON.stringify({ text: '' }) }),
      'utf8'
    );
    const exactKbApproval: MessageApproval = {
      ...feishuPending,
      params: { msg_type: 'text', content: JSON.stringify({ text: 'a'.repeat(1024 - baseTextLen) }) },
    };
    render(<ApprovalCard approval={exactKbApproval} onConfirm={vi.fn()} onReject={vi.fn()} />);
    fireEvent.click(screen.getByTestId('approval-edit-inline'));
    expect(screen.getByTestId('approval-edit-bytes').textContent).toBe('1.0 KB / 20 KB');

    // 2. 已确认态：completedAt / durationMs 为 0 与缺失态均安全显示
    render(
      <ApprovalCard
        approval={{
          ...feishuPending,
          status: 'confirmed',
          execution: {
            state: 'succeeded',
            summary: '调用成功',
            durationMs: 0,
            completedAt: new Date(2026, 11, 15, 9, 5).getTime(),
            sentText: '短',
          },
          resends: [{ id: 'r1', status: 'succeeded', text: '补发', sentAt: Number.NaN }],
        }}
        onConfirm={vi.fn()}
        onReject={vi.fn()}
      />
    );
    const receipts = screen.getAllByTestId('approval-receipt');
    expect(receipts[0].textContent).toContain('09:05');
    expect(receipts[0].textContent).toContain('耗时 0.0s');
    // 非法 NaN 时间戳应返回空（不得渲染出 NaN:NaN）
    const resendRecord = screen.getByTestId('approval-resend-record');
    expect(resendRecord.textContent).not.toContain('NaN');
  });

  it('连接器建文档成功回执展示真实摘要，摘要为空时回退为已创建文案且不显示群重发按钮', () => {
    const { rerender } = render(
      <ApprovalCard
        approval={{
          ...baseApproval,
          toolName: 'feishu_create_doc',
          host: 'open.feishu.cn',
          params: { title: '周报', markdown: '正文' },
          status: 'confirmed',
          execution: { state: 'succeeded', summary: '已创建飞书云文档', durationMs: 1200, completedAt: Date.now() },
        }}
        onConfirm={vi.fn()}
        onReject={vi.fn()}
      />
    );
    expect(screen.getByTestId('approval-receipt').textContent).toContain('已创建飞书云文档');
    expect(screen.getByTestId('approval-receipt').textContent).not.toContain('已发送到');
    expect(screen.queryByTestId('approval-edit-resend')).not.toBeInTheDocument();

    rerender(
      <ApprovalCard
        approval={{
          ...baseApproval,
          toolName: 'feishu_create_doc',
          host: 'open.feishu.cn',
          params: { title: '周报', markdown: '正文' },
          status: 'confirmed',
          execution: { state: 'succeeded', summary: '   ', durationMs: 1200, completedAt: Date.now() },
        }}
        onConfirm={vi.fn()}
        onReject={vi.fn()}
      />
    );
    expect(screen.getByTestId('approval-receipt').textContent).toContain('已创建「feishu_create_doc」');
  });

  it('F4: params 含 markdown 字段的普通 Webhook 工具不误判为连接器（保留原回执文案与补发入口）', () => {
    render(
      <ApprovalCard
        approval={{
          ...baseApproval,
          params: { markdown: '普通 Webhook 消息内容' },
          status: 'confirmed',
          execution: { state: 'succeeded', summary: '发送成功', completedAt: Date.now() },
        }}
        onConfirm={vi.fn()}
        onReject={vi.fn()}
        onEditResend={vi.fn()}
      />
    );
    expect(screen.getByTestId('approval-receipt').textContent).toContain('已发送到');
    expect(screen.getByTestId('approval-edit-resend')).toBeInTheDocument();
  });
});
