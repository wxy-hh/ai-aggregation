/**
 * astrology-prompt.ts —— 星语问答 · 事实层负载（ADR-0095 第 17、22 条）
 *
 * 首屏模型 prompt（buildAstrologySystemPrompt / buildAstrologyUserPrompt）与黄金样例注入已物理删除；
 * 本文件只保留并扩展供星语问答追问使用的 buildAstrologyPromptPayload：
 * - 降级忠实：无宫位档不给上升/天顶/十二宫/宫主飞宫落宫；sign 为 null 的行星不输出落座；不稳相位不进提示词；
 * - 高阶分析注入：元素/模式配比与缺失/dominantMismatch、古典尊贵四档+白话、命主星与宫主飞宫（含现代共主）、
 *   严格格局、凯龙/南北交 extraPoints（无宫位档不带落宫）、筛后前 8 条精确行运（minOrb/peakAt/phase 与当地区间）；
 * - 唯一引用键表 factReferenceKeys 经 buildFactReferenceKeys（含 analysis）生成，并显式剔除被降级隐藏的键。
 */

import type {
  AspectType,
  AstrologyChartFacts,
  PlanetBody,
  TimePrecision,
  ZodiacSign,
} from '@/lib/astrology/chart-facts';
import type { AstrologyChartAnalysis } from '@/lib/astrology/chart-analysis';
import { ASPECT_CN, PLANET_CN, ZODIAC_CN } from '@/lib/astrology/zh-names';
import { aspectRefKey, buildFactReferenceKeys } from '@/lib/astrology/interpretation';
import type { SelectedTransit } from '@/lib/astrology/transit-selection';
import { DIGNITY_LABEL, dignityPlainNote } from '@/lib/astrology/dictionaries/module-rules';
import { PATTERN_KIND_LABEL } from '@/lib/astrology/dictionaries/headlines';

const ELEMENT_CN: Record<'fire' | 'earth' | 'air' | 'water', string> = {
  fire: '火象',
  earth: '土象',
  air: '风象',
  water: '水象',
};

const MODE_CN: Record<'cardinal' | 'fixed' | 'mutable', string> = {
  cardinal: '基本模式',
  fixed: '固定模式',
  mutable: '变动模式',
};

const EXTRA_POINT_LABEL: Record<string, string> = {
  chiron: '凯龙',
  northNode: '北交点',
  southNode: '南交点',
};

/* ---------- 事实层负载类型 ---------- */

export interface PromptPlanetPlacement {
  body: PlanetBody;
  label: string;
  sign: ZodiacSign;
  signLabel: string;
  degree: number | null;
  house: number | null;
  retrograde: boolean;
}

export interface PromptAngle {
  point: 'ascendant' | 'midheaven';
  label: string;
  sign: ZodiacSign;
  signLabel: string;
  degree: number | null;
}

export interface PromptHouse {
  number: number;
  sign: ZodiacSign;
  signLabel: string;
}

export interface PromptAspect {
  refKey: string;
  label: string;
  type: AspectType;
  typeLabel: string;
  orb: number;
  strength: number;
}

export interface PromptTransit {
  refKey: string;
  label: string;
  theme: string;
  /** 当地区间中文起止日期 */
  window: string;
  /** 本周内最小偏差 minOrb（度） */
  minOrb: number;
  /** 精确峰值时刻 ISO */
  peakAt: string;
  /** applying（正在接近精确）/ separating（已经过峰） */
  phase: 'applying' | 'separating';
  exact: boolean;
  /** 兼容旧消费字段：最小偏差 */
  orb: number;
}

export interface PromptRulerItem {
  house: number;
  label: string;
  cuspSignLabel: string;
  ruler: PlanetBody;
  rulerLabel: string;
  signLabel: string | null;
  placementHouse: number | null;
  modernCoRulerLabel: string | null;
}

export interface AstrologyPromptPayload {
  timePrecision: TimePrecision;
  dataCompleteness: AstrologyChartFacts['dataCompleteness'];
  houseSystemLabel: string;
  hiddenFacts: string[];
  planets: PromptPlanetPlacement[];
  angles: PromptAngle[];
  houses: PromptHouse[];
  aspects: PromptAspect[];
  transits: PromptTransit[];
  transitsWindowText: string | null;
  elements: {
    percentages: Record<'fire' | 'earth' | 'air' | 'water', number>;
    modePercentages: Record<'cardinal' | 'fixed' | 'mutable', number>;
    dominantElementLabel: string | null;
    dominantModeLabel: string | null;
    missingElements: string[];
    dominantMismatch: boolean;
  } | null;
  dignities: Array<{ label: string; dignityLabel: string; signLabel: string; note: string }>;
  chartRuler: PromptRulerItem | null;
  houseRulers: PromptRulerItem[];
  patterns: Array<{ id: string; label: string; membersLabel: string; elementLabel?: string; modeLabel?: string }>;
  extraPoints: Array<{ id: string; label: string; signLabel: string; house: number | null; retrograde: boolean }>;
  /** 唯一允许被引用的事实键 → 中文释义 */
  factReferenceKeys: Record<string, string>;
}

/** 进入提示词的相位条数上限（按强度降序） */
export const MAX_PROMPT_ASPECTS = 12;

function rulerItemLabel(house: number): string {
  if (house === 1) return '命主星（1 宫主）';
  return `第 ${house} 宫宫主`;
}

function toPromptRuler(item: AstrologyChartAnalysis['houseRulers'][number]): PromptRulerItem {
  return {
    house: item.house,
    label: rulerItemLabel(item.house),
    cuspSignLabel: ZODIAC_CN[item.cuspSign],
    ruler: item.ruler,
    rulerLabel: PLANET_CN[item.ruler],
    signLabel: item.sign ? ZODIAC_CN[item.sign] : null,
    placementHouse: item.placementHouse,
    modernCoRulerLabel: item.modernCoRuler ? PLANET_CN[item.modernCoRuler] : null,
  };
}

/** 事实键 → 中文释义 */
function describeFactReference(
  ref: string,
  facts: AstrologyChartFacts,
  transitByKey: Map<string, SelectedTransit>,
  analysis?: AstrologyChartAnalysis | null
): string {
  const parts = ref.split(':');
  if (parts[0] === 'planet') {
    const body = parts[1] as PlanetBody;
    if (parts[2] === 'retrograde') return `${PLANET_CN[body]}逆行`;
    const placement = facts.planets.find((p) => p.body === body);
    return placement?.sign ? `${PLANET_CN[body]}落${ZODIAC_CN[placement.sign]}` : PLANET_CN[body];
  }
  if (parts[0] === 'angle') {
    const isAsc = parts[1] === 'ascendant';
    const sign = isAsc ? facts.angles.ascendant.sign : facts.angles.midheaven.sign;
    return `${isAsc ? '上升' : '天顶'}${sign ? `落${ZODIAC_CN[sign]}` : ''}`;
  }
  if (parts[0] === 'house') {
    const house = facts.houses.find((h) => h.number === Number(parts[1]));
    return house ? `第 ${house.number} 宫（宫头${ZODIAC_CN[house.sign]}）` : `第 ${parts[1]} 宫`;
  }
  if (parts[0] === 'aspect') {
    const [, source, type, target] = parts;
    return `${PLANET_CN[source as PlanetBody]} ${ASPECT_CN[type as AspectType]} ${PLANET_CN[target as PlanetBody]}`;
  }
  if (parts[0] === 'transit') {
    const selected = transitByKey.get(ref);
    const [, transiting, type, target] = parts;
    const base = `行运${PLANET_CN[transiting as PlanetBody]} ${ASPECT_CN[type as AspectType]} 本命${PLANET_CN[target as PlanetBody]}`;
    return selected ? `${base}（本周最小偏差 ${selected.orb.toFixed(2)}°）` : base;
  }
  if (parts[0] === 'point') {
    const label = EXTRA_POINT_LABEL[parts[1]] || parts[1];
    const pt = facts.extraPoints?.[parts[1] as 'chiron' | 'northNode' | 'southNode'];
    return pt?.sign ? `${label}落${ZODIAC_CN[pt.sign]}` : label;
  }
  if (parts[0] === 'ruler') {
    const item =
      parts[1] === 'ascendant'
        ? analysis?.chartRuler
        : analysis?.houseRulers.find((h) => h.house === Number(parts[1]));
    if (!item) return ref;
    return `${rulerItemLabel(item.house)}${PLANET_CN[item.ruler]}${item.sign ? `落${ZODIAC_CN[item.sign]}` : ''}${item.placementHouse ? `在第 ${item.placementHouse} 宫` : ''}`;
  }
  if (parts[0] === 'pattern') {
    const p = analysis?.patterns.find((pat) => pat.id === ref);
    return p ? `${PATTERN_KIND_LABEL[p.kind]}（${p.members.map((m) => PLANET_CN[m]).join('、')}）` : ref;
  }
  return ref;
}

/** 降级档禁止提及的清单（诚实性口径：不猜测、不补算、不暗示） */
function buildHiddenFacts(facts: AstrologyChartFacts, timePrecision: TimePrecision): string[] {
  const hidden: string[] = [];
  if (facts.dataCompleteness === 'without-houses') {
    hidden.push(
      timePrecision === 'unknown'
        ? '出生时间未知：上升星座、天顶、十二宫宫位、宫主飞宫结论及其衍生结论全部不可得、不可暗示'
        : '所选时段内上升、天顶与宫位不稳定：上升、天顶、宫位与宫主飞宫结论已隐藏，不可暗示'
    );
  }
  const unstable = facts.planets.filter((p) => p.stability === 'unstable' || p.sign === null).map((p) => PLANET_CN[p.body]);
  if (unstable.length > 0) hidden.push(`时段内跨星座或落座不可得、已隐藏的行星：${unstable.join('、')}`);
  const signOnly = facts.planets.filter((p) => p.stability === 'signOnly').map((p) => PLANET_CN[p.body]);
  if (signOnly.length > 0) hidden.push(`度数不稳定、只可讲星座不讲度数的行星：${signOnly.join('、')}`);
  if (facts.factStability.aspects.displayable === false) hidden.push('相位在时段内不稳定，已隐藏');
  if (facts.transits.length === 0) hidden.push('本周行运数据不可用：不得编造本周天象或行星位置');
  return hidden;
}

/** 是否允许把某个引用键交给模型（过滤无宫位档被隐藏的 house/ruler/angle 键） */
function isAllowedKeyForPayload(
  key: string,
  facts: AstrologyChartFacts,
  withHouses: boolean
): boolean {
  if (!withHouses && /^(house|ruler|angle):/.test(key)) return false;
  if (key.startsWith('planet:')) {
    const body = key.split(':')[1];
    const p = facts.planets.find((pl) => pl.body === body);
    if (!p || p.sign === null) return false;
  }
  if (key.startsWith('aspect:')) {
    const parts = key.split(':');
    // 只放行 planets 中仍然可见（sign !== null）的两端稳定相位
    const exists = facts.aspects.some(
      (a) =>
        a.stability === 'stable' &&
        aspectRefKey(a) === key &&
        facts.planets.find((p) => p.body === a.source)?.sign !== null &&
        facts.planets.find((p) => p.body === a.target)?.sign !== null
    );
    if (!exists || parts.length < 4) return false;
  }
  return true;
}

/** 事实层 + 分析层 → 追问提示词负载（唯一出口） */
export function buildAstrologyPromptPayload(
  facts: AstrologyChartFacts,
  options: {
    timePrecision: TimePrecision;
    selectedTransits: SelectedTransit[];
    analysis?: AstrologyChartAnalysis | null;
    transitsWindow?: { startMs: number; endMs: number } | null;
    timeZone?: string | null;
  }
): AstrologyPromptPayload {
  const withHouses = facts.dataCompleteness === 'with-houses';
  const analysis = options.analysis ?? null;
  const transitByKey = new Map(options.selectedTransits.map((s) => [s.refKey, s]));

  const planets: PromptPlanetPlacement[] = facts.planets
    .filter((p) => p.sign !== null)
    .map((p) => ({
      body: p.body,
      label: PLANET_CN[p.body],
      sign: p.sign!,
      signLabel: ZODIAC_CN[p.sign!],
      degree: p.stability === 'stable' ? p.degree : null,
      house: withHouses ? p.house : null,
      retrograde: p.retrograde === true,
    }));

  const angles: PromptAngle[] = [];
  const { ascendant, midheaven } = facts.angles;
  if (withHouses && ascendant.sign) {
    angles.push({
      point: 'ascendant',
      label: '上升',
      sign: ascendant.sign,
      signLabel: ZODIAC_CN[ascendant.sign],
      degree: ascendant.stability === 'stable' ? ascendant.degree : null,
    });
  }
  if (withHouses && midheaven.sign) {
    angles.push({
      point: 'midheaven',
      label: '天顶',
      sign: midheaven.sign,
      signLabel: ZODIAC_CN[midheaven.sign],
      degree: midheaven.stability === 'stable' ? midheaven.degree : null,
    });
  }

  const houses: PromptHouse[] = withHouses
    ? facts.houses.map((h) => ({ number: h.number, sign: h.sign, signLabel: ZODIAC_CN[h.sign] }))
    : [];

  const visibleBodies = new Set(planets.map((p) => p.body));
  const aspects: PromptAspect[] = facts.aspects
    .filter(
      (a) =>
        a.stability === 'stable' &&
        a.orb !== null &&
        a.strength !== null &&
        visibleBodies.has(a.source) &&
        visibleBodies.has(a.target)
    )
    .sort((a, b) => (b.strength ?? 0) - (a.strength ?? 0))
    .slice(0, MAX_PROMPT_ASPECTS)
    .map((a) => ({
      refKey: aspectRefKey(a),
      label: `${PLANET_CN[a.source]} ${ASPECT_CN[a.type]} ${PLANET_CN[a.target]}`,
      type: a.type,
      typeLabel: ASPECT_CN[a.type],
      orb: a.orb!,
      strength: a.strength!,
    }));

  const transits: PromptTransit[] = options.selectedTransits.slice(0, 8).map((selected) => {
    const t = selected.fact;
    return {
      refKey: selected.refKey,
      label: `${PLANET_CN[t.transitingBody]} ${ASPECT_CN[t.aspect]} 本命${PLANET_CN[t.natalTarget]}`,
      theme: t.theme,
      window: formatLocalRange(Date.parse(t.startsAt), Date.parse(t.endsAt), options.timeZone),
      minOrb: t.minOrb,
      peakAt: t.peakAt,
      phase: t.phase,
      exact: t.exact,
      orb: t.minOrb,
    };
  });

  const allowedKeys = buildFactReferenceKeys(facts, {
    transitRefKeys: options.selectedTransits.slice(0, 8).map((s) => s.refKey),
    analysis,
  }).filter((key) => isAllowedKeyForPayload(key, facts, withHouses));

  const factReferenceKeys: Record<string, string> = {};
  for (const key of allowedKeys) {
    factReferenceKeys[key] = describeFactReference(key, facts, transitByKey, analysis);
  }

  const dignities = analysis
    ? analysis.dignities.map((d) => ({
        label: PLANET_CN[d.body],
        dignityLabel: DIGNITY_LABEL[d.dignity],
        signLabel: ZODIAC_CN[d.sign],
        note: dignityPlainNote(d.dignity, d.body, d.sign),
      }))
    : [];

  const rawRulers = analysis && withHouses ? analysis.houseRulers.filter((h) => h.house === 7 || h.house === 10) : [];

  const extraPoints: AstrologyPromptPayload['extraPoints'] = [];
  if (facts.extraPoints) {
    for (const id of ['chiron', 'northNode', 'southNode'] as const) {
      const pt = facts.extraPoints[id];
      if (pt && pt.sign !== null) {
        extraPoints.push({
          id,
          label: EXTRA_POINT_LABEL[id],
          signLabel: ZODIAC_CN[pt.sign],
          house: withHouses ? pt.house : null,
          retrograde: pt.retrograde === true,
        });
      }
    }
  }

  return {
    timePrecision: options.timePrecision,
    dataCompleteness: facts.dataCompleteness,
    houseSystemLabel:
      facts.houseSystem === 'placidus' ? '普拉西德制' : facts.houseSystem === 'whole-sign' ? '整宫制' : '无宫位',
    hiddenFacts: buildHiddenFacts(facts, options.timePrecision),
    planets,
    angles,
    houses,
    aspects,
    transits,
    transitsWindowText:
      options.transitsWindow && transits.length > 0
        ? formatLocalRange(options.transitsWindow.startMs, options.transitsWindow.endMs, options.timeZone)
        : null,
    elements: analysis
      ? {
          percentages: {
            fire: Math.round(analysis.elementPercents.fire * 100),
            earth: Math.round(analysis.elementPercents.earth * 100),
            air: Math.round(analysis.elementPercents.air * 100),
            water: Math.round(analysis.elementPercents.water * 100),
          },
          modePercentages: {
            cardinal: Math.round(analysis.modePercents.cardinal * 100),
            fixed: Math.round(analysis.modePercents.fixed * 100),
            mutable: Math.round(analysis.modePercents.mutable * 100),
          },
          dominantElementLabel: analysis.dominantElement ? ELEMENT_CN[analysis.dominantElement] : null,
          dominantModeLabel: analysis.dominantMode ? MODE_CN[analysis.dominantMode] : null,
          missingElements: analysis.missingElements.map((e) => ELEMENT_CN[e]),
          dominantMismatch: analysis.dominantMismatch,
        }
      : null,
    dignities,
    chartRuler: analysis && withHouses && analysis.chartRuler ? toPromptRuler(analysis.chartRuler) : null,
    houseRulers: rawRulers.map(toPromptRuler),
    patterns: analysis
      ? analysis.patterns.map((p) => ({
          id: p.id,
          label: PATTERN_KIND_LABEL[p.kind],
          membersLabel: p.members.map((m) => PLANET_CN[m]).join('、'),
          ...(p.element ? { elementLabel: ELEMENT_CN[p.element] } : {}),
          ...(p.mode ? { modeLabel: MODE_CN[p.mode] } : {}),
        }))
      : [],
    extraPoints,
    factReferenceKeys,
  };
}

/** 把 UTC 毫秒区间格式化为「M 月 D 日 – M 月 D 日」当地中文区间（用 timeZone 或按 UTC 兜底） */
function formatLocalRange(startMs: number, endMs: number, timeZone?: string | null): string {
  const safeTz = timeZone && isValidTimeZone(timeZone) ? timeZone : 'UTC';
  const dayMonth = (ms: number): string => {
    const parts = new Intl.DateTimeFormat('zh-CN', { timeZone: safeTz, month: 'numeric', day: 'numeric' }).formatToParts(
      new Date(ms)
    );
    const m = parts.find((p) => p.type === 'month')?.value ?? '';
    const d = parts.find((p) => p.type === 'day')?.value ?? '';
    return `${Number(m)} 月 ${Number(d)} 日`;
  };
  return `${dayMonth(startMs)} – ${dayMonth(endMs - 24 * 60 * 60 * 1000)}`;
}

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
