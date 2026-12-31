import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DestinyShell } from './destiny-shell';
import type { DestinyReport } from '../types';

const mockDrawerProps: Array<Record<string, unknown>> = [];

vi.mock('../chat/ai-copilot-drawer', () => ({
  AICoPilotDrawer: (props: Record<string, unknown>) => {
    mockDrawerProps.push(props);
    return null;
  },
}));
vi.mock('../visualization/chart-center-panel', () => ({
  ChartCenterPanel: () => <div data-testid="mock-center" />,
}));

const report = {
  profile: { name: '张三', genderLabel: '乾造（男命）', birthText: '1993年10月1日 09:31', locationText: '上海' },
  coreTone: { tag: '核心命理定调', chartSummary: '乾造：癸酉 辛酉 乙卯 辛巳', headline: '标题', description: '说明' },
  pillars: [
    { label: '年柱', stem: '癸', branch: '酉', element: 'water', tooltip: '' },
    { label: '月柱', stem: '辛', branch: '酉', element: 'metal', tooltip: '' },
    { label: '日柱', stem: '乙', branch: '卯', element: 'wood', tooltip: '' },
    { label: '时柱', stem: '辛', branch: '巳', element: 'metal', tooltip: '' },
  ],
  elements: [{ key: 'metal', label: '金', value: 40 }],
  modules: {
    personality: { title: '性格题', summary: '性格摘要', advantages: ['a'], suggestions: ['b'] },
    career: { title: '事业题', summary: '事业摘要', advantages: ['a'], suggestions: ['b'] },
    love: { title: '感情题', summary: '感情摘要', advantages: ['a'], suggestions: ['b'] },
    wealth: { title: '财富题', summary: '财富摘要', advantages: ['a'], suggestions: ['b'] },
    health: { title: '健康题', summary: '健康摘要', advantages: ['a'], suggestions: ['b'] },
  },
  timeline: [{ year: 2026, title: '流年', summary: 's', detail: { opportunities: ['o'], risks: ['r'], actions: ['a'] } }],
} as unknown as DestinyReport;

describe('DestinyShell 性格模块一键追问透传（US-1）', () => {
  afterEach(() => cleanup());

  it('八字结果壳去除「AI 命理大师 / 真实模型 / 深度学习驱动」残留文案（BUG-09）', () => {
    render(<DestinyShell report={null} activeModule="bazi" onModuleChange={vi.fn()} />);
    expect(document.body.textContent).not.toContain('AI 命理大师');
    expect(document.body.textContent).not.toContain('真实模型');
    expect(document.body.textContent).not.toContain('深度学习驱动');
    expect(document.body.textContent).toContain('本地排盘');
  });

  it('点性格 Tab 的「追问性格」后，传给抽屉的 queuedQuestion 携带 focus.module="personality" 与性格文案', () => {
    render(<DestinyShell report={report} activeModule="bazi" onModuleChange={vi.fn()} />);
    const personalityTab = screen.getByRole('tab', { name: '性格' });
    fireEvent.mouseDown(personalityTab, { button: 0 });
    fireEvent.pointerDown(personalityTab, { button: 0 });
    fireEvent.click(personalityTab);

    fireEvent.click(screen.getByRole('button', { name: '追问性格' }));
    const lastProps = mockDrawerProps[mockDrawerProps.length - 1];
    const q = lastProps?.queuedQuestion as { text: string; focus?: { module?: string } } | undefined;
    expect(q).toBeTruthy();
    expect(q!.focus?.module).toBe('personality');
    expect(q!.text).toContain('【性格】');
  });
});

describe('八字结果壳「修改生辰」次按钮与隐藏步隔离（US-7 / US-14）', () => {
  it('重排入口文案为「修改生辰」且为 outline 次按钮而非实心主按钮', () => {
    render(
      <DestinyShell
        report={report}
        activeModule="bazi"
        onModuleChange={vi.fn()}
        onRecalculate={vi.fn()}
      />
    );
    const btn = screen.getByRole('button', { name: '修改生辰' });
    expect(btn).toBeTruthy();
    expect(btn.className).not.toContain('from-blue-600 to-indigo-600');
    expect(btn.textContent).toBe('修改生辰');
    expect(screen.queryByRole('button', { name: '重新排盘' })).toBeNull();
  });

  it('BaziWorkspace 表单/结果互斥层在非当前步同时带 aria-hidden 与 inert', async () => {
    const { BaziWorkspace } = await import('../bazi-workspace');
    const { useDestinyWorkspaceStore } = await import('@/stores/destiny-workspace-store');
    useDestinyWorkspaceStore.getState().resetWorkspace('bazi');
    useDestinyWorkspaceStore.setState((s) => ({ bazi: { ...s.bazi, step: 'form', hasResult: false } }));

    const { container, unmount } = render(<BaziWorkspace isActive={false} activeModule="bazi" />);
    const formLayer = container.querySelector('[data-step-layer="form"]')!;
    const resultLayer = container.querySelector('[data-step-layer="result"]')!;
    expect(formLayer).not.toBeNull();
    expect(resultLayer).not.toBeNull();
    expect(formLayer.getAttribute('aria-hidden')).toBe('false');
    expect(formLayer.hasAttribute('inert')).toBe(false);
    expect(resultLayer.getAttribute('aria-hidden')).toBe('true');
    expect(resultLayer.hasAttribute('inert')).toBe(true);
    unmount();
  });
});

it('BaziWorkspace 在结果步时表单层 inert=true、结果层 inert=false（含合盘隔离外的非当前步）', async () => {
  const { BaziWorkspace } = await import('../bazi-workspace');
  const { useDestinyWorkspaceStore } = await import('@/stores/destiny-workspace-store');
  useDestinyWorkspaceStore.getState().resetWorkspace('bazi');
  useDestinyWorkspaceStore.setState((s) => ({ bazi: { ...s.bazi, step: 'result', hasResult: true } }));
  const { container, unmount } = render(<BaziWorkspace isActive={false} activeModule="bazi" />);
  const formLayer = container.querySelector('[data-step-layer="form"]') as HTMLElement;
  const resultLayer = container.querySelector('[data-step-layer="result"]') as HTMLElement;
  expect(formLayer.hasAttribute('inert')).toBe(true);
  expect(resultLayer.hasAttribute('inert')).toBe(false);
  expect(resultLayer.getAttribute('aria-hidden')).toBe('false');
  unmount();
  useDestinyWorkspaceStore.getState().resetWorkspace('bazi');
});

describe('八字抽屉打开时桌面常驻右栏让位（C-3）', () => {
  it('抽屉未打开时桌面常驻右栏可见；触发打开后右栏加 invisible + inert + aria-hidden 但不从布局移除（保留占位防跳动）；关闭后恢复可见', () => {
    render(<DestinyShell report={report} activeModule="bazi" onModuleChange={vi.fn()} />);
    const rail = screen.getByTestId('destiny-right-rail');
    expect(rail.className).not.toContain('invisible');
    expect(rail.getAttribute('aria-hidden')).toBeNull();

    // 点击右栏内任意追问入口（右栏顶部 AI 追问按钮）
    const askBtns = screen.getAllByRole('button').filter((b) => (b.textContent || '').includes('AI 追问'));
    expect(askBtns.length).toBeGreaterThan(0);
    fireEvent.click(askBtns[0]);
    expect(rail.className).toContain('invisible');
    expect(rail.getAttribute('inert')).not.toBeNull();
    expect(rail.getAttribute('aria-hidden')).toBe('true');

    const lastProps = mockDrawerProps[mockDrawerProps.length - 1];
    act_onOpenChange(lastProps, false);
    expect(rail.className).not.toContain('invisible');
    expect(rail.getAttribute('aria-hidden')).toBeNull();
  });
});

import { act } from '@testing-library/react';
function act_onOpenChange(props: Record<string, unknown> | undefined, open: boolean) {
  const fn = props?.onOpenChange as ((v: boolean) => void) | undefined;
  act(() => { fn?.(open); });
}

it('按年份追问时带 focus.year，问题指向该年所在的大运而非当前大运', () => {
  render(<DestinyShell report={report} activeModule="bazi" onModuleChange={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /2026/ }));
  fireEvent.click(screen.getByRole('button', { name: '追问 2026 年' }));
  const q = mockDrawerProps[mockDrawerProps.length - 1]?.queuedQuestion as { text: string; focus?: { year?: number } };
  expect(q.focus?.year).toBe(2026);
  expect(q.text).toContain('该年所在的大运');
  expect(q.text).not.toContain('当前大运');
  cleanup();
});
