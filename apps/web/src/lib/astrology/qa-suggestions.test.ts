/**
 * qa-suggestions.test.ts —— 星语问答动态引导芯片（ADR-0095 第 18 条 / spec D9）
 *
 * 3 条互不相同的自然问题：首条优先 topic，其余按空 7/10 宫飞宫、格局、最强行运、
 * 命主星/失衡张力与日月落座兜底，且问题引用的事实必须真实存在。
 */

import { describe, expect, it } from 'vitest';
import type { AstroBirthProfile } from '@repo/destiny-engine/astrology';
import {
  computeChartFacts,
} from '@repo/destiny-engine/astrology/engine';
import { analyzeChartFacts } from '@repo/destiny-engine/astrology';
import { buildAstrologyGuideQuestions } from './qa-suggestions';
import { SAMPLE_PROFILE_ACCURATE } from './sample-chart';

const EMPTY_7_10_PROFILE: AstroBirthProfile = {
  name: '空宫样本',
  birthDate: { year: 1980, month: 11, day: 27 },
  birthTime: { hour: 5, minute: 49 },
  timeRange: null,
  timePrecision: 'accurate',
  city: '上海',
  latitude: 31.2304,
  longitude: 121.4737,
  timezone: 'Asia/Shanghai',
  utcOffsetMinutes: 480,
  localTimeDisambiguation: 'first',
  tzdbVersion: 'test',
};

describe('buildAstrologyGuideQuestions', () => {
  it('始终恰好返回 3 条互不相同的非空中文问题（以问号结尾）', () => {
    const facts = computeChartFacts(SAMPLE_PROFILE_ACCURATE);
    const analysis = analyzeChartFacts(facts);
    for (const topic of ['self', 'love', 'career', 'recent', null] as const) {
      const qs = buildAstrologyGuideQuestions(facts, analysis, topic);
      expect(qs).toHaveLength(3);
      expect(new Set(qs).size).toBe(3);
      for (const q of qs) {
        expect(q.trim().length).toBeGreaterThan(0);
        expect(q.endsWith('？')).toBe(true);
      }
    }
  });

  it('topic=love 时首条围绕关系/金星或 7 宫主；topic=career 首条围绕事业/10 宫', () => {
    const facts = computeChartFacts(SAMPLE_PROFILE_ACCURATE);
    const analysis = analyzeChartFacts(facts);
    const loveFirst = buildAstrologyGuideQuestions(facts, analysis, 'love')[0];
    expect(loveFirst).toMatch(/关系|亲密|伴侣|金星|7 宫/);

    const careerFirst = buildAstrologyGuideQuestions(facts, analysis, 'career')[0];
    expect(careerFirst).toMatch(/事业|工作|职业|天顶|10 宫/);
  });

  it('7 宫与 10 宫均为空宫时，出现 7 宫主飞宫与 10 宫主飞宫的真实宫主星问题（不杜撰宫内行星）', () => {
    const facts = computeChartFacts(EMPTY_7_10_PROFILE);
    const analysis = analyzeChartFacts(facts);
    expect(analysis.houseRulers.find((h) => h.house === 7)).toBeTruthy();
    const qs = buildAstrologyGuideQuestions(facts, analysis, null);
    const joined = qs.join('\n');
    expect(joined).toMatch(/7 宫/);
    expect(joined).toMatch(/10 宫/);
    // 空宫问题不得声称 7/10 宫内落了某颗星
    for (const q of qs) {
      if (q.includes('7 宫') || q.includes('10 宫')) {
        expect(q).toMatch(/宫主|飞入|落在|空宫/);
      }
    }
  });

  it('有格局时问题包含该格局对应中文主题词', () => {
    const facts = computeChartFacts(EMPTY_7_10_PROFILE);
    const analysis = analyzeChartFacts(facts);
    expect(analysis.patterns.length).toBeGreaterThan(0);
    const qs = buildAstrologyGuideQuestions(facts, analysis, null);
    expect(qs.some((q) => /群星|大三角|T 三角|大十字|格局/.test(q))).toBe(true);
  });

  it('无宫位档（无上升/宫位数/宫主）时问题不提上升、天顶、宫位数或宫主星', () => {
    const facts = {
      ...computeChartFacts(SAMPLE_PROFILE_ACCURATE),
      dataCompleteness: 'without-houses' as const,
      houses: [],
      angles: {
        ascendant: { ...computeChartFacts(SAMPLE_PROFILE_ACCURATE).angles.ascendant, sign: null, degree: null },
        midheaven: { ...computeChartFacts(SAMPLE_PROFILE_ACCURATE).angles.midheaven, sign: null, degree: null },
      },
    };
    const analysis = analyzeChartFacts(facts);
    const qs = buildAstrologyGuideQuestions(facts, analysis, 'career');
    expect(qs).toHaveLength(3);
    for (const q of qs) {
      expect(q).not.toMatch(/上升|天顶|宫主|\d+\s*宫/);
    }
  });
});

describe('buildAstrologyGuideQuestions 精细分支对照（stellium / 宫位存在性 / 日月金星取值）', () => {
  it('patterns 首项为 stellium（群星汇聚）时问题描述「集中在<星座>」，非 stellium 时问日常选择表现', () => {
    const baseFacts = computeChartFacts(SAMPLE_PROFILE_ACCURATE);
    const baseAnalysis = analyzeChartFacts(baseFacts);
    const withStellium = {
      ...baseAnalysis,
      // 清掉宫主飞宫干扰，让 patternItem 进入首条
      houseRulers: [],
      patterns: [
        {
          id: 'pattern:stellium:fire:sun-moon-venus',
          kind: 'stellium' as const,
          members: ['sun' as const, 'moon' as const, 'venus' as const],
          sign: 'leo' as const,
        },
      ],
    };
    const qs = buildAstrologyGuideQuestions(baseFacts, withStellium, null);
    expect(qs[0]).toBe('我的群星汇聚集中在狮子座，这会带来什么样的表达倾向？');
    expect(qs[0]).not.toContain('日常选择和关系');

    const withTrine = {
      ...withStellium,
      patterns: [
        {
          id: 'pattern:grand-trine:fire:sun-mars-jupiter',
          kind: 'grandTrine' as const,
          members: ['sun' as const, 'mars' as const, 'jupiter' as const],
        },
      ],
    };
    const qs2 = buildAstrologyGuideQuestions(baseFacts, withTrine, null);
    expect(qs2[0]).toContain('日常选择和关系');
    expect(qs2[0]).not.toContain('集中在狮子座');
  });

  it('hasHouses 严格同时要求 dataCompleteness===with-houses 且 houses 非空：任一不满足均不出宫位/宫主问题', () => {
    const full = computeChartFacts(EMPTY_7_10_PROFILE);
    const analysis = analyzeChartFacts(full);

    // 反例 1：dataCompleteness 为 with-houses，但 houses 为空数组（若 > 变 >= 或 && 变 || 会误判有宫位）
    const emptyHouses = { ...full, dataCompleteness: 'with-houses' as const, houses: [] };
    const qs1 = buildAstrologyGuideQuestions(emptyHouses, analysis, null);
    expect(qs1.join()).not.toMatch(/宫/);

    // 反例 2：dataCompleteness 为 without-houses，但 houses 数组非空（若 === 变 !== 或 && 变 || 会误判有宫位）
    const withoutFlag = { ...full, dataCompleteness: 'without-houses' as const };
    expect(withoutFlag.houses.length).toBeGreaterThan(0);
    const qs2 = buildAstrologyGuideQuestions(withoutFlag, analysis, null);
    expect(qs2.join()).not.toMatch(/宫|天顶|上升/);

    // 正例对照：真实完整盘含宫位，能出 7 宫飞宫问题
    const qs3 = buildAstrologyGuideQuestions(full, analysis, null);
    expect(qs3.join()).toMatch(/7 宫/);
  });

  it('太阳、月亮、金星分别按 body 精确查找（不串星），sun/moon 落座写进兜底芯片且 sign 缺省时不写 null', () => {
    // 构造无宫位、无行运、无格局、无主导元素的盘，让候选槽位落到 sun 与 moon 兜底项
    const full = computeChartFacts(SAMPLE_PROFILE_ACCURATE);
    const customFacts = {
      ...full,
      dataCompleteness: 'without-houses' as const,
      houses: [],
      transits: [],
      planets: [
        { ...full.planets.find((p) => p.body === 'sun')!, body: 'sun' as const, sign: 'leo' as const },
        { ...full.planets.find((p) => p.body === 'moon')!, body: 'moon' as const, sign: 'cancer' as const },
        { ...full.planets.find((p) => p.body === 'venus')!, body: 'venus' as const, sign: 'virgo' as const },
      ],
      angles: {
        ascendant: { ...full.angles.ascendant, sign: null },
        midheaven: { ...full.angles.midheaven, sign: null },
      },
    };
    const analysis = {
      ...analyzeChartFacts(full),
      houseRulers: [],
      patterns: [],
      dominantElement: null,
      dominantMismatch: false,
      chartRuler: null,
    };
    const qs = buildAstrologyGuideQuestions(customFacts, analysis, null);
    expect(qs).toContain('我的太阳落在狮子座，这份核心驱动力在日常里怎么发挥更顺？');
    expect(qs).toContain('我的月亮落在巨蟹座，情绪需要被怎样安顿？');
    expect(qs).not.toContain('我的太阳落在巨蟹座，这份核心驱动力在日常里怎么发挥更顺？');

    // venus 兜底分支：topic=love 且无 7 宫飞宫但金星在处女座
    const qsLove = buildAstrologyGuideQuestions(customFacts, analysis, 'love');
    expect(qsLove[0]).toBe('我的金星落在处女座，在亲密关系里最需要怎样的回应？');

    // sign 为 null 时不输出 null 字样，落入后续安全兜底
    const nullSignFacts = {
      ...customFacts,
      planets: customFacts.planets.map((p) => ({ ...p, sign: null })),
    };
    const qsNull = buildAstrologyGuideQuestions(nullSignFacts, analysis, 'love');
    for (const q of qsNull) expect(q).not.toContain('null');
  });
});

describe('空宫判定精确条件（hasHouses && some(house===num && sign!==null)）', () => {
  const EMPTY_FACTS = computeChartFacts(EMPTY_7_10_PROFILE);
  const EMPTY_ANALYSIS = analyzeChartFacts(EMPTY_FACTS);

  it('7 宫有 sign 非空行星时 love 首条为金星句而非空宫飞宫句（杀根 &&->||）', () => {
    const occupied = {
      ...EMPTY_FACTS,
      planets: EMPTY_FACTS.planets.map((p) => (p.body === 'venus' ? { ...p, house: 7, sign: 'leo' as const } : p)),
    };
    const analysis = analyzeChartFacts(occupied);
    const qs = buildAstrologyGuideQuestions(occupied, analysis, 'love');
    const venus = occupied.planets.find((p) => p.body === 'venus')!;
    expect(qs[0]).toBe(`我的金星落在狮子座，在亲密关系里最需要怎样的回应？`);
    expect(venus.sign).toBe('leo');
  });

  it('7 宫无行星时命中空宫飞宫精确句（杀 p.house === num 的 ===->!==）', () => {
    const r7 = EMPTY_ANALYSIS.houseRulers.find((h) => h.house === 7)!;
    const analysis = {
      ...EMPTY_ANALYSIS,
      houseRulers: EMPTY_ANALYSIS.houseRulers.map((h) => (h.house === 7 ? { ...h, placementHouse: 9 } : h)),
    };
    const qs = buildAstrologyGuideQuestions(EMPTY_FACTS, analysis, 'love');
    expect(r7.ruler).toBeDefined();
    expect(qs[0]).toContain('我的 7 宫是空宫');
    expect(qs[0]).toBe(`我的 7 宫是空宫，宫主星金星飞入第 9 宫，亲密关系该从哪里看懂自己？`);
  });

  it('7 宫仅有一颗 sign 为 null 的行星时仍视为空宫（杀 p.sign !== null 的 !==->===）', () => {
    const r7 = EMPTY_ANALYSIS.houseRulers.find((h) => h.house === 7)!;
    // 仅指定一颗 house=7 且 sign=null 的行星，其余行星 house 全部移离 7 且 sign 非 null
    const planets = EMPTY_FACTS.planets.map((p, i) => {
      if (i === 0) return { ...p, house: 7, sign: null };
      return { ...p, house: p.house === 7 ? 3 : (p.house ?? 3), sign: p.sign ?? ('aries' as const) };
    });
    // 确保除索引 0 外没有任何行星 house===7 且 sign!==null
    const facts = { ...EMPTY_FACTS, planets };
    const analysis = {
      ...EMPTY_ANALYSIS,
      houseRulers: EMPTY_ANALYSIS.houseRulers.map((h) => (h.house === 7 ? { ...h, placementHouse: 9 } : h)),
    };
    const qs = buildAstrologyGuideQuestions(facts, analysis, 'love');
    expect(qs[0]).toBe(`我的 7 宫是空宫，宫主星金星飞入第 9 宫，亲密关系该从哪里看懂自己？`);
  });
});
