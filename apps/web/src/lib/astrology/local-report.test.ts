/**
 * local-report.test.ts —— 本地断语合成器与发布机器门禁（ADR-0095 D5 第 14 条）
 *
 * 验证外部可观察不变量：topic 模块顺序、transits 恒非 null、keyAspects 独立产出、
 * 净字数约束、禁用词 0 命中、unknown 0 宫位/上升/度数泄露、空宫 7/10 飞宫覆盖、
 * 同盘整句零重复、白名单引用合法性、1000 盘相邻模块 4-gram Jaccard 均值 < 25%。
 */

import { readFileSync } from 'node:fs';
import { join, resolve as resolvePath } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AspectType, AstroBirthProfile, AstrologyChartFacts, PlanetBody } from '@repo/destiny-engine/astrology';
import {
  computeChartFactsAt,
} from '@repo/destiny-engine/astrology/engine';
import { analyzeChartFacts, type AstrologyChartAnalysis } from '@repo/destiny-engine/astrology';
import {
  ASTROLOGY_FORBIDDEN_TERMS,
  buildLocalAstrologyReport,
  netCharCount,
} from '@repo/destiny-engine/astrology';
import {
  aspectRefKey,
  ASTROLOGY_MODULE_ORDER,
  buildFactReferenceKeys,
  filterAllowedFactReferences,
  type ModuleId,
} from '@repo/destiny-engine/astrology';
import { transitRefKey } from '@repo/destiny-engine/astrology';
import { SAMPLE_PROFILE_ACCURATE } from './sample-chart';
import { ZODIAC_CN } from '@repo/destiny-engine/astrology';
import { buildKeyAspectReadings } from '@repo/destiny-engine/astrology';
import { selectDisplayTransits } from '@repo/destiny-engine/astrology';
import { aspectTriple } from '@repo/destiny-engine/astrology';
import {
  buildSeventhRulerCopy,
  buildTenthRulerCopy,
  buildSelfRulerCopy,
} from '@repo/destiny-engine/astrology';
import {
  SUN_MOON_HEADLINES,
  DOMINANT_MISMATCH_HEADLINES,
} from '@repo/destiny-engine/astrology';

const FIXED_AT = new Date('2026-09-20T00:00:00.000Z');

/** 固定 7 宫与 10 宫同为空宫的 accurate 生辰（上海 1980-11-27 05:49，已用新引擎实测确认） */
const EMPTY_7_10_PROFILE: AstroBirthProfile = {
  name: null,
  birthDate: { year: 1980, month: 11, day: 27 },
  birthTime: { hour: 5, minute: 49 },
  timeRange: null,
  timePrecision: 'accurate',
  city: '上海',
  latitude: 31.2304,
  longitude: 121.4737,
  timezone: 'Asia/Shanghai',
  utcOffsetMinutes: 480,
  localTimeDisambiguation: null,
  tzdbVersion: 'test',
};

const SAMPLE_ACCURATE_PROFILE: AstroBirthProfile = {
  ...EMPTY_7_10_PROFILE,
  birthDate: { year: 1995, month: 10, day: 8 },
  birthTime: { hour: 14, minute: 30 },
};

type ReportOptions = NonNullable<Parameters<typeof buildLocalAstrologyReport>[2]>;

function synthesize(profile: AstroBirthProfile, at = FIXED_AT, options: ReportOptions | null = null) {
  const facts = computeChartFactsAt(profile, at);
  const analysis = analyzeChartFacts(facts);
  const report = buildLocalAstrologyReport(facts, analysis, { ...(options ?? {}), at });
  return { facts, analysis, report };
}

function profileFor(i: number): AstroBirthProfile {
  const precisions = ['accurate', 'approximate', 'unknown'] as const;
  const precision = precisions[i % 3];
  const lats = [31.2304, 69.6492, 69.0, 39.9042, 22.3193, 64.1466, 78.2232];
  const zones = ['Asia/Shanghai', 'Europe/Berlin', 'Asia/Tokyo', 'America/New_York', 'Europe/London'];
  const tz = zones[i % zones.length];
  const lat = lats[Math.floor(i / 3) % lats.length];
  const year = 1965 + (i * 7) % 38;
  const month = ((i * 5) % 12) + 1;
  const day = ((i * 11) % 28) + 1;
  const hour = (i * 13) % 24;
  const minute = (i * 17) % 60;
  return {
    name: null,
    birthDate: { year, month, day },
    birthTime: precision === 'accurate' ? { hour, minute } : null,
    timeRange:
      precision === 'approximate'
        ? { localStart: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00+08:00`, localEnd: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(Math.min(23, hour + 2)).padStart(2, '0')}:00:00+08:00`, timezone: tz }
        : null,
    timePrecision: precision,
    city: '测试城市',
    latitude: lat,
    longitude: 10 + ((i * 23) % 110),
    timezone: tz,
    utcOffsetMinutes: null,
    localTimeDisambiguation: 'first',
    tzdbVersion: 'test',
  };
}

function allTextOf(report: ReturnType<typeof buildLocalAstrologyReport>): string[] {
  const parts: string[] = [];
  if (report.headline) parts.push(report.headline.text);
  if (report.bigThree) {
    for (const k of ['sun', 'moon', 'ascendant'] as const) {
      const r = report.bigThree[k];
      if (r) parts.push(r.plain, r.action);
    }
  }
  for (const m of report.modules) {
    parts.push(m.summary, m.action, ...m.tags);
    if (m.scenario) parts.push(m.scenario);
    if (m.weekly) parts.push(m.weekly.opportunity, m.weekly.caution, m.weekly.action);
  }
  if (report.transits) {
    parts.push(report.transits.transitNote, report.transits.opportunity, report.transits.caution, report.transits.action);
    for (const ka of report.transits.keyAspects) parts.push(ka.energy, ka.life, ka.practice);
  }
  return parts.filter(Boolean);
}

describe('buildLocalAstrologyReport 契约与排序（D5）', () => {
  it('topic 五种取值把对应模块排到第 0 位，null 保持默认顺序', () => {
    const mapping: Array<[ReportOptions | null, ModuleId]> = [
      [{ topic: 'self' }, 'who'],
      [{ topic: 'love' }, 'love'],
      [{ topic: 'career' }, 'career'],
      [{ topic: 'recent' }, 'week'],
      [null, 'who'],
      [{ topic: null }, 'who'],
    ];
    for (const [opts, firstId] of mapping) {
      const facts = computeChartFactsAt(SAMPLE_ACCURATE_PROFILE, FIXED_AT);
      const report = buildLocalAstrologyReport(facts, analyzeChartFacts(facts), { ...opts, at: FIXED_AT });
      expect(report.modules[0].id).toBe(firstId);
      expect(report.modules.map((m) => m.id).slice().sort()).toEqual(ASTROLOGY_MODULE_ORDER.slice().sort());
    }
  });

  it('transits 恒为非 null：有行运时含真实 minOrb 与行动三角；无行运时为空串但 keyAspects 照常独立产出', () => {
    const facts = computeChartFactsAt(SAMPLE_ACCURATE_PROFILE, FIXED_AT);
    const report = buildLocalAstrologyReport(facts, analyzeChartFacts(facts), { at: FIXED_AT });
    expect(report.transits).not.toBeNull();
    expect(report.transits!.keyAspects.length).toBeGreaterThan(0);
    expect(report.transits!.transitReferences.every((k) => k.startsWith('transit:'))).toBe(true);

    // 清空行运后：三角三段为空、transitReferences 为空，但 keyAspects 仍从稳定相位独立生成
    const noTransitFacts: AstrologyChartFacts = { ...facts, transits: [] };
    const r2 = buildLocalAstrologyReport(noTransitFacts, analyzeChartFacts(noTransitFacts), { at: FIXED_AT });
    expect(r2.transits).not.toBeNull();
    expect(r2.transits!.opportunity).toBe('');
    expect(r2.transits!.caution).toBe('');
    expect(r2.transits!.action).toBe('');
    expect(r2.transits!.transitReferences).toEqual([]);
    expect(r2.transits!.keyAspects.length).toBeGreaterThan(0);

    // unknown 档同样保证 keyAspects 独立产出（不因 weekly 无数据而 pending）
    const unk = synthesize({ ...SAMPLE_ACCURATE_PROFILE, timePrecision: 'unknown', birthTime: null });
    expect(unk.report.transits).not.toBeNull();
    expect(unk.report.transits!.keyAspects).toEqual(expect.any(Array));
  });

  it('字数门禁：headline 净字数 18–28、summary ≤120、action ≤60、keyAspects 各段 ≤60', () => {
    for (let i = 0; i < 20; i += 1) {
      const { report } = synthesize(profileFor(i), FIXED_AT, ([{ topic: 'self' }, { topic: 'love' }, { topic: 'career' }, { topic: 'recent' }, {}] as ReportOptions[])[i % 5]);
      expect(report.headline).not.toBeNull();
      const n = netCharCount(report.headline!.text);
      expect(n, `headline(${n}): ${report.headline!.text}`).toBeGreaterThanOrEqual(18);
      expect(n, `headline(${n}): ${report.headline!.text}`).toBeLessThanOrEqual(28);
      expect(netCharCount(report.headline!.text)).toBeGreaterThanOrEqual(18);
      for (const m of report.modules) {
        expect(netCharCount(m.summary)).toBeLessThanOrEqual(120);
        expect(netCharCount(m.action)).toBeLessThanOrEqual(60);
      }
      for (const ka of report.transits!.keyAspects) {
        expect(netCharCount(ka.energy), ka.energy).toBeLessThanOrEqual(60);
        expect(netCharCount(ka.life), ka.life).toBeLessThanOrEqual(60);
        expect(netCharCount(ka.practice), ka.practice).toBeLessThanOrEqual(60);
      }
      if (report.transits && report.transits.opportunity) {
        expect(netCharCount(report.transits.opportunity)).toBeLessThanOrEqual(90);
        expect(netCharCount(report.transits.action)).toBeLessThanOrEqual(90);
      }
    }
  });

  it('关键相位三段式与稳定相位事实对得上（buildKeyAspectReadings 能合并，无空字段）', () => {
    const { facts, report } = synthesize(SAMPLE_ACCURATE_PROFILE);
    const copies = report.transits!.keyAspects;
    const merged = buildKeyAspectReadings(facts, copies);
    expect(merged.length).toBe(copies.length);
    expect(copies.length).toBeLessThanOrEqual(5);
    for (const c of copies) {
      expect(c.energy.length).toBeGreaterThan(4);
      expect(c.life.length).toBeGreaterThan(4);
      expect(c.practice.length).toBeGreaterThan(4);
    }
  });

  it('补充主轴库 28 条迁移样例与张力句净字数均落在 18–28 且无禁用词', () => {
    const all = [
      ...Object.values(SUN_MOON_HEADLINES),
      ...Object.values(DOMINANT_MISMATCH_HEADLINES).flat(),
    ];
    for (const text of all) {
      const n = netCharCount(text);
      expect(n, `${n}: ${text}`).toBeGreaterThanOrEqual(18);
      expect(n, `${n}: ${text}`).toBeLessThanOrEqual(28);
      for (const term of ASTROLOGY_FORBIDDEN_TERMS) expect(text).not.toContain(term);
    }
  });
});

describe('断语库发布机器门禁（1000 盘压测与正反双态）', () => {
  it('空宫 7/10 固定盘：宫主飞宫覆盖 100%，7 宫主与 10 宫主文案视角独立，非空宫不误套空宫句', () => {
    const { facts, analysis, report } = synthesize(EMPTY_7_10_PROFILE, FIXED_AT, { topic: 'love' });
    const inHouse = (h: number) => facts.planets.some((p) => p.house === h);
    expect(inHouse(7)).toBe(false);
    expect(inHouse(10)).toBe(false);
    const h7 = analysis.houseRulers.find((r) => r.house === 7)!;
    const h10 = analysis.houseRulers.find((r) => r.house === 10)!;
    expect(h7.placementHouse).not.toBeNull();
    expect(h10.placementHouse).not.toBeNull();

    const loveModule = report.modules.find((m) => m.id === 'love')!;
    const careerModule = report.modules.find((m) => m.id === 'career')!;
    expect(loveModule.summary).toContain(`第 ${h7.placementHouse} 宫`);
    expect(careerModule.summary).toContain(`第 ${h10.placementHouse} 宫`);
    expect(loveModule.summary).toContain('空宫');
    expect(careerModule.summary).toContain('空宫');

    // 两套词典严格视角隔离
    for (const p of [1, 3, 4, 5, 6, 8, 9, 11, 12]) {
      const r7 = buildSeventhRulerCopy('venus', p).text;
      const r10 = buildTenthRulerCopy('mars', p).text;
      expect(r7).not.toContain('事业');
      expect(r7).not.toContain('职业');
      expect(r10).not.toContain('感情');
      expect(r10).not.toContain('伴侣');
      expect(r7).not.toBe(r10);
    }
  });

  it('引用守卫：所有模块 factReferences 与 headline 引用均在 buildFactReferenceKeys + analysis 白名单内', () => {
    const { facts, analysis, report } = synthesize(EMPTY_7_10_PROFILE, FIXED_AT, { topic: 'career' });
    const allowed = new Set(buildFactReferenceKeys(facts, { analysis }));
    // 带上所有展示行运键
    for (const t of report.transits!.transitReferences) allowed.add(t);
    for (const ref of report.headline!.factReferences) expect(allowed.has(ref), ref).toBe(true);
    for (const m of report.modules) {
      for (const ref of m.factReferences) expect(allowed.has(ref), `${m.id} ${ref}`).toBe(true);
    }
    expect(filterAllowedFactReferences(['planet:sun:sign', 'house:99', 'house:1', 'planet:sun:sign'], facts)).toEqual([
      'planet:sun:sign',
      ...(facts.houses.some((h) => h.number === 1) ? ['house:1'] : []),
    ]);
  });

  it('1000 张盘（含三档精度、高纬、空宫、共主星、无行运）：0 禁用词、0 非法引用、unknown 零泄露、同盘整句 0 重复、Jaccard < 25%', () => {
    let jaccardSum = 0;
    let jaccardPairs = 0;
    let emptyHouseLoveChecked = 0;
    const t0 = Date.now();

    // 先对 50 张真实不同生辰/经纬（三档精度、高纬整宫回退、空宫、共主星）跑星历 facts 真算，
    // 再对每盘交叉 5 种 topic × 4 种行运子集（含全量、空、仅月亮、非月亮），
    // 构成 50 × 20 = 1000 组独立输入；避免变异沙箱对每变异体重复跑 1000 次行运检索超时。
    const poolSize = 50;
    const precomputed = Array.from({ length: poolSize }, (_, i) => {
      const p = profileFor(i * 19 + 3);
      const f = computeChartFactsAt(p, FIXED_AT);
      return { profile: p, facts: f, analysis: analyzeChartFacts(f) };
    });
    const transitModes = [
      (f: AstrologyChartFacts) => f.transits,
      () => [],
      (f: AstrologyChartFacts) => f.transits.filter((t) => t.transitingBody === 'moon'),
      (f: AstrologyChartFacts) => f.transits.filter((t) => t.transitingBody !== 'moon'),
    ];
    const topics = [null, 'self', 'love', 'career', 'recent'] as const;
    let inputIndex = 0;
    for (let pIdx = 0; pIdx < poolSize; pIdx += 1) {
      for (let mIdx = 0; mIdx < transitModes.length; mIdx += 1) {
        for (let tIdx = 0; tIdx < topics.length; tIdx += 1) {
          const i = inputIndex++;
          const profile = precomputed[pIdx].profile;
          const facts: AstrologyChartFacts = {
            ...precomputed[pIdx].facts,
            transits: transitModes[mIdx](precomputed[pIdx].facts),
          };
          const analysis = precomputed[pIdx].analysis;
          const topic = topics[tIdx];
          const report = buildLocalAstrologyReport(facts, analysis, { topic, at: FIXED_AT });

      // 1) transits 恒非 null
      expect(report.transits).not.toBeNull();

      // 2) 0 空正文、0 禁用词
      const texts = allTextOf(report);
      for (const t of texts) {
        expect(t.trim().length, `空文本 i=${i}`).toBeGreaterThan(0);
        for (const term of ASTROLOGY_FORBIDDEN_TERMS) {
          expect(t.includes(term), `禁用词 ${term} 命中：${t}`).toBe(false);
        }
      }

      // 3) 同盘任意两段正文整句完全相同 = 0（去除标签与区间前缀后比对 summary/action/三角/相位段）
      const prose: string[] = [];
      if (report.headline) prose.push(report.headline.text);
      for (const m of report.modules) {
        prose.push(m.summary);
        // week 模块界面不单独渲染 m.action（只渲染 weekly 行动三角），去重口径与实际可见正文一致
        if (m.action && m.id !== 'week') prose.push(m.action);
        if (m.weekly && m.weekly.opportunity) prose.push(m.weekly.opportunity, m.weekly.caution, m.weekly.action);
      }
      if (report.transits) {
        for (const ka of report.transits.keyAspects) prose.push(ka.energy, ka.life, ka.practice);
      }
      expect(new Set(prose).size, `同盘整句重复 i=${i}: ${prose.filter((p, idx) => prose.indexOf(p) !== idx)[0]}`).toBe(prose.length);
      // 3b) scenario 也是可见正文，不得与 summary 整句相同，也不得包含未截取完整句子的残缺尾句
      for (const m of report.modules) {
        if (m.scenario) {
          for (const p of prose) expect(m.scenario).not.toBe(p);
          expect(m.scenario.includes('。。') || m.scenario.includes('。」')).toBe(false);
        }
        expect(/[0-9]+\.[0-9]{2,}°/.test(m.summary), `出现非整数落座度数 i=${i}: ${m.summary}`).toBe(false);
        expect(/[0-9]+\.[0-9]{3,}/.test(m.summary), `出现多余小数位 i=${i}: ${m.summary}`).toBe(false);
        expect(m.summary.includes('。。') || m.summary.includes('。」') || m.summary.includes('。中') || /落在[^。]*节奏$/.test(m.summary)).toBe(false);
      }
      for (const t of report.transits ? [report.transits.transitNote] : []) {
        if (!t) continue;
        expect(t.includes('°'), `行运 note 不应混用角度符号：${t}`).toBe(false);
      }

      // 4) unknown 零泄露：不出现宫位、上升、天顶、度数数字°、宫主星飞宫句
      if (profile.timePrecision === 'unknown') {
        for (const t of texts) {
          expect(/第\s*\d+\s*宫|\d+\s*宫主/.test(t), `unknown 泄露宫位：${t}`).toBe(false);
          expect(t.includes('上升') || t.includes('天顶'), `unknown 泄露角点：${t}`).toBe(false);
          expect(t.includes('°'), `unknown 泄露度数：${t}`).toBe(false);
        }
        expect(report.bigThree?.ascendant).toBeNull();
      }

      // 5) 引用合法性：全部引用必须在白名单或合法 transit 键内
      const allowed = new Set(buildFactReferenceKeys(facts, { analysis, transitRefKeys: facts.transits.map((t) => transitRefKey(t)) }));
      for (const ref of report.headline?.factReferences ?? []) expect(allowed.has(ref), `非法 headline 引用 ${ref}`).toBe(true);
      for (const m of report.modules) {
        for (const ref of m.factReferences) expect(allowed.has(ref), `非法模块引用 ${ref}`).toBe(true);
      }

      // 6) 空宫飞宫统计（accurate 盘里 7 或 10 空时，对应模块须带飞宫说明）
      if (profile.timePrecision === 'accurate' && facts.houses.length === 12) {
        const h7Empty = !facts.planets.some((p) => p.house === 7) && analysis.houseRulers.find((r) => r.house === 7)?.placementHouse !== null;
        if (h7Empty) {
          emptyHouseLoveChecked += 1;
          const loveM = report.modules.find((m) => m.id === 'love')!;
          expect(loveM.summary).toMatch(/宫主|飞入|第\s*\d+\s*宫/);
        }
      }

      // 7) 相邻模块 summary 4-gram Jaccard
      const grams = (s: string) => {
        const clean = s.replace(/[^\p{Script=Han}A-Za-z0-9]/gu, '');
        const set = new Set<string>();
        for (let k = 0; k <= clean.length - 4; k += 1) set.add(clean.slice(k, k + 4));
        return set;
      };
      for (let mIdx = 0; mIdx < report.modules.length - 1; mIdx += 1) {
        const A = grams(report.modules[mIdx].summary);
        const B = grams(report.modules[mIdx + 1].summary);
        if (A.size === 0 || B.size === 0) continue;
        let inter = 0;
        for (const g of A) if (B.has(g)) inter += 1;
        jaccardSum += inter / (A.size + B.size - inter);
        jaccardPairs += 1;
      }
        }
      }
    }

    const avg = jaccardSum / Math.max(1, jaccardPairs);
    console.log(
      `[local-report 1000 盘实测] 耗时 ${Date.now() - t0}ms，空 7 宫飞宫校验 ${emptyHouseLoveChecked} 次全部命中，相邻模块 4-gram Jaccard 均值 ${(avg * 100).toFixed(2)}%`
    );
    expect(inputIndex).toBe(1000);
    expect(emptyHouseLoveChecked).toBeGreaterThan(50);
    expect(avg).toBeLessThan(0.25);
  }, 120_000);
});

describe('扩展引用白名单（point:* / ruler:*）正反双态', () => {
  it('含宫位与 extraPoints 时登记 point:*/ruler:* 且过滤函数拦截伪造键；无宫位档不登记 ruler:*', () => {
    const { facts } = synthesize(EMPTY_7_10_PROFILE);
    const keys = buildFactReferenceKeys(facts);
    expect(keys).toContain('ruler:ascendant');
    expect(keys).toContain('ruler:7');
    expect(keys).toContain('ruler:10');
    expect(keys).toContain('point:chiron:sign');
    expect(keys).toContain('point:northNode:sign');
    expect(keys).toContain('point:southNode:sign');
    const filtered = filterAllowedFactReferences(
      ['ruler:7', 'ruler:99', 'point:chiron:sign', 'point:pluto:sign', 'angle:ascendant:sign'],
      facts
    );
    expect(filtered).toContain('ruler:7');
    expect(filtered).toContain('point:chiron:sign');
    expect(filtered).not.toContain('ruler:99');
    expect(filtered).not.toContain('point:pluto:sign');

    const unk = synthesize({ ...EMPTY_7_10_PROFILE, timePrecision: 'unknown', birthTime: null });
    const unkKeys = buildFactReferenceKeys(unk.facts);
    expect(unkKeys.some((k) => k.startsWith('ruler:'))).toBe(false);
    expect(unkKeys.some((k) => k.startsWith('house:'))).toBe(false);
    expect(unkKeys.some((k) => k.startsWith('angle:'))).toBe(false);
    expect(unkKeys.some((k) => k.includes(':retrograde') && k.startsWith('planet:'))).toBe(
      unk.facts.planets.some((p) => p.sign !== null && p.retrograde === true)
    );
    expect(aspectRefKey).toBeDefined();
    expect(aspectTriple('sun', 'moon', 'square').energy.length).toBeGreaterThan(5);
    expect(typeof selectDisplayTransits).toBe('function');
  });
});

describe("切片 4 断语审校修正（古典尊贵标准译名与精确口径）", () => {
  it("DIGNITY_LABEL 采用古典标准术语：detriment（入庙对宫）= 失势，fall（擢升对宫）= 落陷", async () => {
    const { DIGNITY_LABEL } = await import("@repo/destiny-engine/astrology");
    expect(DIGNITY_LABEL).toEqual({ domicile: "入庙", exaltation: "擢升", detriment: "失势", fall: "落陷" });
  });

  it("dignityPlainNote 每颗星精确写明本盘实际落座，且该落座在引擎判定表中确属对应尊贵档", async () => {
    const { ZODIAC_CN } = await import("@repo/destiny-engine/astrology");
    const signs = ["aries","taurus","gemini","cancer","leo","virgo","libra","scorpio","sagittarius","capricorn","aquarius","pisces"] as const;
    const classical = ["sun","moon","mercury","venus","mars","jupiter","saturn"] as const;
    const facts = synthesize(EMPTY_7_10_PROFILE).facts;
    for (const body of classical) {
      for (const sign of signs) {
        const patched: AstrologyChartFacts = {
          ...facts,
          planets: facts.planets.map((p) => (p.body === body ? { ...p, sign, degree: 10, longitude: 10 } : { ...p, sign: "leo", degree: 10 })),
        };
        const item = analyzeChartFacts(patched).dignities.find((d) => d.body === body);
        if (!item) continue;
        const { dignityPlainNote } = await import('@repo/destiny-engine/astrology');
        const note = dignityPlainNote(item.dignity, body, sign);
        expect(note, body + " " + item.dignity + " " + sign).toContain(ZODIAC_CN[sign].replace("座", ""));
      }
    }
  });

  it("空宫提示按传入宫号生成且不重复啰嗦，和谐相位 caution 不写天文「顺行」，精确成相不写「偏差 0.00 度时摩擦」", async () => {
    const { emptyHouseNotice } = await import("@repo/destiny-engine/astrology");
    const { buildTransitGuidance } = await import("@repo/destiny-engine/astrology");
    expect(emptyHouseNotice(7, "love")).toContain("7 宫为空宫");
    expect(emptyHouseNotice(7, "love")).not.toContain("顺着宫主星落点看更准");
    expect(emptyHouseNotice(10, "career")).toContain("10 宫为空宫");
    const baseTransit = {
      transitingBody: "jupiter" as const, natalTarget: "venus" as const, aspect: "sextile" as const,
      minOrb: 0.2, exact: false, phase: "separating" as const, theme: "关系回暖与拓展",
      startsAt: "2026-09-14T00:00:00.000Z", endsAt: "2026-09-20T00:00:00.000Z",
      peakAt: "2026-09-18T00:00:00.000Z",
    };
    const soft = buildTransitGuidance([baseTransit], "Asia/Shanghai")!;
    expect(soft.caution).not.toContain("顺行能量");
    const hardExact = buildTransitGuidance([{ ...baseTransit, aspect: "square", minOrb: 0, exact: true }], "Asia/Shanghai")!;
    expect(hardExact.caution).not.toContain("偏差 0.00 度时");
    expect(hardExact.caution.length).toBeGreaterThan(10);
  });

  it("固定 7/10 空宫盘：love/career 模块若触发空宫句则引用键含对应 ruler 键且度数无小数点", () => {
    const { report } = synthesize(EMPTY_7_10_PROFILE);
    const love = report.modules.find((m) => m.id === "love")!;
    const career = report.modules.find((m) => m.id === "career")!;
    expect(love.summary).toContain("7 宫主");
    expect(love.factReferences).toContain("ruler:7");
    expect(career.summary).toContain("10 宫主");
    expect(career.factReferences).toContain("ruler:10");
    expect(/\d+\.\d+°/.test(love.summary + career.summary)).toBe(false);
  });
});

describe("审校 10 项问题证伪（aspect / house-rulers / planet-houses / local-report）", () => {
  it("SPECIFIC 键均为字典序规范键且真实命中", async () => {
    const mod = await import("@repo/destiny-engine/astrology");
    const specific = (mod as unknown as { SPECIFIC: Record<string, unknown> }).SPECIFIC;
    expect(specific).toBeDefined();
    for (const key of Object.keys(specific)) {
      const parts = key.split(":");
      expect(parts[0] < parts[1], `SPECIFIC 键未按字典序：${key}`).toBe(true);
    }
    expect(aspectTriple("sun", "uranus", "conjunction").energy).toContain("电流");
  });

  it("硬相位（刑/冲）life 不写「一唱一和 / 浑然天成 / 配合默契」，对冲 energy 不美化成「更有层次感」", () => {
    const bodies: PlanetBody[] = ['sun','moon','mercury','venus','mars','jupiter','saturn','uranus','neptune','pluto'];
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        for (const type of ['square', 'opposition'] as const) {
          const t = aspectTriple(bodies[i], bodies[j], type);
          expect(t.life).not.toMatch(/一唱一和|浑然天成|配合默契/);
          expect(t.energy).not.toContain('更有层次感');
        }
      }
    }
  });

  it("同一星体对的 5 种相位 practice 两两不完全相同", () => {
    const bodies: PlanetBody[] = ['sun','moon','mercury','venus','mars','jupiter','saturn','uranus','neptune','pluto'];
    const types: AspectType[] = ['conjunction', 'sextile', 'square', 'trine', 'opposition'];
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        const practices = types.map((type) => aspectTriple(bodies[i], bodies[j], type).practice);
        expect(new Set(practices).size, `${bodies[i]} × ${bodies[j]} 的 practice 重复`).toBe(practices.length);
      }
    }
  });

  it("love 不出现「完整句+是你的安心密码」断裂句，所有正文不出现双冒号", () => {
    for (const date of [{ year: 1992, month: 6, day: 1 }, { year: 1985, month: 5, day: 12 }]) {
      const dayStr = `${date.year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;
      const profile: AstroBirthProfile = {
        name: null,
        birthDate: { year: date.year, month: date.month, day: date.day },
        birthTime: null,
        timeRange: {
          localStart: `${dayStr}T00:00:00+08:00`,
          localEnd: `${dayStr}T23:59:59+08:00`,
          timezone: 'Asia/Shanghai',
        },
        timePrecision: 'unknown',
        city: '上海',
        latitude: 31.2304,
        longitude: 121.4737,
        timezone: 'Asia/Shanghai',
        utcOffsetMinutes: 480,
        localTimeDisambiguation: 'first',
        tzdbVersion: 'test',
      };
      const r = synthesize(profile, FIXED_AT, null);
      for (const m of r.report.modules) {
        expect(m.summary).not.toContain('是你的安心密码');
        expect(m.summary.split('：').length - 1, `双冒号句：${m.summary}`).toBeLessThanOrEqual(1);
      }
    }
  });

  it("行星跨座文案明确写「保留观察」", () => {
    const base = synthesize(SAMPLE_ACCURATE_PROFILE, FIXED_AT, null);
    const crossed = base.facts.planets.map((p) =>
      p.body === 'mars' || p.body === 'venus' ? { ...p, sign: null, degree: null, stability: 'unstable' as const } : p
    );
    const facts = { ...base.facts, planets: crossed };
    const analysis = analyzeChartFacts(facts);
    const report = buildLocalAstrologyReport(facts, analysis, { topic: null, at: FIXED_AT });
    let sawCross = false;
    for (const m of report.modules) {
      if (m.summary.includes('跨座')) {
        sawCross = true;
        expect(m.summary, m.summary).toContain('保留观察');
      }
    }
    expect(sawCross).toBe(true);
  });

  it("strengths 不把张力格局称为「结构加成」，strengths 尊贵正文调用 dignityPlainNote 白话并注", () => {
    // 断语合成器随星座引擎下沉到 @repo/destiny-engine（ADR-0096），源码断言改读引擎包内的文件
    const src = readFileSync(
      resolvePath(__dirname, '../../../../../packages/destiny-engine/src/astrology/local-report.ts'),
      'utf8'
    );
    expect(src).not.toContain('的结构加成');
    expect(src).not.toContain('叠加${');
    expect(src).not.toContain('noticeShort =');
    expect(src).toContain('dignityPlainNote');
  });

  it("7/10 宫主与命主星在 placementHouse=null 时不共享 ≥8 字分句", () => {
    const a = buildSeventhRulerCopy('venus', null).text;
    const b = buildTenthRulerCopy('mercury', null).text;
    const c = buildSelfRulerCopy('mars', null, null).text;
    const split = (text: string) => text.split(/[，。；：、！？]/).filter((x) => x.length >= 8);
    for (const seg of split(a)) {
      expect(b.includes(seg), `7/10 共享分句：${seg}`).toBe(false);
      expect(c.includes(seg), `7/命主共享分句：${seg}`).toBe(false);
    }
    for (const seg of split(b)) {
      expect(c.includes(seg), `10/命主共享分句：${seg}`).toBe(false);
    }
  });

  it("planetHouseText('saturn', 10) 不出现双冒号或重复主语", async () => {
    const { planetHouseText } = await import('@repo/destiny-engine/astrology');
    const text = planetHouseText('saturn', 10) ?? '';
    expect(text.match(/：/g)?.length ?? 0).toBeLessThanOrEqual(1);
  });
});

describe('宫位与行运文案边界精确断言（变异真杀）', () => {
  it('planetHouseText 边界 1/12 有文案，0/13/-1/null 为 null', async () => {
    const { planetHouseText } = await import('@repo/destiny-engine/astrology');
    expect(planetHouseText('jupiter', 1)).toMatch(/^木星落第 1 宫：/);
    expect(planetHouseText('jupiter', 12)).toMatch(/^木星落第 12 宫：/);
    expect(planetHouseText('jupiter', 13)).toBeNull();
    expect(planetHouseText('jupiter', 0)).toBeNull();
    expect(planetHouseText('jupiter', -1)).toBeNull();
    expect(planetHouseText('jupiter', null)).toBeNull();
  });

  it('buildTransitGuidance 精确日期标签、硬相位识别与 approaching/separating 区分', async () => {
    const { buildTransitGuidance } = await import('@repo/destiny-engine/astrology');
    const base = {
      startsAt: '2026-09-18T00:00:00.000Z',
      endsAt: '2026-09-25T00:00:00.000Z',
      transitingBody: 'mars' as const,
      natalTarget: 'venus' as const,
      theme: '关系',
      minOrb: 1.2,
      exact: false,
    };
    // UTC 2026-09-19T16:30Z = 上海 2026-09-20 00:30（9 月 20 日）
    const trine = buildTransitGuidance([{ ...base, aspect: 'trine' as const, peakAt: '2026-09-19T16:30:00.000Z', phase: 'applying' as const }], 'Asia/Shanghai');
    expect(trine).not.toBeNull();
    expect(trine!.opportunity).toContain('9 月 20 日');
    expect(trine!.transitNote).toContain('正走向本周最紧点');
    expect(trine!.transitNote).not.toContain('已过本周最紧点');
    expect(trine!.opportunity).not.toContain('前后适合做减法校准');

    const square = buildTransitGuidance([{ ...base, aspect: 'square' as const, peakAt: '2026-09-19T16:30:00.000Z', phase: 'separating' as const }], 'Asia/Shanghai');
    expect(square!.opportunity).toContain('9 月 20 日');
    expect(square!.opportunity).toContain('前后适合做减法校准');
    expect(square!.transitNote).toContain('已过本周最紧点');
    expect(square!.transitNote).not.toContain('正走向本周最紧点');

    const opposition = buildTransitGuidance([{ ...base, aspect: 'opposition' as const, peakAt: '2026-09-19T16:30:00.000Z', phase: 'separating' as const }], 'Asia/Shanghai');
    expect(opposition!.opportunity).toContain('前后适合做减法校准');

    expect(buildTransitGuidance([], 'Asia/Shanghai')).toBeNull();
  });

  it('aspectTriple 非 SPECIFIC 哈希兜底分支精确文案与配对去重', () => {
    expect(aspectTriple('sun', 'uranus', 'square')).toEqual({
      energy: '刑相让太阳与天王星正面较劲，你的核心方向常被另一股力量拽住。',
      life: '太阳与天王星被刑相拉成两股劲，压力大时最容易在两头兼顾之间来回较劲。',
      practice: '当太阳和天王星因这组刑相互相顶撞时，先做 3 分钟深呼吸，再回那条让你上头的消息。',
    });
    expect(aspectTriple('sun', 'uranus', 'opposition')).toEqual({
      energy: '核心方向与改变冲动在对冲里顶在一起，张力一上来两边都不肯先退。',
      life: '这组对冲让太阳和天王星时常闹别扭，越在意的事越容易因为着急而用力过猛。',
      practice: '面对对冲的拉扯写一张双栏便签，左边写太阳想要什么，右边写天王星在担心什么，找一处让步。',
    });
    expect(aspectTriple('mercury', 'mars', 'conjunction')).toEqual({
      energy: '思维跑得像刀锋一样快，想到就立刻想争辩或推进。',
      life: '抓重点极准、反应敏捷，但累了的时候说话容易带刺。',
      practice: '发重要消息前重读第一句，把质问句改成陈述句。',
    });
    expect(aspectTriple('mercury', 'mars', 'sextile')).toEqual({
      energy: '火星的行动冲劲与水星的思维表达呈六合，两股力量配合起来省力又顺手。',
      life: '遇到新事情时，带着六合节奏的火星会先去拉水星一起想办法，配合起来比单干省力。',
      practice: '借六合的顺畅劲邀请一位信任的人搭档做件小事，练习让火星和水星都不必独自硬撑。',
    });
    expect(aspectTriple('mercury', 'mars', 'trine')).toEqual({
      energy: '脑子与手脚配合利落，判断一做出来就能执行。',
      life: '处理突发状况很拿手，谈判或临场应变常能占得上风。',
      practice: '用这份利落清理一件拖了很久的沟通或合同尾款。',
    });
  });

  it('signLabel 度数显示：accurate 有度数显度数，degree=null 时不出现 0°', () => {
    const facts = computeChartFactsAt(SAMPLE_PROFILE_ACCURATE, new Date('2026-09-20T00:00:00.000Z'));
    const venus = facts.planets.find((p) => p.body === 'venus')!;
    const analysis = analyzeChartFacts(facts);
    const withDeg = buildLocalAstrologyReport(facts, analysis);
    const loveWith = withDeg.modules.find((m) => m.id === 'love')!.summary;
    expect(venus.degree).not.toBeNull();
    expect(loveWith).toContain(`金星落${ZODIAC_CN[venus.sign!]}${Math.floor(venus.degree!)}°`);

    const noDegFacts: AstrologyChartFacts = {
      ...facts,
      planets: facts.planets.map((p) => (p.body === 'venus' ? { ...p, degree: null } : p)),
    };
    const loveNoDeg = buildLocalAstrologyReport(noDegFacts, analysis).modules.find((m) => m.id === 'love')!.summary;
    expect(loveNoDeg).not.toContain('0°');
    expect(loveNoDeg).not.toContain('NaN');
    expect(loveNoDeg).toContain(`金星落${ZODIAC_CN[venus.sign!]}，`);
  });

  it('pickAspectRefsForModule：只认稳定且非空两端相位并优先高分，不稳定高分相位不挤占稳定相位', () => {
    const facts = computeChartFactsAt(SAMPLE_PROFILE_ACCURATE, new Date('2026-09-20T00:00:00.000Z'));
    const base = facts.aspects[0];
    const unstableHigh = { ...base, source: 'venus' as const, target: 'moon' as const, type: 'opposition' as const, stability: 'unstable' as const, strength: 1, orb: 5 };
    const stableLow = { ...base, source: 'venus' as const, target: 'mars' as const, type: 'square' as const, stability: 'stable' as const, strength: 0.2, orb: 1 };
    const f: AstrologyChartFacts = { ...facts, aspects: [unstableHigh, stableLow] };
    expect(buildFactReferenceKeys(f)).toContain('aspect:mars:square:venus');
    const report = buildLocalAstrologyReport(f, analyzeChartFacts(f));
    const love = report.modules.find((m) => m.id === 'love')!;
    expect(love.factReferences).toContain('aspect:mars:square:venus');
    expect(love.factReferences).not.toContain('aspect:moon:opposition:venus');

    // focus 交集边界：source 在 focus 但 target 不在 focus 也应选中（杀 ||->&&）；两端均在 focus 选中，均不在 focus 不选
    const onlyOneFocus = { ...base, source: 'venus' as const, target: 'pluto' as const, type: 'trine' as const, stability: 'stable' as const, strength: 0.9, orb: 1 };
    const fOne: AstrologyChartFacts = { ...facts, aspects: [onlyOneFocus] };
    const loveOne = buildLocalAstrologyReport(fOne, analyzeChartFacts(fOne)).modules.find((m) => m.id === 'love')!;
    expect(buildFactReferenceKeys(fOne)).toContain('aspect:pluto:trine:venus');
    expect(loveOne.factReferences).toContain('aspect:pluto:trine:venus');

    // source/target 为 null（外部异常数据模拟）时不产出相位引用
    const nullSrc = { ...base, source: null as unknown as PlanetBody, target: 'venus' as const, stability: 'stable' as const };
    const nullTgt = { ...base, source: 'venus' as const, target: null as unknown as PlanetBody, stability: 'stable' as const };
    const f2: AstrologyChartFacts = { ...facts, aspects: [nullSrc, nullTgt] };
    const report2 = buildLocalAstrologyReport(f2, analyzeChartFacts(f2));
    const love2 = report2.modules.find((m) => m.id === 'love')!;
    expect(love2.factReferences.filter((r) => r.startsWith('aspect:'))).toEqual([]);
  });
});

describe('buildLocalAstrologyReport options.topic 生效断言（L154 变异真杀）', () => {
  it('传 topic="career" 时 career 模块排第一，不传 topic 时 career 不排第一', () => {
    const facts = computeChartFactsAt(SAMPLE_PROFILE_ACCURATE, new Date('2026-09-20T00:00:00.000Z'));
    const analysis = analyzeChartFacts(facts);
    const r = buildLocalAstrologyReport(facts, analysis, { topic: 'career', at: new Date('2026-09-20T00:00:00.000Z') });
    expect(r.modules[0].id).toBe('career');
    const rDefault = buildLocalAstrologyReport(facts, analysis, { at: new Date('2026-09-20T00:00:00.000Z') });
    expect(rDefault.modules[0].id).not.toBe('career');
  });
});
