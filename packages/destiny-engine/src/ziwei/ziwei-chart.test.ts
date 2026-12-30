import { describe, expect, it } from 'vitest';
import type { DestinyReportRequest } from '@repo/shared/destiny-report';
import { computeZiweiChart } from './ziwei-chart';
import { getCurrentZiweiAgeAndYearBranch } from '@repo/shared/lunar-calendar';

function baseInput(patch: Partial<DestinyReportRequest> & Record<string, unknown> = {}): DestinyReportRequest {
  return {
    name: '测试',
    gender: 'male',
    calendarType: 'solar',
    birthDate: { year: 1990, month: 5, day: 15 },
    birthTime: { hour: '12', minute: '00' },
    location: { name: '北京', lat: 39.9, lon: 116.4 },
    ...patch,
  } as DestinyReportRequest;
}

function starFingerprint(chart: ReturnType<typeof computeZiweiChart>): string {
  return chart.palaces
    .slice()
    .sort((a, b) => a.earthlyBranch.localeCompare(b.earthlyBranch))
    .map((p) => `${p.earthlyBranch}:${p.majorStars.map((s) => s.name).join('')}`)
    .join('|');
}

describe('computeZiweiChart 排盘修正（工单 01）', () => {
  it('农历生辰与对应公历生辰排出相同的十二宫主星', () => {
    // 1990-05-15 对应农历四月廿一
    const bySolar = computeZiweiChart(baseInput({ calendarType: 'solar', birthDate: { year: 1990, month: 5, day: 15 } }));
    const byLunar = computeZiweiChart(
      baseInput({ calendarType: 'lunar', birthDate: { year: 1990, month: 4, day: 21 } })
    );
    expect(byLunar.lunarDate).toBe(bySolar.lunarDate);
    expect(starFingerprint(byLunar)).toBe(starFingerprint(bySolar));
  });

  it('闰月开关生效：闰二月十五前后的盘中段前后按不同月份处理，非闰年闰月报错', () => {
    // 2023-03-31 是闰二月初十；2023-03-01 是平二月初十，两者农历月不同但闰月开关应区分
    const normal = computeZiweiChart(
      baseInput({ calendarType: 'lunar', birthDate: { year: 2023, month: 2, day: 10 } })
    );
    const leap = computeZiweiChart(
      baseInput({ calendarType: 'lunar', birthDate: { year: 2023, month: 2, day: 10, isLeapMonth: true } })
    );
    expect(normal.lunarDate).not.toBe(leap.lunarDate);
    expect(leap.lunarDate).toContain('闰');

    // 月中分界：闰二月十五与闰二月二十对应的排盘时辰/月份归属不同
    const beforeMid = computeZiweiChart(
      baseInput({ calendarType: 'lunar', birthDate: { year: 2023, month: 2, day: 10, isLeapMonth: true } })
    );
    const afterMid = computeZiweiChart(
      baseInput({ calendarType: 'lunar', birthDate: { year: 2023, month: 2, day: 20, isLeapMonth: true } })
    );
    expect(beforeMid.lunarDate).not.toBe(afterMid.lunarDate);

    // 2024 年无闰二月
    expect(() =>
      computeZiweiChart(
        baseInput({ calendarType: 'lunar', birthDate: { year: 2024, month: 2, day: 10, isLeapMonth: true } })
      )
    ).toThrow(/闰月/);
  });

  it('真太阳时跨日同步改日期：乌鲁木齐 00:30 跨到前一日，23:30 按晚子时处理', () => {
    const urumqi = computeZiweiChart(
      baseInput({
        calendarType: 'solar',
        birthDate: { year: 1990, month: 5, day: 15 },
        birthTime: { hour: '00', minute: '30' },
        location: { name: '乌鲁木齐', lat: 43.82, lon: 87.62 },
      })
    );
    expect(urumqi.solarDate).toContain('1990-5-14');
    expect(urumqi.timeRange).toContain('23');

    const lateZishi = computeZiweiChart(
      baseInput({
        calendarType: 'solar',
        birthDate: { year: 1990, month: 5, day: 15 },
        birthTime: { hour: '23', minute: '30' },
        location: { name: '北京', lat: 39.9, lon: 116.4 },
      })
    );
    expect(lateZishi.timeRange).toContain('23');
  });

  it('写入农历生年 lunarBirthYear 供虚岁计算', () => {
    const chart = computeZiweiChart(baseInput());
    expect(chart.lunarBirthYear).toBeGreaterThan(0);
  });

  it('身宫 glossary 主星与 isBodyPalace 宫位一致', () => {
    const chart = computeZiweiChart(baseInput());
    const body = chart.palaces.find((p) => p.isBodyPalace)!;
    const glossary = chart.personalizedGlossary ?? {};
    expect(glossary['身宫']).toBeDefined();
    if (body.majorStars.length > 0) {
      expect(glossary['身宫']).not.toContain('身宫为空宫');
      for (const s of body.majorStars) expect(glossary['身宫']).toContain(s.name);
    }
  });
});

describe('紫微虚岁与流年地支（按当前农历年现算）', () => {
  // 春节 2026-02-17 之前农历年仍是 2025（乙巳蛇年）；2026-03-01 已是丙午马年
  it('春节前按上一农历年计算流年地支与虚岁', () => {
    // 农历生年 2000（庚辰），2026-01-15 农历年 2025：流年支巳，虚岁 26
    const res = getCurrentZiweiAgeAndYearBranch(2000, new Date(2026, 0, 15));
    expect(res.yearBranch).toBe('巳');
    expect(res.nominalAge).toBe(26);
  });

  it('春节后按当年农历年：2026 丙午年流年宫在午', () => {
    const res = getCurrentZiweiAgeAndYearBranch(2000, new Date(2026, 2, 1));
    expect(res.yearBranch).toBe('午');
    expect(res.nominalAge).toBe(27);
  });
});
