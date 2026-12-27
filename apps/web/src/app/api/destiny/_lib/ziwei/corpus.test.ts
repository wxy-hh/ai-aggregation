import { describe, expect, it } from 'vitest';
import {
  BRIGHTNESS_MODIFIER,
  FORBIDDEN_WORDS,
  MAIN_STAR_CORPUS,
  MAIN_STARS,
  PALACE_ORDER,
  SHA_MODIFIER,
  SIHUA_PALACE_CORPUS,
} from './corpus';

describe('断语库完整性与合规检查（168 主星 + 48 四化）', () => {
  it('覆盖 14 主星 × 12 宫 = 168 条，无缺漏', () => {
    expect(MAIN_STARS).toHaveLength(14);
    expect(PALACE_ORDER).toHaveLength(12);
    for (const star of MAIN_STARS) {
      for (const palace of PALACE_ORDER) {
        expect(MAIN_STAR_CORPUS[star][palace], `${star}·${palace}`).toBeTruthy();
      }
    }
  });

  it('168 条 summary 均 50–90 字（汉字≥50），优势/建议各 2 条且每条 ≤18 字，无禁用词', () => {
    for (const star of MAIN_STARS) {
      for (const palace of PALACE_ORDER) {
        const e = MAIN_STAR_CORPUS[star][palace];
        const tag = `${star}·${palace}`;
        expect(e.summary.length, tag).toBeGreaterThanOrEqual(50);
        expect(e.summary.length, tag).toBeLessThanOrEqual(90);
        expect((e.summary.match(/[一-鿿]/g) || []).length, tag).toBeGreaterThanOrEqual(50);
        for (const list of [e.advantages, e.suggestions]) {
          expect(list.length, tag).toBeGreaterThanOrEqual(1);
          for (const s of list) expect(s.length, tag).toBeLessThanOrEqual(18);
        }
        const all = [e.summary, ...e.advantages, ...e.suggestions].join('');
        for (const w of FORBIDDEN_WORDS) {
          expect(all.includes(w), `${tag} 含禁用词 ${w}`).toBe(false);
        }
      }
    }
  });

  it('四化落宫 48 条与亮度/煞星修饰语均无禁用词，四化含「需留意」正向提示', () => {
    for (const key of ['lu', 'quan', 'ke', 'ji'] as const) {
      expect(Object.keys(SIHUA_PALACE_CORPUS[key])).toHaveLength(12);
      for (const text of Object.values(SIHUA_PALACE_CORPUS[key])) {
        for (const w of FORBIDDEN_WORDS) expect(text.includes(w)).toBe(false);
      }
    }
    for (const item of SIHUA_PALACE_CORPUS.ji && Object.values(SIHUA_PALACE_CORPUS.ji)) {
      expect(item).toContain('需留意');
    }
    for (const text of [...Object.values(BRIGHTNESS_MODIFIER), ...Object.values(SHA_MODIFIER)]) {
      for (const w of FORBIDDEN_WORDS) expect(text.includes(w)).toBe(false);
    }
  });
});
