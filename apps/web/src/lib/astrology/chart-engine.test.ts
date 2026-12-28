/**
 * chart-engine.test.ts —— 星座寰宇 · 真实星盘计算域金样与降级口径测试
 *
 * 权威参照：Swiss Ephemeris（Astrodienst 口径：地心视位置、回归黄道、当日分点）。
 * 示例盘 1995-10-08 14:30 上海（UTC 1995-10-08T06:30Z，31.2304N / 121.4737E）的核对值由
 * pyswisseph（swe.calc_ut 十星体 + houses_ex 的 Placidus）产出，作为本文件的权威金样常量：
 *   sun 194.5086  moon 9.7989  mercury 187.8883  venus 207.4438  mars 231.0820
 *   jupiter 251.6258  saturn 349.6049  uranus 296.5272  neptune 292.7769  pluto 238.8052
 *   ASC 312.1526  MC 237.6683
 *   cusps [312.1526, 353.9258, 29.8235, 57.6683, 81.1720, 104.3901, 132.1526, 173.9258,
 *          209.8235, 237.6683, 261.1720, 284.3901]
 *
 * 交叉验证：旧冻结档案（scripts/freeze-sample-chart.mjs 于 2026-08-31 用 Schlyter 低精度算法
 * 冻结）作为第二参照，按票面容差（行星 < 0.5°、ASC/MC < 1°）复核新引擎无口径漂移。
 */

import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ORB_TABLE, ORB_TABLE_VERSION } from './chart-facts';
import type { AspectType, AstroBirthProfile, PlanetBody, PlanetPlacement } from './chart-facts';
import {
  ENGINE_VERSION,
  bodyLongitudesAt,
  collectInOrbSpans,
  computeChartFactsAt,
  computeTransitFacts,
  placidusCuspsValid,
  startOfNaturalWeekLocal,
  resolveProfileCivilDay,
  resolveProfileInstant,
  resolveProfileInterval,
} from './chart-engine';

/** 测试固定计算时刻（周三），保证行运窗口与结果确定性 */
const AT = new Date('2026-09-16T12:00:00.000Z');

const DAY_MS = 86400000;

const BODY_ORDER: PlanetBody[] = [
  'sun',
  'moon',
  'mercury',
  'venus',
  'mars',
  'jupiter',
  'saturn',
  'uranus',
  'neptune',
  'pluto',
];

const SIGN_ORDER = [
  'aries',
  'taurus',
  'gemini',
  'cancer',
  'leo',
  'virgo',
  'libra',
  'scorpio',
  'sagittarius',
  'capricorn',
  'aquarius',
  'pisces',
] as const;

/** Swiss Ephemeris 权威黄经（1995-10-08T06:30Z，地心视位置、回归黄道） */
const SWISS_LONGITUDES: Record<PlanetBody, number> = {
  sun: 194.5086,
  moon: 9.7989,
  mercury: 187.8883,
  venus: 207.4438,
  mars: 231.082,
  jupiter: 251.6258,
  saturn: 349.6049,
  uranus: 296.5272,
  neptune: 292.7769,
  pluto: 238.8052,
};

/** Swiss Ephemeris 权威四轴与 Placidus 宫头黄经 */
const SWISS_ASC = 312.1526;
const SWISS_MC = 237.6683;
const SWISS_CUSPS = [
  312.1526, 353.9258, 29.8235, 57.6683, 81.172, 104.3901, 132.1526, 173.9258, 209.8235, 237.6683, 261.172,
  284.3901,
];

/** 旧冻结档案（Schlyter 低精度算法，2026-08-31 冻结）——交叉验证第二参照 */
const LEGACY_LONGITUDES: Record<PlanetBody, number> = {
  sun: 194.5158,
  moon: 9.771,
  mercury: 187.8887,
  venus: 207.4567,
  mars: 231.0843,
  jupiter: 251.6199,
  saturn: 349.6039,
  uranus: 296.52,
  neptune: 292.7746,
  pluto: 238.8036,
};
const LEGACY_ASC = 312.149;
const LEGACY_MC = 237.6668;

/** 示例盘档案：1995-10-08 14:30 上海 */
const SAMPLE_ACCURATE: AstroBirthProfile = {
  name: null,
  birthDate: { year: 1995, month: 10, day: 8 },
  birthTime: { hour: 14, minute: 30 },
  timeRange: null,
  timePrecision: 'accurate',
  city: '上海',
  latitude: 31.2304,
  longitude: 121.4737,
  timezone: 'Asia/Shanghai',
  utcOffsetMinutes: 480,
  localTimeDisambiguation: null,
  tzdbVersion: 'tzdata2025a',
};

/** 约时档案：1995-10-08 [13:00, 16:00) 上海 */
const SAMPLE_APPROXIMATE: AstroBirthProfile = {
  ...SAMPLE_ACCURATE,
  birthTime: null,
  timePrecision: 'approximate',
  timeRange: {
    localStart: '1995-10-08T13:00:00+08:00',
    localEnd: '1995-10-08T16:00:00+08:00',
    timezone: 'Asia/Shanghai',
  },
};

/** 未知时间档案：1995-10-10 上海（该日月亮白羊→金牛跨座） */
const SAMPLE_UNKNOWN: AstroBirthProfile = {
  ...SAMPLE_ACCURATE,
  birthDate: { year: 1995, month: 10, day: 10 },
  birthTime: null,
  timePrecision: 'unknown',
  utcOffsetMinutes: null,
};

/** 未知时间对照：1995-10-08 上海（该日月亮整日停留白羊座） */
const UNKNOWN_MOON_STABLE: AstroBirthProfile = {
  ...SAMPLE_UNKNOWN,
  birthDate: { year: 1995, month: 10, day: 8 },
};

/** 高纬出生地（Placidus 在极圈附近宫头顺序无法闭合） */
const HIGH_LATITUDE: AstroBirthProfile = {
  ...SAMPLE_ACCURATE,
  city: '特罗姆瑟',
  latitude: 68,
  longitude: 20,
  timezone: 'Europe/Oslo',
  utcOffsetMinutes: 60,
};

function wrapDegDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

function longitudeOfHouse(facts: ReturnType<typeof computeChartFactsAt>, number: number): number {
  const h = facts.houses.find((item) => item.number === number)!;
  return SIGN_ORDER.indexOf(h.sign as (typeof SIGN_ORDER)[number]) * 30 + h.cuspDegree;
}

/** 按某一刻的出生日期时间构造准确档档案 */
function accurateProfileAt(
  birthDate: { year: number; month: number; day: number },
  hour: number,
  minute: number,
  overrides: Partial<AstroBirthProfile> = {}
): AstroBirthProfile {
  return { ...SAMPLE_ACCURATE, birthDate, birthTime: { hour, minute }, ...overrides };
}

/** 由星座 + 星座内度数还原黄经（对外可观察量，不依赖内部实现） */
function absoluteLongitude(planet: PlanetPlacement): number {
  const signIndex = SIGN_ORDER.indexOf(planet.sign as (typeof SIGN_ORDER)[number]);
  if (signIndex < 0 || planet.degree === null) throw new Error(`${planet.body} 落点不可用`);
  return signIndex * 30 + planet.degree;
}

/** 去除随计算时刻变化的字段，便于比较本命盘部分 */
function natalOnly(facts: ReturnType<typeof computeChartFactsAt>): Record<string, unknown> {
  const clone: Record<string, unknown> = { ...facts };
  delete clone.calculatedAt;
  delete clone.transits;
  return clone;
}

function planetOf(facts: ReturnType<typeof computeChartFactsAt>, body: PlanetBody): PlanetPlacement {
  const planet = facts.planets.find((p) => p.body === body);
  if (!planet) throw new Error(`缺少 ${body}`);
  return planet;
}

function longitudeAt(tMs: number, body: PlanetBody, profile: AstroBirthProfile): number {
  return bodyLongitudesAt(tMs, profile.latitude, profile.longitude)[body];
}

function separationOf(a: number, b: number): number {
  const diff = Math.abs((((a - b) % 360) + 360) % 360);
  return diff > 180 ? 360 - diff : diff;
}

describe('金样：1995-10-08 14:30 上海（UTC 06:30）', () => {
  const facts = computeChartFactsAt(SAMPLE_ACCURATE, AT);

  it('十星体黄经与 Swiss Ephemeris 权威值一致（≤0.02°），且与旧冻结档案在交叉验证容差内（≤0.5°）', () => {
    for (const body of BODY_ORDER) {
      const restored = absoluteLongitude(planetOf(facts, body));
      expect(Math.abs(restored - SWISS_LONGITUDES[body]), `${body} 与权威星历偏差`).toBeLessThanOrEqual(0.02);
      expect(Math.abs(restored - LEGACY_LONGITUDES[body]), `${body} 与旧冻结档案偏差`).toBeLessThanOrEqual(0.5);
    }
  });

  it('逆行与四轴符合权威口径（水星、土星逆行；ASC/MC ≤0.05°）', () => {
    expect(planetOf(facts, 'mercury').retrograde).toBe(true);
    expect(planetOf(facts, 'saturn').retrograde).toBe(true);
    for (const body of BODY_ORDER.filter((b) => b !== 'mercury' && b !== 'saturn')) {
      expect(planetOf(facts, body).retrograde, `${body} 不应逆行`).toBe(false);
    }

    const asc = facts.angles.ascendant;
    const mc = facts.angles.midheaven;
    expect(asc.sign).toBe('aquarius');
    expect(Math.abs(asc.longitude! - SWISS_ASC)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(mc.longitude! - SWISS_MC)).toBeLessThanOrEqual(0.05);
    // 与旧档案的容差复核（票面口径：ASC/MC < 1°）
    expect(Math.abs(asc.longitude! - LEGACY_ASC)).toBeLessThanOrEqual(1);
    expect(Math.abs(mc.longitude! - LEGACY_MC)).toBeLessThanOrEqual(1);
  });

  it('宫制为 Placidus，十二宫头与权威星历一致（≤0.1°）', () => {
    expect(facts.houseSystem).toBe('placidus');
    expect(facts.dataCompleteness).toBe('with-houses');
    expect(facts.houses).toHaveLength(12);
    for (const house of facts.houses) {
      const restored = SIGN_ORDER.indexOf(house.sign as (typeof SIGN_ORDER)[number]) * 30 + house.cuspDegree;
      expect(Math.abs(restored - SWISS_CUSPS[house.number - 1]), `第 ${house.number} 宫头`).toBeLessThanOrEqual(0.1);
    }
    // 太阳落第 8 宫（Placidus 实证；整宫制会给出第 9 宫）
    expect(planetOf(facts, 'sun').house).toBe(8);
    expect(facts.factStability.note).toBeNull();
  });

  it('相位由同一组黄经按冻结容许度表推导，orbTableVersion 与口径锁定', () => {
    expect(facts.orbTableVersion).toBe(ORB_TABLE_VERSION);
    expect(ORB_TABLE).toEqual({ conjunction: 8, opposition: 8, square: 6, trine: 6, sextile: 4 });
    expect(facts.aspects.length).toBeGreaterThan(0);
    for (const aspect of facts.aspects) {
      expect(aspect.orb!).toBeLessThanOrEqual(ORB_TABLE[aspect.type]);
      expect(Math.abs(aspect.strength! - (1 - aspect.orb! / ORB_TABLE[aspect.type]))).toBeLessThanOrEqual(0.001);
      expect(aspect.stability).toBe('stable');
    }
    const sunMoon = facts.aspects.find(
      (a) => a.source === 'sun' && a.target === 'moon' && a.type === 'opposition'
    );
    expect(sunMoon).toBeDefined();
    expect(sunMoon!.orb!).toBeLessThanOrEqual(ORB_TABLE.opposition);
  });

  it('事实层头部：引擎版本、黄道体系、元素齐全', () => {
    expect(facts.zodiacSystem).toBe('tropical');
    expect(facts.engineVersion).toBe(ENGINE_VERSION);
    expect(facts.planets).toHaveLength(10);
    expect(facts.calculationRevision).toMatch(/^astro-[0-9a-f]{8}$/);
    expect(facts.factStability.angles.displayable).toBe(true);
    expect(facts.factStability.aspects.displayable).toBe(true);
  });
});

describe('确定性与输入敏感性', () => {
  it('同一出生资料重复计算结果一致（本命盘部分；行运随计算时刻变化）', () => {
    const first = computeChartFactsAt(SAMPLE_ACCURATE, AT);
    const second = computeChartFactsAt(SAMPLE_ACCURATE, AT);
    expect(second).toEqual(first);

    const otherMoment = computeChartFactsAt(SAMPLE_ACCURATE, new Date('2026-09-23T12:00:00.000Z'));
    expect(natalOnly(otherMoment)).toEqual(natalOnly(first));
    expect(otherMoment.calculatedAt).not.toBe(first.calculatedAt);
    expect(otherMoment.transits).not.toEqual(first.transits); // 换一周 → 行运窗口不同
  });

  it('换出生日期 / 城市 / 时间，结果真实不同', () => {
    const base = computeChartFactsAt(SAMPLE_ACCURATE, AT);
    const nextDay = computeChartFactsAt(accurateProfileAt({ year: 1995, month: 10, day: 9 }, 14, 30), AT);
    const otherCity = computeChartFactsAt(
      accurateProfileAt({ year: 1995, month: 10, day: 8 }, 14, 30, {
        city: '北京',
        latitude: 39.9042,
        longitude: 116.4074,
      }),
      AT
    );
    const otherMinute = computeChartFactsAt(accurateProfileAt({ year: 1995, month: 10, day: 8 }, 14, 31), AT);

    expect(planetOf(nextDay, 'sun').degree).not.toBe(planetOf(base, 'sun').degree);
    expect(otherCity.angles.ascendant.longitude).not.toBe(base.angles.ascendant.longitude);
    expect(otherMinute.angles.ascendant.longitude).not.toBe(base.angles.ascendant.longitude);
    expect(nextDay.calculationRevision).not.toBe(base.calculationRevision);
  });
});

describe('时区与夏令时（IANA + Intl 口径）', () => {
  it('中国 1988 年夏令时：出生当地时间按 +9 换算', () => {
    const resolved = resolveProfileInstant(accurateProfileAt({ year: 1988, month: 7, day: 15 }, 12, 0));
    expect(resolved.offsetMinutes).toBe(540);
    expect(new Date(resolved.utcMs).toISOString()).toBe('1988-07-15T03:00:00.000Z');
  });

  it('中国 1988 年冬令时：出生当地时间按 +8 换算', () => {
    const resolved = resolveProfileInstant(accurateProfileAt({ year: 1988, month: 1, day: 15 }, 12, 0));
    expect(resolved.offsetMinutes).toBe(480);
    expect(new Date(resolved.utcMs).toISOString()).toBe('1988-01-15T04:00:00.000Z');
  });

  it('新疆城市按全国统一 Asia/Shanghai 口径换算（不被库内 tz-lookup 的 Asia/Urumqi 带偏）', () => {
    const kashgar = accurateProfileAt({ year: 1995, month: 10, day: 8 }, 14, 30, {
      city: '喀什',
      latitude: 39.4704,
      longitude: 75.9898,
    });
    const resolved = resolveProfileInstant(kashgar);
    // 若走库内 tz-lookup（Asia/Urumqi, +6）会得到 08:30Z；项目口径为 +8 → 06:30Z
    expect(resolved.offsetMinutes).toBe(480);
    expect(new Date(resolved.utcMs).toISOString()).toBe('1995-10-08T06:30:00.000Z');

    // 引擎把修正真正应用到了星历调用上：太阳黄经等于 06:30Z 实算值，而非 08:30Z
    const facts = computeChartFactsAt(kashgar, AT);
    const at0630 = bodyLongitudesAt(Date.UTC(1995, 9, 8, 6, 30), 39.4704, 75.9898);
    const at0830 = bodyLongitudesAt(Date.UTC(1995, 9, 8, 8, 30), 39.4704, 75.9898);
    expect(Math.abs(at0630.sun - at0830.sun)).toBeGreaterThan(0.05);
    expect(Math.abs(absoluteLongitude(planetOf(facts, 'sun')) - at0630.sun)).toBeLessThanOrEqual(0.01);
  });

  it('夏令时回拨的重复本地时刻：默认第一次出现，可按偏移或显式选择取第二次', () => {
    const base = accurateProfileAt({ year: 1988, month: 9, day: 11 }, 1, 30, {
      utcOffsetMinutes: null,
      localTimeDisambiguation: null,
    });
    const first = resolveProfileInstant(base);
    expect(first.ambiguous).toBe(true);
    expect(first.offsetMinutes).toBe(540);
    expect(new Date(first.utcMs).toISOString()).toBe('1988-09-10T16:30:00.000Z');

    const second = resolveProfileInstant({ ...base, localTimeDisambiguation: 'second' });
    expect(second.utcMs).toBeGreaterThan(first.utcMs);
    expect(second.offsetMinutes).toBe(480);
    expect(new Date(second.utcMs).toISOString()).toBe('1988-09-10T17:30:00.000Z');

    // 档案里记录的偏移也可辨认出现次序（表单在当日得到的偏移即当日实际偏移）
    const byOffset = resolveProfileInstant({ ...base, utcOffsetMinutes: 480 });
    expect(byOffset.utcMs).toBe(second.utcMs);
  });

  it('夏令时前拨不存在的本地时刻：容错解析到跳变后的时刻（表单层负责阻止提交）', () => {
    const resolved = resolveProfileInstant(accurateProfileAt({ year: 1988, month: 4, day: 17 }, 2, 30));
    expect(resolved.nonexistent).toBe(true);
    expect(new Date(resolved.utcMs).toISOString()).toBe('1988-04-16T18:30:00.000Z');
    expect(resolved.offsetMinutes).toBe(540);
  });

  it('约时与未知档的区间端点同样按 IANA 时区换算', () => {
    const interval = resolveProfileInterval(SAMPLE_APPROXIMATE);
    expect(new Date(interval.startMs).toISOString()).toBe('1995-10-08T05:00:00.000Z');
    expect(new Date(interval.endMs).toISOString()).toBe('1995-10-08T08:00:00.000Z');

    const day = resolveProfileCivilDay(SAMPLE_UNKNOWN);
    expect(new Date(day.startMs).toISOString()).toBe('1995-10-09T16:00:00.000Z');
    expect(new Date(day.endMs).toISOString()).toBe('1995-10-10T16:00:00.000Z');
  });
});

describe('大约时段：区间稳定性校验', () => {
  const facts = computeChartFactsAt(SAMPLE_APPROXIMATE, AT);

  it('3 小时时段角点不稳定 → 无宫位降级，不取中点补算', () => {
    expect(facts.dataCompleteness).toBe('without-houses');
    expect(facts.houseSystem).toBeNull();
    expect(facts.houses).toEqual([]);
    expect(facts.angles.ascendant.sign).toBeNull();
    expect(facts.angles.ascendant.degree).toBeNull();
    expect(facts.angles.ascendant.longitude).toBeNull();
    expect(facts.angles.ascendant.stability).toBe('unstable');
    expect(facts.factStability.angles.displayable).toBe(false);
    expect(facts.factStability.angles.reason).toBe('unstable-in-range');
    expect(facts.factStability.note).toContain('约时');
    for (const planet of facts.planets) {
      expect(planet.house, `${planet.body} 宫位`).toBeNull();
    }
  });

  it('度数稳定性三态：整度数稳定才展示度数（其余仅星座或隐藏）', () => {
    // 三小时窗口内：月亮跨整度桶为 signOnly；太阳与金星恰落在同一 14°/17° 桶内为 stable；其余按实际区间三态校验
    expect(planetOf(facts, 'moon')).toMatchObject({ sign: 'aries', degree: null, stability: 'signOnly' });
    for (const body of BODY_ORDER) {
      const planet = planetOf(facts, body);
      expect(planet.sign, `${body} 星座`).not.toBeNull();
    }

    // 不变量：stable 必有度数，signOnly/unstable 必无度数，unstable 连星座都为 null
    for (const planet of facts.planets) {
      if (planet.stability === 'stable') expect(planet.degree).not.toBeNull();
      else expect(planet.degree).toBeNull();
      if (planet.stability === 'unstable') expect(planet.sign).toBeNull();
      else expect(planet.sign).not.toBeNull();
    }
    expect(facts.factStability.placements.moon.displayable).toBe(true);
    expect(facts.factStability.placements.moon.detail).toContain('仅展示星座');
  });

  it('相位：区间分离角窗口全部落在容许度内才稳定', () => {
    expect(facts.aspects.length).toBeGreaterThan(0);
    expect(facts.aspects.every((a) => a.stability === 'stable')).toBe(true);
    for (const aspect of facts.aspects) {
      expect(aspect.orb).not.toBeNull();
      expect(aspect.orb!).toBeLessThanOrEqual(ORB_TABLE[aspect.type]);
    }
    expect(facts.factStability.aspects.detail).toContain('稳定的相位共');
  });

  it('区间足够短且角点稳定时按数据输出宫位（降级是数据驱动，不是按档位写死）', () => {
    const oneMinute: AstroBirthProfile = {
      ...SAMPLE_APPROXIMATE,
      timeRange: {
        localStart: '1995-10-08T14:30:00+08:00',
        localEnd: '1995-10-08T14:31:00+08:00',
        timezone: 'Asia/Shanghai',
      },
    };
    const short = computeChartFactsAt(oneMinute, AT);
    expect(short.angles.ascendant.stability).toBe('stable');
    expect(short.angles.ascendant.sign).toBe('aquarius');
    expect(short.dataCompleteness).toBe('with-houses');
    expect(short.houses).toHaveLength(12);
    expect(short.factStability.note).toBeNull();
    // 约时档展示整数度：太阳天秤 14°
    expect(planetOf(short, 'sun')).toMatchObject({ sign: 'libra', degree: 14, stability: 'stable', house: 8 });
    // 角点稳定且区间内落宫全采样一致：十星与补充点均给出非空一致宫位
    expect(short.planets.map((p) => p.house)).toEqual([8, 2, 8, 8, 9, 10, 1, 12, 12, 10]);
    expect(short.extraPoints?.chiron.house).toBe(8);
    expect(short.extraPoints?.northNode.house).toBe(8);
    expect(short.extraPoints?.southNode.house).toBe(2);
  });
});

describe('完全未知：民用日降级', () => {
  const facts = computeChartFactsAt(SAMPLE_UNKNOWN, AT);

  it('无宫位无四轴，度数一律为 null（不以 12:00 或中点补算）', () => {
    expect(facts.dataCompleteness).toBe('without-houses');
    expect(facts.houseSystem).toBeNull();
    expect(facts.houses).toEqual([]);
    expect(facts.angles.ascendant.longitude).toBeNull();
    expect(facts.angles.midheaven.longitude).toBeNull();
    expect(facts.factStability.angles.reason).toBe('time-unknown');
    expect(facts.factStability.houses.reason).toBe('time-unknown');
    for (const planet of facts.planets) {
      expect(planet.degree, `${planet.body} 度数`).toBeNull();
      expect(planet.house, `${planet.body} 宫位`).toBeNull();
    }
  });

  it('月亮当日跨座（白羊→金牛）整颗隐藏，字段全为 null', () => {
    const moon = planetOf(facts, 'moon');
    expect(moon.sign).toBeNull();
    expect(moon.degree).toBeNull();
    expect(moon.retrograde).toBeNull();
    expect(moon.stability).toBe('unstable');
    expect(facts.factStability.placements.moon.displayable).toBe(false);
    expect(facts.factStability.placements.moon.reason).toBe('time-unknown');
    // 金星同日也跨座（天秤→天蝎）
    expect(planetOf(facts, 'venus').sign).toBeNull();
  });

  it('整日星座稳定的星体保留星座（signOnly），逆行状态可用', () => {
    const sun = planetOf(facts, 'sun');
    expect(sun).toMatchObject({ sign: 'libra', degree: null, stability: 'signOnly' });
    expect(sun.retrograde).toBe(false);
    expect(planetOf(facts, 'mercury').retrograde).toBe(true);
    expect(facts.factStability.placements.sun.detail).toContain('度数不展示');
  });

  it('月亮不跨座的日子保留月亮星座（对照）', () => {
    const stable = computeChartFactsAt(UNKNOWN_MOON_STABLE, AT);
    const moon = planetOf(stable, 'moon');
    expect(moon.sign).toBe('aries');
    expect(moon.degree).toBeNull();
    expect(moon.stability).toBe('signOnly');
    expect(stable.factStability.placements.moon.displayable).toBe(true);
  });

  it('台账与展示一致：整日稳定的外行星不得被标成「当日跨星座」', () => {
    // 快星体的三态之外还有一态：未知档整日稳定（无度数需求）的慢星体 —— 展示星座，台账也必须承认可展示
    const jupiter = planetOf(facts, 'jupiter');
    expect(jupiter.sign).toBe('sagittarius');
    expect(jupiter.degree).toBeNull();
    expect(facts.factStability.placements.jupiter).toMatchObject({ displayable: true, reason: null });
    expect(facts.factStability.placements.jupiter.detail).not.toContain('跨星座');
    expect(facts.factStability.placements.jupiter.detail).toContain('度数不展示');

    // 不变量：displayable 恒等于「星座可展示」，隐藏项的 detail 说明跨座原因
    for (const planet of facts.planets) {
      const ledger = facts.factStability.placements[planet.body];
      expect(ledger.displayable, `${planet.body} 台账与展示不一致`).toBe(planet.sign !== null);
      if (planet.sign === null) expect(ledger.detail).toContain('跨星座');
    }
  });

  it('跨容许度窗口的相位为不稳定（orb/strength 为 null）', () => {
    const stable = facts.aspects.filter((a) => a.stability === 'stable');
    const unstable = facts.aspects.filter((a) => a.stability === 'unstable');
    expect(stable.length).toBeGreaterThan(0);
    expect(unstable.length).toBeGreaterThan(0);
    for (const aspect of stable) {
      expect(aspect.orb).not.toBeNull();
    }
    for (const aspect of unstable) {
      expect(aspect.orb).toBeNull();
      expect(aspect.strength).toBeNull();
    }
  });
});

describe('高纬 Placidus 失效回退整宫制', () => {
  it('高纬出生地（特罗姆瑟 Placidus fallback=true 或极北 78°）：回退整宫制并在事实层标注', () => {
    const polar = { ...HIGH_LATITUDE, latitude: 78, longitude: 20, city: '新奥勒松' };
    const facts = computeChartFactsAt(polar, AT);
    expect(facts.houseSystem).toBe('whole-sign');
    expect(facts.dataCompleteness).toBe('with-houses');
    expect(facts.houses).toHaveLength(12);
    expect(facts.houses.every((h) => h.cuspDegree === 0)).toBe(true);
    expect(facts.houses[0].sign).toBe(facts.angles.ascendant.sign);
    expect(facts.factStability.note).toContain('整宫制');
    // 四轴与星体落点不受宫制回退影响，仍完整可展示
    expect(facts.angles.ascendant.stability).toBe('stable');
    expect(planetOf(facts, 'sun').stability).toBe('stable');
  });

  it('中纬出生地：Placidus 有效，宫头为非零真实度数', () => {
    const facts = computeChartFactsAt(SAMPLE_ACCURATE, AT);
    expect(facts.houseSystem).toBe('placidus');
    expect(facts.houses.some((h) => h.cuspDegree > 0)).toBe(true);
    expect(facts.factStability.note).toBeNull();
  });

  it('宫头有效性判定：缺失/非有限/顺序倒挂都视为失效', () => {
    expect(placidusCuspsValid(null)).toBe(false);
    expect(placidusCuspsValid([0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330])).toBe(true);
    expect(placidusCuspsValid([0, 30, 60, 90, 120, 150, NaN, 210, 240, 270, 300, 330])).toBe(false);
    expect(placidusCuspsValid([0, 30, 60, 90, 120, 150, 140, 210, 240, 270, 300, 330])).toBe(false);
    expect(placidusCuspsValid([0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300])).toBe(false);
  });
});

describe('行运：当地自然周窗口与精确极小值检索（D3）', () => {
  it('startOfNaturalWeekLocal 按出生城市当地时区周一 00:00 起算，正确处理夏令时 167/169 小时周', () => {
    // 2026-03-09 所在周美国夏令时开始（3 月 8 日 02:00 拨快）：周一 03-09 到下周一 03-16 为 168 小时；
    // 用拨快当周 2026-03-02 至 03-09 检验：本周一 03-02 00:00 EST(UTC-5) → 下周一 03-09 00:00 EDT(UTC-4) 为 167 小时
    const nyWeek = startOfNaturalWeekLocal('America/New_York', new Date('2026-03-04T12:00:00.000Z'));
    expect(new Date(nyWeek.startMs).toISOString()).toBe('2026-03-02T05:00:00.000Z');
    expect(new Date(nyWeek.endMs).toISOString()).toBe('2026-03-09T04:00:00.000Z');
    expect(nyWeek.endMs - nyWeek.startMs).toBe(167 * 3600000);

    // 上海周三 UTC 下午对应当地晚上，仍属同一当地周；周日深夜 UTC 可能已进入上海下周一
    const shWeek = startOfNaturalWeekLocal('Asia/Shanghai', new Date('2026-09-13T17:00:00.000Z'));
    expect(new Date(shWeek.startMs).toISOString()).toBe('2026-09-13T16:00:00.000Z');
    expect(new Date(shWeek.endMs).toISOString()).toBe('2026-09-20T16:00:00.000Z');
  });

  it('准确档产出 TransitFact[]：行运容许度（外行星 2°、日水金火 3°、月 1.5°）与 minOrb/peakAt/exact/phase 字段完整', () => {
    const facts = computeChartFactsAt(SAMPLE_ACCURATE, AT);
    const bounds = startOfNaturalWeekLocal('Asia/Shanghai', AT);
    expect(facts.transits.length).toBeGreaterThan(0);
    const orbLimit = (b: PlanetBody) => b === 'moon' ? 1.5 : ['sun', 'mercury', 'venus', 'mars'].includes(b) ? 3 : 2;
    for (const transit of facts.transits) {
      const startsAt = Date.parse(transit.startsAt);
      const endsAt = Date.parse(transit.endsAt);
      const peakMs = Date.parse(transit.peakAt);
      expect(startsAt).toBeGreaterThanOrEqual(bounds.startMs);
      expect(endsAt).toBeLessThanOrEqual(bounds.endMs);
      expect(endsAt).toBeGreaterThan(startsAt);
      expect(peakMs).toBeGreaterThanOrEqual(startsAt);
      expect(peakMs).toBeLessThanOrEqual(endsAt);
      expect(transit.minOrb).toBeGreaterThanOrEqual(0);
      expect(transit.minOrb).toBeLessThanOrEqual(orbLimit(transit.transitingBody) + 0.01);
      expect(Math.round(transit.minOrb * 100)).toBe(transit.minOrb * 100);
      expect(transit.exact).toBe(transit.minOrb <= 0.05);
      expect(transit.phase).toBe(AT.getTime() < peakMs ? 'applying' : 'separating');
      expect(BODY_ORDER).toContain(transit.transitingBody);
      expect(BODY_ORDER).toContain(transit.natalTarget);
      expect(transit.theme.length).toBeGreaterThan(0);
    }
  });

  it('同一行运键（行运星+本命目标+相位）只取最紧的一段，peakAt 实测真实偏差与 minOrb 相符（误差 <0.01°）', () => {
    const facts = computeChartFactsAt(SAMPLE_ACCURATE, AT);
    const seen = new Set<string>();
    const natal = Object.fromEntries(
      facts.planets.map((planet) => [planet.body, absoluteLongitude(planet)])
    ) as Record<PlanetBody, number>;
    const idealOf: Record<string, number> = {
      conjunction: 0,
      sextile: 60,
      square: 90,
      trine: 120,
      opposition: 180,
    };
    for (const transit of facts.transits) {
      const key = `${transit.transitingBody}|${transit.natalTarget}|${transit.aspect}`;
      expect(seen.has(key), `重复行运键 ${key}`).toBe(false);
      seen.add(key);
      const peakLon = bodyLongitudesAt(Date.parse(transit.peakAt), SAMPLE_ACCURATE.latitude, SAMPLE_ACCURATE.longitude)[transit.transitingBody];
      const actualOrb = Math.abs(separationOf(peakLon, natal[transit.natalTarget]) - idealOf[transit.aspect]);
      expect(Math.abs(actualOrb - transit.minOrb), `${key} minOrb 与真实峰值偏差`).toBeLessThan(0.01);
    }
  });

  it('月亮 1h 步长检索不漏检近地点快速成相：与 15 分钟细扫的实际入相键集合一致', () => {
    const bounds = startOfNaturalWeekLocal('Asia/Shanghai', AT);
    const natal = { sun: 194.5086, moon: 9.7989, venus: 207.4438 };
    const transits = computeTransitFacts(natal, SAMPLE_ACCURATE, AT);
    const idealOf: Record<string, number> = {
      conjunction: 0,
      sextile: 60,
      square: 90,
      trine: 120,
      opposition: 180,
    };
    const fineMoon = new Set<string>();
    for (let tMs = bounds.startMs; tMs <= bounds.endMs; tMs += 15 * 60000) {
      const moonLon = bodyLongitudesAt(tMs, SAMPLE_ACCURATE.latitude, SAMPLE_ACCURATE.longitude).moon;
      for (const [target, natalLongitude] of Object.entries(natal)) {
        for (const [aspect, ideal] of Object.entries(idealOf)) {
          const orb = 1.5;
          if (Math.abs(separationOf(moonLon, natalLongitude) - ideal) <= orb) {
            fineMoon.add(`moon|${target}|${aspect}`);
          }
        }
      }
    }
    const engineMoon = new Set(
      transits.filter((t) => t.transitingBody === 'moon').map((t) => `${t.transitingBody}|${t.natalTarget}|${t.aspect}`)
    );
    expect([...engineMoon].sort()).toEqual([...fineMoon].sort());
  });

  it('约时档只对度数稳定（stable）本命星体产出行运', () => {
    const approximate = computeChartFactsAt(SAMPLE_APPROXIMATE, AT);
    const stableBodies = new Set(
      approximate.planets.filter((p) => p.stability === 'stable').map((p) => p.body)
    );
    expect(stableBodies.size).toBeGreaterThan(0);
    for (const transit of approximate.transits) {
      expect(stableBodies.has(transit.natalTarget), `${transit.natalTarget} 非稳定落点`).toBe(true);
    }
  });

  it('collectInOrbSpans 纯函数：进出边界、短窗口、窗口裁切', () => {
    const bounds = { startMs: 0, endMs: 7 * DAY_MS };
    expect(
      collectInOrbSpans(
        [
          { tMs: 0, delta: 1 },
          { tMs: 7 * DAY_MS, delta: 2 },
        ],
        4,
        bounds
      )
    ).toEqual([{ startMs: 0, endMs: 7 * DAY_MS }]);
    const spans = collectInOrbSpans(
      [
        { tMs: 0, delta: 10 },
        { tMs: DAY_MS, delta: -2 },
        { tMs: 2 * DAY_MS, delta: -10 },
      ],
      4,
      bounds
    );
    expect(spans).toHaveLength(1);
    expect(Math.abs(spans[0].startMs - DAY_MS / 2)).toBeLessThan(60000);
    expect(Math.abs(spans[0].endMs - 1.25 * DAY_MS)).toBeLessThan(60000);
  });
});

describe('Swiss Ephemeris 离线金样对拍与 extraPoints（ADR-0095）', () => {
  // 测试不依赖 AGPL 包，只读仓库内离线冻结的 swiss-golden.json
  it('15 组样本（跨年代、上海/洛杉矶/纽约夏令时、半时区、高纬）十星/凯龙/真北交/ASC/MC/宫头偏差均 < 0.5′', async () => {
    const { readFileSync } = await import('node:fs');
    const golden = JSON.parse(
      readFileSync(path.resolve(__dirname, '__fixtures__/swiss-golden.json'), 'utf8')
    ) as {
      samples: Array<{
        id: string;
        utcMs: number;
        latitude: number;
        longitude: number;
        placidusNonDegenerate: boolean;
        placidus: { longitudes: Record<string, number>; cusps: number[]; asc: number; mc: number; retrograde: Record<string, boolean> };
        wholeSign: { longitudes: Record<string, number>; cusps: number[]; asc: number; mc: number; retrograde: Record<string, boolean> };
      }>;
    };
    expect(golden.samples.length).toBe(15);
    const at = new Date('2026-09-16T12:00:00.000Z');
    const tolDeg = 0.5 / 60; // 0.5 角分

    for (const sample of golden.samples) {
      const utc = new Date(sample.utcMs);
      const offsetMinutes = Math.round(
        (Date.UTC(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate(), utc.getUTCHours(), utc.getUTCMinutes()) - sample.utcMs) / 60000
      );
      const profile: AstroBirthProfile = {
        name: null,
        birthDate: { year: utc.getUTCFullYear(), month: utc.getUTCMonth() + 1, day: utc.getUTCDate() },
        birthTime: { hour: utc.getUTCHours(), minute: utc.getUTCMinutes() },
        timeRange: null,
        timePrecision: 'accurate',
        city: sample.id,
        latitude: sample.latitude,
        longitude: sample.longitude,
        timezone: 'UTC',
        utcOffsetMinutes: offsetMinutes,
        localTimeDisambiguation: null,
        tzdbVersion: 'test-utc',
      };
      // timezone 设为 UTC 时需直接把出生时刻设为 UTC 墙钟
      const facts = computeChartFactsAt(profile, at);
      // 十星与南北交金样：Placidus 与整宫制星体黄经一致，仅宫头/宫位不同
      const refLongitudes = sample.placidus.longitudes;
      for (const body of BODY_ORDER) {
        const p = planetOf(facts, body);
        const lon = p.sign && p.degree !== null ? SIGN_ORDER.indexOf(p.sign) * 30 + p.degree : -1;
        expect(wrapDegDiff(lon, refLongitudes[body]), `${sample.id} ${body} 偏差（角分 ${(wrapDegDiff(lon, refLongitudes[body]) * 60).toFixed(3)}′）`).toBeLessThan(tolDeg);
        expect(p.retrograde, `${sample.id} ${body} 逆行`).toBe(sample.placidus.retrograde[body]);
      }
      expect(wrapDegDiff(facts.angles.ascendant.longitude!, sample.placidus.asc), `${sample.id} ASC`).toBeLessThan(tolDeg);
      expect(wrapDegDiff(facts.angles.midheaven.longitude!, sample.placidus.mc), `${sample.id} MC`).toBeLessThan(tolDeg);

      if (facts.houseSystem === 'whole-sign') {
        // spec D1：ephemera fallback=true 或非闭合时显式回退整宫制
        expect(facts.dataCompleteness).toBe('with-houses');
        expect(facts.factStability.note).toContain('整宫制');
        for (const h of facts.houses) {
          expect(h.cuspDegree).toBe(0);
          expect(h.sign).toBe(SIGN_ORDER[(SIGN_ORDER.indexOf(facts.angles.ascendant.sign as (typeof SIGN_ORDER)[number]) + h.number - 1) % 12]);
        }
        expect(facts.houses[0].sign).toBe(facts.angles.ascendant.sign);
      } else {
        expect(sample.placidusNonDegenerate, `${sample.id} Placidus 金样非退化`).toBe(true);
        for (let i = 0; i < 12; i++) {
          expect(wrapDegDiff(longitudeOfHouse(facts, i + 1), sample.placidus.cusps[i]), `${sample.id} 宫头 ${i + 1}`).toBeLessThan(tolDeg);
        }
      }

      // extraPoints 三项齐备、南交 = 北交 + 180°
      expect(facts.extraPoints).toBeDefined();
      const chiron = facts.extraPoints!.chiron;
      const nn = facts.extraPoints!.northNode;
      const sn = facts.extraPoints!.southNode;
      expect(chiron.label).toBe('凯龙');
      expect(nn.label).toBe('北交点');
      expect(sn.label).toBe('南交点');
      expect(wrapDegDiff(chiron.longitude!, refLongitudes.chiron)).toBeLessThan(tolDeg);
      expect(wrapDegDiff(nn.longitude!, refLongitudes.northNode)).toBeLessThan(tolDeg);
      expect(wrapDegDiff(sn.longitude!, (nn.longitude! + 180) % 360)).toBeLessThan(0.0001);
      expect(sn.house !== null).toBe(true);
      expect(nn.house !== null).toBe(true);
    }
  });

  it('上海 1988-09-11 01:30 first 与 second 的 ASC 差异显著（回拨 1 小时真值修正）', () => {
    const first = computeChartFactsAt(
      accurateProfileAt({ year: 1988, month: 9, day: 11 }, 1, 30, { localTimeDisambiguation: 'first' }),
      AT
    );
    const second = computeChartFactsAt(
      accurateProfileAt({ year: 1988, month: 9, day: 11 }, 1, 30, { localTimeDisambiguation: 'second' }),
      AT
    );
    expect(wrapDegDiff(first.angles.ascendant.longitude!, second.angles.ascendant.longitude!)).toBeGreaterThan(5);
  });

  it('unknown 档：任一参与行星 sign===null 的相位强制 unstable（orb/strength 为 null），且 extraPoints 无落宫', () => {
    const facts = computeChartFactsAt(SAMPLE_UNKNOWN, AT);
    const hiddenBodies = new Set(facts.planets.filter((p) => p.sign === null).map((p) => p.body));
    expect(hiddenBodies.size).toBeGreaterThan(0);
    for (const aspect of facts.aspects) {
      if (hiddenBodies.has(aspect.source) || hiddenBodies.has(aspect.target)) {
        expect(aspect.stability).toBe('unstable');
        expect(aspect.orb).toBeNull();
        expect(aspect.strength).toBeNull();
      }
    }
    for (const pt of [facts.extraPoints!.chiron, facts.extraPoints!.northNode, facts.extraPoints!.southNode]) {
      expect(pt.house).toBeNull();
      expect(pt.degreeInSign).toBeNull();
    }
    // 高纬 extraPoints 落宫遵循宫位一致性
    const polar = computeChartFactsAt({ ...HIGH_LATITUDE, latitude: 78 }, AT);
    expect(polar.extraPoints!.northNode.house).not.toBeNull();
  });
});

describe('补充星点逆行判定精确锁定（chiron / northNode / southNode）', () => {
  it('出生盘 2026-11-15 12:00 上海凯龙逆行、北交逆行；2026-03-15 12:00 凯龙顺行、北交顺行', () => {
    const profile: AstroBirthProfile = {
      name: null,
      birthDate: { year: 2026, month: 11, day: 15 },
      birthTime: { hour: 12, minute: 0 },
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
    const at = new Date('2026-12-01T00:00:00.000Z');
    const oct = computeChartFactsAt(profile, at);
    expect(oct.extraPoints?.chiron.retrograde).toBe(true);
    expect(oct.extraPoints?.northNode.retrograde).toBe(true);
    expect(oct.extraPoints?.southNode.retrograde).toBe(true);

    const mar = computeChartFactsAt({ ...profile, birthDate: { year: 2026, month: 3, day: 15 } }, at);
    expect(mar.extraPoints?.chiron.retrograde).toBe(false);
    expect(mar.extraPoints?.northNode.retrograde).toBe(false);
    expect(mar.extraPoints?.southNode.retrograde).toBe(false);
  });

  it('placidusCuspsValid：跨 0° 回绕的合法十二宫返回 true，非回绕但跨度 >180° 返回 false', () => {
    // 0, 190, 205, ... 非跨 360 但首跨 190 > 180 为 false；跨 360 正常回绕 [350, 20, ...] 为 true
    expect(placidusCuspsValid([0, 190, 205, 220, 235, 250, 265, 280, 295, 310, 325, 340])).toBe(false);
    expect(placidusCuspsValid([350, 20, 50, 80, 110, 140, 170, 200, 230, 260, 290, 320])).toBe(true);
  });
});
