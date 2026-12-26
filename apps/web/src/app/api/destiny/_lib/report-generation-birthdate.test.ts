import { describe, expect, it, vi, beforeEach } from 'vitest';
import { z } from 'zod';

const mocks = vi.hoisted(() => ({
  withAuth: vi.fn(),
  createSseResponse: vi.fn(),
  billingErrorResponse: vi.fn(),
}));

vi.mock('@/lib/api/with-auth', () => ({ withAuth: mocks.withAuth }));
vi.mock('@/lib/utils/sse', () => ({ createSseResponse: mocks.createSseResponse }));
vi.mock('@/lib/billing/billing-errors', async () => {
  const actual = await vi.importActual<typeof import('@/lib/billing/billing-errors')>(
    '@/lib/billing/billing-errors'
  );
  return {
    BillingError: actual.BillingError,
    billingErrorResponse: mocks.billingErrorResponse,
  };
});

import { createReportHandler } from './report-generation';
import { computeBaziChart } from '@repo/shared';

describe('农历日期/闰月不存在返回 400（F8）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.withAuth.mockImplementation(async (_req: unknown, fn: (u: { id: string; role: string }) => unknown) =>
      fn({ id: 'u1', role: 'admin' })
    );
    mocks.createSseResponse.mockImplementation(() => new Response('ok', { status: 200 }));
  });

  function handlerWithGenerate(generate: (ctx: unknown, body: unknown) => Promise<ReadableStream<Uint8Array>>) {
    return createReportHandler({
      requestSchema: z.object({ year: z.number(), month: z.number(), day: z.number(), isLeapMonth: z.boolean().optional() }),
      generate,
    });
  }

  it('非闰年闰月返回 400 与中文提示（即使错误带排盘计算失败前缀）', async () => {
    const handler = handlerWithGenerate(async (_ctx, body) => {
      const b = body as { year: number; month: number; day: number; isLeapMonth?: boolean };
      try {
        computeBaziChart({
          name: 't', gender: 'male', calendarType: 'lunar',
          birthDate: { year: b.year, month: b.month, day: b.day, isLeapMonth: b.isLeapMonth },
          birthTime: { hour: '10', minute: '00' },
          location: { name: '北京', lat: 39.9, lon: 116.4 },
        });
      } catch (e) {
        throw new Error(`排盘计算失败：${e instanceof Error ? e.message : ''}`);
      }
      return new ReadableStream<Uint8Array>();
    });

    const res = await handler(
      new Request('http://localhost/api/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ year: 2024, month: 2, day: 10, isLeapMonth: true }),
      })
    );
    const json = await res.json();
    expect(res.status).toBe(400);
    expect(json.error).toContain('闰月');
    expect(json.error).toContain('请检查生辰');
  });

  it('2025 年农历二月小月无 30 日返回 400；服务端普通故障仍返回 500', async () => {
    const badDateHandler = handlerWithGenerate(async () => {
      computeBaziChart({
        name: 't', gender: 'male', calendarType: 'lunar',
        birthDate: { year: 2025, month: 2, day: 30 },
        birthTime: { hour: '10', minute: '00' },
        location: { name: '北京', lat: 39.9, lon: 116.4 },
      });
      return new ReadableStream<Uint8Array>();
    });
    const res1 = await badDateHandler(
      new Request('http://localhost/api/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ year: 2025, month: 2, day: 30 }),
      })
    );
    expect(res1.status).toBe(400);
    expect((await res1.json()).error).toContain('农历');

    const serverErrHandler = handlerWithGenerate(async () => {
      throw new Error('数据库连接超时');
    });
    const res2 = await serverErrHandler(
      new Request('http://localhost/api/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ year: 2025, month: 2, day: 30 }),
      })
    );
    expect(res2.status).toBe(500);
    expect((await res2.json()).error).toBe('测算失败，请稍后重试');
  });
});
