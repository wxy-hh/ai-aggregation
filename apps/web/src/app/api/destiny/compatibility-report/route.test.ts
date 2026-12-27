/**
 * compatibility-report/route.test.ts —— 合盘首屏零 AI JSON 接口测试（ADR-0093）
 *
 * 锁定：
 * - 一次返回完整 JSON（schemaVersion: 2、views 四视角齐全），Content-Type 为 application/json；
 * - 任何情况下不调用上游模型与 QuotaSession（不预留、不结算、不释放）；
 * - 缺时辰、缺经纬度、非法时辰、未同意均返回 400。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const reserveMock = vi.fn();

vi.mock('@/lib/api/with-auth', () => ({
  withAuth: vi.fn(
    (req: Request, handler: (user: { id: string; role: string }, request: Request) => unknown) =>
      handler({ id: 'test-user-123', role: 'user' }, req)
  ),
}));

vi.mock('@/lib/billing/quota-session', () => ({
  QuotaSession: {
    reserve: vi.fn((...args: unknown[]) => reserveMock(...args)),
  },
}));

vi.mock('@repo/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@repo/shared')>();
  return {
    ...actual,
    streamModel: vi.fn(),
  };
});

import { streamModel } from '@repo/shared';
import { POST } from './route';

const streamModelMock = vi.mocked(streamModel);

const VALID_REQUEST_BODY = {
  self: {
    name: '小明',
    gender: 'male' as const,
    calendarType: 'solar' as const,
    birthDate: { year: 1995, month: 10, day: 8 },
    birthTime: { hour: '14', minute: '30' },
    location: { name: '上海', lat: 31.23, lon: 121.47 },
  },
  partner: {
    name: '小红',
    gender: 'female' as const,
    calendarType: 'solar' as const,
    birthDate: { year: 1996, month: 5, day: 20 },
    birthTime: { hour: '08', minute: '15' },
    location: { name: '北京', lat: 39.9, lon: 116.4 },
  },
  relationType: 'romance' as const,
  focusTags: ['总是误会', '如何靠近'],
  consentConfirmed: true as const,
};

function post(body: unknown) {
  return POST(
    new Request('http://localhost/api/destiny/compatibility-report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  );
}

describe('POST /api/destiny/compatibility-report（零 AI 首屏）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('一次返回 JSON：schemaVersion 为 2，views 四个视角齐全，六维为 level 三档且无 value', async () => {
    const res = await post(VALID_REQUEST_BODY);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    const report = await res.json();
    expect(report.schemaVersion).toBe(2);
    expect(report.relationType).toBe('romance');
    expect(report.partnerDisplayName).toBe('小红');
    expect(report.focusTags).toEqual(['总是误会', '如何靠近']);
    expect(Object.keys(report.views).sort()).toEqual(['friendship', 'marriage', 'partnership', 'romance']);
    for (const key of ['romance', 'marriage', 'friendship', 'partnership']) {
      const v = report.views[key];
      expect(v.oneLiner.length).toBeGreaterThan(10);
      expect(v.dimensions).toHaveLength(6);
      for (const d of v.dimensions) {
        expect(['strong', 'steady', 'caution']).toContain(d.level);
        expect(d.note.length).toBeGreaterThanOrEqual(18);
        expect('value' in d).toBe(false);
      }
      expect(v.chartFacts).toBeUndefined();
      // 关心标签排前：若该视角关心池含 focusTags 中的标签，对应条目必须排第一
      const hasMatchingTag = VALID_REQUEST_BODY.focusTags.some((t) => v.needs.self.some((n: { tag?: string }) => n.tag === t));
      if (hasMatchingTag) {
        expect(VALID_REQUEST_BODY.focusTags).toContain(v.needs.self[0].tag);
      }
    }
    // 双方都展示用神与身强弱参考
    expect(report.chartFacts.self.analysis.useful).toBeTruthy();
    expect(report.chartFacts.partner.analysis.useful).toBeTruthy();
  });

  it('零模型、零配额：任何情况下不调用 streamModel 与 QuotaSession.reserve', async () => {
    const res = await post(VALID_REQUEST_BODY);
    expect(res.status).toBe(200);
    await res.json();
    expect(streamModelMock).not.toHaveBeenCalled();
    expect(reserveMock).not.toHaveBeenCalled();
  });

  it('同一生辰重复提交内容完全一致（确定性）', async () => {
    const r1 = await (await post(VALID_REQUEST_BODY)).json();
    const r2 = await (await post(VALID_REQUEST_BODY)).json();
    expect({ ...r1, createdAt: '' }).toEqual({ ...r2, createdAt: '' });
  });

  it('未勾选知情同意或缺少本人称呼返回 400', async () => {
    const r1 = await post({ ...VALID_REQUEST_BODY, consentConfirmed: false });
    expect(r1.status).toBe(400);
    const d1 = (await r1.json()) as { details: Array<{ message: string }> };
    expect(d1.details.some((x) => x.message.includes('请确认已获得对方同意'))).toBe(true);

    const r2 = await post({ ...VALID_REQUEST_BODY, self: { ...VALID_REQUEST_BODY.self, name: '' } });
    expect(r2.status).toBe(400);
    const d2 = (await r2.json()) as { details: Array<{ message: string }> };
    expect(d2.details.some((x) => x.message.includes('我的称呼不能为空'))).toBe(true);
    expect(reserveMock).not.toHaveBeenCalled();
  });

  it('任一方缺 birthTime、null、缺 hour、小时 24、分钟 60 均返回 400 且不预留配额', async () => {
    for (const side of ['self', 'partner'] as const) {
      const badTimes: unknown[] = [null, { minute: '00' }, { hour: '24', minute: '00' }, { hour: '10', minute: '60' }];
      for (const bt of badTimes) {
        const sideBody: Record<string, unknown> = { ...VALID_REQUEST_BODY[side], birthTime: bt };
        if (bt === undefined) delete sideBody.birthTime;
        const res = await post({ ...VALID_REQUEST_BODY, [side]: sideBody });
        expect(res.status).toBe(400);
      }
      const sideWithout = { ...VALID_REQUEST_BODY[side] } as Record<string, unknown>;
      delete sideWithout.birthTime;
      const res = await post({ ...VALID_REQUEST_BODY, [side]: sideWithout });
      expect(res.status).toBe(400);
    }
    expect(reserveMock).not.toHaveBeenCalled();
    expect(streamModelMock).not.toHaveBeenCalled();
  });

  it('任一方缺 location、缺经纬度或经纬度非有限数均返回 400', async () => {
    for (const side of ['self', 'partner'] as const) {
      const baseLoc = VALID_REQUEST_BODY[side].location;
      const badLocations: unknown[] = [
        null,
        { ...baseLoc, lat: null },
        { ...baseLoc, lon: null },
        { ...baseLoc, lat: Infinity },
      ];
      for (const location of badLocations) {
        const res = await post({ ...VALID_REQUEST_BODY, [side]: { ...VALID_REQUEST_BODY[side], location } });
        expect(res.status).toBe(400);
      }
      const noLoc = { ...VALID_REQUEST_BODY[side] } as Record<string, unknown>;
      delete noLoc.location;
      const res = await post({ ...VALID_REQUEST_BODY, [side]: noLoc });
      expect(res.status).toBe(400);
    }
    expect(reserveMock).not.toHaveBeenCalled();
  });

  it('公历不存在的日期（如 2 月 30 日）返回 400，不补时柱降级', async () => {
    const res = await post({
      ...VALID_REQUEST_BODY,
      partner: { ...VALID_REQUEST_BODY.partner, birthDate: { year: 1996, month: 2, day: 30 } },
    });
    expect(res.status).toBe(400);
    expect(reserveMock).not.toHaveBeenCalled();
  });
});

describe('compatibility-report 日期与时辰精确边界', () => {
  it('闰年规则：2000-02-29（400 年整除）200，1900-02-29（非闰年）400，2024-02-29 200，2023-02-29 400', async () => {
    expect((await post({ ...VALID_REQUEST_BODY, self: { ...VALID_REQUEST_BODY.self, birthDate: { year: 2000, month: 2, day: 29 } } })).status).toBe(200);
    expect((await post({ ...VALID_REQUEST_BODY, self: { ...VALID_REQUEST_BODY.self, birthDate: { year: 1900, month: 2, day: 29 } } })).status).toBe(400);
    expect((await post({ ...VALID_REQUEST_BODY, self: { ...VALID_REQUEST_BODY.self, birthDate: { year: 2024, month: 2, day: 29 } } })).status).toBe(200);
    expect((await post({ ...VALID_REQUEST_BODY, self: { ...VALID_REQUEST_BODY.self, birthDate: { year: 2023, month: 2, day: 29 } } })).status).toBe(400);
  });

  it('月末边界：1 月 31 日与大月 31 日合法、4 月 31 日非法；时辰 23:59 合法、23:60 非法', async () => {
    expect((await post({ ...VALID_REQUEST_BODY, self: { ...VALID_REQUEST_BODY.self, birthDate: { year: 1995, month: 1, day: 31 } } })).status).toBe(200);
    expect((await post({ ...VALID_REQUEST_BODY, self: { ...VALID_REQUEST_BODY.self, birthDate: { year: 1995, month: 12, day: 31 } } })).status).toBe(200);
    expect((await post({ ...VALID_REQUEST_BODY, self: { ...VALID_REQUEST_BODY.self, birthDate: { year: 1995, month: 4, day: 31 } } })).status).toBe(400);
    expect((await post({ ...VALID_REQUEST_BODY, self: { ...VALID_REQUEST_BODY.self, birthTime: { hour: '23', minute: '59' } } })).status).toBe(200);
    expect((await post({ ...VALID_REQUEST_BODY, self: { ...VALID_REQUEST_BODY.self, birthTime: { hour: '23', minute: '60' } } })).status).toBe(400);
  });
});
