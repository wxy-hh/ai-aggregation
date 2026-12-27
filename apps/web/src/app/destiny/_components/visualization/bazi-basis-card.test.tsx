import '@testing-library/jest-dom/vitest';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { computeBaziChart } from '@repo/shared';
import { describe, expect, it, vi } from 'vitest';
import { BaziBasisCard } from './bazi-basis-card';

vi.mock('@/assets/image/bazi.svg', () => ({
  default: { src: '/bazi.svg' },
}));

function chartOf(overrides: Partial<Parameters<typeof computeBaziChart>[0]> = {}, isLeap = false) {
  const input: Parameters<typeof computeBaziChart>[0] = {
    name: '测试',
    gender: 'male',
    calendarType: 'solar',
    birthDate: { year: 2000, month: 2, day: 4 },
    birthTime: { hour: '20', minute: '45' },
    location: { name: '北京', lat: 39.9, lon: 116.4 },
    ...overrides,
  };
  void isLeap;
  return computeBaziChart(input, { referenceYear: 2026 });
}

describe('BaziBasisCard 时间链展示', () => {
  it('时间链分别显示北京时间（未扣夏令时）与真太阳时', () => {
    render(<BaziBasisCard baziBasis={chartOf()} />);
    fireEvent.click(screen.getByRole('button', { name: /查看校正明细/ }));

    expect(screen.getByText('北京时间')).toBeInTheDocument();
    expect(screen.queryByText('北京时间（已扣夏令时）')).not.toBeInTheDocument();
    expect(screen.getAllByText('真太阳时').length).toBeGreaterThan(0);
    // 标准时 20:45，真太阳时约 20:17，两者不同
    expect(screen.getAllByText(/2000年2月4日 20:45/).length).toBeGreaterThan(0);
  });

  it('实际扣减夏令时时标注「北京时间（已扣夏令时）」', () => {
    const basis = chartOf({
      birthDate: { year: 1988, month: 5, day: 5 },
      birthTime: { hour: '16', minute: '3' },
    });
    render(<BaziBasisCard baziBasis={basis} />);
    fireEvent.click(screen.getByRole('button', { name: /查看校正明细/ }));

    expect(screen.getByText('北京时间（已扣夏令时）')).toBeInTheDocument();
    expect(screen.queryByText('北京时间')).not.toBeInTheDocument();
  });

  it('闰月生辰农历文本带「闰」，非闰不带', () => {
    const leap = computeBaziChart({
      name: '测试',
      gender: 'female',
      calendarType: 'lunar',
      birthDate: { year: 2025, month: 6, day: 15, isLeapMonth: true },
      birthTime: { hour: '12', minute: '0' },
      location: { name: '北京', lat: 39.9, lon: 116.4 },
    });
    const { unmount } = render(<BaziBasisCard baziBasis={leap} />);
    fireEvent.click(screen.getByRole('button', { name: /查看校正明细/ }));
    expect(screen.getAllByText(/农历乙巳年闰六月十五/).length).toBeGreaterThan(0);
    unmount();

    const nonLeap = computeBaziChart({
      name: '测试',
      gender: 'female',
      calendarType: 'lunar',
      birthDate: { year: 2025, month: 6, day: 15, isLeapMonth: false },
      birthTime: { hour: '12', minute: '0' },
      location: { name: '北京', lat: 39.9, lon: 116.4 },
    });
    render(<BaziBasisCard baziBasis={nonLeap} />);
    fireEvent.click(screen.getByRole('button', { name: /查看校正明细/ }));
    expect(screen.queryByText(/闰六月/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/农历乙巳年六月十五/).length).toBeGreaterThan(0);
  });
});
