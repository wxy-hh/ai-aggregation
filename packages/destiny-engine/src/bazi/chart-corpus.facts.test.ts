/**
 * 五维句子与盘面事实核对（固定 2,000 例）。
 * 藏干、六合、六冲、六害、刑的对照表在本文件独立书写，不调用生产代码的判定函数；
 * 每一句五维文案都要在 SENTENCES 里登记它声称的盘面情况，未登记的句子直接判失败。
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { computeBaziChart, type BaziChartInput } from '@repo/shared/bazi-chart';
import { analyzeBaziChart } from '@repo/shared/bazi-analysis';
import type { LifeDimensionKey } from '@repo/shared/destiny-report';
import { buildCorpusContext } from './context';
import { BAZI_BANNED_WORDS, composeChartSections } from './chart-corpus';

// ---------------------------------------------------------------------------
// 独立对照表
// ---------------------------------------------------------------------------

const STEMS = '甲乙丙丁戊己庚辛壬癸';
const BRANCHES = '子丑寅卯辰巳午未申酉戌亥';
/** 地支藏干（本气在前） */
const HIDDEN: Record<string, string> = {
  子: '癸', 丑: '己癸辛', 寅: '甲丙戊', 卯: '乙', 辰: '戊乙癸', 巳: '丙庚戊',
  午: '丁己', 未: '己丁乙', 申: '庚壬戊', 酉: '辛', 戌: '戊辛丁', 亥: '壬甲',
};
const pairSet = (list: string) => new Set(list.split(' ').flatMap((p) => [p, p[1] + p[0]]));
const HE = pairSet('子丑 寅亥 卯戌 辰酉 巳申 午未');
const CHONG = pairSet('子午 丑未 寅申 卯酉 辰戌 巳亥');
const HAI = pairSet('子未 丑午 寅巳 卯辰 申亥 酉戌');
const XING = pairSet('子卯 寅巳 寅申 巳申 丑戌 丑未 戌未');
const ZI_XING = new Set(['辰辰', '午午', '酉酉', '亥亥']);

type Kind = '比劫' | '食伤' | '财' | '官杀' | '印';
/** 某天干相对日干属于哪一类：按五行生克序号推算 */
function kindOf(dayStem: string, stem: string): Kind {
  const element = (s: string) => Math.floor(STEMS.indexOf(s) / 2);
  const delta = (element(stem) - element(dayStem) + 5) % 5;
  return (['比劫', '食伤', '财', '官杀', '印'] as const)[delta];
}
function isShiShen(dayStem: string, stem: string): boolean {
  return kindOf(dayStem, stem) === '食伤' && STEMS.indexOf(stem) % 2 === STEMS.indexOf(dayStem) % 2;
}

// ---------------------------------------------------------------------------
// 盘面事实
// ---------------------------------------------------------------------------

type Facts = {
  male: boolean;
  /** 年、月、时天干 */
  stems: string[];
  stemKinds: Kind[];
  hiddenKinds: Kind[];
  dayHiddenKinds: Kind[];
  branchMainKinds: Kind[];
  hasShiShenStem: boolean;
  hasSha: boolean;
  dayHe: boolean;
  neighborHe: boolean;
  dayChong: boolean;
  dayHai: boolean;
  dayXing: boolean;
  monthIsOutput: boolean;
  fireEarth: number;
  metalWater: number;
  water: number;
  fire: number;
  maxElement: number;
  outputPercent: number;
  level: string;
  monthBranch: string;
  hasShaStem: boolean;
  hasShangGuanStem: boolean;
  hasZhengGuanStem: boolean;
  officerBranchClashed: boolean;
  wealthBranchClashed: boolean;
};

function factsOf(
  pillars: Array<{ stem: string; branch: string }>,
  extra: Pick<Facts, 'male' | 'fireEarth' | 'metalWater' | 'water' | 'fire' | 'maxElement' | 'outputPercent' | 'level'>
): Facts {
  const dayStem = pillars[2].stem;
  const dayBranch = pillars[2].branch;
  const stems = [0, 1, 3].map((i) => pillars[i].stem);
  const others = [0, 1, 3].map((i) => pillars[i].branch);
  const hiddenStems = pillars.flatMap((p) => [...HIDDEN[p.branch]]);
  const punish = (b: string) => XING.has(dayBranch + b) || ZI_XING.has(dayBranch + b);
  const element = (s: string) => Math.floor(STEMS.indexOf(s) / 2);
  const monthMain = HIDDEN[pillars[1].branch][0];
  // 月支本气五行为日主所生即「月令属食伤」（辰戌丑未本气为土、亥子本气为水）
  const monthIsOutput = element(monthMain) === (element(dayStem) + 1) % 5;
  const branches = pillars.map((p) => p.branch);
  const clashedMain = (k: Kind) =>
    branches.some((b) => kindOf(dayStem, HIDDEN[b][0]) === k && branches.some((other) => CHONG.has(b + other)));
  const samePolarity = (s: string) => STEMS.indexOf(s) % 2 === STEMS.indexOf(dayStem) % 2;
  return {
    ...extra,
    hasShangGuanStem: stems.some((s) => kindOf(dayStem, s) === '食伤' && !samePolarity(s)),
    hasZhengGuanStem: stems.some((s) => kindOf(dayStem, s) === '官杀' && !samePolarity(s)),
    officerBranchClashed: clashedMain('官杀'),
    wealthBranchClashed: clashedMain('财'),
    stems,
    stemKinds: stems.map((s) => kindOf(dayStem, s)),
    hiddenKinds: hiddenStems.map((s) => kindOf(dayStem, s)),
    dayHiddenKinds: [...HIDDEN[dayBranch]].map((s) => kindOf(dayStem, s)),
    branchMainKinds: pillars.map((p) => kindOf(dayStem, HIDDEN[p.branch][0])),
    hasShiShenStem: stems.some((s) => isShiShen(dayStem, s)),
    hasSha: [...stems, ...hiddenStems].some(
      (s) => kindOf(dayStem, s) === '官杀' && STEMS.indexOf(s) % 2 === STEMS.indexOf(dayStem) % 2
    ),
    dayHe: others.some((b) => HE.has(dayBranch + b)),
    neighborHe: [pillars[1].branch, pillars[3].branch].some((b) => HE.has(dayBranch + b)),
    dayChong: others.some((b) => CHONG.has(dayBranch + b)),
    dayHai: others.some((b) => HAI.has(dayBranch + b)),
    dayXing: others.some(punish) || hasTripleXing(pillars.map((p) => p.branch), dayBranch),
    monthIsOutput,
    monthBranch: pillars[1].branch,
    hasShaStem: stems.some(
      (s) => kindOf(dayStem, s) === '官杀' && STEMS.indexOf(s) % 2 === STEMS.indexOf(dayStem) % 2
    ),
  };
}

/** 三刑齐全且含日支 */
function hasTripleXing(branches: string[], dayBranch: string): boolean {
  return ['寅巳申', '丑戌未'].some((g) => g.includes(dayBranch) && [...g].every((b) => branches.includes(b)));
}

const spouse = (f: Facts): Kind => (f.male ? '财' : '官杀');
const inStem = (f: Facts, k: Kind) => f.stemKinds.includes(k);
const inHidden = (f: Facts, k: Kind) => f.hiddenKinds.includes(k);
const anywhere = (f: Facts, k: Kind) => inStem(f, k) || inHidden(f, k);
const peers = (f: Facts) => f.stemKinds.filter((k) => k === '比劫').length;
const skewed = (f: Facts) => f.fireEarth >= 55 || f.metalWater >= 58;

// ---------------------------------------------------------------------------
// 句子登记表：句子 → 它声称的盘面情况
// ---------------------------------------------------------------------------

type Claim = [label: string, holds: (f: Facts) => boolean];

const 透官杀: Claim = ['天干有官杀', (f) => inStem(f, '官杀')];
const 比劫未透: Claim = ['比劫未透', (f) => peers(f) === 0];
const 比劫未成群: Claim = ['比劫透干少于两个', (f) => peers(f) < 2];
const 比劫偏多: Claim = ['比劫透干两个以上', (f) => peers(f) >= 2];
const 财藏支: Claim = ['藏干有财星', (f) => inHidden(f, '财')];
const 财透少根: Claim = ['财星透干且无藏干根', (f) => inStem(f, '财') && !inHidden(f, '财')];
const 日支六合: Claim = ['日支有六合', (f) => f.dayHe];
const 坐伴侣星: Claim = ['日支藏干有伴侣星', (f) => f.dayHiddenKinds.includes(spouse(f))];
const 日支有刑: Claim = ['日支有刑', (f) => f.dayXing];
const 偏侧: Claim = ['火土或金水偏重', skewed];
const 偏燥: Claim = ['盘面偏燥', (f) => f.fireEarth >= 58 && f.water <= 12];
const 分布平稳: Claim = ['单一五行不超过三成六', (f) => f.maxElement <= 36];
const 日主有根: Claim = ['藏干有比劫', (f) => inHidden(f, '比劫')];

const SENTENCES: Record<LifeDimensionKey, Record<string, Claim[]>> = {
  career: {
    '七杀透干而印星偏弱，外部任务压力容易集中到自己身上。': [['天干有七杀', (f) => f.hasShaStem], ['天干无印', (f) => !inStem(f, '印')]],
    '官星根基逢冲且印扶不足，工作节奏容易被临时变动打断。': [['地支本气官杀所在支逢冲', (f) => f.officerBranchClashed], ['天干无印', (f) => !inStem(f, '印')]],
    '官星有印相扶且落点清楚，做事讲章法，推进职责型事务较顺手。': [['局中有官杀', (f) => anywhere(f, '官杀')], ['局中有印', (f) => anywhere(f, '印')]],
    '食神透出制杀有力，遇到硬任务能拿出办法，抗压推进较顺手。': [['天干有食神', (f) => f.hasShiShenStem], ['局中有七杀', (f) => f.hasSha]],
    '面对硬任务和压力，能拿出办法拆开推进，抗压比较顺手。': [],
    '官杀透干有根可依，责任感和目标感强，担事容易出成绩。': [透官杀, ['地支本气有官杀', (f) => f.branchMainKinds.includes('官杀')]],
    '伤官与正官同透天干，看不惯低效规定时容易和上级顶牛。': [['天干有伤官', (f) => f.hasShangGuanStem], ['天干有正官', (f) => f.hasZhengGuanStem]],
    '官杀在局中有落点而制化平常，按职责稳步做事能攒口碑。': [['局中有官杀', (f) => anywhere(f, '官杀')]],
    '官杀多藏地支未透天干，做事不靠职位压人，适合凭实绩说话。': [['官杀只藏不透', (f) => inHidden(f, '官杀') && !inStem(f, '官杀')]],
    '原局未见官杀星，做事不靠职位压人，适合凭实绩说话。': [['全盘无官杀', (f) => !anywhere(f, '官杀')]],
  },
  wealth: {
    '比劫旺而财星偏弱，合伙与人情开销容易分薄每月结余。': [['天干有比劫', (f) => peers(f) >= 1]],
    '财星所落之地逢冲且力量偏弱，进账节奏容易跟着变动起伏。': [['地支本气财星所在支逢冲', (f) => f.wealthBranchClashed]],
    '食伤生财链条顺畅，点子与技能容易转成实际进账和回报。': [['局中有财', (f) => anywhere(f, '财')], ['局中有食伤', (f) => anywhere(f, '食伤')]],
    '财星透干得根且比劫少透，进账有来路，账目安排也比较稳。': [['财星透干', (f) => inStem(f, '财')], 财藏支, 比劫未透],
    '财星透干且比劫未透，进账有来路，账目安排也比较稳。': [['财星透干', (f) => inStem(f, '财')], 比劫未透],
    '财星藏支有根且比劫未透，进账有来路，账目安排也比较稳。': [财藏支, 比劫未透],
    '财星藏支有根、比劫未成群，收入靠慢慢积累，账面起伏不大。': [财藏支, 比劫未成群],
    '财星藏支有根而比劫偏多，收入靠慢慢积累，花销宜留余地。': [财藏支, 比劫偏多],
    '财星只见天干、比劫未成群，收入靠慢慢积累，账要记细。': [财透少根, 比劫未成群],
    '财星只见天干、比劫偏多，收入靠慢慢积累，花销宜留余地。': [财透少根, 比劫偏多],
    '财星在原局占比不高，进账更依赖本职输出，宜先把主业做扎实。': [['天干无财', (f) => !inStem(f, '财')]],
  },
  health: {
    '盘面偏燥且日支逢冲刑，熬夜赶工时睡眠和情绪容易跟着波动。': [偏燥, ['日支逢冲或刑', (f) => f.dayChong || f.dayXing]],
    '日支逢冲而日主根基不算厚，劳累过度时身体恢复容易变慢。': [['日支逢冲', (f) => f.dayChong], ['日主不偏强', (f) => !['strong', 'slightlyStrong'].includes(f.level)]],
    '日支逢冲、作息容易打乱，劳累过度时身体恢复容易变慢。': [['日支逢冲', (f) => f.dayChong]],
    '月令偏燥而水气偏弱，忙累时睡眠和喝水习惯容易跟不上。': [偏燥, ['月支属燥', (f) => '巳午未戌'.includes(f.monthBranch)]],
    '盘面偏燥而水气偏弱，忙累时睡眠和喝水习惯容易跟不上。': [偏燥],
    '盘面偏寒而日主偏弱，久坐少动时手脚凉和疲劳感容易明显。': [['盘面偏寒', (f) => f.metalWater >= 58 && f.fire <= 12], ['日主偏弱', (f) => ['weak', 'slightlyWeak'].includes(f.level)]],
    '五行分布较匀称且日主有根，作息规律时体力和恢复力较好。': [分布平稳, 日主有根],
    '五行分布较匀称且月令有助，作息规律时体力和恢复力较好。': [分布平稳, ['月支本气为印或比劫', (f) => ['印', '比劫'].includes(f.branchMainKinds[1])]],
    '日支带刑而整体未偏枯，压力大时记得主动松一松弦。': [日支有刑, ['整体未偏枯', (f) => !skewed(f)]],
    '日支带刑且五行有偏重，压力大时记得主动松一松弦。': [日支有刑, 偏侧],
    '五行略有偏侧但未冲日支，保持规律运动和睡眠就能稳住。': [偏侧, ['日支未逢冲', (f) => !f.dayChong]],
    '五行略有偏侧且日支逢冲，保持规律运动和睡眠就能稳住。': [偏侧, ['日支逢冲', (f) => f.dayChong]],
    '日主根气与五行分布大体平稳，规律作息下精力起伏不大。': [分布平稳, 日主有根],
    '五行分布大体平稳，规律作息下精力起伏不大。': [分布平稳],
    '五行有一行占比突出，规律作息下精力起伏不大。': [['有一行超过三成六', (f) => f.maxElement > 36]],
  },
  love: {
    '日支逢冲且伤官透出，亲近时说话偏直，小事容易起摩擦。': [['日支逢冲', (f) => f.dayChong], ['天干有伤官', (f) => f.hasShangGuanStem]],
    '日支夫妻宫逢六冲，两个人作息与主意常打架，需要留缓冲。': [['日支逢冲', (f) => f.dayChong]],
    '日支受刑害牵扯，心里在意却容易憋着，误会有时靠猜。': [['日支有刑或害', (f) => f.dayXing || f.dayHai]],
    '日支藏着伴侣星又与邻支相合，亲密关系里愿意付出也听得进话。': [坐伴侣星, ['月支或时支合日支', (f) => f.neighborHe]],
    '日支藏着伴侣星又得六合，亲密关系里愿意付出也听得进话。': [坐伴侣星, 日支六合],
    '伴侣星透干且日支得合，亲密关系里愿意付出也听得进话。': [['伴侣星透干', (f) => inStem(f, spouse(f))], 日支六合],
    '日支得六合相合而无刑冲，相处懂得照顾对方感受，关系黏合度好。': [日支六合, ['日支无刑冲', (f) => !f.dayXing && !f.dayChong]],
    '日支有六合也带点刑，相处有吸引力，有分歧时好好说就更顺。': [日支六合, 日支有刑],
    '财星在局中有落点且日支安稳，感情态度认真，慢热但可靠。': [['男命有财', (f) => f.male && anywhere(f, '财')], ['日支无刑冲害', (f) => !f.dayChong && !f.dayXing && !f.dayHai]],
    '官星在局中有落点且日支安稳，感情态度认真，慢热但可靠。': [['女命有官杀', (f) => !f.male && anywhere(f, '官杀')], ['日支无刑冲害', (f) => !f.dayChong && !f.dayXing && !f.dayHai]],
    '代表伴侣的财星多藏不透，感情表达偏含蓄，熟了才放开。': [['男命财星只藏不透', (f) => f.male && inHidden(f, '财') && !inStem(f, '财')]],
    '代表伴侣的官星多藏不透，感情表达偏含蓄，熟了才放开。': [['女命官杀只藏不透', (f) => !f.male && inHidden(f, '官杀') && !inStem(f, '官杀')]],
    '原局未见代表伴侣的财星，感情表达偏含蓄，熟了才放开。': [['男命全盘无财', (f) => f.male && !anywhere(f, '财')]],
    '原局未见代表伴侣的官星，感情表达偏含蓄，熟了才放开。': [['女命全盘无官杀', (f) => !f.male && !anywhere(f, '官杀')]],
  },
  wisdom: {
    '食伤透干得月令或根气相助，想法转成作品和表达的速度比较快。': [['天干有食伤', (f) => inStem(f, '食伤')], ['月令或地支本气有食伤', (f) => f.monthIsOutput || f.branchMainKinds.includes('食伤')]],
    '食伤透干且分量较足，想法转成作品和表达的速度比较快。': [['天干有食伤', (f) => inStem(f, '食伤')], ['食伤占比至少两成八', (f) => f.outputPercent >= 28]],
    '印星有力而食伤藏支，擅长吸收钻研，对外输出需要推一把。': [['局中有印', (f) => anywhere(f, '印')], ['藏干有食伤', (f) => inHidden(f, '食伤')]],
    '印星有力而食伤偏弱，擅长吸收钻研，对外输出需要推一把。': [['局中有印', (f) => anywhere(f, '印')]],
    '食伤与印星同透天干，既能吸收又能表达，注意别互相打断。': [['天干有食伤', (f) => inStem(f, '食伤')], ['天干有印', (f) => inStem(f, '印')]],
    '食伤与印星各有落点，灵感和积累都在，属于慢热型输出。': [['局中有食伤', (f) => anywhere(f, '食伤')], ['局中有印', (f) => anywhere(f, '印')]],
    '局中有食伤而未见印星，灵感来得快，记下来才好沉淀。': [['局中有食伤', (f) => anywhere(f, '食伤')], ['全盘无印', (f) => !anywhere(f, '印')]],
    '局中有印星而未见食伤，积累扎实，表达上需要多练一练。': [['局中有印', (f) => anywhere(f, '印')], ['全盘无食伤', (f) => !anywhere(f, '食伤')]],
    '食伤印星未透天干，想法更多留在心里，借写作或复盘能练出来。': [['天干无食伤无印', (f) => !inStem(f, '食伤') && !inStem(f, '印')]],
  },
};

/** 「日支本气为X」按十神名单独核对 */
const DAY_MAIN_RE = /^日支本气为(正财|偏财|正官|七杀)，亲密关系里愿意付出也听得进话。$/;

// ---------------------------------------------------------------------------
// 固定 2,000 例（与评审文档附录同一取样：种子 20260916、731984）
// ---------------------------------------------------------------------------

function sampleInputs(): BaziChartInput[] {
  const out: BaziChartInput[] = [];
  const groups = [[20260916, 1956, 70, 39.9, 116.4], [731984, 1965, 40, 31.23, 121.47]] as const;
  for (const [seed, base, span, lat, lon] of groups) {
    let s: number = seed;
    const draw = (n: number) => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return Math.floor((n * s) / 4294967296);
    };
    const z = (v: number) => String(v).padStart(2, '0');
    for (let i = 0; i < 1000; i += 1) {
      out.push({
        name: '示例',
        calendarType: 'solar',
        birthDate: { year: base + draw(span), month: 1 + draw(12), day: 1 + draw(28) },
        birthTime: { hour: z(draw(24)), minute: z(draw(60)) },
        gender: draw(2) ? 'male' : 'female',
        location: { name: '示例', lat, lon, timezone: 'Asia/Shanghai' },
      });
    }
  }
  return out;
}

type Row = {
  pillars: string;
  facts: Facts;
  dayMainTenGod: string;
  dims: ReturnType<typeof composeChartSections>['lifeDimensions'];
  highlights: ReturnType<typeof composeChartSections>['patternHighlights'];
};

let rows: Row[] = [];

beforeAll(() => {
  rows = sampleInputs().map((input) => {
    const raw = computeBaziChart(input, { referenceYear: 2026 });
    const basis = { ...raw, analysis: analyzeBaziChart(raw) };
    const sections = composeChartSections(buildCorpusContext(basis, 2026));
    const pct = Object.fromEntries(basis.elementStats.map((e) => [e.key, Math.round(e.value)]));
    return {
      pillars: basis.pillars.map((p) => p.name).join(' '),
      facts: factsOf(basis.pillars, {
        male: input.gender === 'male',
        fireEarth: pct.fire + pct.earth,
        metalWater: pct.metal + pct.water,
        water: pct.water,
        fire: pct.fire,
        maxElement: Math.max(...Object.values(pct)),
        outputPercent: basis.tenGodStats
          .filter((t) => t.domain === 'expression')
          .reduce((sum, t) => sum + Math.round(t.value), 0),
        level: basis.analysis.strength.level,
      }),
      dayMainTenGod: basis.pillars[2].hiddenStems.find((h) => h.type === 'main')!.tenGod,
      dims: sections.lifeDimensions,
      highlights: sections.patternHighlights,
    };
  });
}, 120_000);

describe('五维句子与盘面事实核对', () => {
  it('每句提到的盘面情况都成立，且没有未登记的句子', () => {
    const problems = new Map<string, { count: number; sample: string }>();
    const report = (key: string, sample: string) => {
      const entry = problems.get(key) ?? { count: 0, sample };
      entry.count += 1;
      problems.set(key, entry);
    };
    for (const row of rows) {
      for (const dim of row.dims) {
        const dayMain = dim.key === 'love' ? DAY_MAIN_RE.exec(dim.summary) : null;
        if (dayMain) {
          if (dayMain[1] !== row.dayMainTenGod) report(`日支本气不符：${dim.summary}`, row.pillars);
          continue;
        }
        const claims = SENTENCES[dim.key][dim.summary];
        if (!claims) {
          report(`未登记：${dim.key} ${dim.summary}`, row.pillars);
          continue;
        }
        for (const [label, holds] of claims) {
          if (!holds(row.facts)) report(`${dim.summary} ⇒ ${label}`, row.pillars);
        }
      }
    }
    expect(Object.fromEntries(problems)).toEqual({});
  });

  it('登记的句子沿用 18–32 字、单句、禁用词规则', () => {
    const all = Object.values(SENTENCES).flatMap((group) => Object.keys(group));
    const bad = all.filter(
      (s) =>
        [...s].length < 18 ||
        [...s].length > 32 ||
        (s.match(/[。；]/g) ?? []).length !== 1 ||
        BAZI_BANNED_WORDS.some((w) => s.includes(w))
    );
    expect(bad).toEqual([]);
  });

  it('天干五合不让感情评级加分：日支无六合时不因合而判 strong', () => {
    const wrong = rows.filter((row) => {
      const love = row.dims.find((d) => d.key === 'love')!;
      return !row.facts.dayHe && love.level === 'strong' && !DAY_MAIN_RE.test(love.summary);
    });
    expect(wrong.map((r) => r.pillars)).toEqual([]);
  });

  it('格局亮点不出现完全相同的两条', () => {
    const dup = rows.filter((row) => new Set(row.highlights.map((h) => h.tooltip)).size !== row.highlights.length);
    expect(dup.map((r) => r.pillars)).toEqual([]);
  });
});
