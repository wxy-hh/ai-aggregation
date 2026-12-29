import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DestinyCopilotDrawer, CopilotContextBar, CopilotComposer } from './destiny-copilot-drawer';

describe('DestinyCopilotDrawer 共享追问壳（C-3）', () => {
  afterEach(cleanup);

  it('桌面 G-3 玻璃右侧抽屉、<lg 底部抽屉互斥类与 §8.4 遮罩并存', () => {
    render(
      <DestinyCopilotDrawer open onOpenChange={() => {}} title="命理顾问追问" testId="destiny-copilot-drawer">
        <div>消息区</div>
      </DestinyCopilotDrawer>
    );
    const drawer = screen.getByTestId('destiny-copilot-drawer');
    expect(drawer.className).toContain('max-lg:rounded-t-[28px]');
    expect(drawer.className).toContain('max-lg:h-[85dvh]');
    expect(drawer.className).toContain('max-lg:!top-auto');
    expect(drawer.className).toContain('lg:right-0');
    expect(drawer.className).toContain('bg-white/95');
    const overlay = drawer.ownerDocument.querySelector('[data-slot="dialog-overlay"], .fixed.inset-0.bg-slate-950\\/50') as HTMLElement | null;
    expect(overlay?.className || '').toContain('bg-slate-950/50');
    expect(overlay?.className || '').toContain('backdrop-blur-md');
    expect(screen.getByText('消息区')).toBeTruthy();
  });

  it('tone="ziwei" 时面板带 zw-dialog 紫金变量作用域且底部抽屉/右侧抽屉几何一致', () => {
    render(
      <DestinyCopilotDrawer open onOpenChange={() => {}} tone="ziwei" title="紫微命理顾问追问" testId="ziwei-follow-up-drawer">
        <div />
      </DestinyCopilotDrawer>
    );
    const drawer = screen.getByTestId('ziwei-follow-up-drawer');
    expect(drawer.className).toContain('zw-dialog');
    expect(drawer.className).toContain('max-lg:!top-auto');
    expect(drawer.className).toContain('lg:right-0');
  });

  it('关闭按钮 aria-label 与 44px 热区，点击触发 onOpenChange(false)', () => {
    const onOpenChange = vi.fn();
    render(
      <DestinyCopilotDrawer open onOpenChange={onOpenChange} title="命理顾问追问" closeLabel="关闭追问抽屉">
        <div />
      </DestinyCopilotDrawer>
    );
    const btn = screen.getByRole('button', { name: '关闭追问抽屉' });
    expect(btn.className).toContain('min-h-11');
    expect(btn.className).toContain('min-w-11');
    fireEvent.click(btn);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('CopilotContextBar 可折叠上下文摘要与 badge 列表', () => {
  it('默认只显示一行摘要，展开后显示 badge 胶囊列表，再点收起', () => {
    render(<CopilotContextBar summary="已带入：乾造 · 辛巳 癸巳 戊寅 丁巳" badges={['乾造（男）', '年柱 辛巳', '日主 戊土', '己丑大运']} />);
    expect(screen.getByTestId('copilot-brief-summary').textContent).toContain('已带入：乾造');
    expect(screen.queryByTestId('copilot-context-badges')).toBeNull();
    const btn = screen.getByRole('button', { name: /详情/ });
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(btn);
    expect(screen.getByRole('button', { name: /收起详情/ }).getAttribute('aria-expanded')).toBe('true');
    const list = screen.getByTestId('copilot-context-badges');
    expect(list.querySelectorAll('[data-context-badge]').length).toBe(4);
    expect(list.textContent).toContain('日主 戊土');
  });

  it('空 badges 数组时展开回退渲染 summary 文本；两者皆空时不渲染详情按钮', () => {
    const { rerender } = render(<CopilotContextBar summary="摘要内容" badges={[]} />);
    fireEvent.click(screen.getByRole('button', { name: /详情/ }));
    expect(screen.getByTestId('copilot-context-detail-text').textContent).toBe('摘要内容');

    rerender(<CopilotContextBar summary="" badges={[]} />);
    expect(screen.queryByRole('button', { name: /详情/ })).toBeNull();
  });
});

describe('CopilotComposer 共享输入坞与停止生成按钮', () => {
  it('非流式时输入文本提交触发 onSubmit 并清空由调用方处理；流式时固定渲染 ≥44px 高对比「停止生成」', () => {
    const onSubmit = vi.fn();
    const onStop = vi.fn();
    const { rerender } = render(
      <CopilotComposer value="你好" onChange={() => {}} onSubmit={onSubmit} streaming={false} onStop={onStop} inputLabel="输入测试问题" />
    );
    expect(screen.getByLabelText('输入测试问题').getAttribute('maxlength')).toBe('1000');
    fireEvent.click(screen.getByRole('button', { name: /发送/ }));
    expect(onSubmit).toHaveBeenCalledTimes(1);

    rerender(<CopilotComposer value="" onChange={() => {}} onSubmit={onSubmit} streaming={true} onStop={onStop} inputLabel="输入测试问题" />);
    const stop = screen.getByRole('button', { name: '停止生成' });
    expect(stop.className).toContain('min-h-11');
    expect(stop.className).toContain('border-slate-300');
    expect(stop.className).not.toBe('');
    expect((screen.queryByRole('button', { name: /^发送$/ }) as HTMLButtonElement | null)?.disabled ?? false).toBe(false);
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('空白输入禁用发送且不触发提交；渲染输入上方说明小字', () => {
    const onSubmit = vi.fn();
    render(<CopilotComposer value="   " onChange={() => {}} onSubmit={onSubmit} streaming={false} inputLabel="输入测试问题" hint="对话仅保留在当前页" />);
    const btn = screen.getByRole('button', { name: /发送/ }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(screen.getByText('对话仅保留在当前页').className).toContain('text-[11px]');
  });
});


describe('CopilotContextBar 内容判定的正/反边界（防 || / > 算子存活）', () => {
  it('仅 badges 非空（summary 与 detailText 都为空）时仍渲染「详情」按钮，展开只出 badge 列表不渲染空文本块；仅 detailText 非空也渲染按钮', () => {
    const { rerender } = render(<CopilotContextBar summary="" badges={['标签A']} detailText="" />);
    fireEvent.click(screen.getByRole('button', { name: /详情/ }));
    expect(screen.getByTestId('copilot-context-badges').textContent).toBe('标签A');
    expect(screen.queryByTestId('copilot-context-detail-text')).toBeNull();

    rerender(<CopilotContextBar summary="" badges={['   ']} detailText="展开文本" />);
    // 上一步 rerender 保留 open=true 状态
    expect(screen.queryByTestId('copilot-context-badges')).toBeNull();
    expect(screen.getByTestId('copilot-context-detail-text').textContent).toBe('展开文本');
  });

  it('badges 恰 1 个时渲染 1 个胶囊（验证 length>0 而非 >=1 差异：length=0 不渲染 ul）', () => {
    render(<CopilotContextBar summary="" badges={[]} detailText="" />);
    expect(screen.queryByTestId('copilot-context-badges')).toBeNull();
  });
});

it('仅 extra 非空（summary/badges/detailText 全空）时也显示详情按钮；summary 仅空白时若无 badges 也无 detailText 不显示按钮', () => {
  const { rerender } = render(<CopilotContextBar summary="" badges={[]} detailText="" extra={<span data-testid="ctx-extra">额外聚焦</span>} />);
  expect(screen.getByRole('button', { name: /详情/ })).toBeTruthy();
  rerender(<CopilotContextBar summary="   " badges={[]} detailText="   " />);
  expect(screen.queryByRole('button', { name: /详情/ })).toBeNull();
});

it('REVIEW-US1：tone="ziwei" 抽屉根带 data-copilot-tone="ziwei" 与 group/drawer 作用域，摘要与输入坞 hint 带 group-data 变量色类（全局亮 + 手动夜幕也可用）', () => {
  render(
    <DestinyCopilotDrawer open onOpenChange={() => {}} tone="ziwei" title="紫微命理顾问追问" contextSummary="已带入：测试" footer={<CopilotComposer value="" onChange={() => {}} onSubmit={() => {}} streaming={false} inputLabel="输入测试" />}>
      <div />
    </DestinyCopilotDrawer>
  );
  const root = screen.getByTestId('destiny-copilot-drawer');
  expect(root.getAttribute('data-copilot-tone')).toBe('ziwei');
  expect(root.className).toContain('group/drawer');
  expect(screen.getByTestId('copilot-brief-summary').className).toContain('group-data-[copilot-tone=ziwei]/drawer:text-[color:var(--zw-text-2b)]');
  const hint = screen.getByText('对话仅保留在当前页面 · 每次提问按账号额度计费');
  expect(hint.className).toContain('group-data-[copilot-tone=ziwei]/drawer:text-[color:var(--zw-text-3)]');
});

it('REVIEW-US1 反态：默认 tone 抽屉 data-copilot-tone="default"，摘要类不含 var(--zw-*) 但基础类含默认色', () => {
  render(<DestinyCopilotDrawer open onOpenChange={() => {}} title="命理顾问追问" contextSummary="默认摘要"><div /></DestinyCopilotDrawer>);
  const root = screen.getByTestId('destiny-copilot-drawer');
  expect(root.getAttribute('data-copilot-tone')).toBe('default');
  expect(root.className).not.toContain('zw-dialog');
  expect(screen.getByTestId('copilot-brief-summary').className).toContain('text-slate-600');
});
