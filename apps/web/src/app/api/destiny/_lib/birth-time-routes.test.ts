import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { finalizeMock, releaseMock } = vi.hoisted(() => ({
  finalizeMock: vi.fn().mockResolvedValue({ settled: true, settledUnits: 1 }),
  releaseMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/api/with-auth', () => ({
  withAuth: vi.fn(
    (req: Request, handler: (user: { id: string; role: string }, request: Request) => unknown) =>
      handler({ id: 'u1', role: 'user' }, req)
  ),
}));
vi.mock('@/lib/billing/quota-session', () => ({
  QuotaSession: { reserve: vi.fn(async () => ({ outputLimit: 12000, finalize: finalizeMock, release: releaseMock })) },
}));
vi.mock('@/lib/ai-usage', () => ({
  normalizeUsage: vi.fn((v) => v),
  safeRecordAiUsage: vi.fn().mockResolvedValue(undefined),
}));

const capturedStreamOpts: any[] = [];
vi.mock('@repo/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@repo/shared')>();
  return {
    ...actual,
    streamModel: (opts: any) => {
      capturedStreamOpts.push(opts);
      return (async function* () { yield { type: 'done', usage: null }; })();
    },
    callModel: vi.fn(async () => ({ text: '{}', usage: null, raw: {} })),
  };
});

import { POST as baziPost } from '../report/route';
import { POST as ziweiPost } from '../ziwei-report/route';
import { POST as compatPost } from '../compatibility-report/route';

const baziBase = {
  name: '测试',
  gender: 'male',
  calendarType: 'solar',
  birthDate: { year: 1988, month: 7, day: 1 },
  birthTime: { hour: '12', minute: '00' },
  location: { name: '上海', lat: 31.23, lon: 121.47 },
};

describe('八字与紫微接口的出生时间契约（工单 02、03）', () => {
  beforeEach(() => {
    capturedStreamOpts.length = 0;
    process.env.DEEPSEEK_MODEL = 'ds-test';
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('默认（未传 isStandardTime）对 1988-07-01 扣减 60 分钟夏令时并写入修正说明', async () => {
    const res = await baziPost(new Request('http://localhost/api/destiny/report', { method: 'POST', body: JSON.stringify(baziBase) }));
    expect(res.status).toBe(200);
    const txt = await res.text();
    const basisEvt = txt.split('\n\n').map((l) => { try { return JSON.parse(l.replace(/^data:\s*/, '')); } catch { return null; } }).find((e) => e?.sectionKey === 'baziBasis');
    expect(basisEvt.payload.correction.dstMinutes).toBe(60);
    expect(basisEvt.payload.correction.summary).toContain('60');
  });

  it('isStandardTime=true 时不扣减；非法时区返回 400', async () => {
    const res = await baziPost(new Request('http://localhost/api/destiny/report', { method: 'POST', body: JSON.stringify({ ...baziBase, birthTime: { hour: '12', minute: '00', isStandardTime: true } }) }));
    expect(res.status).toBe(200);
    const txt = await res.text();
    const basisEvt = txt.split('\n\n').map((l) => { try { return JSON.parse(l.replace(/^data:\s*/, '')); } catch { return null; } }).find((e) => e?.sectionKey === 'baziBasis');
    expect(basisEvt.payload.correction.dstMinutes).toBe(0);

    const bad = await baziPost(new Request('http://localhost/api/destiny/report', { method: 'POST', body: JSON.stringify({ ...baziBase, location: { ...baziBase.location, timezone: 'America/New_York' } }) }));
    expect(bad.status).toBe(400);

    const zbad = await ziweiPost(new Request('http://localhost/api/destiny/ziwei-report', { method: 'POST', body: JSON.stringify({ ...baziBase, location: { ...baziBase.location, timezone: 'UTC' } }) }));
    expect(zbad.status).toBe(400);

    const cbad = await compatPost(new Request('http://localhost/api/destiny/compatibility-report', { method: 'POST', body: JSON.stringify({ self: { ...baziBase, location: { ...baziBase.location, timezone: 'Europe/London' } }, partner: baziBase, consentConfirmed: true }) }));
    expect(cbad.status).toBe(400);
  });
});
