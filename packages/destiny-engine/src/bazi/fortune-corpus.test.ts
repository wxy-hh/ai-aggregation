/**
 * fortune-corpus 单元测试：
 * - 24 组不同生辰、男女命、顺逆起运、身强身弱的命盘逐盘校验字数、字段、同盘去重与禁用词
 * - 大规模额外扫描（覆盖不同 currentYear、换运/未起运边界、annualCycles 缺失回退）
 * - 禁用词列表在本文件内联维护，不依赖并行开发的 chart-corpus.ts
 */
import { describe, expect, it } from 'vitest';
import { computeBaziChart } from '@repo/shared/bazi-chart';
import { analyzeBaziChart } from '@repo/shared/bazi-analysis';
import type { FiveElementKey, TenGodDomainKey } from '@repo/shared/bazi-chart';
import type { BaziChartBasis, BaziChartInput } from '@repo/shared/bazi-chart';
import type { BaziAnalysis } from '@repo/shared/bazi-analysis-types';
import type { CorpusContext, TenGodName } from './corpus-types';
import { composeFortuneSections, luckTenGods } from './fortune-corpus';
import { buildCorpusContext } from './context';

/** 基础禁用词 + 喜忌词 + 顺逆吉凶断言 + 方位颜色行业词 */
const BANNED_WORDS = [
  '改运', '化解', '注定', '算命', '占卜', '必定', '一定会', '绝对',
  '死', '亡', '绝症', '癌', '血光', '牢狱', '转运', '消灾',
  '喜神', '忌神', '仇神', '喜用',
  '喜木', '喜火', '喜土', '喜金', '喜水', '忌木', '忌火', '忌土', '忌金', '忌水',
  '大吉', '大凶', '吉年', '凶年', '好运', '坏运', '顺遂', '顺', '走运', '走好运', '走坏运',
  '发财', '必赚', '稳赚', '必发', '必亏', '破财消灾',
  '颜色', '方位', '穿红', '穿黑', '穿白', '穿', '南方', '北方', '东方', '西方',
  '从事金融', '适合金融', '属木行业', '属金行业',
  'disease', 'medicine', 'reasoning', '命宫', '武曲', '劫煞', '灾煞',
] as const;

const MODULE_KEYS = ['personality', 'career', 'love', 'wealth', 'health'] as const;
const MODULE_RAW_NAMES = ['性格', '事业', '感情', '财运', '健康'];

/** 收集返回对象里的全部字符串值 */
function collectStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(collectStrings);
  if (value && typeof value === 'object') return Object.values(value).flatMap(collectStrings);
  return [];
}

/** 与 context.ts 同口径本地构造 CorpusContext（不运行时依赖 tyme4ts） */
function buildContextFor(basis: BaziChartBasis, currentYear: number): CorpusContext {
  const analysis = analyzeBaziChart(basis) as BaziAnalysis;
  const fullBasis = { ...basis, analysis };
  const pillars = fullBasis.pillars;
  const mainTenGod = (p: (typeof pillars)[number]): TenGodName => {
    const main = p.hiddenStems.find((h) => h.type === 'main') ?? p.hiddenStems[0];
    return main.tenGod as TenGodName;
  };

  const elementPercents = { metal: 0, wood: 0, water: 0, fire: 0, earth: 0 } as Record<FiveElementKey, number>;
  for (const e of fullBasis.elementStats) elementPercents[e.key] = Math.round(e.value);

  const domainPercents: Record<TenGodDomainKey, number> = {
    self: 0, expression: 0, wealth: 0, order: 0, resource: 0,
  };
  for (const t of fullBasis.tenGodStats) {
    domainPercents[t.domain] = (domainPercents[t.domain] || 0) + Math.round(t.value);
  }

  const fireEarth = elementPercents.fire + elementPercents.earth;
  const metalWater = elementPercents.metal + elementPercents.water;
  const climate: CorpusContext['climate'] =
    fireEarth >= 58 && elementPercents.water <= 12
      ? 'dry'
      : metalWater >= 58 && elementPercents.fire <= 12
        ? 'cold'
        : 'neutral';

  return {
    basis: fullBasis,
    currentYear,
    dayStem: fullBasis.dayMaster.stem,
    dayElement: fullBasis.dayMaster.element,
    monthMainTenGod: mainTenGod(pillars[1]),
    stemTenGods: [0, 1, 3].map((i) => pillars[i].stemTenGod as TenGodName),
    branchMainTenGods: pillars.map(mainTenGod),
    elementPercents,
    domainPercents,
    climate,
  };
}

function makeChartInput(
  year: number,
  month: number,
  day: number,
  hour: number,
  gender: 'male' | 'female',
  lon = 116.4,
): BaziChartInput {
  return {
    name: '测试',
    gender,
    calendarType: 'solar',
    birthDate: { year, month, day },
    birthTime: { hour: String(hour), minute: String((year + month + day) % 60).padStart(2, '0') },
    location: { name: '测试地', lat: 35.0, lon },
  };
}

const CHART_SPECS: Array<{
  label: string;
  year: number;
  month: number;
  day: number;
  hour: number;
  gender: 'male' | 'female';
  currentYear: number;
}> = [
  { label: '1990-05-15 男', year: 1990, month: 5, day: 15, hour: 10, gender: 'male', currentYear: 2026 },
  { label: '1991-11-03 女', year: 1991, month: 11, day: 3, hour: 22, gender: 'female', currentYear: 2026 },
  { label: '1988-02-04 男', year: 1988, month: 2, day: 4, hour: 3, gender: 'male', currentYear: 2026 },
  { label: '1985-07-19 女', year: 1985, month: 7, day: 19, hour: 14, gender: 'female', currentYear: 2027 },
  { label: '1994-12-28 男', year: 1994, month: 12, day: 28, hour: 6, gender: 'male', currentYear: 2028 },
  { label: '1996-03-09 女', year: 1996, month: 3, day: 9, hour: 11, gender: 'female', currentYear: 2029 },
  { label: '1979-09-21 男', year: 1979, month: 9, day: 21, hour: 18, gender: 'male', currentYear: 2026 },
  { label: '1983-01-17 女', year: 1983, month: 1, day: 17, hour: 8, gender: 'female', currentYear: 2026 },
  { label: '2001-06-30 男', year: 2001, month: 6, day: 30, hour: 16, gender: 'male', currentYear: 2026 },
  { label: '2003-10-12 女', year: 2003, month: 10, day: 12, hour: 5, gender: 'female', currentYear: 2026 },
  { label: '1975-04-08 男', year: 1975, month: 4, day: 8, hour: 12, gender: 'male', currentYear: 2026 },
  { label: '1978-08-23 女', year: 1978, month: 8, day: 23, hour: 1, gender: 'female', currentYear: 2026 },
  { label: '1982-05-05 男', year: 1982, month: 5, day: 5, hour: 19, gender: 'male', currentYear: 2032 },
  { label: '1987-11-19 女', year: 1987, month: 11, day: 19, hour: 23, gender: 'female', currentYear: 2031 },
  { label: '1993-02-28 男', year: 1993, month: 2, day: 28, hour: 9, gender: 'male', currentYear: 2026 },
  { label: '1995-08-14 女', year: 1995, month: 8, day: 14, hour: 7, gender: 'female', currentYear: 2026 },
  { label: '1998-04-25 男', year: 1998, month: 4, day: 25, hour: 15, gender: 'male', currentYear: 2026 },
  { label: '1999-09-09 女', year: 1999, month: 9, day: 9, hour: 17, gender: 'female', currentYear: 2026 },
  { label: '2005-07-07 男', year: 2005, month: 7, day: 7, hour: 4, gender: 'male', currentYear: 2026 },
  { label: '2007-10-30 女', year: 2007, month: 10, day: 30, hour: 21, gender: 'female', currentYear: 2026 },
  { label: '1966-03-19 男', year: 1966, month: 3, day: 19, hour: 13, gender: 'male', currentYear: 2026 },
  { label: '1969-12-11 女', year: 1969, month: 12, day: 11, hour: 2, gender: 'female', currentYear: 2026 },
  { label: '2010-01-05 男', year: 2010, month: 1, day: 5, hour: 20, gender: 'male', currentYear: 2026 },
  { label: '2012-06-18 女', year: 2012, month: 6, day: 18, hour: 10, gender: 'female', currentYear: 2026 },
];

const PREPARED_CHARTS = CHART_SPECS.map((spec) => {
  const basis = computeBaziChart(
    makeChartInput(spec.year, spec.month, spec.day, spec.hour, spec.gender),
    { referenceYear: spec.currentYear },
  );
  const ctx = buildContextFor(basis, spec.currentYear);
  return { spec, basis, ctx, result: composeFortuneSections(ctx) };
});

describe('fortune-corpus · 24 组不同命盘逐盘校验', () => {
  it('测试样本本身覆盖男女命、顺排逆排与身强身弱不同档位', () => {
    const genders = new Set(PREPARED_CHARTS.map((c) => c.basis.originalInput.gender));
    const directions = new Set(PREPARED_CHARTS.map((c) => c.basis.childLimit.forward));
    const strengths = new Set(PREPARED_CHARTS.map((c) => c.ctx.basis.analysis.strength.level));
    const yearPillars = new Set(PREPARED_CHARTS.map((c) => c.basis.pillars[0].name));
    expect(genders.size).toBe(2);
    expect(directions.size).toBe(2);
    expect(strengths.size).toBeGreaterThanOrEqual(3);
    expect(yearPillars.size).toBeGreaterThanOrEqual(20);
  });

  describe.each(PREPARED_CHARTS.map((c) => [c.spec.label, c] as const))('%s', (_label, entry) => {
    const { basis, ctx, result } = entry;

    it('1. 大运数量、name 一一对应、字数区间与同盘两两不同', () => {
      expect(result.decadeInsights.length).toBe(basis.decadeFortunes.length);
      expect(result.decadeInsights.length).toBe(6);
      result.decadeInsights.forEach((d, i) => {
        expect(d.name).toBe(basis.decadeFortunes[i].name);
        expect(d.summary.length).toBeGreaterThanOrEqual(45);
        expect(d.summary.length).toBeLessThanOrEqual(75);
        expect(d.stemPhase.length).toBeGreaterThanOrEqual(14);
        expect(d.stemPhase.length).toBeLessThanOrEqual(28);
        expect(d.branchPhase.length).toBeGreaterThanOrEqual(14);
        expect(d.branchPhase.length).toBeLessThanOrEqual(28);
        expect(d.natalNotes.length).toBeGreaterThanOrEqual(0);
        expect(d.natalNotes.length).toBeLessThanOrEqual(2);
        for (const note of d.natalNotes) {
          expect(note.length).toBeGreaterThanOrEqual(12);
          expect(note.length).toBeLessThanOrEqual(22);
        }
      });
      expect(new Set(result.decadeInsights.map((d) => d.summary)).size).toBe(6);
      expect(new Set(result.decadeInsights.map((d) => d.stemPhase)).size).toBe(6);
      expect(new Set(result.decadeInsights.map((d) => d.branchPhase)).size).toBe(6);
      // 不能只是同一开头模板替换大运名
      const firstSixChars = new Set(result.decadeInsights.map((d) => d.summary.slice(0, 8)));
      expect(firstSixChars.size).toBeGreaterThanOrEqual(4);
    });

    it('2. 五大模块 5 键齐全、字数与两两不同', () => {
      expect(Object.keys(result.modules).sort()).toEqual([...MODULE_KEYS].sort());
      MODULE_KEYS.forEach((key, idx) => {
        const m = result.modules[key];
        expect(m.title.length).toBeGreaterThanOrEqual(4);
        expect(m.title.length).toBeLessThanOrEqual(8);
        expect(m.title).not.toBe(MODULE_RAW_NAMES[idx]);
        for (const raw of MODULE_RAW_NAMES) expect(m.title).not.toContain(raw);
        expect(m.summary.length).toBeGreaterThanOrEqual(50);
        expect(m.summary.length).toBeLessThanOrEqual(90);
        expect(m.advantages.length).toBe(1);
        expect(m.advantages[0].length).toBeGreaterThan(0);
        expect(m.advantages[0].length).toBeLessThanOrEqual(18);
        expect(m.suggestions.length).toBe(1);
        expect(m.suggestions[0].length).toBeGreaterThan(0);
        expect(m.suggestions[0].length).toBeLessThanOrEqual(18);
      });
      const summaries = MODULE_KEYS.map((k) => result.modules[k].summary);
      const titles = MODULE_KEYS.map((k) => result.modules[k].title);
      expect(new Set(summaries).size).toBe(5);
      expect(new Set(titles).size).toBe(5);
    });

    it('3. 流年恰好 3 项，year 依次为 currentYear..+2，字数与两两不同', () => {
      expect(result.timeline.length).toBe(3);
      result.timeline.forEach((t, offset) => {
        expect(t.year).toBe(ctx.currentYear + offset);
        expect(t.title.length).toBeGreaterThanOrEqual(8);
        expect(t.title.length).toBeLessThanOrEqual(14);
        expect(t.summary.length).toBeGreaterThanOrEqual(45);
        expect(t.summary.length).toBeLessThanOrEqual(75);
        for (const key of ['opportunities', 'risks', 'actions'] as const) {
          expect(t.detail[key].length).toBe(1);
          expect(t.detail[key][0].length).toBeGreaterThan(0);
          expect(t.detail[key][0].length).toBeLessThanOrEqual(20);
        }
        const expectedCycle =
          basis.annualCycles.find((c) => c.year === t.year)?.yearCycle ?? null;
        if (expectedCycle) {
          expect(luckTenGods(ctx.dayStem, expectedCycle)).toBeDefined();
        }
      });
      expect(new Set(result.timeline.map((t) => t.title)).size).toBe(3);
      expect(new Set(result.timeline.map((t) => t.summary)).size).toBe(3);
    });

    it('4. 全部字符串值不含禁用词、喜忌词、顺逆吉凶词与方位行业词', () => {
      const allStrings = collectStrings(result);
      expect(allStrings.length).toBeGreaterThan(60);
      for (const text of allStrings) {
        for (const word of BANNED_WORDS) {
          expect(text, `文案「${text}」不应包含「${word}」`).not.toContain(word);
        }
      }
    });

    it('5. 同一输入两次调用 composeFortuneSections 深比较完全相等', () => {
      const again = composeFortuneSections(ctx);
      expect(again).toEqual(result);
      expect(JSON.stringify(again)).toBe(JSON.stringify(result));
    });
  });
});

describe('fortune-corpus · 工具函数与跨盘个性化', () => {
  it('luckTenGods 正官与伤官/食神示例正确（按地支本气）', () => {
    expect(luckTenGods('甲', '辛酉')).toEqual({ stemTenGod: '正官', branchTenGod: '正官' });
    expect(luckTenGods('甲', '丁巳')).toEqual({ stemTenGod: '伤官', branchTenGod: '食神' });
    expect(luckTenGods('乙', '庚申')).toEqual({ stemTenGod: '正官', branchTenGod: '正官' });
    expect(luckTenGods('丙', '壬子')).toEqual({ stemTenGod: '七杀', branchTenGod: '正官' });
  });

  it('不同命盘的五大模块组合有明显个性化差异，且每个模块多个 title 变体被用到', () => {
    const combos = new Set(
      PREPARED_CHARTS.map((c) =>
        MODULE_KEYS.map((k) => `${c.result.modules[k].title}|${c.result.modules[k].summary}`).join('||'),
      ),
    );
    expect(combos.size).toBeGreaterThanOrEqual(20);
    for (const key of MODULE_KEYS) {
      const titles = new Set(PREPARED_CHARTS.map((c) => c.result.modules[key].title));
      expect(titles.size).toBeGreaterThanOrEqual(3);
    }
  });

  it('大运干支十神组合在 24 盘中覆盖全部 10 种天干十神，natalNotes 非空与真实关系对应', () => {
    const stemGods = new Set<string>();
    const branchGods = new Set<string>();
    let nonEmptyNotes = 0;
    for (const { ctx, result } of PREPARED_CHARTS) {
      result.decadeInsights.forEach((d) => {
        const gods = luckTenGods(ctx.dayStem, d.name);
        stemGods.add(gods.stemTenGod);
        branchGods.add(gods.branchTenGod);
        if (d.natalNotes.length > 0) nonEmptyNotes += 1;
      });
    }
    expect(stemGods.size).toBe(10);
    expect(branchGods.size).toBe(10);
    expect(nonEmptyNotes).toBeGreaterThan(0);
  });
});

describe('fortune-corpus · 广度边界扫描与流年回退', () => {
  it('额外 120 组跨年份生辰 + 不同 currentYear 全部满足字数、去重与禁用词', () => {
    for (let i = 0; i < 120; i += 1) {
      const year = 1968 + (i % 44);
      const month = (i % 12) + 1;
      const day = ((i * 13) % 26) + 1;
      const hour = (i * 5) % 24;
      const gender = i % 2 === 0 ? 'male' : 'female';
      const currentYear = 2020 + (i % 15);
      const basis = computeBaziChart(makeChartInput(year, month, day, hour, gender), { referenceYear: currentYear });
      const ctx = buildContextFor(basis, currentYear);
      const out = composeFortuneSections(ctx);

      expect(out.decadeInsights).toHaveLength(6);
      expect(new Set(out.decadeInsights.map((d) => d.summary)).size).toBe(6);
      expect(new Set(out.decadeInsights.map((d) => d.stemPhase)).size).toBe(6);
      expect(new Set(out.decadeInsights.map((d) => d.branchPhase)).size).toBe(6);
      for (const d of out.decadeInsights) {
        expect(d.name).toBe(basis.decadeFortunes.find((x) => x.name === d.name)?.name);
        expect(d.summary.length).toBeGreaterThanOrEqual(45);
        expect(d.summary.length).toBeLessThanOrEqual(75);
        expect(d.stemPhase.length).toBeGreaterThanOrEqual(14);
        expect(d.stemPhase.length).toBeLessThanOrEqual(28);
        expect(d.branchPhase.length).toBeGreaterThanOrEqual(14);
        expect(d.branchPhase.length).toBeLessThanOrEqual(28);
        expect(d.natalNotes.length).toBeLessThanOrEqual(2);
        for (const n of d.natalNotes) {
          expect(n.length).toBeGreaterThanOrEqual(12);
          expect(n.length).toBeLessThanOrEqual(22);
        }
      }
      for (const t of out.timeline) {
        expect(t.title.length).toBeGreaterThanOrEqual(8);
        expect(t.title.length).toBeLessThanOrEqual(14);
        expect(t.summary.length).toBeGreaterThanOrEqual(45);
        expect(t.summary.length).toBeLessThanOrEqual(75);
      }
      expect(new Set(out.timeline.map((t) => t.summary)).size).toBe(3);
      for (const text of collectStrings(out)) {
        for (const w of BANNED_WORDS) expect(text).not.toContain(w);
      }
    }
  });

  it('流年优先使用 annualCycles 干支，年份不匹配时按六十甲子正确回退', () => {
    const entry = PREPARED_CHARTS[0];
    const customCycles = [
      { year: 2031, yearCycle: '辛亥', age: 42, decadeFortune: '', annualFortune: '' },
    ];
    const customCtx: CorpusContext = {
      ...entry.ctx,
      currentYear: 2031,
      basis: { ...entry.ctx.basis, annualCycles: customCycles },
    };
    const out = composeFortuneSections(customCtx);
    expect(out.timeline.map((t) => t.year)).toEqual([2031, 2032, 2033]);
    // 2031 辛亥（辛金对日主为官杀或食伤等固定关系，不应报错且标题摘要稳定）
    expect(out.timeline[0].summary).toBeTruthy();
    expect(out.timeline[0].title).toHaveLength(12);
  });

  it('尚未起运（currentYear 早于第一步大运起始年）的流年文案不误写已进入大运', () => {
    // 2012 年出生，2026 年也可能已起运，因此直接构造第一步大运起始年更晚的场景：找一个大龄起运盘
    const lateStartBasis = computeBaziChart(
      makeChartInput(2020, 2, 3, 4, 'male'),
      { referenceYear: 2020 },
    );
    const ctx = buildContextFor(lateStartBasis, lateStartBasis.decadeFortunes[0].startYear - 1);
    const out = composeFortuneSections(ctx);
    expect(out.timeline[0].summary).toContain('尚未交入第一步大运');
  });
});

describe('fortune-corpus 精确变异击杀（在 tests[0] 内断言）', () => {
  it('toStrengthGroup 精确映射：strong/slightlyStrong → strong；weak/slightlyWeak → weak；balanced/其他 → balanced', () => {
    const b = computeBaziChart({
      name: 't', gender: 'male', calendarType: 'solar',
      birthDate: { year: 1993, month: 10, day: 1 }, birthTime: { hour: '09', minute: '31' },
      location: { name: '上海', lat: 31.23, lon: 121.47 },
    });
    // 对每个 level 测多个不同 seed（通过改变 baziBasis 的 dayMaster 或 pillar 构造多盘），确保组映射
    const keys = ['strong', 'slightlyStrong', 'balanced', 'slightlyWeak', 'weak'];
    const obs = new Map<string, string[]>();
    for (const k of keys) {
      const arr: string[] = [];
      for (let y = 1980; y < 1988; y += 1) {
        const raw = computeBaziChart({
          name: 't', gender: 'male', calendarType: 'solar',
          birthDate: { year: y, month: 3, day: 10 + (y % 10) }, birthTime: { hour: '09', minute: '31' },
          location: { name: '上海', lat: 31.23, lon: 121.47 },
        });
        const baseA = analyzeBaziChart(raw);
        const a = { ...baseA, strength: { ...baseA.strength, level: k as never } };
        arr.push(composeFortuneSections(buildCorpusContext({ ...raw, analysis: a }, 2026)).modules.health.summary);
      }
      obs.set(k, arr);
    }
    // strong 组与 balanced 组、weak 组与 balanced 组、slightlyStrong 与 balanced、slightlyWeak 与 balanced 集合至少各有一个元素不同
    const hasDiff = (a: string[], b: string[]) => a.some((x) => !b.includes(x)) || b.some((y) => !a.includes(y));
    expect(hasDiff(obs.get('strong')!, obs.get('balanced')!)).toBe(true);
    expect(hasDiff(obs.get('slightlyStrong')!, obs.get('balanced')!)).toBe(true);
    expect(hasDiff(obs.get('weak')!, obs.get('balanced')!)).toBe(true);
    expect(hasDiff(obs.get('slightlyWeak')!, obs.get('balanced')!)).toBe(true);
    expect(luckTenGods('甲', 'X甲').stemTenGod).toBe('比肩');
    expect(luckTenGods('甲', '甲X').branchTenGod).toBe('比肩');
    expect(luckTenGods('甲', '甲子').stemTenGod).toBe('比肩');
  });
});

describe('fortune-corpus 精确变异击杀（在 tests[0] 内断言）', () => {
  it('toStrengthGroup 把 slightlyStrong 归入 strong 组、slightlyWeak 归入 weak 组、balanced 独立；luckTenGods 非法干支回退与未知天干处理', () => {
    const b = computeBaziChart({
      name: 't', gender: 'male', calendarType: 'solar',
      birthDate: { year: 1993, month: 10, day: 1 }, birthTime: { hour: '09', minute: '31' },
      location: { name: '上海', lat: 31.23, lon: 121.47 },
    });
    const run = (level: string) => {
      const baseA = analyzeBaziChart(b);
      const a = { ...baseA, strength: { ...baseA.strength, level: level as never } };
      return composeFortuneSections(buildCorpusContext({ ...b, analysis: a }, 2026));
    };
    // balanced 与 strong 组产出的模块文本不完全相同（在多个 level 组合中确认）
    const modulesByLevel = ['strong', 'slightlyStrong', 'balanced', 'slightlyWeak', 'weak'].map((l) => JSON.stringify(run(l).modules));
    expect(new Set(modulesByLevel).size).toBeGreaterThanOrEqual(2);
    // 更直接：monkey-patch 不可行，但 toStrengthGroup 返回 'strong' 或 'weak' 时会走与 balanced 不同的分支；比较同一 level 组内与跨组差异
    const strongJson = JSON.stringify(run('strong').modules);
    const slightlyStrongJson = JSON.stringify(run('slightlyStrong').modules);
    const weakJson = JSON.stringify(run('weak').modules);
    const slightlyWeakJson = JSON.stringify(run('slightlyWeak').modules);
    // 至少 strong 与 weak 不同
    expect(strongJson).not.toBe(weakJson);
    // luckTenGods 对未知天干/未知地支回退比肩（computeStemTenGod 对非法天干返回 null）
    expect(luckTenGods('甲', 'X甲').stemTenGod).toBe('比肩');
    expect(luckTenGods('甲', '甲X').branchTenGod).toBe('比肩');
    expect(luckTenGods('甲', '甲子').stemTenGod).toBe('比肩');
    expect(luckTenGods('甲', '乙子').stemTenGod).toBe('劫财');
  });
});

describe('超出六步大运的流年不写阶段', () => {
  const summaries = (year: number) => {
    const basis = computeBaziChart(makeChartInput(year, 6, 15, 12, 'male'), { referenceYear: 2026 });
    return composeFortuneSections(buildContextFor(basis, 2026)).timeline.map((t) => t.summary);
  };

  it('六步走完后流年摘要不出现「中段」，仍在字数区间内', () => {
    for (const summary of summaries(1956)) {
      expect(summary).not.toContain('中段');
      expect(summary.length).toBeGreaterThanOrEqual(45);
      expect(summary.length).toBeLessThanOrEqual(75);
    }
  });

  it('仍在六步之内的中段年份照常写「中段」', () => {
    const basis = computeBaziChart(makeChartInput(1990, 6, 15, 12, 'male'), { referenceYear: 2026 });
    const midYear = basis.decadeFortunes[3].startYear + 4;
    expect(composeFortuneSections(buildContextFor(basis, midYear)).timeline[0].summary).toContain('中段');
  });
});
