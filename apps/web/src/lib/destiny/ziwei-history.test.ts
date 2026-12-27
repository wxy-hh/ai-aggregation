import { beforeEach, describe, expect, it } from 'vitest';
import { saveZiweiHistoryRecord } from './ziwei-history';
import { useHistoryStore } from '@/stores/history-store';
import { createDefaultBaziFormData } from '@/app/destiny/_components/bazi-mappers';
import type { ZiweiReport } from '@repo/shared';

function sampleReport(): ZiweiReport {
  return {
    schemaVersion: 2,
    profile: { name: '李四', genderLabel: '女', birthText: '1992-08-20 午时', locationText: '上海' },
    chartData: {} as ZiweiReport['chartData'],
    patterns: [{ name: '紫府同宫', level: 'good', condition: '', bonus: [], breakHint: '', source: '' }],
    overviewModules: {
      personality: { title: '命宫', summary: '温和有主见' },
      career: { title: '官禄', summary: '稳' }, wealth: { title: '财帛', summary: '稳' },
      love: { title: '夫妻', summary: '好' }, health: { title: '疾厄', summary: '平' },
    },
    palaceAnalysis: [],
    timeline: [],
    relations: { summary: '', opportunities: [], risks: [], actions: [] },
  };
}

describe('saveZiweiHistoryRecord（schemaVersion:2 本地档案）', () => {
  beforeEach(() => useHistoryStore.setState({ items: [], isInitialized: true }));

  it('保存新报告：reportData 含 schemaVersion:2 与 report，model 为 local-corpus', () => {
    const item = saveZiweiHistoryRecord({ ...createDefaultBaziFormData(), name: '李四' }, sampleReport(), { id: 'h-1' });
    expect(item.model).toBe('local-corpus');
    expect(item.coreTone).toBe('紫府同宫');
    expect((item.reportData as { schemaVersion: number }).schemaVersion).toBe(2);
    const inStore = useHistoryStore.getState().getItemById('h-1');
    expect(inStore?.subType).toBe('ziwei');
  });
});

describe('ziwei-history 兜底分支', () => {
  beforeEach(() => useHistoryStore.setState({ items: [] }));

  it('无格局且无性格 title 时 coreTone 回退「紫微斗数」；无性格 summary 时 preview 用默认文案', () => {
    const rep = sampleReport();
    rep.patterns = [];
    rep.overviewModules.personality = { title: '', summary: '' };
    const item = saveZiweiHistoryRecord(createDefaultBaziFormData(), rep);
    expect(item.coreTone).toBe('紫微斗数');
    expect(item.preview).toBe('紫微斗数星盘分析');

    // patterns[0] 有 name 时优先用格名；只有 title 无 pattern 时用 title
    const rep2 = sampleReport();
    rep2.patterns = [];
    rep2.overviewModules.personality = { title: '命宫七杀', summary: '有主见' };
    expect(saveZiweiHistoryRecord(createDefaultBaziFormData(), rep2).coreTone).toBe('命宫七杀');
  });
});
