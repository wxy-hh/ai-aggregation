/**
 * 起运状态判定：童限/未起运/超出末步大限时不得给出别的年龄段的大限。
 */
import { describe, expect, it } from 'vitest';
import { lunarNewYearToSolarYmd } from '@repo/shared/lunar-calendar';
import { composeZiweiReport } from './compose-report';
import { describeZiweiDecade } from './decade';
import { computeZiweiAstrolabeAndChart } from './ziwei-chart';

const birth = (year: number, month: number, day: number) => ({
  name: '起运样本',
  gender: 'male' as const,
  calendarType: 'solar' as const,
  birthDate: { year, month, day },
  birthTime: { hour: '10', minute: '00' },
  location: { name: '北京', lat: 39.9, lon: 116.4 },
});

/** 2025-06-15 10:00 生，火六局：虚岁 6（农历 2030 年）起运 */
const child = computeZiweiAstrolabeAndChart(birth(2025, 6, 15));
const at = (lunarYear: number) => child.astrolabe.horoscope(lunarNewYearToSolarYmd(lunarYear));

describe('describeZiweiDecade', () => {
  it('虚岁 0 与童限各年都判为未起运', () => {
    for (let year = 2024; year <= 2029; year += 1) {
      expect(describeZiweiDecade(child.astrolabe, at(year)), String(year)).toEqual({ kind: 'childhood' });
    }
  });

  it('起运后给出命宫大限的干支与虚岁区间', () => {
    const decade = describeZiweiDecade(child.astrolabe, at(2030));
    const life = child.astrolabe.palaces.find((p) => p.name === '命宫')!;
    expect(decade).toEqual({
      kind: 'decade',
      stemBranch: `${life.heavenlyStem}${life.earthlyBranch}`,
      palaceIndex: life.index,
      startAge: 6,
      endAge: 15,
    });
  });

  it('超过末步大限时判为超出范围', () => {
    const old = computeZiweiAstrolabeAndChart(birth(1900, 3, 1));
    expect(describeZiweiDecade(old.astrolabe, old.astrolabe.horoscope('2026-12-31'))).toEqual({ kind: 'beyond' });
  });
});

describe('起运前的三年流年文字', () => {
  const report = composeZiweiReport({
    input: birth(2025, 6, 15),
    chartData: child.chartData,
    astrolabe: child.astrolabe,
    referenceDate: new Date('2026-12-31T12:00:00'),
  });

  it('写「尚未起运（童限）」，不出现大限虚岁区间', () => {
    expect(report.timeline).toHaveLength(3);
    for (const item of report.timeline) {
      expect(item.summary).toContain('尚未起运（童限）');
      expect(item.summary).not.toMatch(/大限（虚岁/);
    }
  });

  it('已起运的命盘仍给大限区间', () => {
    const adult = computeZiweiAstrolabeAndChart(birth(1990, 5, 20));
    const adultReport = composeZiweiReport({
      input: birth(1990, 5, 20),
      chartData: adult.chartData,
      astrolabe: adult.astrolabe,
      referenceDate: new Date('2026-12-31T12:00:00'),
    });
    for (const item of adultReport.timeline) {
      expect(item.summary).toMatch(/大限（虚岁 \d+–\d+）/);
      expect(item.summary).not.toContain('童限');
    }
  });
});
