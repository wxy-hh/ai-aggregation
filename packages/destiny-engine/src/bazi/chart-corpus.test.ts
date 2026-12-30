/**
 * chart-corpus 单元测试：
 * 1. 固定生辰矩阵（32 组）+ 1000 组确定性批量命例全字段结构、字数、句数、禁用词与顺逆断言检查；
 * 2. 特殊格局（从格/化气格）名称不透出到 headline/description 与亮点标签；
 * 3. 神煞 11 名 + 旬空全覆盖、最坏四柱落点长度、羊刃强弱中和三档、孤辰寡宿合并与劫煞/灾煞零输出；
 * 4. 同输入确定性、四柱两两不同、headline 多样性；
 * 5. regularPatternShortName、coreStructureTag 真值表与 context.ts / lunarYearBaseYear 精确分支断言。
 */
import { describe, expect, it } from 'vitest';
import { computeBaziChart, type BaziChartInput, type TenGodDomainKey } from '@repo/shared/bazi-chart';
import { analyzeBaziChart } from '@repo/shared/bazi-analysis';
import { buildCorpusContext } from './context';
import { BAZI_BANNED_WORDS, buildShenShaNotes, composeChartSections } from './chart-corpus';
import { lunarYearBaseYear } from './compose-report';
import type { CorpusContext } from './corpus-types';

function makeInput(
  year: number,
  month: number,
  day: number,
  hour: number,
  gender: 'male' | 'female' = 'male',
  minute = 20
): BaziChartInput {
  return {
    name: '测试命主',
    gender,
    calendarType: 'solar',
    birthDate: { year, month, day },
    birthTime: { hour: String(hour).padStart(2, '0'), minute: String(minute).padStart(2, '0') },
    location: { name: '上海', lat: 31.2304, lon: 121.4737, timezone: 'Asia/Shanghai' },
  };
}

function makeCtx(input: BaziChartInput, currentYear = 2026): CorpusContext {
  const raw = computeBaziChart(input, { referenceYear: currentYear });
  const basis = { ...raw, analysis: analyzeBaziChart(raw) };
  return buildCorpusContext(basis, currentYear);
}

const charLen = (s: string) => [...s].length;

const EXTRA_BANNED_PATTERNS: readonly (string | RegExp)[] = [
  '喜火', '喜木', '喜土', '喜金', '喜水',
  '忌水', '忌火', '忌木', '忌土', '忌金',
  '仇水', '仇火', '仇木', '仇土', '仇金',
  '大忌', '大吉', '大凶', '吉年', '凶年',
  '好运', '坏运', '走运', '走好运', '走坏运', '必发', '必亏', '破财消灾',
  '穿红', '穿黑', '穿白', '穿绿', '颜色', '方位', '南方', '北方', '东方', '西方',
  '从事金融', '五行属', '适合金融', '喜用', '用神为',
  'disease', 'medicine', 'reasoning', '劫煞', '灾煞',
  '从财', '从杀', '从儿', '从势', '从革', '化土', '化金', '化水', '化木', '化火', '曲直', '炎上', '稼穑', '润下',
];

function collectStrings(value: unknown, path = ''): Array<{ path: string; text: string }> {
  if (typeof value === 'string') return [{ path, text: value }];
  if (Array.isArray(value)) return value.flatMap((item, i) => collectStrings(item, `${path}[${i}]`));
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => collectStrings(v, path ? `${path}.${k}` : k));
  }
  return [];
}

/** 检查禁用词与特殊格局名（除 chartSummary 外所有自然语言输出都不得含特殊格局名） */
function findTextIssues(text: string, contextLabel: string): string[] {
  const issues: string[] = [];
  for (const w of BAZI_BANNED_WORDS) {
    if (text.includes(w)) issues.push(`${contextLabel} 含禁用词「${w}」：${text}`);
  }
  for (const pat of EXTRA_BANNED_PATTERNS) {
    if (typeof pat === 'string') {
      if (text.includes(pat)) issues.push(`${contextLabel} 含禁用表达「${pat}」：${text}`);
    } else if (pat.test(text)) {
      issues.push(`${contextLabel} 匹配禁用模式 ${pat}：${text}`);
    }
  }
  return issues;
}

function assertTextSafe(text: string, contextLabel: string): void {
  expect(findTextIssues(text, contextLabel)).toEqual([]);
}

function assertAllOutputSafe(result: ReturnType<typeof composeChartSections>): void {
  const strings = collectStrings(result);
  const issues: string[] = [];
  for (const { path, text } of strings) {
    if (path === 'coreTone.chartSummary') {
      if (!text.startsWith('乾造：') && !text.startsWith('坤造：')) {
        issues.push(`chartSummary 前缀错误：${text}`);
      }
      continue;
    }
    issues.push(...findTextIssues(text, path));
  }
  expect(strings.length).toBeGreaterThan(60);
  expect(issues).toEqual([]);
}

function assertLength(text: string, min: number, max: number, label: string): void {
  const len = charLen(text);
  expect(len >= min && len <= max, `${label} 长度 ${len} 不在 [${min}, ${max}]：${text}`).toBe(true);
}

function countSentenceEnds(text: string): number {
  return (text.match(/[。；]/g) || []).length;
}

function assertSectionsShape(result: ReturnType<typeof composeChartSections>): void {
  // 1. coreTone
  expect(result.coreTone.tag).toBe('核心命理定调');
  assertLength(result.coreTone.headline, 10, 18, 'headline');
  assertLength(result.coreTone.description, 55, 90, 'description');
  expect(countSentenceEnds(result.coreTone.description)).toBeLessThanOrEqual(2);

  // 2. pillarTooltips
  expect(result.pillarTooltips).toHaveLength(4);
  for (const [i, tip] of result.pillarTooltips.entries()) {
    assertLength(tip, 60, 120, `pillarTooltips[${i}]`);
    expect(tip.includes('这意味着你'), `第 ${i} 柱缺少「这意味着你」`).toBe(true);
    expect(countSentenceEnds(tip)).toBeGreaterThanOrEqual(2);
    expect(countSentenceEnds(tip)).toBeLessThanOrEqual(3);
  }

  // 3. lifeDimensions
  expect(result.lifeDimensions.map((d) => d.key)).toEqual(['career', 'wealth', 'health', 'love', 'wisdom']);
  expect(result.lifeDimensions.map((d) => d.label)).toEqual(['事业', '财运', '健康', '感情', '智慧/创造']);
  for (const d of result.lifeDimensions) {
    expect(['strong', 'steady', 'caution']).toContain(d.level);
    assertLength(d.summary, 18, 32, `lifeDimensions.${d.key}.summary`);
    expect(countSentenceEnds(d.summary)).toBe(1);
    expect(d.summary).not.toMatch(/\d/);
  }
  assertLength(result.lifeDimensionHighlights.strength, 28, 60, 'highlights.strength');
  assertLength(result.lifeDimensionHighlights.caution, 28, 60, 'highlights.caution');

  // 4. tenGodDomains
  expect(result.tenGodDomains.map((t) => t.key)).toEqual(['self', 'expression', 'wealth', 'order', 'resource']);
  expect(result.tenGodDomains.map((t) => t.technicalLabel)).toEqual([
    '比肩·劫财', '食神·伤官', '正财·偏财', '正官·七杀', '正印·偏印',
  ]);
  for (const t of result.tenGodDomains) {
    expect(Number.isInteger(t.value)).toBe(true);
    expect(t.value >= 0 && t.value <= 100).toBe(true);
    assertLength(t.description, 1, 200, `${t.key}.description`);
    assertLength(t.positive, 15, 35, `${t.key}.positive`);
    assertLength(t.negative, 15, 35, `${t.key}.negative`);
  }

  // 5. balanceInsight
  assertLength(result.balanceInsight.title, 6, 14, 'balanceInsight.title');
  expect(['金', '木', '水', '火', '土']).toContain(result.balanceInsight.value);
  assertLength(result.balanceInsight.tooltip, 45, 90, 'balanceInsight.tooltip');

  // 6. patternHighlights
  expect(result.patternHighlights.length).toBeGreaterThanOrEqual(2);
  expect(result.patternHighlights.length).toBeLessThanOrEqual(4);
  for (const p of result.patternHighlights) {
    assertLength(p.label, 4, 12, 'patternHighlights.label');
    assertLength(p.tooltip, 20, 55, 'patternHighlights.tooltip');
  }

  // 7. shenShaNotes
  for (const n of result.shenShaNotes) {
    assertLength(n.title, 4, 8, `shenSha.${n.name}.title`);
    assertLength(n.body, 40, 70, `shenSha.${n.name}.body`);
    expect(n.body.includes('依据')).toBe(true);
    assertLength(n.action, 1, 18, `shenSha.${n.name}.action`);
    expect(n.originalLabel.length).toBeGreaterThan(0);
  }
  const guCount = result.shenShaNotes.filter((n) => n.name === '孤辰' || n.name === '寡宿').length;
  const merged = result.shenShaNotes.find((n) => n.originalLabel === '孤辰、寡宿');
  if (merged) expect(guCount).toBe(1);
}

// 32 组固定生辰：覆盖不同日主、四季月令、男女命、不同时辰
const FIXED_BIRTHS: Array<[number, number, number, number, 'male' | 'female']> = [
  [1993, 10, 1, 9, 'male'],   // 浏览器固定盘：癸酉 辛酉 乙卯 辛巳
  [1988, 5, 16, 14, 'female'],
  [1976, 2, 4, 23, 'male'],
  [1985, 12, 22, 6, 'female'],
  [1990, 8, 8, 18, 'male'],
  [1995, 3, 12, 12, 'female'],
  [1982, 7, 19, 4, 'male'],
  [1979, 11, 3, 16, 'female'],
  [1968, 4, 25, 20, 'male'],
  [1999, 9, 9, 11, 'female'],
  [1984, 1, 31, 8, 'male'],
  [1992, 6, 15, 15, 'female'],
  [1974, 10, 20, 2, 'male'],
  [2001, 5, 5, 13, 'female'],
  [1987, 8, 30, 22, 'male'],
  [1996, 2, 19, 7, 'female'],
  [1955, 7, 7, 10, 'male'],
  [1945, 11, 15, 14, 'female'], // 孤辰寡宿同盘
  [1961, 9, 1, 16, 'male'],     // 从势格
  [1948, 6, 8, 13, 'female'],   // 从财格
  [1979, 5, 1, 20, 'male'],     // 稼穑格（特殊化气/一行得气）
  [1997, 1, 1, 0, 'female'],    // 子初时辰
  [1980, 2, 16, 23, 'male'],    // 晚子时段
  [1991, 12, 7, 0, 'female'],
  [1972, 3, 3, 3, 'male'],
  [1963, 8, 23, 17, 'female'],
  [2004, 4, 4, 12, 'male'],
  [1998, 11, 22, 19, 'female'],
  [1989, 1, 6, 5, 'male'],
  [1958, 10, 1, 10, 'female'],
  [1947, 1, 1, 12, 'male'],     // 从儿格
  [1983, 6, 21, 21, 'female'],
];

describe('chart-corpus 基础结构与文风硬约束', () => {
  it('固定 32 组生辰：结构、字数区间、句数、禁用词、喜忌与行业颜色方位词全部通过', () => {
    const ctxs = FIXED_BIRTHS.map(([y, m, d, h, g]) => makeCtx(makeInput(y, m, d, h, g)));
    expect(ctxs).toHaveLength(32);
    for (const ctx of ctxs) {
      const result = composeChartSections(ctx);
      assertSectionsShape(result);
      assertAllOutputSafe(result);
      expect(result.pillarTooltips).toHaveLength(4);
      expect(result.lifeDimensions).toHaveLength(5);
    }
  });

  it('同一生辰调用两次 composeChartSections 深比较完全一致（确定性）', () => {
    for (const [y, m, d, h, g] of FIXED_BIRTHS) {
      const ctx = makeCtx(makeInput(y, m, d, h, g));
      expect(composeChartSections(ctx)).toEqual(composeChartSections(ctx));
    }
  });

  it('四柱四条 tooltip 两两不完全相同，且不共享完全相同整句', () => {
    for (const [y, m, d, h, g] of FIXED_BIRTHS) {
      const tips = composeChartSections(makeCtx(makeInput(y, m, d, h, g))).pillarTooltips;
      expect(new Set(tips).size).toBe(4);
      const sentences = tips.flatMap((t) => t.split(/[。；]/).map((s) => s.trim()).filter((s) => s.length >= 10));
      expect(new Set(sentences).size).toBe(sentences.length);
    }
  });

  it('32 组不同命盘的 headline 至少出现 4 种且长度合规', () => {
    const headlines = new Set<string>();
    for (const [y, m, d, h, g] of FIXED_BIRTHS) {
      const headline = composeChartSections(makeCtx(makeInput(y, m, d, h, g))).coreTone.headline;
      headlines.add(headline);
      assertLength(headline, 10, 18, 'headline');
    }
    expect(headlines.size).toBeGreaterThanOrEqual(4);
  });

  it('常规格局括号可出现，特殊从格/化气格名绝不进入总论与亮点 label', () => {
    const specialCtxs = FIXED_BIRTHS.slice(18, 22).map(([y, m, d, h, g]) => makeCtx(makeInput(y, m, d, h, g)));
    const specialSeen = specialCtxs.filter((c) => /从[财杀儿势]|稼穑/.test(c.basis.analysis.structure.name));
    expect(specialSeen.length).toBeGreaterThanOrEqual(3);
    for (const ctx of specialSeen) {
      const r = composeChartSections(ctx);
      expect(r.coreTone.description).not.toContain(ctx.basis.analysis.structure.name.replace(/格$/, ''));
      for (const p of r.patternHighlights) {
        expect(/从[财杀儿势]|从革|化[土金水木火]|曲直|炎上|稼穑|润下/.test(p.label)).toBe(false);
      }
    }
  });

  it('十神五域占比在强/中/弱不同区间时 positive/negative 有区分', () => {
    const seen = new Map<string, Set<string>>();
    for (const [y, m, d, h, g] of FIXED_BIRTHS) {
      const r = composeChartSections(makeCtx(makeInput(y, m, d, h, g)));
      for (const d of r.tenGodDomains) {
        if (!seen.has(d.key)) seen.set(d.key, new Set());
        seen.get(d.key)!.add(`${d.positive}|${d.negative}`);
      }
    }
    expect(seen.size).toBe(5);
    for (const [key, set] of seen) {
      expect(set.size, `十神域 ${key} 文案缺乏区分`).toBeGreaterThanOrEqual(2);
    }
  });
});

describe('chart-corpus 神煞温和解读（US-3）', () => {
  it('覆盖 11 神煞名全集，最坏四柱落点 positions（年、月、日、时）body 仍在 40–70 字', () => {
    const baseCtx = makeCtx(makeInput(1993, 10, 1, 9, 'male'));
    const allNames = ['天乙贵人', '文昌', '禄神', '羊刃', '桃花', '驿马', '华盖', '将星', '孤辰', '寡宿', '魁罡'] as const;

    for (const name of allNames) {
      for (const positions of [['年'], ['月'], ['时'], ['年', '月', '日', '时']]) {
        const ctx: CorpusContext = {
          ...baseCtx,
          basis: {
            ...baseCtx.basis,
            analysis: {
              ...baseCtx.basis.analysis,
              strength: { ...baseCtx.basis.analysis.strength, level: name === '羊刃' ? 'strong' : 'balanced' },
              shenSha: [{ name, branches: name === '魁罡' ? [] : ['子'], positions: positions as Array<'年' | '月' | '日' | '时'> }],
              voidBranches: [],
            },
          },
        };
        const notes = buildShenShaNotes(ctx);
        const card = notes.find((n) => n.name === name);
        expect(card?.name).toBe(name);
        expect(card!.originalLabel.length).toBeGreaterThan(0);
        assertLength(card!.title, 4, 8, `${name} title`);
        assertLength(card!.body, 40, 70, `${name} body (${positions.join(',')})`);
        assertLength(card!.action, 1, 18, `${name} action`);
        expect(card!.body.includes('依据是')).toBe(true);
        assertTextSafe(card!.body, `${name}.body`);
        assertTextSafe(card!.title, `${name}.title`);
      }
    }
  });

  it('羊刃按身强、中和、身弱三档给出不同文案（覆盖 balanced 档）', () => {
    const titles = new Set<string>();
    for (const level of ['strong', 'balanced', 'weak'] as const) {
      const base = makeCtx(makeInput(1993, 10, 1, 9, 'male'));
      const ctx: CorpusContext = {
        ...base,
        basis: {
          ...base.basis,
          analysis: {
            ...base.basis.analysis,
            strength: { ...base.basis.analysis.strength, level },
            shenSha: [{ name: '羊刃', branches: ['卯'], positions: ['时'] }],
            voidBranches: [],
          },
        },
      };
      const notes = buildShenShaNotes(ctx);
      expect(notes).toHaveLength(1);
      titles.add(notes[0].title);
      assertLength(notes[0].body, 40, 70, `羊刃 ${level}`);
    }
    expect(titles.size).toBe(3);
  });

  it('孤辰与寡宿同盘只输出一张合并卡（originalLabel 对照双原名），不含劫煞', () => {
    const base = makeCtx(makeInput(1945, 11, 15, 14, 'female'));
    expect(base.basis.analysis.shenSha.map((s) => s.name)).toContain('孤辰');
    expect(base.basis.analysis.shenSha.map((s) => s.name)).toContain('寡宿');
    const notes = buildShenShaNotes(base);
    const gu = notes.filter((n) => n.name === '孤辰' || n.name === '寡宿');
    expect(gu).toHaveLength(1);
    expect(gu[0].originalLabel).toBe('孤辰、寡宿');
    expect(gu[0].title).toBe('需要自己的空间');
    assertLength(gu[0].body, 40, 70, '合并卡 body');
    expect(notes.every((n) => n.name !== '劫煞' && n.name !== '灾煞')).toBe(true);

    // 四柱全占的孤辰寡宿合并极端情况也保持在 40–70 字
    const extreme: CorpusContext = {
      ...base,
      basis: {
        ...base.basis,
        analysis: {
          ...base.basis.analysis,
          shenSha: [
            { name: '孤辰', branches: ['亥'], positions: ['年', '月', '日', '时'] },
            { name: '寡宿', branches: ['戌'], positions: ['年', '月', '日', '时'] },
          ],
          voidBranches: [],
        },
      },
    };
    const exNotes = buildShenShaNotes(extreme).filter((n) => n.name === '孤辰' || n.name === '寡宿');
    expect(exNotes).toHaveLength(1);
    assertLength(exNotes[0].body, 40, 70, '极端合并卡 body');
  });

  it('旬空只在地支真正落入 voidBranches 时输出，原命局旬空命中与未命中均有验证', () => {
    let hitCount = 0;
    for (const [y, m, d, h, g] of FIXED_BIRTHS) {
      const ctx = makeCtx(makeInput(y, m, d, h, g));
      const notes = buildShenShaNotes(ctx);
      const voidCard = notes.find((n) => n.name === '旬空');
      const actualHit = ctx.basis.pillars.some((p) => ctx.basis.analysis.voidBranches.includes(p.branch));
      expect(Boolean(voidCard)).toBe(actualHit);
      if (voidCard) {
        hitCount += 1;
        assertLength(voidCard.body, 40, 70, '旬空 body');
      }
    }
    expect(hitCount).toBeGreaterThan(3);
  });
});

describe('chart-corpus 批量 1000 组确定性命例扫查', () => {
  it('1000 组不同生辰全量跑通：无空字段、字数/禁用词全过，且覆盖五档强弱、从格、全部神煞、旬空与孤辰寡宿合并', () => {
    const strengthLevels = new Set<string>();
    const shenShaNames = new Set<string>();
    const structures = new Set<string>();
    let specialCount = 0;
    let mergedCount = 0;
    let voidCount = 0;
    const headlineSet = new Set<string>();

    const shapeIssues: string[] = [];
    for (let i = 0; i < 1000; i++) {
      const y = 1940 + ((i * 37) % 72);
      const m = 1 + ((i * 13) % 12);
      const d = 1 + ((i * 11) % 28);
      const h = (i * 7) % 24;
      const g: 'male' | 'female' = i % 2 === 0 ? 'male' : 'female';
      const ctx = makeCtx(makeInput(y, m, d, h, g), 2026);
      const r = composeChartSections(ctx);

      const checkLen = (label: string, text: string, min: number, max: number) => {
        const n = charLen(text);
        if (n < min || n > max) shapeIssues.push(`${label} [${y}-${m}-${d} ${h}时] 长度 ${n} 不在 [${min},${max}]：${text}`);
      };
      if (r.coreTone.tag !== '核心命理定调' || !(r.coreTone.chartSummary.startsWith('乾造：') || r.coreTone.chartSummary.startsWith('坤造：'))) {
        shapeIssues.push('coreTone 基础字段错误');
      }
      checkLen('headline', r.coreTone.headline, 10, 18);
      checkLen('description', r.coreTone.description, 55, 90);
      if (countSentenceEnds(r.coreTone.description) > 2) shapeIssues.push(`description 句数超限：${r.coreTone.description}`);

      if (r.pillarTooltips.length !== 4 || new Set(r.pillarTooltips).size !== 4) shapeIssues.push('四柱条数或去重异常');
      r.pillarTooltips.forEach((t, idx) => {
        checkLen(`pillarTooltips[${idx}]`, t, 60, 120);
        if (!t.includes('这意味着你')) shapeIssues.push(`pillarTooltips[${idx}] 缺这意味着你`);
        const sc = countSentenceEnds(t);
        if (sc < 2 || sc > 3) shapeIssues.push(`pillarTooltips[${idx}] 句数 ${sc} 不在 2-3：${t}`);
      });

      const expectedKeys = ['career', 'wealth', 'health', 'love', 'wisdom'].join(',');
      if (r.lifeDimensions.map((d) => d.key).join(',') !== expectedKeys) shapeIssues.push('五维 key 顺序错误');
      for (const d of r.lifeDimensions) {
        if (!['strong', 'steady', 'caution'].includes(d.level)) shapeIssues.push(`五维档位非法：${d.level}`);
        checkLen(`lifeDimensions.${d.key}`, d.summary, 18, 32);
        if (countSentenceEnds(d.summary) !== 1 || /\d/.test(d.summary)) shapeIssues.push(`五维 summary 句数或分数异常：${d.summary}`);
      }
      checkLen('highlights.strength', r.lifeDimensionHighlights.strength, 28, 60);
      checkLen('highlights.caution', r.lifeDimensionHighlights.caution, 28, 60);

      if (r.tenGodDomains.length !== 5) shapeIssues.push('十神五域条数不为 5');
      for (const t of r.tenGodDomains) {
        if (!Number.isInteger(t.value) || t.value < 0 || t.value > 100) shapeIssues.push(`十神域 value 非法：${t.value}`);
        if (!t.description) shapeIssues.push('十神域 description 为空');
        checkLen(`${t.key}.positive`, t.positive, 15, 35);
        checkLen(`${t.key}.negative`, t.negative, 15, 35);
      }

      checkLen('balanceInsight.title', r.balanceInsight.title, 6, 14);
      checkLen('balanceInsight.tooltip', r.balanceInsight.tooltip, 45, 90);
      if (!['金', '木', '水', '火', '土'].includes(r.balanceInsight.value)) shapeIssues.push('balanceInsight.value 非法');

      if (r.patternHighlights.length < 2 || r.patternHighlights.length > 4) shapeIssues.push('patternHighlights 数量不在 2-4');
      for (const p of r.patternHighlights) {
        checkLen('patternHighlights.label', p.label, 4, 12);
        checkLen('patternHighlights.tooltip', p.tooltip, 20, 55);
      }

      for (const n of r.shenShaNotes) {
        checkLen(`shenSha.${n.name}.title`, n.title, 4, 8);
        checkLen(`shenSha.${n.name}.body`, n.body, 40, 70);
        checkLen(`shenSha.${n.name}.action`, n.action, 1, 18);
        if (n.body.includes('。。') || !n.body.includes('依据')) shapeIssues.push(`神煞标点或依据异常：${n.body}`);
        if (!n.originalLabel) shapeIssues.push('神煞 originalLabel 为空');
      }

      for (const { path, text } of collectStrings(r)) {
        if (path === 'coreTone.chartSummary') continue;
        shapeIssues.push(...findTextIssues(text, `${path}(${y}-${m}-${d} ${h}时)`));
      }

      strengthLevels.add(ctx.basis.analysis.strength.level);
      headlineSet.add(r.coreTone.headline);
      for (const s of ctx.basis.analysis.shenSha) shenShaNames.add(s.name);
      structures.add(ctx.basis.analysis.structure.name);
      if (/从[财杀儿势]|从革|化[土金水木火]|曲直|炎上|稼穑|润下/.test(ctx.basis.analysis.structure.name)) {
        specialCount += 1;
      }
      if (r.shenShaNotes.some((n) => n.originalLabel === '孤辰、寡宿')) mergedCount += 1;
      if (r.shenShaNotes.some((n) => n.name === '旬空')) voidCount += 1;
    }
    expect(shapeIssues.slice(0, 10), `共 ${shapeIssues.length} 条问题`).toEqual([]);
    expect(structures.size).toBeGreaterThan(10);
    expect(strengthLevels).toEqual(new Set(['strong', 'slightlyStrong', 'balanced', 'slightlyWeak', 'weak']));
    expect(specialCount).toBeGreaterThan(20);
    expect(mergedCount).toBeGreaterThan(5);
    expect(voidCount).toBeGreaterThan(50);
    expect(shenShaNames.size).toBe(11);
    expect(headlineSet.size).toBeGreaterThanOrEqual(12);
  });
});

describe('regularPatternShortName 与 coreStructureTag 精确分支断言', () => {
  const raw1994 = computeBaziChart({
    name: 't', gender: 'male', calendarType: 'solar',
    birthDate: { year: 1994, month: 3, day: 15 }, birthTime: { hour: '12', minute: '00' },
    location: { name: '北京', lat: 39.9, lon: 116.4 },
  });
  const analysis1994 = analyzeBaziChart(raw1994);

  const descriptionOf = (name: string) => {
    const b = {
      ...raw1994,
      analysis: { ...analysis1994, structure: { ...analysis1994.structure, name } },
    };
    return composeChartSections(buildCorpusContext(b, 2026)).coreTone.description;
  };

  it('regularPatternShortName 长度边界（7 字通过、8 字拒绝、不带格拒绝）与杂气/从格/普通格处理', () => {
    expect(descriptionOf('普通格')).toBe(descriptionOf('无明显格局'));
    expect(descriptionOf('杂气正官格')).toContain('正官格');

    const seven = '甲乙丙丁戊己格';
    const eight = '甲乙丙丁戊己庚格';
    expect(seven).toHaveLength(7);
    expect(eight).toHaveLength(8);
    expect(descriptionOf(seven)).not.toBe(descriptionOf('普通格'));
    expect(descriptionOf(eight)).toBe(descriptionOf('普通格'));
    expect(descriptionOf('正官')).toBe(descriptionOf('普通格'));
    expect(descriptionOf('从财格')).not.toContain('普通格');
    expect(descriptionOf('从财格').startsWith('（')).toBe(false);
  });

  function runTag(opts: {
    name: string;
    level: string;
    yGods: [string, string, string];
    percents: { resource: number; expression: number; wealth: number };
  }): string {
    const godAt = new Map<number, string>([[0, opts.yGods[0]], [1, opts.yGods[1]], [3, opts.yGods[2]]]);
    const pillars = raw1994.pillars.map((p, i) => (godAt.has(i) ? { ...p, stemTenGod: godAt.get(i)! } : p));
    // 每个 domain 的分值全部放在该 domain 最后一个条目，其余置 0，保证 Math.round 累加后精确等于设定值
    const tenGodStats = raw1994.tenGodStats.map((t) => {
      const domSum =
        t.domain === 'resource' ? opts.percents.resource
          : t.domain === 'expression' ? opts.percents.expression
            : t.domain === 'wealth' ? opts.percents.wealth
              : 10;
      const domainPeers = raw1994.tenGodStats.filter((x) => x.domain === t.domain);
      const idxInDom = domainPeers.findIndex((x) => x.key === t.key);
      const share = idxInDom === domainPeers.length - 1 ? domSum : 0;
      return { ...t, value: share, weight: share };
    });
    const b = {
      ...raw1994,
      pillars,
      tenGodStats,
      analysis: {
        ...analysis1994,
        strength: { ...analysis1994.strength, level: opts.level as never },
        structure: { ...analysis1994.structure, name: opts.name },
      },
    };
    const desc = composeChartSections(buildCorpusContext(b, 2026)).coreTone.description;
    const m = desc.match(/^（([^）]+)）/);
    return m ? m[1] : `NO_TAG:${desc.slice(0, 20)}`;
  }

  it('coreStructureTag 真值表穷举：level × 格名 × domainPercents × stemTenGods 括号标签精确匹配', () => {
    const expectTag = (tag: string, o: Parameters<typeof runTag>[0]) => {
      expect(runTag(o), JSON.stringify(o)).toBe(tag);
    };
    const peerGods: [string, string, string] = ['比肩', '比肩', '比肩'];

    // short = null：普通格三分支
    expectTag('普通格，强弱接近平衡', { name: '普通格', level: 'balanced', yGods: peerGods, percents: { resource: 0, expression: 0, wealth: 0 } });
    expectTag('普通格，自身底气较足', { name: '普通格', level: 'strong', yGods: peerGods, percents: { resource: 0, expression: 0, wealth: 0 } });
    expectTag('普通格，自身底气较足', { name: '普通格', level: 'slightlyStrong', yGods: peerGods, percents: { resource: 0, expression: 0, wealth: 0 } });
    expectTag('普通格，外部牵引偏多', { name: '普通格', level: 'weak', yGods: peerGods, percents: { resource: 0, expression: 0, wealth: 0 } });
    expectTag('普通格，外部牵引偏多', { name: '普通格', level: 'slightlyWeak', yGods: peerGods, percents: { resource: 0, expression: 0, wealth: 0 } });

    // 建禄格 strong 优先返回自身根气足
    expectTag('建禄格，自身根气足', { name: '建禄格', level: 'strong', yGods: peerGods, percents: { resource: 40, expression: 0, wealth: 0 } });

    // strong / slightlyStrong 下正官格各组合
    const sBase = { level: 'strong', yGods: peerGods, name: '正官格' };
    expectTag('正官格，印星相扶', { ...sBase, percents: { resource: 26, expression: 0, wealth: 0 } });
    expectTag('正官格，印星相扶', { ...sBase, percents: { resource: 25, expression: 0, wealth: 0 }, yGods: ['偏印', '比肩', '比肩'] });
    expectTag('正官格，印星相扶', { ...sBase, percents: { resource: 26, expression: 0, wealth: 0 }, yGods: ['正印', '比肩', '比肩'] });
    expectTag('正官格，食财有力', { ...sBase, percents: { resource: 25, expression: 24, wealth: 0 } });
    expectTag('正官格，食财有力', { ...sBase, percents: { resource: 25, expression: 0, wealth: 24 } });
    expectTag('正官格，食财有力', { ...sBase, percents: { resource: 25, expression: 24, wealth: 24 } });
    expectTag('正官格，日主有根', { ...sBase, percents: { resource: 25, expression: 23, wealth: 23 } });

    // slightlyStrong 与 strong 括号标签完全一致
    const compareCases = [
      { percents: { resource: 26, expression: 0, wealth: 0 }, yGods: peerGods },
      { percents: { resource: 25, expression: 0, wealth: 0 }, yGods: ['偏印', '比肩', '比肩'] as [string, string, string] },
      { percents: { resource: 25, expression: 24, wealth: 0 }, yGods: peerGods },
      { percents: { resource: 25, expression: 0, wealth: 24 }, yGods: peerGods },
      { percents: { resource: 25, expression: 23, wealth: 23 }, yGods: peerGods },
    ];
    for (const c of compareCases) {
      expect(runTag({ name: '正官格', level: 'slightlyStrong', ...c })).toBe(runTag({ name: '正官格', level: 'strong', ...c }));
    }

    // 弱身（weak / slightlyWeak）分支
    expectTag('七杀格，印星相扶', { name: '七杀格', level: 'weak', yGods: ['正印', '比肩', '比肩'], percents: { resource: 0, expression: 0, wealth: 0 } });
    expectTag('七杀格，印星相扶', { name: '七杀格', level: 'slightlyWeak', yGods: ['偏印', '比肩', '比肩'], percents: { resource: 0, expression: 0, wealth: 0 } });
    expectTag('七杀格，官星偏紧', { name: '七杀格', level: 'weak', yGods: peerGods, percents: { resource: 0, expression: 0, wealth: 0 } });
    expectTag('七杀格，官星偏紧', { name: '七杀格', level: 'slightlyWeak', yGods: peerGods, percents: { resource: 0, expression: 0, wealth: 0 } });
    expectTag('正官格，官印有靠', { name: '正官格', level: 'weak', yGods: ['偏印', '比肩', '比肩'], percents: { resource: 0, expression: 0, wealth: 0 } });
    expectTag('正官格，官印有靠', { name: '正官格', level: 'slightlyWeak', yGods: ['偏印', '比肩', '比肩'], percents: { resource: 0, expression: 0, wealth: 0 } });
    expectTag('正官格，责任偏重', { name: '正官格', level: 'weak', yGods: peerGods, percents: { resource: 0, expression: 0, wealth: 0 } });
    expectTag('正官格，责任偏重', { name: '正官格', level: 'slightlyWeak', yGods: peerGods, percents: { resource: 0, expression: 0, wealth: 0 } });
    expectTag('正财格，印星生身', { name: '正财格', level: 'weak', yGods: ['偏印', '比肩', '比肩'], percents: { resource: 0, expression: 0, wealth: 0 } });
    expectTag('正财格，印星生身', { name: '正财格', level: 'slightlyWeak', yGods: ['正印', '比肩', '比肩'], percents: { resource: 0, expression: 0, wealth: 0 } });
    expectTag('正财格，助力偏少', { name: '正财格', level: 'weak', yGods: peerGods, percents: { resource: 0, expression: 0, wealth: 0 } });
    expectTag('正财格，助力偏少', { name: '正财格', level: 'slightlyWeak', yGods: peerGods, percents: { resource: 0, expression: 0, wealth: 0 } });

    // balanced 分支：expression >= 26 且 wealth >= 20 才走食财相生
    const bBase = { name: '正财格', level: 'balanced', yGods: peerGods };
    expectTag('正财格，食财相生', { ...bBase, percents: { resource: 0, expression: 26, wealth: 20 } });
    expectTag('正财格，强弱相当', { ...bBase, percents: { resource: 0, expression: 26, wealth: 19 } });
    expectTag('正财格，强弱相当', { ...bBase, percents: { resource: 0, expression: 25, wealth: 20 } });
    expectTag('正财格，强弱相当', { ...bBase, percents: { resource: 0, expression: 25, wealth: 19 } });
  });
});

describe('context.ts 与 lunarYearBaseYear 细节分支断言', () => {
  function basisOf(y: number, m: number, d: number) {
    const raw = computeBaziChart({
      name: 't', gender: 'male', calendarType: 'solar',
      birthDate: { year: y, month: m, day: d }, birthTime: { hour: '10', minute: '00' },
      location: { name: '北京', lat: 39.9, lon: 116.4 },
    });
    return { ...raw, analysis: analyzeBaziChart(raw) };
  }

  it('context.domainPercents 同 domain 多十神占比按 Math.round 逐项累加', () => {
    const b = basisOf(1993, 10, 1);
    const tenGodStats = [
      { key: 'zhengyin', label: '正印', domain: 'resource' as const, value: 20.2, weight: 20, visibleStems: 1, hiddenStems: 0 },
      { key: 'pianyin', label: '偏印', domain: 'resource' as const, value: 13.2, weight: 13, visibleStems: 0, hiddenStems: 1 },
      { key: 'bijian', label: '比肩', domain: 'self' as const, value: 7.4, weight: 7, visibleStems: 1, hiddenStems: 0 },
      { key: 'jiecai', label: '劫财', domain: 'self' as const, value: 5.4, weight: 5, visibleStems: 0, hiddenStems: 1 },
    ];
    const ctx = buildCorpusContext({ ...b, tenGodStats }, 2026);
    expect(ctx.domainPercents.resource).toBe(33);
    expect(ctx.domainPercents.self).toBe(12);
    expect(ctx.domainPercents.wealth).toBe(0);
  });

  it('context.climate 燥湿边界：fire+earth >= 58 且 water <= 12 偏燥；metal+water >= 58 且 fire <= 12 偏寒', () => {
    const b = basisOf(1993, 10, 1);
    const makeStats = (fire: number, earth: number, metal: number, water: number, wood: number) => [
      { key: 'fire' as const, label: '火', value: fire, weight: fire, sources: { stems: 0, branches: 0, hiddenStems: 0, seasonalBonus: 0 } },
      { key: 'earth' as const, label: '土', value: earth, weight: earth, sources: { stems: 0, branches: 0, hiddenStems: 0, seasonalBonus: 0 } },
      { key: 'metal' as const, label: '金', value: metal, weight: metal, sources: { stems: 0, branches: 0, hiddenStems: 0, seasonalBonus: 0 } },
      { key: 'water' as const, label: '水', value: water, weight: water, sources: { stems: 0, branches: 0, hiddenStems: 0, seasonalBonus: 0 } },
      { key: 'wood' as const, label: '木', value: wood, weight: wood, sources: { stems: 0, branches: 0, hiddenStems: 0, seasonalBonus: 0 } },
    ];
    const getClimate = (fire: number, earth: number, metal: number, water: number, wood: number) =>
      buildCorpusContext({ ...b, elementStats: makeStats(fire, earth, metal, water, wood) }, 2026).climate;

    expect(getClimate(40, 18, 12, 12, 18)).toBe('dry');
    expect(getClimate(40, 17, 12, 12, 19)).toBe('neutral');
    expect(getClimate(40, 18, 12, 13, 17)).toBe('neutral');
    expect(getClimate(12, 8, 46, 12, 22)).toBe('cold');
    expect(getClimate(13, 8, 46, 12, 21)).toBe('neutral');
    expect(getClimate(12, 8, 45, 12, 23)).toBe('neutral');
  });

  it('context 对 hiddenStems 无 type=main 或空数组抛「缺少藏干」，对不足 4 柱抛错', () => {
    const b = basisOf(1993, 10, 1);
    const pillarsNoMain = b.pillars.map((p, i) => (i === 0
      ? { ...p, hiddenStems: [{ stem: '辛', type: 'residual' as const, element: 'metal' as const, tenGod: '七杀' }] }
      : p));
    expect(() => buildCorpusContext({ ...b, pillars: pillarsNoMain }, 2026)).toThrow('缺少藏干');

    const pillarsEmpty = b.pillars.map((p, i) => (i === 0 ? { ...p, hiddenStems: [] } : p));
    expect(() => buildCorpusContext({ ...b, pillars: pillarsEmpty }, 2026)).toThrow('缺少藏干');

    expect(() => buildCorpusContext({ ...b, pillars: b.pillars.slice(0, 3) }, 2026)).toThrow('命盘缺少四柱');
  });

  it('lunarYearBaseYear 在春节前后与 12 月末精确取农历年正月初一所在公历年', () => {
    expect(lunarYearBaseYear(new Date('2026-01-01T00:00:00'))).toBe(2025);
    expect(lunarYearBaseYear(new Date('2026-02-16T23:59:00'))).toBe(2025);
    expect(lunarYearBaseYear(new Date('2026-02-17T00:00:00'))).toBe(2026);
    expect(lunarYearBaseYear(new Date('2026-12-31T12:00:00'))).toBe(2026);
  });
});

describe('特殊格局不在总论贴「普通格」（审查修复 F-3）', () => {
  it('从财格、化气格、曲直格等 structure.name 命中特殊格局时 coreStructureTag 返回 null（总论无前缀括号，也不出现从格名）', () => {
    const raw = computeBaziChart({
      name: 't', gender: 'male', calendarType: 'solar',
      birthDate: { year: 1990, month: 5, day: 20 }, birthTime: { hour: '12', minute: '00' },
      location: { name: '北京', lat: 39.9, lon: 116.4 },
    });
    const baseA = analyzeBaziChart(raw);
    const descOf = (name: string) => {
      const b = { ...raw, analysis: { ...baseA, structure: { ...baseA.structure, name } } };
      return composeChartSections(buildCorpusContext(b, 2026)).coreTone.description;
    };
    for (const special of ['从财格', '从杀格', '从儿格', '从革格', '曲直格', '炎上格', '甲己化土格', '乙庚化金格']) {
      const desc = descOf(special);
      expect(desc.startsWith('（')).toBe(false);
      expect(desc).not.toContain('普通格');
      expect(desc).not.toContain(special.slice(0, 2));
    }
    // 对照：常规格局仍有括号带过；「无明显格局」仍是「普通格」标签
    expect(descOf('正官格').startsWith('（')).toBe(true);
    expect(descOf('无明显格局')).toContain('普通格');
  });
});

describe('人生五维亮点总结与五维档位一致（BUG-03）', () => {
  it('无 strong 但有 caution 时 strength 不说「五项都偏平稳」，全平稳时才说「五项都偏平稳」，长度均 28–60 字', () => {
    let sawCautionOnly = false;
    let sawAllSteady = false;
    let sawStrong = false;
    for (let i = 0; i < 240; i++) {
      const y = 1980 + (i % 26);
      const m = (i * 7) % 12 + 1;
      const d = (i * 11) % 27 + 1;
      const h = (i * 3) % 24;
      const ctx = makeCtx(makeInput(y, m, d, h, i % 2 === 0 ? 'male' : 'female'));
      const sections = composeChartSections(ctx);
      const dims = sections.lifeDimensions;
      const hasStrong = dims.some((dim) => dim.level === 'strong');
      const cautionLabels = dims.filter((dim) => dim.level === 'caution').map((dim) => dim.label);
      const st = sections.lifeDimensionHighlights.strength;
      assertLength(st, 28, 60, 'highlights.strength');
      for (const w of BAZI_BANNED_WORDS) expect(st.includes(w)).toBe(false);
      if (!hasStrong && cautionLabels.length > 0) {
        sawCautionOnly = true;
        expect(st).not.toContain('五项都偏平稳');
        expect(cautionLabels.some((label) => st.includes(label)), `strength 应点名需留意项：${st}`).toBe(true);
      } else if (!hasStrong && cautionLabels.length === 0) {
        sawAllSteady = true;
        expect(st).toContain('五项都偏平稳');
      } else {
        sawStrong = true;
      }
    }
    expect(sawCautionOnly && sawAllSteady && sawStrong).toBe(true);
  });
});
