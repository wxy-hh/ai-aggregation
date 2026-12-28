/**
 * 奇门静态字典与封闭白名单格局（ADR-0094 第 12、13 条）。
 * 十干克应与三诈五假九遁的条件结构复用 bigfishmarquis-qimen（MIT，见 data/LICENSE-bigfishmarquis.txt），
 * 正文全部为本项目白话重写版本。
 */
import shiGanKeYingJson from './data/shi_gan_ke_ying.json';
import yunChouJson from './data/yun_chou.json';

export type KeYingType = '吉' | '平' | '凶' | '需留意';

export type ShiGanKeYingEntry = {
  name: string;
  type: KeYingType;
  desc: string;
};

export type KeYingView = {
  name: string;
  type: KeYingType;
  text: string;
};

export type YunChouCondition = {
  门?: string[];
  天盘干?: string[];
  地盘干?: string[];
  八神?: string[];
  宫位?: number[];
};

export type YunChouEntry = {
  名称: string;
  条件: YunChouCondition;
  描述: string;
};

export const FORBIDDEN_QIMEN_WORDS = [
  '改运', '化解', '注定', '算命', '占卜', '必定', '一定会', '绝对',
  '亡', '绝症', '癌', '血光', '牢狱', '转运', '消灾',
  '必凶', '大凶', '极凶', '百事皆凶', '死罪', '车折马死', '家败人亡', '盗贼横行',
  '必发', '必亏', '大吉', '上吉', '下下', '腾蛇', '滕蛇',
] as const;

/** 检查文本是否命中禁用词（单字「死」豁免固定术语「死门」） */
export function findForbiddenQimenWord(text: string): string | null {
  for (const w of FORBIDDEN_QIMEN_WORDS) {
    if (text.includes(w)) return w;
  }
  if (text.replaceAll('死门', '').includes('死')) return '死';
  return null;
}

/** 奇门八神简释（项目自写精简白话，统一「螣蛇」，不搬开源万物类象全文） */
export const QIMEN_GOD_BRIEF: Readonly<Record<string, string>> = {
  值符: '主导与贵人之力，代表权威、信用与核心推动方。',
  螣蛇: '虚惊、反复与缠绕之象，提示信息有虚、进展易生枝节，需核实承诺。',
  太阴: '暗中筹划与隐蔽助力，宜私下沟通、做足预案，不宜过早公开底牌。',
  六合: '合作、撮合与关系连接，利谈判、签约与借助第三方协调。',
  白虎: '压力、竞争与强硬阻力，提示冲突与消耗，宜守规则、防硬碰。',
  玄武: '信息不透明、含糊与暗昧，注意隐瞒、口头陷阱与账目不清。',
  九地: '稳健、迟缓与根基，利长期积累与守成，推进节奏偏慢。',
  九天: '拓展、上扬与远动，利主动开拓与对外传播，忌好高骛远。',
};

/** A 组 13 项确定性组合白名单 */
const PATTERN_GROUP_A = [
  '星伏吟',
  '门伏吟',
  '星反吟',
  '门反吟',
  '五不遇时',
  '奇仪相合',
  '三奇升殿',
  '三奇得使',
  '玉女守门',
  '三奇受制',
  '六仪击刑',
  '三奇入墓',
  '门迫',
] as const;

/** 封闭白名单格局名集合（A 组 13 + B 组 17 = 30 项） */
export const PATTERN_WHITELIST: readonly string[] = (() => {
  const yunChou = yunChouJson as unknown as Record<string, YunChouEntry[]>;
  return [
    ...PATTERN_GROUP_A,
    ...yunChou['三诈'].map((x) => x.名称),
    ...yunChou['五假'].map((x) => x.名称),
    ...yunChou['九遁'].map((x) => x.名称),
  ];
})();

const GROUP_A_SET = new Set<string>(PATTERN_GROUP_A);
const WHITELIST_SET = new Set<string>(PATTERN_WHITELIST);

/** A 组与白名单扩展条的说明文案（供单宫详情与追问上下文共用） */
const A_PATTERN_TEXT: Readonly<Record<string, string>> = {
  星伏吟: '九星归回原位，整体节奏像被按住暂停键，事情推进慢、容易原地打转。先守稳现有成果、理顺内部关系，不宜强攻硬推。',
  门伏吟: '八门归回原位，人事与执行节奏明显拖拉。先理顺内部流程、清理旧账与遗留分歧，不要急于开辟新局。',
  星反吟: '九星居对冲之位，外部环境变化快，原定计划容易被推翻重来。方案预留弹性，关键条件多留一套备选再出手。',
  门反吟: '八门居对冲之位，人事与执行层面易生反复变动。重要约定务必落到书面并留凭据，关键节点多确认一次。',
  五不遇时: '时干正克日干，当前出手时机与自身力量相冲，强推费力不讨好，宜暂缓等时。',
  奇仪相合: '奇仪相见相合，利合作、沟通与达成默契，但需防因私情牵绊而延缓决定。',
  三奇升殿: '三奇落入得地之宫，自身条件与发挥环境较顺，适合展示能力、主动争取。',
  三奇得使: '三奇与值使门同宫，机会与执行通道相合，适合借力把方案落到实处。',
  玉女守门: '值使门落宫见地盘丁奇，暗藏便利与文书助力，适合私下协调与落实手续。',
  三奇受制: '三奇受地盘庚壬癸等克制（乙加庚、丙加壬、丁加癸），助力施展不开，贵人或方案易受制约，先疏通卡点。',
  六仪击刑: '天盘六仪击刑，推进过程中易有摩擦损耗或磕碰阻滞，避免急躁硬来，先查流程漏洞。',
  三奇入墓: '天盘三奇落入十二长生墓位，优势暂时收敛、能量未显，需等时机透出或借助冲开条件。',
  门迫: '门五行克制所在宫，人事与环境相互顶撞，做起来吃力、容易事倍功半。',
};

const YUN_CHOU_MAP: ReadonlyMap<string, YunChouEntry> = (() => {
  const m = new Map<string, YunChouEntry>();
  const raw = yunChouJson as unknown as Record<string, YunChouEntry[]>;
  for (const arr of Object.values(raw)) {
    for (const item of arr) m.set(item.名称, item);
  }
  return m;
})();

const KE_YING_MAP: Readonly<Record<string, ShiGanKeYingEntry>> = shiGanKeYingJson as unknown as Record<
  string,
  ShiGanKeYingEntry
>;

export function isWhitelistedPattern(name: string): boolean {
  return WHITELIST_SET.has(name);
}

function isGroupAPattern(name: string): boolean {
  return GROUP_A_SET.has(name);
}

/** 查询格局的白话说明（十干克应名走克应字典，其余返回白名单说明） */
export function describeQimenPattern(name: string): string {
  if (A_PATTERN_TEXT[name]) return A_PATTERN_TEXT[name];
  const yc = YUN_CHOU_MAP.get(name);
  if (yc) return yc.描述;
  // 兜底回退：重名十干克应专名请优先调用 lookupTenStemKeYing(天盘干, 地盘干) 精确查询
  for (const entry of Object.values(KE_YING_MAP)) {
    if (entry.name === name) return entry.desc;
  }
  return '';
}

export function lookupTenStemKeYing(heavenStem: string, earthStem: string): KeYingView | null {
  const entry = KE_YING_MAP[`${heavenStem}加${earthStem}`];
  if (!entry) return null;
  return { name: entry.name, type: entry.type, text: entry.desc };
}

export type YunChouMatchInput = {
  door: string;
  heavenStem: string;
  earthStem: string;
  god: string;
  luoshu: number;
};

const YUN_CHOU_KEYS = ['门', '天盘干', '地盘干', '八神', '宫位'] as const;

/** 按 yun_chou 结构化条件精确匹配当前宫位的三诈五假九遁 */
export function lookupYunChouForPalace(input: YunChouMatchInput): Array<{ name: string; text: string }> {
  if (input.luoshu === 5) return [];
  const out: Array<{ name: string; text: string }> = [];
  for (const name of PATTERN_WHITELIST) {
    if (GROUP_A_SET.has(name)) continue;
    const entry = YUN_CHOU_MAP.get(name);
    if (!entry) continue;
    const cond = entry.条件;
    let ok = true;
    if (cond['门'] && (input.door === '' || input.door === '-' || !cond['门'].includes(input.door))) ok = false;
    if (cond['天盘干'] && (!input.heavenStem || !cond['天盘干'].includes(input.heavenStem))) ok = false;
    if (cond['地盘干'] && (!input.earthStem || !cond['地盘干'].includes(input.earthStem))) ok = false;
    if (cond['八神'] && (input.god === '-' || !cond['八神'].includes(input.god))) ok = false;
    if (cond['宫位'] && !cond['宫位'].includes(input.luoshu)) ok = false;
    if (ok) out.push({ name, text: entry.描述 });
  }
  return out;
}

/** A 组中单宫判定函数（纯函数，输入完备宫位要素） */
export function matchGroupAPatternsForPalace(
  input: YunChouMatchInput & {
    isValueDoor: boolean;
    isGrave: boolean;
    isPunishment: boolean;
    isDoorPressure: boolean;
  }
): string[] {
  if (input.luoshu === 5) return [];
  const out: string[] = [];
  if (
    (input.heavenStem === '乙' && input.earthStem === '庚') ||
    (input.heavenStem === '丙' && input.earthStem === '辛') ||
    (input.heavenStem === '丁' && input.earthStem === '壬') ||
    (input.heavenStem === '戊' && input.earthStem === '癸')
  ) {
    out.push('奇仪相合');
  }
  if (
    (input.heavenStem === '乙' && input.luoshu === 3) ||
    (input.heavenStem === '丙' && input.luoshu === 9) ||
    (input.heavenStem === '丁' && input.luoshu === 7)
  ) {
    out.push('三奇升殿');
  }
  if (input.isValueDoor && (input.heavenStem === '乙' || input.heavenStem === '丙' || input.heavenStem === '丁')) {
    out.push('三奇得使');
  }
  if (input.isValueDoor && input.earthStem === '丁') {
    out.push('玉女守门');
  }
  if (
    (input.heavenStem === '乙' && input.earthStem === '庚') ||
    (input.heavenStem === '丙' && input.earthStem === '壬') ||
    (input.heavenStem === '丁' && input.earthStem === '癸')
  ) {
    out.push('三奇受制');
  }
  if (input.isPunishment) out.push('六仪击刑');
  if (input.isGrave && (input.heavenStem === '乙' || input.heavenStem === '丙' || input.heavenStem === '丁')) {
    out.push('三奇入墓');
  }
  if (input.isDoorPressure) out.push('门迫');
  return out;
}

export type DictionaryAudit = {
  keYingTotal: number;
  yunChouTotal: number;
  whitelistCount: number;
  missingPatterns: string[];
  extraPatterns: string[];
  unknownYunChouConditionKeys: string[];
  bannedWordViolations: string[];
};

export function auditDictionaries(): DictionaryAudit {
  const keys = Object.keys(KE_YING_MAP);
  const yunChouAll = (['三诈', '五假', '九遁'] as const).flatMap((k) => yunChouJson[k] as YunChouEntry[]);
  const expected = new Set([...PATTERN_GROUP_A, ...yunChouAll.map((x) => x.名称)]);
  const missingPatterns = PATTERN_WHITELIST.filter((n) => !expected.has(n) || !describeQimenPattern(n));
  const extraPatterns = Object.keys(A_PATTERN_TEXT).filter((n) => !expected.has(n));

  const unknownYunChouConditionKeys: string[] = [];
  for (const item of yunChouAll) {
    for (const k of Object.keys(item.条件)) {
      if (!(YUN_CHOU_KEYS as readonly string[]).includes(k)) unknownYunChouConditionKeys.push(`${item.名称}:${k}`);
    }
  }

  const bannedWordViolations: string[] = [];
  for (const [k, v] of Object.entries(KE_YING_MAP)) {
    const bad = findForbiddenQimenWord(`${v.name} ${v.desc} ${v.type}`);
    if (bad || v.desc.length < 20 || v.desc.length > 60 || !['吉', '平', '凶', '需留意'].includes(v.type)) {
      bannedWordViolations.push(`${k}(${bad ?? '字数/类型'})`);
    }
  }
  for (const name of PATTERN_WHITELIST) {
    const bad = findForbiddenQimenWord(describeQimenPattern(name));
    if (bad) bannedWordViolations.push(`${name}(${bad})`);
  }

  return {
    keYingTotal: keys.length,
    yunChouTotal: yunChouAll.length,
    whitelistCount: PATTERN_WHITELIST.length,
    missingPatterns,
    extraPatterns,
    unknownYunChouConditionKeys,
    bannedWordViolations,
  };
}
