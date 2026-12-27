import type { CompatibilityChartFacts, RelationType } from './types';

/**
 * 视角总分（本地确定性，ADR-0093）：
 * - 命盘底分 chartFacts.score：四视角共用（确定性 0–100 原始值）
 * - 视角适配分 = calibrateScore(底分 + 视角偏置 × 0.7)（视角偏置由日主异同、五行分布、地支呼应等结构信号推导，不含维度加权分）
 * - 六维仅作三档参考，不参与总分加减
 */

export type ScoreBand = 'high' | 'mid' | 'low';

/** 中心环文案：与双人主题默认标签对齐 */
export const RELATION_SCORE_LABEL: Record<RelationType, string> = {
  romance: '合拍指数',
  marriage: '经营稳度',
  friendship: '相处舒适度',
  partnership: '协作指数',
};

const BIAS_MIN = -22;
const BIAS_MAX = 22;
const BIAS_SPREAD_GAIN_UP = 1.8;

const ALL_RELATIONS: RelationType[] = ['romance', 'marriage', 'friendship', 'partnership'];

type ChartSignals = {
  sameDayMaster: boolean;
  elementComplement: number;
  elementSimilarity: number;
  branchOverlap: number;
  partnerHasHour: boolean;
  completeness: number;
};

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

/** 展示口径标定：把原始值单调映射到展示分布锚点（30–90） */
export function calibrateScore(raw: number): number {
  const value = Number.isFinite(raw) ? raw : 50;
  return Math.round(clamp(16.4 + value * 0.82, 30, 90));
}

function bandOf(score: number): ScoreBand {
  if (score >= 75) return 'high';
  if (score >= 55) return 'mid';
  return 'low';
}

function elementMap(
  elements: Array<{ key: string; value: number }>
): Record<string, number> {
  const map: Record<string, number> = {};
  for (const e of elements) {
    map[e.key] = Number(e.value) || 0;
  }
  return map;
}

/** 从 chartFacts 抽取可复现的结构信号（不依赖模型与喜用神） */
export function extractChartSignals(
  facts: Pick<
    CompatibilityChartFacts,
    'self' | 'partner' | 'completeness'
  >
): ChartSignals {
  const selfMap = elementMap(facts.self.elements);
  const partnerMap = elementMap(facts.partner.elements);
  const keys = Array.from(
    new Set([...Object.keys(selfMap), ...Object.keys(partnerMap)])
  );

  let complementAcc = 0;
  let simAcc = 0;
  let weightAcc = 0;
  for (const key of keys) {
    const a = selfMap[key] ?? 0;
    const b = partnerMap[key] ?? 0;
    const maxAb = Math.max(a, b, 1);
    const gap = Math.abs(a - b) / maxAb;
    complementAcc += gap;
    simAcc += 1 - gap;
    weightAcc += 1;
  }
  const n = Math.max(1, weightAcc);
  const elementComplement = clamp(complementAcc / n, 0, 1);
  const elementSimilarity = clamp(simAcc / n, 0, 1);

  const selfBranches = new Set(
    facts.self.pillars
      .filter((p) => p.label !== '时柱')
      .map((p) => p.branch)
      .filter(Boolean)
  );
  let branchOverlap = 0;
  for (const p of facts.partner.pillars) {
    if (p.label === '时柱' && !facts.partner.hasHourPillar) continue;
    if (p.branch && selfBranches.has(p.branch)) branchOverlap += 1;
  }

  const completenessScore = (c: CompatibilityChartFacts['completeness']['self']) => {
    if (c === 'full') return 1;
    if (c === 'partial-time' || c === 'partial-location') return 0.55;
    return 0.3;
  };
  const completeness =
    (completenessScore(facts.completeness.self) +
      completenessScore(facts.completeness.partner)) /
    2;

  return {
    sameDayMaster: facts.self.dayMaster === facts.partner.dayMaster,
    elementComplement,
    elementSimilarity,
    branchOverlap,
    partnerHasHour: Boolean(facts.partner.hasHourPillar),
    completeness,
  };
}

/** 关系结构偏置：同一对双方在恋爱/婚姻/朋友/合作上的结构适配差（区间 ±22） */
export function computeRelationBias(
  relationType: RelationType,
  signals: ChartSignals
): number {
  const {
    sameDayMaster,
    elementComplement,
    elementSimilarity,
    branchOverlap,
    partnerHasHour,
    completeness,
  } = signals;

  const overlapBoost =
    branchOverlap >= 3 ? 5 : branchOverlap >= 2 ? 3 : branchOverlap >= 1 ? 1.2 : -1.5;
  const completeBoost = (completeness - 0.6) * 8;

  let bias = 0;
  switch (relationType) {
    case 'romance':
      bias =
        (sameDayMaster ? -4 : 6) +
        elementComplement * 14 -
        5 +
        elementSimilarity * 2 +
        overlapBoost * 0.9 +
        (partnerHasHour ? 2 : -3.5) +
        completeBoost * 0.35;
      break;
    case 'marriage':
      bias =
        (sameDayMaster ? 5 : 0.5) +
        elementSimilarity * 13 -
        4 +
        elementComplement * 3.5 +
        overlapBoost * 1.4 +
        (partnerHasHour ? 5 : -6) +
        completeBoost * 1.2;
      break;
    case 'friendship':
      bias =
        (sameDayMaster ? 7 : 0.5) +
        elementSimilarity * 12 -
        3 +
        elementComplement * 1.5 +
        (branchOverlap >= 1 ? 2.5 : -0.5) +
        (partnerHasHour ? 0 : 2) +
        completeBoost * 0.15;
      break;
    case 'partnership':
      bias =
        (sameDayMaster ? -3 : 5.5) +
        elementComplement * 16 -
        5 +
        elementSimilarity * 1.5 +
        overlapBoost * 0.7 +
        (partnerHasHour ? 3.5 : -4) +
        completeBoost * 1;
      break;
    default:
      bias = 0;
  }

  return clamp(bias, BIAS_MIN, BIAS_MAX);
}

/** 放大四视角偏置的分差（只放大高于均值的偏置，保持视角排序不变） */
function amplifyRelationBias(rawBias: number, signals: ChartSignals): number {
  const all = ALL_RELATIONS.map((r) => computeRelationBias(r, signals));
  const mean = all.reduce((sum, v) => sum + v, 0) / all.length;
  const amplified =
    rawBias > mean ? mean + (rawBias - mean) * BIAS_SPREAD_GAIN_UP : rawBias; // qa-mutate-ignore: rawBias === mean 时放大结果恒等于 mean，比较符边界完全等价
  return clamp(amplified, BIAS_MIN, BIAS_MAX);
}

/** 按「当前关心」标签做稳定排序：命中的排前（按 focusTags 顺序），其余保持原顺序 */
export function orderByFocusTags<T extends { tag?: string }>(
  items: readonly T[],
  focusTags: readonly string[]
): T[] {
  if (!focusTags.length) return items.slice();
  const rankOf = (tag?: string) => {
    if (!tag) return Number.MAX_SAFE_INTEGER;
    const idx = focusTags.indexOf(tag);
    return idx === -1 ? Number.MAX_SAFE_INTEGER : idx;
  };
  return items
    .map((item, index) => ({ item, index, rank: rankOf(item.tag) }))
    .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.index - b.index))
    .map((entry) => entry.item);
}

export type RelationFeelScoreResult = {
  score: number;
  scoreBand: ScoreBand;
  /** 关系事实偏置（已钳制、已放大） */
  bias: number;
  /** 评分依据：与 score 同口径的展示拆解 */
  breakdown: {
    /** 命盘底分（原始值，四视角共用） */
    base: number;
    /** 底分 + 视角偏置 × 0.7 后的适配值（未标定的原始口径） */
    blended: number;
  };
};

/**
 * 视角适配总分 = calibrateScore(命盘底分 + 视角偏置 × 0.7)
 * 不含六维维度分。
 */
export function computeRelationFeelScore(
  facts: Pick<
    CompatibilityChartFacts,
    'score' | 'self' | 'partner' | 'completeness'
  >,
  relationType: RelationType,
  _dimensions?: ReadonlyArray<unknown>
): RelationFeelScoreResult {
  void _dimensions;
  const base = Math.max(0, Math.min(100, Number(facts.score) || 0));
  const signals = extractChartSignals(facts);
  const bias = amplifyRelationBias(
    computeRelationBias(relationType, signals),
    signals
  );
  const blended = base + bias * 0.7;
  const score = calibrateScore(blended);
  return {
    score,
    scoreBand: bandOf(score),
    bias,
    breakdown: { base, blended },
  };
}

/** 视角偏置的通俗解读：按放大后偏置的相对位置描述本视角适配方向 */
function biasToneText(bias: number, meanBias: number): string {
  const delta = bias - meanBias;
  if (delta >= 6) return '结构信号对这个关系形态明显加分';
  if (delta >= 2) return '结构信号对这种相处方式略有助益';
  if (delta <= -6) return '结构信号在这个关系形态下需要更多经营';
  if (delta <= -2) return '结构信号对这种相处方式稍有挑战';
  return '结构信号与其他视角接近，无额外倾斜';
}

/**
 * 评分依据：如实展示「命盘底分 → 底分加视角修正得适配值 → 统一标尺换算为展示分」三步，不含六维加权。
 */
export function buildScoreBasis(
  facts: Pick<
    CompatibilityChartFacts,
    'score' | 'self' | 'partner' | 'completeness'
  >,
  relationType: RelationType,
  feel: RelationFeelScoreResult
): {
  basePart: number;
  basisLines: string[];
} {
  const signals = extractChartSignals(facts);
  const meanBias =
    ALL_RELATIONS.reduce(
      (sum, r) => sum + computeRelationBias(r, signals),
      0
    ) / ALL_RELATIONS.length;

  const overlap = signals.branchOverlap;
  const rawBlended = Math.round(feel.breakdown.blended * 10) / 10;
  const unrounded = Math.round((16.4 + rawBlended * 0.82) * 10) / 10;
  const biasRounded = Math.round(feel.bias * 10) / 10;

  return {
    basePart: calibrateScore(feel.breakdown.base),
    basisLines: [
      `命盘底分 ${Math.round(feel.breakdown.base)}：由双方五行分布、日主关系与地支呼应 ${overlap} 处等结构信号构成，四视角共用`,
      `视角适配值 ${rawBlended}：底分 + 视角修正 ${biasRounded} × 0.7（${biasToneText(feel.bias, meanBias)}）`,
      `展示分 ${feel.score}：适配值 ${rawBlended} 按统一标尺换算（16.4 + ${rawBlended} × 0.82 ≈ ${unrounded}，四舍五入并限在 30–90）；六维三档不参与总分加减`,
    ],
  };
}

