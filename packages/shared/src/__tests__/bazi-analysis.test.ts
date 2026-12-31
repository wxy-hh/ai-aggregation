import { describe, expect, it } from 'vitest';
import { computeBaziChart, type BaziChartInput } from '../bazi-chart';
import { analyzeBaziChart, computeGanZhiRelations, mergeRelations } from '../bazi-analysis';
import type { BaziRelationType } from '../bazi-analysis-types';

const STEMS = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'] as const;
const BRANCHES = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'] as const;

/** 六十甲子干支名（由天干地支序号生成，避免手抄六十甲子出错） */
function ganzhi(stemIdx: number, branchIdx: number): string {
  for (let i = 0; i < 60; i += 1) {
    if (i % 10 === stemIdx && i % 12 === branchIdx) {
      return STEMS[stemIdx] + BRANCHES[branchIdx];
    }
  }
  throw new Error(`非法干支组合 ${STEMS[stemIdx]}${BRANCHES[branchIdx]}`);
}

/** 构造给定四柱的判定输入；若测试凑出的干支阴阳不配（非法六十甲子），保留该支、天干顺推一位同阴阳天干 */
function yinYangOk(stem: string, branch: string): boolean {
  const si = STEMS.indexOf(stem as (typeof STEMS)[number]);
  const bi = BRANCHES.indexOf(branch as (typeof BRANCHES)[number]);
  return si % 2 === bi % 2;
}

function basisOf(pillars: Array<[string, string]>, gender: 'male' | 'female' = 'male') {
  const fixed = pillars.map(([st, br]) => {
    if (yinYangOk(st, br)) return [st, br];
    const si = STEMS.indexOf(st as (typeof STEMS)[number]);
    return [STEMS[(si + 1) % 10], br];
  });
  const [y, m, d, h] = fixed;
  return {
    genderLabel: gender === 'female' ? '坤造（女命）' : '乾造（男命）',
    dayMaster: { stem: d[0], element: 'water' as const, yinYang: 'yang' as const },
    pillars: [
      { label: '年柱' as const, name: y[0] + y[1], stem: y[0], branch: y[1] },
      { label: '月柱' as const, name: m[0] + m[1], stem: m[0], branch: m[1] },
      { label: '日柱' as const, name: d[0] + d[1], stem: d[0], branch: d[1] },
      { label: '时柱' as const, name: h[0] + h[1], stem: h[0], branch: h[1] },
    ],
    originalInput: { gender },
  };
}

/** 在指定柱位放 target 支（配同阴阳天干），其余柱位放不等于 target 的支；日柱保持为 (stem, 与 stem 同阴阳且非 target 的支) */
function placeBranch(stem: string, target: string, posIdx: 0 | 1 | 3, avoid: string[] = []): Array<[string, string]> {
  const banned = new Set([target, ...avoid]);
  const otherStem = (br: string) => (yinYangOk('甲', br) ? '甲' : '乙');
  const pickBranch = (st: string) => BRANCHES.find((br) => !banned.has(br) && yinYangOk(st, br))!;
  const out: Array<[string, string]> = [];
  for (let i = 0; i < 4; i += 1) {
    if (i === posIdx) {
      out.push([otherStem(target), target]);
    } else if (i === 2) {
      out.push([stem, pickBranch(stem)]);
    } else {
      const bb = pickBranch('甲');
      out.push([otherStem(bb), bb]);
    }
  }
  return out;
}

describe('analyzeBaziChart 身强弱、用神、八字格局（US-3 / 工单 03）', () => {
  it('同一输入多次计算结果完全一致（含 JSON 序列化一致）', () => {
    const basis = computeBaziChart({
      name: '测',
      gender: 'male',
      calendarType: 'solar',
      birthDate: { year: 2000, month: 2, day: 4 },
      birthTime: { hour: '20', minute: '45' },
      location: { name: '北京', lat: 39.9, lon: 116.4 },
    });
    const a = analyzeBaziChart(basis);
    const b = analyzeBaziChart(basis);
    expect(a).toEqual(b);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('身强弱为五档之一，三得为布尔；用神为五行之一，method 非空且不含喜/忌/仇字', () => {
    for (let s = 0; s < 10; s += 1) {
      for (const mb of [0, 2, 5, 8]) {
        const stem = STEMS[s];
        const dBr = BRANCHES.find((b) => yinYangOk(stem, b) && b !== BRANCHES[mb])!;
        const stOf = (br: string) => (yinYangOk('甲', br) ? '甲' : '乙');
        const b = basisOf([
          [stOf('子'), '子'],
          [stOf(BRANCHES[mb]), BRANCHES[mb]],
          [stem, dBr],
          ['庚', '申'],
        ]);
        const r = analyzeBaziChart(b);
        expect(['strong', 'slightlyStrong', 'balanced', 'slightlyWeak', 'weak']).toContain(r.strength.level);
        expect(typeof r.strength.deLing).toBe('boolean');
        expect(typeof r.strength.deDi).toBe('boolean');
        expect(typeof r.strength.deShi).toBe('boolean');
        expect(['metal', 'wood', 'water', 'fire', 'earth']).toContain(r.useful.element);
        expect(r.useful.method.length).toBeGreaterThan(0);
        expect(r.useful.method).not.toMatch(/[喜忌仇]/);
        expect(r.structure.name.length).toBeGreaterThan(0);
      }
    }
  });

  it('已知命例核对：庚辰 戊寅 壬辰 庚戌 身偏弱、用神金', () => {
    const r = analyzeBaziChart(basisOf([['庚', '辰'], ['戊', '寅'], ['壬', '辰'], ['庚', '戌']]));
    expect(r.strength.level).toBe('weak');
    expect(r.useful.element).toBe('metal');
    expect(r.structure.name).toBe('七杀格');
    expect(typeof r.structure.formation).toBe('string');
  });

  it('输出（含嵌套字段）不出现喜神、忌神、仇神、disease、medicine、reasoning', () => {
    const r = analyzeBaziChart(basisOf([['甲', '子'], ['丙', '寅'], ['壬', '午'], ['庚', '申']]));
    const raw = JSON.stringify(r);
    for (const banned of ['xiShen', 'jiShen', 'chouShen', '喜神', '忌神', '仇神', '喜水', '忌火', 'disease', 'medicine', 'reasoning', '胆小怕事']) {
      expect(raw).not.toContain(banned);
    }
    expect(Object.keys(r).sort()).toEqual(
      ['dayMasterStages', 'relations', 'shenSha', 'strength', 'structure', 'useful', 'voidBranches'].sort()
    );
  });
});

describe('刑冲合害（工单 04）：穷举口径表', () => {
  function pairTypes(a: string, b: string): BaziRelationType[] {
    return computeGanZhiRelations({
      natal: null,
      decade: { stem: '丙', branch: b },
      annual: { stem: '甲', branch: a },
    }).map((r) => r.type);
  }

  it('六冲：每一组相冲及其两个方向都判定，且不误判不相冲的', () => {
    const chongPairs: Array<[string, string]> = [
      ['子', '午'], ['丑', '未'], ['寅', '申'], ['卯', '酉'], ['辰', '戌'], ['巳', '亥'],
    ];
    for (const [a, b] of chongPairs) {
      expect(pairTypes(a, b)).toContain('六冲');
      expect(pairTypes(b, a)).toContain('六冲');
    }
    const chongSet = new Set(chongPairs.flatMap(([a, b]) => [a + b, b + a]));
    let tested = 0;
    for (const a of BRANCHES) {
      for (const b of BRANCHES) {
        if (a === b) continue;
        if (!chongSet.has(a + b)) expect(pairTypes(a, b)).not.toContain('六冲');
        tested += 1;
      }
    }
    expect(tested).toBe(132);
  });

  it('六害、相破（12 组全量穷举，双向判定）', () => {
    const haiPairs = ['子未', '丑午', '寅巳', '卯辰', '申亥', '酉戌'];
    const poPairs = ['子酉', '丑辰', '寅亥', '卯午', '巳申', '未戌'];
    const setOf = (pairs: string[]) => new Set(pairs.flatMap((p) => [p, p[1] + p[0]]));
    const haiSet = setOf(haiPairs);
    const poSet = setOf(poPairs);
    for (const a of BRANCHES) {
      for (const b of BRANCHES) {
        if (a === b) continue;
        expect(pairTypes(a, b).includes('六害')).toBe(haiSet.has(a + b));
        expect(pairTypes(a, b).includes('相破')).toBe(poSet.has(a + b));
      }
    }
  });

  it('六合 6 组、天干五合 5 组双向判定', () => {
    const liuhe = ['子丑', '寅亥', '卯戌', '辰酉', '巳申', '午未'];
    for (const p of liuhe) {
      expect(pairTypes(p[0], p[1])).toContain('六合');
      expect(pairTypes(p[1], p[0])).toContain('六合');
    }
    for (const [a, b] of [['甲', '己'], ['乙', '庚'], ['丙', '辛'], ['丁', '壬'], ['戊', '癸']]) {
      const r = computeGanZhiRelations({
        natal: null,
        decade: { stem: b, branch: '午' },
        annual: { stem: a, branch: '子' },
      }).filter((x) => x.type === '五合' && x.scope === '流年大运');
      expect(r.length).toBe(1);
      expect(r[0].text).toBe(`${a}${b}相合`);
    }
  });

  it('相刑：子卯双向；寅巳申任两支、丑戌未任两支；三支齐记三刑（且不再重复记相刑）', () => {
    for (const [a, b] of [['子', '卯'], ['卯', '子']]) {
      expect(pairTypes(a, b)).toContain('相刑');
    }
    for (const group of [['寅', '巳', '申'], ['丑', '戌', '未']]) {
      for (let i = 0; i < 3; i += 1) {
        for (let j = 0; j < 3; j += 1) {
          if (i === j) continue;
          expect(pairTypes(group[i], group[j])).toContain('相刑');
          expect(pairTypes(group[i], group[j])).not.toContain('三刑');
        }
      }
      // 三支齐：原局年寅、月巳、日申（午未时支避开其他关系组）
      const triple = computeGanZhiRelations({
        natal: { year: { stem: '甲', branch: group[0] }, month: { stem: '丙', branch: group[1] }, day: { stem: '壬', branch: group[2] }, hour: { stem: '庚', branch: '酉' } },
      });
      const sanxing = triple.filter((r) => r.type === '三刑');
      expect(sanxing).toHaveLength(1);
      expect([...sanxing[0].branches].sort()).toEqual([...group].sort());
      expect(triple.some((r) => r.type === '相刑')).toBe(false);
    }
  });

  it('自刑：辰辰、午午、酉酉、亥亥（不同柱见两个）记自刑；同支单见不记', () => {
    for (const b of ['辰', '午', '酉', '亥']) {
      expect(pairTypes(b, b)).toContain('自刑');
    }
    const r = computeGanZhiRelations({
      natal: { year: { stem: '甲', branch: '辰' }, month: { stem: '丙', branch: '辰' }, day: { stem: '壬', branch: '子' }, hour: { stem: '庚', branch: '申' } },
    });
    expect(r.filter((x) => x.type === '自刑' && x.branches.length === 2)).toHaveLength(1);
  });

  it('三合、三会须三支齐全：缺任一支均不成立，三支齐全成立', () => {
    const groups: Array<{ chars: string; type: BaziRelationType; other: string[] }> = [
      { chars: '申子辰', type: '三合', other: ['寅', '卯', '巳', '午', '未', '酉', '戌', '亥'] },
      { chars: '寅午戌', type: '三合', other: ['子', '丑', '卯', '辰', '巳', '未', '申', '酉'] },
      { chars: '巳酉丑', type: '三合', other: ['子', '寅', '卯', '辰', '午', '未', '戌', '亥'] },
      { chars: '亥卯未', type: '三合', other: ['子', '丑', '寅', '辰', '巳', '午', '申', '酉'] },
      { chars: '寅卯辰', type: '三会', other: ['子', '丑', '巳', '午', '未', '申', '酉', '戌'] },
      { chars: '巳午未', type: '三会', other: ['子', '丑', '寅', '卯', '申', '酉', '戌', '亥'] },
      { chars: '申酉戌', type: '三会', other: ['子', '丑', '寅', '卯', '辰', '巳', '午', '亥'] },
      { chars: '亥子丑', type: '三会', other: ['寅', '卯', '辰', '巳', '午', '未', '申', '酉'] },
    ];
    const pickStem = (br: string) => (yinYangOk('甲', br) ? '甲' : '乙');
    for (const g of groups) {
      const cs = g.chars.split('');
      const full = computeGanZhiRelations({
        natal: { year: { stem: pickStem(cs[0]), branch: cs[0] }, month: { stem: pickStem(cs[1]), branch: cs[1] }, day: { stem: pickStem(cs[2]), branch: cs[2] }, hour: { stem: '甲', branch: g.other[0] } },
      });
      expect(full.some((r) => r.type === g.type && cs.every((ch) => r.branches.includes(ch)))).toBe(true);

      for (let skip = 0; skip < 3; skip += 1) {
        for (const repl of g.other) {
          if (cs.includes(repl)) continue;
          const trio = cs.map((c, idx) => (idx === skip ? repl : c));
          const hourBr = g.other.find((b) => b !== repl && !trio.includes(b))!;
          const part = computeGanZhiRelations({
            natal: {
              year: { stem: pickStem(trio[0]), branch: trio[0] },
              month: { stem: pickStem(trio[1]), branch: trio[1] },
              day: { stem: pickStem(trio[2]), branch: trio[2] },
              hour: { stem: pickStem(hourBr), branch: hourBr },
            },
          });
          expect(part.some((r) => r.type === g.type && cs.every((ch) => r.branches.includes(ch)))).toBe(false);
        }
      }
    }
  });

  it('范围：覆盖原局内部、大运与原局、流年与原局、流年与当前大运，且流年干支重复不重复计入自身', () => {
    const relations = computeGanZhiRelations({
      natal: { year: { stem: '甲', branch: '子' }, month: { stem: '丙', branch: '午' }, day: { stem: '壬', branch: '卯' }, hour: { stem: '庚', branch: '申' } },
      decade: { stem: '戊', branch: '子' },
      annual: { stem: '庚', branch: '午' },
    });
    const scopes = new Set(relations.map((r) => r.scope));
    expect(scopes.has('原局')).toBe(true);
    expect(scopes.has('大运')).toBe(true);
    expect(scopes.has('流年')).toBe(true);
    expect(scopes.has('流年大运')).toBe(true);

    // 原局：年子 vs 月午 = 六冲
    expect(relations.some((r) => r.scope === '原局' && r.type === '六冲' && r.positions.includes('年') && r.positions.includes('月'))).toBe(true);
    // 大运子 vs 原局年子：子子非自刑，无关系；大运子 vs 原局月午 = 六冲
    expect(relations.some((r) => r.scope === '大运' && r.type === '六冲' && r.positions.includes('大运') && r.positions.includes('月'))).toBe(true);
    // 流年午 vs 原局年子 = 六冲；流年午 vs 大运子 = 六冲（流年大运）
    expect(relations.some((r) => r.scope === '流年' && r.type === '六冲' && r.positions.includes('流年') && r.positions.includes('年'))).toBe(true);
    expect(relations.some((r) => r.scope === '流年大运' && r.type === '六冲' && r.positions.includes('流年') && r.positions.includes('大运'))).toBe(true);
    // 大运与原局的比较：大运不会与自己比较
    expect(relations.filter((r) => r.scope === '大运').every((r) => r.positions.includes('大运') && !r.positions.includes('流年'))).toBe(true);
    // 确定性
    const again = computeGanZhiRelations({
      natal: { year: { stem: '甲', branch: '子' }, month: { stem: '丙', branch: '午' }, day: { stem: '壬', branch: '卯' }, hour: { stem: '庚', branch: '申' } },
      decade: { stem: '戊', branch: '子' },
      annual: { stem: '庚', branch: '午' },
    });
    expect(again).toEqual(relations);
  });
});

describe('刑冲合害：柱位保留与显示合并', () => {
  // 年戌同时冲月辰与日辰
  const natal = {
    year: { stem: '甲', branch: '戌' },
    month: { stem: '丙', branch: '辰' },
    day: { stem: '戊', branch: '辰' },
    hour: { stem: '庚', branch: '午' },
  };

  it('同一干支组合落在多组柱位时逐组记录，日支不因前面已出现而丢失', () => {
    const clashes = computeGanZhiRelations({ natal }).filter((r) => r.type === '六冲');
    expect(clashes.map((r) => r.positions.join(''))).toEqual(['年月', '年日']);
  });

  it('合并后每个关系只有一行，柱位分组列出，且不改动入参', () => {
    const relations = computeGanZhiRelations({ natal });
    const before = JSON.stringify(relations);
    const merged = mergeRelations(relations);
    expect(merged.filter((r) => r.type === '六冲').map((r) => [r.text, r.positionGroups])).toEqual([
      ['戌辰相冲', ['年月', '年日']],
    ]);
    expect(JSON.stringify(relations)).toBe(before);
  });

  it('干支顺序相反视为同一关系；范围或类型不同不合并', () => {
    const base = { stems: [], positions: ['年', '月'] as const, text: '' };
    const merged = mergeRelations([
      { ...base, type: '六冲', scope: '原局', branches: ['子', '午'], positions: ['年', '月'] },
      { ...base, type: '六冲', scope: '原局', branches: ['午', '子'], positions: ['月', '时'] },
      { ...base, type: '六冲', scope: '大运', branches: ['子', '午'], positions: ['大运', '月'] },
      { ...base, type: '六害', scope: '原局', branches: ['子', '午'], positions: ['年', '日'] },
    ]);
    expect(merged.map((r) => r.positionGroups)).toEqual([['年月', '月时'], ['大运月'], ['年日']]);
  });
});

describe('神煞与旬空、十二长生（工单 04）：穷举对照表', () => {
  const find = (shenSha: Array<{ name: string; branches: string[]; positions: string[] }>, name: string) =>
    shenSha.filter((s) => s.name === name);

  it('天乙贵人：甲戊庚丑未、乙己子申、丙丁亥酉、壬癸卯巳、辛寅午（以日干查四支）', () => {
    const table: Record<string, string[]> = {
      甲: ['丑', '未'], 戊: ['丑', '未'], 庚: ['丑', '未'],
      乙: ['子', '申'], 己: ['子', '申'],
      丙: ['亥', '酉'], 丁: ['亥', '酉'],
      壬: ['卯', '巳'], 癸: ['卯', '巳'], 辛: ['寅', '午'],
    };
    for (const [stem, targets] of Object.entries(table)) {
      for (const target of targets) {
        const r = analyzeBaziChart(basisOf(placeBranch(stem, target, 0, targets.filter((t) => t !== target))));
        const hits = find(r.shenSha, '天乙贵人');
        expect(hits).toHaveLength(1);
        expect(hits[0].branches).toEqual([target]);
        expect(hits[0].positions).toEqual(['年']);
      }
      // 反例：四支均不在 targets 中，日干仍为 stem（枚举合法组合找一个）
      const sameParityStems = STEMS.filter((_, idx) => idx % 2 === STEMS.indexOf(stem as (typeof STEMS)[number]) % 2);
      const bs = BRANCHES.filter((b) => !targets.includes(b));
      const db = bs.find((b) => yinYangOk(stem, b))!;
      const b0 = bs.find((b) => yinYangOk(sameParityStems[0], b))!;
      const b1 = bs.find((b) => yinYangOk(sameParityStems[1], b))!;
      const b3 = bs.find((b) => yinYangOk(sameParityStems[2], b))!;
      const rNeg = analyzeBaziChart(basisOf([[sameParityStems[0], b0], [sameParityStems[1], b1], [stem, db], [sameParityStems[2], b3]]));
      expect(find(rNeg.shenSha, '天乙贵人')).toHaveLength(0);
    }
  });

  it('文昌、禄神、羊刃（仅阳干）：以日干查四支', () => {
    const wenchang: Record<string, string> = { 甲: '巳', 乙: '午', 丙: '申', 丁: '酉', 戊: '申', 己: '酉', 庚: '亥', 辛: '子', 壬: '寅', 癸: '卯' };
    const lu: Record<string, string> = { 甲: '寅', 乙: '卯', 丙: '巳', 丁: '午', 戊: '巳', 己: '午', 庚: '申', 辛: '酉', 壬: '亥', 癸: '子' };
    const yangren: Record<string, string> = { 甲: '卯', 丙: '午', 戊: '午', 庚: '酉', 壬: '子' };
    for (const stem of STEMS) {
      const w = wenchang[stem];
      const r1 = analyzeBaziChart(basisOf(placeBranch(stem, w, 1)));
      expect(find(r1.shenSha, '文昌').flatMap((x) => x.branches)).toContain(w);
      expect(find(r1.shenSha, '文昌')[0].positions).toEqual(['月']);

      const l = lu[stem];
      const r2 = analyzeBaziChart(basisOf(placeBranch(stem, l, 0)));
      expect(find(r2.shenSha, '禄神').flatMap((x) => x.branches)).toEqual([l]);
      expect(find(r2.shenSha, '禄神')[0].positions).toEqual(['年']);

      const yr = yangren[stem];
      const r3 = analyzeBaziChart(basisOf(placeBranch(stem, yr ?? '子', 3)));
      if (yr) {
        expect(find(r3.shenSha, '羊刃').flatMap((x) => x.branches)).toEqual([yr]);
      } else {
        expect(find(r3.shenSha, '羊刃')).toHaveLength(0);
      }
    }
  });

  it('桃花、驿马、华盖、将星：分别以年支和日支查', () => {
    const tables = {
      桃花: { 申: '酉', 子: '酉', 辰: '酉', 寅: '卯', 午: '卯', 戌: '卯', 巳: '午', 酉: '午', 丑: '午', 亥: '子', 卯: '子', 未: '子' },
      驿马: { 申: '寅', 子: '寅', 辰: '寅', 寅: '申', 午: '申', 戌: '申', 巳: '亥', 酉: '亥', 丑: '亥', 亥: '巳', 卯: '巳', 未: '巳' },
      华盖: { 申: '辰', 子: '辰', 辰: '辰', 寅: '戌', 午: '戌', 戌: '戌', 巳: '丑', 酉: '丑', 丑: '丑', 亥: '未', 卯: '未', 未: '未' },
      将星: { 申: '子', 子: '子', 辰: '子', 寅: '午', 午: '午', 戌: '午', 巳: '酉', 酉: '酉', 丑: '酉', 亥: '卯', 卯: '卯', 未: '卯' },
    } as const;
    const stemFor = (br: string) => (yinYangOk('甲', br) ? '甲' : '乙');

    for (const [name, table] of Object.entries(tables)) {
      for (const [refBranch, target] of Object.entries(table)) {
        // 年支查：年支与参照日支均为 refBranch，时支为 target，月支为 refBranch（纯参照不含目标）
        const byYear = analyzeBaziChart(basisOf([[stemFor(refBranch), refBranch], [stemFor(refBranch), refBranch], [stemFor(refBranch), refBranch], [stemFor(target), target]]));
        const yHit = find(byYear.shenSha, name);
        expect(yHit).toHaveLength(1);
        expect(yHit[0].branches).toEqual([target]);
        expect(yHit[0].positions).toContain('时');

        // 日支查：日支为 refBranch，月支放 target（年支同时含 refBranch 不影响「月」在命中位置内）
        const byDay = analyzeBaziChart(basisOf([[stemFor(refBranch), refBranch], [stemFor(target), target], [stemFor(refBranch), refBranch], [stemFor(target), target]]));
        expect(find(byDay.shenSha, name).some((h) => h.positions.includes('月') && h.branches.includes(target))).toBe(true);
      }
      // 阴性对照：四支全为 b 时，命中与否当且仅当 table[b] === b（本表各支均不自映射，故恒不命中）
      for (const b of BRANCHES) {
        const r = analyzeBaziChart(basisOf([[stemFor(b), b], [stemFor(b), b], [stemFor(b), b], [stemFor(b), b]]));
        const expectHit = (table as Record<string, string>)[b] === b;
        expect(find(r.shenSha, name).length > 0).toBe(expectHit);
      }
    }
  });

  it('孤辰、寡宿：以年支查', () => {
    const gu: Record<string, string> = { 亥: '寅', 子: '寅', 丑: '寅', 寅: '巳', 卯: '巳', 辰: '巳', 巳: '申', 午: '申', 未: '申', 申: '亥', 酉: '亥', 戌: '亥' };
    const gua: Record<string, string> = { 亥: '戌', 子: '戌', 丑: '戌', 寅: '丑', 卯: '丑', 辰: '丑', 巳: '辰', 午: '辰', 未: '辰', 申: '未', 酉: '未', 戌: '未' };
    const stemFor = (br: string) => (yinYangOk('甲', br) ? '甲' : '乙');
    for (const b of BRANCHES) {
      const r = analyzeBaziChart(basisOf([[stemFor(b), b], [stemFor(gu[b]), gu[b]], [stemFor(gua[b]), gua[b]], [stemFor(b), b]]));
      expect(find(r.shenSha, '孤辰').flatMap((x) => x.branches)).toEqual([gu[b]]);
      expect(find(r.shenSha, '孤辰')[0].positions).toEqual(['月']);
      expect(find(r.shenSha, '寡宿').flatMap((x) => x.branches)).toEqual([gua[b]]);
      expect(find(r.shenSha, '寡宿')[0].positions).toEqual(['日']);
    }
  });

  it('魁罡：日柱为庚辰、庚戌、壬辰、戊戌，其余日柱不取', () => {
    for (const name of ['庚辰', '庚戌', '壬辰', '戊戌']) {
      const r = analyzeBaziChart(basisOf([['甲', '子'], ['乙', '丑'], [name[0], name[1]], ['丙', '午']]));
      expect(find(r.shenSha, '魁罡')).toHaveLength(1);
      expect(find(r.shenSha, '魁罡')[0].positions).toEqual(['日']);
    }
    for (const name of ['庚寅', '壬申', '戊辰', '甲午']) {
      const r = analyzeBaziChart(basisOf([['甲', '子'], ['乙', '丑'], [name[0], name[1]], ['丙', '午']]));
      expect(find(r.shenSha, '魁罡')).toHaveLength(0);
    }
  });

  it('旬空：壬辰日旬空午未；甲子日旬空戌亥（全 60 甲子与 tyme 一致）', async () => {
    const { SixtyCycle } = await import('tyme4ts');
    const r1 = analyzeBaziChart(basisOf([['甲', '子'], ['丙', '寅'], ['壬', '辰'], ['庚', '子']]));
    expect(r1.voidBranches).toEqual(['午', '未']);
    const r2 = analyzeBaziChart(basisOf([['甲', '子'], ['丙', '寅'], ['甲', '子'], ['庚', '子']]));
    expect(r2.voidBranches).toEqual(['戌', '亥']);

    for (let s = 0; s < 10; s += 1) {
      for (let i = 0; i < 6; i += 1) {
        const idx = s + i * 10;
        const bIdx = idx % 12;
        if (Math.abs(idx % 10 - bIdx % 10) % 2 !== 0) continue;
        const day = STEMS[s] + BRANCHES[bIdx];
        const expected = SixtyCycle.fromName(day).getExtraEarthBranches().map((b) => b.getName());
        const r = analyzeBaziChart(basisOf([['甲', '子'], ['丙', '寅'], [STEMS[s], BRANCHES[bIdx]], ['庚', '午']]));
        expect(r.voidBranches).toEqual(expected);
      }
    }
    // 消除未使用告警占位
    expect(ganzhi(0, 0)).toBe('甲子');
  });

  it('十二长生：按年、月、日、时四支顺序给日主落宫，与 tyme 一致', async () => {
    const { HeavenStem, EarthBranch } = await import('tyme4ts');
    const r = analyzeBaziChart(basisOf([['甲', '申'], ['乙', '子'], ['壬', '辰'], ['丙', '午']]));
    expect(r.dayMasterStages).toEqual(['长生', '帝旺', '墓', '胎']);

    for (const stem of STEMS) {
      const bs = ['寅', '卯', '辰', '巳'];
      const stOf = (br: string) => (yinYangOk('甲', br) ? '甲' : '乙');
      const b = basisOf([[stOf(bs[0]), bs[0]], [stOf(bs[1]), bs[1]], [stem, bs[2]], [stOf(bs[3]), bs[3]]]);
      // 日柱 stem 与 bs[2] 同阴阳时不变；否则 basisOf 顺推一位同阴阳天干，期望同步用该天干
      const actualStem = b.dayMaster.stem;
      const rr = analyzeBaziChart(b);
      const expected = bs.map((br) => HeavenStem.fromName(actualStem).getTerrain(EarthBranch.fromName(br)).getName());
      expect(rr.dayMasterStages).toEqual(expected);
    }
  });
});
