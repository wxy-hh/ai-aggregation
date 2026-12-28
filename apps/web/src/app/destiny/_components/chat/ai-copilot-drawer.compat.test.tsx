import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AICoPilotDrawer } from './ai-copilot-drawer';
import { buildCompatQuickAsks, type CompatibilityCopilotConfig } from './compat-copilot-config';
import { clearCopilotMemory } from '@/lib/destiny/bazi-copilot-memory';
import type { DestinyReport } from '../types';

vi.mock('@/lib/api/client', () => ({ authFetch: vi.fn() }));

const personalReport = {
  profile: { name: '张三', genderLabel: '乾造', birthText: '1993年10月1日 09:31', locationText: '上海' },
  pillars: [{ label: '日柱', stem: '乙', branch: '卯', element: 'wood', tooltip: '' }],
  elements: [],
  tenGods: [],
} as unknown as DestinyReport;

// 模拟合盘报告：没有 report.pillars / report.elements，只有 profile 占位
const compatReportLike = {
  profile: { name: '小明 × 小红', genderLabel: '合盘', birthText: '合盘', locationText: '上海 / 杭州' },
} as unknown as DestinyReport;

const compatConfig: CompatibilityCopilotConfig = {
  selfBirth: {
    name: '小明',
    gender: 'male',
    calendarType: 'solar',
    birthDate: { year: 1993, month: 10, day: 1 },
    birthTime: { hour: '09', minute: '31' },
    location: { name: '上海', lat: 31.23, lon: 121.47 },
  },
  partnerBirth: {
    name: '小红',
    gender: 'female',
    calendarType: 'solar',
    birthDate: { year: 1995, month: 8, day: 20 },
    birthTime: { hour: '14', minute: '05' },
    location: { name: '杭州', lat: 30.27, lon: 120.15 },
  },
  relationType: 'partnership',
  focusTags: ['风险共识'],
  selfDisplayName: '小明',
  partnerDisplayName: '小红',
};

describe('AICoPilotDrawer 合盘模式', () => {
  beforeEach(() => clearCopilotMemory());
  afterEach(cleanup);

  it('传入 compatConfig 时展示中文标题、合盘快捷问题与摘要，不读取 report.pillars', () => {
    render(
      <AICoPilotDrawer
        open
        onOpenChange={vi.fn()}
        report={compatReportLike}
        compatConfig={compatConfig}
      />
    );
    expect(screen.getAllByText('命理顾问追问').length).toBeGreaterThan(0);
    expect(screen.getByText('小明 × 小红 · 当前聚焦：合作视角')).toBeInTheDocument();
    for (const item of buildCompatQuickAsks('partnership')) {
      expect(screen.getByRole('button', { name: item.label })).toBeInTheDocument();
    }
    expect(screen.queryByRole('button', { name: '性格底色' })).not.toBeInTheDocument();
    expect(screen.getByTestId('destiny-copilot-drawer')).toBeInTheDocument();
    expect(screen.getByLabelText('关闭追问抽屉')).toHaveClass('h-11', 'w-11', 'shrink-0');
  });

  it('不传 compatConfig 时保持个人八字行为（默认折叠摘要，点详情展开完整盘面上下文）', () => {
    render(<AICoPilotDrawer open onOpenChange={vi.fn()} report={personalReport} />);
    expect(screen.getAllByText('命理顾问追问').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /详情/ }));
    expect(screen.getByText(/盘面摘要：乾造/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '性格底色' })).toBeInTheDocument();
  });
});
