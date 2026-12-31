/**
 * 星座寰宇表单 → 出生档案（AstroBirthProfile）的换算。
 *
 * 口径唯一性：网页表单、报告路由与安卓引擎共用这一份（ADR-0098）——时区偏移、历史夏令时、
 * 约时区间与夏令时歧义的选择只允许有一处实现。不引用服务端专用的星历内核。
 */
import { resolveLocalWallTime, type WallClock } from './timezone';
import type { AstroBirthProfile, TimePrecision } from './chart-facts';

/** 换算需要的表单字段 */
export type AstroFormInput = {
  name: string;
  /** 阳历出生日期；null 表示未填 */
  birthDate: { year: number; month: number; day: number } | null;
  /** 出生时间精度：准确到分钟 / 大约时段 / 完全未知 */
  timePrecision: TimePrecision;
  /** 准确时间（accurate 档必填） */
  birthTime: { hour: string; minute: string };
  /** 大约时段（approximate 档必填），取 APPROXIMATE_SLOTS 的 value */
  approximateSlot: string;
  /** 出生城市（经纬度与 IANA 时区齐全） */
  location: { name: string; lat: number | null; lon: number | null; timezone: string | null };
  /** 夏令时回拨重复时刻的二选一：默认第一次 */
  localTimeDisambiguation?: 'first' | 'second' | null;
};

/** 约时时段选项：三小时粒度八段（含起点，不含终点；§6.3「可计算的时间区间」） */
export const APPROXIMATE_SLOTS: Array<{ value: string; label: string; rangeHint: string }> = [
  { value: '00:00-03:00', label: '00:00–03:00', rangeHint: '00:00 至 02:59' },
  { value: '03:00-06:00', label: '03:00–06:00', rangeHint: '03:00 至 05:59' },
  { value: '06:00-09:00', label: '06:00–09:00', rangeHint: '06:00 至 08:59' },
  { value: '09:00-12:00', label: '09:00–12:00', rangeHint: '09:00 至 11:59' },
  { value: '12:00-15:00', label: '12:00–15:00', rangeHint: '12:00 至 14:59' },
  { value: '15:00-18:00', label: '15:00–18:00', rangeHint: '15:00 至 17:59' },
  { value: '18:00-21:00', label: '18:00–21:00', rangeHint: '18:00 至 20:59' },
  { value: '21:00-24:00', label: '21:00–24:00', rangeHint: '21:00 至 23:59' },
];

/** 解析当地民用时刻；若落在夏令时拨快缺口，顺延到拨快后首个真实存在的分钟（不抛错，供约时区间使用） */
function resolveCivilWallOrNextValid(
  wall: WallClock,
  timezone: string,
  disambiguation: 'first' | 'second' | null
): { utcMs: number; offsetMinutes: number; ambiguous: boolean; wall: WallClock } {
  const first = resolveLocalWallTime(wall, timezone, { disambiguation });
  if (!first.nonexistent) {
    return { ...first, wall };
  }
  // 以原分钟整数为基准逐分钟后移，直到找到第一个非缺口民用时刻（上限 180 分钟覆盖常见跳变）
  const baseMs = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, 0);
  for (let step = 1; step <= 180; step++) {
    const next = new Date(baseMs + step * 60000);
    const candidate: WallClock = {
      year: next.getUTCFullYear(),
      month: next.getUTCMonth() + 1,
      day: next.getUTCDate(),
      hour: next.getUTCHours(),
      minute: next.getUTCMinutes(),
    };
    const resolved = resolveLocalWallTime(candidate, timezone, { disambiguation });
    if (!resolved.nonexistent) {
      return { ...resolved, wall: candidate };
    }
  }
  return { ...first, wall };
}

/** UTC 偏移分钟 → 可读串（如 UTC+8 / UTC-4） */
export function formatUtcOffset(offsetMinutes: number): string {
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return m === 0 ? `UTC${sign}${h}` : `UTC${sign}${h}:${String(m).padStart(2, '0')}`;
}

/** 日期合法性：年月日范围、当月天数、非未来日期 */
export function isValidBirthDate(date: { year: number; month: number; day: number } | null): boolean {
  if (!date) return false;
  const { year, month, day } = date;
  const currentYear = new Date().getFullYear();
  if (year < 1900 || year > currentYear) return false;
  if (month < 1 || month > 12) return false;
  const dim = new Date(year, month, 0).getDate();
  if (day < 1 || day > dim) return false;
  const d = new Date(year, month - 1, day);
  const today = new Date();
  today.setHours(23, 59, 59, 999);
  return d.getTime() <= today.getTime();
}

/** 分钟偏移 → ISO 时区后缀（如 +08:00） */
function isoOffset(offsetMinutes: number): string {
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 表单 → 出生档案（唯一真值接缝的输入）；校验未过返回 null */
export function mapFormToAstroProfile(
  formData: AstroFormInput,
  options: { tzdbVersion?: string } = {}
): AstroBirthProfile | null {
  if (!isValidBirthDate(formData.birthDate)) return null;
  const { year, month, day } = formData.birthDate!;
  const { name, location } = formData;
  if (location.lat === null || location.lon === null || !location.timezone) return null;

  const disambiguation = formData.localTimeDisambiguation || 'first';

  const base = {
    name: name.trim() || null,
    birthDate: { year, month, day },
    city: location.name,
    latitude: location.lat,
    longitude: location.lon,
    timezone: location.timezone,
    tzdbVersion: options.tzdbVersion ?? 'browser-intl',
  };

  if (formData.timePrecision === 'accurate') {
    const hour = Number(formData.birthTime.hour);
    const minute = Number(formData.birthTime.minute);
    if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      return null;
    }
    const wall: WallClock = { year, month, day, hour, minute };
    const resolved = resolveLocalWallTime(wall, location.timezone, { disambiguation });
    if (resolved.nonexistent) return null;
    return {
      ...base,
      timePrecision: 'accurate',
      birthTime: { hour, minute },
      timeRange: null,
      utcOffsetMinutes: resolved.offsetMinutes,
      localTimeDisambiguation: resolved.ambiguous ? disambiguation : null,
    };
  }

  if (formData.timePrecision === 'approximate') {
    const slot = APPROXIMATE_SLOTS.find((s) => s.value === formData.approximateSlot);
    if (!slot) return null;
    const [startStr, endStr] = slot.value.split('-');
    const [sh, sm] = startStr.split(':').map(Number);
    const nextDay = new Date(Date.UTC(year, month - 1, day + 1));
    const endWallInput: WallClock =
      endStr === '24:00'
        ? { year: nextDay.getUTCFullYear(), month: nextDay.getUTCMonth() + 1, day: nextDay.getUTCDate(), hour: 0, minute: 0 }
        : (() => {
            const [eh, em] = endStr.split(':').map(Number);
            return { year, month, day, hour: eh, minute: em };
          })();
    const startRes = resolveCivilWallOrNextValid({ year, month, day, hour: sh, minute: sm }, location.timezone, disambiguation);
    const endRes = resolveCivilWallOrNextValid(endWallInput, location.timezone, disambiguation);
    const toIso = (w: WallClock, offsetMinutes: number) =>
      `${w.year}-${pad2(w.month)}-${pad2(w.day)}T${pad2(w.hour)}:${pad2(w.minute)}:00${isoOffset(offsetMinutes)}`;
    return {
      ...base,
      timePrecision: 'approximate',
      birthTime: null,
      timeRange: {
        localStart: toIso(startRes.wall, startRes.offsetMinutes),
        localEnd: toIso(endRes.wall, endRes.offsetMinutes),
        timezone: location.timezone,
      },
      utcOffsetMinutes: startRes.offsetMinutes,
      localTimeDisambiguation: startRes.ambiguous ? disambiguation : null,
    };
  }

  // 完全未知：不填任何单独时刻，区间由引擎按当地民用日 [00:00, 次日 00:00) 展开
  const midnight = resolveCivilWallOrNextValid({ year, month, day, hour: 0, minute: 0 }, location.timezone, disambiguation);
  return {
    ...base,
    timePrecision: 'unknown',
    birthTime: null,
    timeRange: null,
    utcOffsetMinutes: midnight.offsetMinutes,
    localTimeDisambiguation: midnight.ambiguous ? disambiguation : null,
  };
}
