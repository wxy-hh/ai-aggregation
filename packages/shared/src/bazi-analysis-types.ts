/**
 * 八字判定层结果类型（客户端可只做类型引用，不含任何运行时代码或 zhiji-bazi 依赖）。
 * 类型与口径见 `.scratch/bazi-judgment-layer/spec.md` 与 ADR-0093。
 */
import type { FiveElementKey } from './bazi-chart';

export type BaziStrengthLevel =
  | 'strong'
  | 'slightlyStrong'
  | 'balanced'
  | 'slightlyWeak'
  | 'weak';

export type BaziRelationType =
  | '五合'
  | '六合'
  | '六冲'
  | '六害'
  | '相破'
  | '三合'
  | '三会'
  | '相刑'
  | '三刑'
  | '自刑';

export type BaziPosition = '年' | '月' | '日' | '时' | '大运' | '流年';

/** 刑冲合害关系的作用范围：原局 / 大运与原局 / 流年与原局 / 流年与大运 */
export type BaziRelationScope = '原局' | '大运' | '流年' | '流年大运';

export type BaziRelation = {
  type: BaziRelationType;
  scope: BaziRelationScope;
  /** 参与的地支（天干五合为空数组；三合三会按三合/三会顺序） */
  branches: string[];
  /** 天干五合参与的天干（其余为空数组） */
  stems: string[];
  positions: BaziPosition[];
  /** 中文描述，如「子午相冲」「甲己相合」「申子辰三合水局」 */
  text: string;
};

export type BaziShenShaName =
  | '天乙贵人'
  | '文昌'
  | '禄神'
  | '羊刃'
  | '桃花'
  | '驿马'
  | '华盖'
  | '将星'
  | '孤辰'
  | '寡宿'
  | '魁罡';

export type BaziShenSha = {
  name: BaziShenShaName;
  /** 命中的地支（魁罡为空数组） */
  branches: string[];
  /** 命中的原局柱位（魁罡为「日」） */
  positions: Array<'年' | '月' | '日' | '时'>;
};

export type BaziAnalysis = {
  strength: {
    level: BaziStrengthLevel;
    deLing: boolean;
    deDi: boolean;
    deShi: boolean;
  };
  structure: { name: string; formation: string };
  useful: { element: FiveElementKey; method: string };
  relations: BaziRelation[];
  shenSha: BaziShenSha[];
  /** 旬空（以日柱查），两个地支 */
  voidBranches: string[];
  /** 日主在年、月、日、时四支的十二长生，顺序固定为年月日时 */
  dayMasterStages: string[];
};
