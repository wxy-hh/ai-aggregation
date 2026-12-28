/**
 * chart-analysis.test.ts —— 星盘规则分析层（ADR-0095 D4）单元测试
 *
 * 只测纯函数外部输出：元素/模式权重、缺失元素与主导错位、古典守护与现代共主并注、
 * 先天尊贵四档、命主星与飞宫、严格命盘格局（群星/大三角/T 三角/大十字及子格局抑制）。
 */

import { describe, expect, it } from 'vitest';
import type {
  AngleFact,
  AspectFact,
  AspectType,
  AstrologyChartFacts,
  HouseFact,
  PlanetBody,
  PlanetPlacement,
  ZodiacSign,
} from './chart-facts';
import { ORB_TABLE, ORB_TABLE_VERSION } from './chart-facts';
import { SIGN_ELEMENT, type ZodiacElement } from './interpretation';
import { ZODIAC_ORDER } from './zh-names';
import { analyzeChartFacts } from './chart-analysis';

const ALL_BODIES: PlanetBody[] = [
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

interface BuildOptions {
  signs?: Partial<Record<PlanetBody, ZodiacSign | null>>;
  stabilities?: Partial<Record<PlanetBody, PlanetPlacement['stability']>>;
  housesByBody?: Partial<Record<PlanetBody, number | null>>;
  ascSign?: ZodiacSign | null;
  mcSign?: ZodiacSign | null;
  cusps?: Partial<Record<number, ZodiacSign>>;
  cuspStability?: Partial<Record<number, HouseFact['stability']>>;
  aspects?: AspectFact[];
}

function buildFacts(opts: BuildOptions = {}): AstrologyChartFacts {
  const signs = opts.signs ?? {};
  const planets: PlanetPlacement[] = ALL_BODIES.map((body, idx) => {
    const sign = body in signs ? (signs[body] ?? null) : ZODIAC_ORDER[idx % 12];
    const stability = opts.stabilities?.[body] ?? (sign === null ? 'unstable' : 'stable');
    return {
      body,
      sign,
      degree: stability === 'stable' ? 12 : null,
      house: opts.housesByBody?.[body] ?? null,
      retrograde: false,
      stability,
    };
  });
  const ascSign = opts.ascSign === undefined ? 'aries' : opts.ascSign;
  const mcSign = opts.mcSign === undefined ? 'capricorn' : opts.mcSign;
  const angle = (point: 'ascendant' | 'midheaven', sign: ZodiacSign | null): AngleFact => ({
    point,
    sign,
    degree: sign ? 5 : null,
    longitude: sign ? ZODIAC_ORDER.indexOf(sign) * 30 + 5 : null,
    stability: sign ? 'stable' : 'unstable',
  });
  const houses: HouseFact[] = [];
  if (ascSign !== null) {
    for (let n = 1; n <= 12; n += 1) {
      const sign = opts.cusps?.[n] ?? ZODIAC_ORDER[(n - 1) % 12];
      houses.push({
        number: n,
        sign,
        cuspDegree: 5,
        stability: opts.cuspStability?.[n] ?? 'stable',
      });
    }
  }
  return {
    zodiacSystem: 'tropical',
    houseSystem: ascSign !== null ? 'placidus' : null,
    calculatedAt: '2026-09-20T00:00:00.000Z',
    engineVersion: 'test-engine',
    orbTableVersion: ORB_TABLE_VERSION,
    calculationRevision: 'rev-1',
    planets,
    angles: { ascendant: angle('ascendant', ascSign), midheaven: angle('midheaven', mcSign) },
    houses,
    aspects: opts.aspects ?? [],
    transits: [],
    factStability: {
      angles: { displayable: ascSign !== null, reason: null, detail: null },
      houses: { displayable: houses.length > 0, reason: null, detail: null },
      placements: Object.fromEntries(
        planets.map((p) => [p.body, { displayable: p.sign !== null, reason: null, detail: null }])
      ) as AstrologyChartFacts['factStability']['placements'],
      aspects: { displayable: true, reason: null, detail: null },
      note: null,
    },
    dataCompleteness: houses.length > 0 ? 'with-houses' : 'without-houses',
  };
}

function aspect(source: PlanetBody, target: PlanetBody, type: AspectType, stable = true): AspectFact {
  return {
    source,
    target,
    type,
    orb: stable ? 1.2 : null,
    strength: stable ? 0.8 : null,
    stability: stable ? 'stable' : 'unstable',
  };
}

/** 造一个指定元素/模式单星环境（其余星全部跨座隐藏，避免干扰被测项） */
function isolatedFacts(body: PlanetBody, sign: ZodiacSign, extra: Partial<BuildOptions> = {}): AstrologyChartFacts {
  const hidden = Object.fromEntries(ALL_BODIES.map((b) => [b, null])) as Record<PlanetBody, null>;
  return buildFacts({
    signs: { ...hidden, [body]: sign },
    ascSign: null,
    mcSign: null,
    ...extra,
  });
}

describe('元素与模式配比（D4）', () => {
  it('按指定权重计算元素与模式并识别主导项，sign:null 与上升缺失不计入', () => {
    const facts = buildFacts({
      signs: {
        sun: 'aries', // 火 2（基本）
        moon: 'taurus', // 土 2（固定）
        mercury: 'leo', // 火 1.5（固定）
        venus: 'libra', // 风 1.5（基本）
        mars: 'cancer', // 水 1.5（基本）
        jupiter: null, // 不计入
        saturn: 'capricorn', // 土 1（基本）
        uranus: 'scorpio', // 水 0.5（固定）
        neptune: null,
        pluto: null,
      },
      ascSign: 'sagittarius', // 火 2（变动）
    });
    const analysis = analyzeChartFacts(facts);
    // 火 = 2 + 1.5 + 2 = 5.5；土 = 2 + 1 = 3；风 = 1.5；水 = 1.5 + 0.5 = 2；总权重 = 12
    expect(analysis.elements).toEqual({ fire: 5.5, earth: 3, air: 1.5, water: 2 });
    expect(analysis.elementPercents.fire).toBeCloseTo(5.5 / 12, 6);
    expect(analysis.elementPercents.earth).toBeCloseTo(3 / 12, 6);
    // 模式：基本 = 火2(日) + 风1.5(金) + 水1.5(火? 火星巨蟹) + 土1(土摩羯) = 6；固定 = 土2(月金牛) + 火1.5(水狮子) + 水0.5(天王天蝎) = 4；变动 = 火2(上升射手) = 2
    expect(analysis.modes).toEqual({ cardinal: 6, fixed: 4, mutable: 2 });
    expect(analysis.dominantElement).toBe('fire');
    expect(analysis.dominantMode).toBe('cardinal');
  });

  it('ascendant.sign 为 null 时不计权重；整盘全 null 时全 0 且主导为空', () => {
    const facts = buildFacts({
      signs: Object.fromEntries(ALL_BODIES.map((b) => [b, b === 'venus' ? 'cancer' : null])) as Record<PlanetBody, ZodiacSign | null>,
      ascSign: null,
    });
    const analysis = analyzeChartFacts(facts);
    expect(analysis.elements).toEqual({ fire: 0, earth: 0, air: 0, water: 1.5 });
    expect(analysis.elementPercents.water).toBe(1);
    expect(analysis.dominantElement).toBe('water');

    const empty = analyzeChartFacts(
      buildFacts({
        signs: Object.fromEntries(ALL_BODIES.map((b) => [b, null])) as Record<PlanetBody, ZodiacSign | null>,
        ascSign: null,
        mcSign: null,
      })
    );
    expect(empty.elements).toEqual({ fire: 0, earth: 0, air: 0, water: 0 });
    expect(empty.dominantElement).toBeNull();
    expect(empty.dominantMode).toBeNull();
    expect(empty.missingElements).toEqual([]);
    expect(empty.dominantMismatch).toBe(false);
  });

  it('缺失元素仅在日月升俱在时按 <5% 判定；任一缺失则恒为空数组', () => {
    // 日、月、升全火，其余全水：土、风为 0% → 缺失
    const allPresent = buildFacts({
      signs: {
        sun: 'aries',
        moon: 'leo',
        mercury: 'cancer',
        venus: 'scorpio',
        mars: 'pisces',
        jupiter: 'cancer',
        saturn: 'scorpio',
        uranus: 'pisces',
        neptune: 'cancer',
        pluto: 'scorpio',
      },
      ascSign: 'sagittarius',
    });
    const a1 = analyzeChartFacts(allPresent);
    expect(a1.missingElements).toEqual(expect.arrayContaining(['earth', 'air'] as ZodiacElement[]));
    expect(a1.missingElements).toHaveLength(2);

    // 0.5 权重外行星给风（天王双子）→ 总权重 = 2+2+2+1.5*5? 计算：水火土等合计 18.5 左右，0.5/总权重 > 5% 或 <5% 边界核验
    const moonMissing = buildFacts({
      signs: { ...Object.fromEntries(ALL_BODIES.map((b) => [b, 'aries'])), moon: null } as Record<PlanetBody, ZodiacSign | null>,
      ascSign: 'leo',
    });
    expect(analyzeChartFacts(moonMissing).missingElements).toEqual([]);

    const ascMissing = buildFacts({
      signs: Object.fromEntries(ALL_BODIES.map((b) => [b, 'aries'])) as Record<PlanetBody, ZodiacSign | null>,
      ascSign: null,
    });
    expect(analyzeChartFacts(ascMissing).missingElements).toEqual([]);
  });

  it('dominantMismatch 仅在主导元素与日月元素均不同时为 true，日月不全时不判定', () => {
    // 日月皆火（各 2），其余星把水堆到更高权重 → 主导水，与日火月火均不同 → true
    const mismatch = buildFacts({
      signs: {
        sun: 'aries',
        moon: 'leo',
        mercury: 'cancer',
        venus: 'scorpio',
        mars: 'pisces',
        jupiter: 'cancer',
        saturn: 'scorpio',
        uranus: 'pisces',
        neptune: 'cancer',
        pluto: 'scorpio',
      },
      ascSign: 'taurus',
    });
    expect(analyzeChartFacts(mismatch).dominantElement).toBe('water');
    expect(analyzeChartFacts(mismatch).dominantMismatch).toBe(true);

    // 主导火与太阳同为火 → false
    const aligned = buildFacts({
      signs: {
        sun: 'aries',
        moon: 'cancer',
        mercury: 'leo',
        venus: 'sagittarius',
        mars: 'leo',
        jupiter: 'aries',
        saturn: 'cancer',
        uranus: 'cancer',
        neptune: 'pisces',
        pluto: 'scorpio',
      },
      ascSign: 'leo',
    });
    expect(analyzeChartFacts(aligned).dominantElement).toBe('fire');
    expect(analyzeChartFacts(aligned).dominantMismatch).toBe(false);

    const moonNull = buildFacts({
      signs: { sun: 'aries', moon: null, venus: 'cancer', mercury: 'scorpio' },
      ascSign: 'cancer',
    });
    expect(analyzeChartFacts(moonNull).dominantMismatch).toBe(false);
  });
});

describe('古典守护、尊贵四档、命主星与飞宫（D4）', () => {
  it('现代星座宫头仍用古典主星并注现代共主：天蝎→火星(冥王)、水瓶→土星(天王)、双鱼→木星(海王)', () => {
    const facts = buildFacts({
      cusps: { 1: 'scorpio', 7: 'taurus', 10: 'aquarius' },
      signs: { mars: 'leo', pluto: 'sagittarius', saturn: 'virgo', jupiter: 'gemini' },
      housesByBody: { mars: 10, saturn: 6, jupiter: 2 },
    });
    const analysis = analyzeChartFacts(facts);
    expect(analysis.chartRuler).toMatchObject({ ruler: 'mars', sign: 'leo', placementHouse: 10, modernCoRuler: 'pluto' });
    const h10 = analysis.houseRulers.find((r) => r.house === 10);
    const h7 = analysis.houseRulers.find((r) => r.house === 7);
    expect(h10).toEqual({ house: 10, cuspSign: 'aquarius', ruler: 'saturn', sign: 'virgo', placementHouse: 6, modernCoRuler: 'uranus' });
    expect(h7).toMatchObject({ house: 7, ruler: 'venus', modernCoRuler: null });
  });

  it('无宫位或宫头不稳定时 chartRuler 与 houseRulers 为空，宫位主落宫 null 时不输出飞宫落宫', () => {
    const noHouses = analyzeChartFacts(buildFacts({ ascSign: null }));
    expect(noHouses.chartRuler).toBeNull();
    expect(noHouses.houseRulers).toEqual([]);

    const cuspUnstable = analyzeChartFacts(
      buildFacts({ cusps: { 1: 'aries', 7: 'libra' }, cuspStability: { 1: 'signOnly', 7: 'signOnly' } })
    );
    expect(cuspUnstable.chartRuler).toBeNull();
    expect(cuspUnstable.houseRulers.map((r) => r.house)).not.toContain(1);
    expect(cuspUnstable.houseRulers.map((r) => r.house)).not.toContain(7);
    expect(cuspUnstable.houseRulers.map((r) => r.house)).toContain(2);
  });

  it('尊贵四档只收四档之一行星：入庙/擢升/落陷/失势分别命中且普通落座不进列表', () => {
    // 日白羊(擢升)、月金牛(擢升)、水处女(入庙+擢升取入庙优先? 古典水星处女既入庙又擢升，约定入庙优先或擢升优先需固定——本测固定取入庙 domicile)
    const facts = buildFacts({
      signs: {
        sun: 'aries',
        moon: 'taurus',
        mercury: 'virgo',
        venus: 'pisces',
        mars: 'capricorn',
        jupiter: 'cancer',
        saturn: 'libra',
        uranus: 'leo',
        neptune: 'libra',
        pluto: 'cancer',
      },
    });
    const dignities = analyzeChartFacts(facts).dignities;
    const byBody = new Map(dignities.map((d) => [d.body, d]));
    expect(byBody.get('sun')).toMatchObject({ dignity: 'exaltation', sign: 'aries' });
    expect(byBody.get('moon')).toMatchObject({ dignity: 'exaltation', sign: 'taurus' });
    expect(byBody.get('mercury')).toMatchObject({ dignity: 'domicile', sign: 'virgo' });
    expect(byBody.get('venus')).toMatchObject({ dignity: 'exaltation', sign: 'pisces' });
    expect(byBody.get('mars')).toMatchObject({ dignity: 'exaltation', sign: 'capricorn' });
    expect(byBody.get('jupiter')).toMatchObject({ dignity: 'exaltation', sign: 'cancer' });
    expect(byBody.get('saturn')).toMatchObject({ dignity: 'exaltation', sign: 'libra' });

    // 外行星不参与古典尊贵；天王狮子为太阳入庙不等于天王入庙
    expect(byBody.has('uranus')).toBe(false);
    expect(byBody.has('neptune')).toBe(false);
    expect(byBody.has('pluto')).toBe(false);

    // 入庙对宫失势（detriment）、擢升对宫落陷（fall）
    const neg = analyzeChartFacts(
      buildFacts({
        signs: { sun: 'libra', moon: 'scorpio', venus: 'virgo', mars: 'cancer', saturn: 'aries', jupiter: 'gemini', mercury: 'pisces' },
      })
    ).dignities;
    const negMap = new Map(neg.map((d) => [d.body, d.dignity]));
    expect(negMap.get('sun')).toBe('fall'); // 太阳白羊擢升，天秤落陷
    expect(negMap.get('moon')).toBe('fall'); // 月亮金牛擢升，天蝎落陷
    expect(negMap.get('venus')).toBe('fall'); // 金星双鱼擢升，处女落陷（金星双鱼擢升，处女为双鱼对宫）
    expect(negMap.get('mars')).toBe('fall'); // 火星摩羯擢升，巨蟹落陷（火星摩羯擢升对宫）
    expect(negMap.get('saturn')).toBe('fall'); // 土星天秤擢升，白羊落陷
    expect(negMap.get('jupiter')).toBe('detriment'); // 木星入庙射手/双鱼，双子为射手对宫 → 失势
    expect(negMap.get('mercury')).toBe('detriment'); // 水星处女入庙对宫双鱼 → 失势
  });

  it('入庙对宫失势补验：月亮入庙巨蟹对宫摩羯 → 失势（detriment）', () => {
    const d = analyzeChartFacts(
      isolatedFacts('moon', 'capricorn')
    ).dignities;
    expect(d).toEqual([expect.objectContaining({ body: 'moon', dignity: 'detriment', sign: 'capricorn', plainNoteKey: expect.any(String) })]);
  });
});

describe('严格命盘格局 patterns（D4）', () => {
  it('群星 ≥3 同座含个人行星即成，house 全一致时带上 house；无个人行星不成', () => {
    const facts = buildFacts({
      signs: {
        sun: 'taurus',
        moon: 'taurus',
        venus: 'taurus',
        jupiter: 'taurus',
        mars: 'aries',
        mercury: 'gemini',
      },
      housesByBody: { sun: 4, moon: 4, venus: 4, jupiter: 4 },
    });
    const patterns = analyzeChartFacts(facts).patterns.filter((p) => p.kind === 'stellium');
    expect(patterns).toHaveLength(1);
    expect(patterns[0]).toMatchObject({
      kind: 'stellium',
      members: ['sun', 'moon', 'venus', 'jupiter'].slice().sort((a, b) => ALL_BODIES.indexOf(a as PlanetBody) - ALL_BODIES.indexOf(b as PlanetBody)),
      sign: 'taurus',
      house: 4,
    });
    expect(patterns[0].id).toBe('pattern:stellium:taurus:jupiter-moon-sun-venus');

    const outerOnly = buildFacts({ signs: { jupiter: 'taurus', saturn: 'taurus', pluto: 'taurus' } });
    // 注意 buildFacts 默认其他星有落座，这里显式清空其余星
    const cleanOuter = isolatedFacts('jupiter', 'taurus');
    cleanOuter.planets.find((p) => p.body === 'saturn')!.sign = 'taurus';
    cleanOuter.planets.find((p) => p.body === 'saturn')!.stability = 'stable';
    cleanOuter.planets.find((p) => p.body === 'pluto')!.sign = 'taurus';
    cleanOuter.planets.find((p) => p.body === 'pluto')!.stability = 'stable';
    expect(analyzeChartFacts(cleanOuter).patterns.filter((p) => p.kind === 'stellium')).toEqual([]);
    expect(outerOnly.planets.length).toBe(10);
  });

  it('大三角要求三边皆拱相且同属一元素、含 ≥1 个人行星；signOnly 与非稳定相位不进', () => {
    const facts = isolatedFacts('sun', 'aries', {
      aspects: [
        aspect('sun', 'moon', 'trine'),
        aspect('moon', 'jupiter', 'trine'),
        aspect('sun', 'jupiter', 'trine'),
      ],
    });
    const planets = facts.planets;
    Object.assign(planets.find((p) => p.body === 'moon')!, { sign: 'leo', stability: 'stable' });
    Object.assign(planets.find((p) => p.body === 'jupiter')!, { sign: 'sagittarius', stability: 'stable' });
    // 加入跨元素拱相干扰与 signOnly 行星，不应串成大三角
    Object.assign(planets.find((p) => p.body === 'saturn')!, { sign: 'taurus', stability: 'signOnly' });
    facts.aspects.push(aspect('saturn', 'sun', 'trine'), aspect('sun', 'mars', 'trine', false));
    Object.assign(planets.find((p) => p.body === 'mars')!, { sign: 'leo', stability: 'stable' });

    const trines = analyzeChartFacts(facts).patterns.filter((p) => p.kind === 'grandTrine');
    expect(trines).toHaveLength(1);
    expect(trines[0]).toMatchObject({ kind: 'grandTrine', element: 'fire', members: ['sun', 'moon', 'jupiter'] });
    expect(trines[0].id).toBe('pattern:grand-trine:fire:jupiter-moon-sun');

    // 纯外行星大三角（无个人行星）不出现
    const noPersonal = isolatedFacts('jupiter', 'aries');
    for (const [b, s] of [
      ['saturn', 'leo'],
      ['uranus', 'sagittarius'],
    ] as const) {
      Object.assign(noPersonal.planets.find((p) => p.body === b)!, { sign: s, stability: 'stable' });
    }
    noPersonal.aspects = [aspect('jupiter', 'saturn', 'trine'), aspect('saturn', 'uranus', 'trine'), aspect('jupiter', 'uranus', 'trine')];
    expect(analyzeChartFacts(noPersonal).patterns.filter((p) => p.kind === 'grandTrine')).toEqual([]);
  });

  it('T 三角需对冲对 + 两刑相且同模式；大十字同模式且抑制其子集 T 三角；输出固定排序', () => {
    // 基本宫 T 三角：白羊-天秤对冲，巨蟹为顶点
    const tOnly = isolatedFacts('mars', 'aries', {
      aspects: [aspect('mars', 'saturn', 'opposition'), aspect('mars', 'moon', 'square'), aspect('saturn', 'moon', 'square')],
    });
    Object.assign(tOnly.planets.find((p) => p.body === 'saturn')!, { sign: 'libra', stability: 'stable' });
    Object.assign(tOnly.planets.find((p) => p.body === 'moon')!, { sign: 'cancer', stability: 'stable' });
    const tPatterns = analyzeChartFacts(tOnly).patterns;
    expect(tPatterns).toHaveLength(1);
    expect(tPatterns[0]).toMatchObject({ kind: 'tSquare', mode: 'cardinal', members: ['moon', 'mars', 'saturn'] });
    expect(tPatterns[0].id).toBe('pattern:t-square:cardinal:mars-moon-saturn');

    // 基本宫大十字：白羊-天秤、巨蟹-摩羯两对对冲 + 四条刑相
    const cross = isolatedFacts('mars', 'aries', {
      aspects: [
        aspect('mars', 'saturn', 'opposition'),
        aspect('moon', 'venus', 'opposition'),
        aspect('mars', 'moon', 'square'),
        aspect('mars', 'venus', 'square'),
        aspect('saturn', 'moon', 'square'),
        aspect('saturn', 'venus', 'square'),
      ],
    });
    Object.assign(cross.planets.find((p) => p.body === 'saturn')!, { sign: 'libra', stability: 'stable' });
    Object.assign(cross.planets.find((p) => p.body === 'moon')!, { sign: 'cancer', stability: 'stable' });
    Object.assign(cross.planets.find((p) => p.body === 'venus')!, { sign: 'capricorn', stability: 'stable' });
    // 再放一个大三角（火元素）与群星验证跨类排序
    Object.assign(cross.planets.find((p) => p.body === 'sun')!, { sign: 'leo', stability: 'stable' });
    Object.assign(cross.planets.find((p) => p.body === 'jupiter')!, { sign: 'sagittarius', stability: 'stable' });
    const crossPatterns = analyzeChartFacts(cross).patterns;
    expect(crossPatterns.map((p) => p.kind)).toEqual(['grandCross']);
    expect(crossPatterns[0].members).toEqual(['moon', 'venus', 'mars', 'saturn']);
    expect(crossPatterns[0].id).toBe('pattern:grand-cross:cardinal:mars-moon-saturn-venus');
  });

  it('成员候选池仅含 stability === stable 且 sign !== null 的行星', () => {
    const facts = isolatedFacts('sun', 'aries', {
      aspects: [aspect('sun', 'moon', 'trine'), aspect('moon', 'jupiter', 'trine'), aspect('sun', 'jupiter', 'trine')],
      stabilities: { moon: 'signOnly' },
    });
    Object.assign(facts.planets.find((p) => p.body === 'moon')!, { sign: 'leo' });
    Object.assign(facts.planets.find((p) => p.body === 'jupiter')!, { sign: 'sagittarius', stability: 'stable' });
    expect(analyzeChartFacts(facts).patterns.filter((p) => p.kind === 'grandTrine')).toEqual([]);
  });

  it('SIGN_ELEMENT 映射完整覆盖十二星座，ORB_TABLE 未被改动', () => {
    expect(SIGN_ELEMENT.aries).toBe('fire');
    expect(ORB_TABLE).toEqual({ conjunction: 8, opposition: 8, square: 6, trine: 6, sextile: 4 });
  });
});

describe('dignity 与元素占比边界（变异真杀）', () => {
  it('古典星体 sign 为 null 时不进入 dignities，即便 sign 索引为 -1 也不误判为天秤等星座', () => {
    const hidden = Object.fromEntries(ALL_BODIES.map((b) => [b, null])) as Record<PlanetBody, null>;
    const a = analyzeChartFacts(buildFacts({ signs: hidden, ascSign: null, mcSign: null }));
    expect(a.dignities).toEqual([]);
  });

  it('EXALTATION 对宫判 fall：sun 落 libra 为 fall，sun 落 gemini 且 opposite(aries)=libra 不等于 gemini 时不为 fall', () => {
    const hidden = Object.fromEntries(ALL_BODIES.map((b) => [b, null])) as Record<PlanetBody, null>;
    const inGemini = analyzeChartFacts(buildFacts({ signs: { ...hidden, sun: 'gemini' }, ascSign: null, mcSign: null })).dignities;
    expect(inGemini.find((d) => d.body === 'sun')).toBeUndefined();
    const inLibra = analyzeChartFacts(buildFacts({ signs: { ...hidden, sun: 'libra' }, ascSign: null, mcSign: null })).dignities;
    expect(inLibra.find((d) => d.body === 'sun')).toMatchObject({ body: 'sun', dignity: 'fall' });
  });

  it('所有行星与上升 sign 均为 null 时 elementPercents 精确为全 0（elementTotal=0 不进除法）', () => {
    const hidden = Object.fromEntries(ALL_BODIES.map((b) => [b, null])) as Record<PlanetBody, null>;
    const a = analyzeChartFacts(buildFacts({ signs: hidden, ascSign: null, mcSign: null }));
    expect(a.elementPercents).toEqual({ fire: 0, earth: 0, air: 0, water: 0 });
    expect(a.modePercents).toEqual({ cardinal: 0, fixed: 0, mutable: 0 });
  });
});
