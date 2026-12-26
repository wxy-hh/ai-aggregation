import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { ZiweiPalaceGrid } from './ziwei-palace-grid';
import type { ZiweiChartData } from '@/app/destiny/_components/types';

function makeChart(lunarBirthYear?: number): ZiweiChartData {
  const branches = ['寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥', '子', '丑'];
  return {
    solarDate: '1990-5-15',
    lunarDate: '一九九〇年四月廿一',
    chineseDate: '庚午 辛巳 庚辰 壬午',
    time: '午时',
    timeRange: '11:00~13:00',
    sign: '金牛',
    zodiac: '马',
    yearStem: '庚',
    yearBranch: '午',
    soulPalaceBranch: '寅',
    bodyPalaceBranch: '午',
    soul: '禄存',
    body: '火星',
    fiveElementsClass: '木三局',
    sihua: { lu: '太阳', quan: '武曲', ke: '太阴', ji: '天同' },
    lunarBirthYear,
    palaces: branches.map((branch, idx) => ({
      name: ['命宫', '兄弟', '夫妻', '子女', '财帛', '疾厄', '迁移', '仆役', '官禄', '田宅', '福德', '父母'][idx],
      heavenlyStem: '甲',
      earthlyBranch: branch,
      isBodyPalace: branch === '午',
      isOriginalPalace: false,
      majorStars: [],
      minorStars: [],
      adjectiveStars: [],
      changsheng12: '长生',
      stageRange: [3 + idx * 10, 12 + idx * 10],
      stageStem: '甲',
      ages: [],
    })),
  };
}

describe('ZiweiPalaceGrid 大限与流年标记', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('按当前农历年地支标记流年宫，按虚岁标记大限宫', () => {
    vi.useFakeTimers();
    // 2026-03-01：农历 2026 丙午年，虚岁 = 2026 - 2000 + 1 = 27
    vi.setSystemTime(new Date(2026, 2, 1, 12, 0, 0));
    const chart = makeChart(2000);
    const { container } = render(
      <ZiweiPalaceGrid chart={chart} activePalaceLabel="命宫" onPalaceSelect={() => {}} />
    );
    expect(container.textContent).toContain('· 流年');
    // 午宫的 stageRange[0]=3+4*10=43，27 岁落在「寅」宫（stageRange 3-12）？按序号 0 为 3-12，idx=2 辰为 23-32 含 27
    expect(container.textContent).toContain('· 当前大限');
    const cards = Array.from(container.querySelectorAll('button'));
    const yearCard = cards.find((c) => (c.textContent || '').includes('· 流年'));
    expect(yearCard?.textContent).toContain('午');
    const decadeCard = cards.find((c) => (c.textContent || '').includes('· 当前大限'));
    expect(decadeCard?.textContent).toContain('23-32');
  });

  it('缺少 lunarBirthYear 时不标大限与流年（旧档案兼容）', () => {
    const { container } = render(
      <ZiweiPalaceGrid chart={makeChart(undefined)} activePalaceLabel="命宫" onPalaceSelect={() => {}} />
    );
    expect(container.textContent).not.toContain('· 流年');
    expect(container.textContent).not.toContain('· 当前大限');
    expect(screen.getByTestId('ziwei-palace-grid')).toBeTruthy();
  });
});
