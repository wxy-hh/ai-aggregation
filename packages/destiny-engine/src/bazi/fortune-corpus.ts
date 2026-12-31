/**
 * 断语库：大运（6 步）、五大模块（性格/事业/感情/财运/健康）与流年（3 年）
 *
 * 设计说明：
 * - 纯函数、确定性：不调用随机数与时间函数，同一上下文多次调用结果深比较一致。
 * - 大运十神口径：以日干为我，地支取藏干本气；六步连续大运的天干十神两两不同、
 *   地支本气十神也两两不同，因此按十神取模板的文案天然满足同盘大运之间不重复。
 * - 流年干支优先取 basis.annualCycles 中对应年份，缺失时按六十甲子序推算，不依赖 tyme4ts。
 * - 大运与原局作用只调用判定层 computeGanZhiRelations，且只保留 scope === '大运' 的关系。
 * - 文风与字数对齐 review-samples.md 定稿样稿与 bazi-reviewer 规范：
 *   不讲吉凶顺逆、不讲喜忌、不给行业/颜色/方位/投资医疗承诺。
 */
import { computeStemTenGod } from '@repo/shared/decade-fortune';
import { computeGanZhiRelations } from '@repo/shared/bazi-analysis';
import type { TenGodDomainKey } from '@repo/shared/bazi-chart';
import type { CorpusContext, FortuneCorpusSections, TenGodName } from './corpus-types';

/** 十二地支藏干本气（主气）天干，用于推算大运地支对日主十神 */
const BRANCH_MAIN_STEM: Record<string, string> = {
  子: '癸', 丑: '己', 寅: '甲', 卯: '乙', 辰: '戊', 巳: '丙',
  午: '丁', 未: '己', 申: '庚', 酉: '辛', 戌: '戊', 亥: '壬',
};

const STEM_ORDER = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
const BRANCH_ORDER = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];

const TENGODS: TenGodName[] = [
  '比肩', '劫财', '食神', '伤官', '正财', '偏财', '正官', '七杀', '正印', '偏印',
];

/** 十神所属五域（用于性格、事业等模块按主导倾向选段） */
const TENGOD_DOMAIN: Record<TenGodName, TenGodDomainKey> = {
  比肩: 'self', 劫财: 'self',
  食神: 'expression', 伤官: 'expression',
  正财: 'wealth', 偏财: 'wealth',
  正官: 'order', 七杀: 'order',
  正印: 'resource', 偏印: 'resource',
};

type StrengthGroup = 'strong' | 'balanced' | 'weak';

/** 将判定层五档身强弱归并为三档，用于选不同力度的建议片段 */
function toStrengthGroup(level: string | undefined): StrengthGroup {
  if (level === 'strong' || level === 'slightlyStrong') return 'strong';
  if (level === 'weak' || level === 'slightlyWeak') return 'weak';
  return 'balanced';
}

/** 稳定字符串散列（FNV-1a），用于在同组多个变体间做确定性选取 */
function hashText(text: string): number {
  let h = 0x811c9dc5;
  for (const ch of text) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function pick<T>(items: readonly T[], seed: string): T {
  return items[hashText(seed) % items.length];
}

/** 从六十甲子推算公历年干支（公元 4 年为甲子年） */
export function yearCycleName(year: number): string {
  const offset = (((year - 4) % 60) + 60) % 60;
  return STEM_ORDER[offset % 10] + BRANCH_ORDER[offset % 12];
}

/**
 * 计算大运干支对日主的十神：天干对日主十神 + 地支本气对日主十神。
 * 复用 @repo/shared 的 computeStemTenGod，口径与排盘真值完全一致。
 */
export function luckTenGods(
  dayStem: string,
  luckPillarName: string,
): { stemTenGod: string; branchTenGod: string } {
  if (luckPillarName.length < 2) return { stemTenGod: '比肩', branchTenGod: '比肩' };
  const stem = luckPillarName[0];
  const branch = luckPillarName[1];
  const mainStem = BRANCH_MAIN_STEM[branch] || '';
  return {
    stemTenGod: computeStemTenGod(dayStem, stem) || '比肩',
    branchTenGod: computeStemTenGod(dayStem, mainStem) || '比肩',
  };
}

function asTenGod(name: string): TenGodName {
  return (TENGODS as string[]).includes(name) ? (name as TenGodName) : '比肩';
}

// ---------------------------------------------------------------------------
// 一、六步大运断语
// ---------------------------------------------------------------------------

/** 大运总述首句（按大运天干十神，每种 3 种句式结构：主题切入 / 外在内在对照 / 场景切入） */
const DECADE_OPENINGS: Record<TenGodName, [string, string, string]> = {
  比肩: [
    '这十年的主场在你自己手里，主见与边界感都会变强。',
    '身边同辈的声音变多，你更想按自己的节奏做决定。',
    '常会碰到与人并肩或掰手腕的场面，谁说了算成重点。',
  ],
  劫财: [
    '这十年的人情与竞争感升温，合作和分钱都要讲章法。',
    '你会更讲义气也更敢争，朋友圈子里热闹事不少。',
    '合伙拆伙或资源重分的场面变多，人情账容易搅一起。',
  ],
  食神: [
    '这十年的关键词是松弛地产出，点子与手艺易落地。',
    '你比从前更愿意分享和表达，做喜欢的事能攒口碑。',
    '生活里的小乐趣变成生产力，靠输出慢慢打开局面。',
  ],
  伤官: [
    '这十年你的想法很锋利，不爱照搬旧规矩，表达走强。',
    '容易看不惯低效与刻板的做法，总想改出一套新玩法。',
    '创意和挑剔同时变多，亮眼表现与口舌往往隔一句话。',
  ],
  正财: [
    '这十年的主题是实打实的积累，现金流与责任挂钩。',
    '你会更关心账本上的确定感，愿意靠稳定付出换回报。',
    '事业与收入的绑定变紧，多劳多得是这十年的主基调。',
  ],
  偏财: [
    '这十年资源流动加快，你的眼界放宽也想抓更大盘子。',
    '你更愿意试新渠道与新玩法，钱的进出比过去活络。',
    '社交带来的资源线索增多，能不能接住看平时储备。',
  ],
  正官: [
    '这十年的重心在名分与职责，外界给你的标准更明确。',
    '职务、合同与责任会被摆到台前，你更容易被正式托付。',
    '容易遇到考核、签约或职位调整一类的正式场景。',
  ],
  七杀: [
    '这十年的外部推力很强，硬任务与高标准会轮番找来。',
    '你像是被推到台前扛指标，压力来得直接也更见真章。',
    '赶进度、啃硬骨头的场景变多，对体能和定力是考验。',
  ],
  正印: [
    '这十年的节奏往里收，学习、资质与贵人支持成底色。',
    '你更愿意先厚积再薄发，规则内的保护和资源变多。',
    '考证深造或靠近靠谱平台的机会增多，内心求稳求依据。',
  ],
  偏印: [
    '这十年的心思往深处走，偏爱独门方法与非标准路径。',
    '你对冷门知识和底层逻辑更上头，热闹场合反而想躲。',
    '常会冒出不一样的思路和偏门机会，适合小步验证。',
  ],
};

/** 大运总述第二分句（按大运地支本气十神，衔接感情/财务/生活重心） */
const DECADE_BRANCH_CLAUSES: Record<TenGodName, string> = {
  比肩: '内里自立意识强，合作谈利益时把边界写在明处',
  劫财: '内里有股不服输的劲，人情开销与合作分成要盯紧',
  食神: '内里底气较舒展，感情与生活适合多些轻松互动',
  伤官: '底层情绪带点反叛，亲密相处别把犀利留给家人',
  正财: '落脚点在柴米与进账，财务安排宜稳不宜铺太开',
  偏财: '底层心思活络求变，额外花销与应酬预算要设上限',
  正官: '内里认规则重承诺，感情与家庭也习惯扛起责任',
  七杀: '底层危机感偏强，忙起来容易忽略休息与陪伴',
  正印: '内里恋稳重安全感，遇事多和家人商量少闷在心里',
  偏印: '内里有自己的小世界，喜欢独处也要记得报平安',
};

/** 大运总述收尾提醒（不下一味趋吉或避凶的结论） */
const DECADE_CLOSINGS = [
  '财务按预算走，别透支身体。',
  '给生活和家人留出固定时间。',
  '目标收窄一点，落点会更实。',
  '每月留一天复盘节奏与开销。',
] as const;

/** 前五年（天干主事阶段）建议，14–28 字 */
const STEM_PHASE_TEXTS: Record<TenGodName, [string, string]> = {
  比肩: ['前五年先立住自己的节奏，合作分工把权责谈清', '头五年适合打磨独立项目，少被人情牵着走'],
  劫财: ['前五年把人情账与合伙边界理清，不替人担保', '头五年扩张人脉要挑对象，钱包先看紧一点'],
  食神: ['前五年练一门拿得出手的本事，小范围试新点子', '头五年把爱好变成作品，保持稳定输出节奏'],
  伤官: ['前五年先试新路子再说话，提意见带上替代方案', '头五年把锋芒收进作品里，别急着跟人争对错'],
  正财: ['前五年理清每月进出账，把主业回款和合同盯紧', '头五年靠稳定交付攒本钱，大额支出先列预算'],
  偏财: ['前五年多方打听资源消息，试项目先算清投入', '头五年拓展收入来源要克制，别把摊子铺太大'],
  正官: ['先把手头职责和名分理清，接下能担得住的任务', '前五年补齐流程与资质短板，让职位更坐得稳'],
  七杀: ['前五年把硬指标拆成阶段任务，别一个人硬扛', '头五年先练抗压与体力底子，遇事先谈清资源'],
  正印: ['前五年留整块时间进修，跟紧靠谱前辈的节奏', '头五年先把理论基础打厚，合同文件细看再签'],
  偏印: ['给钻研留整块时间，允许自己换兴趣方向', '前五年小众领域大胆钻研，结论先找行家核对'],
};

/** 后五年（地支主事阶段）重心，14–28 字 */
const BRANCH_PHASE_TEXTS: Record<TenGodName, [string, string]> = {
  比肩: ['后五年重心放回自身节奏，合伙分红提前写明白', '后半程多按自己判断拍板，减少无效圈子应酬'],
  劫财: ['后五年收紧人情开销，合作退出的规则先讲清', '后半程把义气落在明账上，别为面子垫钱出力'],
  食神: ['后五年把经验磨成稳定产出，生活多留松弛感', '后半程重心放在兴趣变现与陪伴，少熬夜赶工'],
  伤官: ['把锐利意见磨成交付方案，重心放在作品沉淀', '后五年对外说话留三分余地，专注打磨代表作'],
  正财: ['重心转到家庭长期开销与收入节奏的匹配', '后五年盘点固定资产与储蓄，把钱花在实处'],
  偏财: ['后五年清理低效项目与应酬，现金落袋再安排', '后半程收缩分散的财路，守住回款稳定的业务'],
  正官: ['重心转向团队规矩与长期口碑，少接人情活', '后五年把权责交接成制度，别把所有事揽上身'],
  七杀: ['后五年给紧绷节奏松绑，硬仗打完记得休整', '后半程把压力分出去一部分，健康放在指标前'],
  正印: ['后五年把积累整理成体系，带带后辈或做分享', '后半程重心放在家庭安顿与传承，少瞎折腾'],
  偏印: ['把学到的东西讲出来用出去，别只停在收藏', '后五年让独门经验落地成产品，多与现实校准'],
};

/** 大运与原局真实合冲刑害关系的白话短句（12–22 字，按柱位与作用类别区分） */
const NATAL_NOTE_TEMPLATES: Record<'combine' | 'clash' | 'punish' | 'harm', Record<string, string>> = {
  combine: {
    年: '此运与年柱有合，长辈往来或旧圈子事务变多',
    月: '此运与月柱有合，合作机会或岗位磨合随之而来',
    日: '此运与日柱有合，亲密关系与日常步调容易贴近',
    时: '此运与时柱有合，长远规划与兴趣安排更易合拍',
  },
  clash: {
    年: '此运冲年柱，搬迁远行或家庭旧安排易有变动',
    月: '此运冲月柱，岗位职责与工作节奏易有调整',
    日: '此运冲日支，相处模式与居住环境易起变化',
    时: '此运冲时柱，作息习惯与长期计划易被打乱',
  },
  punish: {
    年: '此运与年柱相刑，长辈沟通或旧规矩易有较劲',
    月: '此运与月柱相刑，流程卡壳与自我催促感偏多',
    日: '此运与日柱相刑，心里容易较真，相处别憋着',
    时: '此运与时柱相刑，琐事细节易反复，安排留余量',
  },
  harm: {
    年: '此运牵动年柱，长辈人情往来多解释一句',
    月: '此运牵动月柱，协作中的误会要及时说开',
    日: '此运牵动日支，亲近时别因小事冷处理',
    时: '此运牵动时柱，日程与琐事多留缓冲时间',
  },
};

function noteCategory(type: string): keyof typeof NATAL_NOTE_TEMPLATES | null {
  if (type === '五合' || type === '六合' || type === '三合' || type === '三会') return 'combine';
  if (type === '六冲') return 'clash';
  if (type === '相刑' || type === '三刑' || type === '自刑') return 'punish';
  if (type === '六害' || type === '相破') return 'harm';
  return null;
}

function buildDecadeInsights(ctx: CorpusContext): FortuneCorpusSections['decadeInsights'] {
  const { basis, dayStem } = ctx;
  const natal = {
    year: { stem: basis.pillars[0].stem, branch: basis.pillars[0].branch },
    month: { stem: basis.pillars[1].stem, branch: basis.pillars[1].branch },
    day: { stem: basis.pillars[2].stem, branch: basis.pillars[2].branch },
    hour: { stem: basis.pillars[3].stem, branch: basis.pillars[3].branch },
  };

  return basis.decadeFortunes.map((decade, index) => {
    const { stemTenGod: stemGodStr, branchTenGod: branchGodStr } = luckTenGods(dayStem, decade.name);
    const stemGod = asTenGod(stemGodStr);
    const branchGod = asTenGod(branchGodStr);
    const seedBase = `${dayStem}|${decade.name}|${index}`;

    const summary =
      pick(DECADE_OPENINGS[stemGod], `${seedBase}|a`) +
      DECADE_BRANCH_CLAUSES[branchGod] +
      '，' +
      pick(DECADE_CLOSINGS, `${seedBase}|c`);

    const stemPhase = pick(STEM_PHASE_TEXTS[stemGod], `${seedBase}|s`);
    const branchPhase = pick(BRANCH_PHASE_TEXTS[branchGod], `${seedBase}|b`);

    // 只取大运与原局之间的判定层关系（不含天干无合等无关提示）
    const rels = computeGanZhiRelations({
      natal,
      decade: { stem: decade.name[0], branch: decade.name[1] },
    }).filter((r) => r.scope === '大运');

    const notes: string[] = [];
    for (const rel of rels) {
      const cat = noteCategory(rel.type);
      if (!cat) continue;
      for (const pos of rel.positions) {
        if (pos === '大运' || pos === '流年') continue;
        const note = NATAL_NOTE_TEMPLATES[cat][pos];
        if (note && !notes.includes(note)) notes.push(note);
      }
      if (notes.length >= 2) break;
    }

    return {
      name: decade.name,
      summary,
      stemPhase,
      branchPhase,
      natalNotes: notes.slice(0, 2),
    };
  });
}

// ---------------------------------------------------------------------------
// 二、五大模块断语
// ---------------------------------------------------------------------------

type ModuleText = { title: string; summary: string; advantages: string[]; suggestions: string[] };

const DOMAINS: TenGodDomainKey[] = ['self', 'expression', 'wealth', 'order', 'resource'];

/** 按占比找主导十神域（同分按固定顺序取前者，保证确定性） */
function topDomain(ctx: CorpusContext): TenGodDomainKey {
  let best: TenGodDomainKey = 'self';
  let bestVal = -1;
  for (const d of DOMAINS) {
    const v = ctx.domainPercents[d] ?? 0;
    if (v > bestVal) {
      best = d;
      bestVal = v;
    }
  }
  return best;
}

function domainOfTenGod(name: string): TenGodDomainKey {
  return TENGOD_DOMAIN[asTenGod(name)];
}

const PERSONALITY_TITLES: Record<TenGodDomainKey, [string, string, string]> = {
  self: ['有主见也有边界', '认准了不轻易改', '温和里带着主见'],
  expression: ['点子多想法鲜活', '心里有话想说清', '灵气外放爱琢磨'],
  wealth: ['务实看重抓得住', '做事先看落地', '算盘打得明白'],
  order: ['对自己要求不低', '守规矩也有分寸', '遇事敢扛责任'],
  resource: ['先想清楚再出手', '爱琢磨也重依据', '慢热里藏着巧思'],
};

const PERSONALITY_A: Record<TenGodDomainKey, [string, string]> = {
  self: [
    '你给人的第一印象偏稳，心里有杆自己的秤，认定的事不太容易被三言两语带跑',
    '你独立意识比较强，喜欢自己拿主意，哪怕表面商量，最后拍板还是看自己判断',
  ],
  expression: [
    '你脑子里转得快，看到新鲜事物容易冒出点子，遇到有意思的话题话匣子就打开',
    '你表达欲不算弱，更愿意把想法说出来碰一碰，闷头执行反而让你觉得施展不开',
  ],
  wealth: [
    '你看问题很务实，比起好听的说法更在意能不能落地，做选择习惯先算投入产出',
    '你对实际好处和资源配比很敏感，不爱空谈概念，答应别人的事总想落到实处',
  ],
  order: [
    '你骨子里守规矩重承诺，答应下来的事会按步骤做完，遇到含糊的指令反而难受',
    '你对自己要求一向不低，事情交到手就想做到位，容易把责任默默往肩上揽',
  ],
  resource: [
    '你习惯先观察再开口，吸收信息快，遇到新问题喜欢先找依据把来龙去脉摸清',
    '你的安全感来自心里有底，做决定前爱多查一层资料，不太喜欢被人催着表态',
  ],
};

const PERSONALITY_B: Record<StrengthGroup, [string, string, string]> = {
  strong: [
    '只是底气足时容易坚持己见，关键时刻听进一句劝更省力。',
    '遇事你习惯先顶上，偶尔会忘了别人也需要参与感。',
    '推进事情你的手劲足，把节奏分一点给搭档会更齐。',
  ],
  balanced: [
    '你的弹性和分寸感不错，能守想法也愿意随情况微调。',
    '压力来了你调节得快，但别总靠自己消化所有情绪。',
    '你不爱走极端，多方意见拉扯时适合先列出各自底线。',
  ],
  weak: [
    '碰到强势催促容易先压着委屈，把边界说出口会轻松些。',
    '你吸收环境情绪比较快，累了先退开半步再回应更好。',
    '硬碰硬不是你的长项，借团队和规则搭把手更划算。',
  ],
};

const PERSONALITY_ADVICE: Record<TenGodDomainKey, { adv: [string, string]; sug: [string, string] }> = {
  self: {
    adv: ['判断力强，不被杂音轻易带偏', '主见清晰，关键时刻敢拍板'],
    sug: ['拍板前问一次搭档的顾虑', '分歧时先说事实再讲立场'],
  },
  expression: {
    adv: ['反应快，能把复杂事讲明白', '点子多，冷场时也能救场'],
    sug: ['开口前先想好一句核心结论', '别人讲完再补你的新点子'],
  },
  wealth: {
    adv: ['务实落地，承诺了就会做到', '算账清，资源分配有章法'],
    sug: ['接到任务先问清验收标准', '每月核对一次时间花在哪'],
  },
  order: {
    adv: ['靠谱守诺，交代的事有回音', '有条理，复杂事能拆步骤'],
    sug: ['超出职责的要求学会说不', '日程表主动留出半天机动'],
  },
  resource: {
    adv: ['学得深，看问题能看到根上', '善钻研，复杂资料理得清'],
    sug: ['想清楚七分就先迈一小步', '每周找人聊一次不同看法'],
  },
};

function buildPersonalityModule(ctx: CorpusContext, strength: StrengthGroup): ModuleText {
  const dom = topDomain(ctx);
  const seed = `p|${ctx.dayStem}|${ctx.monthMainTenGod}|${ctx.climate}|${ctx.stemTenGods.join('')}`;
  const advSug = PERSONALITY_ADVICE[dom];
  return {
    title: pick(PERSONALITY_TITLES[dom], seed + 't'),
    summary: `${pick(PERSONALITY_A[dom], seed + 'a')}。${pick(PERSONALITY_B[strength], seed + 'b')}`,
    advantages: [pick(advSug.adv, seed + 'ad')],
    suggestions: [pick(advSug.sug, seed + 'su')],
  };
}

const CAREER_TITLES: Record<TenGodDomainKey, [string, string, string]> = {
  self: ['自己扛旗最来劲', '独当一面更出彩', '做主推进效率高'],
  expression: ['靠作品把话说响', '点子落地更出彩', '新做法里见真章'],
  wealth: ['把资源盘成结果', '目标算清再出手', '业绩落地最实在'],
  order: ['越啃硬骨头越出彩', '难事交给你最放心', '标准越清越能扛'],
  resource: ['吃透规则再出手', '靠专业厚度站稳', '厚积薄发更稳当'],
};

const CAREER_A: Record<TenGodDomainKey, [string, string]> = {
  self: [
    '你更适合权责分明、能自己拍板的岗位，被人盯着每一步反而施展不开',
    '你带队或独立负责一块事时状态最好，遇到抢功劳或推诿最容易憋火',
  ],
  expression: [
    '你适合靠脑子和手艺吃饭，把新点子做成看得见的作品时最有成就感',
    '比起照本宣科，你更擅长在细节里改出新做法，讲清楚方案就能带动人',
  ],
  wealth: [
    '你对投入和回报的账算得清楚，做事习惯先确认客户或业务真正要什么',
    '你推进事情很看重结果兑现，谈合作、盯回款和调配资源是你的拿手活',
  ],
  order: [
    '你在目标清楚、要求明确的环境里最容易出成绩，职责清晰时发挥最稳',
    '你对交付期限和质量标准很敏感，答应下来的任务会按节点一步步推完',
  ],
  resource: [
    '你擅长先把业务逻辑和门道吃透再动手，靠专业底子说话最硬气',
    '你适合做需要积累和判断的活，前期准备做足后，交付质量往往很扎实',
  ],
};

const CAREER_B: Record<StrengthGroup, [string, string, string]> = {
  strong: [
    '接下来少同时铺几条线，挑一两件硬事做透更划算。',
    '主见强时记得对齐团队分工，别把功劳和责任都独揽。',
    '你可以多扛关键节点，但把执行细节分出去会更省力。',
  ],
  balanced: [
    '多和风格互补的人搭伙，能把你的稳妥补出新速度。',
    '定期同步进度给上级，省得埋头做事还被误以为慢。',
    '争取职责时把边界一并谈清，比事后返工要省事得多。',
  ],
  weak: [
    '接住重活前先谈清人手和期限，别靠硬熬撑住场面。',
    '遇到模糊任务先问清标准，把大目标拆成小段交付。',
    '借平台流程和前辈经验托底，比单打独斗更出活。',
  ],
};

const CAREER_ADVICE: Record<TenGodDomainKey, { adv: [string, string]; sug: [string, string] }> = {
  self: {
    adv: ['有担当，独立推进不拖拉', '拍板快，关键时候不推诿'],
    sug: ['任务到手先对齐边界再干', '每周主动汇报一次关键进展'],
  },
  expression: {
    adv: ['点子活，方案能讲能改', '手艺新，细节里能出亮点'],
    sug: ['每周留半天专门做新尝试', '把想法做成样品再去汇报'],
  },
  wealth: {
    adv: ['算账清，推进直奔结果', '资源感好，会调配人手预算'],
    sug: ['开工前先写清交付和回款节点', '每个项目结项复盘投入产出'],
  },
  order: {
    adv: ['抗压稳，接得住复杂任务', '执行细，按节点交付不走样'],
    sug: ['同一时间只主攻一件难事', '接活时把验收口径写进纪要'],
  },
  resource: {
    adv: ['底子厚，疑难问题查得透', '准备足，出手前已经踩过点'],
    sug: ['把经验整理成一页纸流程', '先在内部试讲一遍新方案'],
  },
};

function buildCareerModule(ctx: CorpusContext, strength: StrengthGroup): ModuleText {
  const dom = domainOfTenGod(ctx.monthMainTenGod);
  const seed = `c|${ctx.dayStem}|${ctx.monthMainTenGod}|${strength}|${ctx.domainPercents.order}`;
  const advSug = CAREER_ADVICE[dom];
  return {
    title: pick(CAREER_TITLES[dom], seed + 't'),
    summary: `${pick(CAREER_A[dom], seed + 'a')}。${pick(CAREER_B[strength], seed + 'b')}`,
    advantages: [pick(advSug.adv, seed + 'ad')],
    suggestions: [pick(advSug.sug, seed + 'su')],
  };
}

const LOVE_TITLES: Record<TenGodDomainKey, [string, string, string]> = {
  self: ['亲密也要留空间', '认定了就很护短', '相处讲究对等'],
  expression: ['有话聊才走得近', '爱意藏在分享里', '相处要有点趣'],
  wealth: ['看行动多过甜话', '过日子要踏实', '付出落在小事上'],
  order: ['慢热但记人好处', '重承诺也重规矩', '认真才敢交心'],
  resource: ['慢热但记细节', '懂陪伴更重懂得', '心防高暖得慢'],
};

const LOVE_A: Record<TenGodDomainKey, [string, string]> = {
  self: [
    '你在亲密关系里很看重平等和呼吸感，不喜欢被查岗，也不想为了迁就丢掉自己',
    '你处对象凭感觉和真诚，合得来愿意掏心掏肺，合不来也不想勉强凑合过日子',
  ],
  expression: [
    '你在感情里需要聊得来和新鲜感，对方愿意接你的话梗，比说多少好听的都管用',
    '喜欢一个人时你话会变多，爱分享日常和点子，冷战憋话最让你受不了',
  ],
  wealth: [
    '你在感情里不是一上来就掏心掏肺的类型，更习惯看对方做事靠不靠谱再交心',
    '你表达在乎的方式偏实在，愿意花时间陪、出力办事，不喜欢光说不练的暧昧',
  ],
  order: [
    '你对待亲密关系态度认真，开始得慢，认定之后就会考虑长远的责任和安排',
    '你在感情里容易对自己和对方都有要求，嘴上不说，心里却记着很多承诺',
  ],
  resource: [
    '你在关系里需要安全感和被理解，对方一句贴心的解释能让你安心很久',
    '你习惯先观察对方值不值得信任，熟悉之后会展现出很细腻体贴的一面',
  ],
};

const LOVE_B = [
  '唯一要练的是把在意说出口，别让对方只靠猜。',
  '有委屈别攒成大账，趁小事说清楚反而更亲。',
  '再忙也留一段不看手机的相处，感情需要常保温。',
  '把对外的体面分一点柔软给家里，关系会更松弛。',
] as const;

const LOVE_ADVICE: Record<TenGodDomainKey, { adv: [string, string]; sug: [string, string] }> = {
  self: {
    adv: ['独立不粘人，能给彼此空间', '立场稳，不为讨好丢自己'],
    sug: ['有不满当天说，不冷战', '决定前先问伴侣的想法'],
  },
  expression: {
    adv: ['会聊天，日常相处不乏味', '懂浪漫，小惊喜信手拈来'],
    sug: ['吵架时只说事不翻旧账', '每周留一晚专门聊聊近况'],
  },
  wealth: {
    adv: ['重行动，答应的事记得牢', '肯付出，过日子靠得住'],
    sug: ['每天讲一句具体的在意', '大额共同花销先商量'],
  },
  order: {
    adv: ['重承诺，谈未来不含糊', '有分寸，给足对方安全感'],
    sug: ['把期待直接讲出来别暗示', '关系里允许偶尔打乱计划'],
  },
  resource: {
    adv: ['心思细，能察觉对方情绪', '会倾听，难处愿意陪你扛'],
    sug: ['猜不透时直接问别脑补', '别扭时先讲感受再讲道理'],
  },
};

function buildLoveModule(ctx: CorpusContext): ModuleText {
  const dayBranchGod = ctx.branchMainTenGods[2] ?? ctx.monthMainTenGod;
  const dom = domainOfTenGod(dayBranchGod);
  const gender = ctx.basis.originalInput?.gender ?? 'male';
  const seed = `l|${gender}|${ctx.dayStem}|${dayBranchGod}|${ctx.branchMainTenGods[1]}`;
  const advSug = LOVE_ADVICE[dom];
  return {
    title: pick(LOVE_TITLES[dom], seed + 't'),
    summary: `${pick(LOVE_A[dom], seed + 'a')}。${pick(LOVE_B, seed + 'b')}`,
    advantages: [pick(advSug.adv, seed + 'ad')],
    suggestions: [pick(advSug.sug, seed + 'su')],
  };
}

type WealthKind = 'salary' | 'windfall' | 'share' | 'thin';

const WEALTH_TITLES: Record<WealthKind, [string, string]> = {
  salary: ['钱要花在明处', '账面清爽心踏实'],
  windfall: ['活水多更要收口', '机会多先落袋'],
  share: ['人情账要算清', '仗义别伤自己钱包'],
  thin: ['积少成多更安心', '先攒底再谈花销'],
};

const WEALTH_A: Record<WealthKind, [string, string]> = {
  salary: [
    '你对钱的态度偏务实，赚钱更信一分耕耘一分收获，不太容易被画饼的故事打动',
    '你的收入安全感主要来自稳定交付和本事积累，账面安排得清楚比追高更安心',
  ],
  windfall: [
    '你对赚钱机会嗅觉灵敏，消息渠道和新项目容易进你的视野，进账来源不止一条',
    '你的财路偏活络，靠信息差、人脉或项目型收入打开局面的机会比固定薪水多',
  ],
  share: [
    '你手头宽裕时容易对人慷慨，熟人借钱、凑份子或合伙垫资的支出容易变多',
    '你的开销常和人有关，请客吃饭、朋友周转或团队垫钱一多，每月结余就被摊薄',
  ],
  thin: [
    '你对进账的把握不算粗放型，钱来得不算快时，省下来的每一分就更显分量',
    '你更适合把现金流看得细一点，大额开销前多算几步，比凭感觉刷卡稳妥得多',
  ],
};

const WEALTH_B: Record<StrengthGroup, [string, string, string]> = {
  strong: [
    '底子够时敢出手没错，只是大额决定留一晚再拍板。',
    '扛得住事是你的优势，合同账目还是得白纸黑字。',
    '赚钱劲头足时留意现金流，别把活钱全压进长线。',
  ],
  balanced: [
    '先把固定储蓄留出来，剩下的再安排花销和应酬。',
    '进账平稳时多做预算分层，日常、应急和长期分开。',
    '大额支出设一道冷静期，多数冲动就能拦下来。',
  ],
  weak: [
    '外部诱惑多时先守预算，不熟的项目别急着投钱。',
    '手头紧时先保基本开销和应急金，别靠借贷撑排场。',
    '结余薄更要一笔笔记清楚，先堵住零散漏财的口子。',
  ],
};

const WEALTH_ADVICE: Record<WealthKind, { adv: [string, string]; sug: [string, string] }> = {
  salary: {
    adv: ['花钱有数，现金安排清楚', '收入观正，赚一分攒一分'],
    sug: ['每月先存后花，大额列预算', '设置到账自动转存一笔'],
  },
  windfall: {
    adv: ['嗅觉灵，能看到新门路', '反应快，资源信息抓得早'],
    sug: ['新机会先小额试水再追加', '额外进账先分出一半存起'],
  },
  share: {
    adv: ['重情分，朋友缘比较热络', '大方爽气，人缘口碑好'],
    sug: ['借钱立字据，垫款设上限', '每月人情开销定额封顶'],
  },
  thin: {
    adv: ['懂精打细算，不铺张浪费', '守得住钱，风险意识较强'],
    sug: ['记账三个月找固定漏项', '大额消费先列替代方案'],
  },
};

function classifyWealth(ctx: CorpusContext): WealthKind {
  const wealthPct = ctx.domainPercents.wealth ?? 0;
  const selfPct = ctx.domainPercents.self ?? 0;
  if (wealthPct < 14) return 'thin';
  if (selfPct >= 24) return 'share';
  if (wealthPct >= 26) return 'windfall';
  return 'salary';
}

function buildWealthModule(ctx: CorpusContext, strength: StrengthGroup): ModuleText {
  const kind = classifyWealth(ctx);
  const seed = `w|${ctx.dayStem}|${kind}|${strength}|${ctx.elementPercents.earth}`;
  const advSug = WEALTH_ADVICE[kind];
  return {
    title: pick(WEALTH_TITLES[kind], seed + 't'),
    summary: `${pick(WEALTH_A[kind], seed + 'a')}。${pick(WEALTH_B[strength], seed + 'b')}`,
    advantages: [pick(advSug.adv, seed + 'ad')],
    suggestions: [pick(advSug.sug, seed + 'su')],
  };
}

const HEALTH_TITLES: Record<CorpusContext['climate'], [string, string]> = {
  dry: ['别拿熬夜换进度', '火气上来先降温'],
  cold: ['手脚暖了劲才足', '别久坐不动熬着'],
  neutral: ['精力要靠节奏养', '弦别一直绷太紧'],
};

const HEALTH_A: Record<CorpusContext['climate'], [string, string]> = {
  dry: [
    '你忙起来容易心浮气躁，一赶进度就忘了喝水和准点吃饭，疲劳攒到周末才反弹',
    '你偏燥的一面体现在闲不下来，事情一多就容易熬夜硬撑，越累反而越难入睡',
  ],
  cold: [
    '你状态容易受温度和作息影响，天一冷或睡得晚，第二天整个人像没充满电',
    '你容易在久坐不动之后发沉发懒，身体热起来要半天，早晨尤其需要慢慢来',
  ],
  neutral: [
    '你的底子不在短时爆发，而在持续输出，作息规律时精力和恢复力都在线',
    '你的状态很看吃饭睡觉的质量，平时不折腾没事，连续透支几天也会蔫下来',
  ],
};

const HEALTH_B: Record<StrengthGroup, [string, string, string]> = {
  strong: [
    '体力好也别连着硬扛，固定睡觉时间比周末补觉管用。',
    '运动出出汗能帮你卸压，练完记得留足恢复时间。',
    '精神旺时别把时间排满，留一点空白给放松发呆。',
  ],
  balanced: [
    '连续坐一小时就起身走两分钟，每周留两天活动筋骨。',
    '三餐尽量按点吃，睡前少刷让人兴奋的消息。',
    '压力攒多了去走走散散心，别把闷气留在心里。',
  ],
  weak: [
    '累了别硬撑，把休息排进日程，有不适及时就医。',
    '先把睡眠时长稳住，再慢慢加活动量，别猛练猛补。',
    '精力不够时学会推掉杂事，有不适及时就医检查。',
  ],
};

const HEALTH_ADVICE: Record<CorpusContext['climate'], { adv: [string, string]; sug: [string, string] }> = {
  dry: {
    adv: ['恢复力有底子，睡够回神快', '行动力足，说动身就能动身'],
    sug: ['睡前一小时放下手机屏幕', '桌上常备水杯少量多次喝'],
  },
  cold: {
    adv: ['静下来能专注，节奏稳', '耐得住性子做慢功夫'],
    sug: ['起床先喝温水做两分钟拉伸', '久坐四十分钟就起身走一圈'],
  },
  neutral: {
    adv: ['一旦定下作息，执行力好', '日常节律稳，耐力较持久'],
    sug: ['每年一次常规体检别省略', '连续工作一小时起身活动'],
  },
};

function buildHealthModule(ctx: CorpusContext, strength: StrengthGroup): ModuleText {
  const climate = ctx.climate;
  const seed = `h|${ctx.dayStem}|${climate}|${strength}|${ctx.elementPercents.fire}`;
  const advSug = HEALTH_ADVICE[climate];
  return {
    title: pick(HEALTH_TITLES[climate], seed + 't'),
    summary: `${pick(HEALTH_A[climate], seed + 'a')}。${pick(HEALTH_B[strength], seed + 'b')}`,
    advantages: [pick(advSug.adv, seed + 'ad')],
    suggestions: [pick(advSug.sug, seed + 'su')],
  };
}

// ---------------------------------------------------------------------------
// 三、未来三年流年断语
// ---------------------------------------------------------------------------

type FlowPhase = 'preLuck' | 'shiftYear' | 'preShift' | 'earlyLuck' | 'lateLuck' | 'midLuck';

const PHASE_TAG: Record<FlowPhase, string> = {
  preLuck: '起运之前',
  shiftYear: '换运之年',
  preShift: '旧运收尾',
  earlyLuck: '新运铺排',
  lateLuck: '运末盘整',
  midLuck: '岁运同行',
};

/** 流年主题短词（7 字，接在 4 字阶段标签与冒号后，标题固定 12 字） */
const YEAR_TITLE_THEME: Record<TenGodName, string> = {
  比肩: '自己掌舵定主线',
  劫财: '人气旺处守边界',
  食神: '输出表达见功夫',
  伤官: '破旧立新磨锋芒',
  正财: '落袋为安理账目',
  偏财: '活络资源算清账',
  正官: '立规矩担起责任',
  七杀: '硬任务前练定力',
  正印: '蓄力学习打地基',
  偏印: '钻研独门的门道',
};

/** 流年主题分句（10 神各 2 种变体，讲该年天干十神主题及与大运的衔接） */
const YEAR_GOD_TEXTS: Record<TenGodName, [string, string]> = {
  比肩: [
    '流年带来主见与自我主张，适合给个人目标定调，感情与合作里把分工和边界说清。',
    '今年你的自主意识抬头，做事更想按自己的判断来，合伙或亲密关系里宜多商量。',
  ],
  劫财: [
    '流年人气与竞争一起升温，朋友同辈来往变多，借钱合伙要把数目和边界算明白。',
    '今年同辈圈子热闹事多，合作机会与分利拉扯并存，仗义之余先顾好自己的账本。',
  ],
  食神: [
    '流年偏向输出与松弛感，做作品、带新人和调理生活节奏都比较合拍，财随手艺来。',
    '今年你更容易靠表达和手艺获得认可，适合把想法做成小成果，别因贪玩误了正事。',
  ],
  伤官: [
    '流年表达欲和批判性走强，改流程提新法有火花，只是在规则与长辈面前留点分寸。',
    '今年新点子多也爱较真，靠创意能打开缺口，但签合同和谈条件时别意气用事。',
  ],
  正财: [
    '流年重心在务实收入与账目落实，适合签稳当合约、清理欠款和做家庭长期预算。',
    '今年多劳多得的信号明显，主业进账与回款更值得花心思，感情里记得多给陪伴。',
  ],
  偏财: [
    '流年机会和资源流动性加大，副业新渠道可小步试，大额投入前先看合同与退路。',
    '今年外快、项目或跨界合作的消息增多，眼光可以放远，出手节奏却要留后手。',
  ],
  正官: [
    '流年偏向名分、规则与正式承诺，岗位调整、签约或考核容易被提上日程，宜守章法。',
    '今年外在责任变清晰，容易得到正式认可或职位变动，把权责写明白就很稳当。',
  ],
  七杀: [
    '流年外部要求和推进速度加快，紧急任务变多，接活前先看人手和期限，注意劳逸。',
    '今年像是被环境推着往前跑，硬仗能逼出潜力，但也别独自扛下所有催促。',
  ],
  正印: [
    '流年贵人、学习与保障主题显化，适合考证进修、补办手续或修整居住环境求安稳。',
    '今年容易遇到愿意提点你的前辈或平台资源，静心补课蓄力比盲目冲刺更划算。',
  ],
  偏印: [
    '流年偏向钻研与小众兴趣，适合打磨独门技能，重大决定多找现实佐证再落地。',
    '今年你的直觉和偏门思路活跃，适合做研究、改旧方案，只是别闷头想得太久。',
  ],
};

const YEAR_DETAIL: Record<TenGodName, {
  opp: [string, string];
  risk: [string, string];
  act: [string, string];
}> = {
  比肩: {
    opp: ['个人主导项目更容易推起来', '独立负责一块事更得心应手'],
    risk: ['固执己见时容易忽略搭档意见', '各做各的导致配合脱节'],
    act: ['写下三条今年最重要的目标', '关键合作先把分工写清楚'],
  },
  劫财: {
    opp: ['人脉走动带来新的合作线索', '同辈互助能补上资源缺口'],
    risk: ['面子开销和合伙账目易含糊', '熟人借贷拖长现金回收期'],
    act: ['大额往来留下书面凭据', '每月盘点一次人情支出'],
  },
  食神: {
    opp: ['兴趣与作品带来新关注', '轻松表达反而促成好合作'],
    risk: ['太贪玩散漫会拖慢交付', '只顾享受忽略长期计划'],
    act: ['每周固定产出一件小作品', '把爱好排进固定时段'],
  },
  伤官: {
    opp: ['新点子容易打开新局面', '老流程里的卡点能被撬动'],
    risk: ['说话太冲引来规则摩擦', '否定一切却缺少落地替代'],
    act: ['提意见时附带可执行方案', '重要邮件隔夜再发出'],
  },
  正财: {
    opp: ['稳定回款与合约逐步落实', '长期预算让账面更抗波动'],
    risk: ['只顾埋头进账忽略家庭', '账面紧张时硬撑大额开销'],
    act: ['月底前核对一次应收款', '固定日期做月度家庭预算'],
  },
  偏财: {
    opp: ['跨圈层资源带来新门路', '闲置资源有机会盘出价值'],
    risk: ['摊子铺太快占用现金流', '只听故事不看合同细节'],
    act: ['新项目先做小额预算测试', '分账户隔离日常开销'],
  },
  正官: {
    opp: ['职位名分与权责更明朗', '正式流程带来更稳的合作'],
    risk: ['流程繁琐让人倍感束手', '为了合规不敢提合理调整'],
    act: ['合同期限逐条核对再签', '把考核标准写成清单自查'],
  },
  七杀: {
    opp: ['高压任务逼出硬实力', '急难项目里容易被看见'],
    risk: ['连环催促下容易赶工出错', '弦绷太紧影响睡眠状态'],
    act: ['给急活拆出每日检查点', '重要节点提前一天演练'],
  },
  正印: {
    opp: ['学习深造获得前辈指点', '手续资质办理更有章法'],
    risk: ['过度求稳错过出手时机', '准备太久迟迟不肯交付'],
    act: ['报一门能落地的实务课', '给每个学习目标定验收日期'],
  },
  偏印: {
    opp: ['冷门思路解开老难题', '独立研究做出差异化成果'],
    risk: ['想太多做太少停在原地', '过度沉迷细节忽略大方向'],
    act: ['把脑内方案画成一页图', '每两周找人校准一次方向'],
  },
};

function resolveFlowPhase(ctx: CorpusContext, year: number): {
  phase: FlowPhase;
  decadeName: string | null;
  nextDecadeName: string | null;
} {
  const decades = ctx.basis.decadeFortunes;
  const firstStartYear = decades.length > 0 ? decades[0].startYear : year;
  if (year < firstStartYear) {
    return { phase: 'preLuck', decadeName: null, nextDecadeName: null };
  }

  const starting = decades.find((d) => d.startYear === year);
  if (starting) {
    return { phase: 'shiftYear', decadeName: starting.name, nextDecadeName: starting.name };
  }

  const containing = decades.find((d) => year >= d.startYear && year <= d.endYear);
  if (containing) {
    const nextStart = decades.find((d) => d.startYear === year + 1);
    if (containing.endYear === year || nextStart) {
      return { phase: 'preShift', decadeName: containing.name, nextDecadeName: nextStart?.name ?? null };
    }
    if (year - containing.startYear <= 2) {
      return { phase: 'earlyLuck', decadeName: containing.name, nextDecadeName: null };
    }
    if (containing.endYear - year <= 2) {
      return { phase: 'lateLuck', decadeName: containing.name, nextDecadeName: null };
    }
    return { phase: 'midLuck', decadeName: containing.name, nextDecadeName: null };
  }

  // 超出给定六步大运范围的年份（极少见），按年岁节奏中性处理
  return { phase: 'midLuck', decadeName: null, nextDecadeName: null };
}

function buildTimeline(ctx: CorpusContext): FortuneCorpusSections['timeline'] {
  return [0, 1, 2].map((offset) => {
    const year = ctx.currentYear + offset;
    const matched = ctx.basis.annualCycles.find((c) => c.year === year);
    const cycleName = matched?.yearCycle && matched.yearCycle.length === 2
      ? matched.yearCycle
      : yearCycleName(year);

    const { stemTenGod: godStr } = luckTenGods(ctx.dayStem, cycleName);
    const god = asTenGod(godStr);
    const { phase, decadeName } = resolveFlowPhase(ctx, year);
    const luckLabel = decadeName ? `「${decadeName}」` : '';

    let phaseSentence: string;
    switch (phase) {
      case 'preLuck':
        phaseSentence = '今年尚未交入第一步大运，生活节奏更多跟着家庭环境与当年主题走。';
        break;
      case 'shiftYear':
        phaseSentence = `今年换入${luckLabel}新大运，像开车换挡，旧任务收尾与新主题同时找上门。`;
        break;
      case 'preShift':
        phaseSentence = `你还在${luckLabel}大运的最后一段，像交卷前检查，适合盘点收尾留空位。`;
        break;
      case 'earlyLuck':
        phaseSentence = `你处在${luckLabel}新大运的铺排前段，去年或年初试探的方向正在落成习惯。`;
        break;
      case 'lateLuck':
        phaseSentence = `${luckLabel}大运走到后半段收口期，重心偏向巩固口碑和清理低效旧摊子。`;
        break;
      default:
        // 没有大运名说明该年超出所列六步，不能再写所处阶段
        phaseSentence = decadeName
          ? `你处在${luckLabel}大运的中段推进期，主题讲究持续深耕与稳步兑现。`
          : '这一年已超出本盘所列的六步大运，以下只按当年主题来看。';
        break;
    }

    const seed = `y|${year}|${cycleName}|${daySeed(ctx)}`;
    return {
      year,
      title: `${PHASE_TAG[phase]}：${YEAR_TITLE_THEME[god]}`,
      summary: `${phaseSentence}${pick(YEAR_GOD_TEXTS[god], seed + 'a')}`,
      detail: {
        opportunities: [pick(YEAR_DETAIL[god].opp, seed + 'op')],
        risks: [pick(YEAR_DETAIL[god].risk, seed + 'rk')],
        actions: [pick(YEAR_DETAIL[god].act, seed + 'ac')],
      },
    };
  });
}

function daySeed(ctx: CorpusContext): string {
  return `${ctx.dayStem}|${ctx.basis.dayMaster?.stem ?? ''}|${ctx.climate}`;
}

/**
 * 合成断语库的岁运与五大模块文案。
 * 同一 ctx 输入输出完全确定；各字数区间与禁用词规范由 fortune-corpus.test.ts 验证。
 */
export function composeFortuneSections(ctx: CorpusContext): FortuneCorpusSections {
  const strength = toStrengthGroup(ctx.basis.analysis?.strength?.level);

  return {
    decadeInsights: buildDecadeInsights(ctx),
    modules: {
      personality: buildPersonalityModule(ctx, strength),
      career: buildCareerModule(ctx, strength),
      love: buildLoveModule(ctx),
      wealth: buildWealthModule(ctx, strength),
      health: buildHealthModule(ctx, strength),
    },
    timeline: buildTimeline(ctx),
  };
}
