import { describe, expect, it } from 'vitest';
import type { RelationType } from '@repo/shared';
import { DIMENSIONS_BY_RELATION } from '@/app/destiny/_components/compatibility/constants';
import { COMPAT_CORPUS } from './corpus';

const RELATIONS: RelationType[] = ['romance', 'marriage', 'friendship', 'partnership'];
const LEVELS = ['strong', 'steady', 'caution'] as const;

const charLen = (s: string) => [...s].length;

function checkLength(text: string, min: number, max: number) {
  expect(charLen(text), `字数越界: ${text}`).toBeGreaterThanOrEqual(min);
  expect(charLen(text), `字数越界: ${text}`).toBeLessThanOrEqual(max);
}

describe('合盘服务端断语库（72 条六维依据与视角文案池）', () => {
  it('72 条六维依据完整覆盖 4 视角 × 6 维 × 3 档且键名与维度表一致', () => {
    let count = 0;
    for (const rel of RELATIONS) {
      const dimKeys = DIMENSIONS_BY_RELATION[rel].map((d) => d.key).sort();
      expect(Object.keys(COMPAT_CORPUS.dimensionNotes[rel]).sort()).toEqual(dimKeys);
      for (const key of dimKeys) {
        for (const level of LEVELS) {
          const note = COMPAT_CORPUS.dimensionNotes[rel][key]?.[level];
          expect(typeof note).toBe('string');
          count += 1;
        }
      }
    }
    expect(count).toBe(72);
  });

  it('72 条依据字数在 18–32 字、单句且不写档位词与分数', () => {
    for (const rel of RELATIONS) {
      const seen = new Set<string>();
      for (const dim of DIMENSIONS_BY_RELATION[rel]) {
        for (const level of LEVELS) {
          const note = COMPAT_CORPUS.dimensionNotes[rel][dim.key][level];
          checkLength(note, 18, 32);
          expect(note.includes('较强')).toBe(false);
          expect(note.includes('平稳')).toBe(false);
          expect(note.includes('需留意')).toBe(false);
          expect(/\d/.test(note)).toBe(false);
          // 单句：仅末尾一个句号
          expect(note.endsWith('。')).toBe(true);
          expect(note.slice(0, -1).includes('。')).toBe(false);
          // 同一视角内六维同档依据不整句重复（这里查同视角跨档位无完全重复）
          if (seen.has(note)) {
            expect(seen.has(note)).toBe(false);
          }
          seen.add(note);
        }
      }
    }
  });

  it('一句话总结 40–58 字不超 2 句且四视角互不相同', () => {
    for (const rel of RELATIONS) {
      for (const band of ['high', 'mid', 'low'] as const) {
        const text = COMPAT_CORPUS.lib[rel].oneLiner[band];
        checkLength(text, 40, 58);
        const periodCount = [...text].filter((ch) => ch === '。').length;
        expect(periodCount).toBeLessThanOrEqual(2);
      }
      const all = Object.values(COMPAT_CORPUS.lib[rel].oneLiner);
      expect(new Set(all).size).toBe(3);
    }
  });

  it('需求、吸引、摩擦、节奏、行动、免责全部满足定稿字数区间', () => {
    for (const rel of RELATIONS) {
      const pool = COMPAT_CORPUS.lib[rel];
      expect(pool.needsPool).toHaveLength(4);
      for (const item of pool.needsPool) {
        for (const side of [item.self, item.partner]) {
          checkLength(side.text, 14, 24);
          expect(side.text.startsWith('希望')).toBe(true);
          checkLength(side.why, 22, 40);
        }
      }
      for (const item of pool.attractionsPool) {
        checkLength(item.title, 4, 10);
        checkLength(item.detail, 35, 60);
      }
      for (const item of pool.frictionsPool) {
        checkLength(item.trigger, 8, 20);
        checkLength(item.reaction, 15, 32);
        checkLength(item.action, 22, 44);
      }
      expect(pool.rhythm.map((r) => r.when)).toEqual(['近1-2个月', '第3-6个月', '下半年']);
      expect(pool.rhythm.map((r) => r.tone)).toEqual(['warm', 'patience', 'advance']);
      for (const node of pool.rhythm) checkLength(node.advice, 30, 55);
      for (const item of pool.weeklyActionsPool) checkLength(item.text, 24, 44);
    }
    expect(COMPAT_CORPUS.disclaimers).toHaveLength(2);
    for (const d of COMPAT_CORPUS.disclaimers) checkLength(d, 40, 50);
  });

  it('全部断语与依据不含任何禁用词（含单字死/亡、喜忌与内部变量名）', () => {
    const collectStrings = (v: unknown): string[] => {
      if (typeof v === 'string') return [v];
      if (Array.isArray(v)) return v.flatMap(collectStrings);
      if (v && typeof v === 'object') return Object.values(v).flatMap(collectStrings);
      return [];
    };
    const corpusTexts = [
      ...collectStrings(COMPAT_CORPUS.lib),
      ...collectStrings(COMPAT_CORPUS.dimensionNotes),
      ...COMPAT_CORPUS.disclaimers,
    ];
    const banned = [
      '改运', '化解', '注定', '算命', '占卜', '必定', '一定会', '绝对', '死', '亡', '绝症', '癌',
      '血光', '牢狱', '转运', '消灾', '绝配', '必然分开', '正缘', '劫缘', '一定会结婚', '一定会分手',
      '天生一对', '相克', '喜神', '忌神', '仇神', '喜用', '克你', '旺你', '克夫', '克妻', '离婚',
      '走好运', '走坏运', '吉年', '凶年', '大吉', '大凶', '必发', '必亏', 'scoreBand', 'scoreHints',
      'disease', 'medicine', 'reasoning',
    ];
    // 与库内自带禁用词清单保持一致
    for (const b of banned) expect(COMPAT_CORPUS.bannedWords).toContain(b);
    const hits: string[] = [];
    for (const text of corpusTexts) {
      for (const word of COMPAT_CORPUS.bannedWords) {
        if (text.includes(word)) hits.push(`${word} in ${text}`);
      }
      // 额外拦截「喜+五行」「忌+五行」组合与神煞名
      if (/[喜忌][金木水火土]/.test(text)) hits.push(`喜忌组合 in ${text}`);
      if (/桃花|孤辰|寡宿|羊刃|天乙|文昌|驿马|华盖|将星|魁罡/.test(text)) hits.push(`神煞 in ${text}`);
    }
    expect(hits).toEqual([]);
  });
});
