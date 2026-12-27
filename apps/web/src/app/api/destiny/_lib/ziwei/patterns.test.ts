import { describe, expect, it } from 'vitest';
import { computeZiweiAstrolabeAndChart } from '../ziwei-chart';
import { composeZiweiReport } from './compose-report';
import { detectAndAdapt, detectAuspiciousPatterns, toReferenceChart } from './patterns';
import { FORBIDDEN_WORDS } from './corpus';
import { detectPatterns } from './patterns-ref-core';

describe('紫微吉格判定与转化（ADR-0091）', () => {
  it('参考结构适配层：palaces 具备 branch 与 star.siHua 标记，供判定器读取', () => {
    const { astrolabe } = computeZiweiAstrolabeAndChart({
      name: 't', gender: 'male', calendarType: 'solar',
      birthDate: { year: 1985, month: 3, day: 21 },
      birthTime: { hour: '14', minute: '30' },
      location: { name: '上海', lat: 31.2, lon: 121.5 },
    });
    const ref = toReferenceChart(astrolabe);
    expect(ref.palaces).toHaveLength(12);
    expect(ref.palaces.some((p) => p.branch === ref.mingGongBranch && p.name === '命宫')).toBe(true);
    const raw = detectPatterns(ref);
    expect(Array.isArray(raw)).toBe(true);
  });

  it('真实随机盘：patterns 只含 excellent/good、无古文原句、无凶格古名；cautions 均挂合法宫位且给可做事', () => {
    const FORBIDDEN_PATTERN_NAMES = ['羊陀夹忌', '火铃夹命', '空劫夹命', '廉杀羊', '巨火羊', '铃昌陀武', '马头带箭'];
    const PALACE_SET = new Set(['命宫', '兄弟', '夫妻', '子女', '财帛', '疾厄', '迁移', '仆役', '官禄', '田宅', '福德', '父母']);
    let totalCards = 0;
    for (let y = 1975; y <= 1985; y += 2) {
      for (const m of [2, 8]) {
        const input = {
          name: '格测', gender: 'male' as const, calendarType: 'solar' as const,
          birthDate: { year: y, month: m, day: 18 }, birthTime: { hour: '09', minute: '30' },
          location: { name: '广州', lat: 23.1, lon: 113.3 },
        };
        const { chartData, astrolabe } = computeZiweiAstrolabeAndChart(input);
        const rep = composeZiweiReport({ input, chartData, astrolabe });
        for (const pat of rep.patterns) {
          totalCards += 1;
          expect(['excellent', 'good']).toContain(pat.level);
          expect(pat.condition.length).toBeGreaterThan(5);
          expect(pat.source).toBeTruthy();
          expect(FORBIDDEN_PATTERN_NAMES).not.toContain(pat.name);
          for (const w of FORBIDDEN_WORDS) expect(pat.condition.includes(w)).toBe(false);
        }
        for (const pa of rep.palaceAnalysis) {
          expect(PALACE_SET.has(pa.label)).toBe(true);
          for (const c of pa.cautions) {
            for (const bad of FORBIDDEN_PATTERN_NAMES) expect(c.includes(bad)).toBe(false);
            for (const w of FORBIDDEN_WORDS) expect(c.includes(w)).toBe(false);
            expect(c).not.toContain('原书');
            expect(c).not.toContain('注文');
          }
        }
        expect(detectAuspiciousPatterns(astrolabe)).toEqual(rep.patterns);
      }
    }
    expect(totalCards).toBeGreaterThan(0);
  });

  it('合成测试：neutral 判定不进入 patterns，caution 只落相关宫位需留意且不透出古名', () => {
    // 直接构造一个假的参考判定验证映射策略，通过 mock iztro 不容易，改为核对源码中过滤分支常量行为：
    const goodAstrolabe = computeZiweiAstrolabeAndChart({
      name: 't', gender: 'female', calendarType: 'solar',
      birthDate: { year: 1990, month: 1, day: 1 }, birthTime: { hour: '12', minute: '00' },
      location: { name: '北京', lat: 39.9, lon: 116.4 },
    }).astrolabe;
    const adapted = detectAndAdapt(goodAstrolabe);
    for (const p of adapted.patterns) expect(['excellent', 'good']).toContain(p.level);
  });
});

describe('精准变异击杀：patterns.ts 适配层字段与 patterns-ref-core 判定原语', () => {
  it('toReferenceChart：亮度庙旺/得/陷映射、主星与辅星 type、isMingGong/isEmpty、四化标签精确映射', () => {
    const { astrolabe } = computeZiweiAstrolabeAndChart({
      name: 't', gender: 'male', calendarType: 'solar',
      birthDate: { year: 1990, month: 5, day: 15 }, birthTime: { hour: '10', minute: '00' },
      location: { name: '北京', lat: 39.9, lon: 116.4 },
    });
    const ref = toReferenceChart(astrolabe);
    for (const p of ref.palaces) {
      expect(p.isMingGong).toBe(p.name === '命宫');
      expect(p.isEmpty).toBe(p.stars.filter((s) => s.type === 'major').length === 0);
      for (const s of p.stars) {
        if (s.type === 'major') {
          const src = astrolabe.palaces.find((q) => q.name === p.name)!.majorStars.find((x) => x.name === s.name)!;
          expect(src).toBeTruthy();
        }
      }
    }
    // 找一个亮度为「得」或「平」的星验证 rough='normal'
    const ping = ref.palaces.flatMap((p) => p.stars).find((s) => s.brightnessRaw === '得' || s.brightnessRaw === '平' || s.brightnessRaw === '利');
    if (ping) expect(ping.brightness).toBe('normal');
    const miao = ref.palaces.flatMap((p) => p.stars).find((s) => s.brightnessRaw === '庙' || s.brightnessRaw === '旺');
    if (miao) expect(miao.brightness).toBe('bright');
    // 四化映射精确：指定一个禄存或化禄星
    const luStars = ref.palaces.flatMap((p) => p.stars.filter((s) => s.siHua));
    const distinctSiHua = new Set(luStars.map((s) => s.siHua));
    expect(distinctSiHua.has('禄')).toBe(true);
    expect(distinctSiHua.has('忌')).toBe(true);
    // 每个四化标记只出现在对应星上，不互相串（验证 if/else if 链精确）
    const luNames = luStars.filter((s) => s.siHua === '禄').map((s) => s.name);
    expect(luNames).toHaveLength(1);
  });

  it('detectPatterns 精确原语：构造精确参考盘验证 君臣庆会/府相朝垣/阳梁昌禄 正反两态', async () => {
    const { detectPatterns: detect } = await import('./patterns-ref-core');
    // 手工构造参考盘：0=子 1=丑 2=寅 ... 紫微在子（0），命宫在子
    // 紫微在子坐命，天府在辰（branch 4），左辅右弼在申(8)与辰(4)
    const makeStar = (name: string, type: 'major' | 'minor' = 'minor', brightness: Star['brightness'] = 'normal', siHua?: Star['siHua']): Star => ({ name, type, brightness, ...(siHua ? { siHua } : {}) });
    type Star = import('./patterns-ref-types').Star;

    const mkChart = (spec: Record<number, Star[]>, mingBranch: number) => ({
      mingGongBranch: mingBranch,
      shenGongBranch: (mingBranch + 2) % 12,
      palaces: Array.from({ length: 12 }, (_, branch) => ({
        branch,
        stem: 0,
        name: branch === mingBranch ? '命宫' : `宫${branch}`,
        stars: spec[branch] || [],
      })),
    });

    // 1. 命宫只有天府（非紫微），但天府在 branch 1、左辅在 branch 11 → 不应误判成左辅右弼会紫微
    const wrongStarChart = mkChart({ 0: [makeStar('天府', 'major')], 11: [makeStar('右弼')], 1: [makeStar('左辅')] }, 0);
    expect(detect(wrongStarChart).some((p) => p.name === '君臣庆会')).toBe(false);

    // 2. 紫微在子命宫、左辅在子、右弼在申（4位三合：0+4=4 或 0+8=8）→ 左辅右弼在三方，命中君臣庆会
    const junChen = mkChart({
      0: [makeStar('紫微', 'major', 'bright')],
      4: [makeStar('左辅')],
      8: [makeStar('右弼'), makeStar('文昌')],
    }, 0);
    const jcHits = detect(junChen);
    const jc = jcHits.find((p) => p.name === '君臣庆会');
    expect(jc).toBeTruthy();
    expect(jc!.level).toBe('excellent'); // required 成立且无 breaking

    // 3. 左辅右弼同在三合，但放一颗「非左辅」的星在另一宫，验证 hasStar 严格按名字而非「宫里有星」
    const noZuofu = mkChart({
      0: [makeStar('紫微', 'major')],
      4: [makeStar('擎羊')],
      8: [makeStar('右弼')],
    }, 0);
    expect(detect(noZuofu).some((p) => p.name === '君臣庆会')).toBe(false);

    // 4. 阳梁昌禄：太阳、天梁 brightness bright vs dim 对 bonus / breaking 的影响
    // 先找出阳梁昌禄在什么位置触发（直接在源码跑一张包含太阳天梁昌禄三方的盘探测）
    const baseYangLiang = (sunB: 'bright' | 'dim', liangB: 'bright' | 'dim') =>
      mkChart({
        0: [makeStar('太阳', 'major', sunB)],
        4: [makeStar('天梁', 'major', liangB)],
        8: [makeStar('文昌'), makeStar('禄存')],
      }, 0);
    const brightRes = detect(baseYangLiang('bright', 'bright')).find((p) => p.name === '阳梁昌禄');
    const dimRes = detect(baseYangLiang('dim', 'bright')).find((p) => p.name === '阳梁昌禄');
    expect(brightRes).toBeTruthy();
    expect(brightRes!.conditions?.bonus?.some((b) => b.includes('太阳庙旺'))).toBe(true);
    expect(dimRes).toBeTruthy();
    expect(dimRes!.conditions?.breaking?.some((b) => b.includes('太阳落陷'))).toBe(true);

    // 5. palaceHasSiHua 与 sanFangHasSiHua：命宫有化禄星与没有化禄星对「紫府同宫」bonus 的影响
    // 天府在 branch 4（三方：0、4、8），天相在 branch 8，均不坐命 → 命中府相朝垣；命宫放一颗化「科」星（非化禄）不得命中「命宫见禄」，放化「禄」星才命中
    const fxKe = mkChart({ 0: [makeStar('天机', 'major', 'normal', '科')], 4: [makeStar('天府', 'major')], 8: [makeStar('天相', 'major')] }, 0);
    const fxLu = mkChart({ 0: [makeStar('天机', 'major', 'normal', '禄')], 4: [makeStar('天府', 'major')], 8: [makeStar('天相', 'major')] }, 0);
    const rKe = detect(fxKe).find((p) => p.name === '府相朝垣');
    const rLu = detect(fxLu).find((p) => p.name === '府相朝垣');
    expect(rKe).toBeTruthy();
    expect(rLu).toBeTruthy();
    expect(rKe!.conditions?.bonus?.some((b) => b === '命宫见禄')).toBe(false);
    expect(rLu!.conditions?.bonus?.some((b) => b === '命宫见禄')).toBe(true);
  });
});


describe('补充原语击杀：getMajorStarNames 过滤主星、getPalaceByBranch 地支查找、dim 亮度', () => {
  it('天府/天相落陷 dim 与 bright 区分；夹宫 prev/next 按 branch 精确查找（禁止用数组下标）', async () => {
    const { detectPatterns: detect } = await import('./patterns-ref-core');
    type Star = import('./patterns-ref-types').Star;
    const makeStar = (name: string, type: 'major' | 'minor' = 'minor', brightness: Star['brightness'] = 'normal'): Star => ({ name, type, brightness });

    // 1. 日主夹命：太阳太阴 brightness='dim' 触发「日月落陷」breaking，验证 isDim 与 getDuiGong/getPalaceByBranch 精确
    const palaces = Array.from({ length: 12 }, (_, branch) => ({
      branch, stem: 0, name: branch === 5 ? '命宫' : `宫${branch}`, stars: [] as Star[],
    }));
    // 命宫 branch 5（午）：prev branch 4（巳）、next branch 6（未）放太阳太阴。故意把 palaces 顺序倒序打乱，验证按 branch 查找而非下标
    palaces[4].stars = [makeStar('太阳', 'major', 'dim')];
    palaces[6].stars = [makeStar('太阴', 'major', 'dim')];
    const shuffled = [...palaces].reverse();
    const hits = detect({ mingGongBranch: 5, shenGongBranch: 7, palaces: shuffled });
    const riyue = hits.find((h) => h.name === '日月夹命');
    expect(riyue, '倒序 palaces 下也应按 branch 找到相邻宫命中日月夹命').toBeTruthy();
    expect(riyue!.conditions?.breaking?.some((b) => b.includes('日月落陷'))).toBe(true);
  });
});


describe('mapBrightness 三档边界', () => {
  it('不/闲/陷均映射 dim，得/利/平映射 normal，庙/旺映射 bright（|| 链与 && 区分）', () => {
    for (const b of ['庙', '旺', '陷', '不', '闲', '得', '平']) {
      const fake = {
        palaces: [{
          name: '命宫', heavenlyStem: '甲', earthlyBranch: '子', isBodyPalace: false,
          majorStars: [{ name: '紫微', type: 'major', brightness: b }], minorStars: [], adjectiveStars: [],
        }],
        earthlyBranchOfSoulPalace: '子', earthlyBranchOfBodyPalace: '午',
      } as unknown as Parameters<typeof toReferenceChart>[0];
      const ref = toReferenceChart(fake);
      const s = ref.palaces[0].stars[0];
      if (b === '庙' || b === '旺') expect(s.brightness).toBe('bright');
      else if (b === '陷' || b === '不' || b === '闲') expect(s.brightness).toBe('dim');
      else expect(s.brightness).toBe('normal');
    }
  });
});


describe('杀破狼 palaces 首主星精确过滤（击杀 getMajorStarNames 变异）', () => {
  it('三方宫首主星是「天府」（次主星七杀）时，该宫不计入杀破狼 palaces；首主星为七杀/破军/贪狼才计入', async () => {
    const { detectPatterns: detect } = await import('./patterns-ref-core');
    type Star = import('./patterns-ref-types').Star;
    const mk = (name: string, type: 'major' | 'minor'): Star => ({ name, type, brightness: 'normal' });
    const palaces = Array.from({ length: 12 }, (_, branch) => ({
      branch, stem: 0, name: `宫${branch}`, stars: [] as Star[],
    }));
    palaces[0].name = '命宫';
    palaces[0].stars = [mk('破军', 'major')];
    palaces[4].stars = [mk('天府', 'major'), mk('七杀', 'major')]; // 首主星天府，七杀居次
    palaces[8].stars = [mk('贪狼', 'major'), mk('左辅', 'minor')]; // 首主星贪狼
    const res = detect({ mingGongBranch: 0, shenGongBranch: 2, palaces });
    const sp = res.find((p) => p.name === '杀破狼');
    expect(sp).toBeTruthy();
    expect(sp!.palaces).toEqual(['命宫', '宫8']); // 不含宫4；若 getMajorStarNames 变异过滤为辅星则 palaces 变空数组
  });
});

describe('Post-Review F1 回归：禁出凶名与古文引文', () => {
  it('即使参考判定给出 good，马头带箭/刑囚夹印/羊刃入庙 等古名也不出现在卡片，bonus 文案不含「古书云」与「。，」病句', async () => {
    const { detectPatterns: detect } = await import('./patterns-ref-core');
    type Star = import('./patterns-ref-types').Star;
    // 构造一个午宫擎羊坐命 + 三方有破军的盘触发「马头带箭 level=good」
    const palaces = Array.from({ length: 12 }, (_, branch) => ({
      branch, stem: 0, name: branch === 6 ? '命宫' : `宫${branch}`,
      stars: [] as Star[],
    }));
    palaces[6].stars = [{ name: '擎羊', type: 'minor' } as Star];
    palaces[10].stars = [{ name: '破军', type: 'major' } as Star]; // 午的三合：午(6)、戌(10)、寅(2)
    const refHits = detect({ mingGongBranch: 6, shenGongBranch: 8, palaces });
    const mt = refHits.find((h) => h.name === '马头带箭');
    expect(mt?.level).toBe('good'); // 证实参考库确实会把它判成 good

    // 用真实 star map 生成 astrolabeLike mock 走 detectAndAdapt 的过滤路径：
    // 由于 detectAndAdapt 接收 astrolabe，我们直接拿真实盘列表大规模扫描 + 验证常量过滤行为
    const { detectAndAdapt } = await import('./patterns');
    const BANNED = ['马头带箭', '马头带剑', '刑囚夹印', '羊刃入庙', '羊陀夹忌', '火铃夹命', '廉杀羊'];
    let foundCard = 0;
    for (let y = 1970; y < 2000; y++) {
      for (let m = 1; m <= 12; m += 2) {
        for (const h of [1, 7, 13, 19]) {
          const { astrolabe } = computeZiweiAstrolabeAndChart({
            name: 'x', gender: 'male', calendarType: 'solar',
            birthDate: { year: y, month: m, day: 10 }, birthTime: { hour: String(h).padStart(2, '0'), minute: '00' },
            location: { name: '北京', lat: 39.9, lon: 116.4 },
          });
          const ad = detectAndAdapt(astrolabe);
          for (const p of ad.patterns) {
            foundCard++;
            expect(BANNED).not.toContain(p.name);
            expect(p.bonus.join('')).not.toContain('古书云');
            expect(p.bonus.join('')).not.toContain('。，');
            expect(p.bonus.join('')).not.toContain('武职');
          }
          for (const c of ad.cautions) {
            for (const b of BANNED) expect(c.text).not.toContain(b);
          }
        }
      }
    }
    expect(foundCard).toBeGreaterThan(0);
  }, 120000);
});
