import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AICoPilotDrawer } from './ai-copilot-drawer';
import { clearCopilotMemory } from '@/lib/destiny/bazi-copilot-memory';
import type { DestinyReport } from '../types';

vi.mock('@/lib/api/client', () => ({ authFetch: vi.fn() }));

const report = {
  profile: { name: '张三', genderLabel: '乾造', birthText: '1993年10月1日 09:31', locationText: '上海' },
  pillars: [{ label: '日柱', stem: '乙', branch: '卯', element: 'wood', tooltip: '' }],
  elements: [], tenGods: [],
} as unknown as DestinyReport;

describe('AICoPilotDrawer 中文可访问名称与热区（US-2）', () => {
  beforeEach(() => clearCopilotMemory());
  afterEach(cleanup);

  it('无障碍标题为中文「命理顾问追问」，不出现英文 AI Co-Pilot；关闭按钮热区 ≥44px', () => {
    render(<AICoPilotDrawer open onOpenChange={vi.fn()} report={report} />);
    expect(screen.getAllByText('命理顾问追问').length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain('AI Co-Pilot');

    // Dialog 内可见的关闭按钮（aria-label 关闭追问面板 是遮罩，内部 icon button 有 sr-only「关闭」）
    const closeBtns = screen.getAllByRole('button').filter((b) => b.textContent?.includes('关闭'));
    expect(closeBtns.length).toBeGreaterThan(0);
    const innerClose = closeBtns[0];
    expect(innerClose.className).toContain('h-11');
    expect(innerClose.className).toContain('w-11');
    expect(innerClose.className).toContain('shrink-0');
    expect(innerClose).toHaveAttribute('aria-label', '关闭追问抽屉');
  });
});

describe('八字追问抽屉摘要折叠与底部抽屉形态（US-4 / US-5）', () => {
  it('遮罩符合 §8.4，抽屉 <lg 底部上滑与 lg: 右侧抽屉类互斥并存；摘要默认收起、点「详情」展开全文', () => {
    render(<AICoPilotDrawer open onOpenChange={vi.fn()} report={report} />);
    const drawer = screen.getByTestId('destiny-copilot-drawer');
    expect(drawer.className).toContain('max-lg:rounded-t-[28px]');
    expect(drawer.className).toContain('max-lg:h-[85dvh]');
    expect(drawer.className).toContain('max-lg:!top-auto');
    expect(drawer.className).toContain('lg:right-0');
    expect(drawer.className).toContain('bg-white/95');

    const overlayBtn = document.querySelector('button[aria-label="关闭追问面板"]') as HTMLElement;
    expect(overlayBtn.className).toContain('bg-slate-950/50');
    expect(overlayBtn.className).toContain('backdrop-blur-md');

    // 默认只显示一行精简摘要，不直接展示完整长串；点击「详情」后展开完整摘要
    const detailBtn = screen.getByRole('button', { name: /详情/ });
    expect(detailBtn.getAttribute('aria-expanded')).toBe('false');
    expect(detailBtn.className).toContain('min-h-11');
    expect(document.body.textContent).not.toContain('盘面摘要：乾造');

    fireEvent.click(detailBtn);
    expect(screen.getByRole('button', { name: /收起详情/ }).getAttribute('aria-expanded')).toBe('true');
    expect(document.body.textContent).toContain('盘面摘要：乾造');
  });

  it('无报告且无合盘上下文时不渲染空的详情展开按钮', () => {
    render(<AICoPilotDrawer open onOpenChange={vi.fn()} report={null} />);
    expect(screen.queryByRole('button', { name: /详情/ })).toBeNull();
    expect(document.body.textContent).toContain('已结合当前报告');
  });
});
