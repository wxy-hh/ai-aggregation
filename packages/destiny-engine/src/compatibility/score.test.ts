import { describe, expect, it } from 'vitest';
import {
  buildScoreBasis,
  computeRelationBias,
  computeRelationFeelScore,
  extractChartSignals,
  calibrateScore,
} from './score';
import type { CompatibilityChartFacts } from '@repo/shared/compatibility-contract';

function makeFacts(score = 70): CompatibilityChartFacts {
  return {
    self: {
      name: '甲',
      dayMaster: '乙',
      dayMasterElement: '木',
      pillars: [
        { label: '年柱', name: '癸酉', stem: '癸', branch: '酉', element: '水' },
        { label: '日柱', name: '乙卯', stem: '乙', branch: '卯', element: '木' },
      ],
      elements: [
        { key: 'wood', label: '木', value: 22 },
        { key: 'metal', label: '金', value: 50 },
        { key: 'water', label: '水', value: 10 },
        { key: 'fire', label: '火', value: 12 },
        { key: 'earth', label: '土', value: 6 },
      ],
    },
    partner: {
      name: '乙',
      dayMaster: '壬',
      dayMasterElement: '水',
      pillars: [
        { label: '年柱', name: '乙亥', stem: '乙', branch: '亥', element: '木' },
        { label: '日柱', name: '壬申', stem: '壬', branch: '申', element: '水' },
      ],
      elements: [
        { key: 'wood', label: '木', value: 23 },
        { key: 'metal', label: '金', value: 28 },
        { key: 'water', label: '水', value: 24 },
        { key: 'fire', label: '火', value: 12 },
        { key: 'earth', label: '土', value: 13 },
      ],
      hasHourPillar: true,
    },
    completeness: { self: 'full', partner: 'full', labels: [] },
    score,
    scoreBand: 'mid',
    scoreHints: [],
  };
}

describe('computeRelationFeelScore（ADR-0093 不含六维加权）', () => {
  it('只由命盘底分与视角修正计算：blended = base + bias × 0.7，score = calibrateScore(blended)', () => {
    const facts = makeFacts(70);
    for (const rel of ['romance', 'marriage', 'friendship', 'partnership'] as const) {
      const feel = computeRelationFeelScore(facts, rel);
      expect(feel.breakdown.base).toBe(70);
      expect(feel.breakdown.blended).toBeCloseTo(70 + feel.bias * 0.7, 6);
      expect(feel.score).toBe(calibrateScore(feel.breakdown.blended));
      expect(['high', 'mid', 'low']).toContain(feel.scoreBand);
      expect((feel as Record<string, unknown>).dimAverage).toBeUndefined();
    }
  });

  it('同输入完全确定；即使 facts 额外携带 dimensions 字段也不影响分数', () => {
    const facts = makeFacts(66);
    const withExtra = { ...facts, dimensions: [{ key: 'alignment', value: 99 }] };
    const a = computeRelationFeelScore(facts, 'partnership');
    const b = computeRelationFeelScore(withExtra, 'partnership');
    expect(a).toEqual(b);
  });

  it('分数始终在 30–90 展示区间，四视角偏置各自落在 ±22 内', () => {
    for (const base of [0, 28, 50, 70, 92, 100]) {
      for (const rel of ['romance', 'marriage', 'friendship', 'partnership'] as const) {
        const feel = computeRelationFeelScore(makeFacts(base), rel);
        expect(feel.score).toBeGreaterThanOrEqual(30);
        expect(feel.score).toBeLessThanOrEqual(90);
        expect(Math.abs(feel.bias)).toBeLessThanOrEqual(22);
      }
    }
  });
});

describe('extractChartSignals / computeRelationBias', () => {
  it('同日主信号与地支重叠数提取准确，偏置计算为有限数', () => {
    const facts = makeFacts(70);
    const sig = extractChartSignals(facts);
    expect(sig.sameDayMaster).toBe(false);
    expect(sig.partnerHasHour).toBe(true);
    expect(sig.completeness).toBe(1);
    for (const r of ['romance', 'marriage', 'friendship', 'partnership'] as const) {
      expect(Number.isFinite(computeRelationBias(r, sig))).toBe(true);
    }
  });
});

describe('buildScoreBasis（无六维加权，算式与展示分自洽）', () => {
  it('三条依据依次为命盘底分、视角适配值与展示分映射，且不含「六维加权」「32%」「68%」', () => {
    for (const rel of ['romance', 'marriage', 'friendship', 'partnership'] as const) {
      const facts = makeFacts(75);
      const feel = computeRelationFeelScore(facts, rel);
      const basis = buildScoreBasis(facts, rel, feel);
      expect(basis.basisLines).toHaveLength(3);
      expect(basis.basisLines[0]).toContain('命盘底分 75');
      expect(basis.basisLines[1]).toContain('视角适配值');
      expect(basis.basisLines[2]).toContain(`展示分 ${feel.score}`);
      expect(basis.basePart).toBe(calibrateScore(75));
      const joined = basis.basisLines.join('\n');
      expect(joined).not.toContain('六维加权');
      expect(joined).not.toContain('32%');
      expect(joined).not.toContain('68%');
      expect('dimPart' in basis).toBe(false);
    }
  });
});
