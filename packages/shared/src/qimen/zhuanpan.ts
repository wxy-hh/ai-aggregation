/**
 * 自研纯 TS 时家转盘核心（ADR-0094 第 5–9 条）。
 * 流派分歧点全部按已锁定口径写死，不保留任何开关参数。
 */
import { buildQimenDualClock, computeQimenFourPillars, type FourPillars, type QimenDualClock, type QimenClockInput } from './clock-adapter';
import {
  BRANCHES,
  STEMS,
  determineQimenJu,
  ganZhiFromIndex,
  ganZhiIndex,
  type DunType,
  type JuMethod,
  type JuResult,
} from './ju';
import {
  lookupTenStemKeYing,
  lookupYunChouForPalace,
  matchGroupAPatternsForPalace,
  type KeYingView,
} from './dictionaries';

export type QimenJuMethodInput = JuMethod;

export type QimenCoreInput = QimenClockInput & {
  juMethod?: JuMethod;
};

const SANQI_LIUYI = ['戊', '己', '庚', '辛', '壬', '癸', '丁', '丙', '乙'] as const;
const XUN_YI: Readonly<Record<string, string>> = {
  甲子: '戊', 甲戌: '己', 甲申: '庚', 甲午: '辛', 甲辰: '壬', 甲寅: '癸',
};
/** 八宫顺时针物理环序（无中五） */
const CW_RING = [1, 8, 3, 4, 9, 2, 7, 6] as const;
const CCW_RING = [1, 6, 7, 2, 9, 4, 3, 8] as const;
/** 九宫数顺序（用于值使与暗干飞步） */
const LUOSHU_SEQ = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

const PALACE_STAR_HOME: Readonly<Record<number, string>> = {
  1: '天蓬', 2: '天芮', 3: '天冲', 4: '天辅', 5: '天禽', 6: '天心', 7: '天柱', 8: '天任', 9: '天英',
};
export const STAR_HOME: Readonly<Record<string, number>> = {
  天蓬: 1, 天芮: 2, 天冲: 3, 天辅: 4, 天禽: 5, 天心: 6, 天柱: 7, 天任: 8, 天英: 9,
};
const PALACE_DOOR_HOME: Readonly<Record<number, string>> = {
  1: '休门', 2: '死门', 3: '伤门', 4: '杜门', 5: '', 6: '开门', 7: '惊门', 8: '生门', 9: '景门',
};
const DOOR_HOME: Readonly<Record<string, number>> = {
  休门: 1, 死门: 2, 伤门: 3, 杜门: 4, 开门: 6, 惊门: 7, 生门: 8, 景门: 9,
};
export const DOOR_RING = ['休门', '生门', '伤门', '杜门', '景门', '死门', '惊门', '开门'] as const;
export const GOD_SEQ = ['值符', '螣蛇', '太阴', '六合', '白虎', '玄武', '九地', '九天'] as const;

export const PALACE_NAME: Readonly<Record<number, string>> = {
  1: '坎一宫', 2: '坤二宫', 3: '震三宫', 4: '巽四宫', 5: '中五宫', 6: '乾六宫', 7: '兑七宫', 8: '艮八宫', 9: '离九宫',
};
export const PALACE_DIRECTION: Readonly<Record<number, string>> = {
  1: '正北', 2: '西南', 3: '正东', 4: '东南', 5: '中宫', 6: '西北', 7: '正西', 8: '东北', 9: '正南',
};
export const PALACE_WX: Readonly<Record<number, string>> = {
  1: '水', 2: '土', 3: '木', 4: '木', 5: '土', 6: '金', 7: '金', 8: '土', 9: '火',
};
export const DOOR_WX: Readonly<Record<string, string>> = {
  休门: '水', 生门: '土', 伤门: '木', 杜门: '木', 景门: '火', 死门: '土', 惊门: '金', 开门: '金',
};
export const WX_RESTRICTS: Readonly<Record<string, string>> = {
  金: '木', 木: '土', 土: '水', 水: '火', 火: '金',
};
export const WX_GENERATES: Readonly<Record<string, string>> = {
  金: '水', 水: '木', 木: '火', 火: '土', 土: '金',
};

const PALACE_BRANCHES: Readonly<Record<number, readonly string[]>> = {
  1: ['子'], 2: ['未', '申'], 3: ['卯'], 4: ['辰', '巳'], 5: [],
  6: ['戌', '亥'], 7: ['酉'], 8: ['丑', '寅'], 9: ['午'],
};
const BRANCH_TO_PALACE: Readonly<Record<string, number>> = {
  子: 1, 丑: 8, 寅: 8, 卯: 3, 辰: 4, 巳: 4, 午: 9, 未: 2, 申: 2, 酉: 7, 戌: 6, 亥: 6,
};
const HORSE_MAP: Readonly<Record<string, string>> = {
  申: '寅', 子: '寅', 辰: '寅',
  寅: '申', 午: '申', 戌: '申',
  巳: '亥', 酉: '亥', 丑: '亥',
  亥: '巳', 卯: '巳', 未: '巳',
};

/** 六仪击刑：仅查天盘干 */
const JIXING_MAP: Readonly<Record<string, number>> = {
  戊: 3, 己: 2, 庚: 8, 辛: 9, 壬: 4, 癸: 4,
};
/** 十二长生入墓（阳顺阴逆）唯一表：仅查天盘干 */
export const CHANGSHENG_GRAVE: Readonly<Record<string, number>> = {
  乙: 6, 丙: 6, 丁: 8, 戊: 6, 己: 8, 庚: 8, 辛: 4, 壬: 4, 癸: 2,
};
const CHONG_GONG: Readonly<Record<number, number>> = {
  1: 9, 9: 1, 2: 8, 8: 2, 3: 7, 7: 3, 4: 6, 6: 4, 5: 5,
};

function getXunKong(gz: string): readonly [string, string] {
  const idx = ganZhiIndex(gz);
  const start = idx - (idx % 10);
  return [BRANCHES[(start + 10) % 12]!, BRANCHES[(start + 11) % 12]!];
}

function findEarthPalace(diPan: Readonly<Record<number, string>>, stem: string): number {
  for (let p = 1; p <= 9; p++) {
    if (diPan[p] === stem) return p;
  }
  throw new Error(`地盘未找到天干：${stem}`);
}

export type QimenCorePalace = {
  /** 洛书宫数 1–9 */
  luoshu: number;
  name: string;
  direction: string;
  wuxing: string;
  earthStem: string;
  heavenStem: string;
  /** 寄干：原始中五宫地盘干，随天芮所在宫展示，非该宫为 null */
  jiGanStem: string | null;
  star: string;
  door: string;
  /** 天八神 */
  god: string;
  /** 地八神 */
  earthGod: string;
  hiddenStem: string;
  isValueSymbol: boolean;
  isValueDoor: boolean;
  isVoid: boolean;
  isDayVoid: boolean;
  isHorse: boolean;
  isPunishment: boolean;
  isGrave: boolean;
  isDoorPressure: boolean;
  tenStemPattern: KeYingView | null;
  jiTenStemPattern: KeYingView | null;
  /** 命中白名单格局名称（不含十干克应名，且不含全局格局名除非在局级写入） */
  patterns: string[];
};

export type QimenCoreChart = {
  clock: QimenDualClock;
  pillars: FourPillars;
  ju: JuResult;
  xunShou: string;
  xunYi: string;
  zhiFuStar: string;
  zhiFuPalaceRaw: number;
  zhiFuPalace: number;
  zhiShiDoor: string;
  zhiShiPalaceRaw: number;
  zhiShiPalace: number;
  jiGongTarget: 2;
  timeKongWang: string;
  timeKongBranches: readonly [string, string];
  dayKongWang: string;
  dayKongBranches: readonly [string, string];
  horseBranch: string;
  isStarFuyin: boolean;
  isDoorFuyin: boolean;
  isStarFanyin: boolean;
  isDoorFanyin: boolean;
  isWuBuYuShi: boolean;
  palaces: QimenCorePalace[];
};

function stepLuoshu(p: number, count: number, isYang: boolean): number {
  let cur = p;
  for (let i = 0; i < count; i++) {
    cur = isYang ? (cur === 9 ? 1 : cur + 1) : (cur === 1 ? 9 : cur - 1);
  }
  return cur;
}

export function computeQimenCoreChart(input: QimenCoreInput): QimenCoreChart {
  const juMethod: JuMethod = input.juMethod ?? 'chaibu';
  const clock = buildQimenDualClock({
    datetime: input.datetime,
    longitude: input.longitude,
    timezone: input.timezone,
    isStandardTime: input.isStandardTime,
  });
  const pillars = computeFourPillarsLocal(clock);
  const ju = determineQimenJu(juMethod, clock.beijing, pillars.day, clock.trueSolar);
  const isYang = ju.dun === 'yang';
  const jiGongTarget: 2 = 2;

  // 地盘三奇六仪：阳顺阴逆按宫数布入九宫
  const diPan: Record<number, string> = {};
  for (let i = 0; i < 9; i++) {
    const p = isYang ? ((ju.juNumber - 1 + i) % 9) + 1 : (((ju.juNumber - 1 - i) % 9) + 9) % 9 + 1;
    diPan[p] = SANQI_LIUYI[i]!;
  }

  // 旬首、符首（甲遁六仪）
  const hIdx = ganZhiIndex(pillars.hour);
  const xunShou = ganZhiFromIndex(hIdx - (hIdx % 10));
  const xunYi = XUN_YI[xunShou]!;
  const hourStemRaw = pillars.hour[0]!;
  const effHourStem = hourStemRaw === '甲' ? xunYi : hourStemRaw;

  const zhiFuPalaceRaw = findEarthPalace(diPan, xunYi);
  const zhiFuPalaceHome = zhiFuPalaceRaw === 5 ? jiGongTarget : zhiFuPalaceRaw;
  const zhiFuStar = PALACE_STAR_HOME[zhiFuPalaceRaw]!;
  // 值使门：原始符首落 5 时寄坤二取死门（中五无门本位，寄坤二门）
  const zhiShiDoor = PALACE_DOOR_HOME[zhiFuPalaceHome]!;

  const zhiFuLuoRaw = findEarthPalace(diPan, effHourStem);
  const zhiFuLuo = zhiFuLuoRaw === 5 ? jiGongTarget : zhiFuLuoRaw;

  // 天盘九星与天盘干：八宫顺时针刚体旋转；天禽常随天芮携带中五寄干
  const starMap: Record<number, string> = { 5: '天禽' };
  const tianPan: Record<number, string> = { 5: diPan[5]! };
  let jiGanPalace = 0;
  const zfHomeRingIdx = CW_RING.indexOf(zhiFuPalaceHome as (typeof CW_RING)[number]);
  const zfLuoRingIdx = CW_RING.indexOf(zhiFuLuo as (typeof CW_RING)[number]);
  const starShift = (zfLuoRingIdx - zfHomeRingIdx + 8) % 8;
  for (let i = 0; i < 8; i++) {
    const srcPalace = CW_RING[i]!;
    const dstPalace = CW_RING[(i + starShift) % 8]!;
    starMap[dstPalace] = PALACE_STAR_HOME[srcPalace]!;
    tianPan[dstPalace] = diPan[srcPalace]!;
    // 天芮本位（坤二宫 2）旋转落点携带天禽寄干
    if (srcPalace === 2) {
      jiGanPalace = dstPalace;
    }
  }

  // 人盘八门：值使从原始符首宫按九宫数阳顺阴逆飞 step 步，仅最终落 5 才寄坤二
  const step = hIdx % 10;
  const zsRaw = stepLuoshu(zhiFuPalaceRaw, step, isYang);
  const zsPalace = zsRaw === 5 ? jiGongTarget : zsRaw;
  const doorMap: Record<number, string> = { 5: '' };
  const doorIdx0 = DOOR_RING.indexOf(zhiShiDoor as (typeof DOOR_RING)[number]);
  const zsRingIdx = CW_RING.indexOf(zsPalace as (typeof CW_RING)[number]);
  for (let i = 0; i < 8; i++) {
    doorMap[CW_RING[(zsRingIdx + i) % 8]!] = DOOR_RING[(doorIdx0 + i) % 8]!;
  }

  // 天八神：值符神随值符星落宫，阳顺阴逆沿八宫物理环
  const godMap: Record<number, string> = { 5: '-' };
  const godRing = isYang ? CW_RING : CCW_RING;
  const godStartIdx = godRing.indexOf(zhiFuLuo as (typeof godRing)[number]);
  for (let i = 0; i < 8; i++) {
    godMap[godRing[(godStartIdx + i) % 8]!] = GOD_SEQ[i]!;
  }

  // 地八神：从原始中五寄宫后的值符本位（天芮/值符宫）起布；此处采用值符神本宫地盘对应的地八神起法
  // 地八神：旬首遁仪地盘落宫（含 5 寄坤二）起，阳顺阴逆沿八宫环（与天八神同向法则独立起宫）
  const diGodMap: Record<number, string> = { 5: '-' };
  const diGodStartIdx = godRing.indexOf(zhiFuPalaceHome as (typeof godRing)[number]);
  for (let i = 0; i < 8; i++) {
    diGodMap[godRing[(diGodStartIdx + i) % 8]!] = GOD_SEQ[i]!;
  }

  // 暗干：值使飞布法（伏干特判入中五）
  const hiddenMap: Record<number, string> = {};
  const startStem = effHourStem;
  const stemIdx0 = SANQI_LIUYI.indexOf(startStem as (typeof SANQI_LIUYI)[number]);
  let curP = diPan[zsRaw] === startStem ? 5 : zsRaw;
  for (let i = 0; i < 9; i++) {
    hiddenMap[curP] = SANQI_LIUYI[(stemIdx0 + i) % 9]!;
    curP = stepLuoshu(curP, 1, isYang);
  }

  // 时空与日空
  const timeKong = getXunKong(pillars.hour);
  const dayKong = getXunKong(pillars.day);
  const horseBranch = HORSE_MAP[pillars.hour[1]!] ?? '';
  const horsePalace = BRANCH_TO_PALACE[horseBranch] ?? 0;

  const isStarFuyin = zhiFuPalaceHome === zhiFuLuo;
  const isDoorFuyin = zhiFuPalaceHome === zsPalace;
  const isStarFanyin = CHONG_GONG[zhiFuPalaceHome] === zhiFuLuo;
  const isDoorFanyin = CHONG_GONG[zhiFuPalaceHome] === zsPalace;

  // 五不遇时：时干克日干同阴阳正克（天干序差 mod 10 = 6）
  const shiIdx = STEMS.indexOf(hourStemRaw as (typeof STEMS)[number]);
  const riIdx = STEMS.indexOf(pillars.day[0] as (typeof STEMS)[number]);
  const isWuBuYuShi = (shiIdx - riIdx + 10) % 10 === 6;

  const globalPatterns: string[] = [];
  if (isStarFuyin) globalPatterns.push('星伏吟');
  if (isDoorFuyin) globalPatterns.push('门伏吟');
  if (isStarFanyin) globalPatterns.push('星反吟');
  if (isDoorFanyin) globalPatterns.push('门反吟');
  if (isWuBuYuShi) globalPatterns.push('五不遇时');

  // 输出按洛书 1..9 排列
  const palaces: QimenCorePalace[] = [];
  for (let p = 1; p <= 9; p++) {
    const isCenter = p === 5;
    const door = doorMap[p] ?? '';
    const tStem = tianPan[p]!;
    const eStem = diPan[p]!;
    const jiGanStem = !isCenter && p === jiGanPalace ? diPan[5]! : null;
    const base = {
      door,
      heavenStem: tStem,
      earthStem: eStem,
      god: godMap[p]!,
      luoshu: p,
    };
    const isGrave = !isCenter && CHANGSHENG_GRAVE[tStem] === p;
    const isPunishment = !isCenter && JIXING_MAP[tStem] === p;
    const isDoorPressure = !isCenter && Boolean(DOOR_WX[door] && WX_RESTRICTS[DOOR_WX[door]] === PALACE_WX[p]);
    const isValueDoor = !isCenter && p === zsPalace;
    const localA = matchGroupAPatternsForPalace({
      ...base,
      isValueDoor,
      isGrave,
      isPunishment,
      isDoorPressure,
    });
    const yc = lookupYunChouForPalace(base).map((x) => x.name);
    const tenStem = isCenter ? null : lookupTenStemKeYing(tStem, eStem);
    // 十干克应专名不重复塞进 patterns（例如「丁加壬」本身专名即为「奇仪相合」）
    const cellPatterns = [
      ...localA.filter((n) => n !== '星伏吟' && n !== '门伏吟' && n !== '星反吟' && n !== '门反吟'),
      ...yc,
    ].filter((n) => n !== tenStem?.name);

    palaces.push({
      luoshu: p,
      name: PALACE_NAME[p]!,
      direction: PALACE_DIRECTION[p]!,
      wuxing: PALACE_WX[p]!,
      earthStem: eStem,
      heavenStem: tStem,
      jiGanStem,
      star: starMap[p]!,
      door,
      god: godMap[p]!,
      earthGod: diGodMap[p]!,
      hiddenStem: hiddenMap[p] ?? '',
      isValueSymbol: !isCenter && p === zhiFuLuo,
      isValueDoor,
      isVoid: !isCenter && PALACE_BRANCHES[p]!.some((b) => timeKong.includes(b)),
      isDayVoid: !isCenter && PALACE_BRANCHES[p]!.some((b) => dayKong.includes(b)),
      isHorse: !isCenter && p === horsePalace,
      isPunishment,
      isGrave,
      isDoorPressure,
      tenStemPattern: tenStem,
      jiTenStemPattern: jiGanStem ? lookupTenStemKeYing(jiGanStem, eStem) : null,
      patterns: cellPatterns,
    });
  }

  // 把全局格局挂到中宫记录以便局级查询，同时全局列表通过 getQimenGlobalPatterns 暴露
  const center = palaces.find((p) => p.luoshu === 5)!;
  center.patterns = [...globalPatterns];

  return {
    clock,
    pillars,
    ju,
    xunShou,
    xunYi,
    zhiFuStar,
    zhiFuPalaceRaw,
    zhiFuPalace: zhiFuLuo,
    zhiShiDoor,
    zhiShiPalaceRaw: zsRaw,
    zhiShiPalace: zsPalace,
    jiGongTarget,
    timeKongWang: timeKong.join(''),
    timeKongBranches: timeKong,
    dayKongWang: dayKong.join(''),
    dayKongBranches: dayKong,
    horseBranch,
    isStarFuyin,
    isDoorFuyin,
    isStarFanyin,
    isDoorFanyin,
    isWuBuYuShi,
    palaces,
  };
}

function computeFourPillarsLocal(clock: QimenDualClock): FourPillars {
  return computeQimenFourPillars(clock.beijing, clock.trueSolar);
}

/** 汇总全局白名单格局（星/门伏吟反吟、五不遇时 + 各宫 A/B 组命中去重） */
export function collectAllQimenPatterns(chart: QimenCoreChart): string[] {
  const seen = new Set<string>(chart.palaces.find((p) => p.luoshu === 5)!.patterns);
  for (const p of chart.palaces) {
    if (p.luoshu === 5) continue;
    for (const name of p.patterns) seen.add(name);
  }
  return [...seen];
}

/** 主客落宫（取天盘干，甲取旬首遁仪；若该干为天禽寄干则取寄干所在宫；落中五寄坤二） */
export function findHeavenStemPalace(chart: QimenCoreChart, stem: string): number {
  const target = stem === '甲' ? chart.xunYi : stem;
  const byHeaven = chart.palaces.find((p) => p.luoshu !== 5 && p.heavenStem === target);
  if (byHeaven) return byHeaven.luoshu;
  // 原始中五地盘干：天盘外八宫不含它，但天禽寄干携带它
  if (chart.palaces.find((p) => p.luoshu === 5)!.earthStem === target) {
    const byJi = chart.palaces.find((p) => p.luoshu !== 5 && p.jiGanStem === target);
    if (byJi) return byJi.luoshu;
  }
  // 兜底防御：正常排盘不会走到这里
  return 2;
}

export type { DunType };
