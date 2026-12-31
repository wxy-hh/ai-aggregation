import { describe, expect, it } from 'vitest';
import type { BaziChartDecadeFortune } from '@repo/shared';
import { getDecadePhaseLabel } from './decade-fortune-insight';

const decade: BaziChartDecadeFortune = {
  index: 0, name: '乙酉', sixtyCycle: '乙酉', active: true,
  startAge: 30, endAge: 39, startYear: 2019, endYear: 2028,
};

describe('getDecadePhaseLabel', () => {
  it('按大运区间的年份分前后五年', () => {
    expect([2019, 2023, 2024, 2028].map((y) => getDecadePhaseLabel(decade, y))).toEqual(['前五年', '前五年', '后五年', '后五年']);
  });

  it('区间外或缺年份时不给标签', () => {
    expect([2018, 2029, null].map((y) => getDecadePhaseLabel(decade, y))).toEqual([null, null, null]);
  });
});
