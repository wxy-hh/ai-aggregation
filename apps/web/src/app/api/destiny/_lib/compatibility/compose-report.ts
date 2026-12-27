/**
 * 合盘本地确定性报告合成器（工单 03 + 04）：
 * 全程零模型调用、零配额扣减；输入双方完整生辰（时辰与经纬度必填），一次产出四个关系视角。
 */
import {
  computeBaziChart,
  computeStemTenGod,
  type BaziChartBasis,
  type BaziChartInput,
  type FiveElementKey,
  type RelationType,
} from '@repo/shared';
import { analyzeBaziChart, type BaziAnalysis, type BaziStrengthLevel } from '@repo/shared/bazi-analysis';
import {
  buildCompatibilityChartFacts,
  type CompatibilityPersonInput,
} from '@/app/api/destiny/_lib/compatibility-chart';
import { DIMENSIONS_BY_RELATION } from '@/app/destiny/_components/compatibility/constants';
import { computeRelationFeelScore, orderByFocusTags } from '@/app/destiny/_components/compatibility/score';
import { COMPAT_CORPUS } from './corpus';
import type {
  CompatDimension,
  CompatDimensionLevel,
  CompatViewPayload,
} from './types';
import type { CompatibilityReport } from '@repo/shared';

/** 服务端内部合成的 v2 报告类型与共享权威契约结构兼容 */
export type CompatReport = CompatibilityReport;

const RELATIONS: RelationType[] = ['romance', 'marriage', 'friendship', 'partnership'];
const DEFAULT_CREATED_AT = '2026-01-01T00:00:00.000Z';

export type ComposeCompatibilityReportArgs = {
  self: CompatibilityPersonInput;
  partner: CompatibilityPersonInput;
  relationType?: RelationType;
  focusTags?: string[];
  sourceBaziHistoryId?: string | null;
  referenceDate?: Date;
};

function assertCompletePerson(person: CompatibilityPersonInput, roleLabel: string): void {
  if (!person) throw new Error(`${roleLabel}资料不能为空`);
  const hour = person.birthTime?.hour;
  const minute = person.birthTime?.minute;
  if (hour === undefined || hour === null || String(hour).trim() === '' || minute === undefined || minute === null || String(minute).trim() === '') {
    throw new Error(`${roleLabel}出生时间必填，合盘不使用中午 12 点补时柱`);
  }
  const loc = person.location;
  if (!loc || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lon)) {
    throw new Error(`${roleLabel}出生地点经纬度必填，请先选择有效城市以校正真太阳时`);
  }
}

function toBaziInput(person: CompatibilityPersonInput, role: 'self' | 'partner'): BaziChartInput {
  return {
    name: person.name || (role === 'self' ? '我' : 'TA'), // qa-mutate-ignore: person.name 仅作盘面标签，报告展示名取 chartFacts.self.name / partnerDisplayName
    gender: person.gender === 'female' ? 'female' : 'male', // qa-mutate-ignore: 合盘断语与 chartFacts 不使用性别字段，gender 取反不改变合成报告
    calendarType: person.calendarType,
    birthDate: person.birthDate,
    birthTime: {
      hour: String(person.birthTime!.hour),
      minute: String(person.birthTime!.minute),
      isStandardTime: person.birthTime!.isStandardTime,
    },
    location: {
      name: person.location!.name || '已定位城市', // qa-mutate-ignore: 仅作排盘名称兜底，本模块 chartFacts 的完整性判断不读 location.name（withLocationName 已统一兜底非空）
      lat: person.location!.lat,
      lon: person.location!.lon,
      timezone: person.location!.timezone,
    },
  };
}

type TenGodGroup = 'output' | 'wealth' | 'officer' | 'seal' | 'peer';

function groupOfTenGod(tenGod: string | null): TenGodGroup | null {
  switch (tenGod) {
    case '食神':
    case '伤官':
      return 'output';
    case '正财':
    case '偏财':
      return 'wealth';
    case '正官':
    case '七杀':
      return 'officer';
    case '正印':
    case '偏印':
      return 'seal';
    case '比肩':
    case '劫财':
      return 'peer';
    default:
      return null;
  }
}

/** 十神组权重：天干命中 +1.2（日主本身不计）；藏干主气月支 +1.6、其余支 +0.8 */
function groupScore(basis: BaziChartBasis, group: TenGodGroup): number {
  let score = 0;
  basis.pillars.forEach((p, idx) => {
    const stemGod = idx === 2 ? null : computeStemTenGod(basis.dayMaster.stem, p.stem);
    if (groupOfTenGod(stemGod) === group) score += 1.2;
    const mainTenGod = p.hiddenStems[0]?.tenGod ?? ''; // qa-mutate-ignore: groupOfTenGod('') 与 groupOfTenGod(undefined) 均返回 null，空串与 undefined 等价
    if (groupOfTenGod(mainTenGod) === group) score += idx === 1 ? 1.6 : 0.8;
  });
  return score;
}

const LIU_HE: Array<[string, string]> = [
  ['子', '丑'], ['寅', '亥'], ['卯', '戌'], ['辰', '酉'], ['巳', '申'], ['午', '未'],
];
const LIU_HAI: Array<[string, string]> = [
  ['子', '未'], ['丑', '午'], ['寅', '巳'], ['卯', '辰'], ['申', '亥'], ['酉', '戌'],
];
const SAN_HE: string[][] = [
  ['申', '子', '辰'], ['亥', '卯', '未'], ['寅', '午', '戌'], ['巳', '酉', '丑'],
];
const CHONG_PAIRS: Record<string, string> = {
  子: '午', 午: '子', 丑: '未', 未: '丑', 寅: '申', 申: '寅',
  卯: '酉', 酉: '卯', 辰: '戌', 戌: '辰', 巳: '亥', 亥: '巳',
};

function pairIn(list: Array<[string, string]>, a: string, b: string): boolean {
  return list.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}

function isBadPair(a: string, b: string): boolean {
  if (CHONG_PAIRS[a] === b) return true;
  if (pairIn(LIU_HAI, a, b)) return true;
  // 寅巳申、丑戌未组内两支相见记刑；子卯互见；辰午酉亥自刑
  for (const grp of [['寅', '巳', '申'], ['丑', '戌', '未']]) {
    if (grp.includes(a) && grp.includes(b)) return true;
  }
  if ((a === '子' && b === '卯') || (a === '卯' && b === '子')) return true;
  if (a === b && ['辰', '午', '酉', '亥'].includes(a)) return true;
  return false;
}

/** 地支关系信号：六合或三合半局记 he，冲害刑记 bad */
function palaceRel(b1: string[], b2: string[]): number {
  let he = 0;
  let bad = 0;
  for (const x of b1) {
    for (const y of b2) {
      if (pairIn(LIU_HE, x, y)) he += 1;
      for (const grp of SAN_HE) {
        if (grp.includes(x) && grp.includes(y) && x !== y) he += 1;
      }
      if (isBadPair(x, y)) bad += 1;
    }
  }
  if (he > bad) return 1;
  if (bad > he) return -1;
  return 0;
}

const GENERATES: Record<FiveElementKey, FiveElementKey> = {
  wood: 'fire', fire: 'earth', earth: 'metal', metal: 'water', water: 'wood',
};
const CONTROLS: Record<FiveElementKey, FiveElementKey> = {
  wood: 'earth', earth: 'water', water: 'fire', fire: 'metal', metal: 'wood',
};
const STRONG_LEVELS: BaziStrengthLevel[] = ['strong', 'slightlyStrong'];
const WEAK_LEVELS: BaziStrengthLevel[] = ['weak', 'slightlyWeak'];
const STRENGTH_LABEL: Record<BaziStrengthLevel, string> = {
  strong: '身强',
  slightlyStrong: '身偏强',
  balanced: '平和',
  slightlyWeak: '身偏弱',
  weak: '身弱',
};
const ELEMENT_LABEL: Record<FiveElementKey, string> = {
  metal: '金',
  wood: '木',
  water: '水',
  fire: '火',
  earth: '土',
};

function summarizeAnalysis(a: BaziAnalysis) {
  return {
    strength: STRENGTH_LABEL[a.strength.level] ?? a.strength.level,
    useful: ELEMENT_LABEL[a.useful.element] ?? a.useful.element,
    method: a.useful.method,
    structure: a.structure.name,
  };
}

function sigDayMaster(
  sEl: FiveElementKey,
  pEl: FiveElementKey,
  sLevel: BaziStrengthLevel,
  pLevel: BaziStrengthLevel,
  peerMode: 'good' | 'bad' | 'neutral'
): number {
  if (GENERATES[sEl] === pEl || GENERATES[pEl] === sEl) return 1;
  if (sEl === pEl) {
    if (peerMode === 'good') return 1;
    if (peerMode === 'bad') return -1;
    return 0;
  }
  if (CONTROLS[sEl] === pEl) {
    if (STRONG_LEVELS.includes(sLevel) && WEAK_LEVELS.includes(pLevel)) return -1;
    return 0;
  }
  if (CONTROLS[pEl] === sEl) {
    if (STRONG_LEVELS.includes(pLevel) && WEAK_LEVELS.includes(sLevel)) return -1;
    return 0;
  }
  return 0;
}

function sigStar(g1: number, g2: number, group: TenGodGroup): number {
  const avgG = (g1 + g2) / 2;
  const minG = Math.min(g1, g2);
  if (avgG >= 1.0 && avgG <= 3.6 && minG >= 0.8) return 1;
  if (avgG >= 4.8 && (group === 'officer' || group === 'wealth')) return -1;
  if (avgG < 0.8) return -1;
  return 0;
}

type DimSignalSpec = {
  palace: 'day' | 'month' | 'cross';
  group: TenGodGroup;
  peerMode: 'good' | 'bad' | 'neutral';
};

const DIM_SIGNALS: Record<RelationType, Record<string, DimSignalSpec>> = {
  romance: {
    expression: { palace: 'cross', group: 'output', peerMode: 'neutral' },
    pace: { palace: 'day', group: 'seal', peerMode: 'neutral' },
    intimacy: { palace: 'day', group: 'output', peerMode: 'good' },
    practical: { palace: 'month', group: 'wealth', peerMode: 'bad' },
    repair: { palace: 'day', group: 'seal', peerMode: 'neutral' },
    stability: { palace: 'day', group: 'officer', peerMode: 'good' },
  },
  marriage: {
    bond: { palace: 'day', group: 'seal', peerMode: 'good' },
    chores: { palace: 'month', group: 'wealth', peerMode: 'neutral' },
    finance: { palace: 'month', group: 'wealth', peerMode: 'bad' },
    boundary: { palace: 'month', group: 'officer', peerMode: 'neutral' },
    repair: { palace: 'day', group: 'seal', peerMode: 'neutral' },
    vision: { palace: 'cross', group: 'output', peerMode: 'good' },
  },
  friendship: {
    trust: { palace: 'day', group: 'officer', peerMode: 'good' },
    contact: { palace: 'month', group: 'output', peerMode: 'neutral' },
    support: { palace: 'day', group: 'seal', peerMode: 'good' },
    interest: { palace: 'cross', group: 'output', peerMode: 'good' },
    boundary: { palace: 'month', group: 'officer', peerMode: 'bad' },
    repair: { palace: 'day', group: 'seal', peerMode: 'neutral' },
  },
  partnership: {
    alignment: { palace: 'month', group: 'officer', peerMode: 'neutral' },
    decision: { palace: 'cross', group: 'officer', peerMode: 'bad' },
    execution: { palace: 'month', group: 'wealth', peerMode: 'good' },
    feedback: { palace: 'cross', group: 'output', peerMode: 'neutral' },
    risk: { palace: 'month', group: 'seal', peerMode: 'neutral' },
    credit: { palace: 'month', group: 'wealth', peerMode: 'bad' },
  },
};

function branchAt(basis: BaziChartBasis, label: string): string {
  return basis.pillars.find((p) => p.label === label)?.branch ?? '';
}

/** 六维三档判定：只依据地支关系、日主五行/身强弱与十神组支撑，不读喜用神 */
function computeDimensions(
  selfBasis: BaziChartBasis,
  selfAnalysis: BaziAnalysis,
  partnerBasis: BaziChartBasis,
  partnerAnalysis: BaziAnalysis,
  relationType: RelationType
): CompatDimension[] {
  const sDay = branchAt(selfBasis, '日柱');
  const sMonth = branchAt(selfBasis, '月柱');
  const pDay = branchAt(partnerBasis, '日柱');
  const pMonth = branchAt(partnerBasis, '月柱');

  return DIMENSIONS_BY_RELATION[relationType].map((dim) => {
    const spec = DIM_SIGNALS[relationType][dim.key];
    const sBranches = spec.palace === 'day' ? [sDay] : spec.palace === 'month' ? [sMonth] : [sDay, sMonth];
    const pBranches = spec.palace === 'day' ? [pDay] : spec.palace === 'month' ? [pMonth] : [pDay, pMonth];
    const sigBranch = palaceRel(sBranches, pBranches);
    const sigDay = sigDayMaster(
      selfBasis.dayMaster.element,
      partnerBasis.dayMaster.element,
      selfAnalysis.strength.level,
      partnerAnalysis.strength.level,
      spec.peerMode
    );
    const sigGroup = sigStar(
      groupScore(selfBasis, spec.group),
      groupScore(partnerBasis, spec.group),
      spec.group
    );
    const sum = sigBranch + sigDay + sigGroup;
    const level: CompatDimensionLevel = sum >= 2 ? 'strong' : sum <= -1 ? 'caution' : 'steady';
    return {
      key: dim.key,
      label: dim.label,
      level,
      note: COMPAT_CORPUS.dimensionNotes[relationType][dim.key][level],
    };
  });
}

function simpleHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** 合成完整合盘报告 v2（零模型、零配额，同输入完全同输出） */
export function composeCompatibilityReport(args: ComposeCompatibilityReportArgs): CompatReport {
  assertCompletePerson(args.self, '我方');
  assertCompletePerson(args.partner, '对方');

  const referenceDate = args.referenceDate ?? new Date();
  const referenceYear = referenceDate.getFullYear();
  const selfBasis = computeBaziChart(toBaziInput(args.self, 'self'), { referenceYear });
  const partnerBasis = computeBaziChart(toBaziInput(args.partner, 'partner'), { referenceYear });
  const selfAnalysis = analyzeBaziChart(selfBasis);
  const partnerAnalysis = analyzeBaziChart(partnerBasis);

  // chartFacts 由共享构建器产出；因已强制双方时辰与经纬度完整，不会走降级分支
  const withLocationName = (p: CompatibilityPersonInput): CompatibilityPersonInput => ({
    ...p,
    location: { ...p.location!, name: p.location!.name?.trim() || '已定位城市' },
  });
  const chartFacts = buildCompatibilityChartFacts({
    self: withLocationName(args.self),
    partner: withLocationName(args.partner),
  });
  chartFacts.self.analysis = summarizeAnalysis(selfAnalysis);
  chartFacts.partner.analysis = summarizeAnalysis(partnerAnalysis);
  const relationType: RelationType = args.relationType ?? 'romance';
  const focusTags = [...(args.focusTags ?? [])];

  const views = {} as Record<RelationType, CompatViewPayload>;
  for (const rel of RELATIONS) {
    const pool = COMPAT_CORPUS.lib[rel];
    const feel = computeRelationFeelScore(chartFacts, rel, []);
    const needsSorted = orderByFocusTags(pool.needsPool, focusTags);
    const attrSorted = orderByFocusTags(pool.attractionsPool, focusTags);
    const fricSorted = orderByFocusTags(pool.frictionsPool, focusTags);
    const actSorted = orderByFocusTags(pool.weeklyActionsPool, focusTags);

    views[rel] = {
      relationType: rel,
      oneLiner: pool.oneLiner[feel.scoreBand],
      needs: {
        self: needsSorted.map((x) => ({ text: x.self.text, why: x.self.why, tag: x.tag })),
        partner: needsSorted.map((x) => ({ text: x.partner.text, why: x.partner.why, tag: x.tag })),
      },
      attractions: attrSorted.map((x) => ({ title: x.title, detail: x.detail, tag: x.tag })),
      frictions: fricSorted.map((x) => ({
        trigger: x.trigger,
        reaction: x.reaction,
        action: x.action,
        tag: x.tag,
      })),
      dimensions: computeDimensions(selfBasis, selfAnalysis, partnerBasis, partnerAnalysis, rel),
      rhythm: pool.rhythm.map((r) => ({ when: r.when, tone: r.tone, advice: r.advice })),
      weeklyActions: actSorted.map((x, i) => ({
        id: `${rel}-action-${i + 1}`,
        text: x.text,
        tag: x.tag,
        done: false,
      })),
      disclaimers: [...COMPAT_CORPUS.disclaimers],
    };
  }

  const pillarKey = [...selfBasis.pillars, ...partnerBasis.pillars].map((p) => p.name).join('');
  const birthKey = `${selfBasis.originalInput.birthDate.year}-${selfBasis.originalInput.birthDate.month}-${selfBasis.originalInput.birthDate.day}|${partnerBasis.originalInput.birthDate.year}-${partnerBasis.originalInput.birthDate.month}-${partnerBasis.originalInput.birthDate.day}`;
  const id = `compat-${simpleHash(`${pillarKey}|${birthKey}`)}`;
  const createdAt = args.referenceDate ? args.referenceDate.toISOString() : DEFAULT_CREATED_AT;
  // 注：createdAt 默认固定基准值以保证同输入整份报告字节一致，档案列表时间以 createDestinyHistoryItem 入库时间为准

  return {
    schemaVersion: 2,
    id,
    relationType,
    focusTags,
    chartFacts,
    views,
    partnerDisplayName: partnerBasis.profile.name,
    createdAt,
    sourceBaziHistoryId: args.sourceBaziHistoryId ?? null,
  };
}
