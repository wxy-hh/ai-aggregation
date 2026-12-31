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


describe('buildCopilotContext 跳过空白片段与字段过滤（防 || / > 变异）', () => {
  it('pillars/elements/lifeDimensions/tenGodDomains 含空白标签或空白干支柱时剔除该片段；亮点与提醒全空白时不产生空「亮点总结：」前缀', () => {
    const r = {
      profile: { genderLabel: '乾造（男命）' },
      pillars: [
        { label: '年柱', stem: '辛', branch: '巳' },
        { label: '   ', stem: ' ', branch: '' },
        { label: '', stem: '', branch: '' },
      ],
      elements: [{ label: '木', value: 30 }, { label: '', value: '' }, { label: '   ', value: '' }],
      lifeDimensions: [{ label: '事业', level: 'strong' }, { label: '  ', level: 'caution' }, { label: '', level: 'steady' }],
      tenGodDomains: [{ label: '财星', value: 2 }, { label: '', value: 5 }, { label: '   ', value: 1 }],
      lifeDimensionHighlights: { strength: '   ', caution: '。。 ' },
    } as unknown as Parameters<typeof buildCopilotContext>[0];
    const ctx = buildCopilotContext(r);
    expect(ctx).toContain('四柱：年柱:辛巳');
    expect(ctx).not.toContain('，，');
    expect(ctx).toContain('五行能量：木30');
    expect(ctx).toContain('人生五维：事业较强');
    expect(ctx).toContain('十神五域：财星2');
    // strength 为纯空白 -> 不出「亮点总结：」；caution 去尾句号后为空串但原始非空 -> 输出去空后的 trim 值
    expect(ctx).not.toContain('亮点总结：');
  });
});

it('buildSummaryLine 性别标签非空时保留原称谓，空白时回退「八字」；四柱非空时不回退「待补充」（消 || 与 && 分支）', () => {
  const r = {
    profile: { genderLabel: '乾造（男命）' },
    pillars: [{ label: '年柱', stem: '辛', branch: '巳' }],
    elements: [],
  } as unknown as Parameters<typeof buildCopilotContext>[0];
  const ctx1 = buildCopilotContext(r);
  expect(ctx1).toContain('盘面摘要：乾造（男命）；四柱：年柱:辛巳');
  expect(ctx1).not.toContain('待补充');

  const r2 = { ...r, profile: { genderLabel: '   ' }, pillars: [] } as unknown as Parameters<typeof buildCopilotContext>[0];
  const ctx2 = buildCopilotContext(r2);
  expect(ctx2).toContain('盘面摘要：八字；四柱：待补充');
});

describe('AICoPilotConversation 停止与错误分支（消 AbortError && 变异）', () => {
  beforeEach(() => clearCopilotMemory());
  afterEach(cleanup);

  it('非 AbortError 的普通 Error（name="TypeError"）失败仍走错误展示分支，不被误判为用户停止', async () => {
    const { authFetch } = await import('@/lib/api/client');
    const mockErr = Object.assign(new Error('配额不足请稍后再试'), { name: 'TypeError' });
    vi.mocked(authFetch).mockRejectedValueOnce(mockErr);
    render(<AICoPilotConversation report={report} sessionKey="abort-err-test-1" />);
    const input = screen.getByPlaceholderText(/输入你的追问/);
    fireEvent.change(input, { target: { value: '帮我看事业' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => {
      expect(document.body.textContent).toContain('配额不足请稍后再试');
    });
    expect(document.body.textContent).toContain('本次追问暂时失败');
  });

  it('抛 name="AbortError" 但非 Error 实例（普通对象）时不满足 instanceof Error，仍走失败分支（杀 || 变异）', async () => {
    const { authFetch } = await import('@/lib/api/client');
    const abortLike = { name: 'AbortError', message: 'aborted' };
    vi.mocked(authFetch).mockRejectedValueOnce(abortLike as never);
    render(<AICoPilotConversation report={report} sessionKey="abort-obj-test-2" />);
    const input = screen.getByPlaceholderText(/输入你的追问/);
    fireEvent.change(input, { target: { value: '帮我看财运' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await new Promise((r) => setTimeout(r, 60));
    await waitFor(() => expect(document.body.textContent).toContain('本次追问暂时失败'));
  });
});

it('REVIEW-US3：八字输入坞上方展示计费说明小字「对话仅保留在当前页面 · 每次提问按账号额度计费」', () => {
  render(<AICoPilotConversation report={report} sessionKey="hint-assert" />);
  const hint = screen.getByText('对话仅保留在当前页面 · 每次提问按账号额度计费');
  expect(hint).toBeTruthy();
  expect(hint.className).toContain('text-[11px]');
});

describe('失败轮次不进入历史', () => {
  beforeEach(() => clearCopilotMemory());
  afterEach(cleanup);

  async function send(text: string) {
    fireEvent.change(screen.getByPlaceholderText(/输入你的追问/), { target: { value: text } });
    await waitFor(() => expect(screen.getByRole('button', { name: /发送/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /发送/ }));
  }

  it('请求失败与空回答的问答对都被剔除，成功轮次保留', async () => {
    const { authFetch } = await import('@/lib/api/client');
    const { consumeChatResponse } = await import('@/lib/utils/chat-stream');
    const fetchMock = vi.mocked(authFetch);
    fetchMock.mockClear();
    render(<AICoPilotConversation report={report} sessionKey="s-fail" />);

    await send('成功的问题');
    await waitFor(() => expect(screen.getByText(/生于酉月/)).toBeInTheDocument());

    fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({ error: '额度不足' }), { status: 402 }));
    await send('失败的问题');
    await waitFor(() => expect(screen.getByText(/本次追问暂时失败：额度不足/)).toBeInTheDocument());

    vi.mocked(consumeChatResponse).mockImplementationOnce(async () => {});
    await send('空回答的问题');
    await waitFor(() => expect(screen.getByText(/没有返回内容/)).toBeInTheDocument());

    await send('最后的问题');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    const body = JSON.parse((fetchMock.mock.calls[3][1] as RequestInit).body as string);
    expect(body.history).toEqual([
      { role: 'user', content: '成功的问题' },
      { role: 'assistant', content: '你的日主是乙木，生于酉月。' },
    ]);
  });
});
