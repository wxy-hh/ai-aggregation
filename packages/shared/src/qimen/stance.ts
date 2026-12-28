/**
 * 三档态势合成（ADR-0094 第 11 条与 spec「唯一主用神宫与三档态势」）。
 * 输入只用九宫格可见硬要素（克应标签、门吉凶与吉格、刑墓迫空、主客生克），不打 0–100 分。
 */
import { findYongShenPalace, type QimenQuestionCategory, type QimenStance, type QimenStanceLabel, type QimenStanceLevel } from './yongshen';
import { WX_GENERATES, WX_RESTRICTS, findHeavenStemPalace, type QimenCoreChart, type QimenCorePalace } from './zhuanpan';

/** 明确具有助力的正向白名单格局（不含退守假格与凶性结构） */
const SUPPORTIVE_PATTERN_NAMES = [
  '奇仪相合', '三奇升殿', '三奇得使', '玉女守门',
  '真诈', '重诈', '休诈', '天假',
  '天遁', '地遁', '人遁', '风遁', '龙遁', '虎遁', '神遁', '鬼遁',
] as const;

const SUPPORTIVE_SET = new Set<string>(SUPPORTIVE_PATTERN_NAMES);

export function isSupportivePattern(name: string): boolean {
  return SUPPORTIVE_SET.has(name);
}

type ScoredReason = {
  score: number;
  priority: number;
  text: string;
};

export function computeQimenStance(chart: QimenCoreChart, category: QimenQuestionCategory): QimenStance {
  const ysLuoshu = findYongShenPalace(chart, category);
  const ysCell: QimenCorePalace = chart.palaces.find((p) => p.luoshu === ysLuoshu)!;

  const dayPalace = findHeavenStemPalace(chart, chart.pillars.day[0]!);
  const hourPalace = findHeavenStemPalace(chart, chart.pillars.hour[0]!);
  const dayCell = chart.palaces.find((p) => p.luoshu === dayPalace)!;
  const hourCell = chart.palaces.find((p) => p.luoshu === hourPalace)!;

  const reasons: ScoredReason[] = [];

  // 1. 主用神宫十干克应（有寄干取两者均值四舍五入）
  if (ysCell.tenStemPattern) {
    const tMap: Record<string, number> = { 吉: 2, 平: 0, 凶: -1, 需留意: -2 };
    let s = tMap[ysCell.tenStemPattern.type] ?? 0;
    if (ysCell.jiTenStemPattern) {
      s = Math.round((s + (tMap[ysCell.jiTenStemPattern.type] ?? 0)) / 2);
    }
    reasons.push({
      score: s,
      priority: 1,
      text: `主用神宫（${ysCell.name}）见十干克应「${ysCell.tenStemPattern.name}」，格局标签为${ysCell.tenStemPattern.type}`,
    });
  }

  // 2. 用神宫门吉凶（+1 / -1）+ 助力格局加成（最多再加 +1）；文案严格按原始门吉凶与命中格局撰写，避免「临死门门气平和」等错位
  const goodDoors = ['开门', '休门', '生门'];
  const badDoors = ['死门', '惊门', '伤门'];
  const isGoodDoor = goodDoors.includes(ysCell.door);
  const isBadDoor = badDoors.includes(ysCell.door);
  let doorScore = isGoodDoor ? 1 : isBadDoor ? -1 : 0;
  const hitSupportive = ysCell.patterns.find((n) => SUPPORTIVE_SET.has(n));
  if (hitSupportive) doorScore = Math.min(2, doorScore + 1);

  let doorText: string;
  if (isGoodDoor) {
    doorText = hitSupportive
      ? `主用神宫${ysCell.name}临吉门${ysCell.door}，并遇「${hitSupportive}」格局加持`
      : `主用神宫${ysCell.name}临吉门${ysCell.door}，行动通道较为顺畅`;
  } else if (isBadDoor) {
    doorText = hitSupportive
      ? `主用神宫${ysCell.name}临${ysCell.door}阻力偏重，幸有「${hitSupportive}」缓和，仍需稳步推进`
      : `主用神宫${ysCell.name}临${ysCell.door}，推进阻力偏重，不宜强行冒进`;
  } else {
    doorText = hitSupportive
      ? `主用神宫${ysCell.name}临${ysCell.door}并遇「${hitSupportive}」格局加持，推进多一分助力`
      : `主用神宫${ysCell.name}临${ysCell.door}，门气平和，既无强助也无强攻之弊`;
  }
  reasons.push({ score: doorScore, priority: 2, text: doorText });

  // 3. 用神宫空/刑/墓/迫命中数：0→+1，1→-1，>=2→-2
  const flags: string[] = [];
  if (ysCell.isVoid) flags.push('时空');
  if (ysCell.isPunishment) flags.push('击刑');
  if (ysCell.isGrave) flags.push('入墓');
  if (ysCell.isDoorPressure) flags.push('门迫');
  const k = flags.length;
  const kScore = k === 0 ? 1 : k === 1 ? -1 : -2;
  reasons.push({
    score: kScore,
    priority: 3,
    text:
      k === 0
        ? `主用神宫${ysCell.name}未逢时空、击刑、入墓或门迫，根基无重压`
        : `主用神宫${ysCell.name}命中${flags.join('、')}（共 ${k} 项），推进易受牵扯`,
  });

  // 4. 主客生克
  const targetCell = category === 'decision' || category === 'other' ? hourCell : ysCell;
  const targetLabel = category === 'decision' || category === 'other' ? '时干宫' : '主用神宫';
  const aWx = dayCell.wuxing;
  const bWx = targetCell.wuxing;
  let relScore = 0;
  let relText = `日干宫（${dayCell.name}）与${targetLabel}（${targetCell.name}）五行关系平和`;
  if (dayPalace === targetCell.luoshu || aWx === bWx) {
    relScore = 1;
    relText = `日干与所问之事同落${dayCell.name}（比和），自身与事体力量相当`;
  } else if (WX_GENERATES[aWx] === bWx || WX_GENERATES[bWx] === aWx) {
    relScore = 1;
    relText = `日干宫（${dayCell.name}）与${targetLabel}（${targetCell.name}）五行相生，彼此有生扶之力`;
  } else if (WX_RESTRICTS[aWx] === bWx || WX_RESTRICTS[bWx] === aWx) {
    relScore = -1;
    relText = `日干宫（${dayCell.name}）与${targetLabel}（${targetCell.name}）五行相克，主客存在拉扯消耗`;
  }
  reasons.push({ score: relScore, priority: 4, text: relText });

  const total = reasons.reduce((acc, r) => acc + r.score, 0);
  const level: QimenStanceLevel = total >= 2 ? 'favorable' : total <= -2 ? 'cautious' : 'neutral';
  const label: QimenStanceLabel = level === 'favorable' ? '偏顺' : level === 'cautious' ? '偏阻' : '中性';

  // 首条依据严格与三档方向对齐：偏顺只取 score>=0（优先正分，无正分则取平和 0 分项，绝不放凶标签），
  // 偏阻只取 score<=0（同理），中性优先取 0 分平和项，再以温和加/减分项补足 3 条。
  const ordered: string[] = [];
  const pushText = (t: string) => {
    if (t && !ordered.includes(t)) ordered.push(t);
  };

  const positive = reasons.filter((r) => r.score > 0).sort((a, b) => b.score - a.score || a.priority - b.priority);
  const negative = reasons.filter((r) => r.score < 0).sort((a, b) => a.score - b.score || a.priority - b.priority);
  const zeros = reasons.filter((r) => r.score === 0).sort((a, b) => a.priority - b.priority);

  if (level === 'favorable') {
    for (const r of [...positive, ...zeros, ...negative]) pushText(r.text);
  } else if (level === 'cautious') {
    for (const r of [...negative, ...zeros, ...positive]) pushText(r.text);
  } else {
    for (const r of [...zeros, ...positive, ...negative]) pushText(r.text);
  }

  return {
    level,
    label,
    reasons: [ordered[0]!, ordered[1]!, ordered[2]!],
  };
}
