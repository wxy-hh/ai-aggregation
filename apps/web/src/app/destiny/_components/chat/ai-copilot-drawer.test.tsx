import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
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
