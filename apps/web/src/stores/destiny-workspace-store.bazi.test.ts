import { beforeEach, describe, expect, it } from 'vitest';
import { useDestinyWorkspaceStore } from './destiny-workspace-store';
import { createDefaultBaziFormData } from '@/app/destiny/_components/bazi-mappers';
import type { DestinyReport } from '@/app/destiny/_components/types';

function report(headline: string): DestinyReport {
  return {
    schemaVersion: 2,
    profile: { name: '张三', genderLabel: '乾造', birthText: '1993年10月1日 09:31', locationText: '上海' },
    coreTone: { tag: '核心命理定调', chartSummary: '乾造：癸酉 辛酉 乙卯 辛巳', headline, description: '描述' },
    pillars: [], tenGods: [], elements: [],
    balanceInsight: { title: 't', value: 'v', tooltip: 'x' }, patternHighlights: [],
    modules: {
      personality: { title: 'p', summary: 's' }, career: { title: 'c', summary: 's' },
      love: { title: 'l', summary: 's' }, wealth: { title: 'w', summary: 's' }, health: { title: 'h', summary: 's' },
    },
    timeline: [],
  };
}

describe('destiny-workspace-store 八字本地会话状态迁移', () => {
  beforeEach(() => useDestinyWorkspaceStore.getState().resetAllWorkspaces());

  it('beginBaziSession 进入加载态；applyBaziComplete 原子写入完整报告并推进结果页', () => {
    useDestinyWorkspaceStore.getState().beginBaziSession('run-1');
    const init = useDestinyWorkspaceStore.getState().bazi;
    expect(init.blockingLoading).toBe(true);
    expect(init.hasResult).toBe(false);
    expect(init.activeReportHistoryId).toBe('run-1');

    const r = report('稳健有章法');
    useDestinyWorkspaceStore.getState().applyBaziComplete(r);
    const st = useDestinyWorkspaceStore.getState().bazi;
    expect(st.report).toEqual(r);
    expect(st.step).toBe('result');
    expect(st.lastView).toBe('result');
    expect(st.hasResult).toBe(true);
    expect(st.blockingLoading).toBe(false);
    expect(st.streaming).toBe(false);
  });

  it('failBaziSession 记录错误并退出加载；abortBaziSession 安静取消不留错误', () => {
    useDestinyWorkspaceStore.getState().beginBaziSession('run-2');
    useDestinyWorkspaceStore.getState().failBaziSession('参数错误', 'validation');
    expect(useDestinyWorkspaceStore.getState().bazi.error).toBe('参数错误');
    expect(useDestinyWorkspaceStore.getState().bazi.blockingLoading).toBe(false);

    useDestinyWorkspaceStore.getState().abortBaziSession();
    expect(useDestinyWorkspaceStore.getState().bazi.error).toBeNull();
  });

  it('restoreBaziWorkspace 恢复 report 与 formData；resetWorkspace 清空', () => {
    const r = report('恢复报告');
    useDestinyWorkspaceStore.getState().restoreBaziWorkspace({
      historyId: 'h-1', report: r, formData: createDefaultBaziFormData(),
    });
    expect(useDestinyWorkspaceStore.getState().bazi.report?.coreTone.headline).toBe('恢复报告');
    expect(useDestinyWorkspaceStore.getState().bazi.activeReportHistoryId).toBe('h-1');
    useDestinyWorkspaceStore.getState().resetWorkspace('bazi');
    expect(useDestinyWorkspaceStore.getState().bazi.report).toBeNull();
  });
});
