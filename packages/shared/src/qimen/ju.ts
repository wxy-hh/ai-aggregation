/**
 * 奇门遁甲定局引擎（ADR-0094 第 6 条）：拆补法 / 茅山法 / 置闰法
 * 历法底座：tyme4ts@1.4.6（严格按北京时间精确到秒判节气交节时刻）
 */
import { DefaultEightCharProvider, SolarTerm, SolarTime } from 'tyme4ts';
import { clockPointToUtcMs, type ClockPoint } from './clock-adapter';

export type DunType = 'yang' | 'yin';
export type JuMethod = 'chaibu' | 'zhirun' | 'maoshan';
export type YuanName = '上元' | '中元' | '下元';
export type ZhiRunStatus = 'zhengshou' | 'chaoshen' | 'jieqi' | 'runqi';

export const STEMS = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'] as const;
export const BRANCHES = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'] as const;

const JIEQI_JU_TABLE: Readonly<Record<string, { dun: DunType; ju: readonly [number, number, number] }>> = {
  冬至: { dun: 'yang', ju: [1, 7, 4] },
  小寒: { dun: 'yang', ju: [2, 8, 5] },
  大寒: { dun: 'yang', ju: [3, 9, 6] },
  立春: { dun: 'yang', ju: [8, 5, 2] },
  雨水: { dun: 'yang', ju: [9, 6, 3] },
  惊蛰: { dun: 'yang', ju: [1, 7, 4] },
  春分: { dun: 'yang', ju: [3, 9, 6] },
  清明: { dun: 'yang', ju: [4, 1, 7] },
  谷雨: { dun: 'yang', ju: [5, 2, 8] },
  立夏: { dun: 'yang', ju: [4, 1, 7] },
  小满: { dun: 'yang', ju: [5, 2, 8] },
  芒种: { dun: 'yang', ju: [6, 3, 9] },
  夏至: { dun: 'yin', ju: [9, 3, 6] },
  小暑: { dun: 'yin', ju: [8, 2, 5] },
  大暑: { dun: 'yin', ju: [7, 1, 4] },
  立秋: { dun: 'yin', ju: [2, 5, 8] },
  处暑: { dun: 'yin', ju: [1, 4, 7] },
  白露: { dun: 'yin', ju: [9, 3, 6] },
  秋分: { dun: 'yin', ju: [7, 1, 4] },
  寒露: { dun: 'yin', ju: [6, 9, 3] },
  霜降: { dun: 'yin', ju: [5, 8, 2] },
  立冬: { dun: 'yin', ju: [6, 9, 3] },
  小雪: { dun: 'yin', ju: [5, 8, 2] },
  大雪: { dun: 'yin', ju: [4, 7, 1] },
};

const YUAN_NAMES: readonly YuanName[] = ['上元', '中元', '下元'];

export type JuResult = {
  method: JuMethod;
  /** 天文实际节气（按北京标准时间判） */
  solarTerm: string;
  /** 交节精确时刻（北京标准时间） */
  solarTermTime: ClockPoint;
  /** 定局实际归属的节气（置闰超神/接气/闰奇下可能与天文节气不同） */
  effectiveTerm: string;
  /** 是否闰奇（仅置闰法） */
  isLeapTerm: boolean;
  /** 置闰状态（仅置闰法返回） */
  zhiRunStatus?: ZhiRunStatus;
  dun: DunType;
  yuanIndex: 0 | 1 | 2;
  yuan: YuanName;
  juNumber: number;
  fuTou: string;
  elapsedHours: number;
};

export function ganZhiIndex(gz: string): number {
  const si = STEMS.indexOf(gz[0] as (typeof STEMS)[number]);
  const bi = BRANCHES.indexOf(gz[1] as (typeof BRANCHES)[number]);
  if (si < 0 || bi < 0) {
    throw new Error(`无效干支：${gz}`);
  }
  for (let i = 0; i < 60; i++) {
    if (i % 10 === si && i % 12 === bi) return i;
  }
  throw new Error(`非法干支组合：${gz}`);
}

export function ganZhiFromIndex(idx: number): string {
  const n = ((idx % 60) + 60) % 60;
  return `${STEMS[n % 10]!}${BRANCHES[n % 12]!}`;
}

export function getFuTouAndYuan(dayGz: string): {
  fuTou: string;
  yuanIndex: 0 | 1 | 2;
  yuan: YuanName;
  offsetDays: number;
} {
  const idx = ganZhiIndex(dayGz);
  const offsetDays = idx % 5;
  const ftIdx = idx - offsetDays;
  const ftBranch = BRANCHES[ftIdx % 12]!;
  const yuanIndex: 0 | 1 | 2 =
    ftBranch === '子' || ftBranch === '午' || ftBranch === '卯' || ftBranch === '酉'
      ? 0
      : ftBranch === '寅' || ftBranch === '申' || ftBranch === '巳' || ftBranch === '亥'
        ? 1
        : 2;
  return { fuTou: ganZhiFromIndex(ftIdx), yuanIndex, yuan: YUAN_NAMES[yuanIndex]!, offsetDays };
}

function dayEpochMs(y: number, m: number, d: number): number {
  return Date.UTC(y, m - 1, d);
}

function toClockPointFromSolar(st: SolarTime): ClockPoint {
  return {
    year: st.getYear(),
    month: st.getMonth(),
    day: st.getDay(),
    hour: st.getHour(),
    minute: st.getMinute(),
    second: st.getSecond(),
  };
}

/** 从北京时间严格定位当前所在天文节气（精确到秒，不截断到整点） */
function resolveExactSolarTerm(bj: ClockPoint): { name: string; time: ClockPoint; termMs: number } {
  const st = SolarTime.fromYmdHms(bj.year, bj.month, bj.day, bj.hour, bj.minute, bj.second);
  const term = st.getTerm();
  const termTime = toClockPointFromSolar(term.getJulianDay().getSolarTime());
  const nowMs = clockPointToUtcMs(bj);
  const termMs = clockPointToUtcMs(termTime);
  if (nowMs < termMs) {
    const prev = term.next(-1);
    const prevTime = toClockPointFromSolar(prev.getJulianDay().getSolarTime());
    return { name: prev.getName(), time: prevTime, termMs: clockPointToUtcMs(prevTime) };
  }
  return { name: term.getName(), time: termTime, termMs };
}

export type ZhiRunSlot = {
  termName: string;
  isLeap: boolean;
  startDayMs: number;
  endDayMs: number;
  startFuTou: string;
  /** 交节日减符头日（>0 超神，<0 接气，0 正授） */
  offsetVsTermDays: number;
};

const ZHIRUN_CACHE = new Map<string, ZhiRunSlot[]>();
const DAY_MS = 86_400_000;
const DAY_PROVIDER = new DefaultEightCharProvider();

function dayGanZhiAt(dayMs: number): string {
  const d = new Date(dayMs);
  const st = SolarTime.fromYmdHms(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 12, 0, 0);
  return DAY_PROVIDER.getEightChar(st.getLunarHour()).getDay().getName();
}

/**
 * 连续 15 日符头状态机周期表（覆盖 [startYear-1, endYear+1]）。
 * 注意：SolarTerm.fromIndex(y, 0) 返回上一年 12 月冬至，严禁按 t.getYear() === y 过滤。
 */
export function buildZhiRunSchedule(startYear: number, endYear: number): ZhiRunSlot[] {
  const key = `${startYear}-${endYear}`;
  const cached = ZHIRUN_CACHE.get(key);
  if (cached) return cached;

  const seenDayMs = new Set<number>();
  const terms: Array<{ name: string; dayMs: number }> = [];
  for (let y = startYear - 1; y <= endYear + 2; y++) {
    for (let i = 0; i < 24; i++) {
      const st = SolarTerm.fromIndex(y, i);
      const t = st.getJulianDay().getSolarTime();
      const ms = dayEpochMs(t.getYear(), t.getMonth(), t.getDay());
      if (!seenDayMs.has(ms)) {
        seenDayMs.add(ms);
        terms.push({ name: st.getName(), dayMs: ms });
      }
    }
  }
  terms.sort((a, b) => a.dayMs - b.dayMs);

  // 找最早一个接近正授（符头与节气日相差不超过 1 天且非芒种/大雪）的节气锚点
  let anchorIdx = 0;
  let anchorFuTouDayMs = 0;
  for (let i = 0; i < Math.min(terms.length, 48); i++) {
    const t = terms[i]!;
    const gIdx = ganZhiIndex(dayGanZhiAt(t.dayMs));
    const diff = gIdx % 15;
    const signedOffset = diff <= 7 ? diff : diff - 15;
    if (Math.abs(signedOffset) <= 1 && t.name !== '芒种' && t.name !== '大雪') {
      anchorIdx = i;
      anchorFuTouDayMs = t.dayMs - signedOffset * DAY_MS;
      break;
    }
  }

  const slots: ZhiRunSlot[] = [];
  let termPtr = anchorIdx;
  let curStartMs = anchorFuTouDayMs;
  const maxMs = dayEpochMs(endYear + 1, 1, 15);

  while (curStartMs < maxMs && termPtr < terms.length - 1) {
    const curTerm = terms[termPtr]!;
    const fuTou = dayGanZhiAt(curStartMs);
    const offsetVsTermDays = Math.round((curTerm.dayMs - curStartMs) / DAY_MS);

    slots.push({
      termName: curTerm.name,
      isLeap: false,
      startDayMs: curStartMs,
      endDayMs: curStartMs + 15 * DAY_MS,
      startFuTou: fuTou,
      offsetVsTermDays,
    });

    const nextStartMs = curStartMs + 15 * DAY_MS;
    if ((curTerm.name === '芒种' || curTerm.name === '大雪') && offsetVsTermDays >= 9) {
      slots.push({
        termName: curTerm.name,
        isLeap: true,
        startDayMs: nextStartMs,
        endDayMs: nextStartMs + 15 * DAY_MS,
        startFuTou: dayGanZhiAt(nextStartMs),
        offsetVsTermDays: Math.round((curTerm.dayMs - nextStartMs) / DAY_MS),
      });
      curStartMs = nextStartMs + 15 * DAY_MS;
    } else {
      curStartMs = nextStartMs;
    }
    termPtr += 1;
  }

  ZHIRUN_CACHE.set(key, slots);
  return slots;
}

/**
 * 三法定局。
 * @param method 起局法
 * @param bj 北京标准时间（已扣夏令时、未做真太阳时修正）
 * @param dayGz 真太阳时日干支（23:00 换日，与四柱日柱一致）
 * @param tst 真太阳时（置闰法按真太阳时 23:00 日界归属日历日；缺省回退到 bj）
 */
export function determineQimenJu(
  method: JuMethod,
  bj: ClockPoint,
  dayGz: string,
  tst?: ClockPoint
): JuResult {
  const exactTerm = resolveExactSolarTerm(bj);
  const elapsedHours = (clockPointToUtcMs(bj) - exactTerm.termMs) / 3_600_000;
  const ftInfo = getFuTouAndYuan(dayGz);

  if (method === 'maoshan') {
    // 每元 60 时辰 = 120 小时
    const yuanIndex: 0 | 1 | 2 = elapsedHours < 120 ? 0 : elapsedHours < 240 ? 1 : 2;
    const cfg = JIEQI_JU_TABLE[exactTerm.name]!;
    return {
      method,
      solarTerm: exactTerm.name,
      solarTermTime: exactTerm.time,
      effectiveTerm: exactTerm.name,
      isLeapTerm: false,
      dun: cfg.dun,
      yuanIndex,
      yuan: YUAN_NAMES[yuanIndex]!,
      juNumber: cfg.ju[yuanIndex]!,
      fuTou: ftInfo.fuTou,
      elapsedHours: Number(elapsedHours.toFixed(2)),
    };
  }

  if (method === 'zhirun') {
    const solar = tst ?? bj;
    // 置闰日界跟真太阳时 23:00 走：23:00 后归入次日日期槽位
    const effDayMs = dayEpochMs(solar.year, solar.month, solar.day) + (solar.hour >= 23 ? DAY_MS : 0);
    const schedule = buildZhiRunSchedule(bj.year - 1, bj.year + 1);
    const slot = schedule.find((s) => effDayMs >= s.startDayMs && effDayMs < s.endDayMs);
    if (!slot) {
      throw new Error(`置闰周期表未覆盖日期：${solar.year}-${solar.month}-${solar.day}`);
    }
    // 校验日界与日干支一致性（防止日界时钟与 dayGz 时钟混用）
    const daysIntoSlot = Math.floor((effDayMs - slot.startDayMs) / DAY_MS);
    const expectedGzIdx = (ganZhiIndex(slot.startFuTou) + daysIntoSlot) % 60;
    if (expectedGzIdx !== ganZhiIndex(dayGz)) {
      throw new Error(`置闰日界干支不一致：期望 ${ganZhiFromIndex(expectedGzIdx)}，实得 ${dayGz}`);
    }
    const yuanIndex: 0 | 1 | 2 = daysIntoSlot < 5 ? 0 : daysIntoSlot < 10 ? 1 : 2;
    const cfg = JIEQI_JU_TABLE[slot.termName]!;
    const zhiRunStatus: ZhiRunStatus = slot.isLeap
      ? 'runqi'
      : slot.offsetVsTermDays > 0
        ? 'chaoshen'
        : slot.offsetVsTermDays < 0
          ? 'jieqi'
          : 'zhengshou';
    return {
      method,
      solarTerm: exactTerm.name,
      solarTermTime: exactTerm.time,
      effectiveTerm: slot.termName,
      isLeapTerm: slot.isLeap,
      zhiRunStatus,
      dun: cfg.dun,
      yuanIndex,
      yuan: YUAN_NAMES[yuanIndex]!,
      juNumber: cfg.ju[yuanIndex]!,
      fuTou: slot.startFuTou,
      elapsedHours: Number(elapsedHours.toFixed(2)),
    };
  }

  // 默认：拆补法（交节按北京标准时精确切分，三元按真太阳时日柱符头定）
  const cfg = JIEQI_JU_TABLE[exactTerm.name]!;
  return {
    method: 'chaibu',
    solarTerm: exactTerm.name,
    solarTermTime: exactTerm.time,
    effectiveTerm: exactTerm.name,
    isLeapTerm: false,
    dun: cfg.dun,
    yuanIndex: ftInfo.yuanIndex,
    yuan: ftInfo.yuan,
    juNumber: cfg.ju[ftInfo.yuanIndex]!,
    fuTou: ftInfo.fuTou,
    elapsedHours: Number(elapsedHours.toFixed(2)),
  };
}
