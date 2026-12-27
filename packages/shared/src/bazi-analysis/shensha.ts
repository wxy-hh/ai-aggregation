/**
 * 神煞（自研，口径见 spec.md「刑冲合害与神煞」）：
 * - 天乙贵人、文昌、禄神、羊刃（只取阳干）以日干查四支
 * - 桃花、驿马、华盖、将星以年支和日支查四支
 * - 孤辰、寡宿以年支查四支
 * - 魁罡看日柱（庚辰、庚戌、壬辰、戊戌）
 */
import type { BaziShenSha, BaziShenShaName } from '../bazi-analysis-types';

const TIAN_YI: Record<string, string[]> = {
  甲: ['丑', '未'], 戊: ['丑', '未'], 庚: ['丑', '未'],
  乙: ['子', '申'], 己: ['子', '申'],
  丙: ['亥', '酉'], 丁: ['亥', '酉'],
  壬: ['卯', '巳'], 癸: ['卯', '巳'],
  辛: ['寅', '午'],
};
const WEN_CHANG: Record<string, string> = {
  甲: '巳', 乙: '午', 丙: '申', 丁: '酉', 戊: '申', 己: '酉', 庚: '亥', 辛: '子', 壬: '寅', 癸: '卯',
};
const LU_SHEN: Record<string, string> = {
  甲: '寅', 乙: '卯', 丙: '巳', 丁: '午', 戊: '巳', 己: '午', 庚: '申', 辛: '酉', 壬: '亥', 癸: '子',
};
const YANG_REN: Record<string, string> = {
  甲: '卯', 丙: '午', 戊: '午', 庚: '酉', 壬: '子',
};

/** 三合局类：由局内任一支查三合局的沐浴/冲/墓/帝旺位 */
const TAO_HUA: Record<string, string> = {
  申: '酉', 子: '酉', 辰: '酉', 寅: '卯', 午: '卯', 戌: '卯',
  巳: '午', 酉: '午', 丑: '午', 亥: '子', 卯: '子', 未: '子',
};
const YI_MA: Record<string, string> = {
  申: '寅', 子: '寅', 辰: '寅', 寅: '申', 午: '申', 戌: '申',
  巳: '亥', 酉: '亥', 丑: '亥', 亥: '巳', 卯: '巳', 未: '巳',
};
const HUA_GAI: Record<string, string> = {
  申: '辰', 子: '辰', 辰: '辰', 寅: '戌', 午: '戌', 戌: '戌',
  巳: '丑', 酉: '丑', 丑: '丑', 亥: '未', 卯: '未', 未: '未',
};
const JIANG_XING: Record<string, string> = {
  申: '子', 子: '子', 辰: '子', 寅: '午', 午: '午', 戌: '午',
  巳: '酉', 酉: '酉', 丑: '酉', 亥: '卯', 卯: '卯', 未: '卯',
};

const GU_CHEN: Record<string, string> = {
  亥: '寅', 子: '寅', 丑: '寅', 寅: '巳', 卯: '巳', 辰: '巳',
  巳: '申', 午: '申', 未: '申', 申: '亥', 酉: '亥', 戌: '亥',
};
const GUA_SU: Record<string, string> = {
  亥: '戌', 子: '戌', 丑: '戌', 寅: '丑', 卯: '丑', 辰: '丑',
  巳: '辰', 午: '辰', 未: '辰', 申: '未', 酉: '未', 戌: '未',
};

const KUI_GANG = new Set(['庚辰', '庚戌', '壬辰', '戊戌']);

type PillarStemBranch = { stem: string; branch: string };
const POSITIONS = ['年', '月', '日', '时'] as const;

export function computeBaziShenSha(pillars: ReadonlyArray<PillarStemBranch>): BaziShenSha[] {
  if (pillars.length < 4) {
    throw new Error('神煞计算至少需要四柱干支');
  }
  const four = pillars.slice(0, 4);
  const dayStem = four[2].stem;
  const yearBranch = four[0].branch;
  const dayBranch = four[2].branch;
  const dayPillarName = four[2].stem + four[2].branch;

  const out: BaziShenSha[] = [];

  const collectByBranch = (
    name: BaziShenShaName,
    targetSet: ReadonlySet<string>
  ) => {
    const branches: string[] = [];
    const positions: Array<'年' | '月' | '日' | '时'> = [];
    four.forEach((p, index) => {
      if (targetSet.has(p.branch)) {
        if (!branches.includes(p.branch)) branches.push(p.branch);
        positions.push(POSITIONS[index]);
      }
    });
    if (positions.length > 0) {
      out.push({ name, branches, positions });
    }
  };

  const byTargets = (refs: string[], table: Record<string, string>): Set<string> =>
    new Set(refs.map((r) => table[r]).filter((b): b is string => Boolean(b)));

  collectByBranch('天乙贵人', new Set(TIAN_YI[dayStem] ?? []));
  collectByBranch('文昌', byTargets([dayStem], WEN_CHANG));
  collectByBranch('禄神', byTargets([dayStem], LU_SHEN));
  collectByBranch('羊刃', byTargets([dayStem], YANG_REN));

  const dualTargets = (table: Record<string, string>) => byTargets([yearBranch, dayBranch], table);
  collectByBranch('桃花', dualTargets(TAO_HUA));
  collectByBranch('驿马', dualTargets(YI_MA));
  collectByBranch('华盖', dualTargets(HUA_GAI));
  collectByBranch('将星', dualTargets(JIANG_XING));

  collectByBranch('孤辰', byTargets([yearBranch], GU_CHEN));
  collectByBranch('寡宿', byTargets([yearBranch], GUA_SU));

  if (KUI_GANG.has(dayPillarName)) {
    out.push({ name: '魁罡', branches: [], positions: ['日'] });
  }

  return out;
}
