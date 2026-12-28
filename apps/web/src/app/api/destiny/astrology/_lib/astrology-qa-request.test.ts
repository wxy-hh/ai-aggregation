/**
 * astrology-qa-request.test.ts —— 星语问答请求 schema（ADR-0095 第 16 条 / spec D9）
 *
 * 生辰字段与首屏 AstrologyReportRequestSchema 完全同源；禁止前端上传 facts/report/modules。
 */

import { describe, expect, it } from 'vitest';
import { AstrologyQaRequestSchema } from './astrology-qa-request';

const BIRTH = {
  name: '小宇',
  birthDate: { year: 1995, month: 10, day: 8 },
  topic: 'love' as const,
  timePrecision: 'accurate' as const,
  birthTime: { hour: '14', minute: '30' },
  approximateSlot: '',
  location: { name: '上海', lat: 31.2304, lon: 121.4737, timezone: 'Asia/Shanghai' },
  localTimeDisambiguation: 'first' as const,
};

describe('AstrologyQaRequestSchema', () => {
  it('接受原始生辰 + question，history 缺省补空数组、topic/歧义缺省补齐', () => {
    const r = AstrologyQaRequestSchema.safeParse({ ...BIRTH, question: '我在关系里需要什么？' });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.question).toBe('我在关系里需要什么？');
      expect(r.data.history).toEqual([]);
      expect(r.data.topic).toBe('love');
      expect(r.data.localTimeDisambiguation).toBe('first');
    }
  });

  it('拒绝前端上传 report / facts / modules 字段（strict）', () => {
    for (const extra of [{ report: {} }, { facts: {} }, { modules: [] }]) {
      const r = AstrologyQaRequestSchema.safeParse({ ...BIRTH, question: '你好', ...extra });
      expect(r.success).toBe(false);
    }
  });

  it('question 长度 1–200：空串或全空白、201 字均拒绝', () => {
    expect(AstrologyQaRequestSchema.safeParse({ ...BIRTH, question: '   ' }).success).toBe(false);
    expect(AstrologyQaRequestSchema.safeParse({ ...BIRTH, question: 'a'.repeat(201) }).success).toBe(false);
    expect(AstrologyQaRequestSchema.safeParse({ ...BIRTH, question: 'a'.repeat(200) }).success).toBe(true);
  });

  it('history 最多 20 条 {role, content}，单条非空且 ≤2000 字、拒多余键', () => {
    const okItem = { role: 'user' as const, content: '你好' };
    expect(
      AstrologyQaRequestSchema.safeParse({ ...BIRTH, question: '接着问', history: Array(20).fill(okItem) }).success
    ).toBe(true);
    expect(
      AstrologyQaRequestSchema.safeParse({ ...BIRTH, question: '接着问', history: Array(21).fill(okItem) }).success
    ).toBe(false);
    expect(
      AstrologyQaRequestSchema.safeParse({
        ...BIRTH,
        question: '接着问',
        history: [{ role: 'user', content: 'x'.repeat(2001) }],
      }).success
    ).toBe(false);
    expect(
      AstrologyQaRequestSchema.safeParse({
        ...BIRTH,
        question: '接着问',
        history: [{ role: 'user', content: 'hi', extra: 1 }],
      }).success
    ).toBe(false);
    expect(
      AstrologyQaRequestSchema.safeParse({
        ...BIRTH,
        question: '接着问',
        history: [{ role: 'system', content: 'hi' }],
      }).success
    ).toBe(false);
  });

  it('复用首屏生辰校验：非法城市时区或不完整精确时刻拒绝', () => {
    const badTz = { ...BIRTH, question: '问', location: { ...BIRTH.location, timezone: 'Not/AZone' } };
    expect(AstrologyQaRequestSchema.safeParse(badTz).success).toBe(false);
    const badTime = { ...BIRTH, question: '问', birthTime: { hour: '25', minute: '00' } };
    expect(AstrologyQaRequestSchema.safeParse(badTime).success).toBe(false);
  });
});
