import { describe, expect, it } from 'vitest';
import {
  buildCompatibilityChartFacts,
  computeHarmonyScore,
} from './compatibility-chart';
import { computeBaziChart } from '@repo/shared/bazi-chart';

const personA = {
  name: '我',
  gender: 'male' as const,
  calendarType: 'solar' as const,
  birthDate: { year: 1990, month: 5, day: 12 },
  birthTime: { hour: '08', minute: '30' },
  location: { name: '上海', lat: 31.2, lon: 121.5 },
};

const personB = {
  name: '小星',
  gender: 'female' as const,
  calendarType: 'solar' as const,
  birthDate: { year: 1992, month: 8, day: 20 },
  birthTime: { hour: '16', minute: '45' },
  location: { name: '北京', lat: 39.9, lon: 116.4 },
};

describe('compatibility-chart（ADR-0093 完整生辰事实）', () => {
  it('双方四柱完整（含时柱）且无缺失降级提示', () => {
    const facts = buildCompatibilityChartFacts({ self: personA, partner: personB });
    expect(facts.self.pillars).toHaveLength(4);
    expect(facts.partner.pillars).toHaveLength(4);
    expect(facts.partner.hasHourPillar).toBe(true);
    expect(facts.completeness.self).toBe('full');
    expect(facts.completeness.partner).toBe('full');
    expect(facts.completeness.labels).toEqual([]);
  });

  it('computeHarmonyScore 确定性且分数落在 28–92，不含缺时辰提示', () => {
    const self = computeBaziChart(personA);
    const partner = computeBaziChart(personB);
    const a = computeHarmonyScore(self, partner);
    const b = computeHarmonyScore(self, partner);
    expect(a).toEqual(b);
    expect(a.score).toBeGreaterThanOrEqual(28);
    expect(a.score).toBeLessThanOrEqual(92);
    expect(a.hints.some((h) => h.includes('未提供出生时间'))).toBe(false);
  });

  it('isStandardTime=true 时不扣减夏令时，false/缺省时扣减 60 分钟（时柱不同）', () => {
    const basePerson = {
      name: '我',
      gender: 'male' as const,
      calendarType: 'solar' as const,
      birthDate: { year: 1988, month: 7, day: 1 },
      location: { name: '上海', lat: 31.2, lon: 120, timezone: 'Asia/Shanghai' },
    };
    const run = (isStandardTime?: boolean) =>
      buildCompatibilityChartFacts({
        self: { ...basePerson, birthTime: { hour: '12', minute: '00', isStandardTime } },
        partner: { ...basePerson, birthTime: { hour: '12', minute: '00', isStandardTime } },
      });

    const off = run(true);
    const on = run(false);
    const onExplicit = run(undefined);
    expect(off.self.pillars.find((p) => p.label === '时柱')?.branch).toBe('午');
    expect(on.self.pillars.find((p) => p.label === '时柱')?.branch).toBe('巳');
    expect(onExplicit.self.pillars.find((p) => p.label === '时柱')?.branch).toBe('巳');
  });

  it('经度 0 原样保留（不被当作空值跳过）', () => {
    const factsZero = buildCompatibilityChartFacts({
      self: { ...personA, location: { name: '本初子午线', lat: 0, lon: 0, timezone: 'Asia/Shanghai' } },
      partner: { ...personB, location: { name: '赤道点', lat: 0, lon: 0, timezone: 'Asia/Shanghai' } },
    });
    expect(factsZero.self.pillars).toHaveLength(4);
    expect(factsZero.completeness.self).toBe('full');
  });
});

describe('compatibility-chart 名称与地支补充断言', () => {
  it('姓名为空或纯空白时回退为「我」与「TA」，非空时保留原名', () => {
    const blankSelf = buildCompatibilityChartFacts({ self: { ...personA, name: '   ' }, partner: { ...personB, name: '' } });
    expect(blankSelf.self.name).toBe('我');
    expect(blankSelf.partner.name).toBe('TA');

    const named = buildCompatibilityChartFacts({ self: personA, partner: personB });
    expect(named.self.name).toBe('我');
    expect(named.partner.name).toBe('小星');
  });

  it('双方四柱中确实包含时柱（过滤排除时柱的条件必须真实生效）', () => {
    const facts = buildCompatibilityChartFacts({ self: personA, partner: personB });
    expect(facts.self.pillars.some((p) => p.label === '时柱')).toBe(true);
    expect(facts.partner.pillars.some((p) => p.label === '时柱')).toBe(true);
  });
});

describe('computeHarmonyScore 非时柱重叠分精确公式断言', () => {
  it('分数严格等于五行平衡分 + 日主分 + 年月日地支重叠分（每处 5 分，排除时柱）+ 12，且双方向同一输入完全确定', () => {
    // 同年同月同日、不同时辰：年月日三柱地支全部重叠（3 处 × 5 = 15 分）
    const twinSelf = computeBaziChart({ ...personA, birthTime: { hour: '08', minute: '30' } });
    const twinPartner = computeBaziChart({ ...personA, birthTime: { hour: '20', minute: '30' } });

    const expectedTwin = (() => {
      const weightsOf = (b: typeof twinSelf) => Object.fromEntries(b.elementStats.map((e) => [e.key, e.weight])) as Record<string, number>;
      const a = weightsOf(twinSelf);
      const b = weightsOf(twinPartner);
      let balance = 0;
      for (const k of ['metal', 'wood', 'water', 'fire', 'earth']) {
        const x = a[k] ?? 0, y = b[k] ?? 0;
        balance += Math.max(Math.max(0, 12 - Math.abs(x - y)), Math.min(x, y, 12));
      }
      const balanceScore = Math.min(40, Math.round((balance / 60) * 40));
      const dayScore = twinSelf.dayMaster.stem === twinPartner.dayMaster.stem ? 18 : 22;
      const selfBranches = new Set(twinSelf.pillars.filter((p) => p.label !== '时柱').map((p) => p.branch));
      let overlap = 0;
      twinPartner.pillars.filter((p) => p.label !== '时柱').forEach((p) => { if (selfBranches.has(p.branch)) overlap += 1; });
      const overlapScore = Math.min(20, overlap * 5);
      return Math.max(28, Math.min(92, Math.round(balanceScore + dayScore + overlapScore + 12)));
    })();

    const res = computeHarmonyScore(twinSelf, twinPartner);
    expect(res.score).toBe(expectedTwin);
    // 若把 filter 条件变异成只保留时柱，partner 地支会变成时支（与自身时支不同、与 self 时支相等计 1 处 = 5 分而非 15 分），此处精确拦截
    const branchesNonHour = twinSelf.pillars.filter((p) => p.label !== '时柱').map((p) => p.branch);
    const hourBranch = twinSelf.pillars.find((p) => p.label === '时柱')!.branch;
    expect(branchesNonHour).not.toContain(hourBranch);
  });
});
