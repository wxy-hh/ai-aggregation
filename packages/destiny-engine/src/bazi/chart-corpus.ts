/**
 * 八字本地断语库：命盘部分（总论、四柱、人生五维、十神五域、平衡洞察、格局亮点、神煞温和卡）。
 * 纯函数、确定性拼装：只用判定层已算出的十神、身强弱、格局、原局刑冲合害、神煞与旬空，
 * 不用用神分顺逆，不写行业、颜色、方位与医疗投资承诺，不提特殊从格或化气格名称。
 */
import type { BaziRelation, BaziShenSha } from '@repo/shared/bazi-analysis-types';
import { mergeRelations } from '@repo/shared/bazi-analysis/relations';
import type { BaziChartPillar, FiveElementKey, TenGodDomainKey } from '@repo/shared/bazi-chart';
import type { LifeDimensionKey } from '@repo/shared/destiny-report';
import type { ChartCorpusSections, CorpusContext, TenGodName } from './corpus-types';
import { toTenGodName } from './context';

/** 共享禁用词表（供 04、05 及机器审查复用；只放精确词，避免误伤「欢喜」等日常词） */
export const BAZI_BANNED_WORDS: readonly string[] = [
  '改运',
  '化解',
  '注定',
  '算命',
  '占卜',
  '必定',
  '一定会',
  '绝对',
  '死',
  '亡',
  '绝症',
  '癌',
  '血光',
  '牢狱',
  '转运',
  '消灾',
  '喜神',
  '忌神',
  '仇神',
  '喜用',
];

type StrengthLevel = CorpusContext['basis']['analysis']['strength']['level'];
type ElementKey = FiveElementKey;

const ELEMENT_ZH: Record<ElementKey, string> = {
  metal: '金',
  wood: '木',
  water: '水',
  fire: '火',
  earth: '土',
};

const STEM_ELEMENT: Record<string, ElementKey> = {
  甲: 'wood',
  乙: 'wood',
  丙: 'fire',
  丁: 'fire',
  戊: 'earth',
  己: 'earth',
  庚: 'metal',
  辛: 'metal',
  壬: 'water',
  癸: 'water',
};


/** 五行相生：key 生 value */
const GENERATES: Record<ElementKey, ElementKey> = {
  wood: 'fire',
  fire: 'earth',
  earth: 'metal',
  metal: 'water',
  water: 'wood',
};

/** 五行相克：key 克 value */
const CONTROLS: Record<ElementKey, ElementKey> = {
  wood: 'earth',
  earth: 'water',
  water: 'fire',
  fire: 'metal',
  metal: 'wood',
};

const TEN_GOD_DOMAIN_OF: Record<TenGodName, TenGodDomainKey> = {
  比肩: 'self',
  劫财: 'self',
  食神: 'expression',
  伤官: 'expression',
  正财: 'wealth',
  偏财: 'wealth',
  正官: 'order',
  七杀: 'order',
  正印: 'resource',
  偏印: 'resource',
};

function tenGodGroup(tenGod: TenGodName): 'indirectResource' | 'directResource' | 'peer' | 'rob' | 'food' | 'hurting' | 'indirectWealth' | 'directWealth' | 'officer' | 'sevenKillings' {
  switch (tenGod) {
    case '偏印': return 'indirectResource';
    case '正印': return 'directResource';
    case '比肩': return 'peer';
    case '劫财': return 'rob';
    case '食神': return 'food';
    case '伤官': return 'hurting';
    case '偏财': return 'indirectWealth';
    case '正财': return 'directWealth';
    case '正官': return 'officer';
    case '七杀': return 'sevenKillings';
  }
}

const STRONG_LEVELS: ReadonlySet<StrengthLevel> = new Set(['strong', 'slightlyStrong']);
const WEAK_LEVELS: ReadonlySet<StrengthLevel> = new Set(['weak', 'slightlyWeak']);

const LIFE_DIMENSION_LABELS: Array<{ key: LifeDimensionKey; label: string }> = [
  { key: 'career', label: '事业' },
  { key: 'wealth', label: '财运' },
  { key: 'health', label: '健康' },
  { key: 'love', label: '感情' },
  { key: 'wisdom', label: '智慧/创造' },
];

const DOMAIN_META: Record<TenGodDomainKey, { label: string; technicalLabel: string }> = {
  self: { label: '自我与社交', technicalLabel: '比肩·劫财' },
  expression: { label: '表达与创造', technicalLabel: '食神·伤官' },
  wealth: { label: '财资与务实', technicalLabel: '正财·偏财' },
  order: { label: '规则与担当', technicalLabel: '正官·七杀' },
  resource: { label: '资源与支持', technicalLabel: '正印·偏印' },
};

// ---------------------------------------------------------------------------
// 总论
// ---------------------------------------------------------------------------

const SPECIAL_PATTERN_RE = /从[财杀儿势]|从革|化[土金水木火]|曲直|炎上|稼穑|润下/;

function isSpecialPattern(name: string): boolean {
  const base = name.replace(/（.*?）|\(.*?\)/g, '').trim();
  return SPECIAL_PATTERN_RE.test(base);
}

/** 常规格局短名（用于括号带过或亮点标签），特殊格局、无明显格局返回 null */
function regularPatternShortName(rawName: string): string | null {
  if (!rawName) return null;
  let base = rawName.replace(/（.*?）|\(.*?\)/g, '').trim();
  if (isSpecialPattern(base)) return null;
  if (base === '无明显格局' || base === '普通格') return null;
  base = base.replace(/^杂气/, '');
  if (!base.endsWith('格') || base.length > 7) return null;
  return base;
}

/** 普通格标记：1-4 定稿样稿里的「普通格」指常规月令格之外的平常格局，这里只在判不出常规格名时使用 */
function coreStructureTag(ctx: CorpusContext): string | null {
  const analysis = ctx.basis.analysis;
  // 从格/化气格等特殊格局不在总论贴「普通格」标签，只在命盘判定卡展示真实格局名（定稿选项 C）
  if (isSpecialPattern(analysis.structure.name)) return null;
  const short = regularPatternShortName(analysis.structure.name);
  const level = analysis.strength.level;
  const hasResource = ctx.stemTenGods.some((g) => g === '正印' || g === '偏印');
  if (short) {
    if (STRONG_LEVELS.has(level)) {
      if (short === '建禄格') return '建禄格，自身根气足';
      if (ctx.domainPercents.resource >= 26 || hasResource) return `${short}，印星相扶`;
      if (ctx.domainPercents.expression >= 24 || ctx.domainPercents.wealth >= 24) return `${short}，食财有力`;
      return `${short}，日主有根`;
    }
    if (WEAK_LEVELS.has(level)) {
      if (short === '七杀格') {
        return hasResource ? '七杀格，印星相扶' : '七杀格，官星偏紧';
      }
      if (short === '正官格') return hasResource ? '正官格，官印有靠' : '正官格，责任偏重';
      if (hasResource) return `${short}，印星生身`;
      return `${short}，助力偏少`;
    }
    if (ctx.domainPercents.expression >= 26 && ctx.domainPercents.wealth >= 20) return `${short}，食财相生`;
    return `${short}，强弱相当`;
  }
  if (level === 'balanced') return '普通格，强弱接近平衡';
  if (STRONG_LEVELS.has(level)) return '普通格，自身底气较足';
  return '普通格，外部牵引偏多';
}

type CoreStyleKey =
  | 'selfSteer'
  | 'selfSteady'
  | 'thinkLight'
  | 'expressAct'
  | 'dutySteady'
  | 'pressureGrow'
  | 'learnDeep'
  | 'pragmaticBuild'
  | 'balancedAdjust'
  | 'peerNetwork';

function pickCoreStyleKey(ctx: CoreStyleInput): CoreStyleKey {
  const level = ctx.level;
  const domain = ctx.domainPercents;
  const top = (['self', 'expression', 'wealth', 'order', 'resource'] as TenGodDomainKey[])
    .sort((a, b) => domain[b] - domain[a])[0];
  if (level === 'balanced') return domain.resource >= 25 ? 'selfSteady' : domain.expression >= 24 ? 'thinkLight' : 'balancedAdjust';
  if (WEAK_LEVELS.has(level)) {
    if ((ctx.stemTenGods.includes('正官') || ctx.stemTenGods.includes('七杀') || ctx.branchMainTenGods[1] === '七杀') && domain.resource < 18) {
      return 'pressureGrow';
    }
    if (top === 'order' || ctx.monthMainTenGod === '七杀') return 'pressureGrow';
    if (top === 'resource' || ctx.monthMainTenGod === '正印' || ctx.monthMainTenGod === '偏印') return 'learnDeep';
    if (top === 'wealth') return 'pragmaticBuild';
    if (top === 'expression') return 'expressAct';
    if (top === 'self') return 'peerNetwork';
    return 'learnDeep';
  }
  // 偏强五档
  if (ctx.monthMainTenGod === '七杀' || ctx.monthMainTenGod === '正官') return 'dutySteady';
  if (top === 'resource' || domain.resource >= 28) return 'selfSteer';
  if (top === 'expression' || domain.expression >= 24) return 'expressAct';
  if (top === 'wealth' || domain.wealth >= 24) return 'pragmaticBuild';
  if (top === 'order') return 'dutySteady';
  return 'selfSteer';
}

type CoreStyleInput = {
  level: StrengthLevel;
  domainPercents: Record<TenGodDomainKey, number>;
  monthMainTenGod: TenGodName;
  stemTenGods: TenGodName[];
  branchMainTenGods: TenGodName[];
};

const CORE_HEADLINE: Record<CoreStyleKey, { strong: string; weak: string; balanced: string }> = {
  selfSteer: {
    strong: '心里有主见，认定的事不轻易改',
    weak: '看着随和，心里有杆自己的秤',
    balanced: '心里有数，做事讲自己的节奏',
  },
  expressAct: {
    strong: '脑子活手脚快，做出来才算数',
    weak: '点子不少，落笔前要多推一把',
    balanced: '想法转得快，也愿意动手试试',
  },
  dutySteady: {
    strong: '扛得起规矩，也愿意担责任',
    weak: '做事守章法，不太爱抢风头',
    balanced: '讲规矩也懂变通，分寸拿捏稳',
  },
  pressureGrow: {
    strong: '敢啃硬骨头，压力里能出状态',
    weak: '外表温和能扛事，压力先往心里放',
    balanced: '遇事先沉住气，摸着门道再发力',
  },
  learnDeep: {
    strong: '爱琢磨根子，懂透了才肯动手',
    weak: '心思细吸收快，先学透再出手',
    balanced: '边学边用，遇事先把来路摸清',
  },
  pragmaticBuild: {
    strong: '算账清楚脚步稳，看得见才踏实',
    weak: '对实在回报敏感，稳扎稳打做事',
    balanced: '务实不浮夸，付出前会算笔账',
  },
  selfSteady: {
    strong: '肚里有货心里稳，不爱跟着起哄',
    weak: '肚里有货心里稳，不爱跟着起哄',
    balanced: '心里有底不慌张，遇事有自己的主见',
  },
  thinkLight: {
    strong: '感受力细腻，点到哪就能想到哪',
    weak: '感受力细腻，点到哪就能想到哪',
    balanced: '感受力细腻，点到哪就能想到哪',
  },
  balancedAdjust: {
    strong: '分寸感比较好，懂得看情况调整',
    weak: '分寸感比较好，懂得看情况调整',
    balanced: '分寸感比较好，懂得看情况调整',
  },
  peerNetwork: {
    strong: '讲义气重同路人，遇事习惯自己来',
    weak: '重朋友讲情分，遇事愿意找人商量',
    balanced: '既能单打独斗，也愿意搭伙成事',
  },
};

const CORE_DESC_BODY: Record<CoreStyleKey, { strong: string; weak: string; balanced: string }> = {
  selfSteer: {
    strong: '你自身底气足，又习惯先自己琢磨，遇事不太容易被别人说服。工作中适合独立扛起整块任务，但也要定期听一次外部意见，免得一头扎进自己的思路里。',
    weak: '你不爱在人前争高下，可真正认定的事会悄悄坚持到底。工作里适合先把自己的节奏稳下来，遇到拿不准的地方早点请教，别一个人闷头硬撑。',
    balanced: '你既有自己的想法，也愿意听别人把话说完，判断前习惯多留一点观察时间。日常协作里把底线提前讲明白，推进起来会比事后拉扯省力。',
  },
  expressAct: {
    strong: '你点子多、表达直接，更愿意靠做出来的成果证明自己，不太爱只听安排。日常做事适合把创意拆成能交付的小步骤，推进前先算清时间与成本，避免摊子铺得太大。',
    weak: '你脑子里常有新鲜想法，只是精力容易被杂事分走，想到一半就搁置。工作上先把最小可交付的一件做出来，完成比一次做到满分更能给你带来信心。',
    balanced: '你既有输出想法的劲头，也愿意听听现实条件的限制，不太走极端。面对新项目可以先做小样试水，用真实反馈决定下一步投入多少。',
  },
  dutySteady: {
    strong: '你对职责边界和交付标准很清楚，答应下来的事会按步骤走完，不轻易糊弄。带团队或接手项目时适合把规则讲在前面，也要给临时变化留一点弹性空间。',
    weak: '你习惯按规矩和承诺办事，怕欠人情也怕出差错，所以做起事来比较谨慎。遇到职责之外的要求可以商量着来，不必每次都把重担往自己身上揽。',
    balanced: '你既看重承诺，也不会硬守旧办法，发现流程不顺时会主动微调。合作里适合把权责写清楚，既让伙伴安心，也给自己留出调整余地。',
  },
  pressureGrow: {
    strong: '你对自己要求高，遇到硬标准反而容易激起干劲，习惯先扛下来再慢慢理顺。面对催得紧的任务，你能顶上去，但记得把休息时间也提前排进日程里。',
    weak: '你对自己要求高，遇到严格标准反而能沉住气，习惯先吸收再应对。面对催得紧的项目，你常有不错表现，但容易把弦绷太久，最好把休息也排进日程里。',
    balanced: '你遇到压力不会马上慌，通常先看清要求再决定怎么接。项目赶进度时把大目标拆成阶段节点，反而能让你少熬夜、少返工。',
  },
  learnDeep: {
    strong: '你习惯先把来龙去脉摸透再动手，不爱听风就是雨地跟着跑。做研究、改方案或接手陌生领域时优势明显，只要别因为准备太久错过动手的窗口。',
    weak: '你吸收信息快、心思细，容易先看见别人忽略的细节和风险。新任务来了给自己定个学习截止点，学到七八分就先试着输出一版，边做边补更顺。',
    balanced: '你愿意花功夫打基础，也能在动手后回头修正判断，学习韧性不错。日常可以把零散心得随手记下来，攒一阵就会成为自己的方法论。',
  },
  pragmaticBuild: {
    strong: '你做事看重实际回报和投入产出，不太容易被漂亮话画的大饼打动。谈合作或做预算时先把账目和权责摊开，反而更容易赢得长期信任。',
    weak: '你过日子精打细算，对现金流和确定性有天然敏感，不愿透支自己。做选择时把固定开销和退路先留足，剩下的部分再去尝试新机会。',
    balanced: '你对现实收益有判断，也愿意为长期价值花功夫，不容易一味图快。每月留出固定储蓄再安排弹性开销，手里有余粮心里就不慌。',
  },
  selfSteady: {
    strong: '你肚子里有货、心里有底，遇到外界起哄不容易乱了方寸。工作里适合做那个把关的人，不过定调子之前也听听一线执行的想法。',
    weak: '你肚子里有货、心里有底，遇到外界起哄不容易乱了方寸。工作里适合做那个把关的人，不过定调子之前也听听一线执行的想法。',
    balanced: '你肚子里有货、心里有底，遇到外界起哄不容易乱了方寸。工作里适合做那个把关的人，不过定调子之前也听听一线执行的想法。',
  },
  thinkLight: {
    strong: '你对周围的变化和他人的情绪很敏锐，常常别人刚起个头你就懂了。做创意、策划或沟通类工作很占便宜，记得把灵感随手记下来。',
    weak: '你对周围的变化和他人的情绪很敏锐，常常别人刚起个头你就懂了。做创意、策划或沟通类工作很占便宜，记得把灵感随手记下来。',
    balanced: '你对周围的变化和他人的情绪很敏锐，常常别人刚起个头你就懂了。做创意、策划或沟通类工作很占便宜，记得把灵感随手记下来。',
  },
  balancedAdjust: {
    strong: '你的自身力量与外部要求差不太多，既能坚持想法，也愿意根据环境微调。遇到多方意见拉扯时，你适合先列出各自的底线，再选一条折中但能落地的方案推进。',
    weak: '你的自身力量与外部要求差不太多，既能坚持想法，也愿意根据环境微调。遇到多方意见拉扯时，你适合先列出各自的底线，再选一条折中但能落地的方案推进。',
    balanced: '你的自身力量与外部要求差不太多，既能坚持想法，也愿意根据环境微调。遇到多方意见拉扯时，你适合先列出各自的底线，再选一条折中但能落地的方案推进。',
  },
  peerNetwork: {
    strong: '你重情面也重行动，朋友伙伴喊一声往往愿意伸手，自己的事情反而爱硬扛。协作时把分工和账目先说清，感情归感情、规则归规则，反而更长久。',
    weak: '你在熟人圈子里放得开，遇到难题也愿意找信得过的人搭把手，不太独来独往。请人帮忙时把具体需求说清楚，对方更容易接得住，也不容易误事。',
    balanced: '你对同伴的需求比较敏锐，既能自己拿主意，也知道什么时候找人补位。组队做事时主动补一次位，团队氛围往往会因此更紧密。',
  },
};

function buildCoreTone(ctx: CorpusContext): ChartCorpusSections['coreTone'] {
  const level = ctx.basis.analysis.strength.level;
  const bucket: 'strong' | 'weak' | 'balanced' = level === 'balanced' ? 'balanced' : STRONG_LEVELS.has(level) ? 'strong' : 'weak';
  const key = pickCoreStyleKey({
    level,
    domainPercents: ctx.domainPercents,
    monthMainTenGod: ctx.monthMainTenGod,
    stemTenGods: ctx.stemTenGods,
    branchMainTenGods: ctx.branchMainTenGods,
  });
  const tag = coreStructureTag(ctx);
  const prefix = tag ? `（${tag}）` : '';
  return {
    tag: '核心命理定调',
    chartSummary: ctx.basis.profile.chartSummary,
    headline: CORE_HEADLINE[key][bucket],
    description: `${prefix}${CORE_DESC_BODY[key][bucket]}`,
  };
}

// ---------------------------------------------------------------------------
// 四柱解读
// ---------------------------------------------------------------------------

const TEN_GOD_TRAIT: Record<TenGodName, string> = {
  比肩: '重自主、讲义气，习惯自己拿主意',
  劫财: '行动快敢争取，不愿干等机会',
  食神: '心态松弛，表达温和有条理',
  伤官: '点子多脑子快，对刻板规矩敏感',
  正财: '务实重承诺，对账目回报算得清',
  偏财: '嗅觉灵手脚活，擅长找资源',
  正官: '规则感强，答应的事按标准做完',
  七杀: '警觉果敢，遇到硬要求不退缩',
  正印: '重安全感，习惯先学习再判断',
  偏印: '思路独特，直觉敏锐不随大流',
};

function hiddenShortText(pillar: BaziChartPillar): string {
  return pillar.hiddenStems.map((h) => `${h.stem}${h.tenGod}`).join('、');
}

function pillarSeed(ctx: CorpusContext, index: number): number {
  const p = ctx.basis.pillars[index];
  return p.stem.charCodeAt(0) + p.branch.charCodeAt(0) + index * 7;
}

function buildYearPillarText(ctx: CorpusContext): string {
  const p = ctx.basis.pillars[0];
  const g = toTenGodName(p.stemTenGod);
  const group = tenGodGroup(g);
  const trait = TEN_GOD_TRAIT[g];
  const openers = [
    `年柱看早年环境与成长底色，也反映你和长辈的连接。天干${p.stem}${g}透出，这意味着你${trait}，小时候就很明显。`,
    `年柱藏着早年家庭给的规矩与待人底色。年干${p.stem}为${g}，这意味着你面对外界时${trait}。`,
    `想了解你和长辈旧圈子的相处模式，先看年柱底色。年柱${p.name}透${g}，这意味着你在熟人圈里${trait}。`,
  ];
  let ending = '';
  if (group === 'directResource' || group === 'indirectResource') {
    ending = `${p.branch}里还藏${hiddenShortText(p)}，安全感除了长辈给的，也有你自己攒下的学习底子。`;
  } else if (group === 'officer' || group === 'sevenKillings') {
    ending = `地支${p.branch}藏${hiddenShortText(p)}，规矩之外也留了自学消化与喘口气的余地。`;
  } else {
    ending = `地支${p.branch}藏${hiddenShortText(p)}，早年这份影响既有家庭给的，也有你自己长出的应对。`;
  }
  return openers[pillarSeed(ctx, 0) % openers.length] + ending;
}

function buildMonthPillarText(ctx: CorpusContext): string {
  const p = ctx.basis.pillars[1];
  const g = toTenGodName(p.stemTenGod);
  const mainG = ctx.monthMainTenGod;
  const trait = TEN_GOD_TRAIT[g];
  const openers = [
    `月柱是你每天做事的习惯与工作方式，月令力量也最足。月干${g}透出，这意味着你${trait}。`,
    `看一个人怎么上班协作，重点在月柱的做事节奏。${p.name}月干为${g}，这意味着你处理任务时${trait}。`,
    `你每天怎么安排手头的事，月柱写得最直接。月干${p.stem}${g}当值，这意味着你在工作里${trait}。`,
  ];
  const same = g === mainG;
  const ending = `生在${p.branch}月，月令主气是${mainG}，${same ? '与月干同气，做事惯性更明显' : '与月干相配合，明面习惯外还有一层考量'}。`;
  return openers[pillarSeed(ctx, 1) % openers.length] + ending;
}

function buildDayPillarText(ctx: CorpusContext): string {
  const p = ctx.basis.pillars[2];
  const mainG = ctx.branchMainTenGods[2];
  const trait = TEN_GOD_TRAIT[mainG];
  const openers = [
    `日柱天干是你自己，地支连着最私密的性格。日支${p.branch}主气为${mainG}，这意味着你私下相处时${trait}。`,
    `卸下防备后的样子看日柱最准。日支${p.branch}坐${mainG}，这意味着你在亲密关系里${trait}。`,
    `日支藏着你只给亲近的人看的一面。日柱${p.name}本气${mainG}，这意味着你放松下来时${trait}。`,
  ];
  const ending =
    p.hiddenStems.length === 1
      ? `${p.branch}中藏干只有${p.hiddenStems[0].stem}${mainG}，性子来得纯，情绪容易写在态度上，嘴上不一定解释。`
      : `同支还藏${p.hiddenStems.slice(1).map((s) => `${s.stem}${s.tenGod}`).join('、')}，表面那股劲儿背后，也留着体谅人的余地。`;
  return openers[pillarSeed(ctx, 2) % openers.length] + ending;
}

function buildHourPillarText(ctx: CorpusContext): string {
  const p = ctx.basis.pillars[3];
  const g = toTenGodName(p.stemTenGod);
  const trait = TEN_GOD_TRAIT[g];
  const rooted = p.hiddenStems.some((h) => h.element === p.stemElement);
  const openers = [
    `时柱管晚年生活倾向和长远打算。时干${p.stem}${g}${rooted ? '坐支有根' : '透出'}，这意味着你往后${trait}。`,
    `长远打算落在时柱上，像后半程的生活方式。时柱透${g}，这意味着你往后${trait}。`,
    `你对未来几年的打算和退休后的想象，能从时柱找到线索。时干落${g}，这意味着你规划后半程时${trait}。`,
  ];
  const ending = `时支${p.branch}藏${hiddenShortText(p)}，往后想做的事有根可依，平时攒的兴趣和经验都能派上用场。`;
  return openers[pillarSeed(ctx, 3) % openers.length] + ending;
}

function buildPillarTooltips(ctx: CorpusContext): string[] {
  return [buildYearPillarText(ctx), buildMonthPillarText(ctx), buildDayPillarText(ctx), buildHourPillarText(ctx)];
}

// ---------------------------------------------------------------------------
// 人生五维三档
// ---------------------------------------------------------------------------

type Level = 'strong' | 'steady' | 'caution';
type DimensionResult = { level: Level; summary: string };

function natalRelations(ctx: CorpusContext): BaziRelation[] {
  return ctx.basis.analysis.relations.filter((r) => r.scope === '原局');
}

function relationPositions(r: BaziRelation): string[] {
  return r.positions.filter((p): p is '年' | '月' | '日' | '时' => p === '年' || p === '月' || p === '日' || p === '时');
}

function hasDayBranchRelation(ctx: CorpusContext, types: string[]): boolean {
  return natalRelations(ctx).some((r) => types.includes(r.type) && relationPositions(r).includes('日'));
}

/** 藏干里是否有指定十神（文案里「藏支、有根」一类说法以此为准） */
function hasHiddenTenGod(ctx: CorpusContext, names: TenGodName[], pillars: BaziChartPillar[] = ctx.basis.pillars): boolean {
  return pillars.some((p) => p.hiddenStems.some((h) => (names as string[]).includes(h.tenGod)));
}

const OFFICER_GODS: TenGodName[] = ['正官', '七杀'];
const WEALTH_GODS: TenGodName[] = ['正财', '偏财'];
const OUTPUT_GODS: TenGodName[] = ['食神', '伤官'];
const RESOURCE_GODS: TenGodName[] = ['正印', '偏印'];
const PEER_GODS: TenGodName[] = ['比肩', '劫财'];
/** 夏月与燥土月支 */
const DRY_MONTH_BRANCHES: ReadonlySet<string> = new Set(['巳', '午', '未', '戌']);

function hasMonthOrDayOfficerRoot(ctx: CorpusContext): boolean {
  return ctx.branchMainTenGods.some((g) => g === '正官' || g === '七杀');
}

function evaluateCareer(ctx: CorpusContext): DimensionResult {
  const stems = ctx.stemTenGods;
  const hasOfficerStem = stems.includes('正官') || stems.includes('七杀');
  const hasShaStem = stems.includes('七杀');
  const hasResourceStem = stems.includes('正印') || stems.includes('偏印');
  const resourceStrong = hasResourceStem || ctx.domainPercents.resource >= 24;
  const monthOfficer = ctx.monthMainTenGod === '正官' || ctx.monthMainTenGod === '七杀';
  const officerClash = natalRelations(ctx).some(
    (r) => r.type === '六冲' && (r.positions.includes('月') || r.positions.includes('年')) && ctx.branchMainTenGods.some((g, i) => (g === '正官' || g === '七杀') && r.positions.includes((['年', '月', '日', '时'] as const)[i]))
  );
  if (hasShaStem && !resourceStrong) {
    return { level: 'caution', summary: '七杀透干而印星偏弱，外部任务压力容易集中到自己身上。' };
  }
  if (officerClash && !resourceStrong) {
    return { level: 'caution', summary: '官星根基逢冲且印扶不足，工作节奏容易被临时变动打断。' };
  }
  if ((stems.includes('正官') && resourceStrong) || (monthOfficer && stems.includes('正印')) || (ctx.basis.analysis.structure.name.includes('官印相生'))) {
    return { level: 'strong', summary: '官星有印相扶且落点清楚，做事讲章法，推进职责型事务较顺手。' };
  }
  if (ctx.basis.analysis.structure.name.includes('食神制杀') || (hasShaStem && stems.includes('食神'))) {
    return {
      level: 'strong',
      summary: stems.includes('食神')
        ? '食神透出制杀有力，遇到硬任务能拿出办法，抗压推进较顺手。'
        : '面对硬任务和压力，能拿出办法拆开推进，抗压比较顺手。',
    };
  }
  if (hasOfficerStem && (hasMonthOrDayOfficerRoot(ctx) || monthOfficer)) {
    return { level: 'strong', summary: '官杀透干有根可依，责任感和目标感强，担事容易出成绩。' };
  }
  if (stems.includes('伤官') && stems.includes('正官')) {
    return { level: 'caution', summary: '伤官与正官同透天干，看不惯低效规定时容易和上级顶牛。' };
  }
  if (monthOfficer || hasOfficerStem) {
    return { level: 'steady', summary: '官杀在局中有落点而制化平常，按职责稳步做事能攒口碑。' };
  }
  return {
    level: 'steady',
    summary: hasHiddenTenGod(ctx, OFFICER_GODS)
      ? '官杀多藏地支未透天干，做事不靠职位压人，适合凭实绩说话。'
      : '原局未见官杀星，做事不靠职位压人，适合凭实绩说话。',
  };
}

function evaluateWealth(ctx: CorpusContext): DimensionResult {
  const stems = ctx.stemTenGods;
  const wealthPct = ctx.domainPercents.wealth;
  const selfPct = ctx.domainPercents.self;
  const peerStems = stems.filter((g) => g === '比肩' || g === '劫财').length;
  const wealthRooted = ctx.branchMainTenGods.some((g) => g === '正财' || g === '偏财');
  const wealthStem = stems.includes('正财') || stems.includes('偏财');
  const wealthHidden = hasHiddenTenGod(ctx, WEALTH_GODS);
  const outputPct = ctx.domainPercents.expression;
  const branchPositions = (r: BaziRelation): number[] =>
    r.positions.map((pos) => (['年', '月', '日', '时'] as const).indexOf(pos as '年')).filter((idx) => idx >= 0);
  const wealthClash = natalRelations(ctx).some(
    (r) => r.type === '六冲' && branchPositions(r).some((idx) => ctx.branchMainTenGods[idx] === '正财' || ctx.branchMainTenGods[idx] === '偏财')
  );
  if ((peerStems >= 1 && selfPct >= 26 && wealthPct <= 16) || (peerStems >= 2 && wealthPct <= 18)) {
    return { level: 'caution', summary: '比劫旺而财星偏弱，合伙与人情开销容易分薄每月结余。' };
  }
  if (wealthClash && wealthPct <= 22) {
    return { level: 'caution', summary: '财星所落之地逢冲且力量偏弱，进账节奏容易跟着变动起伏。' };
  }
  if (outputPct >= 24 && wealthPct >= 22 && (wealthStem || wealthRooted)) {
    return { level: 'strong', summary: '食伤生财链条顺畅，点子与技能容易转成实际进账和回报。' };
  }
  if ((wealthStem || wealthRooted) && wealthPct >= 24 && peerStems === 0) {
    const summary = !wealthStem
      ? '财星藏支有根且比劫未透，进账有来路，账目安排也比较稳。'
      : wealthHidden
        ? '财星透干得根且比劫少透，进账有来路，账目安排也比较稳。'
        : '财星透干且比劫未透，进账有来路，账目安排也比较稳。';
    return { level: 'strong', summary };
  }
  if (wealthStem || wealthRooted || wealthPct >= 20) {
    const crowded = peerStems >= 2;
    const summary = wealthHidden
      ? crowded
        ? '财星藏支有根而比劫偏多，收入靠慢慢积累，花销宜留余地。'
        : '财星藏支有根、比劫未成群，收入靠慢慢积累，账面起伏不大。'
      : crowded
        ? '财星只见天干、比劫偏多，收入靠慢慢积累，花销宜留余地。'
        : '财星只见天干、比劫未成群，收入靠慢慢积累，账要记细。';
    return { level: 'steady', summary };
  }
  return { level: 'steady', summary: '财星在原局占比不高，进账更依赖本职输出，宜先把主业做扎实。' };
}

function evaluateHealth(ctx: CorpusContext): DimensionResult {
  const fireEarth = ctx.elementPercents.fire + ctx.elementPercents.earth;
  const metalWater = ctx.elementPercents.metal + ctx.elementPercents.water;
  const maxElementPct = Math.max(...Object.values(ctx.elementPercents));
  const dayClashed = hasDayBranchRelation(ctx, ['六冲']);
  const dayPunished = hasDayBranchRelation(ctx, ['相刑', '三刑', '自刑']);
  const level = ctx.basis.analysis.strength.level;
  const evenSpread = maxElementPct <= 36;
  const skewed = fireEarth >= 55 || metalWater >= 58;
  const rooted = hasHiddenTenGod(ctx, PEER_GODS);
  if (ctx.climate === 'dry' && (dayClashed || dayPunished)) {
    return { level: 'caution', summary: '盘面偏燥且日支逢冲刑，熬夜赶工时睡眠和情绪容易跟着波动。' };
  }
  if (dayClashed && level !== 'strong') {
    return {
      level: 'caution',
      summary: STRONG_LEVELS.has(level)
        ? '日支逢冲、作息容易打乱，劳累过度时身体恢复容易变慢。'
        : '日支逢冲而日主根基不算厚，劳累过度时身体恢复容易变慢。',
    };
  }
  if (ctx.climate === 'dry') {
    return {
      level: 'caution',
      summary: DRY_MONTH_BRANCHES.has(ctx.basis.pillars[1].branch)
        ? '月令偏燥而水气偏弱，忙累时睡眠和喝水习惯容易跟不上。'
        : '盘面偏燥而水气偏弱，忙累时睡眠和喝水习惯容易跟不上。',
    };
  }
  if (ctx.climate === 'cold' && WEAK_LEVELS.has(level)) {
    return { level: 'caution', summary: '盘面偏寒而日主偏弱，久坐少动时手脚凉和疲劳感容易明显。' };
  }
  if (evenSpread && (ctx.basis.analysis.strength.deDi || ctx.basis.analysis.strength.deLing) && !dayClashed && !dayPunished) {
    return {
      level: 'strong',
      summary: rooted
        ? '五行分布较匀称且日主有根，作息规律时体力和恢复力较好。'
        : '五行分布较匀称且月令有助，作息规律时体力和恢复力较好。',
    };
  }
  if (dayPunished) {
    return {
      level: 'steady',
      summary: skewed
        ? '日支带刑且五行有偏重，压力大时记得主动松一松弦。'
        : '日支带刑而整体未偏枯，压力大时记得主动松一松弦。',
    };
  }
  if (skewed) {
    return {
      level: 'steady',
      summary: dayClashed
        ? '五行略有偏侧且日支逢冲，保持规律运动和睡眠就能稳住。'
        : '五行略有偏侧但未冲日支，保持规律运动和睡眠就能稳住。',
    };
  }
  const summary = !evenSpread
    ? '五行有一行占比突出，规律作息下精力起伏不大。'
    : rooted
      ? '日主根气与五行分布大体平稳，规律作息下精力起伏不大。'
      : '五行分布大体平稳，规律作息下精力起伏不大。';
  return { level: 'steady', summary };
}

function evaluateLove(ctx: CorpusContext): DimensionResult {
  const isMale = ctx.basis.originalInput.gender === 'male';
  const starStem = isMale ? (ctx.stemTenGods.includes('正财') ? '正财' : ctx.stemTenGods.includes('偏财') ? '偏财' : null)
    : ctx.stemTenGods.includes('正官') ? '正官' : ctx.stemTenGods.includes('七杀') ? '七杀' : null;
  const starBranchG = ctx.branchMainTenGods[2];
  const isStarOnDay = isMale ? starBranchG === '正财' || starBranchG === '偏财' : starBranchG === '正官' || starBranchG === '七杀';
  const spouseClash = hasDayBranchRelation(ctx, ['六冲']);
  const spouseHarm = hasDayBranchRelation(ctx, ['六害', '相刑', '三刑', '自刑']);
  // 只认地支六合：天干五合不代表夫妻宫相合
  const spouseHe = hasDayBranchRelation(ctx, ['六合']);
  const starGods = isMale ? WEALTH_GODS : OFFICER_GODS;
  const starOnDayHidden = hasHiddenTenGod(ctx, starGods, [ctx.basis.pillars[2]]);
  const neighborHe = natalRelations(ctx).some(
    (r) => r.type === '六合' && r.positions.includes('日') && (r.positions.includes('月') || r.positions.includes('时'))
  );
  const hurtingStem = ctx.stemTenGods.includes('伤官');

  if (spouseClash && hurtingStem) {
    return { level: 'caution', summary: '日支逢冲且伤官透出，亲近时说话偏直，小事容易起摩擦。' };
  }
  if (spouseClash || (spouseHarm && !spouseHe)) {
    return { level: 'caution', summary: spouseClash ? '日支夫妻宫逢六冲，两个人作息与主意常打架，需要留缓冲。' : '日支受刑害牵扯，心里在意却容易憋着，误会有时靠猜。' };
  }
  if ((isStarOnDay || (spouseHe && starStem)) && !spouseHarm) {
    const summary = !spouseHe
      ? `日支本气为${starBranchG}，亲密关系里愿意付出也听得进话。`
      : !starOnDayHidden
        ? '伴侣星透干且日支得合，亲密关系里愿意付出也听得进话。'
        : neighborHe
          ? '日支藏着伴侣星又与邻支相合，亲密关系里愿意付出也听得进话。'
          : '日支藏着伴侣星又得六合，亲密关系里愿意付出也听得进话。';
    return { level: 'strong', summary };
  }
  if (spouseHe) {
    return {
      level: 'strong',
      summary: hasDayBranchRelation(ctx, ['相刑', '三刑', '自刑'])
        ? '日支有六合也带点刑，相处有吸引力，有分歧时好好说就更顺。'
        : '日支得六合相合而无刑冲，相处懂得照顾对方感受，关系黏合度好。',
    };
  }
  if (starStem || isStarOnDay) {
    return { level: 'steady', summary: `${isMale ? '财星' : '官星'}在局中有落点且日支安稳，感情态度认真，慢热但可靠。` };
  }
  const star = isMale ? '财' : '官';
  return {
    level: 'steady',
    summary: hasHiddenTenGod(ctx, starGods)
      ? `代表伴侣的${star}星多藏不透，感情表达偏含蓄，熟了才放开。`
      : `原局未见代表伴侣的${star}星，感情表达偏含蓄，熟了才放开。`,
  };
}

function evaluateWisdom(ctx: CorpusContext): DimensionResult {
  const stems = ctx.stemTenGods;
  const foodHurtStem = stems.includes('食神') || stems.includes('伤官');
  const resourceStem = stems.includes('正印') || stems.includes('偏印');
  const outputPct = ctx.domainPercents.expression;
  const resPct = ctx.domainPercents.resource;
  const monthGeneratesOutput = GENERATES[ctx.basis.pillars[1].branchElement] === STEM_ELEMENT[ctx.dayElement] ? false : GENERATES[ctx.dayElement] === ctx.basis.pillars[1].branchElement;
  const outputRooted = ctx.branchMainTenGods.some((g) => g === '食神' || g === '伤官');

  if (foodHurtStem && (monthGeneratesOutput || outputRooted || outputPct >= 28) && (outputPct + resPct >= 45 || outputPct >= 32)) {
    return {
      level: 'strong',
      summary: monthGeneratesOutput || outputRooted
        ? '食伤透干得月令或根气相助，想法转成作品和表达的速度比较快。'
        : '食伤透干且分量较足，想法转成作品和表达的速度比较快。',
    };
  }
  if (resPct >= 30 && outputPct <= 18) {
    return {
      level: 'steady',
      summary: hasHiddenTenGod(ctx, OUTPUT_GODS)
        ? '印星有力而食伤藏支，擅长吸收钻研，对外输出需要推一把。'
        : '印星有力而食伤偏弱，擅长吸收钻研，对外输出需要推一把。',
    };
  }
  if (foodHurtStem || outputPct >= 25 || resourceStem) {
    const hasOutput = foodHurtStem || hasHiddenTenGod(ctx, OUTPUT_GODS);
    const hasResource = resourceStem || hasHiddenTenGod(ctx, RESOURCE_GODS);
    const summary = foodHurtStem && resourceStem
      ? '食伤与印星同透天干，既能吸收又能表达，注意别互相打断。'
      : !hasResource
        ? '局中有食伤而未见印星，灵感来得快，记下来才好沉淀。'
        : !hasOutput
          ? '局中有印星而未见食伤，积累扎实，表达上需要多练一练。'
          : '食伤与印星各有落点，灵感和积累都在，属于慢热型输出。';
    return { level: 'steady', summary };
  }
  return { level: 'steady', summary: '食伤印星未透天干，想法更多留在心里，借写作或复盘能练出来。' };
}

function buildLifeDimensions(ctx: CorpusContext): ChartCorpusSections['lifeDimensions'] {
  const results: Record<LifeDimensionKey, DimensionResult> = {
    career: evaluateCareer(ctx),
    wealth: evaluateWealth(ctx),
    health: evaluateHealth(ctx),
    love: evaluateLove(ctx),
    wisdom: evaluateWisdom(ctx),
  };
  return LIFE_DIMENSION_LABELS.map(({ key, label }) => ({
    key,
    label,
    level: results[key].level,
    summary: results[key].summary,
  }));
}

function buildLifeDimensionHighlights(dims: ChartCorpusSections['lifeDimensions']): ChartCorpusSections['lifeDimensionHighlights'] {
  const strongDims = dims.filter((d) => d.level === 'strong');
  const cautionDims = dims.filter((d) => d.level === 'caution');
  const strength = strongDims.length
    ? `你的${strongDims.map((d) => d.label).join('、')}底子较顺，${strongDims[0].key === 'career' ? '适合主动接有挑战的任务' : strongDims[0].key === 'wealth' ? '可以把储蓄和长期规划先做扎实' : strongDims[0].key === 'wisdom' ? '多给创作和输出留整块时间' : '顺着这份长处多投入一些精力'}，别把好状态耗在琐事上。`
    : cautionDims.length
      ? `五维里没有特别突出的强项，${cautionDims.slice(0, 2).map((d) => d.label).join('、')}要多留一分心，先把作息和手头的基本盘稳住。`
      : '五项都偏平稳没有特别突出的单项，不用急着补短，先把作息和手头的基本盘稳住就是加分。';
  const caution = cautionDims.length
    ? `${cautionDims.map((d) => d.label).join('、')}方面多留心：${cautionDims.map((d) => d.key === 'career' ? '接活前把权责和工期写清楚' : d.key === 'wealth' ? '每月先存后花、借钱立字据' : d.key === 'health' ? '固定睡觉时间别攒疲劳' : d.key === 'love' ? '有分歧先说事实再说感受' : '想法先落纸面再打磨').slice(0, 2).join('；')}，日常照着做会轻松不少。`
    : '五项里没有明显吃力项，保持现有节奏即可，遇到大变动提前留一点余量就好。';
  return { strength, caution };
}

// ---------------------------------------------------------------------------
// 十神五域
// ---------------------------------------------------------------------------

const DOMAIN_COPY: Record<
  TenGodDomainKey,
  Record<'high' | 'mid' | 'low', { description: string; positive: string; negative: string }>
> = {
  self: {
    high: {
      description: '自我与社交这一域占比偏高，说明你主见强、重同辈义气，遇事习惯先靠自己。',
      positive: '独立有担当，关键时刻敢自己拿主意',
      negative: '偶尔太坚持己见，需要学着把面子放软',
    },
    mid: {
      description: '自我与社交这一域占比适中，你既能自己拿主意，也愿意参考身边人的意见。',
      positive: '有边界感也能合群，合作分寸拿得稳',
      negative: '压力大时偶尔闷着头扛，不太开口求助',
    },
    low: {
      description: '自我与社交这一域占比偏低，你在人群里偏随和，更容易照顾别人的节奏。',
      positive: '好沟通肯配合，在团队里容易聚人气',
      negative: '怕拒绝别人容易委屈自己，要多说想法',
    },
  },
  expression: {
    high: {
      description: '表达与创造这一域占比偏高，你点子多、表达欲强，乐意靠作品和说法证明自己。',
      positive: '思路活点子多，输出和创意推进很快',
      negative: '说话太直时容易呛人，别急着反驳',
    },
    mid: {
      description: '表达与创造这一域占比适中，你有输出想法的能力，也会看场合决定说多少。',
      positive: '能把想法讲明白，专业输出有分寸',
      negative: '忙起来只做事不吭声，成果容易被忽略',
    },
    low: {
      description: '表达与创造这一域占比偏低，你更习惯多听少讲，把功夫下在观察和执行上。',
      positive: '踏实肯干不抢话，交付的东西靠得住',
      negative: '好想法常憋在心里，需要主动展示出来',
    },
  },
  wealth: {
    high: {
      description: '财资与务实这一域占比偏高，你对资源和实际回报敏感，做事看重落地结果。',
      positive: '算账清楚重结果，资源配置很有一手',
      negative: '容易一心扑在进账上，忽略生活休息',
    },
    mid: {
      description: '财资与务实这一域占比适中，你既算得清现实账，也不会完全被利益牵着走。',
      positive: '花钱有数不冲动，投入前会看回报',
      negative: '面对人情往来时预算容易松动超支',
    },
    low: {
      description: '财资与务实这一域占比偏低，你对数字和现金安排不太上心，更在意事情本身。',
      positive: '不被小利迷眼，做事更看长期价值',
      negative: '记账与合同条款容易嫌烦而漏看细节',
    },
  },
  order: {
    high: {
      description: '规则与担当这一域占比偏高，你对自己要求高，责任心和危机意识都比较强。',
      positive: '抗压守诺敢担责，复杂任务交得出去',
      negative: '容易把弦绷得太紧，容错空间给太少',
    },
    mid: {
      description: '规则与担当这一域占比适中，你尊重规矩但不刻板，能在约束里找到节奏。',
      positive: '守时守约讲章法，团队协作让人放心',
      negative: '遇到临时加活不太会推，容易超负担',
    },
    low: {
      description: '规则与担当这一域占比偏低，你讨厌被刻板流程绑住，偏爱灵活做事的方式。',
      positive: '不拘泥老套路，新情况面前转向很快',
      negative: '临近交期容易赶工，流程细节需多检查',
    },
  },
  resource: {
    high: {
      description: '资源与支持这一域占比偏高，你学习吸收力强，容易得到长辈或前辈的关照提点。',
      positive: '学习扎实悟性好，遇难关容易有助力',
      negative: '想太多做得少，准备太久迟迟不开局',
    },
    mid: {
      description: '资源与支持这一域占比适中，你愿意学习新东西，也知道学了之后要用起来。',
      positive: '吸收快又能落地，请教别人不扭捏',
      negative: '精力分散时学得多，沉下心专攻少',
    },
    low: {
      description: '资源与支持这一域占比偏低，你更信亲身试出来的经验，不太爱照着书本走。',
      positive: '在实战里长本事，摔过跤就记得牢',
      negative: '不爱查资料问前辈，偶尔重复踩旧坑',
    },
  },
};

function buildTenGodDomains(ctx: CorpusContext): ChartCorpusSections['tenGodDomains'] {
  return (Object.keys(DOMAIN_META) as TenGodDomainKey[]).map((key) => {
    const value = Math.max(0, Math.min(100, Math.round(ctx.domainPercents[key])));
    // 五域满值非均匀分布：>=26 记偏强，>=14 记中等，其余偏弱（同步在测试中校验不同档有差异）
    const bucket = value >= 26 ? 'high' : value >= 14 ? 'mid' : 'low';
    const meta = DOMAIN_META[key];
    const copy = DOMAIN_COPY[key][bucket];
    return {
      key,
      label: meta.label,
      technicalLabel: meta.technicalLabel,
      value,
      description: copy.description,
      positive: copy.positive,
      negative: copy.negative,
    };
  });
}

// ---------------------------------------------------------------------------
// 平衡洞察
// ---------------------------------------------------------------------------

function buildBalanceInsight(ctx: CorpusContext): ChartCorpusSections['balanceInsight'] {
  const monthBranchElement = ctx.basis.pillars[1].branchElement;
  const maxElement = (Object.keys(ELEMENT_ZH) as ElementKey[]).sort((a, b) => ctx.elementPercents[b] - ctx.elementPercents[a])[0];
  const value = ELEMENT_ZH[maxElement];
  const mainG = ctx.monthMainTenGod;
  const styleMap: Record<TenGodName, string> = {
    比肩: '做事重自主与并肩推进，不爱别人替你安排太细',
    劫财: '做事讲行动力与同路人，遇到机会愿意先冲一把',
    食神: '做事讲究从容有条理，习惯把体验做舒服再交出去',
    伤官: '做事点子多、不爱守旧，遇到卡点总想换个新法子',
    正财: '做事重步骤与实账，习惯把投入产出先算明白',
    偏财: '做事灵活重资源，擅长在变化里抓现成机会',
    正官: '做事讲规矩与责任，答应的时间节点会尽力守住',
    七杀: '做事带紧迫感，目标一明确就习惯快节奏往前推',
    正印: '做事重准备与依据，习惯先把资料背景吃透',
    偏印: '做事爱走独门思路，习惯先自己悟出一套方法',
  };
  const relationText =
    monthBranchElement === ctx.dayElement
      ? '和日主同气相扶'
      : GENERATES[monthBranchElement] === ctx.dayElement
        ? '月令五行生日主'
        : CONTROLS[monthBranchElement] === ctx.dayElement
          ? '月令五行对日主有约束'
          : GENERATES[ctx.dayElement] === monthBranchElement
            ? '日主之气往月令生泄'
            : '日主对月令有掌控欲';
  return {
    title: `全局偏${value}与月令底色`,
    value,
    tooltip: `全局以${value}气最显眼，生于${ctx.basis.pillars[1].branch}月，月令主气为${mainG}，${relationText}。落到做事风格上，你${styleMap[mainG]}，任务越多越要留出自己的节奏。`,
  };
}

// ---------------------------------------------------------------------------
// 格局亮点（只用真实盘面特征，特殊从格化气格不当噱头）
// ---------------------------------------------------------------------------

function buildPatternHighlights(ctx: CorpusContext): ChartCorpusSections['patternHighlights'] {
  const items: Array<{ label: string; tooltip: string }> = [];
  const stems = ctx.stemTenGods;
  const name = ctx.basis.analysis.structure.name;
  const hasSha = stems.includes('七杀');
  const hasGuan = stems.includes('正官');
  const hasYin = stems.includes('正印') || stems.includes('偏印');
  const hasShangGuan = stems.includes('伤官');
  const hasShiShen = stems.includes('食神');
  const hasCai = stems.includes('正财') || stems.includes('偏财');

  // 1. 判定层给出的常规组合格局优先（如食神生财、官印相生、杀印相生等）
  const regularCombos: Array<{ match: string; label: string; tooltip: string }> = [
    { match: '食神生财', label: '食神生财', tooltip: '食伤与财星接续相生，点子、手艺与表达更容易换成实际进账。' },
    { match: '伤官生财', label: '伤官生财', tooltip: '伤官透出接财星，脑子活、敢出新，靠新做法打开进账路子。' },
    { match: '官印相生', label: '官印相生', tooltip: '官星与印星在天干或月令接续相生，责任压力容易转成资历与认可。' },
    { match: '杀印相生', label: '杀印相生', tooltip: '七杀与印星同局相生，外部压力能被你消化成学习和判断的养分。' },
    { match: '食神制杀', label: '食神制杀', tooltip: '食神透出制住七杀，面对硬要求时你更容易用办法和专业消化压力。' },
    { match: '伤官佩印', label: '伤官佩印', tooltip: '伤官的锐气有印星收住，表达有锋芒却不至于脱缰，利输出深度观点。' },
    { match: '伤官配印', label: '伤官配印', tooltip: '伤官的锐气有印星收住，表达有锋芒却不至于脱缰，利输出深度观点。' },
    { match: '财官相生', label: '财官相生', tooltip: '财星生官星、落点清楚，务实进账与职位责任容易互相带动。' },
  ];
  for (const combo of regularCombos) {
    if (name.includes(combo.match) && items.length < 4) items.push({ label: combo.label, tooltip: combo.tooltip });
  }

  // 2. 天干十神真实组合（避免重复已加的组合）
  if (hasSha && hasYin && items.length < 4) {
    items.push({ label: '杀印相扶', tooltip: '天干七杀与印星同透，压力和责任能借学习或前辈点拨转成助力。' });
  }
  if (hasShangGuan && hasGuan && items.length < 4) {
    items.push({ label: '伤官见官', tooltip: '天干伤官与正官同透，你敢于指出规则漏洞，提意见时记得带替代方案。' });
  } else if (hasShiShen && hasCai && items.length < 4) {
    items.push({ label: '食神生财', tooltip: '天干食神与财星同透，温和的表达与手艺容易带来踏实的收入。' });
  }

  // 3. 常规格局名（严格排除从格、化气格）
  const regularName = regularPatternShortName(name);
  if (regularName && !regularName.includes('无') && items.length < 4) {
    const short = regularName.replace(/格$/, '');
    const label = regularName.length >= 4 ? regularName : `${regularName}特征`;
      if (!items.some((i) => i.label === short || i.label === label)) {
      items.push({ label, tooltip: `月令或透干以${short}为主导，这一格代表你做事时最稳定的惯性倾向。` });
    }
  }

  // 4. 原局真实三合、六合、六冲
  for (const r of mergeRelations(natalRelations(ctx))) {
    if (items.length >= 4) break;
    if (r.type === '三合') {
      items.push({ label: '地支三合', tooltip: `${r.text}，${r.branches.join('、')}三支成局，同类力量在盘里聚得更集中。` });
    } else if (r.type === '六合') {
      items.push({ label: '地支六合', tooltip: `${r.text}，相合的地支彼此有牵绊，对应的人际关系也更紧密。` });
    }
  }

  // 5. 用神无关的偏性补充：天干透出主星 / 月令主气
  if (items.length < 2) {
    items.push({ label: `${ctx.monthMainTenGod}当令`, tooltip: `月支本气为${ctx.monthMainTenGod}当令司权，你下意识的做事方式带有明显的${ctx.monthMainTenGod}底色。` });
  }
  const topStemGod = stems[0] || ctx.monthMainTenGod;
  if (items.length < 2 && !items.some((i) => i.label === `${topStemGod}透干`)) {
    items.push({ label: `${topStemGod}透干`, tooltip: `${topStemGod}在天干明透，${TEN_GOD_TRAIT[topStemGod]}的倾向别人一眼就能感受到。` });
  }
  // 兜底补足 2 项
  const fallbackPool = [
    { label: '月令提纲', tooltip: `生于${ctx.basis.pillars[1].branch}月，月令占据全局旺气，日常习惯深受这一季节底色影响。` },
    { label: '日主坐根', tooltip: `日干坐于${ctx.basis.pillars[2].branch}支之上，内在性格有根可依，遇事有自己的定盘星。` },
  ];
  for (const fb of fallbackPool) {
    if (items.length >= 2) break;
    if (!items.some((i) => i.label === fb.label)) items.push(fb);
  }
  return items.slice(0, 4);
}

// ---------------------------------------------------------------------------
// 神煞温和卡（覆盖 11 神煞 + 旬空；孤辰寡宿合并；不含劫煞、灾煞）
// ---------------------------------------------------------------------------

const POSITION_ZH: Record<'年' | '月' | '日' | '时', string> = {
  年: '年支',
  月: '月支',
  日: '日支',
  时: '时支',
};

/** 落点字符串（如「年支、时支」，「年、月、日、时支」紧凑写法避免超字数） */
function formatBranchPositions(positions: ReadonlyArray<string>): string {
  const unique = (['年', '月', '日', '时'] as const).filter((p) => positions.includes(p));
  if (unique.length === 0) return '日支';
  if (unique.length >= 3) return `${unique.join('、')}支`;
  return unique.map((p) => POSITION_ZH[p]).join('、');
}

type ShenShaCopy = {
  title: string;
  lead: string;
  rule: string;
  action: string;
};

const SHEN_SHA_COPY: Record<string, ShenShaCopy> = {
  天乙贵人: {
    title: '遇事易得搭把手',
    lead: '遇到困难容易碰到肯搭把手的人，平时待人厚道，关键处有人愿意帮你',
    rule: '按日干贵地支传统查法排入天乙贵人',
    action: '别人伸手时大方说声谢谢',
  },
  文昌: {
    title: '吃文字与逻辑饭',
    lead: '对文字和条理比较敏感，写方案做总结容易上手，学新东西也快',
    rule: '按日干文昌位查地支的传统口径推得',
    action: '好想法随手记成笔记',
  },
  禄神: {
    title: '有一口自己挣的饭',
    lead: '靠双手和专业立身的能力稳，越自食其力越有底气，不怕从头做起',
    rule: '按日干禄位查地支的传统口诀排入',
    action: '把手头核心手艺再磨深一层',
  },
  桃花: {
    title: '容易让人有好感',
    lead: '在人群里自带亲和力，审美和待人接物容易被注意，人缘来得自然',
    rule: '按年支日支三合沐浴位推入桃花',
    action: '社交热情里也留一点界限',
  },
  驿马: {
    title: '闲不住爱走动',
    lead: '适应新环境快，出差或接触外面新鲜事物时，反而更容易打开思路',
    rule: '按年支日支三合对冲位推入驿马',
    action: '变动前把行程和预算排细',
  },
  华盖: {
    title: '独享安静小宇宙',
    lead: '对艺术或冷门学问有感觉，享受一个人琢磨，不怕和别人不一样',
    rule: '按年支日支三合库位推入华盖星',
    action: '给爱好留一块固定的角落',
  },
  将星: {
    title: '压得住场的核心感',
    lead: '在团队里容易成为拿主意的人，遇到场面不慌，别人愿意听你调度',
    rule: '按年支日支三合帝旺位推入将星',
    action: '拍板前先问一句同伴意见',
  },
  魁罡: {
    title: '性子直有股硬气',
    lead: '为人干脆果断有胆魄，关键时刻敢拍板，只是说话直容易给人压力',
    rule: '按传统魁罡四日对日柱推入',
    action: '硬话可以裹一层软糖说',
  },
};

const YANG_REN_COPY = {
  strong: {
    title: '行动力强冲劲足',
    lead: '你做事执行力强、敢拍板，只是容易一上头就用力过猛',
    action: '重要决定隔夜再拍板',
  },
  weak: {
    title: '外柔内硬不服输',
    lead: '你平时不抢风头，遇到硬碰硬的事却很顶得住，容易替人出头硬扛',
    action: '扛不住时直接开口找人分担',
  },
  balanced: {
    title: '心里有股不服输劲',
    lead: '你平时看着平稳，真碰到较真的事骨子里有股硬劲，不太肯轻易服输',
    action: '争一口气前先算值不值',
  },
};

function buildGuChenOrGuaSuBody(name: '孤辰' | '寡宿', positionsText: string, yearBranch: string): string {
  const lead = name === '孤辰'
    ? '你独处时反而容易恢复精力，不靠热闹确认状态，朋友贵精不贵多'
    : '你看重关系质量而非陪伴时长，话不多，但愿为认定的人做实在事';
  const rule = name === '孤辰' ? '按三会方顺推一位传统查法得来' : '按三会方逆推一位传统查法得出';
  return `${lead}。依据是${positionsText}见${name}（年支${yearBranch}查），${rule}。`;
}

export function buildShenShaNotes(ctx: CorpusContext): ChartCorpusSections['shenShaNotes'] {
  const analysis = ctx.basis.analysis;
  const out: ChartCorpusSections['shenShaNotes'] = [];
  const level = analysis.strength.level;
  const yearBranch = ctx.basis.pillars[0].branch;
  const guChen = analysis.shenSha.find((s) => s.name === '孤辰');
  const guaSu = analysis.shenSha.find((s) => s.name === '寡宿');

  // 孤辰寡宿同盘合并为一张卡（name 用孤辰，originalLabel 并列原名方便对照）
  if (guChen && guaSu) {
    const posText = formatBranchPositions([...guChen.positions, ...guaSu.positions]);
    out.push({
      name: '孤辰',
      originalLabel: '孤辰、寡宿',
      title: '需要自己的空间',
      body: `你享受自己待着，关系里更看重质量而非热闹，认定的人放在心里。依据是${posText}同见孤辰寡宿，按三会方传统查法合并推入。`,
      action: '直接说出你的独处与陪伴需求',
    });
  }

  for (const item of analysis.shenSha) {
    const name = item.name as BaziShenSha['name'];
    if ((name as string) === '劫煞' || (name as string) === '灾煞') continue;
    if ((name === '孤辰' || name === '寡宿') && guChen && guaSu) continue;

    if (name === '羊刃') {
      const bucket: 'strong' | 'weak' | 'balanced' = STRONG_LEVELS.has(level) ? 'strong' : WEAK_LEVELS.has(level) ? 'weak' : 'balanced';
      const copy = YANG_REN_COPY[bucket];
      const posText = formatBranchPositions(item.positions);
      const branchList = item.branches.join('、') || ctx.basis.pillars[3].branch;
      const strengthWord = bucket === 'strong' ? '身旺' : bucket === 'weak' ? '偏弱' : '中和';
      out.push({
        name,
        originalLabel: name,
        title: copy.title,
        body: `${copy.lead}。依据是${ctx.dayStem}日主${strengthWord}、${posText}见${branchList}，按日干旺位传统查法带羊刃。`,
        action: copy.action,
      });
      continue;
    }

    if (name === '孤辰' || name === '寡宿') {
      out.push({
        name,
        originalLabel: name,
        title: name === '孤辰' ? '享受自己的空间' : '安静相处也舒服',
        body: buildGuChenOrGuaSuBody(name, formatBranchPositions(item.positions), yearBranch),
        action: name === '孤辰' ? '想独处时直接告诉家人朋友' : '心里惦记就发条消息说一声',
      });
      continue;
    }

    const copy = SHEN_SHA_COPY[name];
    if (!copy) continue;
    const where = name === '魁罡' ? '日柱' : `落在${formatBranchPositions(item.positions)}`;
    const body = `${copy.lead}。依据是${where}，${copy.rule}。`;
    out.push({ name, originalLabel: name, title: copy.title, body, action: copy.action });
  }

  // 旬空：判定层给出 voidBranches 两个地支，查年/月/日/时四支落点
  const voidHits = (['年', '月', '日', '时'] as const).filter((_, index) => {
    const branch = ctx.basis.pillars[index].branch;
    return analysis.voidBranches.includes(branch);
  });
  if (voidHits.length > 0) {
    const posText = formatBranchPositions(voidHits);
    const xunText = `${ctx.basis.pillars[2].name}旬`;
    out.push({
      name: '旬空',
      originalLabel: '旬空',
      title: '落地了才算数',
      body: `有些计划容易停在想法层面，真正落到纸面和结果上才算数。依据是${posText}逢旬空，按${xunText}空两支传统算法推得。`,
      action: '把承诺写成带日期的清单',
    });
  }

  // 字数安全兜底：任何意外超 70 字的卡片裁掉冗余修饰词，保证 40–70 区间（正常分支均已在 40–66 内）
  return out.map((note) => {
    if ([...note.body].length <= 70 && ![...note.body].includes('。。') && [...note.body].length >= 40) return note;
    const cleaned = note.body.replace(/。。+/g, '。');
    if ([...cleaned].length >= 40 && [...cleaned].length <= 70) return { ...note, body: cleaned };
    return {
      ...note,
      body: `你在这项特质上倾向比较鲜明，按盘面真实位置排列，日常留意节奏即可。依据是${note.originalLabel}的传统查法对应落点推得。`,
    };
  });
}

// ---------------------------------------------------------------------------
// 主入口
// ---------------------------------------------------------------------------

export function composeChartSections(ctx: CorpusContext): ChartCorpusSections {
  const lifeDimensions = buildLifeDimensions(ctx);
  return {
    coreTone: buildCoreTone(ctx),
    pillarTooltips: buildPillarTooltips(ctx),
    lifeDimensions,
    lifeDimensionHighlights: buildLifeDimensionHighlights(lifeDimensions),
    tenGodDomains: buildTenGodDomains(ctx),
    balanceInsight: buildBalanceInsight(ctx),
    patternHighlights: buildPatternHighlights(ctx),
    shenShaNotes: buildShenShaNotes(ctx),
  };
}
