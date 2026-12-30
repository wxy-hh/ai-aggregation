import { describe, expect, it } from 'vitest';
import type { DestinyReportRequest } from '@repo/shared/destiny-report';
import { composeBaziReport } from './compose-report';
import { BAZI_BANNED_WORDS } from './chart-corpus';

function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function* stringsOf(value: unknown): Generator<string> {
  if (typeof value === 'string') {
    yield value;
  } else if (Array.isArray(value)) {
    for (const item of value) yield* stringsOf(item);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) yield* stringsOf(v);
  }
}

const REF_DATE = new Date('2026-12-27T12:00:00');

describe('composeBaziReport 本地断语合成（US-1~US-5）', () => {
  const rng = seeded(20261227);

  it('固定种子 20 组生辰：无空字段、五维三档、同输入同输出、无喜忌/顺逆/行业颜色方位', () => {
    const levelSet = new Set<string>();
    for (let i = 0; i < 20; i += 1) {
      const year = 1955 + Math.floor(rng() * 55);
      const month = 1 + Math.floor(rng() * 12);
      const day = 1 + Math.floor(rng() * 28);
      const hour = String(Math.floor(rng() * 24)).padStart(2, '0');
      const minute = String(Math.floor(rng() * 60)).padStart(2, '0');
      const gender = rng() > 0.5 ? ('male' as const) : ('female' as const);
      const input: DestinyReportRequest = {
        name: `命例${i}`,
        gender,
        calendarType: 'solar',
        birthDate: { year, month, day },
        birthTime: { hour, minute },
        location: { name: '上海', lat: 31.23, lon: 121.47 },
      };

      const r1 = composeBaziReport({ input, referenceDate: REF_DATE });
      const r2 = composeBaziReport({ input, referenceDate: REF_DATE });
      expect(r1).toEqual(r2);
      expect(r1.schemaVersion).toBe(2);
      expect(r1.baziBasis?.analysis).toBeTruthy();
      expect(r1.coreTone.headline.length).toBeGreaterThanOrEqual(10);
      expect(r1.pillars).toHaveLength(4);
      expect(r1.lifeDimensions).toHaveLength(5);
      for (const d of r1.lifeDimensions!) {
        expect(['strong', 'steady', 'caution']).toContain(d.level);
        levelSet.add(d.level);
        expect(d.summary && d.summary.length >= 18 && d.summary.length <= 32).toBe(true);
      }
      expect(r1.baziBasis?.decadeFortuneInsights).toHaveLength(6);
      expect(r1.timeline).toHaveLength(3);

      // 断语文案字段逐一过禁用词（dayMasterStages 为「十二长生」算法原词如「死」「绝」，属排盘术语非断语，单独核对）
      const corpusOnly = {
        coreTone: r1.coreTone,
        pillarTooltips: r1.pillars.map((p) => p.tooltip),
        lifeDimensions: r1.lifeDimensions,
        lifeDimensionHighlights: r1.lifeDimensionHighlights,
        tenGodDomains: r1.tenGodDomains,
        balanceInsight: r1.balanceInsight,
        patternHighlights: r1.patternHighlights,
        modules: r1.modules,
        timeline: r1.timeline,
        decadeInsights: r1.baziBasis?.decadeFortuneInsights,
        shenShaNotes: (r1.baziBasis as unknown as { shenShaNotes?: unknown })?.shenShaNotes,
      };
      for (const s of stringsOf(corpusOnly)) {
        for (const b of BAZI_BANNED_WORDS) {
          expect(s, `第${i}盘断语出现禁用词 ${b}`).not.toContain(b);
        }
        expect(s).not.toMatch(/喜神|忌神|仇神|大吉|大凶|吉年|凶年|走好运|走坏运|穿红|颜色方位/);
      }
      expect(r1.baziBasis?.analysis?.dayMasterStages).toHaveLength(4);
    }
    expect(levelSet.size).toBe(3); // 20 盘里三档均被覆盖
  });

  it('同一农历年内跨公历元旦日期（2027-01-15 与 2027-02-05）生成结果一致', async () => {
    const { lunarYearBaseYear } = await import('./compose-report');
    // 2027 年春节为 2027-02-06：1 月 15 日仍属上一农历年，基准年取上一农历年正月初一所在公历年
    expect(lunarYearBaseYear(new Date('2027-01-15T12:00:00'))).toBe(2026);
    expect(lunarYearBaseYear(new Date('2027-02-05T12:00:00'))).toBe(2026);
    expect(lunarYearBaseYear(new Date('2027-02-06T12:00:00'))).toBe(2027);
  });

  it('神煞温和解读挂在 baziBasis.shenShaNotes（不含劫煞）', () => {
    const input: DestinyReportRequest = {
      name: '神煞盘',
      gender: 'female',
      calendarType: 'solar',
      birthDate: { year: 1985, month: 1, day: 20 },
      birthTime: { hour: '04', minute: '30' },
      location: { name: '哈尔滨', lat: 45.8, lon: 126.53 },
    };
    const r = composeBaziReport({ input, referenceDate: REF_DATE });
    const notes = (r.baziBasis as unknown as { shenShaNotes?: Array<{ name: string; title: string; action: string }> }).shenShaNotes;
    expect(Array.isArray(notes)).toBe(true);
    expect(notes!.every((n) => n.name !== '劫煞')).toBe(true);
  });
});
