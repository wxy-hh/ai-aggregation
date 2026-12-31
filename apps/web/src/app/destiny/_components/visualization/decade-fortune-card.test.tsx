import '@testing-library/jest-dom/vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { computeBaziChart } from '@repo/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DecadeFortuneCard } from './decade-fortune-card';

vi.mock('@/assets/image/dayun.svg', () => ({ default: { src: '/dayun.svg' } }));

const basis = computeBaziChart(
  {
    name: '测试',
    gender: 'male',
    calendarType: 'solar',
    birthDate: { year: 1990, month: 6, day: 15 },
    birthTime: { hour: '12', minute: '00' },
    location: { name: '', lat: null, lon: null },
  },
  { referenceYear: 2026 }
);

describe('DecadeFortuneCard 起运口径', () => {
  afterEach(cleanup);

  it('说明与底部标签都用首步大运的虚岁，交运时长与日期如实列出', () => {
    render(<DecadeFortuneCard baziBasis={basis} />);
    fireEvent.click(screen.getByRole('button', { name: '什么是大运？' }));
    const text = document.body.textContent ?? '';
    expect(text).toContain('出生后 7 年 5 个月 0 天交运（1997-11-15），按虚岁算 8 岁起运');
    expect(text).toContain('表格年份按虚岁排，与交运日期可能相差一年');
    expect(text).toContain('顺排 · 8 岁起运');
    expect(text).not.toContain('1 岁起运');
    expect(text).not.toContain('节气「');
  });
});

describe('DecadeFortuneCard 阶段标签', () => {
  afterEach(cleanup);

  // 当前大运取 2019–2028 年；虚岁故意给一个落在前半段的值，标签仍应按年份给「后五年」
  const active = { ...basis.decadeFortunes[2]!, startYear: 2019, endYear: 2028, active: true };
  const withInsight = {
    ...basis,
    decadeFortunes: [active],
    annualCycles: [{ ...basis.annualCycles[0]!, year: 2026, age: active.startAge }],
    decadeFortuneInsights: [
      {
        index: 0, name: active.name, stemTenGod: '正官', branchMainTenGod: '正印',
        summary: '总述', stemPhase: '前段建议', branchPhase: '后段建议', natalNotes: [],
      },
    ],
  };

  it('按当前年份在大运区间里的位置给前后五年', () => {
    render(<DecadeFortuneCard baziBasis={withInsight} />);
    expect(screen.getByText('当前后五年')).toBeInTheDocument();
    expect(screen.getByText('后五年：后段建议')).toBeInTheDocument();
  });
});
