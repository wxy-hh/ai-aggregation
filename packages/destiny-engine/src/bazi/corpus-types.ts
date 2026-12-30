/**
 * 断语库选段函数之间共享的输入上下文（仅服务端类型，纯类型无运行时依赖）。
 * 判定层结果类型来自 @repo/shared/bazi-analysis-types（客户端安全类型模块）。
 */
import type { BaziChartBasis, FiveElementKey, TenGodDomainKey } from '@repo/shared/bazi-chart';
import type { LifeDimensionKey } from '@repo/shared/destiny-report';
import type { BaziAnalysis } from '@repo/shared/bazi-analysis-types';

/** 十神中文名（与 basis.pillars[].stemTenGod / hiddenStems[].tenGod 一致） */
export type TenGodName =
  | '比肩' | '劫财' | '食神' | '伤官' | '正财' | '偏财' | '正官' | '七杀' | '正印' | '偏印';

export type CorpusContext = {
  basis: BaziChartBasis & { analysis: BaziAnalysis };
  currentYear: number;
  /** 日主天干（甲..癸） */
  dayStem: string;
  /** 日主五行 key */
  dayElement: FiveElementKey;
  /** 月支藏干主气对应的十神（司令/提纲十神） */
  monthMainTenGod: TenGodName;
  /** 四柱天干十神：年/月/时（日干本身为日主） */
  stemTenGods: TenGodName[];
  /** 四柱地支主气十神：年/月/日/时 */
  branchMainTenGods: TenGodName[];
  /** 五行占比（0–100 取整） */
  elementPercents: Record<FiveElementKey, number>;
  /** 十神五域占比（0–100 取整） */
  domainPercents: Record<TenGodDomainKey, number>;
  /** 五行是否偏燥或偏寒（供调候/节律提示参考，不分吉凶） */
  climate: 'dry' | 'cold' | 'neutral';
};

/** 04 产出的命盘部分文案包（对应 DestinyReport 的命盘相关字段） */
export type ChartCorpusSections = {
  coreTone: { tag: string; chartSummary: string; headline: string; description: string };
  pillarTooltips: string[];
  lifeDimensions: Array<{
    key: LifeDimensionKey;
    label: string;
    level: 'strong' | 'steady' | 'caution';
    summary: string;
  }>;
  lifeDimensionHighlights: { strength: string; caution: string };
  tenGodDomains: Array<{
    key: TenGodDomainKey;
    label: string;
    technicalLabel: string;
    value: number;
    description: string;
    positive: string;
    negative: string;
  }>;
  balanceInsight: { title: string; value: string; tooltip: string };
  patternHighlights: Array<{ label: string; tooltip: string }>;
  /** 神煞温和解读卡数据（供页面与命盘展示使用） */
  shenShaNotes: Array<{
    name: string;
    title: string;
    body: string;
    action: string;
    originalLabel: string;
  }>;
};

/** 05 产出的岁运与模块部分文案包 */
export type FortuneCorpusSections = {
  decadeInsights: Array<{
    name: string;
    summary: string;
    stemPhase: string;
    branchPhase: string;
    natalNotes: string[];
  }>;
  modules: {
    personality: { title: string; summary: string; advantages: string[]; suggestions: string[] };
    career: { title: string; summary: string; advantages: string[]; suggestions: string[] };
    love: { title: string; summary: string; advantages: string[]; suggestions: string[] };
    wealth: { title: string; summary: string; advantages: string[]; suggestions: string[] };
    health: { title: string; summary: string; advantages: string[]; suggestions: string[] };
  };
  timeline: Array<{
    year: number;
    title: string;
    summary: string;
    detail: { opportunities: string[]; risks: string[]; actions: string[] };
  }>;
};
