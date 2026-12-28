import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AICoPilotConversation } from './ai-copilot-conversation';
import { clearCopilotMemory } from '@/lib/destiny/bazi-copilot-memory';
import type { DestinyReport } from '../types';

vi.mock('@/lib/api/client', () => ({
  authFetch: vi.fn(async () => {
    const enc = new TextEncoder();
    return new Response(new ReadableStream({
      start(c) {
        c.enqueue(enc.encode('data: {"type":"text-delta","text":"你的日主是乙木"}\n\n'));
        c.enqueue(enc.encode('data: {"type":"done"}\n\n'));
        c.close();
      },
    }), { status: 200 });
  }),
}));

vi.mock('@/lib/utils/chat-stream', () => ({
  consumeChatResponse: vi.fn(async (_res: Response, cb: { onChunk: (s: string) => void }) => {
    cb.onChunk('你的日主是乙木，生于酉月。');
  }),
}));

const report = {
  profile: { name: '张三', genderLabel: '乾造', birthText: '1993年10月1日 09:31', locationText: '上海' },
  pillars: [{ label: '日柱', stem: '乙', branch: '卯', element: 'wood', tooltip: '' }],
  elements: [], tenGods: [],
  baziBasis: {
    originalInput: { name: '张三', gender: 'male', calendarType: 'solar', birthDate: { year: 1993, month: 10, day: 1 }, birthTime: { hour: '09', minute: '31' }, location: { name: '上海', lat: 31.23, lon: 121.47 } },
  },
} as unknown as DestinyReport;

describe('AICoPilotConversation 页面级对话保留（US-9）', () => {
  beforeEach(() => clearCopilotMemory());
  afterEach(cleanup);

  it('同一 sessionKey 卸载后重新挂载保留前文，且第二次请求带上了第一轮历史；换 sessionKey 不保留', async () => {
    const { authFetch } = await import('@/lib/api/client');
    const { unmount } = render(<AICoPilotConversation report={report} sessionKey="s-1" />);

    fireEvent.change(screen.getByPlaceholderText(/输入你的追问/), { target: { value: '我日主是什么' } });
    fireEvent.click(screen.getByRole('button', { name: /发送/ }));

    await waitFor(() => expect(screen.getByText(/你的日主是乙木/)).toBeInTheDocument());
    unmount();

    // 模拟关闭抽屉后再次从大运卡打开（同一 sessionKey）
    render(<AICoPilotConversation report={report} sessionKey="s-1" />);
    expect(screen.getByText('我日主是什么')).toBeInTheDocument();
    expect(screen.getByText(/你的日主是乙木/)).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(/输入你的追问/), { target: { value: '那适合什么颜色' } });
    fireEvent.click(screen.getByRole('button', { name: /发送/ }));
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(2));
    const secondBody = JSON.parse((vi.mocked(authFetch).mock.calls[1][1] as RequestInit).body as string);
    expect(secondBody.history).toEqual([
      { role: 'user', content: '我日主是什么' },
      { role: 'assistant', content: '你的日主是乙木，生于酉月。' },
    ]);
    expect(secondBody.discipline).toBe('bazi');
    expect(secondBody).not.toHaveProperty('report');

    cleanup();
    // 换命盘 sessionKey：前文不跨盘保留
    render(<AICoPilotConversation report={report} sessionKey="s-2" />);
    expect(screen.queryByText('我日主是什么')).not.toBeInTheDocument();
  });
});

import { buildCopilotContext } from './ai-copilot-conversation';
import { writeCopilotMemory } from '@/lib/destiny/bazi-copilot-memory';

describe('AICoPilotConversation 边界与回退断言', () => {
  beforeEach(() => clearCopilotMemory());
  afterEach(cleanup);

  it('buildCopilotContext 把 strong/caution/steady 分别映射为较强/需留意/平稳', () => {
    const r = {
      ...report,
      lifeDimensions: [
        { key: 'career', label: '事业', level: 'strong' },
        { key: 'love', label: '感情', level: 'caution' },
        { key: 'wealth', label: '财运', level: 'steady' },
      ],
    } as unknown as DestinyReport;
    const ctx = buildCopilotContext(r);
    expect(ctx).toContain('事业较强');
    expect(ctx).toContain('感情需留意');
    expect(ctx).toContain('财运平稳');
    expect(ctx).not.toContain('。');
    expect(ctx).not.toContain('=');
  });

  it('记忆为空数组时显示欢迎语；切换到有记忆的 sessionKey 恢复该会话、切换到空记忆数组会话显示欢迎语', () => {
    writeCopilotMemory('empty-key', []);
    const { unmount, rerender } = render(<AICoPilotConversation report={report} sessionKey="empty-key" />);
    expect(screen.getByText(/我是你的命理顾问/)).toBeInTheDocument();

    writeCopilotMemory('full-key', [
      { id: 'u1', role: 'user', content: '第二会话的问题', status: 'complete' },
      { id: 'a1', role: 'assistant', content: '第二会话的回答', status: 'complete' },
    ]);
    rerender(<AICoPilotConversation report={report} sessionKey="full-key" />);
    expect(screen.getByText('第二会话的问题')).toBeInTheDocument();
    expect(screen.getByText('第二会话的回答')).toBeInTheDocument();

    rerender(<AICoPilotConversation report={report} sessionKey="empty-key" />);
    expect(screen.queryByText('第二会话的问题')).not.toBeInTheDocument();
    expect(screen.getByText(/我是你的命理顾问/)).toBeInTheDocument();
    unmount();
  });

  it('queuedQuestion.text 为空字符串（rawQuestion 为 ""）时不回落到输入框草稿、不发起请求；超长草稿截断到 1000 字', async () => {
    const { authFetch } = await import('@/lib/api/client');
    vi.mocked(authFetch).mockClear();
    const { rerender } = render(
      <AICoPilotConversation report={report} sessionKey="s-x" queuedQuestion={{ id: 1, text: '' }} />
    );
    fireEvent.change(screen.getByPlaceholderText(/输入你的追问/), { target: { value: '手动输入的草稿' } });
    // 触发新 id 的空 queuedQuestion
    rerender(
      <AICoPilotConversation report={report} sessionKey="s-x" queuedQuestion={{ id: 2, text: '' }} />
    );
    await new Promise((r) => setTimeout(r, 100));
    expect(authFetch).not.toHaveBeenCalled();

    // 输入超过 1000 字发送时被截断为 1000 字
    fireEvent.change(screen.getByPlaceholderText(/输入你的追问/), { target: { value: '长'.repeat(1050) } });
    fireEvent.click(screen.getByRole('button', { name: /发送/ }));
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(1));
    const body = JSON.parse((vi.mocked(authFetch).mock.calls[0][1] as RequestInit).body as string);
    expect(body.question.length).toBe(1000);
  });
});
