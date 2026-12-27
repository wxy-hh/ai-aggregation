import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { useCompatibilityFlow, unwrapCompatibilityReport } from './use-compatibility-flow';
import { useHistoryStore } from '@/stores/history-store';
import { createDefaultBaziFormData } from '../../bazi-mappers';
import { createDefaultPartnerForm } from '../constants';
import { composeCompatibilityReport } from '@/app/api/destiny/_lib/compatibility/compose-report';

vi.mock('@/lib/api/client', () => ({ authFetch: vi.fn() }));

const sampleReport = composeCompatibilityReport({
  self: {
    name: '明轩', gender: 'male', calendarType: 'solar',
    birthDate: { year: 1993, month: 10, day: 1 }, birthTime: { hour: '09', minute: '31' },
    location: { name: '上海', lat: 31.23, lon: 121.47 },
  },
  partner: {
    name: '晚晴', gender: 'female', calendarType: 'solar',
    birthDate: { year: 1995, month: 10, day: 8 }, birthTime: { hour: '14', minute: '30' },
    location: { name: '杭州', lat: 30.27, lon: 120.15 },
  },
});

describe('useCompatibilityFlow 零 AI JSON 流程与 v2 档案落盘', () => {
  beforeEach(() => {
    useHistoryStore.setState({ items: [] });
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('提交后一次接收 JSON 四视角，不发送 viewOnly / existingReportId，落盘 reportData={schemaVersion:2, report} 且 model 为 local-corpus', async () => {
    const { authFetch } = await import('@/lib/api/client');
    vi.mocked(authFetch).mockResolvedValue(
      new Response(JSON.stringify(sampleReport), { status: 200, headers: { 'Content-Type': 'application/json' } })
    );

    let flow: ReturnType<typeof useCompatibilityFlow> | null = null;
    function Capture() {
      flow = useCompatibilityFlow();
      return null;
    }
    render(<Capture />);

    const selfForm = {
      ...createDefaultBaziFormData(),
      name: '明轩',
      gender: 'male' as const,
      birthDate: { year: 1993, month: 10, day: 1 },
      birthTime: { hour: '09', minute: '31' },
      location: { name: '上海', lat: 31.23, lon: 121.47 },
    };
    const partnerForm = {
      ...createDefaultPartnerForm(),
      displayName: '晚晴',
      gender: 'female' as const,
      birthDate: { year: 1995, month: 10, day: 8 },
      birthTime: { hour: '14', minute: '30' },
      location: { name: '杭州', lat: 30.27, lon: 120.15 },
      focusTags: ['总是误会'],
      consentConfirmed: true,
    };

    const received: unknown[] = [];
    await act(async () => {
      await flow!.generate({
        selfForm,
        partnerForm,
        relationType: 'romance',
        sourceBaziHistoryId: 'src-bazi-1',
        onReport: (r) => received.push(r),
        onError: (m) => { throw new Error(m); },
      });
    });

    expect(received).toHaveLength(1);
    expect(authFetch).toHaveBeenCalledTimes(1);
    const reqBody = JSON.parse((vi.mocked(authFetch).mock.calls[0][1] as RequestInit).body as string);
    expect(reqBody).not.toHaveProperty('viewOnly');
    expect(reqBody).not.toHaveProperty('existingReportId');
    expect(reqBody.partner.location.lat).toBe(30.27);

    const items = useHistoryStore.getState().items;
    expect(items).toHaveLength(1);
    expect(items[0].subType).toBe('bazi-compatibility');
    expect(items[0].model).toBe('local-corpus');
    const rd = items[0].reportData as { schemaVersion: number; report: { views: Record<string, unknown>; sourceBaziHistoryId?: string | null } };
    expect(rd.schemaVersion).toBe(2);
    expect(Object.keys(rd.report.views).sort()).toEqual(['friendship', 'marriage', 'partnership', 'romance']);
    expect(rd.report.sourceBaziHistoryId).toBe('src-bazi-1');
    expect(unwrapCompatibilityReport(items[0].reportData)?.relationType).toBe('romance');
  });

  it('unwrapCompatibilityReport 只接受 schemaVersion===2 的包裹结构，拒绝旧版直存对象与空值', () => {
    expect(unwrapCompatibilityReport(sampleReport)).toBeNull();
    expect(unwrapCompatibilityReport({ schemaVersion: 1, report: sampleReport })).toBeNull();
    expect(unwrapCompatibilityReport(null)).toBeNull();
    expect(unwrapCompatibilityReport({ schemaVersion: 2, report: sampleReport })).toEqual(sampleReport);
  });
});

describe('useCompatibilityFlow 请求体与解包精确分支', () => {
  it('partnerForm.focusTags 与 location.timezone 原样传递；consentConfirmed 恒为 true', async () => {
    const { authFetch } = await import('@/lib/api/client');
    vi.mocked(authFetch).mockResolvedValue(
      new Response(JSON.stringify(sampleReport), { status: 200, headers: { 'Content-Type': 'application/json' } })
    );
    let flow: ReturnType<typeof useCompatibilityFlow> | null = null;
    function Capture() { flow = useCompatibilityFlow(); return null; }
    render(<Capture />);
    await act(async () => {
      await flow!.generate({
        selfForm: createDefaultBaziFormData(),
        partnerForm: {
          ...createDefaultPartnerForm(),
          birthTime: { hour: '10', minute: '20' },
          location: { name: '上海', lat: 31.23, lon: 121.47, timezone: 'Asia/Shanghai' },
          focusTags: ['总是误会'],
        },
        relationType: 'marriage',
        onReport: () => {},
        onError: (m) => { throw new Error(m); },
      });
    });
    const body = JSON.parse((vi.mocked(authFetch).mock.calls[0][1] as RequestInit).body as string);
    expect(body.consentConfirmed).toBe(true);
    expect(body.focusTags).toEqual(['总是误会']);
    expect(body.partner.location.timezone).toBe('Asia/Shanghai');
  });

  it('unwrapCompatibilityReport 对 report 为 null、缺 views、缺 chartFacts 均返回 null', () => {
    expect(unwrapCompatibilityReport({ schemaVersion: 2, report: null })).toBeNull();
    expect(unwrapCompatibilityReport({ schemaVersion: 2, report: { chartFacts: {} } })).toBeNull();
    expect(unwrapCompatibilityReport({ schemaVersion: 2, report: { views: {} } })).toBeNull();
    expect(unwrapCompatibilityReport('string')).toBeNull();
  });
});

describe('useCompatibilityFlow 错误消息解析三分支', () => {
  it('HTTP 400 时优先取 error 字段、其次取 message 字段、都没有时回退默认文案', async () => {
    const { authFetch } = await import('@/lib/api/client');
    const cases: Array<[unknown, string]> = [
      [{ error: '请确认已获得对方同意', message: '另一句' }, '请确认已获得对方同意'],
      [{ error: 123, message: '参数格式不对' }, '参数格式不对'],
      [{}, '合盘生成失败'],
    ];
    for (const [payload, expected] of cases) {
      cleanup();
      useHistoryStore.setState({ items: [] });
      vi.mocked(authFetch).mockResolvedValueOnce(
        new Response(JSON.stringify(payload), { status: 400 })
      );
      let flow: ReturnType<typeof useCompatibilityFlow> | null = null;
      function Capture() { flow = useCompatibilityFlow(); return null; }
      render(<Capture />);
      const errs: string[] = [];
      await act(async () => {
        await flow!.generate({
          selfForm: createDefaultBaziFormData(),
          partnerForm: {
            ...createDefaultPartnerForm(),
            birthTime: { hour: '10', minute: '20' },
            location: { name: '上海', lat: 31.23, lon: 121.47 },
          },
          relationType: 'romance',
          onReport: () => {},
          onError: (m) => errs.push(m),
        });
      });
      expect(errs).toEqual([expected]);
      expect(useHistoryStore.getState().items).toHaveLength(0);
    }
  });
});
