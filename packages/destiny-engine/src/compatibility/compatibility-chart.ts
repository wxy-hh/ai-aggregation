import {
  computeBaziChart,
  type BaziChartBasis,
  type BaziChartInput,
  type FiveElementKey,
} from '@repo/shared/bazi-chart';
import type { CompatibilityChartFacts, CompatibilityPillarSummary } from '@repo/shared/compatibility-contract';

export type CompatibilityPersonInput = {
  name: string;
  gender?: 'male' | 'female' | null;
  calendarType: 'lunar' | 'solar';
  birthDate: { year: number; month: number; day: number; isLeapMonth?: boolean };
  birthTime: { hour: string; minute: string; isStandardTime?: boolean };
  location: { name: string; lat: number | null; lon: number | null; timezone?: string };
};

const ELEMENT_LABEL: Record<FiveElementKey, string> = {
  metal: '金',
  wood: '木',
  water: '水',
  fire: '火',
  earth: '土',
};

function toChartInput(person: CompatibilityPersonInput, role: 'self' | 'partner'): BaziChartInput {
  return {
    name: person.name?.trim() || (role === 'self' ? '我' : 'TA'),
    // 四柱与五行分布不随性别变化，此处取非 female 即 male 保持类型契约
    gender: person.gender === 'female' ? 'female' : 'male', // qa-mutate-ignore: 四柱、五行权重与日干均与 gender 无关，gender 取反不影响 facts 输出
    calendarType: person.calendarType,
    birthDate: person.birthDate,
    birthTime: {
      hour: person.birthTime.hour,
      minute: person.birthTime.minute,
      isStandardTime: person.birthTime.isStandardTime,
    },
    location: {
      name: person.location.name,
      lat: person.location.lat,
      lon: person.location.lon,
      timezone: person.location.timezone,
    },
  };
}

function summarizePillars(basis: BaziChartBasis): CompatibilityPillarSummary[] {
  return basis.pillars.map((p) => ({
    label: p.label,
    name: p.name,
    stem: p.stem,
    branch: p.branch,
    element: ELEMENT_LABEL[p.displayElement],
  }));
}

function elementVector(basis: BaziChartBasis): Array<{ key: string; label: string; value: number }> {
  return basis.elementStats.map((e) => ({
    key: e.key,
    label: e.label,
    value: Math.round(e.value),
  }));
}

/**
 * 确定性合拍底分：基于五行分布互补/相似、日主异同与地支重叠，四视角共用，不依赖模型。
 */
export function computeHarmonyScore(
  self: BaziChartBasis,
  partner: BaziChartBasis
): { score: number; scoreBand: 'high' | 'mid' | 'low'; hints: string[] } {
  const selfMap = Object.fromEntries(self.elementStats.map((e) => [e.key, e.weight])) as Record<
    FiveElementKey,
    number
  >;
  const partnerMap = Object.fromEntries(partner.elementStats.map((e) => [e.key, e.weight])) as Record<
    FiveElementKey,
    number
  >;

  let balance = 0;
  (Object.keys(selfMap) as FiveElementKey[]).forEach((key) => {
    const a = selfMap[key] ?? 0;
    const b = partnerMap[key] ?? 0;
    const gap = Math.abs(a - b);
    const shared = Math.min(a, b);
    balance += Math.max(Math.max(0, 12 - gap), Math.min(shared, 12));
  });
  const balanceScore = Math.min(40, Math.round((balance / (12 * 5)) * 40));

  const sameDayMaster = self.dayMaster.stem === partner.dayMaster.stem;
  const dayScore = sameDayMaster ? 18 : 22;

  const selfBranches = new Set(
    self.pillars.filter((p) => p.label !== '时柱').map((p) => p.branch)
  );
  const partnerBranches = partner.pillars
    .filter((p) => p.label !== '时柱')
    .map((p) => p.branch);
  let overlap = 0;
  partnerBranches.forEach((b) => {
    if (selfBranches.has(b)) overlap += 1;
  });
  const overlapScore = Math.min(20, overlap * 5);

  // 双方时辰必填，完整度加成固定 12
  const scoreRaw = balanceScore + dayScore + overlapScore + 12;
  const score = Math.max(28, Math.min(92, Math.round(scoreRaw)));

  const scoreBand = score >= 75 ? 'high' : score >= 50 ? 'mid' : 'low';
  const hints: string[] = [];
  if (sameDayMaster) hints.push('日主相同，表达方式可能相近');
  else hints.push('日主不同，节奏与需求更容易形成互补');
  if (overlap >= 2) hints.push('部分地支呼应，相处中可能有熟悉感');

  return { score, scoreBand, hints };
}

/** 合盘盘面确定性事实（双方完整生辰，四柱齐全） */
export function buildCompatibilityChartFacts(args: {
  self: CompatibilityPersonInput;
  partner: CompatibilityPersonInput;
}): CompatibilityChartFacts {
  const selfInput = toChartInput(args.self, 'self');
  const partnerInput = toChartInput(args.partner, 'partner');

  const selfBasis = computeBaziChart(selfInput);
  const partnerBasis = computeBaziChart(partnerInput);
  const { score, scoreBand, hints } = computeHarmonyScore(selfBasis, partnerBasis);

  return {
    self: {
      name: selfInput.name,
      dayMaster: selfBasis.dayMaster.stem,
      dayMasterElement: ELEMENT_LABEL[selfBasis.dayMaster.element],
      pillars: summarizePillars(selfBasis),
      elements: elementVector(selfBasis),
    },
    partner: {
      name: partnerInput.name,
      dayMaster: partnerBasis.dayMaster.stem,
      dayMasterElement: ELEMENT_LABEL[partnerBasis.dayMaster.element],
      pillars: summarizePillars(partnerBasis),
      elements: elementVector(partnerBasis),
      hasHourPillar: true,
    },
    completeness: {
      self: 'full',
      partner: 'full',
      labels: [],
    },
    score,
    scoreBand,
    scoreHints: hints,
  };
}
