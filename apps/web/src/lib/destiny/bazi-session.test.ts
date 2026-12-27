import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api/client', () => ({ authFetch: vi.fn() }));

import { authFetch } from '@/lib/api/client';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { useHistoryStore } from '@/stores/history-store';
import { createDefaultBaziFormData } from '@/app/destiny/_components/bazi-mappers';
import { baziSession, _resetBaziSessionForTest } from './bazi-session';
import type { DestinyReport } from '@/app/destiny/_components/types';

const authFetchMock = vi.mocked(authFetch);

function makeReport(): DestinyReport {
  return {
    schemaVersion: 2,
    profile: { name: '张三', genderLabel: '乾造（男命）', birthText: '1993年10月1日 09:31', locationText: '上海' },
    coreTone: { tag: '核心命理定调', chartSummary: '乾造：癸酉 辛酉 乙卯 辛巳', headline: '有主见也能听劝', description: '做事稳当，有节奏。' },
    pillars: [
      { label: '年柱', stem: '癸', branch: '酉', element: 'water', tooltip: '' },
      { label: '月柱', stem: '辛', branch: '酉', element: 'metal', tooltip: '' },
      { label: '日柱', stem: '乙', branch: '卯', element: 'wood', tooltip: '' },
      { label: '时柱', stem: '辛', branch: '巳', element: 'metal', tooltip: '' },
    ],
    elements: [],
    tenGods: [],
    balanceInsight: { title: '五行', value: '金', tooltip: '说明' },
    patternHighlights: [],
    lifeDimensions: [
      { key: 'career', label: '事业', level: 'strong', summary: '官星清透' },
      { key: 'wealth', label: '财运', level: 'steady', summary: '正财藏支' },
      { key: 'health', label: '健康', level: 'steady', summary: '作息规律' },
      { key: 'love', label: '感情', level: 'caution', summary: '日支逢冲' },
      { key: 'wisdom', label: '智慧/创造', level: 'strong', summary: '印星有力' },
    ],
    modules: {
      personality: { title: '稳', summary: 's' },
      career: { title: '进', summary: 's' },
      love: { title: '暖', summary: 's' },
      wealth: { title: '明', summary: 's' },
      health: { title: '养', summary: 's' },
    },
    timeline: [],
  };
}

function formData() {
  return {
    ...createDefaultBaziFormData(),
    name: '张三',
    calendarType: 'solar' as const,
    birthDate: { year: 1993, month: 10, day: 1 },
    birthTime: { hour: '09', minute: '31' },
    location: { name: '上海', lat: 31.23, lon: 121.47 },
  };
}

describe('baziSession（首屏零 AI 单次 JSON）', () => {
  beforeEach(() => {
    authFetchMock.mockReset();
    useDestinyWorkspaceStore.getState().resetAllWorkspaces();
    useHistoryStore.setState({ items: [] });
    _resetBaziSessionForTest();
  });
  afterEach(() => _resetBaziSessionForTest());

  it('一次 POST 返回 JSON 即进入结果页并落盘 v2 档案（local-corpus）', async () => {
    authFetchMock.mockResolvedValueOnce(new Response(JSON.stringify(makeReport()), { status: 200 }));
    await baziSession.start(formData());

    const st = useDestinyWorkspaceStore.getState().bazi;
    expect(st.step).toBe('result');
    expect(st.report?.schemaVersion).toBe(2);
    expect(st.report?.pillars[0].stem).toBe('癸');
    expect(st.blockingLoading).toBe(false);
    expect(st.streaming).toBe(false);
    expect(st.error).toBeNull();

    const items = useHistoryStore.getState().items.filter((i) => i.subType === 'bazi');
    expect(items).toHaveLength(1);
    expect(items[0].model).toBe('local-corpus');
    expect((items[0].reportData as { schemaVersion?: number }).schemaVersion).toBe(2);
  });

  it('HTTP 400（如缺经纬度）时显示服务端中文错误且不写档案', async () => {
    authFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: '请从城市列表中选定出生地' }), { status: 400 })
    );
    await baziSession.start(formData());
    const st = useDestinyWorkspaceStore.getState().bazi;
    expect(st.report).toBeNull();
    expect(st.error).toContain('城市列表');
    expect(useHistoryStore.getState().items).toHaveLength(0);
  });

  it('restoreFromHistory 只恢复 v2 档案；旧版记录返回 false 不改状态', () => {
    const saved = makeReport();
    const v2Item = {
      id: 'h2', type: 'destiny', subType: 'bazi', title: 't', preview: '', date: '', createdAt: 'c', updatedAt: 'u',
      model: 'local-corpus', formData: formData(), reportData: { schemaVersion: 2, report: saved }, coreTone: 't',
    };
    const oldItem = { ...v2Item, id: 'h1', reportData: { report: saved } };
    useHistoryStore.setState({ items: [v2Item, oldItem] as never });

    expect(baziSession.restoreFromHistory('h1')).toBe(false);
    expect(baziSession.restoreFromHistory('h2')).toBe(true);
    expect(useDestinyWorkspaceStore.getState().bazi.report?.coreTone.headline).toBe('有主见也能听劝');
  });

  it('非 JSON 响应（response.json() 返回非字符串 error 字段）时回退中文默认错误', async () => {
    authFetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 123 }), { status: 500 }));
    await baziSession.start(formData());
    expect(useDestinyWorkspaceStore.getState().bazi.error).toContain('系统异常');
  });

});
