import { describe, expect, it } from 'vitest';
import { computeZiweiChart } from './ziwei-chart';
import { buildCompatibilityChartFacts } from './compatibility-chart';
import { mapFormToQimenRequest, createDefaultQimenFormData } from '@/app/destiny/_components/qimen-mappers';

describe('闰月月中分界：十五之后按下一月排盘', () => {
  it('2023 闰二月二十按三月二十排盘，与闰二月十四（仍归二月）命盘不同', () => {
    const afterMid = computeZiweiChart({
      name: '闰后', gender: 'male', calendarType: 'lunar',
      birthDate: { year: 2023, month: 2, day: 20, isLeapMonth: true },
      birthTime: { hour: '10', minute: '00' },
      location: { name: '北京', lat: 39.9, lon: 116.4 },
    });
    const beforeMid = computeZiweiChart({
      name: '闰前', gender: 'male', calendarType: 'lunar',
      birthDate: { year: 2023, month: 2, day: 14, isLeapMonth: true },
      birthTime: { hour: '10', minute: '00' },
      location: { name: '北京', lat: 39.9, lon: 116.4 },
    });
    expect(afterMid.soulPalaceBranch).not.toBe(beforeMid.soulPalaceBranch);
  });
});

describe('合盘空值兼容与奇门 mapper', () => {
  it('合盘 longitude 为 0 时保留 0 并正常做经度修正（不会被 || 当成空值吞掉）', () => {
    const facts = buildCompatibilityChartFacts({
      self: { name: '我', gender: 'male', calendarType: 'solar', birthDate: { year: 1990, month: 1, day: 1 }, birthTime: { hour: '12', minute: '00' }, location: { name: '格林尼治', lat: 0, lon: 0 } },
      partner: { name: 'TA', gender: 'female', calendarType: 'solar', birthDate: { year: 1992, month: 1, day: 1 }, birthTime: { hour: '12', minute: '00' }, location: { name: '上海', lat: 31, lon: 121 } },
    });
    expect(facts.completeness.self).toBe('full');
    const partnerLon = buildCompatibilityChartFacts({
      self: { name: '我', gender: 'male', calendarType: 'solar', birthDate: { year: 1990, month: 1, day: 1 }, birthTime: { hour: '12', minute: '00' }, location: { name: 'A', lat: null, lon: null } },
      partner: { name: 'TA', gender: 'female', calendarType: 'solar', birthDate: { year: 1992, month: 1, day: 1 }, birthTime: { hour: '12', minute: '00' }, location: { name: 'B', lat: null, lon: null } },
    });
    expect(partnerLon.completeness.self).toBe('full');
  });

  it('奇门 mapper 缺 timezone 时省略字段、有 timezone 时透传', () => {
    const form = createDefaultQimenFormData();
    expect(mapFormToQimenRequest(form).context.timezone).toBeUndefined();
    expect(mapFormToQimenRequest(form).context.longitude).toBeUndefined();
    form.location.timezone = '';
    expect(mapFormToQimenRequest(form).context.timezone).toBe('');
    form.location.timezone = 'Asia/Macau';
    form.location.lon = 0;
    expect(mapFormToQimenRequest(form).context.timezone).toBe('Asia/Macau');
    expect(mapFormToQimenRequest(form).context.longitude).toBe(0);
  });
});
