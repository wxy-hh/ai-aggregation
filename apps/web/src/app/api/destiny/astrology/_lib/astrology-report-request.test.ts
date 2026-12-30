/**
 * astrology-report-request.test.ts —— 首屏与追问共用出生请求 Schema 测试（ADR-0095）
 */

import { describe, expect, it } from 'vitest';
import { resolveLocalWallTime } from '@repo/destiny-engine/astrology';
import {
  computeChartFactsAt,
  resolveProfileInstant,
} from '@repo/destiny-engine/astrology/engine';
import {
  AstrologyBirthRequestSchema,
  AstrologyReportRequestError,
  AstrologyReportRequestSchema,
  buildProfileFromRequestBody,
} from './astrology-report-request';

const SHANGHAI = { name: '上海', lat: 31.2304, lon: 121.4737, timezone: 'Asia/Shanghai' };

function validBody(overrides: Record<string, unknown> = {}) {
  return {
    name: '小明',
    birthDate: { year: 1995, month: 10, day: 8 },
    topic: null,
    timePrecision: 'accurate',
    birthTime: { hour: '14', minute: '30' },
    approximateSlot: '',
    location: SHANGHAI,
    ...overrides,
  };
}

describe('共用出生请求 Schema：字段与 .strict() 拦截', () => {
  it('默认 localTimeDisambiguation 为 first，别名 AstrologyBirthRequestSchema 同源', () => {
    const parsed = AstrologyReportRequestSchema.parse(validBody());
    expect(parsed.localTimeDisambiguation).toBe('first');
    expect(AstrologyBirthRequestSchema.parse(validBody()).localTimeDisambiguation).toBe('first');
    expect(AstrologyReportRequestSchema.parse(validBody({ localTimeDisambiguation: 'second' })).localTimeDisambiguation).toBe('second');
    expect(AstrologyReportRequestSchema.parse(validBody({ localTimeDisambiguation: null })).localTimeDisambiguation).toBe('first');
  });

  it('精确档时刻边界与单字段留空校验：0 时与 23 时合法，hour 或 minute 单独为空均拒绝', () => {
    expect(AstrologyReportRequestSchema.safeParse(validBody({ birthTime: { hour: '0', minute: '0' } })).success).toBe(true);
    expect(AstrologyReportRequestSchema.safeParse(validBody({ birthTime: { hour: '23', minute: '59' } })).success).toBe(true);
    expect(AstrologyReportRequestSchema.safeParse(validBody({ birthTime: { hour: '', minute: '30' } })).success).toBe(false);
    expect(AstrologyReportRequestSchema.safeParse(validBody({ birthTime: { hour: '12', minute: '' } })).success).toBe(false);
    expect(AstrologyReportRequestSchema.safeParse(validBody({ birthTime: { hour: '24', minute: '0' } })).success).toBe(false);
  });

  it('拒绝上传 facts / report / modules 等未知顶层字段，正反双态对照', () => {
    const clean = AstrologyReportRequestSchema.safeParse(validBody());
    expect(clean.success).toBe(true);
    for (const extra of ['facts', 'report', 'modules', 'chartFacts']) {
      const rejected = AstrologyReportRequestSchema.safeParse(validBody({ [extra]: { fake: 1 } }));
      expect(rejected.success).toBe(false);
    }
  });

  it('非歧义时刻传 localTimeDisambiguation=second 不报错且结果与 first 相同', () => {
    const first = buildProfileFromRequestBody(
      AstrologyReportRequestSchema.parse(validBody({ localTimeDisambiguation: 'first' }))
    );
    const second = buildProfileFromRequestBody(
      AstrologyReportRequestSchema.parse(validBody({ localTimeDisambiguation: 'second' }))
    );
    expect(resolveProfileInstant(first).utcMs).toBe(resolveProfileInstant(second).utcMs);
    expect(first.localTimeDisambiguation).toBeNull();
  });
});

describe('buildProfileFromRequestBody：夏令时与民用时间口径', () => {
  it('上海 1988-09-11 01:30 回拨重复时刻：first 与 second 相差恰 60 分钟，星盘 ASC 随之改变', () => {
    const first = buildProfileFromRequestBody(
      AstrologyReportRequestSchema.parse(
        validBody({
          birthDate: { year: 1988, month: 9, day: 11 },
          birthTime: { hour: '1', minute: '30' },
          localTimeDisambiguation: 'first',
        })
      )
    );
    const second = buildProfileFromRequestBody(
      AstrologyReportRequestSchema.parse(
        validBody({
          birthDate: { year: 1988, month: 9, day: 11 },
          birthTime: { hour: '1', minute: '30' },
          localTimeDisambiguation: 'second',
        })
      )
    );
    const firstRes = resolveProfileInstant(first);
    const secondRes = resolveProfileInstant(second);
    expect(secondRes.utcMs - firstRes.utcMs).toBe(3600000);
    expect(firstRes.offsetMinutes).toBe(540);
    expect(secondRes.offsetMinutes).toBe(480);
    expect(first.localTimeDisambiguation).toBe('first');
    expect(second.localTimeDisambiguation).toBe('second');

    const at = new Date('2026-09-20T00:00:00.000Z');
    const chartFirst = computeChartFactsAt(first, at);
    const chartSecond = computeChartFactsAt(second, at);
    expect(chartFirst.angles.ascendant.longitude).not.toBe(chartSecond.angles.ascendant.longitude);
  });

  it('上海 1988-04-17 02:30 拨快不存在时刻：抛 AstrologyReportRequestError（中文提示）', () => {
    const parsed = AstrologyReportRequestSchema.parse(
      validBody({
        birthDate: { year: 1988, month: 4, day: 17 },
        birthTime: { hour: '2', minute: '30' },
      })
    );
    expect(() => buildProfileFromRequestBody(parsed)).toThrowError(AstrologyReportRequestError);
    expect(() => buildProfileFromRequestBody(parsed)).toThrow('该出生时刻因夏令时拨快而不存在，请核对或改选其他时间');
  });

  it('0 时与 23 点拨快缺口样本（阿尔及尔 1977-05-06 00:15 与 1971-04-25 23:15）均抛 AstrologyReportRequestError', () => {
    const g0 = AstrologyReportRequestSchema.safeParse(
      validBody({
        birthDate: { year: 1977, month: 5, day: 6 },
        birthTime: { hour: '0', minute: '15' },
        location: { name: '阿尔及尔', lat: 36.7538, lon: 3.0588, timezone: 'Africa/Algiers' },
      })
    );
    expect(g0.success).toBe(true);
    if (g0.success) expect(() => buildProfileFromRequestBody(g0.data)).toThrow('夏令时拨快而不存在');

    const g23 = AstrologyReportRequestSchema.safeParse(
      validBody({
        birthDate: { year: 1971, month: 4, day: 25 },
        birthTime: { hour: '23', minute: '15' },
        location: { name: '阿尔及尔', lat: 36.7538, lon: 3.0588, timezone: 'Africa/Algiers' },
      })
    );
    expect(g23.success).toBe(true);
    if (g23.success) expect(() => buildProfileFromRequestBody(g23.data)).toThrow('夏令时拨快而不存在');
  });

  it('海外与跨日民用时间：纽约夏令时偏移 -240，未知档窗口为当地民用日', () => {
    const nyProfile = buildProfileFromRequestBody(
      AstrologyReportRequestSchema.parse(
        validBody({
          birthDate: { year: 2024, month: 7, day: 1 },
          birthTime: { hour: '12', minute: '0' },
          location: { name: '纽约', lat: 40.7128, lon: -74.006, timezone: 'America/New_York' },
        })
      )
    );
    expect(nyProfile.utcOffsetMinutes).toBe(-240);
    expect(resolveProfileInstant(nyProfile).utcMs).toBe(
      Date.UTC(2024, 6, 1, 16, 0, 0)
    );

    const unknownProfile = buildProfileFromRequestBody(
      AstrologyReportRequestSchema.parse(
        validBody({
          birthDate: { year: 1995, month: 10, day: 10 },
          timePrecision: 'unknown',
          birthTime: { hour: '', minute: '' },
        })
      )
    );
    expect(unknownProfile.utcOffsetMinutes).toBe(480);
    const localMidnight = resolveLocalWallTime(
      { year: 1995, month: 10, day: 10, hour: 0, minute: 0 },
      'Asia/Shanghai'
    );
    const nextMidnight = resolveLocalWallTime(
      { year: 1995, month: 10, day: 11, hour: 0, minute: 0 },
      'Asia/Shanghai'
    );
    // unknown 档民用日由 chart-engine.resolveProfileCivilDay 按 timezone + birthDate 计算
    expect(nextMidnight.utcMs - localMidnight.utcMs).toBe(86400000);
  });
});
