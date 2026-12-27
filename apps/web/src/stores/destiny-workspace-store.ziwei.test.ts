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

  it('returnZiweiToForm 保留已填生辰、丢弃当前报告；切学科再切回仍停在表单，可重新提交', () => {
    const form = {
      ...createDefaultBaziFormData(),
      name: '林见微',
      location: { name: '北京市北京城区东城区', lat: 39.93, lon: 116.42 },
    };
    useDestinyWorkspaceStore.getState().restoreZiweiWorkspace({ report: makeReport('林见微'), formData: form });
    useDestinyWorkspaceStore.getState().setWorkspaceState('ziwei', {
      error: '上一轮的旧错误',
      errorKind: 'validation',
      fieldErrors: { name: '姓名有误' },
    });

    useDestinyWorkspaceStore.getState().returnZiweiToForm();
    const z = useDestinyWorkspaceStore.getState().ziwei;
    expect(z.step).toBe('form');
    expect(z.lastView).toBe('form');
    expect(z.hasResult).toBe(false);
    expect(z.report).toBeNull();
    expect(z.chartData).toBeNull();
    expect(z.error).toBeNull();
    expect(z.errorKind).toBeNull();
    expect(z.blockingLoading).toBe(false);
    expect(z.fieldErrors).toEqual({});
    expect(z.formData).toEqual(form); // 生辰原样保留

    // 切到别的学科再切回：restoreWorkspace 按 hasResult=false 停在表单，不会跳回已放弃的报告
    useDestinyWorkspaceStore.getState().restoreWorkspace('ziwei');
    expect(useDestinyWorkspaceStore.getState().ziwei.step).toBe('form');
    expect(useDestinyWorkspaceStore.getState().ziwei.formData.name).toBe('林见微');

    // 重新提交后正常进入结果页
    useDestinyWorkspaceStore.getState().beginZiweiSession();
    useDestinyWorkspaceStore.getState().applyZiweiReport(makeReport('新'));
    expect(useDestinyWorkspaceStore.getState().ziwei.step).toBe('result');
  });

  it('对照：resetWorkspace（重置表单）才清空生辰', () => {
    const form = { ...createDefaultBaziFormData(), name: '林见微' };
    useDestinyWorkspaceStore.getState().restoreZiweiWorkspace({ report: makeReport('林见微'), formData: form });
    useDestinyWorkspaceStore.getState().resetWorkspace('ziwei');
    const z = useDestinyWorkspaceStore.getState().ziwei;
    expect(z.step).toBe('form');
    expect(z.formData.name).toBe('');
    expect(z.hasResult).toBe(false);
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
