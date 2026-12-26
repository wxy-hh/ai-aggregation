import { describe, expect, it } from 'vitest';
import {
  isDaylightSavingWallTime,
  isChinaTimeZone,
  resolveBirthTime,
} from '../birthplace/birth-time';

describe('公用出生时间换算（ADR-0092）', () => {
  it('1988-04-17（1988 年夏令时起始日）：上海扣减 60 分钟，香港不扣减', () => {
    const wall = { year: 1988, month: 4, day: 17, hour: 12, minute: 0 };
    expect(isDaylightSavingWallTime(wall, 'Asia/Shanghai')).toBe(true);
    expect(isDaylightSavingWallTime(wall, 'Asia/Hong_Kong')).toBe(false);

    const sh = resolveBirthTime({
      calendarType: 'solar',
      birthDate: { year: 1988, month: 4, day: 17 },
      birthTime: { hour: '12', minute: '00' },
      longitude: null,
      timezone: 'Asia/Shanghai',
    });
    expect(sh.dstMinutes).toBe(60);
    expect(sh.hour).toBe(11);

    const hk = resolveBirthTime({
      calendarType: 'solar',
      birthDate: { year: 1988, month: 4, day: 17 },
      birthTime: { hour: '12', minute: '00' },
      longitude: null,
      timezone: 'Asia/Hong_Kong',
    });
    expect(hk.dstMinutes).toBe(0);
    expect(hk.hour).toBe(12);
  });

  it('1986 前拨缺口（05-04 02:30 不存在的时刻）按标准时间处理，扣减开关可纠正回拨重复时刻', () => {
    // 1991-09-15 是夏令时结束日（回拨），01:30 重复两次，取第一次（偏移 +09 可扣减）
    const wall = { year: 1991, month: 9, day: 15, hour: 1, minute: 30 };
    expect(isDaylightSavingWallTime(wall, 'Asia/Shanghai')).toBe(true);
    const closed = resolveBirthTime({
      calendarType: 'solar',
      birthDate: { year: 1991, month: 9, day: 15 },
      birthTime: { hour: '01', minute: '30' },
      longitude: null,
      timezone: 'Asia/Shanghai',
      isStandardTime: true,
    });
    expect(closed.dstMinutes).toBe(0);
    expect(closed.hour).toBe(1);

    // 前拨缺口 1986-05-04 02:30 不存在：按跳变前标准偏移 +08 处理，不额外扣减
    const gap = resolveBirthTime({
      calendarType: 'solar',
      birthDate: { year: 1986, month: 5, day: 4 },
      birthTime: { hour: '02', minute: '30' },
      longitude: null,
      timezone: 'Asia/Shanghai',
    });
    expect(gap.hour).toBe(2);
    expect(gap.minute).toBe(30);
  });

  it('1945 年上海（非 1986–1991 年）按 tzdb 判定为夏令时扣减 60 分钟', () => {
    const res = resolveBirthTime({
      calendarType: 'solar',
      birthDate: { year: 1945, month: 6, day: 1 },
      birthTime: { hour: '12', minute: '00' },
      longitude: null,
      timezone: 'Asia/Shanghai',
    });
    expect(res.dstInZone).toBe(true);
    expect(res.dstMinutes).toBe(60);
    expect(res.hour).toBe(11);
  });

  it('1900 年地方平时（+08:05:43）不当作夏令时扣减', () => {
    const res = resolveBirthTime({
      calendarType: 'solar',
      birthDate: { year: 1900, month: 6, day: 1 },
      birthTime: { hour: '12', minute: '00' },
      longitude: null,
      timezone: 'Asia/Shanghai',
    });
    expect(res.dstInZone).toBe(false);
    expect(res.dstMinutes).toBe(0);
    expect(res.hour).toBe(12);
  });

  it('isStandardTime=true 时关闭扣减；缺省（false）时默认扣减，说明文案写明分钟数', () => {
    const base = {
      calendarType: 'solar' as const,
      birthDate: { year: 1988, month: 7, day: 1 },
      birthTime: { hour: '12', minute: '00' },
      longitude: 116.4,
      timezone: 'Asia/Shanghai',
    };
    const def = resolveBirthTime(base);
    expect(def.dstMinutes).toBe(60);
    expect(def.summary).toContain('夏令时');
    expect(def.summary).toContain('60');
    expect(def.summary).toContain('真太阳时');

    const std = resolveBirthTime({ ...base, isStandardTime: true });
    expect(std.dstMinutes).toBe(0);
    expect(std.summary).toContain('关闭夏令时');
  });

  it('农历生辰先转公历再判定夏令时：1988 农历五月十七（公历 06-30）在夏令时内', () => {
    const res = resolveBirthTime({
      calendarType: 'lunar',
      birthDate: { year: 1988, month: 5, day: 17 },
      birthTime: { hour: '12', minute: '00' },
      longitude: null,
      timezone: 'Asia/Shanghai',
    });
    // 1988 农历五月十七 = 公历 1988-06-30，在夏令时内
    expect(res.dstInZone).toBe(true);
    expect(res.dstMinutes).toBe(60);
  });

  it('乌鲁木齐 00:30 真太阳时跨到前一日并同步进位日期', () => {
    const res = resolveBirthTime({
      calendarType: 'solar',
      birthDate: { year: 1990, month: 5, day: 15 },
      birthTime: { hour: '00', minute: '30' },
      longitude: 87.62,
      timezone: 'Asia/Shanghai',
    });
    expect(res.day).toBe(14);
    expect(res.month).toBe(5);
    expect(res.hour).toBe(21);
  });

  it('非中国四个时区参数被拒绝（isChinaTimeZone）', () => {
    expect(isChinaTimeZone('Asia/Shanghai')).toBe(true);
    expect(isChinaTimeZone('America/New_York')).toBe(false);
    expect(isChinaTimeZone('UTC')).toBe(false);
  });
});
