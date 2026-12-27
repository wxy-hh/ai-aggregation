import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { ZiweiPalaceGrid } from './ziwei-palace-grid';
import type { ZiweiChartData } from './types';

describe('ZiweiPalaceGrid 大限首尾虚岁均包含', () => {
  afterEach(() => { cleanup(); vi.useRealTimers(); });
  it('虚岁恰好等于大限起始与结束年龄时也命中（闭区间）', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 2, 1, 12, 0, 0));
    const branches = ['寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥', '子', '丑'];
    const chart: ZiweiChartData = {
      solarDate: '2000-2-5', lunarDate: '', chineseDate: '', time: '', timeRange: '', sign: '', zodiac: '',
      yearStem: '庚', yearBranch: '辰', soulPalaceBranch: '寅', bodyPalaceBranch: '寅', soul: '', body: '',
      fiveElementsClass: '木三局', sihua: { lu: '', quan: '', ke: '', ji: '' }, lunarBirthYear: 2000,
      palaces: branches.map((branch, idx) => ({
        name: ['命宫', '兄弟', '夫妻', '子女', '财帛', '疾厄', '迁移', '仆役', '官禄', '田宅', '福德', '父母'][idx],
        heavenlyStem: '甲', earthlyBranch: branch, isBodyPalace: false, isOriginalPalace: false,
        majorStars: [], minorStars: [], adjectiveStars: [], changsheng12: '长生',
        stageRange: idx === 0 ? [27, 36] : idx === 1 ? [17, 27] : [50, 59], stageStem: '甲', ages: [],
      })),
    };
    const { container } = render(<ZiweiPalaceGrid chart={chart} activePalaceLabel="命宫" onPalaceSelect={() => {}} />);
    const decades = Array.from(container.querySelectorAll('article')).filter((b) => (b.textContent || '').includes('· 当前大限'));
    expect(decades.length).toBe(2);
  });
});
