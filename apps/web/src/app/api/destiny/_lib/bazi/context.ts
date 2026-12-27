/**
 * 构造断语库共用上下文（纯函数，确定性，同一生辰同一农历年输出一致）。
 */
import type { FiveElementKey, TenGodDomainKey } from '@repo/shared';
import type { BaziChartBasis } from '@repo/shared';
import type { BaziAnalysis } from '@repo/shared/bazi-analysis-types';
import type { CorpusContext, TenGodName } from './corpus-types';

const STEM_ELEMENTS: Record<string, FiveElementKey> = {
  甲: 'wood', 乙: 'wood', 丙: 'fire', 丁: 'fire', 戊: 'earth', 己: 'earth',
  庚: 'metal', 辛: 'metal', 壬: 'water', 癸: 'water',
};

export function toTenGodName(name: string): TenGodName {
  const valid: TenGodName[] = ['比肩', '劫财', '食神', '伤官', '正财', '偏财', '正官', '七杀', '正印', '偏印'];
  if ((valid as string[]).includes(name)) return name as TenGodName;
  throw new Error(`未知十神：${name}`);
}

export function buildCorpusContext(
  basis: BaziChartBasis & { analysis: BaziAnalysis },
  currentYear: number
): CorpusContext {
  const pillars = basis.pillars;
  if (pillars.length < 4) throw new Error('命盘缺少四柱');

  const stemTenGods = [toTenGodName(pillars[0].stemTenGod), toTenGodName(pillars[1].stemTenGod), toTenGodName(pillars[3].stemTenGod)];
  const branchMainTenGods = pillars.map((p) => {
    const main = p.hiddenStems.find((h) => h.type === 'main');
    if (!main) throw new Error(`柱 ${p.name} 缺少藏干`);
    return toTenGodName(main.tenGod);
  });

  const elementPercents = { metal: 0, wood: 0, water: 0, fire: 0, earth: 0 } as Record<FiveElementKey, number>;
  for (const e of basis.elementStats) elementPercents[e.key] = Math.round(e.value);

  const domainPercents: Record<TenGodDomainKey, number> = { self: 0, expression: 0, wealth: 0, order: 0, resource: 0 };
  for (const t of basis.tenGodStats) domainPercents[t.domain] = (domainPercents[t.domain] || 0) + Math.round(t.value);

  // 调候燥湿：火土偏旺且水弱记偏燥；金水偏旺且火弱记偏寒（只作生活节律提示）
  const fireEarth = elementPercents.fire + elementPercents.earth;
  const metalWater = elementPercents.metal + elementPercents.water;
  const climate: CorpusContext['climate'] =
    fireEarth >= 58 && elementPercents.water <= 12
      ? 'dry'
      : metalWater >= 58 && elementPercents.fire <= 12
        ? 'cold'
        : 'neutral';


  return {
    basis,
    currentYear,
    dayStem: basis.dayMaster.stem,
    dayElement: STEM_ELEMENTS[pillars[2].stem],
    monthMainTenGod: branchMainTenGods[1],
    stemTenGods,
    branchMainTenGods,
    elementPercents,
    domainPercents,
    climate,
  };
}
