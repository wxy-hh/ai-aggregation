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
  name: '八字验收',
  gender: 'male',
  calendarType: 'solar',
  birthDate: { year: 1993, month: 10, day: 1 },
  birthTime: { hour: '09', minute: '31' },
  location: { name: '上海', lat: 31.23, lon: 121.47, timezone: 'Asia/Shanghai' },
};

function post(body: unknown) {
  return POST(
    new Request('http://localhost/api/destiny/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  );
}

describe('POST /api/destiny/report（八字首屏零 AI、纯本地 JSON，US-1/US-2/US-5）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.withAuth.mockImplementation(async (req: Request, fn: (u: unknown) => unknown) => fn(mocks.user));
    mocks.reserveSpy.mockRejectedValue(new Error('不应触发配额预留'));
    vi.stubGlobal('fetch', mocks.fetchSpy);
  });

  it('一次返回 JSON schemaVersion:2 完整报告，不调用上游模型与 QuotaSession，判定挂在 baziBasis.analysis', async () => {
    const res = await post(validBody);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type') || '').toContain('application/json');
    const report = await res.json();

    expect(report.schemaVersion).toBe(2);
    expect(report.pillars.map((p: { stem: string; branch: string }) => `${p.stem}${p.branch}`)).toEqual([
      '癸酉', '辛酉', '乙卯', '辛巳',
    ]);
    expect(report.pillars).toHaveLength(4);
    expect(report.coreTone.headline.length).toBeGreaterThanOrEqual(10);
    expect(report.baziBasis.analysis.strength.level).toBeTruthy();
    expect(report.baziBasis.analysis.useful.element).toBeTruthy();
    expect(report.baziBasis.analysis.structure.name).toBeTruthy();
    expect(report.lifeDimensions).toHaveLength(5);
    for (const d of report.lifeDimensions) {
      expect(['strong', 'steady', 'caution']).toContain(d.level);
      expect(d).not.toHaveProperty('value');
      expect(d.summary.length).toBeGreaterThan(0);
    }
    expect(report.modules).toHaveProperty('career');
    expect(report.modules).toHaveProperty('love');
    expect(report.modules).toHaveProperty('wealth');
    expect(report.modules).toHaveProperty('health');
    expect(report.modules).toHaveProperty('personality');
    expect(report.timeline).toHaveLength(3);
    expect(report.baziBasis.decadeFortuneInsights).toHaveLength(6);

    // 无喜神、忌神
    const raw = JSON.stringify(report);
    expect(raw).not.toMatch(/喜神|忌神|仇神|xiShen|jiShen/);

    expect(mocks.fetchSpy).not.toHaveBeenCalled();
    expect(mocks.reserveSpy).not.toHaveBeenCalled();
    expect(mocks.callModelSpy).not.toHaveBeenCalled();
    expect(mocks.streamModelSpy).not.toHaveBeenCalled();
  });

  it('同一生辰两次请求输出完全一致（确定性）', async () => {
    const r1 = await (await post(validBody)).json();
    const r2 = await (await post(validBody)).json();
    expect(r1).toEqual(r2);
  });

  it('location.lat 或 location.lon 为 null / 缺失时返回 400，且不调模型、不扣配额', async () => {
    const bodies = [
      { ...validBody, location: { name: '上海', lat: null, lon: 121.47 } },
      { ...validBody, location: { name: '上海', lat: 31.23, lon: null } },
      { ...validBody, location: { name: '上海' } },
    ];
    for (const b of bodies) {
      const res = await post(b);
      expect(res.status).toBe(400);
    }
    expect(mocks.reserveSpy).not.toHaveBeenCalled();
    expect(mocks.fetchSpy).not.toHaveBeenCalled();
  });

  it('农历不存在的闰月与非法日期返回 400', async () => {
    const badLunar = await post({
      ...validBody,
      calendarType: 'lunar',
      birthDate: { year: 2024, month: 2, day: 10, isLeapMonth: true },
    });
    expect(badLunar.status).toBe(400);

    const badSolar = await post({
      ...validBody,
      birthDate: { year: 1993, month: 2, day: 30 },
    });
    expect(badSolar.status).toBe(400);
  });


  it('公历日期闰年与月份天数精确边界（闰年判定 (year%4===0 !== year%100===0) || year%400===0）', async () => {
    const tryDate = (year: number, month: number, day: number) =>
      post({ ...validBody, birthDate: { year, month, day } });
    // 2 月边界
    expect((await tryDate(2000, 2, 29)).status).toBe(200); // 400 整除 → 闰
    expect((await tryDate(1900, 2, 29)).status).toBe(400); // 100 整除但非 400 → 平（且年份 1900 在边界内）
    expect((await tryDate(2024, 2, 29)).status).toBe(200);
    expect((await tryDate(2024, 2, 28)).status).toBe(200);
    expect((await tryDate(2023, 2, 29)).status).toBe(400);
    expect((await tryDate(2024, 1, 31)).status).toBe(200);
    expect((await tryDate(2024, 4, 31)).status).toBe(400);
    expect((await tryDate(2024, 4, 30)).status).toBe(200);
    expect((await tryDate(2024, 12, 31)).status).toBe(200);
  });

  it('时/分越界（如 25 时、70 分）返回 400', async () => {
    expect((await post({ ...validBody, birthTime: { hour: '25', minute: '00' } })).status).toBe(400);
    expect((await post({ ...validBody, birthTime: { hour: '23', minute: '59' } })).status).toBe(200);
    expect((await post({ ...validBody, birthTime: { hour: '10', minute: '70' } })).status).toBe(400);
  });
});
