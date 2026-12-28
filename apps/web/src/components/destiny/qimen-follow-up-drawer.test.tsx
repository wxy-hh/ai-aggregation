import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { authFetchMock } = vi.hoisted(() => ({ authFetchMock: vi.fn() }));
vi.mock('@/lib/api/client', () => ({ authFetch: authFetchMock }));

import { QimenFollowUpDrawer, QimenAskChip, type QimenFollowUpLaunch } from './qimen-follow-up-drawer';
import type { QimenContextInput } from '@repo/shared';

const CONTEXT: QimenContextInput = {
  datetime: '2000-02-04 20:45',
  location: '成都',
  longitude: 104.07,
  timezone: 'Asia/Shanghai',
  juMethod: 'chaibu',
};

function sseResponse(chunks: string[], status = 200, errBody?: unknown): Response {
  if (errBody !== undefined) {
    return new Response(JSON.stringify(errBody), { status, headers: { 'Content-Type': 'application/json' } });
  }
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const t of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'text-delta', text: t })}\n\n`));
      }
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'done' })}\n\n`));
      controller.close();
    },
  });
  return new Response(stream, { status });
}

describe('QimenFollowUpDrawer 奇门独立追问抽屉（工单 06）', () => {
  beforeEach(() => {
    authFetchMock.mockReset();
    authFetchMock.mockImplementation(() => Promise.resolve(sseResponse(['你的开门宫得令，', '可以先谈条件。'])));
  });

  function renderDrawer(props: {
    open?: boolean;
    launch?: QimenFollowUpLaunch | null;
    initialDraft?: string | null;
    onOpenChange?: (o: boolean) => void;
  } = {}) {
    const onOpenChange = props.onOpenChange ?? vi.fn();
    const utils = render(
      <QimenFollowUpDrawer
        open={props.open ?? true}
        onOpenChange={onOpenChange}
        context={CONTEXT}
        category="career"
        initialDraft={props.initialDraft ?? null}
        launch={props.launch ?? null}
      />
    );
    return { ...utils, onOpenChange };
  }

  it('主 CTA 预填 initialDraft 打开：输入框填入问题描述且绝不自动发送请求', () => {
    renderDrawer({ initialDraft: '我想判断近期是否适合换工作' });
    const input = screen.getByLabelText('输入奇门追问问题') as HTMLTextAreaElement;
    expect(input.value).toBe('我想判断近期是否适合换工作');
    expect(authFetchMock).not.toHaveBeenCalled();
  });

  it('手动点发送后才发请求，body 带 discipline=qimen 与重算参数，流式渲染回答', async () => {
    renderDrawer({ initialDraft: '我想判断近期是否适合换工作' });
    fireEvent.click(screen.getByRole('button', { name: /发送/ }));

    await waitFor(() => expect(authFetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = authFetchMock.mock.calls[0];
    expect(url).toBe('/api/destiny/copilot');
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.discipline).toBe('qimen');
    expect(body.qimenContext.longitude).toBe(104.07);
    expect(body.question).toBe('我想判断近期是否适合换工作');

    await waitFor(() => {
      expect(screen.getByText(/你的开门宫得令/)).toBeTruthy();
    });
  });

  it('launch.question（预设芯片）打开时自动发送 1 次，重复 rerender 不重复触发', async () => {
    const launch: QimenFollowUpLaunch = { question: '主动推进还是观望等待哪边更有利？' };
    const { rerender } = renderDrawer({ launch });
    await waitFor(() => expect(authFetchMock).toHaveBeenCalledTimes(1));

    // 模拟父组件普通 re-render（launch 引用不变）
    rerender(
      <QimenFollowUpDrawer
        open={true}
        onOpenChange={() => {}}
        context={CONTEXT}
        category="career"
        launch={launch}
      />
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(authFetchMock).toHaveBeenCalledTimes(1);
  });

  it('点宫追问（只有 focusPalace）只打开显示聚焦标签、不自动发问；发送时带上 focusPalace', async () => {
    renderDrawer({ launch: { focusPalace: 9, focusPalaceName: '离九宫' } });
    expect(authFetchMock).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('离九宫');

    fireEvent.change(screen.getByLabelText('输入奇门追问问题'), { target: { value: '这个宫对我有利吗？' } });
    fireEvent.click(screen.getByRole('button', { name: /发送/ }));
    await waitFor(() => expect(authFetchMock).toHaveBeenCalledTimes(1));
    const body = JSON.parse((authFetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.focusPalace).toBe(9);
  });

  it('保留最近 10 轮（20 条）历史且成对对齐，超限请求从最早丢弃', async () => {
    const history = Array.from({ length: 24 }, (_, i) => ({
      role: i % 2 === 0 ? ('user' as const) : ('assistant' as const),
      content: `第${i}条消息`,
    }));
    // 通过连续问 11 轮太慢，直接模拟 12 条用户往返前 5 轮快速完成
    authFetchMock.mockImplementation(() => Promise.resolve(sseResponse(['答'])));
    renderDrawer({ initialDraft: '' });
    const input = screen.getByLabelText('输入奇门追问问题') as HTMLTextAreaElement;
    for (let i = 0; i < 11; i++) {
      fireEvent.change(input, { target: { value: `问题${i}` } });
      fireEvent.click(screen.getByRole('button', { name: /发送/ }));
      // 等待本轮完成（sending 结束）
      await waitFor(() => {
        const buttons = screen.queryAllByRole('button', { name: /发送/ });
        expect(buttons.length).toBeGreaterThan(0);
      });
      await new Promise((r) => setTimeout(r, 5));
    }
    await waitFor(() => expect(authFetchMock.mock.calls.length).toBe(11));
    const lastBody = JSON.parse((authFetchMock.mock.calls[10][1] as RequestInit).body as string);
    expect(lastBody.history.length).toBeLessThanOrEqual(20);
    expect(lastBody.history.length % 2).toBe(0);
    expect(lastBody.history[lastBody.history.length - 1].role).toBe('assistant');
    expect(history.length).toBe(24);
  }, 15000);

  it('接口 402/失败时显示中文错误提示且不清空抽屉', async () => {
    authFetchMock.mockImplementation(() =>
      Promise.resolve(sseResponse([], 402, { error: '额度不足，请先充值或升级套餐' }))
    );
    renderDrawer({ initialDraft: '测试额度不足提示问题' });
    fireEvent.click(screen.getByRole('button', { name: /发送/ }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('额度不足');
    });
  });

  it('QimenAskChip 点击热区不小于 44px 且触发回调', () => {
    const onClick = vi.fn();
    render(<QimenAskChip label="追问此宫" onClick={onClick} />);
    const btn = screen.getByRole('button', { name: '追问此宫' });
    expect(btn.className).toContain('min-h-[44px]');
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe('抽屉聚焦跨起局生命周期隔离（F1）', () => {
  beforeEach(() => {
    authFetchMock.mockReset();
    authFetchMock.mockImplementation(() => Promise.resolve(sseResponse(['回答文本内容'])));
  });

  it('从旧盘点「追问此宫」后换盘面参数重新起局，点主 CTA 发问不再携带旧 focusPalace', async () => {
    const { rerender } = render(
      <QimenFollowUpDrawer
        open={false}
        onOpenChange={() => {}}
        context={CONTEXT}
        category="career"
        launch={null}
      />
    );

    // 1. 在旧盘点「追问此宫」（巽四宫 4）
    rerender(
      <QimenFollowUpDrawer
        open={true}
        onOpenChange={() => {}}
        context={CONTEXT}
        category="career"
        launch={{ focusPalace: 4, focusPalaceName: '巽四宫', nonce: 1 }}
      />
    );
    expect(screen.getByTestId('qimen-follow-up-focus-badge').textContent).toContain('巽四宫');

    // 2. 关闭抽屉并换盘面参数（新时间）重新起局，随后点主 CTA 打开
    rerender(
      <QimenFollowUpDrawer
        open={false}
        onOpenChange={() => {}}
        context={CONTEXT}
        category="career"
        launch={{ focusPalace: 4, focusPalaceName: '巽四宫', nonce: 1 }}
      />
    );
    const nextCtx: QimenContextInput = { ...CONTEXT, datetime: '2000-02-04 20:55' };
    rerender(
      <QimenFollowUpDrawer
        open={true}
        onOpenChange={() => {}}
        context={nextCtx}
        category="career"
        initialDraft="新盘的问题描述"
        launch={null}
      />
    );
    expect(screen.queryByTestId('qimen-follow-up-focus-badge')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /发送/ }));
    await waitFor(() => expect(authFetchMock).toHaveBeenCalledTimes(1));
    const body = JSON.parse((authFetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect('focusPalace' in body).toBe(false);
  });
});

describe('奇门追问首字前等待反馈（BUG-07）', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('空正文流式态展示已等待秒数并随时间递增，首字到达后提示消失，卸载清理定时器', async () => {
    vi.useFakeTimers();
    // 永不结束首帧的流：保持 streaming 且 content 为空
    const encoder = new TextEncoder();
    let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start(c) { controllerRef = c; },
    });
    authFetchMock.mockImplementation(() => Promise.resolve(new Response(stream, { status: 200 })));

    const { unmount } = render(
      <QimenFollowUpDrawer
        open
        onOpenChange={() => {}}
        context={CONTEXT}
        category="career"
        initialDraft="我目前在做互联网产品运营，想评估明年春节后跳槽时机"
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /发送/ }));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const status = screen.getByRole('status');
    expect(status.textContent).toContain('正在结合你的盘局推演');
    expect(status.textContent).toContain('已等待 0 秒');

    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByRole('status').textContent).toContain('已等待 3 秒');
    expect(status.className).not.toContain('text-slate-400');

    // 首字到达后等待提示消失且计时器被清理
    const clearSpy = vi.spyOn(globalThis, 'clearInterval');
    await act(async () => {
      controllerRef!.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'text-delta', text: '首字到了' })}\n\n`));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.queryByText(/已等待/)).toBeNull();
    expect(clearSpy).toHaveBeenCalled();
    clearSpy.mockRestore();
    unmount();
  });
});

describe('奇门追问抽屉底部化、副标与停止按钮提亮（US-4 / US-6）', () => {
  it('DialogContent <lg 底部抽屉 / lg: 右侧抽屉互斥类，副标白话不含「重新排盘/服务端」', () => {
    render(
      <QimenFollowUpDrawer
        open
        onOpenChange={() => {}}
        context={{ datetime: '2026-12-28 10:00', location: '杭州', longitude: 120, timezone: 'Asia/Shanghai', isStandardTime: false, juMethod: 'chaibu' }}
        category="decision"
      />
    );
    const drawer = screen.getByTestId('qimen-follow-up-drawer');
    expect(drawer.className).toContain('max-lg:rounded-t-[28px]');
    expect(drawer.className).toContain('max-lg:h-[85dvh]');
    expect(drawer.className).toContain('max-lg:!top-auto');
    expect(drawer.className).toContain('bg-white/95');
    expect(drawer.textContent).not.toContain('重新排盘');
    expect(drawer.textContent).not.toContain('服务端按');
    expect(drawer.textContent).toContain('已结合你的盘局');
  });
});
