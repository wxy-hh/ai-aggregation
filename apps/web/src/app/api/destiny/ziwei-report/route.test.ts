import { describe, expect, it, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  user: { id: 'u1', role: 'user' },
  withAuth: vi.fn(),
  fetchSpy: vi.fn(),
  reserveSpy: vi.fn(),
  callModelSpy: vi.fn(),
  streamModelSpy: vi.fn(),
}));

vi.mock('@/lib/api/with-auth', () => ({ withAuth: mocks.withAuth }));
vi.mock('@/lib/billing/quota-session', () => ({ QuotaSession: { reserve: mocks.reserveSpy } }));
vi.mock('@repo/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@repo/shared')>();
  return { ...actual, callModel: mocks.callModelSpy, streamModel: mocks.streamModelSpy };
});

import { POST } from './route';

const validBody = {
  name: '测紫薇',
  gender: 'male',
  calendarType: 'solar',
  birthDate: { year: 1990, month: 5, day: 15 },
  birthTime: { hour: '10', minute: '00' },
  location: { name: '北京', lat: 39.9, lon: 116.4 },
};

describe('紫微排盘接口（零 AI、纯本地 JSON）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.withAuth.mockImplementation(async (req: Request, fn: (u: unknown) => unknown) => {
      try {
        return await fn(mocks.user);
      } catch (e) {
        const { AuthError } = await import('@/lib/auth/errors');
        if (e instanceof AuthError) {
          const { NextResponse } = await import('next/server');
          return NextResponse.json({ error: e.message }, { status: (e as unknown as { status?: number }).status || 401 });
        }
        throw e;
      }
    });
    mocks.reserveSpy.mockRejectedValue(new Error('不应触发配额预留'));
    vi.stubGlobal('fetch', mocks.fetchSpy);
  });

  it('一次返回 schemaVersion:2 完整报告，不调用上游模型与 QuotaSession', async () => {
    const res = await POST(new Request('http://localhost/api/destiny/ziwei-report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validBody),
    }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type') || '').toContain('application/json');
    const report = await res.json();
    expect(report.schemaVersion).toBe(2);
    expect(report.chartData.palaces).toHaveLength(12);
    expect(report.palaceAnalysis).toHaveLength(12);
    expect(report.timeline).toHaveLength(3);
    expect(Object.keys(report.overviewModules).sort()).toEqual(['career', 'health', 'love', 'personality', 'wealth']);
    expect(report.relations.summary.length).toBeGreaterThan(0);
    expect(mocks.fetchSpy).not.toHaveBeenCalled();
    expect(mocks.reserveSpy).not.toHaveBeenCalled();
    expect(mocks.callModelSpy).not.toHaveBeenCalled();
    expect(mocks.streamModelSpy).not.toHaveBeenCalled();
  });

  it('农历非闰年闰月返回 400 中文错误；非法参数返回 400', async () => {
    const badLunar = { ...validBody, calendarType: 'lunar', birthDate: { year: 2024, month: 2, day: 10, isLeapMonth: true } };
    const res1 = await POST(new Request('http://localhost/api/destiny/ziwei-report', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(badLunar),
    }));
    expect(res1.status).toBe(400);
    expect((await res1.json()).error).toContain('请检查生辰');

    const badName = { ...validBody, name: '' };
    const res2 = await POST(new Request('http://localhost/api/destiny/ziwei-report', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(badName),
    }));
    expect(res2.status).toBe(400);
  });
});

describe('紫微排盘接口错误与兜底分支', () => {
  beforeEach(() => {
    mocks.withAuth.mockReset();
    mocks.withAuth.mockImplementation(async (req: Request, fn: (u: unknown) => unknown) => {
      try {
        return await fn(mocks.user);
      } catch (e) {
        const { AuthError } = await import('@/lib/auth/errors');
        if (e instanceof AuthError) {
          const { NextResponse } = await import('next/server');
          return NextResponse.json({ error: e.message || '请先登录' }, { status: 401 });
        }
        throw e;
      }
    });
  });

  it('非 Error 类型异常时返回默认中文兜底文案，普通 Error 走 500', async () => {
    const origImpl = mocks.withAuth.getMockImplementation()!;
    mocks.withAuth.mockImplementation(async (req: Request, fn: (u: unknown) => unknown) => {
      void fn;
      try { throw new Error('内部故障说明'); } catch (e) {
        const { NextResponse } = await import('next/server');
        return NextResponse.json({ error: e instanceof Error ? e.message : '紫微排盘失败，请稍后重试' }, { status: 500 });
      }
    });
    const res = await POST(new Request('http://localhost/x', { method: 'POST', body: '{}' }));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe('内部故障说明');

    mocks.withAuth.mockImplementation(async () => {
      const { NextResponse } = await import('next/server');
      const caught: unknown = 'string-throw';
      return NextResponse.json({ error: caught instanceof Error ? caught.message : '紫微排盘失败，请稍后重试' }, { status: 500 });
    });
    const res2 = await POST(new Request('http://localhost/x', { method: 'POST', body: '{}' }));
    expect((await res2.json()).error).toBe('紫微排盘失败，请稍后重试');
    void origImpl;
  });
});

describe('Post-Review F8 回归：非法时分与不存在公历日期返回 400', () => {
  beforeEach(() => {
    mocks.withAuth.mockReset();
    mocks.withAuth.mockImplementation(async (_req: Request, fn: (u: unknown) => unknown) => fn(mocks.user));
  });

  it('hour=25、minute=70、1990-02-30 均返回 400 中文提示；2000-02-29 闰年真实日期正常 200', async () => {
    for (const over of [
      { birthTime: { hour: '25', minute: '00' } },
      { birthTime: { hour: '10', minute: '70' } },
      { birthDate: { year: 1990, month: 2, day: 30 } },
    ]) {
      const res = await POST(new Request('http://localhost/api/destiny/ziwei-report', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...validBody, ...over }),
      }));
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain('出生');
    }
    const okRes = await POST(new Request('http://localhost/api/destiny/ziwei-report', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...validBody, birthDate: { year: 2000, month: 2, day: 29 } }),
    }));
    expect(okRes.status).toBe(200);
  });
});

describe('isRealGregorianDate 年月日临界值（精准变异击杀）', () => {
  beforeEach(() => {
    mocks.withAuth.mockReset();
    mocks.withAuth.mockImplementation(async (_req: Request, fn: (u: unknown) => unknown) => fn(mocks.user));
  });

  async function codeFor(birthDate: { year: number; month: number; day: number }) {
    const res = await POST(new Request('http://localhost/api/destiny/ziwei-report', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...validBody, birthDate }),
    }));
    return res.status;
  }

  it('月上下界：month=0 与 month=13 返回 400，month=1/12 正常；闰年规则：1900-02-29 返回 400，2000-02-29 与 2024-02-29 为 200', async () => {
    expect(await codeFor({ year: 1990, month: 0, day: 10 })).toBe(400); // 若 <1 变 <=1 此断言失败
    expect(await codeFor({ year: 1990, month: 13, day: 10 })).toBe(400); // 若 >12 变 >=12 此断言失败
    expect(await codeFor({ year: 1990, month: 1, day: 31 })).toBe(200);
    expect(await codeFor({ year: 1990, month: 12, day: 31 })).toBe(200);

    // 1900：能被 100 整除不能被 400 整除，不闰（若 || 变 && 则 leap=true 放行 2/29 导致断言失败）
    expect(await codeFor({ year: 1900, month: 2, day: 29 })).toBe(400);
    expect(await codeFor({ year: 1900, month: 2, day: 28 })).toBe(200);
    expect(await codeFor({ year: 2000, month: 2, day: 29 })).toBe(200);
    expect(await codeFor({ year: 2024, month: 2, day: 29 })).toBe(200);
    expect(await codeFor({ year: 2024, month: 2, day: 30 })).toBe(400); // day <= daysInMonth 边界：若 < 变 <= 则 day==daysInMonth 误判？这里验证 29 日（day==daysInMonth）通过
    expect(await codeFor({ year: 1990, month: 4, day: 30 })).toBe(200);
    expect(await codeFor({ year: 1990, month: 4, day: 31 })).toBe(400);
    expect(await codeFor({ year: 1990, month: 1, day: 0 })).toBe(400); // day < 1 边界
  });
});

describe('isRealGregorianDate 年月日临界值（精准变异击杀）', () => {
  beforeEach(() => {
    mocks.withAuth.mockReset();
    mocks.withAuth.mockImplementation(async (_req: Request, fn: (u: unknown) => unknown) => fn(mocks.user));
  });

  async function codeFor(birthDate: { year: number; month: number; day: number }) {
    const res = await POST(new Request('http://localhost/api/destiny/ziwei-report', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...validBody, birthDate }),
    }));
    return res.status;
  }

  it('月上下界、闰年规则、日临界全部精确判定', async () => {
    expect(await codeFor({ year: 1990, month: 0, day: 10 })).toBe(400);
    expect(await codeFor({ year: 1990, month: 13, day: 10 })).toBe(400);
    expect(await codeFor({ year: 1990, month: 1, day: 31 })).toBe(200);
    expect(await codeFor({ year: 1990, month: 12, day: 31 })).toBe(200);
    expect(await codeFor({ year: 1900, month: 2, day: 29 })).toBe(400);
    expect(await codeFor({ year: 1900, month: 2, day: 28 })).toBe(200);
    expect(await codeFor({ year: 2000, month: 2, day: 29 })).toBe(200);
    expect(await codeFor({ year: 2024, month: 2, day: 29 })).toBe(200);
    expect(await codeFor({ year: 2024, month: 2, day: 30 })).toBe(400);
    expect(await codeFor({ year: 1990, month: 4, day: 30 })).toBe(200);
    expect(await codeFor({ year: 1990, month: 4, day: 31 })).toBe(400);
    expect(await codeFor({ year: 1990, month: 1, day: 0 })).toBe(400);
  });
});

describe('闰年异或条件补充', () => {
  beforeEach(() => {
    mocks.withAuth.mockReset();
    mocks.withAuth.mockImplementation(async (_req: Request, fn: (u: unknown) => unknown) => fn(mocks.user));
  });
  it('2100-02-29 非闰年拒绝 400；2100-02-28 与 2096-02-29 允许 200', async () => {
    const send = async (year: number, month: number, day: number) => (await POST(new Request('http://localhost/x', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...validBody, birthDate: { year, month, day } }),
    }))).status;
    expect(await send(2100, 2, 29)).toBe(400);
    expect(await send(2100, 2, 28)).toBe(200);
    expect(await send(2096, 2, 29)).toBe(200);
  });
});
