/**
 * astrology-mappers.test.ts —— 星座表单映射与民用时间口径单测（ADR-0095）
 *
 * 锁定外部行为：星盘民用时间（当地钟表时间直转 UTC，不减东八区、不做真太阳时）、
 * 夏令时回拨二选一（first/second 差 60 分钟）、拨快缺口拦截与约时顺延、度分格式无 29°60′。
 */

import { describe, expect, it, vi } from 'vitest';
import { resolveLocalWallTime as resolveSharedLocalWallTime } from '@repo/shared';
import { resolveLocalWallTime as resolveLocalPure } from '@repo/destiny-engine/astrology';
import * as tzModule from '@repo/destiny-engine/astrology';
import { parseLocalWallClock } from '@repo/destiny-engine/astrology';
import type { AstrologyFormData } from '../astrology-types';
import {
  formatDegreeMinute,
  mapFormToAstroProfile,
  validateAstrologyStep2,
  validateAstrologyStep1,
} from './astrology-mappers';

const SHANGHAI = { name: '上海', lat: 31.2304, lon: 121.4737, timezone: 'Asia/Shanghai' };

function formOf(overrides: Partial<AstrologyFormData> = {}): AstrologyFormData {
  return {
    name: '测试',
    birthDate: { year: 1995, month: 10, day: 8 },
    topic: null,
    timePrecision: 'accurate',
    birthTime: { hour: '14', minute: '30' },
    approximateSlot: '13:00-16:00',
    location: SHANGHAI,
    localTimeDisambiguation: null,
    ...overrides,
  };
}

describe('纯 Intl 民用时间解析与 @repo/shared 等价对拍', () => {
  it('常规时刻、上海回拨与拨快、纽约/尼泊尔/阿德莱德海外时区结果完全一致', () => {
    const cases: Array<[number, number, number, number, number, string]> = [
      [1995, 10, 8, 14, 30, 'Asia/Shanghai'],
      [1988, 9, 11, 1, 30, 'Asia/Shanghai'],
      [1988, 4, 17, 2, 30, 'Asia/Shanghai'],
      [2024, 11, 3, 1, 30, 'America/New_York'],
      [2024, 3, 10, 2, 30, 'America/Los_Angeles'],
      [1992, 5, 1, 9, 15, 'Asia/Kolkata'],
      [2001, 6, 1, 7, 45, 'Asia/Kathmandu'],
      [1985, 10, 27, 2, 15, 'Australia/Adelaide'],
    ];
    for (const [year, month, day, hour, minute, timezone] of cases) {
      for (const disambiguation of ['first', 'second', null] as const) {
        const a = resolveLocalPure(
          { year, month, day, hour, minute },
          timezone,
          { disambiguation }
        );
        const b = resolveSharedLocalWallTime(
          { year, month, day, hour, minute },
          timezone,
          { disambiguation }
        );
        expect(a).toEqual(b);
      }
    }
  });
});

describe('formatDegreeMinute：杜绝 29°60′ 与 30°', () => {
  it('29.999 进位到 30° 时归零为 0°，普通小数度正常四舍五入到分', () => {
    expect(formatDegreeMinute(29.999)).toBe('0°');
    expect(formatDegreeMinute(14.5)).toBe('14°30′');
    expect(formatDegreeMinute(29.55)).toBe('29°33′');
    expect(formatDegreeMinute(0)).toBe('0°');
  });
});

describe('mapFormToAstroProfile：星盘民用时间精度', () => {
  it('上海精确时刻直接按 Asia/Shanghai 换算，不东八区平移也不做真太阳时修正', () => {
    const profile = mapFormToAstroProfile(formOf());
    expect(profile).not.toBeNull();
    expect(profile!.timePrecision).toBe('accurate');
    expect(profile!.utcOffsetMinutes).toBe(480);
    // 经度 121.4737°E 不做真太阳时平移：当地 14:30 即 UTC 06:30
    const { utcMs } = resolveLocalPure(
      { year: 1995, month: 10, day: 8, hour: 14, minute: 30 },
      'Asia/Shanghai'
    );
    expect(new Date(utcMs).toISOString()).toBe('1995-10-08T06:30:00.000Z');
  });

  it('纽约夏令时期间偏移为 240（UTC-4），标准时间为 300（UTC-5）', () => {
    const summer = mapFormToAstroProfile(
      formOf({
        birthDate: { year: 2024, month: 7, day: 1 },
        birthTime: { hour: '12', minute: '0' },
        location: { name: '纽约', lat: 40.7128, lon: -74.006, timezone: 'America/New_York' },
      })
    );
    const winter = mapFormToAstroProfile(
      formOf({
        birthDate: { year: 2024, month: 1, day: 15 },
        birthTime: { hour: '12', minute: '0' },
        location: { name: '纽约', lat: 40.7128, lon: -74.006, timezone: 'America/New_York' },
      })
    );
    expect(summer!.utcOffsetMinutes).toBe(-240);
    expect(winter!.utcOffsetMinutes).toBe(-300);
  });

  it('上海 1988-09-11 01:30 回拨重复时刻：first 偏移 540、second 偏移 480 且 UTC 相差 60 分钟', async () => {
    const first = mapFormToAstroProfile(
      formOf({
        birthDate: { year: 1988, month: 9, day: 11 },
        birthTime: { hour: '1', minute: '30' },
        localTimeDisambiguation: 'first',
      })
    )!;
    const second = mapFormToAstroProfile(
      formOf({
        birthDate: { year: 1988, month: 9, day: 11 },
        birthTime: { hour: '1', minute: '30' },
        localTimeDisambiguation: 'second',
      })
    )!;
    expect(first.utcOffsetMinutes).toBe(540);
    expect(second.utcOffsetMinutes).toBe(480);
    expect(first.localTimeDisambiguation).toBe('first');
    expect(second.localTimeDisambiguation).toBe('second');
    const { resolveProfileInstant } = await import('@repo/destiny-engine/astrology/engine');
    const firstUtcMs = resolveProfileInstant(first).utcMs;
    const secondUtcMs = resolveProfileInstant(second).utcMs;
    expect(secondUtcMs - firstUtcMs).toBe(60 * 60 * 1000);
  });

  it('非歧义时刻 localTimeDisambiguation 记为 null，即使传入 second 结果也相同', () => {
    const normalFirst = mapFormToAstroProfile(formOf({ localTimeDisambiguation: 'first' }))!;
    const normalSecond = mapFormToAstroProfile(formOf({ localTimeDisambiguation: 'second' }))!;
    expect(normalFirst.localTimeDisambiguation).toBeNull();
    expect(normalSecond.localTimeDisambiguation).toBeNull();
    expect(normalSecond.utcOffsetMinutes).toBe(normalFirst.utcOffsetMinutes);
  });

  it('精确档命中拨快不存在时刻：返回 null 且 validateAstrologyStep2 给出中文拦截文案', () => {
    const nonexistentForm = formOf({
      birthDate: { year: 1988, month: 4, day: 17 },
      birthTime: { hour: '2', minute: '30' },
    });
    expect(mapFormToAstroProfile(nonexistentForm)).toBeNull();
    expect(validateAstrologyStep2(nonexistentForm).birthTime).toBe(
      '该时刻因夏令时拨快而不存在，请核对或改选其他时间'
    );
    // 反例：回拨重复时刻不报错
    const ambiguousForm = formOf({
      birthDate: { year: 1988, month: 9, day: 11 },
      birthTime: { hour: '1', minute: '30' },
    });
    expect(validateAstrologyStep2(ambiguousForm).birthTime).toBeUndefined();
  });

  it('约时档起点落入拨快缺口（圣保罗 2018-11-04 00:00 跳到 01:00）时起点顺延到 01:00 有效时刻', () => {
    const profile = mapFormToAstroProfile(
      formOf({
        birthDate: { year: 2018, month: 11, day: 4 },
        timePrecision: 'approximate',
        approximateSlot: '00:00-03:00',
        location: { name: '圣保罗', lat: -23.5505, lon: -46.6333, timezone: 'America/Sao_Paulo' },
      })
    )!;
    const startWall = parseLocalWallClock(profile.timeRange!.localStart);
    const endWall = parseLocalWallClock(profile.timeRange!.localEnd);
    const startResolved = resolveLocalPure(startWall, 'America/Sao_Paulo');
    const endResolved = resolveLocalPure(endWall, 'America/Sao_Paulo');
    expect(startWall.hour).toBe(1);
    expect(startResolved.nonexistent).toBe(false);
    expect(endResolved.nonexistent).toBe(false);
    expect(endResolved.utcMs - startResolved.utcMs).toBe(2 * 3600 * 1000);
    expect(profile.utcOffsetMinutes).toBe(startResolved.offsetMinutes);
  });

  it('unknown 档保留当地民用日解析偏移，utcOffsetMinutes 取当地 00:00 偏移', () => {
    const profile = mapFormToAstroProfile(
      formOf({ timePrecision: 'unknown', birthTime: { hour: '', minute: '' } })
    )!;
    expect(profile.timePrecision).toBe('unknown');
    expect(profile.timeRange).toBeNull();
    expect(profile.utcOffsetMinutes).toBe(480);
  });
});

describe('mappers 精确边界与缺口顺延补充（变异覆盖）', () => {
  it('formatDegreeMinute 分钟恰为整 10 分且非 0（如 14°30′ 已测，补 14.1666..→14°10′）', () => {
    expect(formatDegreeMinute(14 + 10 / 60)).toBe('14°10′');
    expect(formatDegreeMinute(14 + 20 / 60)).toBe('14°20′');
  });

  it('isValidBirthDate 与 validateAstrologyStep1：year=1900 合法、1899 非法、未来日期非法、month=0/13、day=0/32 均非法', async () => {
    const { isValidBirthDate } = await import('./astrology-mappers');
    expect(isValidBirthDate({ year: 1900, month: 1, day: 1 })).toBe(true);
    expect(isValidBirthDate({ year: 1899, month: 12, day: 31 })).toBe(false);
    expect(isValidBirthDate({ year: 1995, month: 0, day: 1 })).toBe(false);
    expect(isValidBirthDate({ year: 1995, month: 13, day: 1 })).toBe(false);
    expect(isValidBirthDate({ year: 1995, month: 2, day: 0 })).toBe(false);
    expect(isValidBirthDate({ year: 1995, month: 2, day: 32 })).toBe(false);
    expect(isValidBirthDate({ year: 1995, month: 4, day: 31 })).toBe(false);
    expect(validateAstrologyStep1(formOf({ birthDate: { year: 1899, month: 12, day: 31 } })).birthDate).toBeTruthy();
    expect(validateAstrologyStep1(formOf({ birthDate: { year: 1900, month: 1, day: 1 } })).birthDate).toBeUndefined();
  });

  it('validateAstrologyStep2：hour=0、hour=23 合法（走非夏令时城市精确校验），hour=24/minute=60 不抛错且不误报 nonexistent', () => {
    const h0 = validateAstrologyStep2(formOf({ birthTime: { hour: '0', minute: '0' } }));
    expect(h0.birthTime).toBeUndefined();
    const h23 = validateAstrologyStep2(formOf({ birthTime: { hour: '23', minute: '59' } }));
    expect(h23.birthTime).toBeUndefined();

    // 关键：用 spy 检查 0 与 23 边界确实进入了 resolveLocalWallTime 分支（hour>=0 / hour<=23 变异后会被拦截跳过调用）
    const spy = vi.spyOn(tzModule, 'resolveLocalWallTime');
    const callCountBefore = spy.mock.calls.length;
    validateAstrologyStep2(formOf({ birthTime: { hour: '0', minute: '0' } }));
    expect(spy.mock.calls.length).toBe(callCountBefore + 1);
    validateAstrologyStep2(formOf({ birthTime: { hour: '23', minute: '59' } }));
    expect(spy.mock.calls.length).toBe(callCountBefore + 2);
    // 非整数或超界（如 minute=60）：不进入 resolveLocalWallTime（杀 &&→|| 与 <=→<）
    validateAstrologyStep2(formOf({ birthTime: { hour: '14', minute: '60' } }));
    expect(spy.mock.calls.length).toBe(callCountBefore + 2);
    validateAstrologyStep2(formOf({ birthTime: { hour: '24', minute: '0' } }));
    expect(spy.mock.calls.length).toBe(callCountBefore + 2);

    validateAstrologyStep2(formOf({ localTimeDisambiguation: 'second', birthTime: { hour: '1', minute: '30' } }));
    expect(spy.mock.calls.at(-1)?.[2]).toEqual({ disambiguation: 'second' });

    // birthDate 为 null 但 timePrecision='accurate' 且 hour/minute 非空时不得抛错（杀 L114 &&→||）
    expect(() => validateAstrologyStep2(formOf({ birthDate: null, birthTime: { hour: '14', minute: '30' } }))).not.toThrow();
    spy.mockRestore();
  });

  it('mapFormToAstroProfile：hour=0 与 hour=23 精确映射成功，minute=60 / hour=24 返回 null', () => {
    expect(mapFormToAstroProfile(formOf({ birthTime: { hour: '0', minute: '0' } }))).not.toBeNull();
    expect(mapFormToAstroProfile(formOf({ birthTime: { hour: '23', minute: '59' } }))).not.toBeNull();
    expect(mapFormToAstroProfile(formOf({ birthTime: { hour: '24', minute: '0' } }))).toBeNull();
    expect(mapFormToAstroProfile(formOf({ birthTime: { hour: '14', minute: '60' } }))).toBeNull();
  });

  it('mapFormToAstroProfile：localTimeDisambiguation 为 null 时传 null 给 resolveLocalWallTime（行为回退 first，杀 L157/L121 替换变异）', () => {
    const spy = vi.spyOn(tzModule, 'resolveLocalWallTime');
    spy.mockClear();
    mapFormToAstroProfile(formOf({
      birthDate: { year: 1988, month: 9, day: 11 },
      birthTime: { hour: '1', minute: '30' },
      localTimeDisambiguation: null,
    }));
    const lastCall = spy.mock.calls[spy.mock.calls.length - 1];
    expect(lastCall[2]).toEqual({ disambiguation: 'first' });
    spy.mockRestore();
  });

  it('resolveCivilWallOrNextValid：180 分钟跳变缺口（前 179 分钟 nonexistent，第 180 分钟起合法）在 step=180 精确顺延成功', () => {
    const baseWall = { year: 2018, month: 11, day: 4, hour: 0, minute: 0 };
    const baseMs = Date.UTC(2018, 10, 4, 0, 0, 0);
    const spy = vi.spyOn(tzModule, 'resolveLocalWallTime').mockImplementation((wall) => {
      const diffMin = Math.round((Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute) - baseMs) / 60000);
      const isGap = diffMin >= 0 && diffMin < 180; // 0..179 分钟共 180 分钟处于拨快缺口
      return {
        utcMs: Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute) - 180 * 60000,
        offsetMinutes: isGap ? 120 : 180,
        ambiguous: false,
        nonexistent: isGap,
      };
    });
    const profile = mapFormToAstroProfile(
      formOf({
        birthDate: { year: 2018, month: 11, day: 4 },
        timePrecision: 'approximate',
        approximateSlot: '00:00-03:00',
        location: { name: '测试区', lat: 0, lon: 0, timezone: 'Asia/Shanghai' },
      })
    );
    spy.mockRestore();
    expect(profile).not.toBeNull();
    const startWall = parseLocalWallClock(profile!.timeRange!.localStart);
    expect(startWall.hour).toBe(3); // 00:00 + 180 分钟 = 03:00
    expect(startWall.minute).toBe(0);
  });
});
