/**
 * chart-analysis.ts —— 星座寰宇 · 星盘规则分析层（ADR-0095 D4）
 *
 * 纯 TS、纯函数、零 React、零模型、零副作用：只基于 AstrologyChartFacts 做确定性规则推导，
 * 输出元素/模式配比、古典守护与现代共主、先天尊贵四档、命主星与飞宫、严格命盘格局。
 * 客户端可安全 import 类型与纯函数。
 */

import type { AspectType, AstrologyChartFacts, PlanetBody, ZodiacSign } from './chart-facts';
import { SIGN_ELEMENT, type ZodiacElement } from './interpretation';

/** 三模式：基本 / 固定 / 变动 */
export type ZodiacMode = 'cardinal' | 'fixed' | 'mutable';

const SIGN_MODE: Record<ZodiacSign, ZodiacMode> = {
  aries: 'cardinal',
  cancer: 'cardinal',
  libra: 'cardinal',
  capricorn: 'cardinal',
  taurus: 'fixed',
  leo: 'fixed',
  scorpio: 'fixed',
  aquarius: 'fixed',
  gemini: 'mutable',
  virgo: 'mutable',
  sagittarius: 'mutable',
  pisces: 'mutable',
};

const PLANET_ORDER: PlanetBody[] = [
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

const PERSONAL_PLANETS = new Set<PlanetBody>(['sun', 'moon', 'mercury', 'venus', 'mars']);
const CLASSICAL_BODIES = new Set<PlanetBody>(['sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn']);

/** 元素与模式统计权重（上升以 ascendant 权重 2 计入） */
const ELEMENT_WEIGHTS: Record<PlanetBody | 'ascendant', number> = {
  sun: 2,
  moon: 2,
  ascendant: 2,
  mercury: 1.5,
  venus: 1.5,
  mars: 1.5,
  jupiter: 1,
  saturn: 1,
  uranus: 0.5,
  neptune: 0.5,
  pluto: 0.5,
};

/** 古典 7 星守护表 */
export const CLASSICAL_RULER: Record<ZodiacSign, PlanetBody> = {
  aries: 'mars',
  scorpio: 'mars',
  taurus: 'venus',
  libra: 'venus',
  gemini: 'mercury',
  virgo: 'mercury',
  cancer: 'moon',
  leo: 'sun',
  sagittarius: 'jupiter',
  pisces: 'jupiter',
  capricorn: 'saturn',
  aquarius: 'saturn',
};

/** 现代共主星映射（无现代共主则为 null） */
const MODERN_CO_RULER: Partial<Record<ZodiacSign, PlanetBody>> = {
  scorpio: 'pluto',
  aquarius: 'uranus',
  pisces: 'neptune',
};

/** 古典入庙表（仅古典 7 星） */
const DOMICILE: Record<PlanetBody, ZodiacSign[]> = {
  sun: ['leo'],
  moon: ['cancer'],
  mercury: ['gemini', 'virgo'],
  venus: ['taurus', 'libra'],
  mars: ['aries', 'scorpio'],
  jupiter: ['sagittarius', 'pisces'],
  saturn: ['capricorn', 'aquarius'],
  uranus: [],
  neptune: [],
  pluto: [],
};

/** 古典擢升表（日白羊、月金牛、水处女、金双鱼、火摩羯、木巨蟹、土天秤） */
const EXALTATION: Partial<Record<PlanetBody, ZodiacSign>> = {
  sun: 'aries',
  moon: 'taurus',
  mercury: 'virgo',
  venus: 'pisces',
  mars: 'capricorn',
  jupiter: 'cancer',
  saturn: 'libra',
};

const ZODIAC_SEQUENCE: ZodiacSign[] = [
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
];

function oppositeSign(sign: ZodiacSign): ZodiacSign {
  return ZODIAC_SEQUENCE[(ZODIAC_SEQUENCE.indexOf(sign) + 6) % 12];
}

export type DignityKind = 'domicile' | 'exaltation' | 'detriment' | 'fall';

export interface DignityItem {
  body: PlanetBody;
  dignity: DignityKind;
  sign: ZodiacSign;
  /** 断语库索引键（白话解释按此键取文案） */
  plainNoteKey: string;
}

export interface HouseRulerItem {
  house: number;
  /** 宫头星座 */
  cuspSign: ZodiacSign;
  /** 古典宫主星 */
  ruler: PlanetBody;
  /** 宫主星落座 */
  sign: ZodiacSign | null;
  /** 宫主星落宫（无宫位档或全采样不一致为 null） */
  placementHouse: number | null;
  /** 现代共主并注 */
  modernCoRuler: PlanetBody | null;
}

export type PatternKind = 'grandCross' | 'tSquare' | 'grandTrine' | 'stellium';

export interface ChartPattern {
  /** 形如 pattern:grand-trine:fire:jupiter-moon-sun 的确定性唯一规范键 */
  id: string;
  kind: PatternKind;
  /** 参与行星，按十星固定顺序排列 */
  members: PlanetBody[];
  sign?: ZodiacSign;
  house?: number | null;
  element?: ZodiacElement;
  mode?: ZodiacMode;
}

export interface AstrologyChartAnalysis {
  elements: Record<ZodiacElement, number>;
  /** 各元素占比（0–1，总权重为 0 时全 0） */
  elementPercents: Record<ZodiacElement, number>;
  modes: Record<ZodiacMode, number>;
  modePercents: Record<ZodiacMode, number>;
  dominantElement: ZodiacElement | null;
  dominantMode: ZodiacMode | null;
  missingElements: ZodiacElement[];
  dominantMismatch: boolean;
  dignities: DignityItem[];
  chartRuler: HouseRulerItem | null;
  houseRulers: HouseRulerItem[];
  patterns: ChartPattern[];
}

function computeDignity(body: PlanetBody, sign: ZodiacSign | null): DignityKind | null {
  if (!sign || !CLASSICAL_BODIES.has(body)) return null; // qa-mutate-ignore: 调用侧第 260 行 `dignity && planet?.sign` 已再次拦截 sign 为 null，外层守卫双保险
  if (DOMICILE[body].includes(sign)) return 'domicile';
  if (EXALTATION[body] === sign) return 'exaltation';
  if (DOMICILE[body].includes(oppositeSign(sign))) return 'detriment';
  if (EXALTATION[body] && oppositeSign(EXALTATION[body]!) === sign) return 'fall';
  return null;
}

function sortMembers(members: Iterable<PlanetBody>): PlanetBody[] {
  const set = new Set(members);
  return PLANET_ORDER.filter((b) => set.has(b));
}

export function analyzeChartFacts(facts: AstrologyChartFacts): AstrologyChartAnalysis {
  const elements: Record<ZodiacElement, number> = { fire: 0, earth: 0, air: 0, water: 0 };
  const modes: Record<ZodiacMode, number> = { cardinal: 0, fixed: 0, mutable: 0 };

  for (const planet of facts.planets) {
    if (!planet.sign) continue;
    const weight = ELEMENT_WEIGHTS[planet.body];
    elements[SIGN_ELEMENT[planet.sign]] += weight;
    modes[SIGN_MODE[planet.sign]] += weight;
  }
  if (facts.angles.ascendant.sign) {
    const ascSign = facts.angles.ascendant.sign;
    elements[SIGN_ELEMENT[ascSign]] += ELEMENT_WEIGHTS.ascendant;
    modes[SIGN_MODE[ascSign]] += ELEMENT_WEIGHTS.ascendant;
  }

  const elementTotal = elements.fire + elements.earth + elements.air + elements.water;
  const modeTotal = modes.cardinal + modes.fixed + modes.mutable;
  const elementPercents: Record<ZodiacElement, number> = {
    fire: elementTotal > 0 ? elements.fire / elementTotal : 0,
    earth: elementTotal > 0 ? elements.earth / elementTotal : 0,
    air: elementTotal > 0 ? elements.air / elementTotal : 0,
    water: elementTotal > 0 ? elements.water / elementTotal : 0,
  };
  const modePercents: Record<ZodiacMode, number> = {
    cardinal: modeTotal > 0 ? modes.cardinal / modeTotal : 0,
    fixed: modeTotal > 0 ? modes.fixed / modeTotal : 0,
    mutable: modeTotal > 0 ? modes.mutable / modeTotal : 0,
  };

  const pickDominant = <T extends string>(weights: Record<T, number>, order: T[]): T | null => {
    let best: T | null = null;
    let bestVal = 0;
    for (const key of order) {
      if (weights[key] > bestVal) {
        bestVal = weights[key];
        best = key;
      }
    }
    return best;
  };

  const dominantElement = pickDominant(elementPercents, ['fire', 'earth', 'air', 'water']);
  const dominantMode = pickDominant(modePercents, ['cardinal', 'fixed', 'mutable']);

  const sun = facts.planets.find((p) => p.body === 'sun')!;
  const moon = facts.planets.find((p) => p.body === 'moon')!;
  const ascSign = facts.angles.ascendant.sign;
  const missingElements: ZodiacElement[] =
    sun.sign && moon.sign && ascSign
      ? (['fire', 'earth', 'air', 'water'] as ZodiacElement[]).filter((el) => elementPercents[el] < 0.05)
      : [];
  const dominantMismatch = Boolean(
    dominantElement &&
      sun.sign &&
      moon.sign &&
      dominantElement !== SIGN_ELEMENT[sun.sign] &&
      dominantElement !== SIGN_ELEMENT[moon.sign]
  );

  const dignities: DignityItem[] = [];
  for (const body of PLANET_ORDER) {
    const planet = facts.planets.find((p) => p.body === body);
    const dignity = computeDignity(body, planet?.sign ?? null);
    if (dignity && planet?.sign) {
      dignities.push({
        body,
        dignity,
        sign: planet.sign,
        plainNoteKey: `dignity:${body}:${dignity}`,
      });
    }
  }

  const stableHouseSign = (houseNumber: number): ZodiacSign | null => {
    const house = facts.houses.find((h) => h.number === houseNumber);
    if (!house || house.stability !== 'stable') return null;
    return house.sign;
  };
  const rulerItem = (houseNumber: number, cuspSign: ZodiacSign): HouseRulerItem => {
    const ruler = CLASSICAL_RULER[cuspSign];
    const rulerPlacement = facts.planets.find((p) => p.body === ruler);
    return {
      house: houseNumber,
      cuspSign,
      ruler,
      sign: rulerPlacement?.sign ?? null,
      placementHouse: rulerPlacement?.house ?? null,
      modernCoRuler: MODERN_CO_RULER[cuspSign] ?? null,
    };
  };

  const houseRulers: HouseRulerItem[] = [];
  if (facts.houses.length > 0) {
    for (let n = 1; n <= 12; n += 1) {
      const cuspSign = stableHouseSign(n);
      if (cuspSign) houseRulers.push(rulerItem(n, cuspSign));
    }
  }
  const chartRuler = houseRulers.find((r) => r.house === 1) ?? null;

  /* ---------- 严格命盘格局 ---------- */
  const pool = facts.planets.filter((p) => p.sign !== null && p.stability === 'stable').map((p) => p.body);
  const signOf = (body: PlanetBody): ZodiacSign | null => facts.planets.find((p) => p.body === body)?.sign ?? null;
  const houseOf = (body: PlanetBody): number | null => facts.planets.find((p) => p.body === body)?.house ?? null;

  const edgeSet = (type: AspectType): Set<string> => {
    const set = new Set<string>();
    for (const a of facts.aspects) {
      if (a.type !== type || a.stability !== 'stable') continue;
      const s = facts.planets.find((p) => p.body === a.source);
      const t = facts.planets.find((p) => p.body === a.target);
      if (!s?.sign || !t?.sign) continue;
      set.add([a.source, a.target].sort().join('|'));
    }
    return set;
  };
  const trineEdges = edgeSet('trine');
  const squareEdges = edgeSet('square');
  const oppositionEdges = edgeSet('opposition');
  const hasEdge = (set: Set<string>, a: PlanetBody, b: PlanetBody) => set.has([a, b].sort().join('|'));
  const hasPersonal = (members: PlanetBody[]) => members.some((m) => PERSONAL_PLANETS.has(m));

  const patterns: ChartPattern[] = [];
  const grandCrosses: ChartPattern[] = [];

  // 4 元组合工具
  const combinations = <T,>(items: T[], size: number): T[][] => {
    const result: T[][] = [];
    const walk = (start: number, current: T[]) => {
      if (current.length === size) {
        result.push(current.slice());
        return;
      }
      for (let i = start; i < items.length; i += 1) {
        current.push(items[i]);
        walk(i + 1, current);
        current.pop();
      }
    };
    walk(0, []);
    return result;
  };

  // 大十字：2 组对冲 + 4 组刑相闭环 + 同模式 + ≥1 个人行星
  for (const combo of combinations(pool, 4)) {
    if (!hasPersonal(combo)) continue;
    const [a, b, c, d] = combo;
    const pairings: Array<[[PlanetBody, PlanetBody], [PlanetBody, PlanetBody]]> = [
      [
        [a, b],
        [c, d],
      ],
      [
        [a, c],
        [b, d],
      ],
      [
        [a, d],
        [b, c],
      ],
    ];
    const valid = pairings.some(([[p1, p2], [q1, q2]]) => {
      return (
        hasEdge(oppositionEdges, p1, p2) &&
        hasEdge(oppositionEdges, q1, q2) &&
        hasEdge(squareEdges, p1, q1) &&
        hasEdge(squareEdges, p1, q2) &&
        hasEdge(squareEdges, p2, q1) &&
        hasEdge(squareEdges, p2, q2)
      );
    });
    if (!valid) continue;
    const mode = SIGN_MODE[signOf(combo[0])!];
    if (!combo.every((m) => SIGN_MODE[signOf(m)!] === mode)) continue;
    const members = sortMembers(combo);
    const suffix = members.slice().sort().join('-');
    grandCrosses.push({
      id: `pattern:grand-cross:${mode}:${suffix}`,
      kind: 'grandCross',
      mode,
      members,
    });
  }
  patterns.push(...grandCrosses);

  // T 三角：对冲对 + 顶点两刑 + 同模式 + ≥1 个人行星；抑制大十字子集
  const tSquareById = new Map<string, ChartPattern>();
  for (let i = 0; i < pool.length; i += 1) {
    for (let j = i + 1; j < pool.length; j += 1) {
      const a = pool[i];
      const b = pool[j];
      if (!hasEdge(oppositionEdges, a, b)) continue;
      for (let k = 0; k < pool.length; k += 1) {
        if (k === i || k === j) continue;
        const c = pool[k];
        if (!hasEdge(squareEdges, a, c) || !hasEdge(squareEdges, b, c)) continue;
        const members = sortMembers([a, b, c]);
        if (!hasPersonal(members)) continue;
        const mode = SIGN_MODE[signOf(a)!];
        if (!members.every((m) => SIGN_MODE[signOf(m)!] === mode)) continue;
        const suffix = members.slice().sort().join('-');
        const id = `pattern:t-square:${mode}:${suffix}`;
        if (!tSquareById.has(id)) {
          tSquareById.set(id, { id, kind: 'tSquare', mode, members });
        }
      }
    }
  }
  const suppressed = new Set<string>();
  for (const t of tSquareById.values()) {
    if (grandCrosses.some((gc) => t.members.every((m) => gc.members.includes(m)))) {
      suppressed.add(t.id);
    }
  }
  for (const t of tSquareById.values()) {
    if (!suppressed.has(t.id)) patterns.push(t);
  }

  // 大三角：三边皆拱相 + 同元素 + ≥1 个人行星
  for (const combo of combinations(pool, 3)) {
    if (!hasPersonal(combo)) continue;
    const [a, b, c] = combo;
    if (!hasEdge(trineEdges, a, b) || !hasEdge(trineEdges, b, c) || !hasEdge(trineEdges, a, c)) continue;
    const element = SIGN_ELEMENT[signOf(a)!];
    if (!combo.every((m) => SIGN_ELEMENT[signOf(m)!] === element)) continue;
    const members = sortMembers(combo);
    const suffix = members.slice().sort().join('-');
    patterns.push({
      id: `pattern:grand-trine:${element}:${suffix}`,
      kind: 'grandTrine',
      element,
      members,
    });
  }

  // 群星：同星座 ≥3 且 ≥1 个人行星；house 全非空且一致时写入 house
  const bySign = new Map<ZodiacSign, PlanetBody[]>();
  for (const body of pool) {
    const sign = signOf(body)!;
    const list = bySign.get(sign) ?? [];
    list.push(body);
    bySign.set(sign, list);
  }
  for (const [sign, group] of bySign) {
    if (group.length < 3 || !hasPersonal(group)) continue;
    const members = sortMembers(group);
    const houses = members.map((m) => houseOf(m));
    const unanimous =
      houses[0] !== null && houses.every((h) => h !== null && h === houses[0]) ? houses[0] : null;
    const suffix = members.slice().sort().join('-');
    patterns.push({
      id: `pattern:stellium:${sign}:${suffix}`,
      kind: 'stellium',
      sign,
      house: unanimous,
      members,
    });
  }

  const kindRank: Record<PatternKind, number> = { grandCross: 0, tSquare: 1, grandTrine: 2, stellium: 3 };
  patterns.sort((a, b) => kindRank[a.kind] - kindRank[b.kind] || a.id.localeCompare(b.id));

  return {
    elements,
    elementPercents,
    modes,
    modePercents,
    dominantElement,
    dominantMode,
    missingElements,
    dominantMismatch,
    dignities,
    chartRuler,
    houseRulers,
    patterns,
  };
}
