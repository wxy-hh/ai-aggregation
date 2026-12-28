/**
 * 奇门唯一主用神宫与主客生克（ADR-0094 第 9、10 条）。
 */
import {
  PALACE_NAME,
  PALACE_WX,
  WX_GENERATES,
  WX_RESTRICTS,
  findHeavenStemPalace,
  type QimenCoreChart,
} from './zhuanpan';
import { computeQimenStance } from './stance';

export type QimenCategory =
  | 'career'
  | 'wealth'
  | 'love'
  | 'health'
  | 'decision'
  | 'study'
  | 'other';

/** 子模块内部沿用旧名别名；根 barrel 在工单 04 旧类型删除前只导出 QimenCategory 避免命名冲突 */
export type QimenQuestionCategory = QimenCategory;

export const YONG_SHEN_DOOR_MAP: Readonly<Partial<Record<QimenQuestionCategory, string>>> = {
  career: '开门',
  wealth: '生门',
  study: '景门',
};

export const CATEGORY_LABEL: Readonly<Record<QimenQuestionCategory, string>> = {
  career: '事业发展',
  wealth: '财务投资',
  love: '感情关系',
  health: '健康状态',
  decision: '重要决策',
  study: '学业进修',
  other: '所问事项',
};

export const CATEGORY_YONG_SHEN_LABEL: Readonly<Record<QimenQuestionCategory, string>> = {
  career: '开门（事业用神）',
  wealth: '生门（财运用神）',
  love: '六合（感情用神）',
  health: '天芮（健康用神）',
  decision: '时干宫（所问之事）',
  study: '景门（学业用神）',
  other: '时干宫（所问之事）',
};

/** 唯一主用神宫（非中五宫，返回洛书宫数） */
export function findYongShenPalace(chart: QimenCoreChart, category: QimenQuestionCategory): number {
  if (category === 'career' || category === 'wealth' || category === 'study') {
    const door = YONG_SHEN_DOOR_MAP[category]!;
    const cell = chart.palaces.find((p) => p.luoshu !== 5 && p.door === door);
    return cell ? cell.luoshu : 2;
  }
  if (category === 'love') {
    const cell = chart.palaces.find((p) => p.luoshu !== 5 && p.god === '六合');
    return cell ? cell.luoshu : 2;
  }
  if (category === 'health') {
    const cell = chart.palaces.find((p) => p.luoshu !== 5 && p.star === '天芮');
    return cell ? cell.luoshu : 2;
  }
  // decision / other：时干天盘落宫
  return findHeavenStemPalace(chart, chart.pillars.hour[0]!);
}

export type ZhuKeRelationKind = '客生主' | '主生客' | '主客比和' | '客克主' | '主克客';

export type ZhuKeRelation = {
  dayPalace: number;
  hourPalace: number;
  dayElement: string;
  hourElement: string;
  relation: ZhuKeRelationKind;
  summary: string;
};

/** 主客生克：日干天盘宫为「主」（求测人），时干天盘宫为「客」（事体/对方），看两宫五行生克 */
export function computeZhuKeRelation(chart: QimenCoreChart): ZhuKeRelation {
  const dayPalace = findHeavenStemPalace(chart, chart.pillars.day[0]!);
  const hourPalace = findHeavenStemPalace(chart, chart.pillars.hour[0]!);
  const dayElement = PALACE_WX[dayPalace]!;
  const hourElement = PALACE_WX[hourPalace]!;
  let relation: ZhuKeRelationKind;
  if (dayPalace === hourPalace || dayElement === hourElement) {
    relation = '主客比和';
  } else if (WX_GENERATES[hourElement] === dayElement) {
    relation = '客生主';
  } else if (WX_GENERATES[dayElement] === hourElement) {
    relation = '主生客';
  } else if (WX_RESTRICTS[hourElement] === dayElement) {
    relation = '客克主';
  } else {
    relation = '主克客';
  }
  const summary = `日干在${PALACE_NAME[dayPalace]}（属${dayElement}）为主，时干在${PALACE_NAME[hourPalace]}（属${hourElement}）为客，呈「${relation}」`;
  return { dayPalace, hourPalace, dayElement, hourElement, relation, summary };
}

export type QimenStanceLevel = 'favorable' | 'neutral' | 'cautious';
export type QimenStanceLabel = '偏顺' | '中性' | '偏阻';

export type QimenStance = {
  level: QimenStanceLevel;
  label: QimenStanceLabel;
  reasons: [string, string, string];
};

export function buildQimenStance(chart: QimenCoreChart, category: QimenQuestionCategory): QimenStance {
  return computeQimenStance(chart, category);
}
