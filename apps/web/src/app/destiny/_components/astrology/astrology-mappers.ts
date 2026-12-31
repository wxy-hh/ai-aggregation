/**
 * astrology-mappers.ts —— 星座寰宇表单的分步校验与度分格式
 *
 * 表单 → 出生档案的换算在 @repo/destiny-engine/astrology/form-profile，网页与安卓共用（ADR-0098）。
 *
 * 校验规则（设计文档 §6.3 表单即时反馈）：
 * - 阳历出生日期必填；非法/未来日期即时在字段下反馈，不阻断骨架
 * - 出生城市必须精确选中（经纬度与 IANA 时区齐全），模糊文本不允许提交
 * - 时间精度仅三档；时间选择器不默认当前时刻、12:00 或任何推测值
 */

import { resolveLocalWallTime, utcOffsetMinutesAt } from '@repo/destiny-engine/astrology';
import { isValidBirthDate } from '@repo/destiny-engine/astrology/form-profile';
import type { AstrologyFormData } from '../astrology-types';

/** 小数度 → 度分格式：14.5 → 14°30′（结果页与深度区共用）；29.999 进位满 30° 时归零为 0°，杜绝 29°60′ */
export function formatDegreeMinute(deg: number): string {
  const normalized = ((deg % 30) + 30) % 30;
  const totalMinutes = Math.round(normalized * 60);
  const wrapped = totalMinutes >= 30 * 60 ? 0 : totalMinutes;
  const d = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return m === 0 ? `${d}°` : `${d}°${String(m).padStart(2, '0')}′`;
}

/** 某时刻某 IANA 时区的 UTC 偏移（分钟）：浏览器 Intl 自带历史 tzdb（含历史夏令时） */
export function utcOffsetMinutesFor(timezone: string, at: Date): number {
  return utcOffsetMinutesAt(timezone, at);
}

/** 第一步校验：日期必填且合法 */
export function validateAstrologyStep1(formData: AstrologyFormData): Partial<Record<string, string>> {
  const errors: Partial<Record<string, string>> = {};
  if (!formData.birthDate) {
    errors.birthDate = '请选择阳历出生日期';
  } else if (!isValidBirthDate(formData.birthDate)) {
    errors.birthDate = '日期无效或晚于今天，请检查后重选';
  }
  return errors;
}

/** 第二步校验：按时间精度分档；城市必须精确选中 */
export function validateAstrologyStep2(formData: AstrologyFormData): Partial<Record<string, string>> {
  const errors: Partial<Record<string, string>> = {};
  if (formData.timePrecision === 'accurate') {
    if (formData.birthTime.hour === '' || formData.birthTime.minute === '') {
      errors.birthTime = '请选择出生时刻（时与分）';
    } else if (isValidBirthDate(formData.birthDate) && formData.location.timezone) {
      const hour = Number(formData.birthTime.hour);
      const minute = Number(formData.birthTime.minute);
      if (Number.isInteger(hour) && Number.isInteger(minute) && hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
        // 口径对齐 ADR-0095 第 4 条：夏令时回拨重复时刻默认按第一次出现换算，仅拨快不存在的时刻拦截提交
        const effectiveDisambiguation: 'first' | 'second' = formData.localTimeDisambiguation === 'second' ? 'second' : 'first';
        const res = resolveLocalWallTime(
          { ...formData.birthDate!, hour, minute },
          formData.location.timezone,
          { disambiguation: effectiveDisambiguation }
        );
        if (res.nonexistent) {
          errors.birthTime = '该时刻因夏令时拨快而不存在，请核对或改选其他时间';
        }
      }
    }
  } else if (formData.timePrecision === 'approximate') {
    if (!formData.approximateSlot) {
      errors.approximateSlot = '请选择一个大约时段';
    }
  }
  if (!formData.location.name || formData.location.lat === null || formData.location.lon === null || !formData.location.timezone) {
    errors.location = '请从候选列表中精确选择出生城市';
  }
  return errors;
}
