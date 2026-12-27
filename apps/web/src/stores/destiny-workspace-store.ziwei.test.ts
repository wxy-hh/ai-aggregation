import { beforeEach, describe, expect, it } from 'vitest';
import { useDestinyWorkspaceStore } from './destiny-workspace-store';
import { createDefaultBaziFormData } from '@/app/destiny/_components/bazi-mappers';
import type { ZiweiReport } from '@repo/shared';

function makeReport(name = '张三'): ZiweiReport {
  return {
    schemaVersion: 2,
    profile: { name, genderLabel: '男', birthText: '1990-5-15 巳时', locationText: '北京' },
    chartData: {
      solarDate: '1990-5-15', lunarDate: '四月廿一', chineseDate: '庚午', time: '巳时', timeRange: '09-11',
      sign: '金牛', zodiac: '马', yearStem: '庚', yearBranch: '午', soulPalaceBranch: '子', bodyPalaceBranch: '午',
      soul: '贪狼', body: '文昌', fiveElementsClass: '木三局', sihua: { lu: '太阳', quan: '武曲', ke: '太阴', ji: '天同' },
      palaces: [],
    },
    patterns: [],
    overviewModules: {
      personality: { title: '命宫', summary: '性格' },
      career: { title: '官禄', summary: '事业' },
      wealth: { title: '财帛', summary: '财运' },
      love: { title: '夫妻', summary: '感情' },
      health: { title: '疾厄', summary: '健康' },
    },
    palaceAnalysis: [{ key: 'soul', label: '命宫', summary: '总论', suggestions: [], cautions: [] }],
    timeline: [],
    relations: { summary: '', opportunities: [], risks: [], actions: [] },
  };
}

describe('紫微工作区具名状态动作（本地 JSON 契约）', () => {
  beforeEach(() => useDestinyWorkspaceStore.getState().resetAllWorkspaces());

  it('beginZiweiSession 进入加载态并清空旧报告；applyZiweiReport 一次性落盘进入结果页', () => {
    useDestinyWorkspaceStore.getState().applyZiweiReport(makeReport('旧'));
    expect(useDestinyWorkspaceStore.getState().ziwei.hasResult).toBe(true);

    useDestinyWorkspaceStore.getState().beginZiweiSession();
    const loading = useDestinyWorkspaceStore.getState().ziwei;
    expect(loading.blockingLoading).toBe(true);
    expect(loading.report).toBeNull();
    expect(loading.hasResult).toBe(false);

    const rep = makeReport('新');
    useDestinyWorkspaceStore.getState().applyZiweiReport(rep);
    const after = useDestinyWorkspaceStore.getState().ziwei;
    expect(after.blockingLoading).toBe(false);
    expect(after.step).toBe('result');
    expect(after.report?.profile.name).toBe('新');
    expect(after.chartData).toBe(rep.chartData);
    expect(after.activePalaceLabel).toBe('命宫');
  });

  it('failZiweiSession 记录中文错误并释放加载态；abortZiweiSession 不写入错误', () => {
    useDestinyWorkspaceStore.getState().beginZiweiSession();
    useDestinyWorkspaceStore.getState().failZiweiSession('参数错误：请检查生辰', 'validation');
    expect(useDestinyWorkspaceStore.getState().ziwei.error).toContain('参数错误');
    expect(useDestinyWorkspaceStore.getState().ziwei.blockingLoading).toBe(false);

    useDestinyWorkspaceStore.getState().abortZiweiSession();
    expect(useDestinyWorkspaceStore.getState().ziwei.error).toBeNull();
  });

  it('restoreZiweiWorkspace 原子回填报告与表单；通用 patch 在类型层面受保护', () => {
    const rep = makeReport('恢复');
    const form = { ...createDefaultBaziFormData(), name: '恢复' };
    useDestinyWorkspaceStore.getState().restoreZiweiWorkspace({ report: rep, formData: form });
    expect(useDestinyWorkspaceStore.getState().ziwei.report?.profile.name).toBe('恢复');
    expect(useDestinyWorkspaceStore.getState().ziwei.formData.name).toBe('恢复');

    // @ts-expect-error report 属于受保护字段，不允许匿名 patch 写入
    useDestinyWorkspaceStore.getState().setWorkspaceState('ziwei', { report: null });
  });
});

describe('紫微 store 空 palaceAnalysis 兜底', () => {
  it('applyZiweiReport 与 restoreZiweiWorkspace 在 palaceAnalysis 为空数组时 activePalaceLabel 回退「命宫」', () => {
    const rep = { ...makeReport('空宫列表'), palaceAnalysis: [] };
    useDestinyWorkspaceStore.getState().applyZiweiReport(rep);
    expect(useDestinyWorkspaceStore.getState().ziwei.activePalaceLabel).toBe('命宫');
    useDestinyWorkspaceStore.getState().restoreZiweiWorkspace({ report: rep, formData: createDefaultBaziFormData() });
    expect(useDestinyWorkspaceStore.getState().ziwei.activePalaceLabel).toBe('命宫');
  });
});
