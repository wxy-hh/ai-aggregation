/**
 * 首屏本地确定性三分区与基础盘面组装（ADR-0094 第 1、11、14 条；工单 02 不接入线上路由）。
 * 0 AI、0 Token，同一组输入与分类确定性产出完全一致的结果。
 */
import { formatClockPointHM } from './clock-adapter';
import { PALACE_DIRECTION, PALACE_NAME } from './zhuanpan';
import { describeQimenPattern } from './dictionaries';
import type { JuMethod } from './ju';
import { computeQimenStance, isSupportivePattern } from './stance';
import {
  CATEGORY_LABEL,
  CATEGORY_YONG_SHEN_LABEL,
  computeZhuKeRelation,
  findYongShenPalace,
  type QimenQuestionCategory,
  type QimenStance,
} from './yongshen';
import { computeQimenCoreChart, type QimenCoreChart, type QimenCorePalace } from './zhuanpan';

import type { QimenAnalysisBaseResult, QimenBoardCell } from '../qimen-types';

export type QimenLocalBoardCell = QimenBoardCell & {
  palace: string;
  luoshu: number;
  direction: string;
  god: string;
  star: string;
  door: string;
  heavenStem: string;
  earthStem: string;
  isValueSymbol: boolean;
  isValueDoor: boolean;
  isVoid: boolean;
  isHorse: boolean;
  wuxing: string;
  pattern: string;
  jiGanStem: string | null;
  earthGod: string;
  hiddenStem: string;
  isDayVoid: boolean;
  isGrave: boolean;
  isPunishment: boolean;
  isDoorPressure: boolean;
  tenStemPattern: QimenCorePalace['tenStemPattern'];
  jiTenStemPattern: QimenCorePalace['jiTenStemPattern'];
  patterns: string[];
};

export type QimenLocalBaseResult = QimenAnalysisBaseResult & {
  schemaVersion: 2;
  juMethod: JuMethod;
  chartTitle: string;
  chartMeta: {
    dun: string;
    ju: string;
    horsePosition: string;
    valueSymbol: string;
    valueDoor: string;
    xunshou: string;
    riGan: string;
    shiGan: string;
    trueSolarTime?: string;
    timeCorrectionSummary?: string;
  };
  board: QimenLocalBoardCell[];
  timeKongWang: string;
  dayKongWang: string;
  stance: QimenStance;
  disclaimer: string;
};

export type QimenLocalReportInput = {
  datetime: string;
  longitude: number;
  timezone?: string | null;
  isStandardTime?: boolean;
  juMethod?: JuMethod;
  category: QimenQuestionCategory;
  outputLength?: 'brief' | 'detailed';
};

export type QimenLocalReport = {
  baseResult: QimenLocalBaseResult;
  stance: QimenStance;
  strategyOverview: {
    overallAssessment: string;
    riskAlerts: string[];
    actionSuggestions: string[];
  };
  timingWindows: Array<{ period: string; guidance: string }>;
  chartSummary: string;
};

export const JU_METHOD_LABEL: Readonly<Record<JuMethod, string>> = {
  chaibu: '拆补法',
  zhirun: '置闰法',
  maoshan: '茅山法',
};

const JU_METHOD_DESC: Readonly<Record<JuMethod, string>> = {
  chaibu: '拆补法按交节时刻切节气、按日柱符头定三元',
  zhirun: '置闰法按连续十五日符头周期推排（含超神接气与闰奇）',
  maoshan: '茅山法按距交节精确时差每六十时辰分一元',
};

const BRANCH_TIME_HINT: Readonly<Record<string, string>> = {
  子: '子时（23:00–01:00）或子日',
  丑: '丑时（01:00–03:00）或丑日',
  寅: '寅时（03:00–05:00）或寅日',
  卯: '卯时（05:00–07:00）或卯日',
  辰: '辰时（07:00–09:00）或辰日',
  巳: '巳时（09:00–11:00）或巳日',
  午: '午时（11:00–13:00）或午日',
  未: '未时（13:00–15:00）或未日',
  申: '申时（15:00–17:00）或申日',
  酉: '酉时（17:00–19:00）或酉日',
  戌: '戌时（19:00–21:00）或戌日',
  亥: '亥时（21:00–23:00）或亥日',
};

const PALACE_MAIN_BRANCH: Readonly<Record<number, string>> = {
  1: '子', 2: '未', 3: '卯', 4: '辰', 5: '', 6: '戌', 7: '酉', 8: '丑', 9: '午',
};

const OPPO_BRANCH: Readonly<Record<string, string>> = {
  子: '午', 丑: '未', 寅: '申', 卯: '酉', 辰: '戌', 巳: '亥',
  午: '子', 未: '丑', 申: '寅', 酉: '卯', 戌: '辰', 亥: '巳',
};

const ZHI_CHONG_KONG: Readonly<Record<string, string>> = {
  子: '午', 午: '子', 丑: '未', 未: '丑', 寅: '申', 申: '寅',
  卯: '酉', 酉: '卯', 辰: '戌', 戌: '辰', 巳: '亥', 亥: '巳',
};

const CATEGORY_FOCUS_HINT: Readonly<Record<QimenQuestionCategory, string>> = {
  career: '岗位职责、汇报关系与推进节奏',
  wealth: '资金安排、投入比例与回款节奏',
  love: '双方真实态度、沟通方式与关系边界',
  health: '作息规律、压力来源与专业检查安排',
  decision: '主动出手与暂缓观望的条件边界',
  study: '复习重点、备考节奏与资料选择',
  other: '事情本身的关键条件与执行顺序',
};

export function buildLocalQimenReport(input: QimenLocalReportInput): QimenLocalReport {
  const juMethod = input.juMethod ?? 'chaibu';
  const outputLength = input.outputLength ?? 'detailed';
  const core = computeQimenCoreChart({
    datetime: input.datetime,
    longitude: input.longitude,
    timezone: input.timezone,
    isStandardTime: input.isStandardTime,
    juMethod,
  });
  const category = input.category;
  const stance = computeQimenStance(core, category);
  const yongShenLuoshu = findYongShenPalace(core, category);
  const ysCell = core.palaces.find((p) => p.luoshu === yongShenLuoshu)!;
  const zhuke = computeZhuKeRelation(core);

  const strategyOverview = buildStrategyOverview(core, category, outputLength, stance, yongShenLuoshu);
  const timingWindows = buildTimingWindows(core, category, outputLength);
  const chartSummary = buildChartSummary(core, category, juMethod, stance, yongShenLuoshu, zhuke.summary);

  const yinYangText = core.ju.dun === 'yang' ? '阳遁' : '阴遁';
  const dun = `${yinYangText}`;
  const ju = `${core.ju.juNumber}局`;
  const horsePalaceName = core.horseBranch ? PALACE_NAME[BRANCH_TO_PALACE_SAFE(core.horseBranch)] : '';
  // 修正后时间与标题 trueSolarTime 同源（core.clock.trueSolar），避免 birth-time 四舍五入分钟与截断秒产生 1 分钟偏差
  const ts = core.clock.trueSolar;
  const trueSolarCn = `${ts.year}年${ts.month}月${ts.day}日 ${String(ts.hour).padStart(2, '0')}:${String(ts.minute).padStart(2, '0')}`;
  // 保留夏令时说明段（若有），替换掉 core.clock.summary 中口径不同的「修正后时间」段
  const dstPart = core.clock.summary
    .split('；')
    .filter((part) => part.startsWith('已按夏令时扣减') || part.startsWith('已关闭夏令时扣减'));
  const timeCorrectionSummary = [
    `北京标准时 ${formatClockPointHM(core.clock.beijing)}`,
    ...dstPart,
    `修正后时间 ${trueSolarCn}`,
    '子初 23:00 换日',
  ].join('；');

  const baseResult: QimenLocalBaseResult = {
    schemaVersion: 2,
    juMethod,
    chartTitle: `${core.ju.solarTerm} ${core.ju.yuan} ${yinYangText}${core.ju.juNumber}局`,
    chartMeta: {
      dun,
      ju,
      horsePosition: `马星在${core.horseBranch}${horsePalaceName ? `（${horsePalaceName}）` : ''}`,
      valueSymbol: core.zhiFuStar === '天禽' ? `天禽（寄天芮）` : core.zhiFuStar,
      valueDoor: core.zhiShiDoor,
      xunshou: core.xunShou,
      riGan: core.pillars.day[0]!,
      shiGan: core.pillars.hour[0]!,
      trueSolarTime: formatClockPointHM(core.clock.trueSolar),
      timeCorrectionSummary,
    },
    board: core.palaces.map((cell) => ({
      palace: cell.name,
      luoshu: cell.luoshu,
      direction: cell.direction,
      god: cell.god,
      star: cell.star,
      door: cell.luoshu === 5 ? '寄坤二宫' : cell.door,
      heavenStem: cell.heavenStem,
      earthStem: cell.earthStem,
      isValueSymbol: cell.isValueSymbol,
      isValueDoor: cell.isValueDoor,
      isVoid: cell.isVoid,
      isHorse: cell.isHorse,
      wuxing: cell.wuxing,
      pattern: cell.tenStemPattern?.name ?? '',
      jiGanStem: cell.jiGanStem,
      earthGod: cell.earthGod,
      hiddenStem: cell.hiddenStem,
      isDayVoid: cell.isDayVoid,
      isGrave: cell.isGrave,
      isPunishment: cell.isPunishment,
      isDoorPressure: cell.isDoorPressure,
      tenStemPattern: cell.tenStemPattern,
      jiTenStemPattern: cell.jiTenStemPattern,
      patterns: cell.patterns,
    })),
    timeKongWang: core.timeKongWang,
    dayKongWang: core.dayKongWang,
    stance,
    disclaimer:
      '本盘由本地算法按定局双时钟规则精确排定，首屏内容由断语库确定性生成（未调用大模型），按盘面要素综合定调，仅供传统民俗文化与决策参考，不构成投资、医疗或法律承诺。',
  };

  const safeStance = sanitizeStanceReasonsOrder(stance);
  return { baseResult: { ...baseResult, stance: safeStance }, stance: safeStance, strategyOverview, timingWindows, chartSummary };
}

function BRANCH_TO_PALACE_SAFE(branch: string): number {
  const m: Record<string, number> = {
    子: 1, 丑: 8, 寅: 8, 卯: 3, 辰: 4, 巳: 4, 午: 9, 未: 2, 申: 2, 酉: 7, 戌: 6, 亥: 6,
  };
  return m[branch] ?? 2;
}

const PALACE_BRANCHES_LIST: Readonly<Record<number, readonly string[]>> = {
  1: ['子'], 2: ['未', '申'], 3: ['卯'], 4: ['辰', '巳'], 5: [], 6: ['戌', '亥'], 7: ['酉'], 8: ['丑', '寅'], 9: ['午'],
};

function tianRuiRiskText(core: QimenCoreChart, ysLuoshu: number): string {
  const tianRuiCell = core.palaces.find((p) => p.luoshu !== 5 && p.star === '天芮');
  if (!tianRuiCell || ysLuoshu === tianRuiCell.luoshu) {
    return '本问主用神为天芮星，压力或隐患主要来自事情本身，建议把最担心的环节单独列出逐项排查。';
  }
  return `九星中天芮落${tianRuiCell.name}（${tianRuiCell.direction}），该宫及对冲方向易藏阻力与隐患，相关条件与信息多核实一层。`;
}

function buildStrategyOverview(
  core: QimenCoreChart,
  category: QimenQuestionCategory,
  outputLength: 'brief' | 'detailed',
  stance: QimenStance,
  ysLuoshu: number
) {
  const ys = core.palaces.find((p) => p.luoshu === ysLuoshu)!;
  const zhuke = computeZhuKeRelation(core);
  const catLabel = CATEGORY_LABEL[category];
  const yongShort = CATEGORY_YONG_SHEN_LABEL[category].split('（')[0];
  const keYingBrief = ys.tenStemPattern
    ? `「${ys.tenStemPattern.name}」提示：${ys.tenStemPattern.text}`
    : '宫内以门星组合为主判断依据。';
  const stancePrefix = stance.level === 'neutral' ? '整体利弊交织、宜稳中求进' : `整体呈「${stance.label}」态势`;

  const overallAssessmentRaw =
    `本局采用${JU_METHOD_LABEL[core.ju.method]}起${core.ju.dun === 'yang' ? '阳' : '阴'}遁${core.ju.juNumber}局，问${catLabel}以${yongShort}为用神，落${ys.direction}${ys.name}。` +
    `${stancePrefix}：${stance.reasons[0]}。${zhuke.summary}，需重点权衡${CATEGORY_FOCUS_HINT[category]}。${keYingBrief}`;
  const overallAssessment = overallAssessmentRaw.length > 200
    ? `本局起${core.ju.dun === 'yang' ? '阳' : '阴'}遁${core.ju.juNumber}局（${JU_METHOD_LABEL[core.ju.method]}），问${catLabel}主用神落${ys.direction}${ys.name}。${stancePrefix}：${stance.reasons[0]}。${zhuke.summary}。`
    : overallAssessmentRaw;

  // 风险池（只挑盘面真实信号 + 补足审慎项，避免同一池内重复）
  const riskPool: string[] = [];
  if (ys.isVoid) riskPool.push(`主用神宫${ys.name}逢时空（旬空 ${core.timeKongWang}），事情当前容易停留在口头或预期阶段，未填实前不宜当作已落地结果。`);
  if (ys.isDayVoid) riskPool.push(`主用神宫同时带日空（${core.dayKongWang}），求测人对条件把握尚不充分，先核实自身真实筹码再对外承诺。`);
  if (ys.isGrave) riskPool.push(`主用神宫天盘${ys.heavenStem}落入十二长生墓位，有利条件施展不开，硬推容易事倍功半，需等待冲开或透出时机。`);
  if (ys.isPunishment) riskPool.push(`主用神宫见六仪击刑，执行环节易生摩擦与损耗，涉及手续细节、执行流程和人际边界要格外细致，避免带情绪处理。`);
  if (ys.isDoorPressure) riskPool.push(`主用神宫${ys.door}遇门迫（门克宫），主观意愿与环境条件相顶撞，顺势调整切入方式比强推更省力。`);
  if (core.isWuBuYuShi) riskPool.push('本局逢五不遇时（时干正克日干），当前时点出手容易逆势受阻，重要启动动作宜另择时机。');
  if (core.isStarFuyin || core.isDoorFuyin) riskPool.push('局带伏吟之象，事情容易原地踏步或反复回到老问题，别指望一次谈判就彻底解决，宜分段推进。');
  if (core.isStarFanyin || core.isDoorFanyin) riskPool.push('局带反吟之象，外部形势或对方态度易反复变动，方案要留调整弹性，不宜把筹码一次押满。');
  if (ys.patterns.includes('三奇受制') && !riskPool.some((r) => r.includes('三奇受制'))) {
    riskPool.push('主用神宫三奇受制（奇干受地盘克星压制），贵人或方案助力打折扣，先协调关键条件，确认到位后再往下推进。');
  }
  const extraRisks: string[] = [
    core.timeKongWang === core.dayKongWang
      ? `全局时空与日空同在${core.timeKongWang}，相关方位对应的事项容易有虚头或变数，重要消息要核实来源与落实情况。`
      : `全局时空在${core.timeKongWang}、日空在${core.dayKongWang}，这两个方位对应的事项容易有虚头或变数，重要消息要核实来源与落实情况。`,
    zhuke.relation === '客克主'
      ? `时干客宫对日干主宫形成克制，外部条件或对方节奏对你有压力，不要一味迁就退让，守住自己的底线。`
      : zhuke.relation === '主生客'
        ? '日干主宫生时干客宫，事情推进需要你先付出心力与投入，注意控制消耗上限，别让自己被拖得精疲力尽。'
        : `值使门为${core.zhiShiDoor}落${PALACE_NAME[core.zhiShiPalace]}，事情推进的节奏受执行环节约束，每一步都要有人具体落实而非泛泛说说。`,
    '三档定调只反映当前盘局的结构倾向，具体结果仍取决于现实中的沟通、条件落实与第三方配合，做重要决定前建议结合实际信息独立判断。',
    tianRuiRiskText(core, ys.luoshu),
    `地八神与暗干提示隐性变量（如${ys.name}暗干${ys.hiddenStem}、地八神${ys.earthGod}），桌面下的真实条件往往需要单独核实。`,
  ];
  for (const r of extraRisks) {
    if (riskPool.length >= 5) break;
    if (!riskPool.includes(r)) riskPool.push(r);
  }

  // 行动建议池（紧扣用神宫/主客/运筹格，只把正向助力格当顺势力量）
  const actionPool: string[] = [];
  const ycGood = ys.patterns.find((n) => isSupportivePattern(n));
  if (ycGood) {
    actionPool.push(`主用神宫得「${ycGood}」加持，可顺势借助这股力量：${shortPatternAdvice(ycGood)}`);
  }
  if (ys.isVoid) {
    const fillBranch = (PALACE_BRANCHES_LIST[ys.luoshu] ?? []).find((b) => core.timeKongWang.includes(b)) ?? core.timeKongWang[0]!;
    actionPool.push(`针对用神宫旬空，先定「填实」动作：在${timingLabelForBranch(fillBranch)}前，${CATEGORY_FILL_ACTION[category]}，用实际结果代替口头预期。`);
  }
  const zkHintMap: Record<QimenQuestionCategory, { a: string; b: string; d: string; c: string }> = {
    career: {
      a: '主客关系相对顺畅，适合主动约谈关键人，先对齐核心诉求，再谈分工与推进节点。',
      b: '你方主动可控度较高，可以主导定节奏，但也给协作方留出合理空间，避免逼得过紧。',
      d: '事情推进需要你先付出心力与资源，先谈好对方的配合责任，再决定加大投入的力度。',
      c: '外部条件或对方态度对你形成压力，不宜一上来全面摊牌，先守住底线、从小事建立互信。',
    },
    wealth: {
      a: '主客相对和谐，适合核对收支与收益预期，先明确投入上限和回款节点再出手。',
      b: '你方在资金安排上较主动，分批投入、留足备用金，别把流动性一次压满。',
      d: '需要你先垫入成本或精力的事，先核清回款周期与保障条件，别独自承担全部前期投入。',
      c: '外部资金条件对你形成压力，涉及借钱、垫资或大额支出的部分要格外慎重。',
    },
    love: {
      a: '主客气场较和，适合创造轻松自然的相处机会，把真实感受坦诚说出来。',
      b: '你方在关系中比较主动，适度表达关心即可，也留意对方是否需要一些空间。',
      d: '这段关系更需要你多付出心力经营，注意适度，别因单方面迁就而委屈自己。',
      c: '对方或外部因素给你压力，沟通时少争对错、多听感受，避免在情绪上来时讨论重大话题。',
    },
    health: {
      a: '主客状态较平稳，适合规律作息与日常调养，把有利的生活习惯坚持下去。',
      b: '主动调整的意愿较强，可选择适合自己的运动或饮食改善，循序渐进即可。',
      d: '近期容易为事情操心耗神，注意劳逸结合，别因过度投入拖垮作息。',
      c: '外部压力消耗身心明显（客克主），先把睡眠和压力源理顺，身体不适及时就医检查。',
    },
    decision: {
      a: '主客关系顺畅，可以按既定计划推进，但把关键前提条件逐一核实清楚。',
      b: '你方掌握着主要主动权，可以分步骤拍板，先落第一批动作观察反馈。',
      d: '推进需要你先投入资源铺路，先确认对方或环境会给到实质回报再追加筹码。',
      c: '外部阻力对你形成压制，先别急着硬碰，把两条路的最坏结果与退路分别列出来对比。',
    },
    study: {
      a: '主客状态配合，适合按节奏完成复习计划，多做真题检验真实掌握程度。',
      b: '主动学习劲头足，可以挑战薄弱环节，但注意劳逸结合，保持长期稳定输出。',
      d: '学习上需要自己多花功夫打底，先抓基础题型巩固，别一味追求难题偏题。',
      c: '外部干扰或畏难情绪压制了状态（客克主），先缩小单次任务量，用短时专注带动节奏。',
    },
    other: {
      a: '主客关系顺畅，适合把各方想法对齐后顺势推进，减少来回试探。',
      b: '你方较为主动，可以先把第一步落实，再根据实际情况调整后续动作。',
      d: '事情进展取决于你先迈出的那一步，先备好必要条件再主动推进。',
      c: '外部条件给你形成阻力，先弄清楚卡在哪一方、什么原因，解决核心阻力再往下走。',
    },
  };
  const mapItem = zkHintMap[category];
  const zkText = zhuke.relation === '客生主' || zhuke.relation === '主客比和'
    ? mapItem.a
    : zhuke.relation === '主克客'
      ? mapItem.b
      : zhuke.relation === '主生客'
        ? mapItem.d
        : mapItem.c;
  actionPool.push(zkText);
  actionPool.push(
    category === 'health'
      ? `用神方位参考：${ys.direction}（${ys.name}）可作为散步、休养或就医检查路线的顺路参考；日常作息建议保持稳定时段。`
      : `用神方位参考：${ys.direction}（${ys.name}）可作为约见、办公或重点沟通的方向参考；重要商谈优先选择双方状态平稳的上午时段。`
  );
  actionPool.push(
    `节奏建议：${stance.label === '偏顺' ? '顺势推进但要设验收节点，分阶段确认交付质量，不因开局顺利而省略核查。' : stance.label === '中性' ? '把大目标拆成两三个可独立验证的小步骤，先跑通第一环再放大投入。' : '以守稳和降风险为先，暂缓不可逆的大额投入，保留随时退出的条款与余地。'}`
  );
  actionPool.push(
    `复盘抓手：围绕${CATEGORY_FOCUS_HINT[category]}，把最担心的一个环节写下来并指定核查人，用具体信息代替直觉担忧。`
  );

  const targetCount = outputLength === 'brief' ? 3 : 5;
  const riskAlerts = pickUnique(riskPool, targetCount);
  const actionSuggestions = pickUnique(actionPool, targetCount);
  return { overallAssessment, riskAlerts, actionSuggestions };
}


const CATEGORY_FILL_ACTION: Readonly<Record<QimenQuestionCategory, string>> = {
  career: '把职责分工、推进计划或关键沟通落实到具体动作',
  wealth: '核实账目、明确预算额度与收付款安排',
  love: '主动发起一次真诚沟通或安排一次见面',
  health: '安排规律作息或做一次针对性的身体检查',
  decision: '落实第一步可执行的小动作并验证反馈',
  study: '完成一套针对性练习或模拟测验检验效果',
  other: '把最需要落实的条件敲定并确认对方收到',
};

const OPPO_PALACE: Readonly<Record<number, number>> = { 1: 9, 9: 1, 2: 8, 8: 2, 3: 7, 7: 3, 4: 6, 6: 4, 5: 5 };

function shortPatternAdvice(name: string): string {
  const full = describeQimenPattern(name);
  return /[。！？]$/.test(full) ? full : `${full}。`;
}

function timingLabelForBranch(branch: string): string {
  return BRANCH_TIME_HINT[branch] ?? '对应地支日';
}

function pickUnique(pool: string[], count: number): string[] {
  const out: string[] = [];
  for (const item of pool) {
    if (out.length >= count) break;
    if (!out.includes(item)) out.push(item);
  }
  return out;
}

function buildTimingWindows(core: QimenCoreChart, category: QimenQuestionCategory, outputLength: 'brief' | 'detailed') {
  const ys = core.palaces.find((p) => p.luoshu === findYongShenPalace(core, category))!;
  const candidates: Array<{ period: string; guidance: string }> = [];
  const push = (period: string, guidance: string) => {
    if (!candidates.some((c) => c.period === period)) candidates.push({ period, guidance });
  };

  // ① 用神宫逢时空优先「出空/冲空」
  if (ys.isVoid) {
    const kw1 = core.timeKongWang[0]!;
    const chong = ZHI_CHONG_KONG[kw1] ?? kw1;
    push(`冲空应期：${timingLabelForBranch(chong)}`, `用神宫逢空，逢${chong}冲空时虚事容易转实。适合安排正式答复、签约或催办进度，提前一天把材料备齐。`);
    push(`填实应期：${timingLabelForBranch(kw1)}`, `用神宫空支 ${kw1} 值日值时容易落实具体结果。把需要拍板的事项集中在此时间窗口推进。`);
  }

  // ② 用神宫地支与对冲支
  const mainBranch = PALACE_MAIN_BRANCH[ys.luoshu]!;
  const oppBranch = OPPO_BRANCH[mainBranch]!;
  push(
    `用神本位应期：${timingLabelForBranch(mainBranch)}`,
    `用神落${ys.name}（${ys.direction}），本宫地支${mainBranch}当值时力量显现。适合推进核心议题、展示成果或与对方正式会面。`
  );
  push(
    `对冲引动窗口：${timingLabelForBranch(oppBranch)}`,
    `对冲宫（${PALACE_NAME[OPPO_PALACE[ys.luoshu]!]}）冲动用神宫，外部消息或环境变化容易在此窗口出现。留意${PALACE_DIRECTION[OPPO_PALACE[ys.luoshu]!]}方向来的信息，及时响应。`
  );

  // ③ 值使门落宫应期（事体发展通道）
  const zsBranch = PALACE_MAIN_BRANCH[core.zhiShiPalace]!;
  push(
    `值使门应期：${timingLabelForBranch(zsBranch)}`,
    `值使${core.zhiShiDoor}落${PALACE_NAME[core.zhiShiPalace]}（宫数 ${core.zhiShiPalace}），若事情拖延可参照 ${core.zhiShiPalace} 天/周或${zsBranch}日时作为下一节点。`
  );

  // ④ 马星动象
  if (core.horseBranch) {
    push(
      `马星动象：${timingLabelForBranch(core.horseBranch)}`,
      `驿马在${core.horseBranch}，主奔波、变动与消息加速。涉及出行、跨部门协调或异地对接的事项适合在此窗口启动。`
    );
  }

  // ⑤ 通用旬空出空兜底（防无马星等极端情况）
  push(
    `旬空出空参考：${timingLabelForBranch(core.timeKongWang[1] ?? '子')}`,
    '把模糊承诺转化为可核查的时间表与负责人，凡未落到书面的口头约定一律视为待定。'
  );

  return candidates.slice(0, outputLength === 'brief' ? 2 : 4);
}

function buildChartSummary(
  core: QimenCoreChart,
  category: QimenQuestionCategory,
  juMethod: JuMethod,
  stance: QimenStance,
  ysLuoshu: number,
  zhukeSummary: string
): string {
  const ys = core.palaces.find((p) => p.luoshu === ysLuoshu)!;
  const yinYang = core.ju.dun === 'yang' ? '阳' : '阴';
  const kyNames = [ys.tenStemPattern?.name, ...ys.patterns].filter(Boolean) as string[];
  const uniqKy = [...new Set(kyNames)].slice(0, 3).join('、');
  const parts = [
    `本局采用${JU_METHOD_LABEL[juMethod]}排盘，起${yinYang}遁${core.ju.juNumber}局（${core.ju.solarTerm}${core.ju.yuan}），值符${core.zhiFuStar}、值使${core.zhiShiDoor}，旬首${core.xunShou}。`,
    `${JU_METHOD_DESC[juMethod]}。`,
    `问事分类为「${CATEGORY_LABEL[category]}」，主用神落${PALACE_NAME[ysLuoshu]}（${ys.door}、${ys.star}、天八神${ys.god}），${zhukeSummary}。`,
    `综合盘局定调为「${stance.label}」，核心依据：${stance.reasons.slice(0, 2).join('；')}。`,
    uniqKy ? `主要格局与克应参考：${uniqKy}。` : '各宫未见特殊强格，以用神门星状态为主断。',
    '首屏为本地断语库确定性合成（未调大模型），如需结合个人谈判细节与备选方案深挖，可点击「结合我的具体问题，让 AI 深度一断」。',
  ];
  let text = parts.join('');
  // 保证严格落在 120–240 字区间（超长时依次去掉非必需补充句，不截断半句）
  const optionalIdx = [1, 5, 4];
  let oi = 0;
  while (text.length > 240 && oi < optionalIdx.length) {
    parts[optionalIdx[oi]!] = '';
    text = parts.join('');
    oi++;
  }
  while (text.length < 120) {
    text += ' 用神宫状态与主客关系需结合实际情况交叉验证。';
  }
  return text;
}

/** 防御性兜底：含「标签为凶/需留意」的克应依据绝不排在偏顺首条；含「吉」标签的克应依据绝不排在偏阻首条 */
function sanitizeStanceReasonsOrder(stance: QimenStance): QimenStance {
  const isNegativeTone = (s: string) => s.includes('格局标签为凶') || s.includes('格局标签为需留意') || s.includes('阻力') || s.includes('受牵扯') || s.includes('拉扯');
  const isPositiveTone = (s: string) => s.includes('格局标签为吉') || s.includes('顺畅') || s.includes('相生');
  const rs = [...stance.reasons];
  const prefer = stance.level === 'favorable'
    ? rs.sort((a, b) => Number(isNegativeTone(a)) - Number(isNegativeTone(b)))
    : stance.level === 'cautious'
      ? rs.sort((a, b) => Number(isPositiveTone(a)) - Number(isPositiveTone(b)))
      : rs;
  const out: [string, string, string] = [prefer[0]!, prefer[1]!, prefer[2]!];
  if (out.some((s) => !s)) return stance;
  return { ...stance, reasons: out };
}
