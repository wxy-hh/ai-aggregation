import { describe, it, expect } from 'vitest';
import {
  FEISHU_DRAFT_MAX_BYTES,
  applyEditedFeishuParams,
  extractApprovalPreviewText,
  isFeishuEditableApproval,
  isFeishuHostClient,
  measureFeishuDraftPayloadBytes,
  sanitizeInterruptedApprovals,
  type MessageApproval,
} from './approval-display';

function makeApproval(overrides: Partial<MessageApproval> = {}): MessageApproval {
  return {
    callId: 'c1',
    toolName: 'wh_feishu_bot',
    toolDisplayName: '飞书群机器人',
    host: 'open.feishu.cn',
    params: { msg_type: 'text', content: JSON.stringify({ text: '原始摘要正文' }) },
    token: 'tok-1',
    expiresAt: Date.now() + 60_000,
    status: 'pending',
    ...overrides,
  };
}

describe('approval-display 纯函数与状态收敛 (ADR-0092)', () => {
  it('isFeishuHostClient 识别飞书/Lark 官方域名及子域，拒绝第三方域名与空串', () => {
    expect(isFeishuHostClient('open.feishu.cn')).toBe(true);
    expect(isFeishuHostClient(' OPEN.LARKSUITE.COM ')).toBe(true);
    expect(isFeishuHostClient('bot.open.feishu.cn')).toBe(true);
    expect(isFeishuHostClient('hooks.example.com')).toBe(false);
    expect(isFeishuHostClient('')).toBe(false);
  });

  it('extractApprovalPreviewText 兼容 content JSON 与飞书 plain_text 模板', () => {
    expect(
      extractApprovalPreviewText({ msg_type: 'text', content: JSON.stringify({ text: '要点1' }) })
    ).toBe('要点1');
    expect(extractApprovalPreviewText({ content: JSON.stringify({ text: '' }) })).toBeNull();
    expect(extractApprovalPreviewText({ content: '非JSON字符串' })).toBeNull();
    expect(extractApprovalPreviewText({ text: '纯文本通知' }, 'open.feishu.cn')).toBe('纯文本通知');
    expect(extractApprovalPreviewText({ text: '非飞书通知' }, 'hooks.example.com')).toBeNull();
  });

  it('isFeishuEditableApproval 对非 MCP 飞书纯文本开放，对 MCP 与第三方拒绝', () => {
    expect(isFeishuEditableApproval(makeApproval())).toBe(true);
    expect(
      isFeishuEditableApproval(makeApproval({ params: { text: '纯文本' } }))
    ).toBe(true);
    expect(
      isFeishuEditableApproval(makeApproval({ serverName: '远程MCP' }))
    ).toBe(false);
    expect(
      isFeishuEditableApproval(makeApproval({ host: 'hooks.example.com' }))
    ).toBe(false);
    expect(
      isFeishuEditableApproval(makeApproval({ params: { card: { title: 'x' } } }))
    ).toBe(false);
  });

  it('applyEditedFeishuParams 保留载体形态且 measureFeishuDraftPayloadBytes 按 UTF-8 计数', () => {
    const editedContent = applyEditedFeishuParams(
      { msg_type: 'text', content: JSON.stringify({ text: '旧正文' }), extra: 1 },
      '新正文'
    );
    expect(editedContent).toEqual({
      msg_type: 'text',
      content: JSON.stringify({ text: '新正文' }),
      extra: 1,
    });

    const editedPlain = applyEditedFeishuParams({ text: '旧文本' }, '新文本');
    expect(editedPlain).toEqual({ text: '新文本' });

    const bytes = measureFeishuDraftPayloadBytes({ msg_type: 'text', content: '{"text":""}' }, '汉字');
    expect(bytes).toBe(
      Buffer.byteLength(
        JSON.stringify({ msg_type: 'text', content: JSON.stringify({ text: '汉字' }) }),
        'utf8'
      )
    );
    expect(FEISHU_DRAFT_MAX_BYTES).toBe(20 * 1024);
  });

  it('sanitizeInterruptedApprovals 把残留 executing 执行态与补发记录收敛为 failed，无残留返回原引用', () => {
    const clean = [
      { id: 'u1' },
      {
        id: 'a1',
        approval: makeApproval({
          status: 'confirmed',
          execution: { state: 'succeeded', summary: '成功' },
        }),
      },
    ];
    expect(sanitizeInterruptedApprovals(clean)).toBe(clean);

    const dirty = [
      {
        id: 'a1',
        approval: makeApproval({
          status: 'confirmed',
          execution: { state: 'executing', sentText: '正文' },
          resends: [{ id: 'r1', status: 'executing', text: '重发', sentAt: 1 }],
        }),
      },
    ];
    const sanitized = sanitizeInterruptedApprovals(dirty);
    expect(sanitized).not.toBe(dirty);
    expect(sanitized[0].approval?.execution?.state).toBe('failed');
    expect(sanitized[0].approval?.execution?.summary).toContain('页面刷新前未收到最终结果');
    expect(sanitized[0].approval?.resends?.[0].status).toBe('failed');
    expect(sanitized[0].approval?.resends?.[0].summary).toContain('页面刷新前未收到最终结果');
  });
});
