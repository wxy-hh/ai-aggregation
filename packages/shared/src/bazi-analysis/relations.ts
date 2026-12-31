/**
 * 刑冲合害（自研，口径见 spec.md「刑冲合害与神煞」，改口径须记入规格变更）：
 * - 天干五合；地支六合、六冲、六害、相破（子酉、丑辰、寅亥、卯午、巳申、未戌），双向判定
 * - 三合、三会须三支齐全
 * - 相刑：子卯；寅巳申任两支、丑戌未任两支；三支齐记三刑（不再重复记相刑）；辰午酉亥见两个记自刑
 * - 范围：原局四柱之间、大运与原局、流年与原局、流年与大运
 */
import type { BaziPosition, BaziRelation, BaziRelationScope } from '../bazi-analysis-types';

export type GanzhiPoint = { stem: string; branch: string };
export type GanzhiRelationsInput = {
  natal: {
    year: GanzhiPoint;
    month: GanzhiPoint;
    day: GanzhiPoint;
    hour: GanzhiPoint;
  } | null;
  decade?: GanzhiPoint | null;
  annual?: GanzhiPoint | null;
};

type Slot = { position: BaziPosition; stem: string; branch: string };

const STEM_ORDER = ["甲", "乙", "丙", "丁", "戊", "己", "庚", "辛", "壬", "癸"];
function ORDERED_STEM(a: string, b: string): [string, string] {
  return STEM_ORDER.indexOf(a) <= STEM_ORDER.indexOf(b) ? [a, b] : [b, a];
}

const STEM_COMBINE = new Set(['甲己', '己甲', '乙庚', '庚乙', '丙辛', '辛丙', '丁壬', '壬丁', '戊癸', '癸戊']);

const BRANCH_COMBINE = new Set(['子丑', '丑子', '寅亥', '亥寅', '卯戌', '戌卯', '辰酉', '酉辰', '巳申', '申巳', '午未', '未午']);
const BRANCH_CLASH = new Set(['子午', '午子', '丑未', '未丑', '寅申', '申寅', '卯酉', '酉卯', '辰戌', '戌辰', '巳亥', '亥巳']);
const BRANCH_HARM = new Set(['子未', '未子', '丑午', '午丑', '寅巳', '巳寅', '卯辰', '辰卯', '申亥', '亥申', '酉戌', '戌酉']);
const BRANCH_BREAK = new Set(['子酉', '酉子', '丑辰', '辰丑', '寅亥', '亥寅', '卯午', '午卯', '巳申', '申巳', '未戌', '戌未']);

const SAN_HE: Array<[string, string, string, string]> = [
  ['申', '子', '辰', '水'],
  ['寅', '午', '戌', '火'],
  ['巳', '酉', '丑', '金'],
  ['亥', '卯', '未', '木'],
];
const SAN_HUI: Array<[string, string, string, string]> = [
  ['寅', '卯', '辰', '木'],
  ['巳', '午', '未', '火'],
  ['申', '酉', '戌', '金'],
  ['亥', '子', '丑', '水'],
];
const XING_GROUPS: string[][] = [
  ['寅', '巳', '申'],
  ['丑', '戌', '未'],
];

function key2(a: string, b: string): string {
  return a + b;
}

function isXingPair(a: string, b: string): boolean {
  if ((a === '子' && b === '卯') || (a === '卯' && b === '子')) return true;
  if (a === b) return false;
  return XING_GROUPS.some((g) => g.includes(a) && g.includes(b));
}

function isZiXing(a: string, b: string): boolean {
  return a === b && (a === '辰' || a === '午' || a === '酉' || a === '亥');
}

function scopeOf(positions: BaziPosition[]): BaziRelationScope {
  const hasDecade = positions.includes('大运');
  const hasAnnual = positions.includes('流年');
  if (hasDecade && hasAnnual) return '流年大运';
  if (hasDecade) return '大运';
  if (hasAnnual) return '流年';
  return '原局';
}

export function computeGanZhiRelations(input: GanzhiRelationsInput): BaziRelation[] {
  const slots: Slot[] = [];
  if (input.natal) {
    slots.push(
      { position: '年', ...input.natal.year },
      { position: '月', ...input.natal.month },
      { position: '日', ...input.natal.day },
      { position: '时', ...input.natal.hour }
    );
  }
  if (input.decade) slots.push({ position: '大运', ...input.decade });
  if (input.annual) slots.push({ position: '流年', ...input.annual });

  // 每组柱位各记一条：同一干支出现在多处时，下游要能查到具体柱位；显示时用 mergeRelations 合并
  const results: BaziRelation[] = [];

  // 1) 找出所有三支齐的三刑位置组合，用于剔除其内部的「相刑」对
  const tripleXingSlots = new Set<string>();
  for (let i = 0; i < slots.length; i += 1) {
    for (let j = i + 1; j < slots.length; j += 1) {
      for (let k = j + 1; k < slots.length; k += 1) {
        const branches = [slots[i].branch, slots[j].branch, slots[k].branch];
        if (new Set(branches).size !== 3) continue;
        if (XING_GROUPS.some((g) => g.every((b) => branches.includes(b)))) {
          for (const a of [i, j, k]) {
            for (const b of [i, j, k]) {
              if (a !== b) tripleXingSlots.add(`${a}-${b}`);
            }
          }
        }
      }
    }
  }

  // 2) 两两关系（天干五合、地支六合/六冲/六害/相破/相刑/自刑）
  for (let i = 0; i < slots.length; i += 1) {
    for (let j = i + 1; j < slots.length; j += 1) {
      const a = slots[i];
      const b = slots[j];
      const positions: BaziPosition[] = [a.position, b.position];
      const scope = scopeOf(positions);

      if (STEM_COMBINE.has(key2(a.stem, b.stem))) {
        results.push({
          type: '五合',
          scope,
          stems: [a.stem, b.stem],
          branches: [],
          positions,
          text: `${ORDERED_STEM(a.stem, b.stem)[0]}${ORDERED_STEM(a.stem, b.stem)[1]}相合`,
        });
      }

      const bk = key2(a.branch, b.branch);
      if (BRANCH_COMBINE.has(bk)) {
        results.push({ type: '六合', scope, stems: [], branches: [a.branch, b.branch], positions, text: `${a.branch}${b.branch}相合` });
      }
      if (BRANCH_CLASH.has(bk)) {
        results.push({ type: '六冲', scope, stems: [], branches: [a.branch, b.branch], positions, text: `${a.branch}${b.branch}相冲` });
      }
      if (BRANCH_HARM.has(bk)) {
        results.push({ type: '六害', scope, stems: [], branches: [a.branch, b.branch], positions, text: `${a.branch}${b.branch}相害` });
      }
      if (BRANCH_BREAK.has(bk)) {
        results.push({ type: '相破', scope, stems: [], branches: [a.branch, b.branch], positions, text: `${a.branch}${b.branch}相破` });
      }
      if (isZiXing(a.branch, b.branch)) {
        results.push({ type: '自刑', scope, stems: [], branches: [a.branch, b.branch], positions, text: `${a.branch}${b.branch}自刑` });
      } else if (isXingPair(a.branch, b.branch) && !tripleXingSlots.has(`${i}-${j}`)) {
        results.push({ type: '相刑', scope, stems: [], branches: [a.branch, b.branch], positions, text: `${a.branch}${b.branch}相刑` });
      }
    }
  }

  // 3) 三支组合（三合、三会、三刑，须三支齐全）
  for (let i = 0; i < slots.length; i += 1) {
    for (let j = i + 1; j < slots.length; j += 1) {
      for (let k = j + 1; k < slots.length; k += 1) {
        const trio = [slots[i], slots[j], slots[k]];
        const positions = trio.map((s) => s.position);
        const scope = scopeOf(positions);
        const branches = trio.map((s) => s.branch);
        if (new Set(branches).size !== 3) continue;

        const he = SAN_HE.find(([x, y, z]) => branches.includes(x) && branches.includes(y) && branches.includes(z));
        if (he) {
          results.push({
            type: '三合',
            scope,
            stems: [],
            branches: [he[0], he[1], he[2]],
            positions,
            text: `${he[0]}${he[1]}${he[2]}三合${he[3]}局`,
          });
        }
        const hui = SAN_HUI.find(([x, y, z]) => branches.includes(x) && branches.includes(y) && branches.includes(z));
        if (hui) {
          results.push({
            type: '三会',
            scope,
            stems: [],
            branches: [hui[0], hui[1], hui[2]],
            positions,
            text: `${hui[0]}${hui[1]}${hui[2]}三会${hui[3]}方`,
          });
        }
        const xing = XING_GROUPS.find((g) => g.every((b) => branches.includes(b)));
        if (xing) {
          results.push({
            type: '三刑',
            scope,
            stems: [],
            branches: [...xing],
            positions,
            text: `${xing.join('')}三刑`,
          });
        }
      }
    }
  }

  return results;
}

/** 合并后的关系：同一范围、类型、干支组合只留一条，柱位按出现顺序分组列出 */
export type MergedBaziRelation = BaziRelation & {
  /** 每组参与柱位，如 ['年月', '年日'] */
  positionGroups: string[];
};

/** 供展示与追问材料使用：避免同一关系因落在多组柱位而重复成行 */
export function mergeRelations(relations: readonly BaziRelation[]): MergedBaziRelation[] {
  const merged = new Map<string, MergedBaziRelation>();
  for (const r of relations) {
    // 干支顺序随柱位变化（辰戌 / 戌辰），按集合比较
    const key = `${r.scope}|${r.type}|${[...r.stems, ...r.branches].sort().join('')}`;
    const group = r.positions.join('');
    const found = merged.get(key);
    if (found) found.positionGroups.push(group);
    else merged.set(key, { ...r, positionGroups: [group] });
  }
  return [...merged.values()];
}
