/**
 * 八字判定层入口（只供服务端经 `@repo/shared/bazi-analysis` 引用）。
 * 不从根入口或 `./server` 再导出，避免 zhiji-bazi 进入客户端包与 worker。
 */
import { EarthBranch, HeavenStem, SixtyCycle } from 'tyme4ts';
import type { BaziAnalysis, BaziRelation } from '../bazi-analysis-types';
import { analyzeCoreWithZhiji } from './zhiji-adapter';
import { computeBaziShenSha } from './shensha';
import { computeGanZhiRelations } from './relations';

export type {
  BaziAnalysis,
  BaziStrengthLevel,
  BaziRelation,
  BaziRelationScope,
  BaziRelationType,
  BaziShenSha,
  BaziShenShaName,
  BaziPosition,
} from '../bazi-analysis-types';

/** 判定层只依赖四柱干支与日主（computeBaziChart 返回的 basis 直接满足） */
export type BaziAnalysisBasis = {
  pillars: ReadonlyArray<{ label: string; stem: string; branch: string }>;
  dayMaster: { stem: string };
};

export function analyzeBaziChart(basis: BaziAnalysisBasis): BaziAnalysis {
  if (!basis.pillars || basis.pillars.length < 4) {
    throw new Error('八字判定至少需要四柱干支');
  }
  const four = basis.pillars.slice(0, 4);
  const dayMasterStem = basis.dayMaster.stem;

  const core = analyzeCoreWithZhiji(four);
  const shenSha = computeBaziShenSha(four);

  const dayPillarName = four[2].stem + four[2].branch;
  const voidBranches = SixtyCycle.fromName(dayPillarName)
    .getExtraEarthBranches()
    .map((b) => b.getName());

  const heavenStem = HeavenStem.fromName(dayMasterStem);
  const dayMasterStages = four.map((p) => heavenStem.getTerrain(EarthBranch.fromName(p.branch)).getName());

  const relations: BaziRelation[] = computeGanZhiRelations({
    natal: {
      year: { stem: four[0].stem, branch: four[0].branch },
      month: { stem: four[1].stem, branch: four[1].branch },
      day: { stem: four[2].stem, branch: four[2].branch },
      hour: { stem: four[3].stem, branch: four[3].branch },
    },
  });

  return {
    strength: core.strength,
    structure: core.structure,
    useful: core.useful,
    relations,
    shenSha,
    voidBranches,
    dayMasterStages,
  };
}

export { computeGanZhiRelations, mergeRelations } from './relations';
export type { GanzhiPoint, GanzhiRelationsInput, MergedBaziRelation } from './relations';
