import { beforeEach, describe, expect, it } from 'vitest';
import { useDestinyWorkspaceStore } from './destiny-workspace-store';
import { createDefaultQimenFormData } from '@/app/destiny/_components/qimen-mappers';
import type { QimenAnalysisBaseResult } from '@/app/destiny/_components/qimen-types';

const MOCK_BASE_RESULT: QimenAnalysisBaseResult = {
  schemaVersion: 2,
  juMethod: 'chaibu',
  timeKongWang: '戌亥',
  dayKongWang: '午未',
  stance: { level: 'favorable', label: '偏顺', reasons: ['依据一', '依据二', '依据三'] },
  chartTitle: '立春 下元 阳遁2局',
  chartMeta: {
    dun: '阳遁',
    ju: '2局',
    horsePosition: '申',
    valueSymbol: '天心',
    valueDoor: '开门',
    xunshou: '甲辰',
    riGan: '壬',
    shiGan: '庚',
  },
  board: [],
  disclaimer: '仅供民俗参考',
};

const MOCK_SECTIONS = {
  strategyOverview: { overallAssessment: '整体较顺', actionSuggestions: ['一', '二', '三'], riskAlerts: ['一', '二', '三'] },
  timingWindows: [{ period: '辰时', guidance: '宜推进' }],
  chartSummary: '总结',
};

describe('destiny-workspace-store 奇门同步 action（ADR-0094）', () => {
  beforeEach(() => {
    useDestinyWorkspaceStore.getState().resetAllWorkspaces();
  });

  it('beginQimenSession 进入表单加载态并清空上次结果与错误', () => {
    useDestinyWorkspaceStore.getState().applyQimenSyncResult({ baseResult: MOCK_BASE_RESULT, sections: MOCK_SECTIONS });
    useDestinyWorkspaceStore.getState().beginQimenSession();
    const s = useDestinyWorkspaceStore.getState().qimen;
    expect(s.blockingLoading).toBe(true);
    expect(s.baseResult).toBeNull();
    expect(s.sections).toEqual({});
    expect(s.error).toBeNull();
  });

  it('applyQimenSyncResult 原子写入 baseResult 与 sections 并推进到结果态', () => {
    useDestinyWorkspaceStore.getState().beginQimenSession();
    useDestinyWorkspaceStore.getState().applyQimenSyncResult({ baseResult: MOCK_BASE_RESULT, sections: MOCK_SECTIONS });
    const s = useDestinyWorkspaceStore.getState().qimen;
    expect(s.step).toBe('result');
    expect(s.lastView).toBe('result');
    expect(s.hasResult).toBe(true);
    expect(s.blockingLoading).toBe(false);
    expect(s.baseResult?.chartTitle).toBe('立春 下元 阳遁2局');
    expect(s.sections.chartSummary).toBe('总结');
  });

  it('failQimenSession / abortQimenSession / restoreQimenWorkspace 状态不变式正确', () => {
    useDestinyWorkspaceStore.getState().beginQimenSession();
    useDestinyWorkspaceStore.getState().failQimenSession('起局失败', 'unknown');
    expect(useDestinyWorkspaceStore.getState().qimen.error).toBe('起局失败');
    expect(useDestinyWorkspaceStore.getState().qimen.blockingLoading).toBe(false);

    useDestinyWorkspaceStore.getState().abortQimenSession();
    expect(useDestinyWorkspaceStore.getState().qimen.error).toBeNull();

    const formData = { ...createDefaultQimenFormData(), description: '历史问题描述十个字以上' };
    useDestinyWorkspaceStore.getState().restoreQimenWorkspace({ baseResult: MOCK_BASE_RESULT, sections: MOCK_SECTIONS, formData });
    const s = useDestinyWorkspaceStore.getState().qimen;
    expect(s.step).toBe('result');
    expect(s.formData.description).toBe('历史问题描述十个字以上');
    expect(s.fieldErrors).toEqual({});
  });

  it('类型防线：QimenUIPatchState 在编译期剔除 baseResult 字段', () => {
    const accept = (_p: import('./destiny-workspace-store').QimenUIPatchState) => true;
    // @ts-expect-error QimenUIPatchState 排他剔除了 baseResult，编译期不可写入
    const illegalResult = accept({ baseResult: MOCK_BASE_RESULT });
    expect(typeof accept({} as never)).toBe('boolean');
    expect(illegalResult).toBe(true);
  });
});
