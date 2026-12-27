/**
 * 出生时间公用换算（ADR-0092）：
 * 顺序固定：农历（含闰月）转公历 → 夏令时（按城市时区）→ 真太阳时 → 排盘。
 *
 * 时区偏移来自运行时 Intl + IANA tzdb（与星座现有 timezone.ts 同源），
 * 不手写夏令时日期表。只有钟表偏移比东八区多 30 / 60 / 120 分钟时按夏令时扣减，
 * 其他地方平时（如 1900 年 +08:05:43）按标准时间处理，避免与真太阳时重复修正。
 */
import { buildSolarCorrection } from '../bazi-chart';
import { lunarToSolarDate, type LunarBirthDateInput } from '../lunar-calendar';

export type WallClock = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
};

export type ResolvedLocalTime = {
  utcMs: number;
  offsetMinutes: number;
  ambiguous: boolean;
  nonexistent: boolean;
};

const FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = FORMATTER_CACHE.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    FORMATTER_CACHE.set(timeZone, formatter);
  }
  return formatter;
}

export function wallClockAt(timeZone: string, instant: Date): WallClock & { second: number } {
  const parts = formatterFor(timeZone).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: get('year'),
    hour: get('hour') % 24,
    month: get('month'),
    day: get('day'),
    minute: get('minute'),
    second: get('second'),
  };
}

export function utcOffsetMinutesAt(timeZone: string, instant: Date): number {
  const wall = wallClockAt(timeZone, instant);
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  return Math.round((asUtc - (instant.getTime() - instant.getMilliseconds())) / 60000);
}

function wallClockAsUtcMs(wall: WallClock): number {
  return Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, 0);
}

export function resolveLocalWallTime(
  wall: WallClock,
  timeZone: string,
  options?: { disambiguation?: 'first' | 'second' | null; preferredOffsetMinutes?: number | null }
): ResolvedLocalTime {
  const wallMs = wallClockAsUtcMs(wall);
  const candidateOffsets = new Set<number>([
    utcOffsetMinutesAt(timeZone, new Date(wallMs)),
    utcOffsetMinutesAt(timeZone, new Date(wallMs - 86400000)),
    utcOffsetMinutesAt(timeZone, new Date(wallMs + 86400000)),
  ]);

  const solutions = [...candidateOffsets]
    .map((offsetMinutes) => ({ offsetMinutes, utcMs: wallMs - offsetMinutes * 60000 }))
    .filter((s) => utcOffsetMinutesAt(timeZone, new Date(s.utcMs)) === s.offsetMinutes)
    .sort((a, b) => a.utcMs - b.utcMs);

  if (solutions.length === 0) {
    const beforeMs = utcOffsetMinutesAt(timeZone, new Date(wallMs - 86400000)) * 60000;
    const utcMs = wallMs - beforeMs;
    return {
      utcMs,
      offsetMinutes: utcOffsetMinutesAt(timeZone, new Date(utcMs)),
      ambiguous: false,
      nonexistent: true,
    };
  }

  if (solutions.length === 1) {
    return { ...solutions[0], ambiguous: false, nonexistent: false };
  }

  const preferred = options?.preferredOffsetMinutes;
  const byPreferred =
    preferred !== null && preferred !== undefined
      ? solutions.find((s) => s.offsetMinutes === preferred)
      : undefined;
  const chosen =
    byPreferred ??
    (options?.disambiguation === 'second' ? solutions[solutions.length - 1] : solutions[0]);
  return { ...chosen, ambiguous: true, nonexistent: false };
}

const CHINA_TIMEZONES = ['Asia/Shanghai', 'Asia/Hong_Kong', 'Asia/Macau', 'Asia/Taipei'] as const;
export type ChinaTimeZone = (typeof CHINA_TIMEZONES)[number];

export function isChinaTimeZone(value: unknown): value is ChinaTimeZone {
  return typeof value === 'string' && (CHINA_TIMEZONES as readonly string[]).includes(value);
}

/** 东八区标准偏移（分钟） */
const CST_OFFSET_MINUTES = 480;

/** 指定公历墙上时刻在该时区是否处于「钟表快于标准时间」的夏令时时段 */
export function isDaylightSavingWallTime(wall: WallClock, timeZone: string): boolean {
  const resolved = resolveLocalWallTime(wall, timeZone, { disambiguation: 'first' });
  // 前拨缺口（该本地时刻不存在）按标准时间处理，不做扣减
  if (resolved.nonexistent) return false;
  const diff = resolved.offsetMinutes - CST_OFFSET_MINUTES;
  return diff === 30 || diff === 60 || diff === 120;
}

export type ResolveBirthTimeInput = {
  calendarType: 'lunar' | 'solar';
  birthDate: LunarBirthDateInput;
  birthTime: { hour: string; minute: string };
  longitude: number | null;
  /** 时区，缺省 Asia/Shanghai */
  timezone?: string | null;
  /** 所填是否已是标准时间（true 表示用户关闭夏令时扣减开关），缺省 false */
  isStandardTime?: boolean;
};

export type ResolvedBirthTime = {
  /** 最终用于排盘的公历日期与时刻（已扣夏令时并完成真太阳时修正） */
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  /** 扣夏令时之后、真太阳时修正之前的北京时间（用于年柱、月柱、起运等节气判定） */
  standard: {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
  };
  /** 本次实际扣减的夏令时分钟数（0 表示未扣减） */
  dstMinutes: number;
  /** 输入墙上时刻是否处于当地夏令时时段（决定 UI 是否展示开关） */
  dstInZone: boolean;
  /** 真太阳时修正秒数 */
  solarOffsetSeconds: number;
  /** 中文修正说明（含夏令时与真太阳时） */
  summary: string;
};

export function resolveBirthTime(input: ResolveBirthTimeInput): ResolvedBirthTime {
  const timezone = isChinaTimeZone(input.timezone) ? input.timezone : 'Asia/Shanghai';

  // 1. 农历（含闰月）转公历
  const solarBase =
    input.calendarType === 'lunar'
      ? lunarToSolarDate(input.birthDate)
      : {
          year: input.birthDate.year,
          month: input.birthDate.month,
          day: input.birthDate.day,
        };

  const wall: WallClock = {
    year: solarBase.year,
    month: solarBase.month,
    day: solarBase.day,
    hour: Number(input.birthTime.hour),
    minute: Number(input.birthTime.minute),
  };

  // 2. 夏令时（按城市时区判定，开关开启才扣减）
  const dstInZone = isDaylightSavingWallTime(wall, timezone);
  let dstMinutes = 0;
  if (dstInZone && input.isStandardTime !== true) {
    const resolved = resolveLocalWallTime(wall, timezone, { disambiguation: 'first' });
    const diff = resolved.offsetMinutes - CST_OFFSET_MINUTES;
    if (diff === 30 || diff === 60 || diff === 120) dstMinutes = diff;
  }

  const afterDstMs = wallClockAsUtcMs(wall) - dstMinutes * 60000;
  const afterDst = new Date(afterDstMs);
  const y1 = afterDst.getUTCFullYear();
  const m1 = afterDst.getUTCMonth() + 1;
  const d1 = afterDst.getUTCDate();
  const h1 = afterDst.getUTCHours();
  const min1 = afterDst.getUTCMinutes();

  // 3. 真太阳时（以东经 120° 为基准，跨日同步进位）
  const correction = buildSolarCorrection(input.longitude, y1, m1, d1);
  let y = y1;
  let m = m1;
  let d = d1;
  let h = h1;
  let min = min1;
  if (correction.applied) {
    const totalMinutes = h1 * 60 + min1 + Math.round(correction.offsetSeconds / 60);
    const shifted = new Date(Date.UTC(y1, m1 - 1, d1, 0, totalMinutes));
    y = shifted.getUTCFullYear();
    m = shifted.getUTCMonth() + 1;
    d = shifted.getUTCDate();
    h = shifted.getUTCHours();
    min = shifted.getUTCMinutes();
  }

  const parts: string[] = [];
  if (dstMinutes > 0) {
    parts.push(`已按夏令时扣减 ${dstMinutes} 分钟（${m1}月${d1}日 ${pad2(h1)}:${pad2(min1)}）`);
  } else if (dstInZone && input.isStandardTime === true) {
    parts.push('已关闭夏令时扣减，按所填标准时间排盘');
  }
  const solarSummary =
    correction.applied && correction.offsetSeconds !== 0
      ? correction.summary
      : '';
  if (solarSummary) {
    parts.push(`${solarSummary}修正后时间 ${y}年${m}月${d}日 ${pad2(h)}:${pad2(min)}`);
  }
  const summary =
    parts.length > 0
      ? parts.join('；')
      : '未做夏令时扣减或真太阳时修正，按所填时间排盘。';

  return {
    year: y,
    month: m,
    day: d,
    hour: h,
    minute: min,
    standard: { year: y1, month: m1, day: d1, hour: h1, minute: min1 },
    dstMinutes,
    dstInZone,
    solarOffsetSeconds: correction.applied ? correction.offsetSeconds : 0,
    summary,
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}
