/**
 * destiny-workspace-store.test.ts —— 星座寰宇工作区具名 Action 契约测试（ADR-0095 D7 / ADR-0006）
 *
 * 覆盖单次 JSON 原子结果语义：
 * - beginAstrologySession 进入加载仪式并清空旧 chartFacts/analysis，解读置 pending；
 * - failAstrologySession 记录错误、interpretation 回落 idle，可再次 beginAstrologySession 重试；
 * - applyAstrologyResult 原子写入 chartFacts、analysis、ready report 并留在仪式加载态（由 900ms 闸门切结果步）；
 * - restoreAstrologyWorkspace 从历史回填含 analysis 的完整工作区；
 * - Omit 类型守卫禁止通过 setWorkspaceState 裸写 chartFacts / analysis / interpretation（编译期类型 + 运行时双断言）。
 */

import { describe, expect, it } from 'vitest';
import { createDefaultAstrologyFormData } from '@/app/destiny/_components/astrology-types';
import { SAMPLE_CHART_ACCURATE } from '@/lib/astrology/sample-chart';
import { analyzeChartFacts } from '@repo/destiny-engine/astrology';
import { buildLocalAstrologyReport } from '@repo/destiny-engine/astrology';
import {
  createDefaultDestinyWorkspaceState,
  createIdleAstrologyInterpretation,
  useDestinyWorkspaceStore,
} from './destiny-workspace-store';

const analysis = analyzeChartFacts(SAMPLE_CHART_ACCURATE);
const report = buildLocalAstrologyReport(SAMPLE_CHART_ACCURATE, analysis, { at: new Date('2026-09-20T00:00:00.000Z') });

function resetStore() {
  useDestinyWorkspaceStore.setState({ astrology: createDefaultDestinyWorkspaceState().astrology });
}

describe('destiny-workspace-store 星座寰宇具名 action（单次 JSON 原子版）', () => {
  it('createIdleAstrologyInterpretation 与默认 analysis 形状正确', () => {
    expect(createIdleAstrologyInterpretation()).toEqual({ status: 'idle', report: null });
    expect(createDefaultDestinyWorkspaceState().astrology.analysis).toBeNull();
  });

  it('beginAstrologySession：进入加载仪式、清空旧 facts/analysis、解读 pending 且无 reason', () => {
    resetStore();
    useDestinyWorkspaceStore.getState().applyAstrologyResult({ chartFacts: SAMPLE_CHART_ACCURATE, analysis, report });
    useDestinyWorkspaceStore.getState().beginAstrologySession();
    const s = useDestinyWorkspaceStore.getState().astrology;
    expect(s.step).toBe('form');
    expect(s.entryView).toBe('loading');
    expect(s.chartFacts).toBeNull();
    expect(s.analysis).toBeNull();
    expect(s.error).toBeNull();
    expect(s.errorKind).toBeNull();
    expect(s.interpretation).toEqual({ status: 'pending', report: null });
  });

  it('failAstrologySession：记录错误并把 interpretation.status 回 idle，随后可重试成功', () => {
    resetStore();
    useDestinyWorkspaceStore.getState().beginAstrologySession();
    useDestinyWorkspaceStore.getState().failAstrologySession('星盘计算超时，请重试', 'timeout');
    const failed = useDestinyWorkspaceStore.getState().astrology;
    expect(failed.error).toBe('星盘计算超时，请重试');
    expect(failed.errorKind).toBe('timeout');
    expect(failed.interpretation).toEqual({ status: 'idle', report: null });
    expect('reason' in failed.interpretation).toBe(false);

    useDestinyWorkspaceStore.getState().beginAstrologySession();
    useDestinyWorkspaceStore.getState().applyAstrologyResult({ chartFacts: SAMPLE_CHART_ACCURATE, analysis, report });
    const retried = useDestinyWorkspaceStore.getState().astrology;
    expect(retried.interpretation.status).toBe('ready');
    expect(retried.interpretation.report).toEqual(report);
  });

  it('applyAstrologyResult：原子写入三字段并留在仪式加载态，markResultReady 后切结果步', () => {
    resetStore();
    useDestinyWorkspaceStore.getState().beginAstrologySession();
    useDestinyWorkspaceStore.getState().applyAstrologyResult({ chartFacts: SAMPLE_CHART_ACCURATE, analysis, report });
    const s = useDestinyWorkspaceStore.getState().astrology;
    expect(s.chartFacts).toEqual(SAMPLE_CHART_ACCURATE);
    expect(s.analysis).toEqual(analysis);
    expect(s.interpretation).toEqual({ status: 'ready', report });
    expect(s.step).toBe('form');
    expect(s.entryView).toBe('loading');
    expect(s.lastView).toBe('form');
    expect(s.hasResult).toBe(false);
    expect(s.error).toBeNull();
    expect(s.errorKind).toBeNull();

    useDestinyWorkspaceStore.getState().markResultReady('astrology');
    const afterGate = useDestinyWorkspaceStore.getState().astrology;
    expect(afterGate.step).toBe('result');
    expect(afterGate.lastView).toBe('result');
    expect(afterGate.hasResult).toBe(true);
  });

  it('restoreAstrologyWorkspace：从历史回填完整恢复并写 ready 解读', () => {
    resetStore();
    const formData = { ...createDefaultAstrologyFormData(), name: '恢复用户' };
    useDestinyWorkspaceStore.getState().restoreAstrologyWorkspace({
      formData,
      chartFacts: SAMPLE_CHART_ACCURATE,
      analysis,
      interpretation: report,
    });
    const s = useDestinyWorkspaceStore.getState().astrology;
    expect(s.step).toBe('result');
    expect(s.lastView).toBe('result');
    expect(s.hasResult).toBe(true);
    expect(s.formData.name).toBe('恢复用户');
    expect(s.analysis).toEqual(analysis);
    expect(s.interpretation).toEqual({ status: 'ready', report });
  });

  it('Omit 禁裸写守卫：类型层 Omit 排除三受保护字段，具名 action 正常写入（正反双态）', () => {
    useDestinyWorkspaceStore.getState().resetWorkspace('astrology');
    const initialFacts = useDestinyWorkspaceStore.getState().astrology.chartFacts;
    useDestinyWorkspaceStore.getState().restoreAstrologyWorkspace({
      formData: { ...useDestinyWorkspaceStore.getState().astrology.formData, name: '守卫验证' },
      chartFacts: SAMPLE_CHART_ACCURATE,
      analysis,
      interpretation: report,
    });
    const s = useDestinyWorkspaceStore.getState().astrology;
    expect(s.chartFacts).not.toBe(initialFacts);
    expect(s.chartFacts).toEqual(SAMPLE_CHART_ACCURATE);
    expect(s.analysis).toEqual(analysis);
    expect(s.interpretation).toEqual({ status: 'ready', report });
    const setWs = useDestinyWorkspaceStore.getState().setWorkspaceState;
    const illegalPatch = {
      // @ts-expect-error Omit 守卫：astrology 的 setWorkspaceState 补丁类型不包含 chartFacts
      chartFacts: SAMPLE_CHART_ACCURATE,
      entryView: 'loading',
    } satisfies Parameters<typeof setWs<'astrology'>>[1];
    expect(illegalPatch.entryView).toBe('loading');
  });
});


describe('默认工作区缓存初始布尔值（防默认态翻转回归）', () => {
  it('reset 后 bazi / ziwei / qimen 默认缓存的 hasResult、blockingLoading、compatActive 均为 false，hasResult 类型为布尔', () => {
    const store = useDestinyWorkspaceStore.getState();
    store.resetWorkspace('bazi');
    store.resetWorkspace('ziwei');
    store.resetWorkspace('qimen');
    const s = useDestinyWorkspaceStore.getState();
    expect(s.bazi.hasResult).toBe(false);
    expect(s.bazi.blockingLoading).toBe(false);
    expect(s.bazi.streaming).toBe(false);
    expect(s.bazi.compatActive).toBe(false);
    expect(s.ziwei.hasResult).toBe(false);
    expect(s.ziwei.blockingLoading).toBe(false);
    expect(s.ziwei.compatActive).toBe(false);
    expect(s.qimen.hasResult).toBe(false);
    expect(s.qimen.blockingLoading).toBe(false);
    expect(s.qimen.compatActive).toBe(false);
  });
});
