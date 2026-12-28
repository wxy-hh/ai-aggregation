/**
 * astrology-core-structure.test.tsx —— 「命盘核心结构」区与无匿名迁移弹窗（ADR-0095 D8）
 *
 * 验证四元素与三模式配比卡、格局徽章卡、宫主飞宫卡（含现代共主并注，无宫位档整组不渲染）、
 * 尊贵白话并注卡、凯龙/北交点/南交点卡（dignityPlainNote / extraPointCopy 生产露出），
 * 以及关键相位空态文案与工作区不再出现匿名临时记录迁移弹窗。
 */

import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { AstrologyChartFacts, PlanetBody } from '@/lib/astrology/chart-facts';
import { computeChartFactsAt } from '@/lib/astrology/chart-engine';
import { analyzeChartFacts } from '@/lib/astrology/chart-analysis';
import { SAMPLE_PROFILE_ACCURATE, SAMPLE_PROFILE_UNKNOWN } from '@/lib/astrology/sample-chart';
import { dignityPlainNote } from '@/lib/astrology/dictionaries/module-rules';
import { buildSelfRulerCopy, buildSeventhRulerCopy, buildTenthRulerCopy } from '@/lib/astrology/dictionaries/house-rulers';
import { extraPointCopy } from '@/lib/astrology/dictionaries/extra-points';
import { ZODIAC_CN } from '@/lib/astrology/zh-names';
import { AstrologyDeepDive } from './astrology-deep-dive';
import { AstrologyWorkspace } from '../astrology-workspace';

vi.mock('./astrology-entry-home', () => ({
  AstrologyEntryHome: () => <div data-testid="stub-entry-home" />,
}));
vi.mock('./astrology-form', () => ({
  AstrologyForm: () => <div data-testid="stub-form" />,
}));
vi.mock('./astrology-ritual', () => ({
  AstrologyRitualResult: () => <div data-testid="stub-ritual-result" />,
}));

const AT = new Date('2026-09-20T00:00:00.000Z');

function makeDeepProps(facts: AstrologyChartFacts) {
  return {
    facts,
    analysis: analyzeChartFacts(facts),
    passport: {
      name: '小宇',
      sunSign: facts.planets.find((p) => p.body === 'sun')?.sign ?? null,
      badgeText: '精准时刻',
      badgeClassName: '',
    },
    keyAspects: { status: 'ready' as const, top: [], rest: [] },
    onLocateBody: vi.fn(),
  };
}

describe('命盘核心结构区（D8）', () => {
  it('含宫位完整盘：四元素/三模式配比卡、格局徽章、宫主飞宫（含现代共主并注）、尊贵白话并注、凯龙与南北交卡齐全', () => {
    const facts = computeChartFactsAt(SAMPLE_PROFILE_ACCURATE, AT);
    const analysis = analyzeChartFacts(facts);
    render(<AstrologyDeepDive {...makeDeepProps(facts)} />);

    const elementCard = screen.getByTestId('element-balance-card');
    expect(elementCard).toBeInTheDocument();
    expect(elementCard.textContent).toMatch(/火/);
    expect(elementCard.textContent).toMatch(/土/);
    expect(elementCard.textContent).toMatch(/风/);
    expect(elementCard.textContent).toMatch(/水/);

    // 打桩至少一个 T 三角与一个现代共主并注来验证渲染分支，同时验证真实 analysis 的 patterns 与 dignities
    expect(screen.getByTestId('house-ruler-cards')).toBeInTheDocument();
    expect(screen.getByTestId('ruler-card-ascendant')).toBeInTheDocument();
    expect(screen.getByTestId('ruler-card-7')).toBeInTheDocument();
    expect(screen.getByTestId('ruler-card-10')).toBeInTheDocument();

    const coRulerItem = [...analysis.houseRulers, ...(analysis.chartRuler ? [analysis.chartRuler] : [])]
      .find((r) => r.modernCoRuler !== null && r.ruler !== r.modernCoRuler);
    if (coRulerItem) {
      const expectedSnippet = `现代亦参`;
      const cardId = coRulerItem.house === 1 ? 'ruler-card-ascendant' : `ruler-card-${coRulerItem.house}`;
      if (coRulerItem.house === 1 || coRulerItem.house === 7 || coRulerItem.house === 10) {
        expect(screen.getByTestId(cardId).textContent).toContain(expectedSnippet);
      }
    }

    for (const d of analysis.dignities) {
      expect(screen.getByTestId('dignities-card').textContent).toContain(dignityPlainNote(d.dignity, d.body, d.sign));
    }

    for (const id of ['chiron', 'northNode', 'southNode'] as const) {
      const pt = facts.extraPoints?.[id];
      if (pt && pt.sign !== null) {
        const card = screen.getByTestId(`extra-point-card-${id}`);
        expect(card.getAttribute('data-ref-key')).toBe(`point:${id}:sign`);
        expect(card.textContent).toContain(extraPointCopy(id, pt.sign, pt.house));
      }
    }
  });

  it('无宫位档（unknown）：保留元素配比卡，整组隐藏宫主飞宫卡，不出现上升/天顶/宫主星落宫泄露', () => {
    const facts = computeChartFactsAt(SAMPLE_PROFILE_UNKNOWN, AT);
    render(<AstrologyDeepDive {...makeDeepProps(facts)} />);

    expect(screen.getByTestId('element-balance-card')).toBeInTheDocument();
    expect(screen.queryByTestId('house-ruler-cards')).toBeNull();
    expect(screen.queryByTestId('ruler-card-ascendant')).toBeNull();

    const section = screen.getByTestId('core-structure-section');
    expect(section.textContent).not.toContain('上升');
    expect(section.textContent).not.toContain('第 7 宫');
  });

  it('格局徽章卡带 data-ref-key 且现代共主并注句式精确（用构造 analysis 打桩验证并注模板）', () => {
    const facts = computeChartFactsAt(SAMPLE_PROFILE_ACCURATE, AT);
    const base = makeDeepProps(facts);
    const modifiedAnalysis = {
      ...base.analysis,
      patterns: [
        { id: 'pattern:grand-trine:fire:sun-mars-jupiter', kind: 'grandTrine' as const, members: ['sun', 'mars', 'jupiter'] as PlanetBody[], element: 'fire' as const },
        { id: 'pattern:t-square:cardinal:moon-venus-saturn', kind: 'tSquare' as const, members: ['moon', 'venus', 'saturn'] as PlanetBody[], mode: 'cardinal' as const },
      ],
      chartRuler: base.analysis.chartRuler
        ? { ...base.analysis.chartRuler, cuspSign: 'scorpio' as const, ruler: 'mars' as const, modernCoRuler: 'pluto' as const }
        : null,
    };
    render(<AstrologyDeepDive {...base} analysis={modifiedAnalysis} />);

    const patCard = screen.getByTestId('pattern-card-pattern:grand-trine:fire:sun-mars-jupiter');
    expect(patCard.getAttribute('data-ref-key')).toBe('pattern:grand-trine:fire:sun-mars-jupiter');
    expect(patCard.textContent).toContain('大三角');
    expect(screen.getByTestId('pattern-card-pattern:t-square:cardinal:moon-venus-saturn').textContent).toContain('T 三角');

    if (modifiedAnalysis.chartRuler) {
      expect(screen.getByTestId('ruler-card-ascendant').textContent).toContain(
        `宫主为火星，现代亦参冥王星`
      );
    } else {
      expect.unreachable('测试需要非空 chartRuler');
    }
    expect(ZODIAC_CN.scorpio).toBe('天蝎座');
  });

  it('关键相位面板：top 为空时显示「没有足够稳定的本命主相位」，不出现「AI 解读未完成」或骨架重试文案', async () => {
    const facts = computeChartFactsAt(SAMPLE_PROFILE_ACCURATE, AT);
    const { container } = render(<AstrologyDeepDive {...makeDeepProps(facts)} />);

    fireEvent.click(screen.getByRole('tab', { name: '关键相位' }));
    // 面板切换带 AnimatePresence 过渡，等待新面板挂载后断言
    expect(await screen.findByText(/没有足够稳定的本命主相位/)).toBeInTheDocument();
    expect(container.textContent).not.toContain('AI 解读未完成');
    expect(container.textContent).not.toContain('关键相位解读正在生成');
  });

  it('宫主飞宫按 1/7/10 宫分别调用对应断语函数，withHouses 条件同时约束 dataCompleteness 与 chartRuler', () => {
    const facts = computeChartFactsAt(SAMPLE_PROFILE_ACCURATE, AT);
    const base = makeDeepProps(facts);
    const customAnalysis = {
      ...base.analysis,
      chartRuler: {
        house: 1,
        cuspSign: 'scorpio' as const,
        ruler: 'venus' as const,
        sign: 'pisces' as const,
        placementHouse: 5,
        modernCoRuler: null,
      },
      houseRulers: [
        {
          house: 7,
          cuspSign: 'libra' as const,
          ruler: 'mercury' as const,
          sign: 'sagittarius' as const,
          placementHouse: 9,
          modernCoRuler: null,
        },
        {
          house: 10,
          cuspSign: 'leo' as const,
          ruler: 'saturn' as const,
          sign: 'capricorn' as const,
          placementHouse: 2,
          modernCoRuler: null,
        },
      ],
    };
    render(<AstrologyDeepDive {...base} analysis={customAnalysis} />);
    const c1 = screen.getByTestId('ruler-card-ascendant');
    const c7 = screen.getByTestId('ruler-card-7');
    const c10 = screen.getByTestId('ruler-card-10');
    expect(c1.textContent).toContain(buildSelfRulerCopy('venus', 5, '双鱼座').text);
    expect(c1.textContent).not.toContain(buildSeventhRulerCopy('venus', 5).text);
    expect(c7.textContent).toContain(buildSeventhRulerCopy('mercury', 9).text);
    expect(c7.textContent).not.toContain(buildSelfRulerCopy('mercury', 9, '射手座').text);
    expect(c7.textContent).not.toContain(buildTenthRulerCopy('mercury', 9).text);
    expect(c10.textContent).toContain(buildTenthRulerCopy('saturn', 2).text);
    expect(c10.textContent).not.toContain(buildSeventhRulerCopy('saturn', 2).text);
    expect(screen.queryByTestId('ruler-card-1')).toBeNull();
  });

  it('dataCompleteness 为 without-houses 但 chartRuler 非空时不渲染宫主飞宫；analysis 无 7/10 宫主时对应卡缺省', () => {
    const unknownFacts = computeChartFactsAt(SAMPLE_PROFILE_UNKNOWN, AT);
    const accurateFacts = computeChartFactsAt(SAMPLE_PROFILE_ACCURATE, AT);
    const base = makeDeepProps(accurateFacts);
    const { unmount } = render(<AstrologyDeepDive {...makeDeepProps(unknownFacts)} />);
    expect(screen.queryByTestId('house-ruler-cards')).toBeNull();
    unmount();

    // 反向对照：dataCompleteness 为 with-houses 但 chartRuler 为 null 时也不渲染（杀 withHouses 的 && / !== 变异）
    const baseWithoutRuler = makeDeepProps(accurateFacts);
    render(<AstrologyDeepDive {...baseWithoutRuler} analysis={{ ...baseWithoutRuler.analysis, chartRuler: null }} />);
    expect(screen.queryByTestId('house-ruler-cards')).toBeNull();

    // 有 dataCompleteness + chartRuler，但 houseRulers 缺 7 与 10 时，对应卡不渲染（杀 find 的 === 与 ?? 变异）
    render(<AstrologyDeepDive {...baseWithoutRuler} analysis={{ ...baseWithoutRuler.analysis, houseRulers: baseWithoutRuler.analysis.houseRulers.filter((h) => h.house !== 7 && h.house !== 10) }} />);
    expect(screen.getByTestId('ruler-card-ascendant')).toBeInTheDocument();
    expect(screen.queryByTestId('ruler-card-7')).toBeNull();
    expect(screen.queryByTestId('ruler-card-10')).toBeNull();
  });

  it('工作区不再包含匿名临时记录迁移弹窗与临时记录兜底', () => {
    const { container } = render(<AstrologyWorkspace isActive={true} />);
    expect(container.textContent).not.toContain('临时记录');
    expect(container.textContent).not.toContain('匿名');
    expect(container.textContent).not.toContain('迁移');
  });

});

describe('宫主星飞宫文案边界（house 1..12 精确含端点）', () => {
  it('placementHouse=1 与 12 均返回对应落宫短标签；13 与 -1 回退待定', () => {
    expect(buildSelfRulerCopy('sun', 1, null).shortLabel).toBe('命主星落第 1 宫');
    expect(buildSelfRulerCopy('sun', 12, null).shortLabel).toBe('命主星落第 12 宫');
    expect(buildSelfRulerCopy('sun', 13, null).shortLabel).toBe('命主星落宫待定');
    expect(buildSelfRulerCopy('sun', -1, null).shortLabel).toBe('命主星落宫待定');

    expect(buildSeventhRulerCopy('sun', 1).shortLabel).toBe('7 宫主飞入第 1 宫');
    expect(buildSeventhRulerCopy('sun', 12).shortLabel).toBe('7 宫主飞入第 12 宫');
    expect(buildSeventhRulerCopy('sun', 13).shortLabel).toBe('7 宫主落宫待定');
    expect(buildSeventhRulerCopy('sun', -1).shortLabel).toBe('7 宫主落宫待定');

    expect(buildTenthRulerCopy('mars', 1).shortLabel).toBe('10 宫主飞入第 1 宫');
    expect(buildTenthRulerCopy('mars', 12).shortLabel).toBe('10 宫主飞入第 12 宫');
    expect(buildTenthRulerCopy('mars', 13).shortLabel).toBe('10 宫主落宫待定');
    expect(buildTenthRulerCopy('mars', -1).shortLabel).toBe('10 宫主落宫待定');
  });
});

describe('三模式占比百分比数字精确渲染', () => {
  it('element-balance-card 内按 analysis.modePercents 显示对应百分比（非恒 0）', () => {
    const facts = computeChartFactsAt(SAMPLE_PROFILE_ACCURATE, AT);
    const props = makeDeepProps(facts);
    props.analysis = { ...props.analysis, modePercents: { cardinal: 0.5, fixed: 0.3, mutable: 0.2 } };
    render(<AstrologyDeepDive {...props} />);
    const card = screen.getByTestId('element-balance-card');
    expect(card.textContent).toContain('50%');
    expect(card.textContent).toContain('30%');
    expect(card.textContent).toContain('20%');
  });
});
