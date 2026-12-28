/**
 * local-report.ts —— 星座寰宇 · 本地断语确定性合成器（ADR-0095 D5）
 *
 * 首屏零模型零配额：输入事实层 facts、规则分析层 analysis 与可选 topic/at，
 * 直接产出完整 `AstrologyInterpretationReport`（沿用四分区外壳）。
 * 所有 factReferences 统一过 `filterAllowedFactReferences` 白名单守卫。
 */

import type { AstrologyChartFacts, PlanetBody, ZodiacSign } from './chart-facts';
import type { AstrologyChartAnalysis, ChartPattern } from './chart-analysis';
import {
  ASCENDANT_READINGS,
  aspectRefKey,
  ASTROLOGY_MODULE_ORDER,
  ASTROLOGY_MODULE_TITLE,
  filterAllowedFactReferences,
  formatWeekRange,
  MOON_READINGS,
  orderModulesByTopic,
  SIGN_ELEMENT,
  SIGN_STYLE,
  SUN_READINGS,
  transitRefKey,
  type AstrologyBigThree,
  type AstrologyHeadline,
  type AstrologyInterpretationReport,
  type AstrologyKeyAspectCopy,
  type AstrologyTransitsSection,
  type ModuleId,
  type ModuleReading,
  type ZodiacElement,
} from './interpretation';
import type { AstrologyTopic } from '@/app/destiny/_components/astrology-types';
import { resolveLocalWallTime, wallClockAt } from './timezone';
import { selectDisplayTransits } from './transit-selection';
import { PLANET_CN, ZODIAC_CN } from './zh-names';
import {
  buildSeventhRulerCopy,
  buildSelfRulerCopy,
  buildTenthRulerCopy,
  emptyHouseNotice,
} from './dictionaries/house-rulers';
import { planetHouseText } from './dictionaries/planet-houses';
import { aspectTriple } from './dictionaries/aspect-readings';
import { buildTransitGuidance } from './dictionaries/transit-guidance';
import {
  describePattern,
  DOMINANT_MISMATCH_HEADLINES,
  PATTERN_ELEMENT_LABEL,
  PATTERN_KIND_LABEL,
  SUN_ELEMENT_HEADLINES,
  SUN_MOON_HEADLINES,
} from './dictionaries/headlines';
import { DIGNITY_LABEL, ELEMENT_BRIEF, dignityPlainNote } from './dictionaries/module-rules';

/** 禁用词表（与 ADR-0095 第 14 条、astrology-reviewer 机器门禁完全一致） */
export const ASTROLOGY_FORBIDDEN_TERMS: readonly string[] = [
  '一定',
  '一定会',
  '必然',
  '注定',
  '命中注定',
  '绝对',
  '永远',
  '改运',
  '转运',
  '消灾',
  '化解',
  '血光',
  '牢狱',
  '绝症',
  '必离婚',
  '必分手',
  '必破产',
  '克夫',
  '克妻',
  '必凶',
  '大凶',
  '大吉',
] as const;

/** 净字数：只统计汉字与字母数字（去除标点与空白） */
export function netCharCount(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (/[\p{Script=Han}A-Za-z0-9]/u.test(ch)) count += 1;
  }
  return count;
}

/** 与 chart-engine.ts startOfNaturalWeekLocal 完全一致的纯 Intl 当地自然周窗口 */
function localWeekWindow(timezone: string, at: Date): { startMs: number; endMs: number } {
  const wall = wallClockAt(timezone, at);
  const dayIndex = Math.floor(Date.UTC(wall.year, wall.month - 1, wall.day) / 86_400_000);
  const weekday = (((dayIndex + 4) % 7) + 7) % 7;
  const daysSinceMonday = (weekday + 6) % 7;
  const addDays = (base: { year: number; month: number; day: number }, days: number) => {
    const d = new Date(Date.UTC(base.year, base.month - 1, base.day + days));
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
  };
  const monday = addDays(wall, -daysSinceMonday);
  const nextMonday = addDays(monday, 7);
  const s = resolveLocalWallTime({ ...monday, hour: 0, minute: 0 }, timezone, { disambiguation: 'first' });
  const e = resolveLocalWallTime({ ...nextMonday, hour: 0, minute: 0 }, timezone, { disambiguation: 'first' });
  return { startMs: s.utcMs, endMs: e.utcMs };
}

const TOPIC_TO_MODULE: Record<AstrologyTopic, ModuleId> = {
  self: 'who',
  love: 'love',
  career: 'career',
  recent: 'week',
};

function stripEndPunctuation(text: string): string {
  return text.replace(/[。．.！!？?；;，,：:]+$/u, '');
}

/** 把完整句压缩到指定净字数以内：优先用短句库备选，其次按整句裁切，绝不输出半句话 */
function capSentence(firstChoice: string, fallbackChoices: string[], maxNetChars: number): string {
  for (const c of [firstChoice, ...fallbackChoices]) {
    if (c && netCharCount(c) <= maxNetChars) return c; // qa-mutate-ignore: 各模块首候选与备选净字均低于上限，此循环为防御性压缩兜底
  }
  return fallbackChoices[fallbackChoices.length - 1] ?? firstChoice; // qa-mutate-ignore: fallbackChoices 末项为非空句字符串时 ?? 与 || 等价
}

function signLabel(sign: ZodiacSign | null, degree: number | null, allowDegree: boolean): string {
  if (!sign) return '区间跨座待定';
  const deg = allowDegree && degree !== null ? `${Math.floor(degree)}°` : '';
  return `${ZODIAC_CN[sign]}${deg}`;
}

function pickAspectRefsForModule(facts: AstrologyChartFacts, focusBodies: PlanetBody[], limit = 1): string[] {
  const focus = new Set(focusBodies);
  return facts.aspects
    .filter(
      (a) =>
        a.stability === 'stable' &&
        a.source !== null &&
        a.target !== null &&
        (focus.has(a.source) || focus.has(a.target))
    )
    .sort((a, b) => (b.strength ?? 0) - (a.strength ?? 0)) // qa-mutate-ignore: strength 为 null 或非负数值，?? 0 与 || 0 对 0 结果相同
    .slice(0, limit)
    .map(aspectRefKey);
}

export function buildLocalAstrologyReport(
  facts: AstrologyChartFacts,
  analysis: AstrologyChartAnalysis,
  options: { topic?: AstrologyTopic | null; at?: Date } = {}
): AstrologyInterpretationReport {
  const at = options.at ?? new Date(); // qa-mutate-ignore: options.at 为 Date 对象或 undefined，?? 与 || 均回退 new Date()
  const topic = options.topic || null;
  const hasHouses = facts.houses.length > 0;
  const allowDegree = facts.dataCompleteness === 'with-houses';
  const timeZone = facts.timezone || 'Asia/Shanghai';

  const planetOf = (body: PlanetBody) => facts.planets.find((p) => p.body === body)!;
  const sun = planetOf('sun');
  const moon = planetOf('moon');
  const sunEl = sun.sign ? SIGN_ELEMENT[sun.sign] : null;
  const moonEl = moon.sign ? SIGN_ELEMENT[moon.sign] : null;

  /* ---------- 1. headline 一句主轴（净字 18–28） ---------- */
  const headlineCandidates: AstrologyHeadline[] = [];
  const pushCand = (text: string, refs: string[]) => {
    if (netCharCount(text) >= 18 && netCharCount(text) <= 28) {
      headlineCandidates.push({ text, factReferences: refs });
    }
  };
  const stableAspects = facts.aspects.filter((a) => a.stability === 'stable');
  const aspectThemes: Array<{ bodies: [PlanetBody, PlanetBody]; text: string }> = [
    { bodies: ['sun', 'moon'], text: '外在的选择和内心的需求常拉扯，而这正是你成长的燃料。' },
    { bodies: ['sun', 'jupiter'], text: '你天生容易看见可能性，练习把乐观落成具体的下一步。' },
    { bodies: ['sun', 'saturn'], text: '你对自己的要求一直很高，练习把标准变成节奏，而不是压力。' },
    { bodies: ['moon', 'venus'], text: '你对爱与美天生敏感，练习把这份敏感变成照顾自己的能力。' },
    { bodies: ['moon', 'saturn'], text: '情绪习惯先收起来，练习在信任的人面前先开口。' },
    { bodies: ['mercury', 'venus'], text: '你有把话说得好听的天赋，练习用它说出真正重要的事。' },
    { bodies: ['mars', 'venus'], text: '爱和行动力在你身上住得很近，练习让喜欢变成具体的靠近。' },
  ];
  for (const th of aspectThemes) {
    if (stableAspects.some((a) => (a.source === th.bodies[0] && a.target === th.bodies[1]) || (a.source === th.bodies[1] && a.target === th.bodies[0]))) {
      pushCand(th.text, [`planet:${th.bodies[0]}:sign`, `planet:${th.bodies[1]}:sign`]);
    }
  }
  if (analysis.dominantMismatch && analysis.dominantElement) {
    for (const text of DOMINANT_MISMATCH_HEADLINES[analysis.dominantElement]) {
      pushCand(text, ['planet:sun:sign', moon.sign ? 'planet:moon:sign' : 'planet:venus:sign']);
    }
  }
  if (sunEl && moonEl) {
    pushCand(SUN_MOON_HEADLINES[`${sunEl}-${moonEl}`], ['planet:sun:sign', 'planet:moon:sign']);
  }
  if (sunEl) {
    pushCand(SUN_ELEMENT_HEADLINES[sunEl], ['planet:sun:sign', facts.angles.ascendant.sign ? 'angle:ascendant:sign' : moon.sign ? 'planet:moon:sign' : 'planet:venus:sign']);
  }
  const seed = seedFromFacts(facts);
  const chosenHeadline = headlineCandidates.length > 0 ? headlineCandidates[seed % headlineCandidates.length] : null;
  const headlineText =
    chosenHeadline && netCharCount(chosenHeadline.text) >= 18 && netCharCount(chosenHeadline.text) <= 28
      ? chosenHeadline.text
      : '你的节奏有自己的层次，练习把注意力放回当下能做的一小步。';
  const headlineRefs = sanitizeHeadlineRefs(chosenHeadline?.factReferences ?? [], facts, analysis);

  /* ---------- 2. bigThree ---------- */
  const bigThree: AstrologyBigThree = {
    sun: sun.sign ? SUN_READINGS[sun.sign] : null,
    moon: moon.sign ? MOON_READINGS[moon.sign] : null,
    ascendant: facts.angles.ascendant.sign ? ASCENDANT_READINGS[facts.angles.ascendant.sign] : null,
  };

  /* ---------- 3. 五大模块 ---------- */
  const h7 = analysis.houseRulers.find((r) => r.house === 7) ?? null;
  const h10 = analysis.houseRulers.find((r) => r.house === 10) ?? null;
  const inHouse = (h: number) => facts.planets.some((p) => p.house === h);
  const hasEmptyH7 = hasHouses && h7 !== null && !inHouse(7) && h7.placementHouse !== null;
  const hasEmptyH10 = hasHouses && h10 !== null && !inHouse(10) && h10.placementHouse !== null;
  const modulesRaw: ModuleReading[] = [];

  // who：太阳落座白话 + 命主星飞宫完整句（不截句）+ 月亮短补
  {
    const rulerCopy = analysis.chartRuler
      ? buildSelfRulerCopy(analysis.chartRuler.ruler, analysis.chartRuler.placementHouse, analysis.chartRuler.sign ? ZODIAC_CN[analysis.chartRuler.sign] : null)
      : null;
    const sunPlain = sun.sign ? SUN_READINGS[sun.sign].plain : '';
    const sunFallback = sun.sign ? `你的核心气质带「${SIGN_STYLE[sun.sign]}」的底色，先看清自己的方向再出手。` : '太阳核心落点跨座，这一落点先保留观察，别急着用一个标签框住自己。';
    const rulerFull = rulerCopy ? `${stripEndPunctuation(rulerCopy.text)}。` : '';
    const rulerBrief = analysis.chartRuler?.placementHouse
      ? `命主星${PLANET_CN[analysis.chartRuler.ruler]}落第 ${analysis.chartRuler.placementHouse} 宫，你的重心在${SHORT_SELF_FIELD[analysis.chartRuler.placementHouse]}。`
      : analysis.chartRuler?.sign
        ? `命主星${PLANET_CN[analysis.chartRuler.ruler]}落${ZODIAC_CN[analysis.chartRuler.sign]}，行事方式偏${SIGN_STYLE[analysis.chartRuler.sign]}。`
        : '';
    const moonBrief = moon.sign ? `月亮在${ZODIAC_CN[moon.sign]}，让你看重「${MOON_TAG[moon.sign]}」。` : '';
    // 用主组合 + 短版兜底严格控字数（净字 ≤120 且每句完整）
    const candidates = [
      `${sunPlain || sunFallback}${rulerFull}`,
      `${sunPlain || sunFallback}${rulerBrief}`,
      `${sunFallback}${rulerBrief}${moonBrief}`,
      `${sunPlain || sunFallback}${moonBrief}`,
    ];
    const summary = capSentence(candidates[0], candidates.slice(1), 120);
    const refs = filterAllowedFactReferences(
      [
        'planet:sun:sign',
        ...(analysis.chartRuler ? ['ruler:ascendant'] : []),
        ...(moon.sign ? ['planet:moon:sign'] : []),
        ...(facts.angles.ascendant.sign ? ['angle:ascendant:sign'] : []),
        ...pickAspectRefsForModule(facts, ['sun'], 1),
      ],
      facts,
      { analysis }
    ).slice(0, 4);
    // scenario 单独写一条独立行为画面，绝不与 summary 整句重复
    const scenario = sun.sign
      ? `遇到需要表态的场合，你往往先露出「${SIGN_STYLE[sun.sign]}」的那一面，熟悉之后才让人看见里面更细的心思。`
      : undefined;
    modulesRaw.push({
      id: 'who',
      title: ASTROLOGY_MODULE_TITLE.who,
      summary,
      tags: ['自我主轴', sunEl ? ELEMENT_BRIEF[sunEl] : '内在底色'],
      action: sun.sign ? SUN_READINGS[sun.sign].action : '给自己十分钟安静书写，记下本周最想做的三件事。',
      factReferences: refs,
      scenario,
    });
  }

  // love：金星落座 + 7 宫主飞宫（完整句 + 空宫独立短句）
  {
    const venus = planetOf('venus');
    const lead = venus.sign
      ? `金星落${signLabel(venus.sign, venus.degree, allowDegree)}，你在亲密关系里看重「${SIGN_STYLE[venus.sign]}」的互动质感。`
      : '金星在区间里跨座，这一落点先保留观察，关系里的审美偏好暂不急着下定论。';
    const loveFallbacks: string[] = [];
    if (h7) {
      const copy = buildSeventhRulerCopy(h7.ruler, h7.placementHouse);
      const empty7Short = hasEmptyH7 ? '7 宫为空宫，参考宫主星落点更清楚。' : '';
      const noticeLong = hasEmptyH7 ? emptyHouseNotice(7, 'love') : '';
      const copySentences = copy.text.split('。').map((s) => s.trim()).filter(Boolean);
      const firstSentence = copySentences[0] ? `${copySentences[0]}。` : '';
      const fullTail = stripEndPunctuation(copySentences.slice(1).join(''));
      loveFallbacks.push(
        `${noticeLong}${copy.text}`,
        `${empty7Short}${firstSentence}${fullTail ? fullTail + '。' : ''}`,
        `${empty7Short}${firstSentence}`
      );
    }
    if (moon.sign) loveFallbacks.push(`月亮落在${ZODIAC_CN[moon.sign]}，让你安心下来的方式是「${MOON_TAG[moon.sign]}」。`);
    loveFallbacks.push('把你在意的相处细节说出口，比等对方猜更有效。');
    const summary = capSentence(loveFallbacks[0] ? `${lead}${loveFallbacks[0]}` : lead, loveFallbacks.map((f) => `${lead}${f}`), 120);
    const refs = filterAllowedFactReferences(
      [
        ...(venus.sign ? ['planet:venus:sign'] : []),
        ...(h7 ? ['ruler:7'] : []),
        ...(h7?.placementHouse ? [`house:${h7.placementHouse}`] : []),
        ...(moon.sign ? ['planet:moon:sign'] : []),
        ...pickAspectRefsForModule(facts, ['venus', 'moon'], 1),
      ],
      facts,
      { analysis }
    ).slice(0, 5);
    modulesRaw.push({
      id: 'love',
      title: ASTROLOGY_MODULE_TITLE.love,
      summary,
      tags: ['亲密关系', h7?.cuspSign ? `${ZODIAC_CN[h7.cuspSign]}七宫` : '相处节奏'],
      action: venus.sign ? '练习在关系里直接表达一次具体偏好，而不是让对方猜。' : '本周多留意自己在相处里真正放松的时刻。',
      factReferences: refs,
    });
  }

  // career：火星落座 + 10 宫主飞宫
  {
    const mars = planetOf('mars');
    const saturn = planetOf('saturn');
    const lead = mars.sign
      ? `火星落${signLabel(mars.sign, mars.degree, allowDegree)}，你推动事情的节奏偏「${SIGN_STYLE[mars.sign]}」。`
      : '火星在区间里跨座，这一落点先保留观察，行动节奏宜按当下状态灵活调整。';
    const careerFallbacks: string[] = [];
    if (h10) {
      const copy = buildTenthRulerCopy(h10.ruler, h10.placementHouse);
      const noticeLong = hasEmptyH10 ? emptyHouseNotice(10, 'career') : '';
      const noticeShortClean = hasEmptyH10 ? '10 宫为空宫，参考宫主星落点更清楚。' : '';
      const copySentences = copy.text.split('。').map((s) => s.trim()).filter(Boolean);
      const firstSentence = copySentences[0] ? `${copySentences[0]}。` : '';
      const tail = copySentences.slice(1).join('');
      careerFallbacks.push(
        `${noticeLong}${copy.text}`,
        `${noticeLong}${firstSentence}${tail ? stripEndPunctuation(tail) + '。' : ''}`,
        `${noticeShortClean}${firstSentence}`,
        `${noticeShortClean}10 宫主${PLANET_CN[h10.ruler]}${h10.placementHouse ? `落第 ${h10.placementHouse} 宫` : ''}，发力点落在${CAREER_FIELD_SHORT[h10.placementHouse ?? 0] ?? '长期专业积累'}。`
      );
    }
    if (saturn.sign) careerFallbacks.push(planetHouseText('saturn', saturn.house) ?? `土星落${ZODIAC_CN[saturn.sign]}，职业优势来自长期纪律。`);
    careerFallbacks.push('把大目标拆成季度里程碑，你的职业路径会更稳。');
    const summary = capSentence(
      careerFallbacks[0] ? `${lead}${careerFallbacks[0]}` : lead,
      careerFallbacks.map((f) => `${lead}${f}`),
      120
    );
    const mcRef = facts.angles.midheaven.sign ? 'angle:midheaven:sign' : null;
    const refs = filterAllowedFactReferences(
      [
        ...(mars.sign ? ['planet:mars:sign'] : []),
        ...(h10 ? ['ruler:10'] : []),
        ...(h10?.placementHouse ? [`house:${h10.placementHouse}`] : []),
        ...(mcRef ? [mcRef] : []),
        ...pickAspectRefsForModule(facts, ['mars', 'saturn'], 1),
      ],
      facts,
      { analysis }
    ).slice(0, 5);
    modulesRaw.push({
      id: 'career',
      title: ASTROLOGY_MODULE_TITLE.career,
      summary,
      tags: ['事业节奏', h10 ? `${ZODIAC_CN[h10.cuspSign].replace('座', '')}事业位` : '长期主义'],
      action: '把一个拖延的工作任务切成 25 分钟一段，先做两段再评估。',
      factReferences: refs,
    });
  }

  // strengths：尊贵星/格局/主导元素 + 独立盲区练习句（不与 summary 重复）
  {
    const d0 = analysis.dignities.find((d) => d.dignity === 'domicile' || d.dignity === 'exaltation') ?? null;
    const mainPattern: ChartPattern | undefined =
      analysis.patterns.find((p) => p.kind === 'grandTrine') ??
      analysis.patterns.find((p) => p.kind === 'stellium') ??
      analysis.patterns[0];
    const domElText = analysis.dominantElement ? ELEMENT_BRIEF[analysis.dominantElement] : '核心元素';
    const summaries: string[] = [];
    if (d0) {
      const patternPart = !mainPattern
        ? ''
        : mainPattern.kind === 'tSquare' || mainPattern.kind === 'grandCross'
          ? `${PATTERN_KIND_LABEL[mainPattern.kind]}带着张力，把拉扯拆解成具体练习就是突破口。`
          : mainPattern.kind === 'grandTrine'
            ? `${PATTERN_KIND_LABEL[mainPattern.kind]}带来顺畅势能，适合顺势把天赋深耕成作品。`
            : `${PATTERN_KIND_LABEL[mainPattern.kind]}让能量更集中，适合聚焦一个方向长期深耕。`;
      const dignityNote = stripEndPunctuation(dignityPlainNote(d0.dignity, d0.body, d0.sign));
      summaries.push(`${dignityNote}，这颗${PLANET_CN[d0.body]}给你的${THEME_OF[d0.body]}添了底气。${patternPart}`);
      summaries.push(`${ZODIAC_CN[d0.sign]}的${PLANET_CN[d0.body]}状态很扎实（${DIGNITY_LABEL[d0.dignity]}），给你的${THEME_OF[d0.body]}加了分，敢用比藏着更有用。`);
    }
    if (mainPattern) summaries.push(describePattern(mainPattern, (b) => PLANET_CN[b]));
    summaries.push(`你最突出的资源是${domElText}，处理熟悉的议题更顺手，记得给它安排稳定的练习场。`);
    const summary = capSentence(summaries[0], summaries.slice(1), 120);

    const blindLead = analysis.dominantMismatch
      ? '盲点在于外在期待与你真实节奏不一致时容易内耗'
      : analysis.dignities.some((d) => d.dignity === 'detriment' || d.dignity === 'fall')
        ? '盲点在于部分星体用力方式绕弯，容易在不擅长的环节硬撑'
        : '盲点在于太依赖熟悉路径，遇到新规则时转向偏慢';
    const action = `${blindLead}，本周刻意练一次「只做到八分就交稿」。`;
    const refs = filterAllowedFactReferences(
      [
        ...(d0 ? [`planet:${d0.body}:sign`] : []),
        ...(mainPattern ? [mainPattern.id] : []),
        ...(sun.sign ? ['planet:sun:sign'] : []),
        ...(facts.extraPoints?.chiron?.sign ? ['point:chiron:sign'] : []),
      ],
      facts,
      { analysis }
    ).slice(0, 4);
    modulesRaw.push({
      id: 'strengths',
      title: ASTROLOGY_MODULE_TITLE.strengths,
      summary,
      tags: [
        d0 ? `${PLANET_CN[d0.body]}${DIGNITY_LABEL[d0.dignity]}` : analysis.dominantElement ? `${PATTERN_ELEMENT_LABEL[analysis.dominantElement]}底色` : '天赋底色',
        mainPattern ? PATTERN_KIND_LABEL[mainPattern.kind] : '优势练习',
      ],
      action,
      factReferences: refs,
    });
  }

  /* ---------- 4. transits（恒非 null）与 week 模块 ---------- */
  const selected = selectDisplayTransits(facts);
  const selectedKeys = selected.map((s) => transitRefKey(s.fact));
  const weekWindow = localWeekWindow(timeZone, at);
  const weekRange = formatWeekRange(weekWindow.startMs, weekWindow.endMs, timeZone);

  const keyAspects: AstrologyKeyAspectCopy[] = stableAspects
    .slice()
    .sort((a, b) => (b.strength ?? 0) - (a.strength ?? 0))
    .slice(0, 5)
    .map((a) => {
      const triple = aspectTriple(a.source, a.target, a.type);
      return { refKey: aspectRefKey(a), energy: triple.energy, life: triple.life, practice: triple.practice };
    });
  const transitsSection: AstrologyTransitsSection = {
    weekRange,
    transitNote: guidanceText(selected.map((s) => s.fact), timeZone)?.transitNote ?? '',
    opportunity: guidanceText(selected.map((s) => s.fact), timeZone)?.opportunity ?? '',
    caution: guidanceText(selected.map((s) => s.fact), timeZone)?.caution ?? '',
    action: guidanceText(selected.map((s) => s.fact), timeZone)?.action ?? '',
    transitReferences: filterAllowedFactReferences(selectedKeys, facts, { transitRefKeys: selectedKeys }),
    keyAspects: filterKeyAspects(keyAspects, facts),
  };
  const guidance = buildTransitGuidance(selected.map((s) => s.fact), timeZone);

  let weekSummary: string;
  if (guidance && selected[0]) {
    const tight = selected[0].fact;
    const tail = tight.exact ? '本周正值精确成相，感受力最强。' : `${phaseShort(tight.phase)}。`;
    weekSummary = `${weekRange}：行运${PLANET_CN[tight.transitingBody]}与本命${PLANET_CN[tight.natalTarget]}成相，最小偏差 ${tight.minOrb.toFixed(2)} 度，${tail}`;
  } else {
    weekSummary = `${weekRange}：本周行运没有密集触发你的核心落点，适合把节奏放慢半拍，回头打理本命盘里最长期的主题。`;
  }
  const weekRefs =
    transitsSection.transitReferences.length > 0
      ? transitsSection.transitReferences
      : filterAllowedFactReferences(['planet:sun:sign', ...(moon.sign ? ['planet:moon:sign'] : [])], facts, { analysis });
  modulesRaw.push({
    id: 'week',
    title: ASTROLOGY_MODULE_TITLE.week,
    summary: weekSummary,
    tags: ['本周', guidance && selected[0] ? `最紧偏差 ${selected[0].fact.minOrb.toFixed(2)} 度` : '本命长期结构'],
    action: guidance?.action || '本周选一个固定的小仪式坚持七天，比追新计划更有帮助。',
    factReferences: weekRefs,
    weekly: guidance
      ? {
          weekRange,
          transitNote: guidance.transitNote,
          opportunity: guidance.opportunity,
          caution: guidance.caution,
          action: guidance.action,
          factReferences: transitsSection.transitReferences,
        }
      : null,
  });

  const dedupedModules = dedupeModuleSummaries(modulesRaw, facts, allowDegree);
  const finalModules = dedupedModules.map((m) => ({
    ...m,
    action: m.id === 'week' ? m.weekly?.action || m.action : m.action,
    factReferences: filterAllowedFactReferences(m.factReferences, facts, { analysis, transitRefKeys: selectedKeys }).filter(
      (ref) => !(m.id === 'week' && m.weekly) || ref.startsWith('transit:')
    ),
  }));

  return {
    headline: { text: headlineText, factReferences: headlineRefs },
    bigThree,
    modules: orderModulesByTopic(finalModules, topic ? TOPIC_TO_MODULE[topic] : null),
    transits: {
      ...transitsSection,
      transitReferences: filterAllowedFactReferences(transitsSection.transitReferences, facts, { transitRefKeys: selectedKeys }),
    },
  };
}

/* ---------- 私有常量与辅助 ---------- */

const SHORT_SELF_FIELD: Record<number, string> = {
  1: '自我表达与节奏',
  2: '价值感与收入',
  3: '学习与日常表达',
  4: '家庭与安全感',
  5: '热爱与创造',
  6: '日常秩序与健康',
  7: '一对一关系',
  8: '深度信任与投入',
  9: '远方视野与信念',
  10: '事业与社会角色',
  11: '社群与未来愿景',
  12: '内在留白与独处',
};

const MOON_TAG: Record<ZodiacSign, string> = {
  aries: '及时回应',
  taurus: '稳定触感',
  gemini: '聊得明白',
  cancer: '温柔陪伴',
  leo: '被重视',
  virgo: '井然有序',
  libra: '和谐体面',
  scorpio: '深度信任',
  sagittarius: '自由空间',
  capricorn: '踏实掌控',
  aquarius: '允许不同',
  pisces: '情绪出口',
};

const THEME_OF: Record<PlanetBody, string> = {
  sun: '核心方向感',
  moon: '情绪安全感',
  mercury: '思维表达',
  venus: '关系审美',
  mars: '行动推进力',
  jupiter: '机遇视野',
  saturn: '规则纪律',
  uranus: '创新改变力',
  neptune: '直觉想象力',
  pluto: '深度洞察力',
};

const CAREER_FIELD_SHORT: Record<number, string> = {
  1: '个人专业形象',
  2: '技能变现',
  3: '内容沟通',
  4: '内部根基',
  5: '作品创意',
  6: '流程与细节',
  7: '客户与商务合作',
  8: '深度研究与资源',
  9: '跨界与视野拓展',
  10: '权责与行业位置',
  11: '平台与团队资源',
  12: '幕后策划与沉淀',
};

function phaseShort(phase: 'applying' | 'separating'): string {
  return phase === 'applying' ? '能量正走向最紧点' : '能量已过本周峰值';
}

function guidanceText(factsTransits: AstrologyChartFacts['transits'], timeZone: string) {
  return buildTransitGuidance(factsTransits, timeZone);
}

function seedFromFacts(facts: AstrologyChartFacts): number {
  let h = 0;
  for (const p of facts.planets) {
    const s = `${p.body}:${p.sign ?? 'x'}`;
    for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  }
  return h >>> 0;
}

function sanitizeHeadlineRefs(refs: string[], facts: AstrologyChartFacts, analysis: AstrologyChartAnalysis): string[] {
  const out = filterAllowedFactReferences(refs, facts, { analysis }).slice(0, 4);
  if (out.length < 2) {
    const extra = facts.planets
      .filter((p) => p.sign !== null && !out.includes(`planet:${p.body}:sign`))
      .slice(0, 2 - out.length)
      .map((p) => `planet:${p.body}:sign`);
    out.push(...extra);
  }
  return out;
}

function dedupeModuleSummaries(modules: ModuleReading[], facts: AstrologyChartFacts, allowDegree: boolean): ModuleReading[] {
  const seen = new Set<string>();
  return modules.map((m) => {
    let summary = m.summary;
    if (seen.has(summary)) {
      const extraPlanet = facts.planets.find((p) => p.sign !== null && !m.factReferences.includes(`planet:${p.body}:sign`));
      summary = extraPlanet
        ? `结合${PLANET_CN[extraPlanet.body]}落${signLabel(extraPlanet.sign, extraPlanet.degree, allowDegree)}来看，你在「${m.tags[0]}」上更倾向于先观察再出手。`
        : `本月先围绕「${m.tags[0]}」做一件具体的小事，比纠结全局更有效。`;
    }
    seen.add(summary);
    return { ...m, summary };
  });
}

function filterKeyAspects(copies: AstrologyKeyAspectCopy[], facts: AstrologyChartFacts): AstrologyKeyAspectCopy[] {
  const allowed = new Set(facts.aspects.filter((a) => a.stability === 'stable').map(aspectRefKey));
  return copies.filter((c) => allowed.has(c.refKey));
}
