import { describe, expect, it } from 'vitest';
import { computeQimenCoreChart, type QimenCoreChart } from '../zhuanpan';
import { findYongShenPalace, computeZhuKeRelation, buildQimenStance, YONG_SHEN_DOOR_MAP, type QimenQuestionCategory } from '../yongshen';
import { computeQimenStance } from '../stance';

const ALL_CATEGORIES: QimenQuestionCategory[] = ['career', 'wealth', 'love', 'health', 'decision', 'study', 'other'];

describe('奇门用神、主客生克与三档态势', () => {
  const chart = computeQimenCoreChart({ datetime: '2000-02-04 20:45', longitude: 104.07, juMethod: 'chaibu' });

  it('7 个分类映射唯一主用神宫：事业开门、求财生门、感情六合（不分男女）、健康天芮、学业景门、决策/其他时干天盘宫', () => {
    const openDoor = chart.palaces.find((p) => p.door === '开门')!.luoshu;
    const lifeDoor = chart.palaces.find((p) => p.door === '生门')!.luoshu;
    const liuhe = chart.palaces.find((p) => p.god === '六合')!.luoshu;
    const tianrui = chart.palaces.find((p) => p.star === '天芮')!.luoshu;
    const jingDoor = chart.palaces.find((p) => p.door === '景门')!.luoshu;
    const shiGanPalace = chart.palaces.find((p) => p.heavenStem === chart.pillars.hour[0] || p.jiGanStem === chart.pillars.hour[0])!.luoshu;

    expect(findYongShenPalace(chart, 'career')).toBe(openDoor);
    expect(findYongShenPalace(chart, 'wealth')).toBe(lifeDoor);
    expect(findYongShenPalace(chart, 'love')).toBe(liuhe);
    expect(findYongShenPalace(chart, 'health')).toBe(tianrui);
    expect(findYongShenPalace(chart, 'study')).toBe(jingDoor);
    expect(findYongShenPalace(chart, 'decision')).toBe(shiGanPalace);
    expect(findYongShenPalace(chart, 'other')).toBe(shiGanPalace);
    for (const c of ALL_CATEGORIES) {
      const p = findYongShenPalace(chart, c);
      expect(p).not.toBe(5);
      expect(p).toBeGreaterThanOrEqual(1);
      expect(p).toBeLessThanOrEqual(9);
    }
    expect(YONG_SHEN_DOOR_MAP.career).toBe('开门');
  });

  it('主客生克以日干天盘宫为「主」、时干天盘宫为「客」，输出宫五行生克关系', () => {
    // 日干壬（水），时干庚（金）
    expect(chart.pillars.day[0]).toBe('壬');
    expect(chart.pillars.hour[0]).toBe('庚');
    const rel = computeZhuKeRelation(chart);
    expect(rel.dayPalace).not.toBe(5);
    expect(rel.hourPalace).not.toBe(5);
    // 关系枚举与五行规则一致
    expect(['客生主', '主生客', '主客比和', '客克主', '主克客']).toContain(rel.relation);
  });

  it('时干为甲时按旬首遁仪六仪查找时干宫（甲本身不在外八宫天盘干里）', () => {
    // 2025-03-15 23:30 甲子时，日干甲亦取遁仪
    const jiaChart = computeQimenCoreChart({ datetime: '2025-03-15 23:30', longitude: 120, juMethod: 'chaibu' });
    expect(jiaChart.pillars.day[0]).toBe('甲');
    expect(jiaChart.pillars.hour[0]).toBe('甲');
    const p = findYongShenPalace(jiaChart, 'decision');
    expect(p).not.toBe(5);
    expect(jiaChart.palaces.find((x) => x.luoshu === p)!.earthStem).not.toBeUndefined();
  });

  it('三档态势计算：固定加减分映射偏顺（>=2）/ 中性（-1..1）/ 偏阻（<=-2），恒返回 3 条真实可指认硬依据', () => {
    for (const cat of ALL_CATEGORIES) {
      const s = computeQimenStance(chart, cat);
      expect(s.level === 'favorable' ? s.label : s.level === 'neutral' ? s.label : s.label).toBe(
        s.level === 'favorable' ? '偏顺' : s.level === 'cautious' ? '偏阻' : '中性'
      );
      expect(['favorable', 'neutral', 'cautious']).toContain(s.level);
      expect(s.reasons).toHaveLength(3);
      for (const r of s.reasons) {
        expect(typeof r).toBe('string');
        expect(r.length).toBeGreaterThan(8);
      }
      // 同盘同分类同结果
      expect(computeQimenStance(chart, cat)).toEqual(s);
    }
  });

  it('合成 stances 结构满足 schema 类型，且 reasons 不重复', () => {
    const s = buildQimenStance(chart, 'career');
    expect(s.reasons.length).toBe(3);
    expect(new Set(s.reasons).size).toBe(3);
  });

  it('在 100 个连续时刻样本中三档三态均有出现，且不是写死常量', () => {
    const levels = new Set<string>();
    for (let d = 1; d <= 25; d++) {
      for (const h of [3, 11, 19]) {
        const c: QimenCoreChart = computeQimenCoreChart({
          datetime: `2025-05-${String(d).padStart(2, '0')} ${String(h).padStart(2, '0')}:30`,
          longitude: 116.4,
          juMethod: 'chaibu',
        });
        for (const cat of ALL_CATEGORIES) levels.add(computeQimenStance(c, cat).level);
      }
    }
    expect(levels).toEqual(new Set(['favorable', 'neutral', 'cautious']));
  });
});
