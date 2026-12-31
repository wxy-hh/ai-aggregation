/**
 * form-profile 单测：表单 → 出生档案的换算是网页与安卓共用的唯一实现（ADR-0098）。
 */
import { describe, expect, it, vi } from 'vitest';
import * as tzModule from './timezone';
import { parseLocalWallClock } from './timezone';
import { APPROXIMATE_SLOTS, formatUtcOffset, mapFormToAstroProfile, type AstroFormInput } from './form-profile';

function form(patch: Partial<AstroFormInput> = {}): AstroFormInput {
  return {
    name: ' 周屿 ',
    birthDate: { year: 1995, month: 10, day: 8 },
    timePrecision: 'accurate',
    birthTime: { hour: '14', minute: '30' },
    approximateSlot: '',
    location: { name: '上海市', lat: 31.23, lon: 121.47, timezone: 'Asia/Shanghai' },
    localTimeDisambiguation: null,
    ...patch,
  };
}

describe('mapFormToAstroProfile', () => {
  it('准确档：按当地民用时间给出偏移', () => {
    const profile = mapFormToAstroProfile(form());
    expect(profile).toMatchObject({
      name: '周屿',
      timePrecision: 'accurate',
      birthTime: { hour: 14, minute: 30 },
      timeRange: null,
      utcOffsetMinutes: 480,
      tzdbVersion: 'browser-intl',
    });
  });

  it('宿主可以指定 tzdbVersion', () => {
    expect(mapFormToAstroProfile(form(), { tzdbVersion: 'android-intl' })?.tzdbVersion).toBe('android-intl');
  });

  it('大约档：每个时段给出含起点不含终点的区间，末段到次日零时', () => {
    const last = APPROXIMATE_SLOTS[APPROXIMATE_SLOTS.length - 1].value;
    const profile = mapFormToAstroProfile(form({ timePrecision: 'approximate', approximateSlot: last }));
    expect(profile?.birthTime).toBeNull();
    expect(profile?.timeRange).toEqual({
      localStart: '1995-10-08T21:00:00+08:00',
      localEnd: '1995-10-09T00:00:00+08:00',
      timezone: 'Asia/Shanghai',
    });
  });

  it('不知道档：不带任何时刻', () => {
    const profile = mapFormToAstroProfile(form({ timePrecision: 'unknown' }));
    expect(profile).toMatchObject({ timePrecision: 'unknown', birthTime: null, timeRange: null });
  });

  it('反例：夏令时拨快缺口、缺城市、未知时段都返回 null', () => {
    expect(
      mapFormToAstroProfile(
        form({ birthDate: { year: 1991, month: 4, day: 14 }, birthTime: { hour: '2', minute: '30' } })
      )
    ).toBeNull();
    expect(mapFormToAstroProfile(form({ location: { name: '', lat: null, lon: null, timezone: null } }))).toBeNull();
    expect(mapFormToAstroProfile(form({ timePrecision: 'approximate', approximateSlot: '13:00-16:00' }))).toBeNull();
  });

  it('夏令时回拨的重复时刻按选择取第一次或第二次', () => {
    const repeated = { birthDate: { year: 1991, month: 9, day: 15 }, birthTime: { hour: '1', minute: '30' } };
    expect(mapFormToAstroProfile(form({ ...repeated, localTimeDisambiguation: 'first' }))?.utcOffsetMinutes).toBe(540);
    expect(mapFormToAstroProfile(form({ ...repeated, localTimeDisambiguation: 'second' }))?.utcOffsetMinutes).toBe(480);
  });
});

describe('formatUtcOffset', () => {
  it('整点与半点偏移', () => {
    expect(formatUtcOffset(540)).toBe('UTC+9');
    expect(formatUtcOffset(-210)).toBe('UTC-3:30');
  });
});

describe('换算内部对时区解析的调用口径', () => {
  it('mapFormToAstroProfile：localTimeDisambiguation 为 null 时传 null 给 resolveLocalWallTime（行为回退 first，杀 L157/L121 替换变异）', () => {
    const spy = vi.spyOn(tzModule, 'resolveLocalWallTime');
    spy.mockClear();
    mapFormToAstroProfile(form({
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
      form({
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
