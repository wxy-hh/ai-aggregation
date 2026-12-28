/**
 * astrology-ritual.test.tsx —— 首屏短仪式与转场闸门（ADR-0095 D8）
 *
 * 锁定的外部行为：
 * - 最小仪式窗 900ms（300 / 600 / 900 三档），四段压三段，无 STAGE_4_AT；
 * - 第 3 段文案固定为「正在基于星盘事实整理你的宇宙重点」，全程不出现「AI 正在」；
 * - 转场条件：windowElapsed && factsReady && interpretation.status === 'ready'（缺任一不转场）；
 * - 「跳过动画」同样要求 factsReady 且 interpretation.status === 'ready'；
 * - 失败重算统一走 astrologySession.submit(formData)，由深模块重新拉取单次 JSON。
 */

import '@testing-library/jest-dom/vitest';
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./astrology-result-view', () => ({
  AstrologyResultView: () => <div data-testid="astrology-result-view" />,
}));

vi.mock('@/lib/astrology/chart-request', () => ({
  astrologySession: {
    submit: vi.fn(() => Promise.resolve()),
    abort: vi.fn(),
  },
}));

import { AstrologyRitualResult, ASTROLOGY_RITUAL_TIMING } from './astrology-ritual';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { astrologySession } from '@/lib/astrology/chart-request';
import { SAMPLE_CHART_ACCURATE } from '@/lib/astrology/sample-chart';
import { buildLocalAstrologyReport } from '@/lib/astrology/local-report';
import { analyzeChartFacts } from '@/lib/astrology/chart-analysis';
import { createDefaultAstrologyFormData } from '../astrology-types';

const READY_REPORT = buildLocalAstrologyReport(SAMPLE_CHART_ACCURATE, analyzeChartFacts(SAMPLE_CHART_ACCURATE), {
  at: new Date('2026-09-20T00:00:00.000Z'),
});

const submitMock = vi.mocked(astrologySession.submit);
const WINDOW_END_MS = ASTROLOGY_RITUAL_TIMING.WINDOW_END_AT;

function primeWorkspace(patch: {
  chartFacts?: typeof SAMPLE_CHART_ACCURATE | null;
  interpretationStatus?: 'idle' | 'pending' | 'ready';
  error?: string | null;
}) {
  const status = patch.interpretationStatus ?? 'pending';
  const facts = patch.chartFacts ?? null;
  useDestinyWorkspaceStore.getState().resetWorkspace('astrology');
  useDestinyWorkspaceStore.setState((cur) => ({
    astrology: {
      ...cur.astrology,
      step: 'form',
      entryView: 'loading',
      chartFacts: facts,
      analysis: facts ? analyzeChartFacts(facts) : null,
      interpretation: {
        status,
        report: status === 'ready' ? READY_REPORT : null,
      },
      error: patch.error ?? null,
      errorKind: patch.error ? 'model' : null,
    },
  }));
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe('AstrologyRitualResult（900ms 短仪式与零 AI 转场闸门）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    submitMock.mockReset();
    useDestinyWorkspaceStore.getState().resetWorkspace('astrology');
  });

  afterEach(() => {
    vi.useRealTimers();
    useDestinyWorkspaceStore.getState().resetWorkspace('astrology');
  });

  it('仪式节奏收敛为三段且窗口 900ms，导出不包含 STAGE_4_AT', () => {
    expect(WINDOW_END_MS).toBe(900);
    expect(ASTROLOGY_RITUAL_TIMING.STAGE_2_AT).toBe(300);
    expect(ASTROLOGY_RITUAL_TIMING.STAGE_3_AT).toBe(600);
    expect('STAGE_4_AT' in ASTROLOGY_RITUAL_TIMING).toBe(false);
  });

  it('事实或报告未齐：仪式窗走满也不转场，停在最后校准中且全程无「AI 正在」', () => {
    primeWorkspace({ chartFacts: null, interpretationStatus: 'pending' });
    const { container } = render(<AstrologyRitualResult />);

    advance(WINDOW_END_MS + 200);
    expect(useDestinyWorkspaceStore.getState().astrology.step).toBe('form');
    expect(screen.getAllByText('最后校准中…').length).toBeGreaterThan(0);
    expect(container.textContent).not.toContain('AI 正在');

    // 只有 facts、report 仍 pending 也不转场
    act(() => {
      useDestinyWorkspaceStore.setState((cur) => ({
        astrology: {
          ...cur.astrology,
          chartFacts: SAMPLE_CHART_ACCURATE,
          analysis: analyzeChartFacts(SAMPLE_CHART_ACCURATE),
        },
      }));
    });
    advance(100);
    expect(useDestinyWorkspaceStore.getState().astrology.step).toBe('form');
    expect(container.textContent).not.toContain('AI 正在');
  });

  it('第 3 段文案固定为「正在基于星盘事实整理你的宇宙重点」，facts 到位且 interpretation ready 满 900ms 即转场', () => {
    primeWorkspace({
      chartFacts: SAMPLE_CHART_ACCURATE,
      interpretationStatus: 'ready',
    });
    const { container } = render(<AstrologyRitualResult />);

    advance(ASTROLOGY_RITUAL_TIMING.STAGE_3_AT);
    expect(screen.getByText('正在基于星盘事实整理你的宇宙重点')).toBeInTheDocument();

    advance(WINDOW_END_MS - ASTROLOGY_RITUAL_TIMING.STAGE_3_AT - 1);
    expect(useDestinyWorkspaceStore.getState().astrology.step).toBe('form');

    advance(1);
    expect(useDestinyWorkspaceStore.getState().astrology.step).toBe('result');
    expect(screen.getByTestId('astrology-result-view')).toBeInTheDocument();
    expect(container.textContent).not.toContain('AI 解读');
  });

  it('跳过动画：factsReady 但未 ready 时禁用；双 ready 时可直达结果', () => {
    primeWorkspace({ chartFacts: SAMPLE_CHART_ACCURATE, interpretationStatus: 'pending' });
    render(<AstrologyRitualResult />);
    const skipBtn = screen.getByRole('button', { name: /跳过动画/ });
    expect(skipBtn).toBeDisabled();

    act(() => {
      useDestinyWorkspaceStore.getState().applyAstrologyResult({
        chartFacts: SAMPLE_CHART_ACCURATE,
        analysis: analyzeChartFacts(SAMPLE_CHART_ACCURATE),
        report: READY_REPORT,
      });
    });
    // applyAstrologyResult 只落数据、留在仪式相位：未走满 900ms 不自动转场，跳过按钮已可手动直达
    expect(useDestinyWorkspaceStore.getState().astrology.step).toBe('form');
    advance(WINDOW_END_MS - 1);
    expect(useDestinyWorkspaceStore.getState().astrology.step).toBe('form');
    const skipBtn2 = screen.getByRole('button', { name: '跳过动画，直接查看结果' });
    expect(skipBtn2).toBeEnabled();
    fireEvent.click(skipBtn2);
    expect(useDestinyWorkspaceStore.getState().astrology.step).toBe('result');
  });

  it('失败恢复卡点击「重新计算」统一调用 astrologySession.submit(formData)', () => {
    primeWorkspace({ chartFacts: SAMPLE_CHART_ACCURATE, interpretationStatus: 'pending', error: '星盘计算服务暂时异常' });
    render(<AstrologyRitualResult />);

    fireEvent.click(screen.getByRole('button', { name: '重新计算' }));
    expect(submitMock).toHaveBeenCalledTimes(1);
    expect(submitMock.mock.calls[0][0].birthDate).toEqual(
      useDestinyWorkspaceStore.getState().astrology.formData.birthDate
    );
  });

  it('真值在途：轮盘位先立起仪器本体，真值到后由星盘轮接管', () => {
    primeWorkspace({ chartFacts: null });
    const { rerender } = render(<AstrologyRitualResult />);
    expect(screen.getByTestId('astrology-wheel-frame')).toBeInTheDocument();

    act(() => {
      useDestinyWorkspaceStore.setState((cur) => ({
        astrology: {
          ...cur.astrology,
          chartFacts: SAMPLE_CHART_ACCURATE,
          analysis: analyzeChartFacts(SAMPLE_CHART_ACCURATE),
        },
      }));
    });
    rerender(<AstrologyRitualResult />);
    expect(screen.queryByTestId('astrology-wheel-frame')).toBeNull();
    expect(screen.getByLabelText('本命星盘')).toBeInTheDocument();
    expect(useDestinyWorkspaceStore.getState().astrology.chartFacts).not.toBeNull();
  });
  function stageListTexts() {
    const ol = Array.from(document.querySelectorAll('ol')).find((node) =>
      node.textContent?.includes('系统正在校准') || node.textContent?.includes('系统已校准')
    );
    return Array.from(ol!.querySelectorAll('li')).map((li) => li.textContent);
  }

  it('三段完成勾严格按 stage 与真实数据点亮：stage=1 全未完成；stage=2 仅首段完成；stage=3 双 ready 第 3 段完成', () => {
    primeWorkspace({ chartFacts: SAMPLE_CHART_ACCURATE, interpretationStatus: 'ready' });
    render(<AstrologyRitualResult />);

    // 初始（stage=1）：第 1、2、3 段均未完成
    expect(stageListTexts()).toEqual([
      '系统正在校准出生地与当地时区',
      '系统正在定位行星与月亮',
      '正在基于星盘事实整理你的宇宙重点',
    ]);

    // advance(400)：stage=2（300 到点、600 未到），第 1 段完成，第 2、3 段未完成
    advance(400);
    expect(stageListTexts()).toEqual([
      '系统已校准出生地与当地时区',
      '系统正在定位行星与月亮',
      '正在基于星盘事实整理你的宇宙重点',
    ]);
    expect(screen.queryByText('最后校准中…')).toBeNull();

    // advance(250)：累计 650ms（stage=3，window 900ms 未满），双 ready 时第 3 段完成
    advance(250);
    expect(stageListTexts()).toEqual([
      '系统已校准出生地与当地时区',
      '系统已定位行星与月亮',
      '宇宙重点已整理完成',
    ]);
  });

  it('stage=3 但只有 facts 而报告 pending：第 3 段不算完成；满 900ms 后展示「最后校准中…」', () => {
    primeWorkspace({ chartFacts: SAMPLE_CHART_ACCURATE, interpretationStatus: 'pending' });
    render(<AstrologyRitualResult />);

    expect(screen.queryByText('最后校准中…')).toBeNull();

    advance(650);
    expect(stageListTexts()).toEqual([
      '系统已校准出生地与当地时区',
      '系统已定位行星与月亮',
      '正在基于星盘事实整理你的宇宙重点',
    ]);
    expect(screen.queryByText('最后校准中…')).toBeNull();

    advance(300);
    expect(screen.getAllByText('最后校准中…').length).toBeGreaterThan(0);
    expect(useDestinyWorkspaceStore.getState().astrology.step).toBe('form');
  });

  it('reportReady 同时要求 status=ready 且 report 非空：report 存在但 status=pending 时不转场；status=ready 但 report=null 时也不转场', () => {
    // 反例 1：status='pending' 但 report 非空（异常中间态）——&& 变 || 后 reportReady 会误判 true 并在 900ms 后转场
    primeWorkspace({ chartFacts: SAMPLE_CHART_ACCURATE, interpretationStatus: 'pending' });
    act(() => {
      useDestinyWorkspaceStore.setState((cur) => ({
        astrology: {
          ...cur.astrology,
          interpretation: { status: 'pending', report: READY_REPORT },
        },
      }));
    });
    const { unmount } = render(<AstrologyRitualResult />);
    advance(1000);
    expect(useDestinyWorkspaceStore.getState().astrology.step).toBe('form');
    expect(useDestinyWorkspaceStore.getState().astrology.interpretation.status).toBe('pending');
    unmount();

    // 反例 2：status='ready' 但 report=null
    primeWorkspace({ chartFacts: SAMPLE_CHART_ACCURATE, interpretationStatus: 'ready' });
    act(() => {
      useDestinyWorkspaceStore.setState((cur) => ({
        astrology: {
          ...cur.astrology,
          interpretation: { status: 'ready', report: null },
        },
      }));
    });
    render(<AstrologyRitualResult />);
    advance(1000);
    expect(useDestinyWorkspaceStore.getState().astrology.step).toBe('form');
    expect(screen.getAllByText('最后校准中…').length).toBeGreaterThan(0);
  });
});

describe('仪式页跳过动画按钮可发现性（US-11）', () => {
  it('「跳过动画」渲染为带底边与半透明白底的实体小胶囊', () => {
    const view = render(<AstrologyRitualResult />);
    const btn = screen.getByRole('button', { name: /跳过动画|稍后才能跳过动画/ });
    expect(btn.className).toContain('rounded-full');
    expect(btn.className).toContain('border');
    expect(btn.className).toContain('bg-white/85');
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    view.unmount();
  });
});
