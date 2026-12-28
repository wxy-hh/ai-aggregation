/**
 * 奇门定局双时钟适配层（ADR-0094 第 5 条）：
 * 直接复用仓库统一的 resolveBirthTime（ADR-0092/0093 已实现 Intl 时区库夏令时与 NOAA 真太阳时修正），
 * 不重复实现 Intl/DST 计算。
 */
import { DefaultEightCharProvider, SolarTime } from 'tyme4ts';
import { resolveBirthTime } from '../birthplace/birth-time';

export type ClockPoint = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

export type QimenClockInput = {
  datetime: string;
  longitude: number;
  timezone?: string | null;
  isStandardTime?: boolean;
};

export type QimenDualClock = {
  /** 扣夏令时后、真太阳时前的北京时间（判节气、茅山小时差、年月柱） */
  beijing: ClockPoint;
  /** 出生地真太阳时（定日柱、时柱，23:00 子初换日） */
  trueSolar: ClockPoint;
  dstMinutes: number;
  dstInZone: boolean;
  solarOffsetSeconds: number;
  summary: string;
};

export type FourPillars = {
  year: string;
  month: string;
  day: string;
  hour: string;
};

const SHI_CHEN_NAMES = ['子时', '丑时', '寅时', '卯时', '辰时', '巳时', '午时', '未时', '申时', '酉时', '戌时', '亥时'];

function hourBranchIndex(hour: number): number {
  return Math.floor(((hour + 1) % 24) / 2);
}

/** 解析 YYYY-MM-DD HH:mm 或 YYYY-MM-DDTHH:mm（不接受 Z 时区后缀，避免受服务器时区漂移） */
function parseLocalDatetime(datetime: string): ClockPoint {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(datetime.trim());
  if (!m) {
    throw new Error('起局时间格式不正确，应为 YYYY-MM-DD HH:mm');
  }
  const point: ClockPoint = {
    year: Number(m[1]),
    month: Number(m[2]),
    day: Number(m[3]),
    hour: Number(m[4]),
    minute: Number(m[5]),
    second: Number(m[6] ?? 0),
  };
  if (
    point.month < 1 || point.month > 12 ||
    point.day < 1 || point.day > 31 ||
    point.hour < 0 || point.hour > 23 ||
    point.minute < 0 || point.minute > 59 ||
    point.second < 0 || point.second > 59
  ) {
    throw new Error('起局时间数值超出有效范围');
  }
  // 校验公历日期真实存在（排除 2 月 30 日等）
  const probe = new Date(Date.UTC(point.year, point.month - 1, point.day, point.hour, point.minute, point.second));
  if (
    probe.getUTCFullYear() !== point.year ||
    probe.getUTCMonth() + 1 !== point.month ||
    probe.getUTCDate() !== point.day
  ) {
    throw new Error('起局日期不是有效的公历日期');
  }
  return point;
}

export function clockPointToUtcMs(p: ClockPoint): number {
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

function utcMsToClockPoint(ms: number): ClockPoint {
  const d = new Date(ms);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatClockPoint(p: ClockPoint): string {
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}`;
}

export function formatClockPointHM(p: ClockPoint): string {
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}`;
}

/** 基于 resolveBirthTime 构建双时钟：standard 为北京时间，真太阳时按 solarOffsetSeconds 精确到秒 */
export function buildQimenDualClock(input: QimenClockInput): QimenDualClock {
  if (typeof input.longitude !== 'number' || !Number.isFinite(input.longitude)) {
    throw new Error('起局地点必须包含有效经纬度');
  }
  const raw = parseLocalDatetime(input.datetime);
  const resolved = resolveBirthTime({
    calendarType: 'solar',
    birthDate: { year: raw.year, month: raw.month, day: raw.day },
    birthTime: {
      hour: pad2(raw.hour),
      minute: pad2(raw.minute),
    },
    longitude: input.longitude,
    timezone: input.timezone ?? 'Asia/Shanghai',
    isStandardTime: input.isStandardTime,
  });
  const afterDstMs =
    Date.UTC(resolved.standard.year, resolved.standard.month - 1, resolved.standard.day, resolved.standard.hour, resolved.standard.minute, 0) +
    (raw.second || 0) * 1000;
  const trueSolarMs = afterDstMs + resolved.solarOffsetSeconds * 1000;

  return {
    beijing: utcMsToClockPoint(afterDstMs),
    trueSolar: utcMsToClockPoint(trueSolarMs),
    dstMinutes: resolved.dstMinutes,
    dstInZone: resolved.dstInZone,
    solarOffsetSeconds: resolved.solarOffsetSeconds,
    summary: resolved.summary,
  };
}

/** 双时钟计算四柱：年/月柱按北京标准时间（以立春与节令交接为准），日/时柱按真太阳时（23:00 换日） */
export function computeQimenFourPillars(bj: ClockPoint, tst: ClockPoint): FourPillars {
  const provider = new DefaultEightCharProvider();
  const bjSt = SolarTime.fromYmdHms(bj.year, bj.month, bj.day, bj.hour, bj.minute, bj.second);
  const tstSt = SolarTime.fromYmdHms(tst.year, tst.month, tst.day, tst.hour, tst.minute, tst.second);
  const ecBj = provider.getEightChar(bjSt.getLunarHour());
  const ecTst = provider.getEightChar(tstSt.getLunarHour());
  return {
    year: ecBj.getYear().getName(),
    month: ecBj.getMonth().getName(),
    day: ecTst.getDay().getName(),
    hour: ecTst.getHour().getName(),
  };
}

export type QimenTimePreview = {
  beijingText: string;
  trueSolarText: string;
  dayGanZhi: string;
  hourGanZhi: string;
  shiChen: string;
  dstMinutes: number;
  crossedShiChen: boolean;
  summary: string;
};

/** 客户端与服务端共用的时间预演纯函数（不落任何干支手算近似） */
export function previewQimenTime(
  datetime: string,
  longitude: number,
  timezone?: string | null,
  isStandardTime?: boolean
): QimenTimePreview {
  const clock = buildQimenDualClock({ datetime, longitude, timezone, isStandardTime });
  const pillars = computeQimenFourPillars(clock.beijing, clock.trueSolar);
  const shiChen = SHI_CHEN_NAMES[hourBranchIndex(clock.trueSolar.hour)]!;
  const bjShiChen = SHI_CHEN_NAMES[hourBranchIndex(clock.beijing.hour)]!;
  return {
    beijingText: formatClockPointHM(clock.beijing),
    trueSolarText: formatClockPointHM(clock.trueSolar),
    dayGanZhi: pillars.day,
    hourGanZhi: pillars.hour,
    shiChen,
    dstMinutes: clock.dstMinutes,
    crossedShiChen: shiChen !== bjShiChen,
    summary: clock.summary,
  };
}
