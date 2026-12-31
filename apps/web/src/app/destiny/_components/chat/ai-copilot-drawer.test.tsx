import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AICoPilotDrawer, reportSessionKey } from './ai-copilot-drawer';
import { clearCopilotMemory, writeCopilotMemory } from '@/lib/destiny/bazi-copilot-memory';
import type { DestinyReport } from '../types';
import { authFetch } from '@/lib/api/client';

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
    expect(drawer.className).toContain('lg:right-0');

    const overlayBtn = document.querySelector('.bg-slate-950\\/50.backdrop-blur-md') as HTMLElement;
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


describe('八字抽屉上下文 badge 胶囊列表（共享壳集成）', () => {
  it('有报告时展开详情显示性别与四柱 badge 胶囊，无 report.pillars 字段/空柱不误拼空 badge；聚焦大运时含聚焦 badge', () => {
    const rep = {
      profile: { genderLabel: '乾造' },
      pillars: [{ label: '年柱', stem: '辛', branch: '巳' }, { label: '空柱', stem: '', branch: '' }],
      elements: [],
    } as unknown as DestinyReport;
    render(<AICoPilotDrawer open onOpenChange={vi.fn()} report={rep} focusDecade={{ decadeName: '己丑', label: '己丑大运' } as never} />);
    fireEvent.click(screen.getByRole('button', { name: /详情/ }));
    const list = screen.getByTestId('copilot-context-badges');
    expect(list.textContent).toContain('乾造');
    expect(list.textContent).toContain('年柱 辛巳');
    expect(list.textContent).not.toContain('空柱');
    expect(list.textContent).toContain('己丑大运');
    expect(screen.getByTestId('copilot-brief-summary').textContent).toContain('已带入：');
  });

  it('合盘上下文时展示关系类型与关心标签 badge；无关系类型字段时不拼「关系类型：undefined」', async () => {
    cleanup();
    render(<AICoPilotDrawer open onOpenChange={vi.fn()} report={null} compatConfig={{ relationType: '', focusTags: ['婚姻', ' '], selfBirth: { name: '甲', gender: 'male', calendarType: 'solar', birthDate: { year: 1990, month: 1, day: 1 }, birthTime: { hour: '8', minute: '0' }, location: { name: '北京', lat: 39.9, lon: 116.4 } }, partnerBirth: { name: '乙', gender: 'female', calendarType: 'solar', birthDate: { year: 1992, month: 2, day: 2 }, birthTime: { hour: '9', minute: '0' }, location: { name: '上海', lat: 31.2, lon: 121.5 } }, selfDisplayName: '甲', partnerDisplayName: '乙' } as never} />);
    fireEvent.click(screen.getByRole('button', { name: /详情/ }));
    const list = screen.getByTestId('copilot-context-badges');
    expect(list.textContent).toContain('婚姻');
    expect(list.textContent).not.toContain('关系类型：');
    expect(list.textContent).not.toContain('undefined');
  });
});

it('只有天干无地支（stem=辛 branch=""）时仍生成干支 badge（验证 stems/branches 判断非 && 关系）', () => {
  const rep = { profile: { genderLabel: '' }, pillars: [{ label: '年柱', stem: '辛', branch: '' }], elements: [] } as unknown as DestinyReport;
  render(<AICoPilotDrawer open onOpenChange={vi.fn()} report={rep} />);
  fireEvent.click(screen.getByRole('button', { name: /详情/ }));
  expect(screen.getByTestId('copilot-context-badges').textContent).toContain('年柱 辛');
});

it('contextBadges 为空（无性别与干支）但 summary 非空时，顶栏 contextSummary 仍展示 briefSummary（杀 || 改 && 变异）', () => {
  const rep = { profile: { genderLabel: '' }, pillars: [], elements: [] } as unknown as DestinyReport;
  render(<AICoPilotDrawer open onOpenChange={vi.fn()} report={rep} />);
  const brief = screen.getByTestId('copilot-brief-summary');
  expect(brief.textContent?.length).toBeGreaterThan(0);
  expect(brief.textContent).toContain('已结合当前报告');
});

describe('八字快捷追问的年份取报告首个流年', () => {
  beforeEach(() => {
    clearCopilotMemory();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-15T12:00:00+08:00'));
    vi.mocked(authFetch).mockReset();
    vi.mocked(authFetch).mockResolvedValue(new Response('', { status: 500 }));
  });
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it('公历已进 2027、报告首个流年仍是 2026 时，按钮与发送内容都用 2026', async () => {
    const rep = { ...report, timeline: [{ year: 2026 }] } as unknown as DestinyReport;
    render(<AICoPilotDrawer open onOpenChange={vi.fn()} report={rep} />);
    expect(screen.queryByRole('button', { name: '2027年事业' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '2026年事业' }));
    await waitFor(() => expect(authFetch).toHaveBeenCalled());
    const body = JSON.parse(String(vi.mocked(authFetch).mock.calls[0][1]?.body));
    expect(body.focusYear).toBe(2026);
    expect(body.question).toContain('该年所在的大运');
  });
});

describe('八字追问会话按性别区分', () => {
  beforeEach(() => clearCopilotMemory());
  afterEach(cleanup);

  it('同一生辰换性别后看不到上一个命盘的对话', () => {
    writeCopilotMemory(reportSessionKey(report), [{ id: 'u1', role: 'user', content: '男命的问题', status: 'complete' }]);
    const female = { ...report, profile: { ...report.profile, genderLabel: '坤造' } } as DestinyReport;
    expect(reportSessionKey(female)).not.toBe(reportSessionKey(report));
    render(<AICoPilotDrawer open onOpenChange={vi.fn()} report={female} />);
    expect(screen.queryByText('男命的问题')).not.toBeInTheDocument();
  });
});
