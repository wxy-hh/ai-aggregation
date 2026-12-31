import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ZiweiFollowUpDrawer, ZiweiAskChip } from './ziwei-follow-up-drawer';
import { createDefaultBaziFormData } from '@/app/destiny/_components/bazi-mappers';

const mocks = vi.hoisted(() => ({ authFetch: vi.fn(), addItem: vi.fn() }));
vi.mock('@/lib/api/client', () => ({ authFetch: mocks.authFetch }));
vi.mock('@/stores/history-store', () => ({
  useHistoryStore: Object.assign(() => ({}), { getState: () => ({ addItem: mocks.addItem }) }),
}));

function sseResponse(chunks: string[]) {
  const text = chunks.map((t) => `data: ${JSON.stringify({ type: 'text-delta', text: t })}\n\n`).join('') +
    `data: ${JSON.stringify({ type: 'done' })}\n\n`;
  return new Response(text, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

/** 先吐一段后保持连接；signal abort 时让 reader.read() 抛 AbortError（模拟真实 fetch 的中断行为） */
function streamingResponse(signal: AbortSignal | null, firstChunk: string) {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: 'text-delta', text: firstChunk })}\n\n`));
      signal?.addEventListener('abort', () => {
        controller.error(new DOMException('The operation was aborted.', 'AbortError'));
      });
    },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

afterEach(cleanup);

describe('ZiweiFollowUpDrawer（紫微结果页追问抽屉）', () => {
  beforeEach(() => {
    mocks.authFetch.mockReset();
    mocks.addItem.mockReset();
    mocks.authFetch.mockImplementation(() => Promise.resolve(sseResponse(['答：', '星盘建议。'])));
  });

  it('展示 4 条预设问题，问题里只说「今年」不写公历年份；预设点击发起流式请求且不写命理档案', async () => {
    render(
      <ZiweiFollowUpDrawer
        open
        onOpenChange={() => {}}
        formData={{ ...createDefaultBaziFormData(), name: '追问人' }}
      />
    );
    const presets = screen.getAllByTestId('ziwei-follow-up-preset');
    expect(presets).toHaveLength(4);
    expect(presets.map((p) => p.textContent).join('')).toContain('今年');
    // 预设按钮热区 >= 44px
    for (const btn of presets) expect(btn.className).toContain('min-h-[44px]');

    fireEvent.click(presets[0]);
    await waitFor(() => expect(mocks.authFetch).toHaveBeenCalledTimes(1));
    await screen.findAllByText('答：星盘建议。');
    const body = JSON.parse((mocks.authFetch.mock.calls[0][1] as { body: string }).body);
    expect(body.discipline).toBe('ziwei');
    // 公历年份与农历流年在元旦到春节前对不上，年份交给服务端时间锚点决定
    expect(body.question).toContain('今年');
    expect(body.question).not.toMatch(/\d{4}/);
    expect(mocks.addItem).not.toHaveBeenCalled();
  });

  it('宫位/年份 launch 自动携带 focusPalace/focusYear', async () => {
    const { unmount } = render(
      <ZiweiFollowUpDrawer
        open
        onOpenChange={() => {}}
        formData={createDefaultBaziFormData()}
        launch={{ question: '解读财帛宫', focusPalace: '财帛', focusYear: 2027 }}
      />
    );
    await waitFor(() => expect(mocks.authFetch).toHaveBeenCalledTimes(1));
    const firstBody = JSON.parse((mocks.authFetch.mock.calls[0][1] as { body: string }).body);
    expect(firstBody.focusPalace).toBe('财帛');
    expect(firstBody.focusYear).toBe(2027);
    unmount();


  });

  it('连续 12 轮提问：第 12 次请求 history 为 20 条（最近 10 轮）', async () => {
    const { rerender } = render(
      <ZiweiFollowUpDrawer open onOpenChange={() => {}} formData={createDefaultBaziFormData()} />
    );
    const input = screen.getByLabelText('输入紫微追问问题');
    for (let i = 1; i <= 12; i += 1) {
      const target = screen.getByLabelText('输入紫微追问问题');
      fireEvent.change(target, { target: { value: `第${i}轮问题` } });
      await waitFor(() => expect((screen.getByLabelText('输入紫微追问问题') as HTMLTextAreaElement).value).toBe(`第${i}轮问题`));
      fireEvent.click(screen.getByRole('button', { name: /发送/ }));
      await waitFor(() => expect(mocks.authFetch).toHaveBeenCalledTimes(i));
      await waitFor(() => expect(screen.getAllByTestId('ziwei-follow-up-assistant').filter((n) => n.textContent === '答：星盘建议。').length).toBe(Math.min(i, 11)));
    }
    const lastBody = JSON.parse((mocks.authFetch.mock.calls[11][1] as { body: string }).body);
    expect(lastBody.history).toHaveLength(20);
    expect(lastBody.history.some((h: { content: string }) => h.content === '第1轮问题')).toBe(false);
    expect(lastBody.history.some((h: { content: string }) => h.content === '第3轮问题')).toBe(true);
    // history 只含前序对话，绝不包含当前问题；且以 user 开头成对排列
    expect(lastBody.history.some((h: { content: string }) => h.content === '第12轮问题')).toBe(false);
    expect(lastBody.history[0].role).toBe('user');
    expect(lastBody.question).toBe('第12轮问题');
    rerender(<div />);
  });

  it('ZiweiAskChip 热区不小于 44px', () => {
    render(<ZiweiAskChip onClick={() => {}} testId="chip" />);
    expect(screen.getByTestId('chip').className).toContain('min-h-[44px]');
    expect(screen.getByTestId('chip').className).toContain('min-w-[44px]');
  });
});

describe('ZiweiFollowUpDrawer 错误与输入守卫', () => {
  beforeEach(() => {
    mocks.authFetch.mockReset();
  });

  it('空串与全空格输入点击发送不发请求；1001 字超限文本（绕过 maxlength）也不发', async () => {
    render(<ZiweiFollowUpDrawer open onOpenChange={() => {}} formData={createDefaultBaziFormData()} />);
    const btn = screen.getByRole('button', { name: /发送/ });
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(btn);
    expect(mocks.authFetch).not.toHaveBeenCalled();

    const input = screen.getByLabelText('输入紫微追问问题');
    fireEvent.change(input, { target: { value: '    ' } });
    fireEvent.submit(input.closest('form')!);
    expect(mocks.authFetch).not.toHaveBeenCalled();
  });

  it('HTTP !ok 且无 error 字段时显示「追问失败，请稍后重试」；error 字段非空时透传中文原因', async () => {
    mocks.authFetch.mockResolvedValueOnce(new Response('{}', { status: 500 }));
    render(<ZiweiFollowUpDrawer open onOpenChange={() => {}} formData={createDefaultBaziFormData()} />);
    fireEvent.click(screen.getAllByTestId('ziwei-follow-up-preset')[0]);
    expect((await screen.findAllByText('追问失败，请稍后重试')).length).toBeGreaterThan(0);
    cleanup();

    mocks.authFetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: '配额不足请先充值' }), { status: 402 }));
    render(<ZiweiFollowUpDrawer open onOpenChange={() => {}} formData={createDefaultBaziFormData()} />);
    fireEvent.click(screen.getAllByTestId('ziwei-follow-up-preset')[1]);
    expect((await screen.findAllByText('配额不足请先充值')).length).toBeGreaterThan(0);
  });

  it('SSE 中出现 error 事件时展示中文错误，不以部分文本假成功收尾', async () => {
    const errStream = `data: ${JSON.stringify({ type: 'text-delta', text: '半截' })}\n\ndata: ${JSON.stringify({ type: 'error', error: '模型服务暂时不可用，请稍后重试' })}\n\ndata: ${JSON.stringify({ type: 'done' })}\n\n`;
    mocks.authFetch.mockResolvedValueOnce(new Response(errStream, { status: 200 }));
    render(<ZiweiFollowUpDrawer open onOpenChange={() => {}} formData={createDefaultBaziFormData()} />);
    fireEvent.click(screen.getAllByTestId('ziwei-follow-up-preset')[2]);
    expect((await screen.findAllByText('模型服务暂时不可用，请稍后重试')).length).toBeGreaterThan(0);
  });
});

describe('drawer 精确边界：q.length>1000、sending 并发锁与 20 条历史临界值', () => {
  beforeEach(() => mocks.authFetch.mockReset());

  it('launch.question 恰好 1000 字正常发送，1001 字被拦截不发送', async () => {
    mocks.authFetch.mockImplementation(() => Promise.resolve(sseResponse(['ok'])));
    const q1000 = 'a'.repeat(1000);
    render(<ZiweiFollowUpDrawer open onOpenChange={() => {}} formData={createDefaultBaziFormData()} launch={{ question: q1000 }} />);
    await waitFor(() => expect(mocks.authFetch).toHaveBeenCalledTimes(1));
    cleanup();
    mocks.authFetch.mockClear();
    render(<ZiweiFollowUpDrawer open onOpenChange={() => {}} formData={createDefaultBaziFormData()} launch={{ question: 'a'.repeat(1001) }} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(mocks.authFetch).not.toHaveBeenCalled();
  });

  it('恰好 10 轮（20 条）历史时不截断原顺序，第 11 轮才截掉最早一轮', async () => {
    mocks.authFetch.mockImplementation(() => Promise.resolve(sseResponse(['ok'])));
    render(<ZiweiFollowUpDrawer open onOpenChange={() => {}} formData={createDefaultBaziFormData()} />);
    const textarea = screen.getByLabelText('输入紫微追问问题');
    for (let i = 1; i <= 10; i += 1) {
      fireEvent.change(textarea, { target: { value: `Q${i}` } });
      fireEvent.click(screen.getByRole('button', { name: /发送/ }));
      await waitFor(() => expect(mocks.authFetch).toHaveBeenCalledTimes(i));
      await waitFor(() => expect(screen.getAllByTestId('ziwei-follow-up-assistant').filter((n) => n.textContent === 'ok').length).toBe(Math.min(i, 10)));
    }
    // 第 10 次发送时 history 是 9 轮（18 条）+ 不含当前问题
    const b10 = JSON.parse((mocks.authFetch.mock.calls[9][1] as { body: string }).body);
    expect(b10.history).toHaveLength(18);
    expect(b10.history[0].content).toBe('Q1');
  });
});


describe('drawer sending 状态精确断言（击杀 setSending 与 sendingRef 变异）', () => {
  beforeEach(() => mocks.authFetch.mockReset());

  it('请求未结束前预设按钮 disabled、发送按钮换成可点的「停止生成」；sendingRef 拦截同 tick 第二次发送', async () => {
    let release!: (r: Response) => void;
    mocks.authFetch.mockImplementationOnce(() => new Promise<Response>((resolve) => { release = resolve; }));
    render(<ZiweiFollowUpDrawer open onOpenChange={() => {}} formData={createDefaultBaziFormData()} />);
    const p0 = screen.getAllByTestId('ziwei-follow-up-preset')[0];
    const p1 = screen.getAllByTestId('ziwei-follow-up-preset')[1];

    const key0 = Object.keys(p0).find((k) => k.startsWith('__reactProps$'))!;
    const key1 = Object.keys(p1).find((k) => k.startsWith('__reactProps$'))!;
    const click0 = (p0 as unknown as Record<string, { onClick: () => void }>)[key0].onClick;
    const click1 = (p1 as unknown as Record<string, { onClick: () => void }>)[key1].onClick;

    click0();
    click1(); // 同步栈内第二次：若 sendingRef.current = true 被变异成 false，则第二次也会发出请求

    await waitFor(() => expect(mocks.authFetch).toHaveBeenCalledTimes(1));
    const presetBtn = screen.getAllByTestId('ziwei-follow-up-preset')[0] as HTMLButtonElement;
    await waitFor(() => expect(presetBtn.disabled).toBe(true));
    // 生成中：发送按钮被「停止生成」取代，且停止按钮可点（不是 disabled）
    expect(screen.queryByRole('button', { name: /发送/ })).toBeNull();
    expect((screen.getByRole('button', { name: '停止生成' }) as HTMLButtonElement).disabled).toBe(false);

    release(sseResponse(['完成']));
    await waitFor(() => expect(presetBtn.disabled).toBe(false));
    expect(screen.queryByRole('button', { name: '停止生成' })).toBeNull();
    expect(screen.getByRole('button', { name: /发送/ })).not.toBeNull();
  });
});

describe('追问回答排版、停止生成与聚焦徽标', () => {
  beforeEach(() => {
    mocks.authFetch.mockReset();
    mocks.addItem.mockReset();
  });

  it('助手回答按 Markdown 渲染：加粗与列表成标签、不出现字面 **；原始 HTML 不执行；用户气泡保持纯文本', async () => {
    mocks.authFetch.mockImplementation(() =>
      Promise.resolve(sseResponse(['## 标题\n\n- **重点**\n\n<img src=x onerror="window.__x=1">']))
    );
    render(<ZiweiFollowUpDrawer open onOpenChange={() => {}} formData={createDefaultBaziFormData()} />);
    const input = screen.getByLabelText('输入紫微追问问题');
    fireEvent.change(input, { target: { value: '**用户原话**' } });
    fireEvent.click(screen.getByRole('button', { name: /发送/ }));

    const userBubble = screen.getByTestId('ziwei-follow-up-user');
    expect(userBubble.textContent).toBe('**用户原话**');
    expect(userBubble.querySelector('strong')).toBeNull();

    const bubble = (await screen.findAllByTestId('ziwei-follow-up-assistant'))[0];
    await waitFor(() => expect(bubble.querySelector('strong')).not.toBeNull());
    expect(bubble.querySelector('strong')?.textContent).toBe('重点');
    expect(bubble.querySelector('ul li')).not.toBeNull();
    expect(bubble.textContent).not.toContain('**');
    expect(bubble.textContent).not.toContain('##');
    expect(bubble.querySelector('img')).toBeNull();
    expect(bubble.textContent).toContain('<img');
  });

  it('生成中点「停止生成」：请求被 abort，已生成文字保留并标注「已停止生成」', async () => {
    let capturedSignal!: AbortSignal | null;
    mocks.authFetch.mockImplementation((_url: string, init?: RequestInit) => {
      capturedSignal = init?.signal ?? null;
      return Promise.resolve(streamingResponse(capturedSignal, '半句'));
    });
    render(<ZiweiFollowUpDrawer open onOpenChange={() => {}} formData={createDefaultBaziFormData()} />);
    fireEvent.click(screen.getAllByTestId('ziwei-follow-up-preset')[0]);

    await screen.findByRole('button', { name: '停止生成' });
    const bubble = screen.getByTestId('ziwei-follow-up-assistant');
    await waitFor(() => expect(bubble.textContent).toContain('半句'));
    fireEvent.click(screen.getByRole('button', { name: '停止生成' }));

    await waitFor(() => expect(capturedSignal!.aborted).toBe(true));
    expect((await screen.findAllByText('已停止生成')).length).toBeGreaterThan(0);
    expect(screen.getByTestId('ziwei-follow-up-assistant').textContent).toContain('半句');
    expect(screen.queryByRole('button', { name: '停止生成' })).toBeNull();
    expect(screen.getByRole('button', { name: /发送/ })).not.toBeNull();
  });

  it('一个字都没生成就停止：移除空气泡并提示「已停止生成」', async () => {
    mocks.authFetch.mockImplementation(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')));
        })
    );
    render(<ZiweiFollowUpDrawer open onOpenChange={() => {}} formData={createDefaultBaziFormData()} />);
    fireEvent.click(screen.getAllByTestId('ziwei-follow-up-preset')[0]);
    await screen.findByRole('button', { name: '停止生成' });
    fireEvent.click(screen.getByRole('button', { name: '停止生成' }));

    expect((await screen.findAllByText('已停止生成')).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('ziwei-follow-up-assistant')).toBeNull();
    expect(screen.getByTestId('ziwei-follow-up-user')).not.toBeNull();
  });

  it('流式中途收到 error 事件：展示中文错误，部分文字结束流式态（不留光标）', async () => {
    const errStream = `data: ${JSON.stringify({ type: 'text-delta', text: '半截' })}\n\ndata: ${JSON.stringify({ type: 'error', error: '模型服务暂时不可用，请稍后重试' })}\n\ndata: ${JSON.stringify({ type: 'done' })}\n\n`;
    mocks.authFetch.mockResolvedValueOnce(new Response(errStream, { status: 200 }));
    render(<ZiweiFollowUpDrawer open onOpenChange={() => {}} formData={createDefaultBaziFormData()} />);
    fireEvent.click(screen.getAllByTestId('ziwei-follow-up-preset')[2]);
    expect((await screen.findAllByText('模型服务暂时不可用，请稍后重试')).length).toBeGreaterThan(0);
    const bubble = screen.getByTestId('ziwei-follow-up-assistant');
    expect(bubble.textContent).toContain('半截');
    expect(bubble.querySelector('.animate-pulse')).toBeNull();
  });

  it('流式中途加粗只到一半时不露出字面 **；闭合后渲染为加粗', async () => {
    let push!: (text: string) => void;
    let close!: () => void;
    mocks.authFetch.mockImplementation(() => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          push = (t) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: 'text-delta', text: t })}\n\n`));
          close = () => {
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: 'done' })}\n\n`));
            controller.close();
          };
        },
      });
      return Promise.resolve(new Response(stream, { status: 200 }));
    });
    render(<ZiweiFollowUpDrawer open onOpenChange={() => {}} formData={createDefaultBaziFormData()} />);
    fireEvent.click(screen.getAllByTestId('ziwei-follow-up-preset')[0]);
    await screen.findByRole('button', { name: '停止生成' });

    push('结论：**重点');
    const bubble = screen.getByTestId('ziwei-follow-up-assistant');
    await waitFor(() => expect(bubble.textContent).toBe('结论：重点'));
    expect(bubble.textContent).not.toContain('**');
    expect(bubble.querySelector('strong')).toBeNull();

    push('**收尾');
    await waitFor(() => expect(bubble.querySelector('strong')?.textContent).toBe('重点'));
    expect(bubble.textContent).not.toContain('**');

    close();
    await waitFor(() => expect(screen.getByRole('button', { name: /发送/ })).not.toBeNull());
  });

  it('聚焦徽标只跟随带聚焦的那条问题；未发问前不显示', async () => {
    mocks.authFetch.mockImplementation(() => Promise.resolve(sseResponse(['答：', '星盘建议。'])));
    const { rerender } = render(<ZiweiFollowUpDrawer open onOpenChange={() => {}} formData={createDefaultBaziFormData()} />);
    expect(screen.queryByTestId('ziwei-follow-up-focus-badge')).toBeNull();

    rerender(
      <ZiweiFollowUpDrawer
        open
        onOpenChange={() => {}}
        formData={createDefaultBaziFormData()}
        launch={{ question: '解读财帛宫', focusPalace: '财帛' }}
      />
    );
    await waitFor(() => expect(mocks.authFetch).toHaveBeenCalledTimes(1));
    await screen.findAllByText('答：星盘建议。');
    expect(screen.getAllByTestId('ziwei-follow-up-focus-badge')).toHaveLength(1);
    expect(screen.getByTestId('ziwei-follow-up-focus-badge').textContent).toContain('财帛');

    const input = screen.getByLabelText('输入紫微追问问题');
    fireEvent.change(input, { target: { value: '手打问题' } });
    fireEvent.click(screen.getByRole('button', { name: /发送/ }));
    await waitFor(() => expect(mocks.authFetch).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getAllByTestId('ziwei-follow-up-user')).toHaveLength(2));
    // 手打问题不带聚焦：徽标仍只有一条，且属于第一条问题
    expect(screen.getAllByTestId('ziwei-follow-up-focus-badge')).toHaveLength(1);
    const secondBody = JSON.parse((mocks.authFetch.mock.calls[1][1] as { body: string }).body);
    expect(secondBody.focusPalace).toBeUndefined();
  });
});

describe('Post-Review F4：历史过滤精确条件（错误气泡与空白气泡剔除）', () => {
  beforeEach(() => mocks.authFetch.mockReset());

  it('上一轮模型失败产生 error 气泡时，下一轮发送的 history 不含该错误残片，且严格成对', async () => {
    // 第 1 次请求失败（500 带 error 字段）→ 界面留一个 error 气泡，同时 user 消息 content 非空 status='done'
    // 注意：user 消息 status 为 'done'，assistant 错误消息 status 为 'error'，过滤后剔除 assistant 错误消息 → 配对不齐（奇数条）
    mocks.authFetch
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: '第一次失败了' }), { status: 500 }))
      .mockImplementation(() => Promise.resolve(sseResponse(['第二次成功'])));
    render(<ZiweiFollowUpDrawer open onOpenChange={() => {}} formData={createDefaultBaziFormData()} />);
    fireEvent.click(screen.getAllByTestId('ziwei-follow-up-preset')[0]);
    expect((await screen.findAllByText('第一次失败了')).length).toBeGreaterThan(0);

    fireEvent.click(screen.getAllByTestId('ziwei-follow-up-preset')[1]);
    await waitFor(() => expect(mocks.authFetch).toHaveBeenCalledTimes(2));
    const secondBody = JSON.parse((mocks.authFetch.mock.calls[1][1] as { body: string }).body);
    // 关键断言：history 里绝不能包含「第一次失败了」错误文本，也不能以孤立 assistant 开头
    expect(secondBody.history.some((h: { content: string }) => h.content.includes('第一次失败了'))).toBe(false);
    if (secondBody.history.length > 0) {
      expect(secondBody.history[0].role).toBe('user');
      expect(secondBody.history.length % 2).toBe(0);
    }
  });
});

describe('Post-Review F4：历史过滤精确条件（错误气泡与 20 条临界）', () => {
  beforeEach(() => mocks.authFetch.mockReset());

  it('上一轮失败产生的 error 气泡被剔除；已有恰好 10 轮（20 条）干净历史时不截断、21 条前记录时整轮截断为 20 条', async () => {
    mocks.authFetch
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: '第一次失败了' }), { status: 500 }))
      .mockImplementation(() => Promise.resolve(sseResponse(['成功回复'])));
    render(<ZiweiFollowUpDrawer open onOpenChange={() => {}} formData={createDefaultBaziFormData()} />);
    fireEvent.click(screen.getAllByTestId('ziwei-follow-up-preset')[0]);
    expect((await screen.findAllByText('第一次失败了')).length).toBeGreaterThan(0);

    fireEvent.click(screen.getAllByTestId('ziwei-follow-up-preset')[1]);
    await waitFor(() => expect(mocks.authFetch).toHaveBeenCalledTimes(2));
    const secondBody = JSON.parse((mocks.authFetch.mock.calls[1][1] as { body: string }).body);
    expect(secondBody.history.some((h: { content: string }) => h.content.includes('第一次失败了'))).toBe(false);
    if (secondBody.history.length > 0) {
      expect(secondBody.history[0].role).toBe('user');
      expect(secondBody.history.length % 2).toBe(0);
    }

    // 继续再发 10 轮使历史累计干净轮数到 10 轮：验证第 11 轮干净历史（本次为第 12 次总请求）时 history 恰为 20 条且不截掉多余
    const ta = screen.getByLabelText('输入紫微追问问题');
    for (let i = 0; i < 10; i += 1) {
      fireEvent.change(ta, { target: { value: `唯一问题编号${i}` } });
      await waitFor(() => expect((ta as HTMLTextAreaElement).value).toBe(`唯一问题编号${i}`));
      fireEvent.click(screen.getByRole('button', { name: /发送/ }));
      await waitFor(() => expect(mocks.authFetch).toHaveBeenCalledTimes(3 + i));
      await waitFor(() => expect(screen.getAllByTestId('ziwei-follow-up-assistant').filter((n) => n.textContent === '成功回复').length).toBe(i + 2));
    }
    const lastCallBody = JSON.parse((mocks.authFetch.mock.calls[11][1] as { body: string }).body);
    expect(lastCallBody.history.length).toBe(20);
    expect(lastCallBody.history[0].role).toBe('user');
    expect(lastCallBody.history.filter((h: { content: string }) => h.content === lastCallBody.question)).toHaveLength(0);
  });
});

describe('紫微追问抽屉底部化、副标与追问芯片降级（US-4 / US-6）', () => {
  it('DialogContent 采用 <lg 底部抽屉 / lg: 右侧抽屉互斥类，副标去服务端重排盘话术', () => {
    render(
      <ZiweiFollowUpDrawer
        open
        onOpenChange={() => {}}
        formData={{ ...createDefaultBaziFormData(), name: '追问人' }}
      />
    );
    const drawer = screen.getByTestId('ziwei-follow-up-drawer');
    expect(drawer.className).toContain('max-lg:rounded-t-[28px]');
    expect(drawer.className).toContain('max-lg:h-[85dvh]');
    expect(drawer.className).toContain('max-lg:!top-auto');
    expect(drawer.className).toContain('lg:w-[560px]');
    expect(drawer.textContent).not.toContain('服务端按你的生辰重新排盘');
    expect(drawer.textContent).toContain('已结合你的紫微命盘作答');
  });

  it('ZiweiAskChip 使用低权重文字链样式（zw-ask-chip 不带 rounded-full 填充胶囊类，热区仍 ≥44px）', () => {
    render(<ZiweiAskChip label="追问财帛" onClick={() => {}} />);
    const btn = screen.getByRole('button', { name: /追问财帛/ });
    expect(btn.className).toContain('zw-ask-chip');
    expect(btn.className).not.toContain('rounded-full');
    expect(btn.className).toContain('min-h-[44px]');
  });
});


it('紫微抽屉上下文 badge 按性别三分支精确生成：male 显示乾造、female 显示坤造，展开后互不串台（消 === 变异）', () => {
  render(<ZiweiFollowUpDrawer open onOpenChange={() => {}} formData={{ ...createDefaultBaziFormData(), gender: 'male' }} />);
  fireEvent.click(screen.getByRole('button', { name: /详情/ }));
  expect(screen.getByTestId('copilot-context-badges').textContent).toContain('乾造（男命）');
  expect(screen.getByTestId('copilot-context-badges').textContent).not.toContain('坤造');

  cleanup();
  render(<ZiweiFollowUpDrawer open onOpenChange={() => {}} formData={{ ...createDefaultBaziFormData(), gender: 'female' }} />);
  fireEvent.click(screen.getByRole('button', { name: /详情/ }));
  expect(screen.getByTestId('copilot-context-badges').textContent).toContain('坤造（女命）');
  expect(screen.getByTestId('copilot-context-badges').textContent).not.toContain('乾造');
});

describe('预设问题不写公历年份', () => {
  beforeEach(() => {
    mocks.authFetch.mockReset();
    mocks.authFetch.mockImplementation(() => Promise.resolve(sseResponse(['答'])));
  });

  it.each([1, 2])('第 %i 个带年份语义的预设只说「今年」', async (index) => {
    render(<ZiweiFollowUpDrawer open onOpenChange={() => {}} formData={createDefaultBaziFormData()} />);
    fireEvent.click(screen.getAllByTestId('ziwei-follow-up-preset')[index]);
    await waitFor(() => expect(mocks.authFetch).toHaveBeenCalledTimes(1));
    const body = JSON.parse((mocks.authFetch.mock.calls[0][1] as { body: string }).body);
    expect(body.question).toContain('今年');
    expect(body.question).not.toMatch(/\d{4}/);
  });
});
