import React from 'react';
import '@testing-library/jest-dom/vitest';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { computeBaziChart } from '@repo/shared';
import { analyzeBaziChart } from '@repo/shared/bazi-analysis';
import { DataOverviewCard } from './data-overview-card';
import { BaziAnalysisCard } from './bazi-analysis-card';
import { ChartCenterPanel } from './chart-center-panel';
import type { PartialDestinyReport } from '../types';

vi.mock('@/assets/image/bazi.svg', () => ({
  default: { src: '/bazi.svg' },
}));

function makeBasis(birthDate = { year: 1993, month: 10, day: 1 }, birthTime = { hour: '09', minute: '31' }) {
  const raw = computeBaziChart({
    name: '测试',
    gender: 'male',
    calendarType: 'solar',
    birthDate,
    birthTime,
    location: { name: '上海', lat: 31.23, lon: 121.47 },
  });
  return { ...raw, analysis: analyzeBaziChart(raw) };
}

describe('DataOverviewCard 用神栏（US-2：只显示用神，不出现喜神/忌神/颜色方位行业建议）', () => {
  it('显示「用神」栏，只读服务端 analysis.useful 的五行并标明口径', () => {
    const basis = makeBasis();
    render(<DataOverviewCard baziBasis={basis} />);
    expect(screen.getByText('用神')).toBeInTheDocument();
    expect(screen.getByText('子平扶抑调候口径，仅供参考')).toBeInTheDocument();
    expect(screen.getAllByText(/[金木水火土]/).length).toBeGreaterThan(0);
  });

  it('全卡不出现喜神、忌神，点击「是什么？」也不出现颜色、方位、行业建议', () => {
    const basis = makeBasis();
    const { container } = render(<DataOverviewCard baziBasis={basis} />);
    expect(container.textContent).not.toMatch(/喜神|喜用神|忌神/);
    const helpBtn = screen.getByRole('button', { name: '是什么？' });
    fireEvent.click(helpBtn);
    expect(container.textContent).not.toMatch(/颜色|方位|行业/);
    expect(container.textContent).not.toMatch(/喜神|喜用神|忌神/);
    // 口径说明展示取法说明
    expect(container.textContent).toContain(basis.analysis!.useful.method);
  });

  it('日主强弱副标题读服务端 strength.level，而非前端五行占比推算', () => {
    const basis = makeBasis();
    const labelMap: Record<string, string> = {
      strong: '身强',
      slightlyStrong: '身偏强',
      balanced: '平和',
      slightlyWeak: '身偏弱',
      weak: '身弱',
    };
    render(<DataOverviewCard baziBasis={basis} />);
    expect(screen.getByText(new RegExp(labelMap[basis.analysis!.strength.level]))).toBeInTheDocument();
  });

  it('旧数据无 analysis 时不显示「用神」数值和强弱副标题，且不抛错', () => {
    const basis = makeBasis();
    const legacy = { ...basis, analysis: undefined };
    const { container } = render(<DataOverviewCard baziBasis={legacy} />);
    expect(screen.queryByText('用神')).not.toBeInTheDocument();
    expect(container.textContent).not.toContain('身强');
    expect(container.textContent).not.toContain('身弱');
  });
});


  it('analysis 存在但 useful.element 为空时不渲染用神栏（避免 && 变 || 漏判）', () => {
    const basis = makeBasis();
    const broken = {
      ...basis,
      analysis: { ...basis.analysis!, useful: { ...basis.analysis!.useful, element: '' as never } },
    };
    render(<DataOverviewCard baziBasis={broken} />);
    expect(screen.queryByTestId('bazi-useful-element')).not.toBeInTheDocument();
  });

describe('BaziAnalysisCard 判定详情（US-2）', () => {
  it('展示身强弱（含三得）、八字格局、用神、刑冲合害、神煞、旬空、十二长生', () => {
    const basis = makeBasis({ year: 2000, month: 2, day: 4 }, { hour: '20', minute: '45' });
    const a = basis.analysis!;
    render(<BaziAnalysisCard baziBasis={basis} />);

    expect(screen.getByText('命盘判定')).toBeInTheDocument();
    expect(screen.getByText('身强弱')).toBeInTheDocument();
    expect(screen.getByText('八字格局')).toBeInTheDocument();
    expect(screen.getByText(a.structure.name)).toBeInTheDocument();
    expect(screen.getByText('用神')).toBeInTheDocument();
    expect(screen.getByText('子平扶抑调候口径，仅供参考')).toBeInTheDocument();
    expect(screen.getByText('刑冲合害')).toBeInTheDocument();
    expect(screen.getAllByText('神煞').length).toBeGreaterThan(0);
    expect(screen.getByText('旬空')).toBeInTheDocument();
    expect(screen.getAllByText('十二长生').length).toBeGreaterThan(0);
    expect(screen.getByText(a.voidBranches.join('、'))).toBeInTheDocument();
    expect(screen.getByText(a.dayMasterStages.join(' · '))).toBeInTheDocument();
  });

  it('展开后逐条列出刑冲合害与神煞落位，无关系时给出说明', () => {
    const basis = makeBasis({ year: 2000, month: 2, day: 4 }, { hour: '20', minute: '45' });
    render(<BaziAnalysisCard baziBasis={basis} />);
    fireEvent.click(screen.getByRole('button', { name: /查看判定明细/ }));
    for (const r of basis.analysis!.relations) {
      expect(screen.getAllByText(r.text).length).toBeGreaterThan(0);
    }
    for (const s of basis.analysis!.shenSha) {
      expect(screen.getAllByText(s.name).length).toBeGreaterThan(0);
    }

    // 构造空关系用例
    const sparse = makeBasis();
    sparse.analysis = {
      ...sparse.analysis!,
      relations: [],
      shenSha: [],
    };
    render(<BaziAnalysisCard baziBasis={sparse} />);
    const cards = screen.getAllByTestId('bazi-analysis-card');
    fireEvent.click(within(cards[cards.length - 1]).getByRole('button', { name: /查看判定明细/ }));
    const cards2 = screen.getAllByTestId('bazi-analysis-card');
    // 摘要与展开明细各给一次兜底文案
    expect(within(cards2[cards2.length - 1]).getAllByText('原局四柱之间无明显刑冲合害')).toHaveLength(2);
    expect(within(cards2[cards2.length - 1]).getAllByText('未命中常用神煞').length).toBe(1);
  });

  it('同一关系落在多组柱位时合并成一行，柱位一并列出', () => {
    const base = makeBasis();
    const clash = { type: '六冲' as const, scope: '原局' as const, stems: [] };
    const basis = {
      ...base,
      analysis: {
        ...base.analysis!,
        relations: [
          { ...clash, branches: ['戌', '辰'], positions: ['年' as const, '月' as const], text: '戌辰相冲' },
          { ...clash, branches: ['辰', '戌'], positions: ['月' as const, '日' as const], text: '辰戌相冲' },
        ],
      },
    };
    render(<BaziAnalysisCard baziBasis={basis} />);
    fireEvent.click(screen.getByRole('button', { name: '查看判定明细' }));
    expect(screen.getAllByText('戌辰相冲')).toHaveLength(2); // 摘要与明细各一处
    expect(screen.queryByText('辰戌相冲')).not.toBeInTheDocument();
    expect(screen.getByText('年月、月日 · 原局')).toBeInTheDocument();
  });

  it('岁运范围的关系标成「岁运」', () => {
    const base = makeBasis();
    const basis = {
      ...base,
      analysis: {
        ...base.analysis!,
        relations: [
          { type: '六冲' as const, scope: '流年大运' as const, stems: [], branches: ['子', '午'], positions: ['大运' as const, '流年' as const], text: '子午相冲' },
        ],
      },
    };
    render(<BaziAnalysisCard baziBasis={basis} />);
    fireEvent.click(screen.getByRole('button', { name: '查看判定明细' }));
    expect(screen.getByText('大运流年 · 岁运')).toBeInTheDocument();
  });

  it('接入 ChartCenterPanel 时渲染判定卡', () => {
    const basis = makeBasis();
    const report = { baziBasis: basis, profile: basis.profile } as unknown as PartialDestinyReport;
    render(<ChartCenterPanel report={report} streaming={false} />);
    expect(screen.getByText('命盘判定')).toBeInTheDocument();
  });

  it('默认收起明细（展开按钮 aria-expanded=false 且明细按钮不在页内），点击后展开', () => {
    const basis = makeBasis({ year: 2000, month: 2, day: 4 }, { hour: '20', minute: '45' });
    render(<BaziAnalysisCard baziBasis={basis} />);
    const btn = screen.getByRole('button', { name: '查看判定明细' });
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    // 展开区的「刑冲合害」小节标题（h4）与「神煞」小节标题初始不在 DOM 中，点击后出现
    expect(document.querySelectorAll('h4').length).toBe(0);
    expect(screen.queryByText('收起判定明细')).not.toBeInTheDocument();
    fireEvent.click(btn);
    expect(screen.getByRole('button', { name: '收起判定明细' })).toHaveAttribute('aria-expanded', 'true');
    expect(document.querySelectorAll('h4').length).toBe(2);
  });

  it('空回退与边界分支：formation 为空显示「传统取格参考」，voidBranches 为空显示「无」，shenSha 为空时摘要含「未命中常用神煞」，关系恰好 5 条时不显示「等 N 项」、6 条时显示', () => {
    const base = makeBasis();
    const a = base.analysis!;
    const relSample = a.relations.length ? a.relations : [
      { type: '六合' as const, scope: '原局' as const, branches: ['子', '丑'], stems: [], positions: ['年' as const, '月' as const], text: '子丑相合' },
    ];
    const makeRel = (n: number) => Array.from({ length: n }, (_, i) => ({ ...relSample[i % relSample.length], branches: [`样本${i}`], text: `关系样本${i + 1}` }));

    const five = {
      ...base,
      analysis: {
        ...a,
        structure: { name: '正官格', formation: '' },
        voidBranches: [],
        shenSha: [],
        relations: makeRel(5),
      },
    };
    const { rerender } = render(<BaziAnalysisCard baziBasis={five} />);
    expect(screen.getByText('传统取格参考')).toBeInTheDocument();
    expect(screen.getByText('无')).toBeInTheDocument();
    expect(screen.getByText(/未命中常用神煞/)).toBeInTheDocument();
    expect(screen.queryByText(/等 5 项/)).not.toBeInTheDocument();
    rerender(<BaziAnalysisCard baziBasis={{ ...five, analysis: { ...five.analysis, relations: [] } }} />);
    expect(screen.getAllByText('原局四柱之间无明显刑冲合害').length).toBeGreaterThan(0);

    const six = { ...five, analysis: { ...five.analysis, relations: makeRel(6) } };
    rerender(<BaziAnalysisCard baziBasis={six} />);
    expect(screen.getByText('等 6 项')).toBeInTheDocument();

    // strength.level 不在映射表时回退显示原值
    const unknownStrength = {
      ...five,
      analysis: { ...five.analysis, strength: { ...five.analysis.strength, level: 'unknownLevel' as never } },
    };
    rerender(<BaziAnalysisCard baziBasis={unknownStrength} />);
    expect(screen.getByText('unknownLevel')).toBeInTheDocument();
  });

  it('换入新命盘后明细自动收起', () => {
    const basis1 = makeBasis({ year: 2000, month: 2, day: 4 }, { hour: '20', minute: '45' });
    const basis2 = makeBasis({ year: 1993, month: 10, day: 1 }, { hour: '09', minute: '31' });
    const { rerender } = render(<BaziAnalysisCard baziBasis={basis1} />);
    fireEvent.click(screen.getByRole('button', { name: '查看判定明细' }));
    expect(screen.getByRole('button', { name: '收起判定明细' })).toBeInTheDocument();
    rerender(<BaziAnalysisCard baziBasis={basis2} />);
    expect(screen.getByRole('button', { name: '查看判定明细' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: '收起判定明细' })).not.toBeInTheDocument();
  });
});

describe('神煞温和断语上屏（审查修复 F-1）', () => {
  it('显示温和标题 + 原名小字对照 + 正文 + 可以这样做动作；未提供 shenShaNotes 时不显示该区块', () => {
    const base = makeBasis();
    const withNotes = {
      ...base,
      shenShaNotes: [
        { name: '羊刃', originalLabel: '羊刃', title: '行动力强冲劲足', body: '你做事执行力强，关键处敢拍板，只是容易用力过猛。', action: '重要决定隔夜再拍板' },
      ],
    };
    const { rerender } = render(<BaziAnalysisCard baziBasis={withNotes as typeof base} />);
    const list = screen.getByTestId('shensha-friendly-list');
    expect(within(list).getByText('行动力强冲劲足')).toBeInTheDocument();
    expect(within(list).getByText('羊刃')).toBeInTheDocument();
    expect(within(list).getByText(/你做事执行力强/)).toBeInTheDocument();
    expect(within(list).getByText(/可以这样做：重要决定隔夜再拍板/)).toBeInTheDocument();

    rerender(<BaziAnalysisCard baziBasis={base} />);
    expect(screen.queryByTestId('shensha-friendly-list')).not.toBeInTheDocument();
  });
});
