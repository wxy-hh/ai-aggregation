import React from 'react';
import '@testing-library/jest-dom/vitest';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ReportRightRail } from './report-right-rail';
import type { PartialDestinyReport } from '../types';

vi.mock('@/assets/image/timeline.svg', () => ({ default: { src: '/t.svg' } }));

const report: PartialDestinyReport = {
  modules: {
    personality: { title: '温和里带着主见', summary: '性格模块摘要正文用于测试展示。', advantages: ['看得准场合'], suggestions: ['有意见趁早说'] },
    career: { title: '事业主题', summary: '事业模块摘要正文用于测试展示。', advantages: ['抗压'], suggestions: ['聚焦'] },
    love: { title: '感情主题', summary: '感情模块摘要正文用于测试展示。', advantages: ['重承诺'], suggestions: ['多表达'] },
    wealth: { title: '财运主题', summary: '财运模块摘要正文用于测试展示。', advantages: ['有数'], suggestions: ['先储蓄'] },
    health: { title: '健康主题', summary: '健康模块摘要正文用于测试展示。', advantages: ['执行好'], suggestions: ['勤活动'] },
  },
  timeline: [
    { year: 2026, title: '今年主题', summary: '今年摘要', detail: { opportunities: ['机会'], risks: ['需留意'], actions: ['行动'] } },
  ],
};

describe('ReportRightRail 性格 Tab 与模块追问入口（审查修复 F-4）', () => {
  it('右侧报告栏有「性格」Tab，点击后显示性格模块摘要并可一键触发 onAskModule("personality")；流年可触发 onAskYear', () => {
    const onAskModule = vi.fn();
    const onAskYear = vi.fn();
    const onOpenCopilot = vi.fn();
    render(<ReportRightRail report={report} onAskModule={onAskModule} onAskYear={onAskYear} onOpenCopilot={onOpenCopilot} />);

    const personalityTab = screen.getByRole('tab', { name: '性格' });
    fireEvent.mouseDown(personalityTab, { button: 0 });
    fireEvent.pointerDown(personalityTab, { button: 0 });
    fireEvent.click(personalityTab);
    expect(screen.getByText('性格模块摘要正文用于测试展示。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '追问性格' }));
    expect(onAskModule).toHaveBeenCalledWith('personality');

    // 流年卡展开后点「追问 2026 年」
    fireEvent.click(screen.getByRole('button', { name: /2026/ }));
    fireEvent.click(screen.getByRole('button', { name: /追问 2026 年/ }));
    expect(onAskYear).toHaveBeenCalledWith(2026);
  });
});

describe('流年时间轴「今年」胶囊排版（US-7）', () => {
  it('「今年」胶囊带 shrink-0 whitespace-nowrap，不被挤成竖排', () => {
    render(<ReportRightRail report={report} />);
    const badge = screen.getByText('今年');
    expect(badge.className).toContain('shrink-0');
    expect(badge.className).toContain('whitespace-nowrap');
  });
});

describe('右栏流年标题两行结构（B-U2）', () => {
  it('流年第一行年份 tabular-nums、第二行完整主题标题，「今年」胶囊 shrink-0 不折竖排', () => {
    render(<ReportRightRail report={{ ...report, timeline: [{ year: 2026, title: '岁运同行：输出表达见功夫', summary: 's', detail: { opportunities: [], risks: [], actions: [] } }] }} onAskModule={vi.fn()} onAskYear={vi.fn()} onOpenCopilot={vi.fn()} />);
    const block = screen.getAllByTestId('timeline-year-title')[0];
    expect(block).toBeTruthy();
    const paras = block.querySelectorAll('p');
    expect(paras.length).toBe(2);
    expect(paras[0].textContent).toBe('2026 年');
    expect(paras[0].className).toContain('tabular-nums');
    expect(paras[1].textContent).toBe('岁运同行：输出表达见功夫');
    expect(screen.getByText('今年').className).toContain('shrink-0');
  });
});

it('从已展开年份切到下一年时补偿上方收起的高度，追问指向新年份', () => {
  const onAskYear = vi.fn();
  const [first] = report.timeline!;
  render(<ReportRightRail report={{ ...report, timeline: [first, { ...first, year: 2027 }] }} onAskYear={onAskYear} />);
  const next = screen.getByRole('button', { name: /2027/ });
  const scroll = next.closest('.custom-scrollbar') as HTMLElement;
  Object.defineProperties(scroll, { clientHeight: { value: 640 }, scrollHeight: { value: 1400 } });
  scroll.style.overflowY = 'auto';
  scroll.scrollTop = 400;
  fireEvent.click(screen.getByRole('button', { name: /2026/ }));
  const rect = (top: number) => ({ top, bottom: top + 80 } as DOMRect);
  vi.spyOn(next, 'getBoundingClientRect').mockReturnValueOnce(rect(380)).mockReturnValue(rect(120));
  fireEvent.click(next);
  expect(scroll.scrollTop).toBe(140);
  expect(screen.queryByText('追问 2026 年')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '追问 2027 年' }));
  expect(onAskYear).toHaveBeenCalledWith(2027);
});

it('手机报告栏刚好放下内容时校正外层抽屉，刚好可见时不滚动', () => {
  const [first] = report.timeline!;
  const { container } = render(
    <div style={{ overflowY: 'auto' }}>
      <ReportRightRail report={{ ...report, timeline: [first, { ...first, year: 2027 }] }} />
    </div>
  );
  const drawer = container.firstElementChild as HTMLElement;
  const next = screen.getByRole('button', { name: /2027/ });
  const rail = next.closest('.custom-scrollbar') as HTMLElement;
  rail.style.overflowY = 'auto';
  Object.defineProperties(drawer, { clientHeight: { value: 600 }, scrollHeight: { value: 1200 } });
  drawer.scrollTop = 360;
  drawer.scrollBy = vi.fn();
  const firstButton = screen.getByRole('button', { name: /2026/ });
  vi.spyOn(drawer, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 600 } as DOMRect);
  vi.spyOn(firstButton.parentElement!, 'getBoundingClientRect').mockReturnValue({ top: 36, bottom: 588 } as DOMRect);
  fireEvent.click(firstButton);
  expect(drawer.scrollBy).not.toHaveBeenCalled();
  vi.spyOn(next, 'getBoundingClientRect')
    .mockReturnValueOnce({ top: 420 } as DOMRect)
    .mockReturnValue({ top: 180 } as DOMRect);
  fireEvent.click(next);
  expect(drawer.scrollTop).toBe(120);
  fireEvent.click(next);
  expect(next).toHaveAttribute('aria-expanded', 'false');
});
