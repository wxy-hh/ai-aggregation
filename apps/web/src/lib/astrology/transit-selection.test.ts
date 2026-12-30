/**
 * transit-selection.test.ts —— 星座寰宇 · 本周行运筛选（ADR-0095 D3）
 *
 * 锁定：按真实 minOrb 主排序（差 ≤0.3° 时慢行星优先、非月亮优先），同键只留最紧一条；
 * 展示列表 Top 5 且月亮最多 1 席；copilot 列表 limit 口径同样控制月亮 ≤2 席；
 * 旧估算导出 TRANSIT_DAILY_MOTION / estimateTransitTightness 不再存在。
 */

import { describe, expect, it } from 'vitest';
import {
  computeChartFacts,
} from '@repo/destiny-engine/astrology/engine';
import type { AstrologyChartFacts, PlanetBody, TransitFact } from '@repo/destiny-engine/astrology';
import { SAMPLE_PROFILE_ACCURATE } from './sample-chart';
import * as transitSelection from '@repo/destiny-engine/astrology';
import { MAX_PROMPT_TRANSITS, selectActiveTransits, selectDisplayTransits } from '@repo/destiny-engine/astrology';

const WEEK_START = Date.parse('2026-08-31T00:00:00Z');
const WINDOW = { weekStartMs: WEEK_START, weekEndMs: WEEK_START + 7 * 86400000 };

function transit(
  partial: Partial<TransitFact> & Pick<TransitFact, 'transitingBody' | 'natalTarget'>
): TransitFact {
  return {
    startsAt: new Date(WEEK_START).toISOString(),
    endsAt: new Date(WEEK_START + 3600000).toISOString(),
    peakAt: new Date(WEEK_START + 1800000).toISOString(),
    minOrb: 0.5,
    exact: false,
    phase: 'applying',
    aspect: 'conjunction',
    theme: '主题',
    ...partial,
  };
}

function factsWith(transits: TransitFact[]): AstrologyChartFacts {
  return { ...computeChartFacts(SAMPLE_PROFILE_ACCURATE), transits };
}

describe('导出清理与真实 minOrb 排序', () => {
  it('不再导出估算用的 TRANSIT_DAILY_MOTION 与 estimateTransitTightness', () => {
    expect('TRANSIT_DAILY_MOTION' in transitSelection).toBe(false);
    expect('estimateTransitTightness' in transitSelection).toBe(false);
  });

  it('minOrb 主排序；minOrb 差 ≤0.3° 时慢行星优先于个人星、非月亮优先于月亮', () => {
    const list = [
      transit({ transitingBody: 'moon', natalTarget: 'sun', minOrb: 0.2 }),
      transit({ transitingBody: 'venus', natalTarget: 'mars', minOrb: 0.25 }),
      transit({ transitingBody: 'saturn', natalTarget: 'jupiter', minOrb: 0.35, aspect: 'trine' }),
      transit({ transitingBody: 'pluto', natalTarget: 'venus', minOrb: 0.05 }),
    ];
    const selected = selectActiveTransits(factsWith(list), { limit: 8 });
    expect(selected.map((s) => s.fact.transitingBody)).toEqual(['pluto', 'saturn', 'venus', 'moon']);
    expect(selected[0].orb).toBe(0.05);
    expect(selected[0].fact.peakAt).toBeDefined();
  });

  it('同一行运键只保留 minOrb 最小的一条', () => {
    const list = [
      transit({ transitingBody: 'mars', natalTarget: 'sun', minOrb: 1.8 }),
      transit({ transitingBody: 'mars', natalTarget: 'sun', minOrb: 0.4 }),
    ];
    const selected = selectActiveTransits(factsWith(list), { limit: 8 });
    expect(selected).toHaveLength(1);
    expect(selected[0].refKey).toBe('transit:mars:conjunction:sun');
    expect(selected[0].orb).toBe(0.4);
  });
});

describe('展示与提示词条数控制', () => {
  it('selectDisplayTransits：Top 5 且月亮最多 1 席；无月亮时非月亮补足 5 席；月亮再紧也不挤掉第 4 个非月亮', () => {
    const list = [
      transit({ transitingBody: 'moon', natalTarget: 'sun', minOrb: 0.01, aspect: 'square' }),
      transit({ transitingBody: 'mars', natalTarget: 'sun', minOrb: 0.3 }),
      transit({ transitingBody: 'venus', natalTarget: 'moon', minOrb: 0.5 }),
      transit({ transitingBody: 'jupiter', natalTarget: 'mercury', minOrb: 0.8 }),
      transit({ transitingBody: 'saturn', natalTarget: 'venus', minOrb: 1.2 }),
      transit({ transitingBody: 'pluto', natalTarget: 'mars', minOrb: 1.5 }),
    ];
    const display = selectDisplayTransits(factsWith(list));
    expect(display).toHaveLength(5);
    expect(display.filter((d) => d.fact.transitingBody === 'moon')).toHaveLength(1);
    expect(display.filter((d) => d.fact.transitingBody !== 'moon')).toHaveLength(4);

    const noMoon = selectDisplayTransits(factsWith(list.filter((t) => t.transitingBody !== 'moon')));
    expect(noMoon).toHaveLength(5);
    expect(noMoon.every((t) => t.fact.transitingBody !== 'moon')).toBe(true);
  });

  it('copilot 口径：limit 8 时最多取前 8 条且月亮 ≤2 条；limit 0 返回空数组', () => {
    const moons: TransitFact[] = Array.from({ length: 6 }, (_, i) =>
      transit({ transitingBody: 'moon', natalTarget: (['sun', 'mercury', 'venus', 'mars', 'jupiter', 'saturn'] as PlanetBody[])[i], minOrb: 0.05 * i })
    );
    const others = [
      transit({ transitingBody: 'sun', natalTarget: 'mars', minOrb: 1.5 }),
      transit({ transitingBody: 'venus', natalTarget: 'saturn', minOrb: 1.8 }),
      transit({ transitingBody: 'mars', natalTarget: 'pluto', minOrb: 2.1 }),
    ];
    const selected = selectActiveTransits(factsWith([...moons, ...others]), { limit: MAX_PROMPT_TRANSITS });
    expect(selected.length).toBeLessThanOrEqual(8);
    expect(selected.filter((s) => s.fact.transitingBody === 'moon').length).toBeLessThanOrEqual(2);
    expect(MAX_PROMPT_TRANSITS).toBe(8);
    expect(selectActiveTransits(factsWith(moons), { limit: 0 })).toEqual([]);
  });
});

describe('行运筛选排序临界值精确断言（变异真杀）', () => {
  it('minOrb 差恰为 0.3 时仍走慢行星优先（0.3 与 0 之浮点差判定）：jupiter 先于 mars', () => {
    // 慢行星 jupiter 的 orb 反而更大（0.3），快行星 mars orb=0；差恰 0.3 时靠慢行星优先把 jupiter 排前
    const slow = transit({ transitingBody: 'jupiter', natalTarget: 'sun', minOrb: 0.3, aspect: 'trine' });
    const fast = transit({ transitingBody: 'mars', natalTarget: 'venus', minOrb: 0, aspect: 'trine' });
    const list = selectActiveTransits(factsWith([fast, slow]), { limit: 5 });
    const keys = list.map((x) => x.refKey);
    expect(keys.indexOf('transit:jupiter:trine:sun')).toBeLessThan(keys.indexOf('transit:mars:trine:venus'));
  });

  it('orb 差超过 0.3 且 a.orb !== b.orb 时按 orb 升序而非 refKey 字典序', () => {
    // mars refKey 字典序大于 jupiter，但 mars orb 0.8 < jupiter orb 1.2（差 0.4 > 0.3）
    const j = transit({ transitingBody: 'jupiter', natalTarget: 'sun', minOrb: 1.2, aspect: 'square' });
    const m = transit({ transitingBody: 'mars', natalTarget: 'venus', minOrb: 0.8, aspect: 'square' });
    const list = selectActiveTransits(factsWith([j, m]), { limit: 5 });
    const keys = list.map((x) => x.refKey);
    expect(keys).toEqual(['transit:mars:square:venus', 'transit:jupiter:square:sun']);
  });

  it('同 refKey 去重保留 minOrb 最小的一条（先大后小覆盖，先小后大不覆盖）', () => {
    const big = transit({ transitingBody: 'mars', natalTarget: 'venus', minOrb: 2.0, aspect: 'square', theme: '大偏差' });
    const small = transit({ transitingBody: 'mars', natalTarget: 'venus', minOrb: 0.4, aspect: 'square', theme: '小偏差' });
    const a = selectActiveTransits(factsWith([big, small]), { limit: 5 });
    expect(a).toHaveLength(1);
    expect(a[0].orb).toBe(0.4);
    expect(a[0].fact.theme).toBe('小偏差');

    const b = selectActiveTransits(factsWith([small, big]), { limit: 5 });
    expect(b).toHaveLength(1);
    expect(b[0].orb).toBe(0.4);
    expect(b[0].fact.theme).toBe('小偏差');
  });
});

describe('同 refKey 且 minOrb 相等时不覆盖先者（L55 <-><= 真杀）', () => {
  it('后一条 minOrb 等于先者时不替换先者对象', () => {
    const first = transit({ transitingBody: 'mars', natalTarget: 'venus', minOrb: 0.4, aspect: 'square', theme: '先入库的主题' });
    const second = transit({ transitingBody: 'mars', natalTarget: 'venus', minOrb: 0.4, aspect: 'square', theme: '后到的同偏差主题' });
    const out = selectActiveTransits(factsWith([first, second]), { limit: 5 });
    expect(out).toHaveLength(1);
    expect(out[0].fact.theme).toBe('先入库的主题');
  });
});
