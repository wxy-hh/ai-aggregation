/**
 * transit-selection.ts —— 星座寰宇 · 本周行运筛选（ADR-0095 D3）
 *
 * 行运事实层已给出真实最小偏差 minOrb（黄金分割精搜）与 peakAt 峰值时刻，
 * 本模块只按真实 minOrb 排序、去重与控制月亮席位，不再用「时长 × 日均运动」估算。
 *
 * 排序规则：
 * - 主排序 minOrb 升序（越接近精确越靠前）；
 * - minOrb 差 ≤0.3° 时：慢行星（木/土/天/海/冥）优先于个人星，非月亮优先于月亮。
 * 席位规则：
 * - selectActiveTransits(facts, { limit })：供提示词取前 limit 条（默认 8），月亮最多 2 条；
 * - selectDisplayTransits(facts)：供首屏展示取 Top 5，月亮最多 1 席
 *   （先取非月亮前 4 席 + 最紧的 1 条月亮，无月亮则取非月亮前 5 席），合并后按主排序重排。
 */

import type { AstrologyChartFacts, PlanetBody, TransitFact } from './chart-facts';
import { transitRefKey } from './interpretation';

/** 单条入选行运（携带完整 TransitFact 与引用键） */
export interface SelectedTransit {
  refKey: string;
  fact: TransitFact;
  /** 本周内最接近精确成相的最小偏差（度，来自事实层 minOrb） */
  orb: number;
}

/** 提示词里最多带入的行运条数 */
export const MAX_PROMPT_TRANSITS = 8;

/** 首屏展示最多带入的行运条数 */
const MAX_DISPLAY_TRANSITS = 5;

const SLOW_BODIES = new Set<PlanetBody>(['jupiter', 'saturn', 'uranus', 'neptune', 'pluto']);

/** 主排序：minOrb 升序；差 ≤0.3° 时慢行星优先、非月亮优先；再按 refKey 字典序稳定收尾 */
function compareSelected(a: SelectedTransit, b: SelectedTransit): number {
  if (Math.abs(a.orb - b.orb) <= 0.3) {
    const aSlow = SLOW_BODIES.has(a.fact.transitingBody);
    const bSlow = SLOW_BODIES.has(b.fact.transitingBody);
    if (aSlow !== bSlow) return aSlow ? -1 : 1;
    const aMoon = a.fact.transitingBody === 'moon';
    const bMoon = b.fact.transitingBody === 'moon';
    if (aMoon !== bMoon) return aMoon ? 1 : -1;
  }
  if (a.orb !== b.orb) return a.orb - b.orb;
  return a.refKey < b.refKey ? -1 : a.refKey > b.refKey ? 1 : 0; // qa-mutate-ignore: refKey 已经 Map 去重两两不等，不等字符串比较中 < 与 <=、> 与 >= 等价
}

/** 按 refKey 去重保留 minOrb 最小的一条并按主排序排列 */
function dedupeAndSort(facts: AstrologyChartFacts): SelectedTransit[] {
  const deduped = new Map<string, SelectedTransit>();
  for (const fact of facts.transits) {
    const refKey = transitRefKey(fact);
    const existing = deduped.get(refKey);
    if (!existing || fact.minOrb < existing.orb) {
      deduped.set(refKey, { refKey, fact, orb: fact.minOrb });
    }
  }
  return [...deduped.values()].sort(compareSelected);
}

/** 提示词筛选：同键去重 + 主排序 + 前 limit 条（月亮最多 2 席，缺额由其余星体补足到 limit） */
export function selectActiveTransits(
  facts: AstrologyChartFacts,
  options: { limit?: number } = {}
): SelectedTransit[] {
  const limit = Math.max(0, options.limit ?? MAX_PROMPT_TRANSITS);
  if (limit === 0) return [];
  const sorted = dedupeAndSort(facts);
  const nonMoon = sorted.filter((s) => s.fact.transitingBody !== 'moon');
  const moon = sorted.filter((s) => s.fact.transitingBody === 'moon');
  // 月亮最多占 2 席：先取 moon 前 2 条与非月亮合并，再按主排序截断到 limit（仍保证月亮 ≤2）
  const moonPool = moon.slice(0, Math.min(2, limit));
  const picked: SelectedTransit[] = [];
  const moonKeys = new Set(moonPool.map((m) => m.refKey));
  let moonCount = 0;
  // 候选全集为 nonMoon + 允许的 moonPool，按主排序依次拿，直到拿满 limit 且月亮 ≤2
  const pool = [...nonMoon, ...moonPool].sort(compareSelected);
  for (const item of pool) {
    if (picked.length >= limit) break;
    if (item.fact.transitingBody === 'moon') {
      if (moonCount >= 2 || !moonKeys.has(item.refKey)) continue;
      moonCount++;
    }
    picked.push(item);
  }
  // 若 limit > 非月亮+2 导致 moonPool 不足，已由 pool 内全部 moonPool 补足
  return picked.slice(0, limit);
}

/** 首屏展示 Top 5：非月亮前 4 条 + 最紧的 1 条月亮（无月亮则非月亮补足 5 条），合并后按主排序重排 */
export function selectDisplayTransits(facts: AstrologyChartFacts): SelectedTransit[] {
  const sorted = dedupeAndSort(facts);
  const nonMoon = sorted.filter((s) => s.fact.transitingBody !== 'moon');
  const moon = sorted.filter((s) => s.fact.transitingBody === 'moon');
  if (moon.length === 0) {
    return nonMoon.slice(0, MAX_DISPLAY_TRANSITS).sort(compareSelected);
  }
  const merged = [...nonMoon.slice(0, MAX_DISPLAY_TRANSITS - 1), moon[0]];
  return merged.sort(compareSelected);
}
