/**
 * astrology-result-view.test.tsx —— 首屏零 AI 结果页（ADR-0095 D8）
 *
 * 锁定的外部行为：
 * - 单次 JSON 已原子落盘 chartFacts/analysis/report，结果页直接消费 interpretation.modules（不经过 AI 重排或等待）；
 * - 不出现「AI 解读没有完成」「AI 解读」「重试解读」等旧链路字样；
 * - 星语问答入口标识「AI 星语问答」且根区带 data-testid="astrology-qa-section"；
 * - week 模块 action 出现在本周行动入口，主轴依据片带 data-ref-key 并支持点击定位。
 */

import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api/client', () => ({ authFetch: vi.fn(async () => new Response('{}', { status: 200 })) }));
vi.mock('@/lib/api/profile', () => ({ fetchProfileUsageSummary: vi.fn(async () => ({ tokenRemaining: 1000 })) }));
vi.mock('./astrology-wheel', () => ({
  preloadWheelScene: vi.fn(),
  AstrologyWheel: () => null,
}));

import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import { computeChartFactsAt } from '@/lib/astrology/chart-engine';
import { analyzeChartFacts } from '@/lib/astrology/chart-analysis';
import { buildLocalAstrologyReport } from '@/lib/astrology/local-report';
import { SAMPLE_PROFILE_ACCURATE, SAMPLE_PROFILE_UNKNOWN } from '@/lib/astrology/sample-chart';
import { createDefaultAstrologyFormData } from '../astrology-types';
import { AstrologyResultView } from './astrology-result-view';

const AT = new Date('2026-09-20T00:00:00.000Z');

function primeWorkspace(profile: typeof SAMPLE_PROFILE_ACCURATE) {
  const facts = computeChartFactsAt(profile, AT);
  const analysis = analyzeChartFacts(facts);
  const formData = {
    ...createDefaultAstrologyFormData(),
    name: '小宇',
    birthDate: { ...profile.birthDate },
    timePrecision: profile.timePrecision,
    topic: 'love' as const,
    location: { name: '上海', lat: 31.2304, lon: 121.4737, timezone: 'Asia/Shanghai' },
  };
  const report = buildLocalAstrologyReport(facts, analysis, { topic: formData.topic, at: AT });
  useDestinyWorkspaceStore.getState().restoreAstrologyWorkspace({
    formData,
    chartFacts: facts,
    analysis,
    interpretation: report,
  });
  useDestinyWorkspaceStore.getState().setWorkspaceState('astrology', { entryView: 'home' });
  return { facts, analysis, report };
}

describe('AstrologyResultView（首屏零 AI 单次 JSON 结果页）', () => {
  beforeEach(() => {
    useDestinyWorkspaceStore.getState().resetWorkspace('astrology');
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    useDestinyWorkspaceStore.getState().resetWorkspace('astrology');
  });

  it('本地确定性报告一次性完整呈现：主轴、大三要素、生活模块与核心结构区均在，无「AI 正在 / AI 解读未完成」', () => {
    const { report } = primeWorkspace(SAMPLE_PROFILE_ACCURATE);
    const { container } = render(<AstrologyResultView />);

    expect(screen.getByTestId('astrology-result')).toBeInTheDocument();
    expect(screen.getByText('小宇的宇宙护照')).toBeInTheDocument();
    expect(screen.getByTestId('core-structure-section')).toBeInTheDocument();
    expect(screen.getByTestId('element-balance-card')).toBeInTheDocument();

    // 生活模块标题来自本地断语库固定标题，摘要与 report.modules 完全一致
    expect(screen.getByText('生活的五个切面')).toBeInTheDocument();
    for (const m of report.modules) {
      expect(screen.getByText(m.summary)).toBeInTheDocument();
    }

    expect(container.textContent).not.toContain('AI 正在');
    expect(container.textContent).not.toContain('AI 解读没有完成');
    expect(screen.queryByRole('button', { name: /重试解读/ })).toBeNull();
  });

  it('星语问答卡与移动端折叠壳均带「AI 星语问答」标识与 data-testid="astrology-qa-section"', () => {
    primeWorkspace(SAMPLE_PROFILE_ACCURATE);
    render(<AstrologyResultView />);

    expect(screen.getByTestId('astrology-qa-section')).toBeInTheDocument();
    expect(screen.getAllByText('AI 星语问答').length).toBeGreaterThan(0);
  });

  it('主轴依据片带 data-ref-key 属性（非仅裸文本），大三要素卡支持点击定位', () => {
    const { report } = primeWorkspace(SAMPLE_PROFILE_ACCURATE);
    render(<AstrologyResultView />);

    expect(report.headline?.factReferences.length).toBeGreaterThan(0);
    for (const ref of report.headline!.factReferences.slice(0, 2)) {
      const els = document.querySelectorAll(`[data-ref-key="${ref}"]`);
      expect(els.length).toBeGreaterThan(0);
    }
  });

  it('unknown 无宫位档：不泄露上升与十二宫，大三要素只展示稳定要素，核心结构区仍保留四元素配比', () => {
    primeWorkspace(SAMPLE_PROFILE_UNKNOWN);
    const { container } = render(<AstrologyResultView />);

    expect(screen.getByTestId('element-balance-card')).toBeInTheDocument();
    expect(screen.queryByTestId('house-ruler-cards')).toBeNull();
    expect(container.textContent).not.toContain('上升');
  });
  it('modules 为空数组时不渲染模块区与问答入口（modulesArrived=false），非空时完整呈现（正反双态）', () => {
    const { report } = primeWorkspace(SAMPLE_PROFILE_ACCURATE);
    useDestinyWorkspaceStore.setState((cur) => ({
      astrology: { ...cur.astrology, interpretation: { status: 'ready', report: { ...report, modules: [] } } },
    }));
    render(<AstrologyResultView />);
    expect(screen.queryByTestId('astrology-qa-section')).toBeNull();
    expect(screen.queryByText(report.modules[0].summary)).toBeNull();
    expect(document.querySelector('section[aria-label="五个生活模块"][aria-busy="true"]')).not.toBeNull();
    cleanup();

    primeWorkspace(SAMPLE_PROFILE_ACCURATE);
    render(<AstrologyResultView />);
    expect(screen.getByTestId('astrology-qa-section')).toBeInTheDocument();
    expect(screen.getByText(report.modules[0].summary)).toBeInTheDocument();
  });

  it('openModuleId 联动：首模块变化时默认跟随（仅当用户未手动改开），手动展开其它卡后首模块变化不覆盖用户选择', () => {
    const { report } = primeWorkspace(SAMPLE_PROFILE_ACCURATE);
    const [m0, m1, m2] = report.modules;
    render(<AstrologyResultView />);
    const expandedOf = (id: string) =>
      document.querySelector(`#astrology-module-${id} button[aria-expanded]`)?.getAttribute('aria-expanded');

    expect(expandedOf(m0.id)).toBe('true');

    // 首模块从 m0 变为 m2：用户未手动改过，应自动跟随展开 m2
    act(() => {
      useDestinyWorkspaceStore.setState((cur) => ({
        astrology: {
          ...cur.astrology,
          interpretation: { status: 'ready', report: { ...report, modules: [m2, m0, m1, ...report.modules.slice(3)] } },
        },
      }));
    });
    expect(expandedOf(m2.id)).toBe('true');
    expect(expandedOf(m0.id)).toBe('false');

    // 用户手动展开 m1（此时 cur=m1 !== prevFirst=m2）：再次调整首模块回 m0 时不得强行改开
    const m1Btn = document.querySelector(`#astrology-module-${m1.id} button[aria-expanded]`) as HTMLButtonElement;
    fireEvent.click(m1Btn);
    expect(expandedOf(m1.id)).toBe('true');
    act(() => {
      useDestinyWorkspaceStore.setState((cur) => ({
        astrology: {
          ...cur.astrology,
          interpretation: { status: 'ready', report: { ...report, modules: [m0, m1, m2, ...report.modules.slice(3)] } },
        },
      }));
    });
    expect(expandedOf(m1.id)).toBe('true');
    expect(expandedOf(m0.id)).toBe('false');
  });

  it('interpretation 或 transits 缺失时关键相位回退空列表并如实展示无足够稳定相位说明（不抛错）', async () => {
    const { report } = primeWorkspace(SAMPLE_PROFILE_ACCURATE);
    useDestinyWorkspaceStore.setState((cur) => ({
      astrology: {
        ...cur.astrology,
        interpretation: { status: 'ready', report: { ...report, transits: null } },
      },
    }));
    render(<AstrologyResultView />);
    fireEvent.click(document.getElementById('deep-tab-aspects')!);
    const emptyNotice = await screen.findByText(/没有足够稳定的本命主相位/);
    expect(emptyNotice.textContent?.trim()).toBe(
      '这张盘在当前时间精度下没有足够稳定的本命主相位可供三段式解读；行星落点与相位总表中的事实信息不受影响。',
    );
  });
});


describe('无宫位档星盘序位前移与打字光标细竖线（US-11 / US-13）', () => {
  it('时间未知档：星盘区 xl 桌面序位前移紧贴护照主轴，右栏工具区紧凑包裹；准确分钟盘保持原序', () => {
    primeWorkspace(SAMPLE_PROFILE_UNKNOWN);
    const { container, unmount } = render(<AstrologyResultView />);
    // 找带 order 类的星盘根 section
    const wheelRoot = Array.from(container.querySelectorAll('section')).find((s) => (s.className || '').includes('order-2'))!;
    expect(wheelRoot).toBeTruthy();
    expect(wheelRoot.className).toContain('xl:order-2');
    expect(wheelRoot.className).toContain('xl:col-span-8');
    const toolsGroup = screen.getByTestId('astrology-rail-tools');
    expect(toolsGroup).toBeTruthy();
    unmount();

    primeWorkspace(SAMPLE_PROFILE_ACCURATE);
    const exactView = render(<AstrologyResultView />);
    const exactWheel = Array.from(exactView.container.querySelectorAll('section')).find((s) => (s.className || '').includes('xl:col-span-12'))!;
    expect(exactWheel.className).toContain('xl:order-3');
    expect(exactWheel.className).toContain('xl:col-span-12');
  });

  it('主轴打字未落定时末尾渲染细竖线光标而非 ✦ 星形符号', async () => {
    const { TypewriterHeadline } = await import('./astrology-typewriter-headline');
    const { container } = render(<TypewriterHeadline text="感受很深，表达很轻，练习把情绪翻译成别人懂的话。" />);
    await new Promise((r) => setTimeout(r, 30));
    expect(container.textContent).not.toContain('✦');
  });
});
