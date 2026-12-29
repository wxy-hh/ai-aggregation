/**
 * ziwei-workspace.test.tsx —— 紫微首屏主角顺序与右栏去重（Z-U1 / Z-U2，推翻吉格置顶旧裁决）
 */

import '@testing-library/jest-dom/vitest';
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZiweiWorkspace } from './ziwei-workspace';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import type { ZiweiChartData } from '@/app/destiny/_components/types';

vi.mock('./ziwei-palace-grid', () => ({
  ZiweiPalaceGrid: () => <div data-testid="mock-ziwei-palace-grid">十二宫星盘</div>,
}));
vi.mock('./ziwei-chart-header', () => ({
  ZiweiChartHeader: () => <div data-testid="mock-ziwei-chart-header">命主命牒头部</div>,
}));

function makeChart(): ZiweiChartData {
  const branches = ['寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥', '子', '丑'];
  return {
    solarDate: '1990-5-15',
    lunarDate: '一九九〇年四月廿一',
    chineseDate: '庚午 辛巳 庚辰 壬午',
    time: '午时',
    timeRange: '11:00~13:00',
    sign: '金牛',
    zodiac: '马',
    yearStem: '庚',
    yearBranch: '午',
    soulPalaceBranch: '寅',
    bodyPalaceBranch: '午',
    soul: '禄存',
    body: '火星',
    fiveElementsClass: '木三局',
    sihua: { lu: '太阳', quan: '武曲', ke: '太阴', ji: '天同' },
    palaces: branches.map((branch, idx) => ({
      name: ['命宫', '兄弟', '夫妻', '子女', '财帛', '疾厄', '迁移', '仆役', '官禄', '田宅', '福德', '父母'][idx],
      heavenlyStem: '甲',
      earthlyBranch: branch,
      isBodyPalace: branch === '午',
      isOriginalPalace: false,
      majorStars: [],
      minorStars: [],
      adjectiveStars: [],
      changsheng12: '长生',
      stageRange: [3 + idx * 10, 12 + idx * 10],
      stageStem: '甲',
      ages: [],
    })),
  } as unknown as ZiweiChartData;
}

function seedResult() {
  const chartData = makeChart();
  act(() => {
    useDestinyWorkspaceStore.setState((s) => ({
      activeModule: 'ziwei',
      ziwei: {
        ...s.ziwei,
        step: 'result',
        activePalaceLabel: '命宫',
        chartData,
        report: {
          schemaVersion: 2,
          chartData,
          palaceAnalysis: Array.from({ length: 12 }, (_, i) => ({
            label: ['命宫', '兄弟', '夫妻', '子女', '财帛', '疾厄', '迁移', '仆役', '官禄', '田宅', '福德', '父母'][i],
            summary: '该宫白话总论正文。',
            suggestions: ['REPEATED_ACTION_SUGGESTION_行动建议复读'],
            cautions: [],
          })),
          patterns: [
            { name: '紫府同宫', level: 'excellent', condition: '紫微天府同守命宫', bonus: ['左辅'], breakHint: '忌煞冲', source: '全书' },
            { name: '机月同梁', level: 'good', condition: '天机太阴天同天梁会照', bonus: [], breakHint: '空劫', source: '全书' },
          ],
          overviewModules: {
            personality: { title: '性格特质', summary: '性格总结', advantages: ['稳'], suggestions: ['性格建议'] },
          },
          timeline: [],
        },
      } as unknown as typeof s.ziwei,
    }));
  });
}

describe('紫微首屏主角顺序（Z-U1）与右栏去重（Z-U2）', () => {
  beforeEach(() => {
    Element.prototype.scrollTo = vi.fn();
  });
  afterEach(() => {
    cleanup();
    act(() => useDestinyWorkspaceStore.getState().resetWorkspace('ziwei'));
  });

  it('DOM 顺序为命牒头部 → 十二宫星盘 → 五大模块 → 吉格折叠区 → 十二宫逐宫断语（吉格不再压首屏）', () => {
    seedResult();
    const { container } = render(<ZiweiWorkspace isActive={true} />);
    const header = container.querySelector('[data-testid="mock-ziwei-chart-header"]')!;
    const grid = container.querySelector('[data-testid="mock-ziwei-palace-grid"]')!;
    const patterns = container.querySelector('[data-testid="ziwei-patterns"]')!;
    const palaces = container.querySelector('[data-testid="ziwei-palace-analysis"]')!;
    expect(header.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(grid.compareDocumentPosition(patterns) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(patterns.compareDocumentPosition(palaces) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 吉格折叠卡仍保留（紧凑条件行），未被删空
    expect(patterns.querySelectorAll('[data-testid="ziwei-pattern-card"]').length).toBe(2);
  });

  it('右栏不再重复渲染行动建议长列表（行动建议在五大模块卡/宫卡呈现），三方四正折叠头带统一类', () => {
    seedResult();
    const { container } = render(<ZiweiWorkspace isActive={true} />);
    const tabpanel = container.querySelector('#ziwei-right-panel')!;
    expect(tabpanel).not.toBeNull();
    expect(tabpanel.textContent).not.toContain('行动建议');
    expect(tabpanel.textContent).not.toContain('REPEATED_ACTION_SUGGESTION');
    // 三方四正 summary 与其它折叠项共用 summaryClass
    const summaries = Array.from(tabpanel.querySelectorAll('summary'));
    const sanfang = summaries.find((el) => el.textContent?.includes('三方四正联动'))!;
    const sihua = summaries.find((el) => el.textContent?.includes('四化分析'))!;
    expect(sanfang.className.replace(/zw-text-\S+/, '')).toBe(sihua.className.replace(/zw-text-\S+/, ''));
  });
});


describe('吉格数量边界与展开按钮（消变异：!==0、>2 && !patternsExpanded、setPatternsExpanded(true)）', () => {
  afterEach(() => {
    cleanup();
    act(() => useDestinyWorkspaceStore.getState().resetWorkspace('ziwei'));
  });

  it('未命中吉格（patterns=[]）时展示温和说明且无吉格卡；命中 1 张吉格时不出现「展开其余」按钮', () => {
    seedResult();
    act(() => {
      useDestinyWorkspaceStore.setState((s) => ({
        ziwei: { ...s.ziwei, report: { ...s.ziwei.report!, patterns: [] } as never },
      }));
    });
    const { container, rerender } = render(<ZiweiWorkspace isActive={true} />);
    expect(container.querySelector('[data-testid="ziwei-patterns"]')!.textContent).toContain('本盘未单独标出典型吉格标签');
    expect(container.querySelectorAll('[data-testid="ziwei-pattern-card"]').length).toBe(0);

    const one = [
      { name: '紫府同宫', level: 'excellent', condition: '紫微天府同守命宫', bonus: [], breakHint: '忌煞', source: '全书' },
    ];
    act(() => {
      useDestinyWorkspaceStore.setState((s) => ({
        ziwei: { ...s.ziwei, report: { ...s.ziwei.report!, patterns: one } as never },
      }));
    });
    rerender(<ZiweiWorkspace isActive={true} />);
    expect(container.querySelectorAll('[data-testid="ziwei-pattern-card"]').length).toBe(1);
    expect(container.querySelector('[data-testid="ziwei-patterns"]')!.textContent).not.toContain('展开其余');
  });

  it('命中 3 张吉格时渲染「展开其余 1 个格局」按钮（前 2 张可见、第 3 张默认 hidden）；点击按钮后第 3 张去掉 hidden 且按钮消失；恰 2 张时不显示按钮（>2 边界）', () => {
    seedResult();
    const three = [
      { name: '格一', level: 'excellent', condition: 'c1', bonus: [], breakHint: 'b', source: 's' },
      { name: '格二', level: 'excellent', condition: 'c2', bonus: [], breakHint: 'b', source: 's' },
      { name: '格三', level: 'good', condition: 'c3', bonus: [], breakHint: 'b', source: 's' },
    ];
    act(() => {
      useDestinyWorkspaceStore.setState((s) => ({
        ziwei: { ...s.ziwei, report: { ...s.ziwei.report!, patterns: three } as never },
      }));
    });
    const { container, rerender } = render(<ZiweiWorkspace isActive={true} />);
    const cards = container.querySelectorAll('[data-testid="ziwei-pattern-card"]');
    expect(cards.length).toBe(3);
    expect(cards[2].className).toContain('hidden');

    const btn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('展开其余'))!;
    expect(btn).toBeTruthy();
    expect(btn.textContent).toContain('展开其余 1 个格局');
    act(() => { btn.click(); });
    const cardsAfter = container.querySelectorAll('[data-testid="ziwei-pattern-card"]');
    expect(cardsAfter[2].className).not.toContain('hidden');
    expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.includes('展开其余'))).toBe(false);

    // 反态：恰 2 张吉格时不显示展开按钮
    act(() => {
      useDestinyWorkspaceStore.setState((s) => ({
        ziwei: { ...s.ziwei, report: { ...s.ziwei.report!, patterns: three.slice(0, 2) } as never },
      }));
    });
    rerender(<ZiweiWorkspace isActive={true} />);
    expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.includes('展开其余'))).toBe(false);
  });
});

it('「展开其余」按钮 >2 边界反态：全新挂载仅 2 张吉格（未点过展开）时不渲染「展开其余」按钮（真杀 >= 变异）', () => {
  seedResult();
  const two = [
    { name: '格一', level: 'excellent', condition: 'c1', bonus: [], breakHint: 'b', source: 's' },
    { name: '格二', level: 'excellent', condition: 'c2', bonus: [], breakHint: 'b', source: 's' },
  ];
  act(() => {
    useDestinyWorkspaceStore.setState((s) => ({
      ziwei: { ...s.ziwei, report: { ...s.ziwei.report!, patterns: two } as never },
    }));
  });
  const { container } = render(<ZiweiWorkspace isActive={true} />);
  expect(container.querySelectorAll('[data-testid="ziwei-pattern-card"]').length).toBe(2);
  expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.includes('展开其余'))).toBe(false);
});

it('REVIEW-US4：表单步「星宫排盘」徽章使用显式颜色而非未定义的 --zw-gold 变量，且文字色 #785f1b 对比度达标', () => {
  seedResult();
  act(() => {
    useDestinyWorkspaceStore.setState((s) => ({ ziwei: { ...s.ziwei, step: 'form' } }));
  });
  const { container } = render(<ZiweiWorkspace isActive={true} />);
  const badge = Array.from(container.querySelectorAll('span')).find((el) => el.textContent?.trim() === '星宫排盘') as HTMLElement;
  expect(badge).toBeTruthy();
  expect(badge.className).not.toContain('var(--zw-gold');
  expect(badge.className).toContain('text-[#785f1b]');
  expect(badge.className).toContain('border-[rgba(160,125,46,0.5)]');
  expect(badge.className).toContain('bg-[#fbf7ec]');
});
