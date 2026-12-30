import { describe, expect, it } from 'vitest';
import { computeStemTenGod, type RelationType } from '@repo/shared';
import {
  RELATION_OPTIONS,
} from '@/app/destiny/_components/compatibility/constants';
import { computeRelationFeelScore } from '@repo/destiny-engine/compatibility';
import type { CompatibilityPersonInput } from '@repo/destiny-engine/compatibility';
import { composeCompatibilityReport } from '@repo/destiny-engine/compatibility';
import { COMPAT_CORPUS } from '@repo/destiny-engine/compatibility';

const RELATIONS: RelationType[] = ['romance', 'marriage', 'friendship', 'partnership'];

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRandomPairs(count: number): Array<{ self: CompatibilityPersonInput; partner: CompatibilityPersonInput }> {
  const rand = mulberry32(20261227);
  const pick = <T,>(arr: T[]) => arr[Math.floor(rand() * arr.length)];
  const hours = ['00', '01', '03', '05', '07', '09', '11', '15', '17', '19', '21', '23'];
  const cities = [
    { name: '上海市', lat: 31.23, lon: 121.47 },
    { name: '浙江省杭州市', lat: 30.27, lon: 120.15 },
    { name: '四川省成都市', lat: 30.57, lon: 104.07 },
    { name: '广东省深圳市', lat: 22.54, lon: 114.06 },
  ];
  const makePerson = (label: string): CompatibilityPersonInput => {
    const calendarType = rand() > 0.3 ? 'solar' : 'lunar';
    return {
      name: label,
      gender: pick(['male', 'female'] as const),
      calendarType,
      birthDate: {
        year: 1975 + Math.floor(rand() * 30),
        month: 1 + Math.floor(rand() * 12),
        day: 1 + Math.floor(rand() * 28),
        isLeapMonth: false,
      },
      birthTime: { hour: pick(hours), minute: String(pick(['05', '18', '31', '42', '56'])) },
      location: pick(cities),
    };
  };
  return Array.from({ length: count }, (_, i) => ({
    self: makePerson(`甲${i}`),
    partner: makePerson(`乙${i}`),
  }));
}

describe('合盘报告本地合成器 composeCompatibilityReport', () => {
  const pairs = makeRandomPairs(20);

  it('固定种子 20 对（公历/农历、非中午时辰）四视角无空字段且六维无 value、note 对应档位库', () => {
    for (const pair of pairs) {
      const report = composeCompatibilityReport(pair);
      expect(report.schemaVersion).toBe(2);
      expect(report.relationType).toBe('romance');
      expect(report.focusTags).toEqual([]);
      expect(Object.keys(report.views).sort()).toEqual([...RELATIONS].sort());
      expect(report.chartFacts.score).toBeGreaterThanOrEqual(28);
      expect(report.chartFacts.completeness.self).toBe('full');
      expect(report.chartFacts.completeness.partner).toBe('full');
      expect(report.chartFacts.self.pillars).toHaveLength(4);
      expect(report.chartFacts.partner.pillars).toHaveLength(4);

      for (const rel of RELATIONS) {
        const view = report.views[rel];
        expect(view.relationType).toBe(rel);
        expect(view.oneLiner.trim().length).toBeGreaterThan(0);
        expect(view.needs.self.length).toBeGreaterThan(0);
        expect(view.needs.partner.length).toBeGreaterThan(0);
        for (const n of [...view.needs.self, ...view.needs.partner]) {
          expect(n.text.trim().length).toBeGreaterThan(0);
          expect((n.why ?? '').trim().length).toBeGreaterThan(0);
        }
        expect(view.attractions.length).toBeGreaterThan(0);
        for (const a of view.attractions) {
          expect(a.title.trim().length).toBeGreaterThan(0);
          expect(a.detail.trim().length).toBeGreaterThan(0);
        }
        expect(view.frictions.length).toBeGreaterThan(0);
        for (const f of view.frictions) {
          expect(f.trigger.trim().length).toBeGreaterThan(0);
          expect(f.reaction.trim().length).toBeGreaterThan(0);
          expect(f.action.trim().length).toBeGreaterThan(0);
        }
        expect(view.rhythm).toHaveLength(3);
        expect(view.weeklyActions).toHaveLength(4);
        for (const w of view.weeklyActions) {
          expect(w.text.trim().length).toBeGreaterThan(0);
          expect(w.id.trim().length).toBeGreaterThan(0);
        }
        expect(view.disclaimers).toHaveLength(2);
        expect(view.dimensions).toHaveLength(6);
        const notesInView = new Set<string>();
        for (const d of view.dimensions) {
          expect('value' in d).toBe(false);
          expect(['strong', 'steady', 'caution']).toContain(d.level);
          expect(COMPAT_CORPUS.dimensionNotes[rel][d.key][d.level]).toBe(d.note);
          expect((d.note ?? "").trim().length).toBeGreaterThan(0);
          expect(notesInView.has(d.note ?? "")).toBe(false);
          notesInView.add(d.note ?? "");
        }
      }
    }
  });

  it('480 个维度（20 对 × 4 视角 × 6 维）三档分布合理，单档不超 85%', () => {
    const counts = { strong: 0, steady: 0, caution: 0 };
    for (const pair of pairs) {
      const report = composeCompatibilityReport(pair);
      for (const rel of RELATIONS) {
        for (const d of report.views[rel].dimensions) counts[d.level] += 1;
      }
    }
    expect(counts.strong + counts.steady + counts.caution).toBe(480);
    expect(counts.strong).toBeGreaterThan(0);
    expect(counts.steady).toBeGreaterThan(0);
    expect(counts.caution).toBeGreaterThan(0);
    expect(counts.strong / 480).toBeLessThanOrEqual(0.85);
    expect(counts.steady / 480).toBeLessThanOrEqual(0.85);
    expect(counts.caution / 480).toBeLessThanOrEqual(0.85);
  });

  it('同一输入两次合成结果完全 toEqual，createdAt 与 id 确定', () => {
    const ref = new Date('2026-12-27T08:00:00.000Z');
    const a = composeCompatibilityReport({ ...pairs[0], referenceDate: ref });
    const b = composeCompatibilityReport({ ...pairs[0], referenceDate: ref });
    expect(a).toEqual(b);
    expect(a.id).toMatch(/^compat-/);
    // 八字盘面不受当前时间影响：不传 referenceDate 内容字段也一致
    const c = composeCompatibilityReport(pairs[1]);
    const d = composeCompatibilityReport(pairs[1]);
    expect({ ...c, id: '', createdAt: '' }).toEqual({ ...d, id: '', createdAt: '' });
  });

  it('chartFacts.score 保留底分，视角一句话按各视角 computeRelationFeelScore 分档选择', () => {
    const input = {
      self: {
        name: '明轩', gender: 'male', calendarType: 'solar',
        birthDate: { year: 1993, month: 10, day: 1 },
        birthTime: { hour: '09', minute: '31' },
        location: { name: '上海', lat: 31.23, lon: 121.47 },
      } as CompatibilityPersonInput,
      partner: {
        name: '晚晴', gender: 'female', calendarType: 'solar',
        birthDate: { year: 1995, month: 10, day: 8 },
        birthTime: { hour: '14', minute: '30' },
        location: { name: '浙江省杭州市', lat: 30.27, lon: 120.15 },
      } as CompatibilityPersonInput,
    };
    const report = composeCompatibilityReport(input);
    expect(report.chartFacts.self.pillars.map((p) => p.name).join(' ')).toBe('癸酉 辛酉 乙卯 辛巳');
    const baseScore = report.chartFacts.score;
    for (const rel of RELATIONS) {
      const feel = computeRelationFeelScore(report.chartFacts, rel);
      expect(report.chartFacts.score).toBe(baseScore);
      expect(report.views[rel].oneLiner).toBe(COMPAT_CORPUS.lib[rel].oneLiner[feel.scoreBand]);
    }
    // 身强弱与十神计算接口可用性抽查（确保 computeStemTenGod 与天干对应）
    expect(computeStemTenGod('乙', '辛')).toBe('七杀');
  });

  it('focusTags 勾选第 4 个标签时需求/吸引/摩擦/行动对应条目排首位，未勾选保持默认顺序', () => {
    for (const rel of RELATIONS) {
      const option = RELATION_OPTIONS.find((o) => o.key === rel)!;
      const fourthTag = option.focusTags[3];
      const reportDefault = composeCompatibilityReport({ ...pairs[0], relationType: rel });
      const reportFocus = composeCompatibilityReport({
        ...pairs[0],
        relationType: rel,
        focusTags: [fourthTag],
      });
      expect(reportFocus.relationType).toBe(rel);
      expect(reportFocus.focusTags).toEqual([fourthTag]);
      const defView = reportDefault.views[rel];
      const focusView = reportFocus.views[rel];
      const pool = COMPAT_CORPUS.lib[rel];
      const expectedNeedSelf = pool.needsPool.filter((x) => x.tag === fourthTag)[0].self.text;
      const expectedNeedPartner = pool.needsPool.filter((x) => x.tag === fourthTag)[0].partner.text;
      const expectedAttraction = pool.attractionsPool.filter((x) => x.tag === fourthTag)[0].title;
      const expectedFriction = pool.frictionsPool.filter((x) => x.tag === fourthTag)[0].trigger;
      expect(focusView.needs.self[0].text).toBe(expectedNeedSelf);
      expect(focusView.needs.partner[0].text).toBe(expectedNeedPartner);
      expect(focusView.attractions[0].title).toBe(expectedAttraction);
      expect(focusView.frictions[0].trigger).toBe(expectedFriction);
      // 第 4 组原本排在默认第 4 位（前端默认展示前 3 条），确认 focusTags 把它顶到首位
      expect(defView.needs.self[3].text).toBe(expectedNeedSelf);
      expect(defView.attractions[0].tag).not.toBe(fourthTag);
      expect(defView.frictions[0].tag).not.toBe(fourthTag);
      // 默认顺序：未命中标签时严格保持池子原序
      expect(defView.needs.self.map((n) => n.text)).toEqual(
        pool.needsPool.map((x) => x.self.text)
      );
      // 多标签优先级按 focusTags 顺序
      const firstTag = option.focusTags[1];
      const multi = composeCompatibilityReport({ ...pairs[0], focusTags: [fourthTag, firstTag] });
      expect(multi.views[rel].needs.self[0].text).toBe(focusView.needs.self[0].text);
    }
    // 未勾选 focusTags 时默认顺序逐字段固定
    const d1 = composeCompatibilityReport(pairs[2]);
    const d2 = composeCompatibilityReport({ ...pairs[2], focusTags: [] });
    expect(d1.views.romance.needs).toEqual(d2.views.romance.needs);
    expect(d1.views.romance.attractions).toEqual(d2.views.romance.attractions);
  });

  it('输出所有文本不泄露喜神/忌神/喜用/相克/scoreBand 等禁词', () => {
    const report = composeCompatibilityReport(pairs[0]);
    const json = JSON.stringify(report.views);
    for (const w of ['喜神', '忌神', '喜用', '仇神', '相克', '克你', '旺你', '绝配', '正缘', '劫缘', 'scoreBand', '死', '亡']) {
      expect(json.includes(w)).toBe(false);
    }
  });

  it('任一方缺 birthTime（含 null、缺 hour、缺 minute）一律抛中文错误', () => {
    const base = pairs[0];
    const badTimes = [null, undefined, { hour: '', minute: '00' }, { hour: '09', minute: '' }];
    for (const bt of badTimes) {
      expect(() =>
        composeCompatibilityReport({ ...base, self: { ...base.self, birthTime: bt as never } })
      ).toThrow(/出生时间/);
      expect(() =>
        composeCompatibilityReport({ ...base, partner: { ...base.partner, birthTime: bt as never } })
      ).toThrow(/出生时间/);
    }
  });

  it('任一方缺 location 或经纬度（null / undefined）一律抛中文错误', () => {
    const base = pairs[0];
    const badLocations = [
      null,
      undefined,
      { name: '上海', lat: null, lon: 121.47 },
      { name: '上海', lat: 31.23, lon: null },
      { name: '上海', lat: undefined, lon: 121.47 },
      { name: '上海', lat: NaN, lon: 121.47 },
    ];
    for (const loc of badLocations) {
      expect(() =>
        composeCompatibilityReport({
          ...base,
          self: { ...base.self, location: loc as CompatibilityPersonInput['location'] },
        })
      ).toThrow(/经纬度|出生地点/);
      expect(() =>
        composeCompatibilityReport({
          ...base,
          partner: { ...base.partner, location: loc as CompatibilityPersonInput['location'] },
        })
      ).toThrow(/经纬度|出生地点/);
    }
  });

  it('农历与对应公历日期排盘四柱一致', () => {
    const solar = composeCompatibilityReport({
      self: { name: '公历', calendarType: 'solar', birthDate: { year: 1993, month: 10, day: 1 }, birthTime: { hour: '09', minute: '31' }, location: { name: '上海', lat: 31.23, lon: 121.47 } },
      partner: { name: '公历2', calendarType: 'solar', birthDate: { year: 1995, month: 10, day: 8 }, birthTime: { hour: '14', minute: '30' }, location: { name: '杭州', lat: 30.27, lon: 120.15 } },
    });
    // 1993-10-01 对应农历八月十六；1995-10-08 对应农历闰八月十四（查 tyme 太重的换算交给非闰月案例：1994-02-10 春节）
    const lunarNewYearPair = composeCompatibilityReport({
      self: { name: '农历', calendarType: 'lunar', birthDate: { year: 1994, month: 1, day: 1, isLeapMonth: false }, birthTime: { hour: '09', minute: '31' }, location: { name: '上海', lat: 31.23, lon: 121.47 } },
      partner: { name: '农历2', calendarType: 'lunar', birthDate: { year: 1995, month: 1, day: 8, isLeapMonth: false }, birthTime: { hour: '14', minute: '30' }, location: { name: '杭州', lat: 30.27, lon: 120.15 } },
    });
    const solarNewYearPair = composeCompatibilityReport({
      self: { name: '公历', calendarType: 'solar', birthDate: { year: 1994, month: 2, day: 10 }, birthTime: { hour: '09', minute: '31' }, location: { name: '上海', lat: 31.23, lon: 121.47 } },
      partner: { name: '公历2', calendarType: 'solar', birthDate: { year: 1995, month: 2, day: 7 }, birthTime: { hour: '14', minute: '30' }, location: { name: '杭州', lat: 30.27, lon: 120.15 } },
    });
    expect(lunarNewYearPair.chartFacts.self.pillars).toEqual(solarNewYearPair.chartFacts.self.pillars);
    expect(lunarNewYearPair.chartFacts.partner.pillars).toEqual(solarNewYearPair.chartFacts.partner.pillars);
    expect(solar.chartFacts.self.pillars[0].name).toBe('癸酉');
  });
});

const FIXED_SNAP_PAIRS: Array<{ self: CompatibilityPersonInput; partner: CompatibilityPersonInput }> = [
  { self: { name: '明轩', gender: 'male', calendarType: 'solar', birthDate: { year: 1993, month: 10, day: 1 }, birthTime: { hour: '09', minute: '31' }, location: { name: '上海', lat: 31.23, lon: 121.47 } }, partner: { name: '晚晴', gender: 'female', calendarType: 'solar', birthDate: { year: 1995, month: 10, day: 8 }, birthTime: { hour: '14', minute: '30' }, location: { name: '杭州', lat: 30.27, lon: 120.15 } } },
  { self: { name: '子昂', gender: 'male', calendarType: 'solar', birthDate: { year: 1988, month: 5, day: 5 }, birthTime: { hour: '16', minute: '03' }, location: { name: '北京', lat: 39.9, lon: 116.4 } }, partner: { name: '静姝', gender: 'female', calendarType: 'solar', birthDate: { year: 1992, month: 12, day: 20 }, birthTime: { hour: '07', minute: '15' }, location: { name: '成都', lat: 30.67, lon: 104.07 } } },
  { self: { name: '浩然', gender: 'male', calendarType: 'solar', birthDate: { year: 1990, month: 1, day: 27 }, birthTime: { hour: '22', minute: '10' }, location: { name: '西安', lat: 34.27, lon: 108.95 } }, partner: { name: '思远', gender: 'male', calendarType: 'solar', birthDate: { year: 1989, month: 7, day: 11 }, birthTime: { hour: '11', minute: '40' }, location: { name: '深圳', lat: 22.55, lon: 114.06 } } },
  { self: { name: '测试', gender: 'female', calendarType: 'solar', birthDate: { year: 1973, month: 7, day: 7 }, birthTime: { hour: '09', minute: '01' }, location: { name: '上海', lat: 31.23, lon: 121.47 } }, partner: { name: '测试', gender: 'female', calendarType: 'solar', birthDate: { year: 1974, month: 11, day: 28 }, birthTime: { hour: '20', minute: '29' }, location: { name: '上海', lat: 31.23, lon: 121.47 } } },
];



const EXPECTED_SORTED_SNAPS = [
  [
    "alignment:steady",
    "bond:strong",
    "boundary:steady",
    "boundary:steady",
    "chores:caution",
    "contact:steady",
    "credit:caution",
    "decision:steady",
    "execution:caution",
    "expression:steady",
    "feedback:steady",
    "finance:caution",
    "interest:steady",
    "intimacy:strong",
    "pace:strong",
    "practical:caution",
    "repair:strong",
    "repair:strong",
    "repair:strong",
    "risk:steady",
    "stability:strong",
    "support:strong",
    "trust:strong",
    "vision:steady"
  ],
  [
    "alignment:steady",
    "bond:strong",
    "boundary:steady",
    "boundary:steady",
    "chores:caution",
    "contact:steady",
    "credit:caution",
    "decision:steady",
    "execution:steady",
    "expression:strong",
    "feedback:strong",
    "finance:caution",
    "interest:strong",
    "intimacy:strong",
    "pace:steady",
    "practical:caution",
    "repair:steady",
    "repair:steady",
    "repair:steady",
    "risk:steady",
    "stability:strong",
    "support:strong",
    "trust:strong",
    "vision:strong"
  ],
  [
    "alignment:steady",
    "bond:strong",
    "boundary:caution",
    "boundary:steady",
    "chores:steady",
    "contact:caution",
    "credit:caution",
    "decision:steady",
    "execution:steady",
    "expression:caution",
    "feedback:caution",
    "finance:caution",
    "interest:steady",
    "intimacy:steady",
    "pace:strong",
    "practical:caution",
    "repair:strong",
    "repair:strong",
    "repair:strong",
    "risk:steady",
    "stability:strong",
    "support:strong",
    "trust:strong",
    "vision:steady"
  ],
  [
    "alignment:steady",
    "bond:strong",
    "boundary:steady",
    "boundary:steady",
    "chores:steady",
    "contact:strong",
    "credit:steady",
    "decision:steady",
    "execution:steady",
    "expression:strong",
    "feedback:strong",
    "finance:steady",
    "interest:strong",
    "intimacy:strong",
    "pace:strong",
    "practical:steady",
    "repair:strong",
    "repair:strong",
    "repair:strong",
    "risk:strong",
    "stability:steady",
    "support:strong",
    "trust:steady",
    "vision:strong"
  ]
];

describe('compose-report 十神权重与主气计分精确快照断言', () => {
  it('4 组固定生辰的四视角六维档位快照精确匹配（锁定天干 1.2、月支主气 1.6、他支 0.8、排除日主天干）', () => {
    const snapOf = (r: ReturnType<typeof composeCompatibilityReport>) =>
      RELATIONS.flatMap((rel) => r.views[rel].dimensions.map((d) => `${d.key}:${d.level}`)).sort();
    for (let idx = 0; idx < FIXED_SNAP_PAIRS.length; idx++) {
      const r = composeCompatibilityReport(FIXED_SNAP_PAIRS[idx]);
      expect(snapOf(r)).toEqual(EXPECTED_SORTED_SNAPS[idx]);
    }
  });

  it('location.name 为空字符串时用兜底城市名，完整度不受影响且四柱齐全', () => {
    const base = FIXED_SNAP_PAIRS[0];
    const r = composeCompatibilityReport({
      ...base,
      partner: { ...base.partner, location: { ...base.partner.location, name: '' } },
    });
    expect(r.chartFacts.completeness.partner).toBe('full');
    expect(r.chartFacts.partner.pillars).toHaveLength(4);
  });
});
