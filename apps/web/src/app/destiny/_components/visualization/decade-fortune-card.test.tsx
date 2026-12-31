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
