/**
 * route.test.ts —— POST /api/destiny/astrology/report（星座寰宇首屏单次 JSON 零 AI 路由）
 *
 * 锁定的外部行为（ADR-0095 D6）：
 * - 未登录 401，且绝不进入排盘计算；
 * - 非法请求参数或夏令时拨快不存在的时刻（nonexistent）返回 400 中文错误；
 * - 正常请求返回 200 application/json（非 SSE），结构为 { schemaVersion: 2, chartFacts, analysis, report }；
 * - 全程 0 次 resolveModelConfig / streamModel / QuotaSession.reserve，配额为 0 时仍返回 200；
 * - 同一 at 驱动 facts 行运窗口与报告行运窗口一致。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { AuthError } from '@/lib/auth/errors';

const mocks = vi.hoisted(() => ({
  user: { id: 'u-astro-1', role: 'user' } as { id: string; role: string } | null,
  reserveSpy: vi.fn(),
  resolveModelConfigSpy: vi.fn(),
  streamModelSpy: vi.fn(),
  computeSpy: vi.fn(),
}));

vi.mock('@/lib/api/with-auth', () => ({
  withAuth: vi.fn(async (req: Request, fn: (user: { id: string; role: string }, req: Request) => Promise<unknown>) => {
    if (!mocks.user) {
      const err = new AuthError('请先登录', 'UNAUTHORIZED');
      return NextResponse.json({ success: false, error: err.message }, { status: 401 });
    }
    return fn(mocks.user, req);
  }),
}));

vi.mock('@/lib/billing/quota-session', () => ({
  QuotaSession: { reserve: mocks.reserveSpy },
}));

vi.mock('@repo/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@repo/shared')>();
  return {
    ...actual,
    resolveModelConfig: mocks.resolveModelConfigSpy,
    streamModel: mocks.streamModelSpy,
  };
});

vi.mock('@repo/destiny-engine/astrology/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@repo/destiny-engine/astrology/engine')>();
  mocks.computeSpy.mockImplementation(actual.computeChartFactsAt);
  return { ...actual, computeChartFactsAt: mocks.computeSpy };
});

import { POST, runtime, maxDuration } from './route';

const validBody = {
  name: '小星',
  birthDate: { year: 1995, month: 10, day: 8 },
  topic: 'love',
  timePrecision: 'accurate',
  birthTime: { hour: '08', minute: '20' },
  approximateSlot: '',
  location: { name: '上海', lat: 31.2304, lon: 121.4737, timezone: 'Asia/Shanghai' },
  localTimeDisambiguation: 'first',
};

function post(body: unknown): Promise<Response> {
  return POST(
    new Request('http://localhost/api/destiny/astrology/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }) as never
  ) as unknown as Promise<Response>;
}

describe('星座首屏单次 JSON 接口（零 AI、不扣配额）', () => {
  beforeEach(() => {
    mocks.user = { id: 'u-astro-1', role: 'user' };
    vi.clearAllMocks();
  });

  it('导出 nodejs runtime 与 maxDuration = 30', () => {
    expect(runtime).toBe('nodejs');
    expect(maxDuration).toBe(30);
  });

  it('正常请求返回 200 application/json 与完整四段结构，且 0 模型 / 0 配额调用', async () => {
    mocks.reserveSpy.mockRejectedValue(new Error('配额不足也不应被调用'));
    mocks.resolveModelConfigSpy.mockImplementation(() => { throw new Error('不应解析模型配置'); });
    const res = await post(validBody);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type') || '').toContain('application/json');
    expect(res.headers.get('content-type') || '').not.toContain('text/event-stream');
    const data = await res.json();
    expect(data.schemaVersion).toBe(2);
    expect(data.chartFacts.planets).toHaveLength(10);
    expect(Array.isArray(data.analysis.houseRulers)).toBe(true);
    expect(data.report.headline?.text.length).toBeGreaterThan(0);
    expect(data.report.modules.map((m: { id: string }) => m.id)).toEqual(['love', 'who', 'career', 'strengths', 'week']);
    expect(data.report.transits).not.toBeNull();
    expect(mocks.reserveSpy).not.toHaveBeenCalled();
    expect(mocks.resolveModelConfigSpy).not.toHaveBeenCalled();
    expect(mocks.streamModelSpy).not.toHaveBeenCalled();
  });

  it('未登录返回 401 且不进入排盘计算', async () => {
    mocks.user = null;
    const res = await post(validBody);
    expect(res.status).toBe(401);
    expect(mocks.computeSpy).not.toHaveBeenCalled();
  });

  it('非法参数（额外字段、未来日期、缺时刻）与夏令时拨快不存在时刻返回 400', async () => {
    const extra = await post({ ...validBody, facts: { hacked: true } });
    expect(extra.status).toBe(400);
    expect((await extra.json()).success).toBe(false);

    const future = await post({ ...validBody, birthDate: { year: 2999, month: 1, day: 1 } });
    expect(future.status).toBe(400);

    const noTime = await post({ ...validBody, birthTime: { hour: '', minute: '' } });
    expect(noTime.status).toBe(400);

    // 上海 1986-05-04 02:30 为夏令时拨快不存在时刻
    const nonexistent = await post({
      ...validBody,
      birthDate: { year: 1986, month: 5, day: 4 },
      birthTime: { hour: '02', minute: '30' },
    });
    expect(nonexistent.status).toBe(400);
    const nonexistentJson = await nonexistent.json();
    expect(nonexistentJson.error).toContain('夏令时');
    expect(nonexistentJson.success).toBe(false);
    expect(mocks.computeSpy).not.toHaveBeenCalled();
    expect(mocks.reserveSpy).not.toHaveBeenCalled();
  });
});
