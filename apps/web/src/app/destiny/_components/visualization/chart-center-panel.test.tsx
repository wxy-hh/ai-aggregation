import '@testing-library/jest-dom/vitest';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PartialDestinyReport } from '../types';
import { ChartCenterPanel } from './chart-center-panel';

vi.mock('@/assets/image/bazi.svg', () => ({
  default: { src: '/bazi.svg' },
}));

function createBaseReport(): PartialDestinyReport {
  return {
    profile: {
      name: '测试用户',
      genderLabel: '乾造（男命）',
      birthText: '1993年8月16日 09:30',
      locationText: '杭州',
    },
    coreTone: {
      tag: '核心命理定调',
      chartSummary: '乾造：甲子 丙寅 戊辰 庚申',
      headline: '先稳后发，厚积见成',
      description: '整体节奏偏稳，适合在复杂环境里靠耐心和结构感逐步拉开差距。',
    },
    pillars: [
      {
        stem: '甲',
        branch: '子',
        label: '年柱',
        element: 'wood',
        tooltip: '年柱代表祖基、早年环境和家族底色。这意味着你更容易被原生环境塑造审美和安全感。',
      },
      {
        stem: '丙',
        branch: '寅',
        label: '月柱',
        element: 'fire',
        tooltip: '月柱代表提纲，主要看成长氛围、做事习惯和事业根基。这意味着你做事更讲效率与节奏。',
      },
      {
        stem: '戊',
        branch: '辰',
        label: '日柱',
        element: 'earth',
        tooltip:
          '日柱代表自己和夫妻宫，主要看核心性格、自我驱动力与亲密关系反应。这意味着你在关系里更看重稳定与兑现。',
      },
      {
        stem: '庚',
        branch: '申',
        label: '时柱',
        element: 'metal',
        tooltip:
          '时柱代表子女宫与晚景，主要看行动落点、后续发展方向和结果意识。这意味着你越往后越重视结果和沉淀。',
      },
    ],
    elements: [
      { key: 'metal', label: '金', value: 22 },
      { key: 'wood', label: '木', value: 18 },
      { key: 'water', label: '水', value: 26 },
      { key: 'fire', label: '火', value: 14 },
      { key: 'earth', label: '土', value: 20 },
    ],
    tenGods: [
      { key: 'piancai', label: '偏财', value: 32, tooltip: '机会型收入与资源整合' },
      { key: 'shishen', label: '食神/伤官', value: 25, tooltip: '表达力与创造力' },
      { key: 'zhengguan', label: '正官/七杀', value: 23, tooltip: '规则、压力与目标感' },
      { key: 'pianyin', label: '偏印/枭神', value: 20, tooltip: '学习吸收与独立思考' },
    ],
    balanceInsight: {
      title: '命局偏强',
      value: '金、水',
      tooltip: '金水相对更显，说明你看问题会先求稳定和效率，再考虑情绪表达。',
    },
    patternHighlights: [
      { label: '伤官配印', tooltip: '想法多，但也能靠学习和结构感把它收回来。' },
      { label: '官印相生', tooltip: '责任感和学习力会互相抬升，适合做长期积累。' },
    ],
  };
}

function createBaziBasis(): NonNullable<PartialDestinyReport['baziBasis']> {
  return {
    profile: {
      name: '测试用户',
      genderLabel: '乾造（男命）',
      locationText: '杭州（30.27, 120.16）',
      birthText: '1993年8月16日 09:30',
      lunarText: '农历癸酉年八月十六辛巳时',
      solarText: '1993年10月1日 09:31:00',
      chartSummary: '乾造：癸酉 辛酉 乙未 辛巳',
    },
    originalInput: {
      name: '测试用户',
      gender: 'male',
      calendarType: 'lunar', // 农历
      birthDate: { year: 1993, month: 8, day: 16 },
      birthTime: { hour: '09', minute: '30' },
      location: { name: '杭州', lat: 30.27, lon: 120.16 },
    },
    solarTime: {
      standard: {
        year: 1993,
        month: 10,
        day: 1,
        hour: 9,
        minute: 30,
        second: 0,
        text: '1993年10月1日 09:30:00',
      },
      corrected: {
        year: 1993,
        month: 10,
        day: 1,
        hour: 9,
        minute: 31,
        second: 0,
        text: '1993年10月1日 09:31:00',
      },
    },
    correction: {
      applied: true,
      longitude: 120.16,
      standardMeridian: 120,
      longitudeOffset: 38,
      equationOfTime: 0,
      offsetSeconds: 38,
      offsetMinutes: 0.6,
      summary: '已按东八区标准经线 120E 做经度修正，向后顺延 0.6 分钟。',
    },
    dayMaster: { stem: '乙', element: 'wood', yinYang: 'yin' },
    pillars: [
      {
        label: '年柱',
        name: '癸酉',
        stem: '癸',
        branch: '酉',
        displayElement: 'water',
        stemElement: 'water',
        branchElement: 'metal',
        stemTenGod: '偏印',
        sound: '剑锋金',
        hiddenStems: [{ stem: '辛', type: 'main', element: 'metal', tenGod: '七杀' }],
      },
      {
        label: '月柱',
        name: '辛酉',
        stem: '辛',
        branch: '酉',
        displayElement: 'metal',
        stemElement: 'metal',
        branchElement: 'metal',
        stemTenGod: '七杀',
        sound: '石榴木',
        hiddenStems: [{ stem: '辛', type: 'main', element: 'metal', tenGod: '七杀' }],
      },
      {
        label: '日柱',
        name: '乙未',
        stem: '乙',
        branch: '未',
        displayElement: 'wood',
        stemElement: 'wood',
        branchElement: 'earth',
        stemTenGod: '比肩',
        sound: '砂中金',
        hiddenStems: [
          { stem: '己', type: 'main', element: 'earth', tenGod: '偏财' },
          { stem: '丁', type: 'middle', element: 'fire', tenGod: '食神' },
        ],
      },
      {
        label: '时柱',
        name: '辛巳',
        stem: '辛',
        branch: '巳',
        displayElement: 'metal',
        stemElement: 'metal',
        branchElement: 'fire',
        stemTenGod: '七杀',
        sound: '白蜡金',
        hiddenStems: [
          { stem: '丙', type: 'main', element: 'fire', tenGod: '伤官' },
          { stem: '庚', type: 'middle', element: 'metal', tenGod: '正官' },
        ],
      },
    ],
    solarTerms: {
      previous: {
        name: '白露',
        type: 'jie',
        solarTime: {
          year: 1993,
          month: 9,
          day: 8,
          hour: 5,
          minute: 0,
          second: 0,
          text: '1993年9月8日 05:00:00',
        },
      },
      active: {
        name: '秋分',
        type: 'qi',
        solarTime: {
          year: 1993,
          month: 9,
          day: 23,
          hour: 14,
          minute: 0,
          second: 0,
          text: '1993年9月23日 14:00:00',
        },
      },
      next: {
        name: '寒露',
        type: 'jie',
        solarTime: {
          year: 1993,
          month: 10,
          day: 8,
          hour: 11,
          minute: 0,
          second: 0,
          text: '1993年10月8日 11:00:00',
        },
      },
    },
    elementStats: [
      {
        key: 'metal',
        label: '金',
        value: 35,
        weight: 35,
        sources: { stems: 20, branches: 8, hiddenStems: 7, seasonalBonus: 0 },
      },
      {
        key: 'wood',
        label: '木',
        value: 18,
        weight: 18,
        sources: { stems: 10, branches: 0, hiddenStems: 4, seasonalBonus: 4 },
      },
      {
        key: 'water',
        label: '水',
        value: 16,
        weight: 16,
        sources: { stems: 10, branches: 0, hiddenStems: 6, seasonalBonus: 0 },
      },
      {
        key: 'fire',
        label: '火',
        value: 14,
        weight: 14,
        sources: { stems: 0, branches: 8, hiddenStems: 6, seasonalBonus: 0 },
      },
      {
        key: 'earth',
        label: '土',
        value: 17,
        weight: 17,
        sources: { stems: 0, branches: 8, hiddenStems: 9, seasonalBonus: 0 },
      },
    ],
    tenGodStats: [
      {
        key: 'qisha',
        label: '七杀',
        domain: 'order',
        value: 32,
        weight: 32,
        visibleStems: 22,
        hiddenStems: 10,
      },
      {
        key: 'bijian',
        label: '比肩',
        domain: 'self',
        value: 18,
        weight: 18,
        visibleStems: 10,
        hiddenStems: 8,
      },
      {
        key: 'piancai',
        label: '偏财',
        domain: 'wealth',
        value: 16,
        weight: 16,
        visibleStems: 0,
        hiddenStems: 16,
      },
      {
        key: 'pianyin',
        label: '偏印',
        domain: 'resource',
        value: 14,
        weight: 14,
        visibleStems: 10,
        hiddenStems: 4,
      },
      {
        key: 'shishen',
        label: '食神',
        domain: 'expression',
        value: 10,
        weight: 10,
        visibleStems: 0,
        hiddenStems: 10,
      },
      {
        key: 'zhengguan',
        label: '正官',
        domain: 'order',
        value: 10,
        weight: 10,
        visibleStems: 0,
        hiddenStems: 10,
      },
    ],
    childLimit: {
      forward: true,
      startAge: 8,
      endAge: 17,
      startTime: {
        year: 1993,
        month: 10,
        day: 1,
        hour: 9,
        minute: 31,
        second: 0,
        text: '1993年10月1日 09:31:00',
      },
      endTime: {
        year: 2001,
        month: 7,
        day: 23,
        hour: 5,
        minute: 56,
        second: 0,
        text: '2001年7月23日 05:56:00',
      },
      duration: { years: 7, months: 9, days: 21, hours: 20, minutes: 25 },
    },
    decadeFortunes: [
      {
        index: 0,
        name: '壬戌',
        startAge: 8,
        endAge: 17,
        startYear: 2001,
        endYear: 2010,
        sixtyCycle: '壬戌',
        active: false,
      },
      {
        index: 1,
        name: '癸亥',
        startAge: 18,
        endAge: 27,
        startYear: 2011,
        endYear: 2020,
        sixtyCycle: '癸亥',
        active: false,
      },
      {
        index: 2,
        name: '甲子',
        startAge: 28,
        endAge: 37,
        startYear: 2021,
        endYear: 2030,
        sixtyCycle: '甲子',
        active: true,
      },
    ],
    annualCycles: [
      { year: 2025, yearCycle: '乙巳', age: 33, decadeFortune: '甲子', annualFortune: '乙巳' },
      { year: 2026, yearCycle: '丙午', age: 34, decadeFortune: '甲子', annualFortune: '丙午' },
      { year: 2027, yearCycle: '丁未', age: 35, decadeFortune: '甲子', annualFortune: '丁未' },
    ],
    reportSeed: {
      pillars: createBaseReport().pillars ?? [],
      elements: createBaseReport().elements ?? [],
      tenGods: createBaseReport().tenGods ?? [],
      timeline: [
        {
          year: 2025,
          title: '乙巳年 · 运势解读',
          summary: '当前处于甲子大运，适合顺着已有积累放大成果。',
          detail: {
            opportunities: ['顺着甲子大运做长期布局'],
            risks: ['避免阶段性节奏过满'],
            actions: ['把关键目标收敛到一到两个重点'],
          },
        },
        {
          year: 2026,
          title: '丙午年 · 运势解读',
          summary: '外部曝光与执行力会一起增强，但也更考验节奏。',
          detail: {
            opportunities: ['适合启动更主动的表达与推进'],
            risks: ['容易因为贪快而透支'],
            actions: ['把节奏切成季度目标'],
          },
        },
        {
          year: 2027,
          title: '丁未年 · 运势解读',
          summary: '更适合沉淀结构和把前两年的成果做整合。',
          detail: {
            opportunities: ['适合整理方法论与沉淀资产'],
            risks: ['别把压力全压回自己身上'],
            actions: ['给关系与身体留出恢复窗口'],
          },
        },
      ],
    },
  };
}

describe('ChartCenterPanel', () => {
  it('有正式五维与五域数据时渲染新版卡片内容', () => {
    const report: PartialDestinyReport = {
      ...createBaseReport(),
      lifeDimensions: [
        { key: 'career', label: '事业', level: 'strong', summary: '官星有根，推进职责型事务更顺手。' },
        { key: 'wealth', label: '财运', level: 'steady', summary: '正财藏支，收入靠慢慢积累。' },
        { key: 'health', label: '健康', level: 'steady', summary: '五行匀称，保持规律作息即可。' },
        { key: 'love', label: '感情', level: 'caution', summary: '日支逢冲，亲近时说话别太直。' },
        { key: 'wisdom', label: '智慧/创造', level: 'strong', summary: '印星有力，学习吸收比较快。' },
      ],
      lifeDimensionHighlights: {
        strength: '印星与官星配合得稳，做事抗风险、能沉住气，越到后期越容易靠积累见成效。',
        caution: '木气偏旺时容易把压力憋在心里，情绪和作息一乱，健康与关系都容易一起受影响。',
      },
      tenGodDomains: [
        {
          key: 'self',
          label: '自我与社交',
          technicalLabel: '比肩/劫财',
          value: 18,
          description: '有主见，但不会为了证明自己而频繁硬碰硬。',
        },
        {
          key: 'expression',
          label: '创造与表达',
          technicalLabel: '食神/伤官',
          value: 25,
          description: '熟悉场景里表达力会更自然，也更容易用创意换来机会。',
        },
        {
          key: 'wealth',
          label: '物质与掌控',
          technicalLabel: '正财/偏财',
          value: 52,
          description: '对资源流向比较敏感，适合长期配置而不是短线冲动。',
        },
        {
          key: 'order',
          label: '秩序与责任',
          technicalLabel: '正官/七杀',
          value: 23,
          description: '关键节点时愿意扛事，对结果与边界感比较在意。',
        },
        {
          key: 'resource',
          label: '资源与守护',
          technicalLabel: '正印/偏印',
          value: 32,
          description: '学习吸收和复盘能力不错，越做越稳。',
        },
      ],
    };

    render(<ChartCenterPanel report={report} />);

    expect(screen.getByText('人生五维')).toBeInTheDocument();
    expect(screen.getAllByText('较强').length).toBeGreaterThan(0);
    expect(screen.getByText('需留意')).toBeInTheDocument();
    expect(screen.getByText(/官星有根，推进职责型事务更顺手/)).toBeInTheDocument();
    expect(screen.getByText('十神能量结构')).toBeInTheDocument();
    expect(screen.queryByText(/五维小结 · 优势/)).not.toBeInTheDocument();
    expect(screen.getByText(/印星与官星配合得稳/)).toBeInTheDocument();
    expect(screen.getByText(/自我与社交/)).toBeInTheDocument();
    expect(screen.getAllByText('智慧/创造').length).toBeGreaterThan(0);
  });

  it('缺失正式三档五维数据时不渲染旧分数五维卡', () => {
    render(<ChartCenterPanel report={createBaseReport()} streaming={false} />);
    expect(screen.queryByText('人生五维')).not.toBeInTheDocument();
    expect(screen.queryByText('自我与社交')).not.toBeInTheDocument();
  });


  it('人生五维三档判定边界：恰好 5 个维度且每个都有合法 level 才渲染；4 个或无 level 时不渲染五维', () => {
    const full = createBaseReport();
    const four = { ...full, lifeDimensions: [
      { key: 'career' as const, label: '事业', level: 'strong' as const },
      { key: 'wealth' as const, label: '财运', level: 'steady' as const },
      { key: 'health' as const, label: '健康', level: 'caution' as const },
      { key: 'love' as const, label: '感情', level: 'steady' as const },
    ] };
    const { rerender } = render(<ChartCenterPanel report={four} streaming={false} />);
    expect(screen.queryByText('人生五维')).not.toBeInTheDocument();

    const missingLevel = { ...full, lifeDimensions: [
      { key: 'career' as const, label: '事业', level: 'strong' as const },
      { key: 'wealth' as const, label: '财运', level: 'steady' as const },
      { key: 'health' as const, label: '健康', level: 'caution' as const },
      { key: 'love' as const, label: '感情', level: 'steady' as const },
      { key: 'wisdom' as const, label: '智慧/创造', level: '' as never },
    ] };
    rerender(<ChartCenterPanel report={missingLevel} streaming={false} />);
    expect(screen.queryByText('人生五维')).not.toBeInTheDocument();

    const goodFive = { ...full, lifeDimensions: [
      { key: 'career' as const, label: '事业', level: 'strong' as const },
      { key: 'wealth' as const, label: '财运', level: 'steady' as const },
      { key: 'health' as const, label: '健康', level: 'caution' as const },
      { key: 'love' as const, label: '感情', level: 'steady' as const },
      { key: 'wisdom' as const, label: '智慧/创造', level: 'strong' as const },
    ] };
    rerender(<ChartCenterPanel report={goodFive} streaming={false} />);
    expect(screen.getByText('人生五维')).toBeInTheDocument();
  });

  it('存在 baziBasis 时默认紧凑展示并可展开校正与藏干明细', () => {
    render(<ChartCenterPanel report={{ ...createBaseReport(), baziBasis: createBaziBasis() }} />);

    expect(screen.getByText(/已按出生地校正真太阳时/)).toBeInTheDocument();
    expect(screen.queryByText('排盘时间链')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /查看校正明细/ }));
    expect(screen.getByText('排盘时间链')).toBeInTheDocument();
    expect(screen.getByText('节气上下文')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /藏干与岁运/ }));
    expect(screen.getByText('未来三年岁运')).toBeInTheDocument();
    expect(screen.getByText(/已按东八区标准经线 120E 做经度修正/)).toBeInTheDocument();
  });
});

import { DecadeFortuneCard } from './decade-fortune-card';
import { PersonalityDashboardCard } from './personality-dashboard-card';
import { CoreToneCard } from './core-tone-card';

describe('八字报告可读性收口（US-7）：金句括号剥离、大运干支常驻、规避小字提亮', () => {
  it('CoreToneCard 展示纯白话正文，格局括号剥离进术语胶囊', () => {
    const report = createBaseReport();
    render(
      <CoreToneCard
        coreTone={{
          ...report.coreTone!,
          description: '（阳刃格，强弱相当）你的自身力量不差，遇到压力更愿意自己扛，适合先把权责边界说清楚。',
        }}
      />
    );
    expect(screen.getByText('术语：阳刃格，强弱相当')).toBeTruthy();
    expect(document.body.textContent).not.toContain('（阳刃格，强弱相当）你的自身力量');
    expect(document.body.textContent).toContain('你的自身力量不差，遇到压力更愿意自己扛');
  });

  it('大运条无需悬停即可读到每步干支，当前步高亮且热区宽度 ≥44px 可横向滑动', () => {
    const decades = [
      { index: 0, name: '己丑', sixtyCycle: '己丑', startAge: 3, endAge: 12, startYear: 2004, endYear: 2013, active: false },
      { index: 1, name: '庚寅', sixtyCycle: '庚寅', startAge: 13, endAge: 22, startYear: 2014, endYear: 2023, active: false },
      { index: 2, name: '辛卯', sixtyCycle: '辛卯', startAge: 23, endAge: 32, startYear: 2024, endYear: 2033, active: true },
      { index: 3, name: '壬辰', sixtyCycle: '壬辰', startAge: 33, endAge: 42, startYear: 2034, endYear: 2043, active: false },
    ] as never;
    const basis = { ...createBaziBasis(), decadeFortunes: decades } as never;
    const { container } = render(<DecadeFortuneCard baziBasis={basis} />);
    expect(container.textContent).toContain('己丑');
    expect(container.textContent).toContain('庚寅');
    expect(container.textContent).toContain('辛卯');
    expect(container.textContent).toContain('壬辰');
    const track = container.querySelector('[data-testid="decade-track"]') as HTMLElement;
    expect(track).not.toBeNull();
    expect(track.className).toContain('overflow-x-auto');
    const labels = track.querySelectorAll('[data-testid="decade-stem-branch"]');
    expect(labels.length).toBe(4);
    expect(labels[2].className).toContain('font-bold');
    const trigger = labels[3].closest('button');
    expect(trigger).toContainElement(track.querySelectorAll<HTMLElement>('[data-testid="decade-start-age"]')[3]);
    fireEvent.click(labels[3]);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('2034-2043')).toBeVisible();
    expect(screen.getByText('· 未来')).toBeVisible();
    expect(screen.queryByText('· 已过')).not.toBeInTheDocument();
  });

  it('「规避」小字使用对比度达标的深字色类，不落浅灰半透明字', () => {
    render(
      <PersonalityDashboardCard
        tenGodDomains={[
          { key: 'self', label: '自我与社交', technicalLabel: '比劫', value: 20, description: '同伴协作', positive: '愿意合作', negative: '别硬撑面子' },
          { key: 'expression', label: '表达与创造', technicalLabel: '食伤', value: 20, description: '表达输出', positive: '表达顺畅', negative: '少尖锐直评' },
          { key: 'wealth', label: '财资与务实', technicalLabel: '财星', value: 20, description: '资源务实', positive: '会算账', negative: '别为面子超额承诺' },
          { key: 'order', label: '规则与担当', technicalLabel: '官杀', value: 20, description: '规则压力', positive: '有担当', negative: '别过度紧绷' },
          { key: 'resource', label: '资源与支持', technicalLabel: '印星', value: 20, description: '学习支持', positive: '善吸收', negative: '别拖延准备' },
        ] as never}
      />
    );
    const el = screen.getByText(/别为面子超额承诺/).closest('p')!;
    expect(el.className).not.toContain('text-amber-800/90');
  });
});

describe('大运卡追问入口降权与当前色块描边（REVIEW-US7）', () => {
  it('「追问当前大运」为低权重文字链（无蓝紫渐变背景）且当前步色块带 ring-2 ring-[#5D7CFA]、色块下常驻岁数', async () => {
    const { DecadeFortuneCard } = await import('./decade-fortune-card');
    const base = createBaziBasis() as Record<string, unknown>;
    const decades = [
      { index: 0, name: '甲子', sixtyCycle: '甲子', startAge: 3, endAge: 12, startYear: 1994, endYear: 2003, active: false },
      { index: 1, name: '乙丑', sixtyCycle: '乙丑', startAge: 13, endAge: 22, startYear: 2004, endYear: 2013, active: true },
      { index: 2, name: '丙寅', sixtyCycle: '丙寅', startAge: 23, endAge: 32, startYear: 2014, endYear: 2023, active: false },
    ] as never;
    const decadeFortuneInsights = Array.from({ length: 3 }, () => ({ stemTenGod: '正印', branchMainTenGod: '比肩', summary: 's', opportunities: [], risks: [] })) as never;
    const basis = { ...createBaziBasis(), decadeFortunes: decades, decadeFortuneInsights } as never;
    const { container } = render(<DecadeFortuneCard baziBasis={basis} onAskDecadeFortune={vi.fn()} />);
    const topAsk = screen.getByRole('button', { name: '追问当前大运' });
    expect(topAsk.className).not.toContain('from-[#4969E9]');
    expect(topAsk.className).toContain('min-h-11');
    const bars = Array.from(container.querySelectorAll('button[aria-label*="岁"]')) as HTMLElement[];
    const activeBar = bars.find((b) => (b.getAttribute('aria-label') || '').includes('乙丑'))!;
    expect(activeBar.className.split(/\s+/)).toContain('outline-2');
    expect(activeBar.className).toContain('ring-[#5D7CFA]');
    const nonActive = bars.find((b) => (b.getAttribute('aria-label') || '').includes('甲子'))!;
    expect(nonActive.className.split(/\s+/)).not.toContain('outline-2');
    expect(screen.getByText('13岁')).toBeTruthy();
  });
});
