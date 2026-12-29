import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QimenAnalysisResult } from './qimen-analysis-result';
import type { QimenAnalysisBaseResult, QimenAsyncSections } from './qimen-types';

const baseResult: QimenAnalysisBaseResult = {
  schemaVersion: 2,
  juMethod: 'chaibu',
  timeKongWang: '戌亥',
  dayKongWang: '午未',
  stance: {
    level: 'favorable',
    label: '偏顺',
    reasons: ['主用神宫见吉格「飞鸟跌穴」', '主用神宫临吉门开门', '主客比和，双方力量相当'],
  },
  chartTitle: '立春 下元 阳遁2局',
  chartMeta: {
    dun: '阳遁',
    ju: '2局',
    horsePosition: '马星在申（坤二宫）',
    valueSymbol: '天心',
    valueDoor: '开门',
    xunshou: '甲辰',
    riGan: '壬',
    shiGan: '庚',
    trueSolarTime: '2000-02-04 19:27',
    timeCorrectionSummary: '已按真太阳时校准；子初 23:00 换日',
  },
  board: [
    { palace: '巽四宫', luoshu: 4, direction: '东南', god: '九天', star: '天辅', door: '杜门', heavenStem: '辛', earthStem: '丙', wuxing: '木' },
    { palace: '离九宫', luoshu: 9, direction: '正南', god: '值符', star: '天英', door: '景门', heavenStem: '壬', earthStem: '庚', wuxing: '火', tenStemPattern: { name: '太白入荧', type: '需留意', text: '外部变动碰撞' } },
    {
      palace: '坤二宫', luoshu: 2, direction: '西南', god: '螣蛇', star: '天芮', door: '死门', heavenStem: '乙', earthStem: '戊', wuxing: '土',
      jiGanStem: '戊', earthGod: '九地', hiddenStem: '癸', isGrave: false, isPunishment: true, isDoorPressure: true, isDayVoid: false,
      tenStemPattern: { name: '日奇伏吟', type: '平', text: '同类力量叠加推进慢' },
      jiTenStemPattern: { name: '青龙合会', type: '吉', text: '资源与柔性思路相合' },
      patterns: ['六仪击刑', '门迫'],
    },
    { palace: '震三宫', luoshu: 3, direction: '正东', god: '六合', star: '天冲', door: '开门', heavenStem: '癸', earthStem: '丁', wuxing: '木', isValueSymbol: false, isValueDoor: false, isVoid: true, hiddenStem: '乙', earthGod: '太阴', tenStemPattern: { name: '华盖逢星', type: '平', text: '局势不明朗' }, patterns: [] },
    { palace: '中五宫', luoshu: 5, direction: '中宫', god: '-', star: '天禽', door: '寄坤二宫', heavenStem: '戊', earthStem: '戊', wuxing: '土', hiddenStem: '', earthGod: '-' },
    { palace: '兑七宫', luoshu: 7, direction: '正西', god: '太阴', star: '天柱', door: '惊门', heavenStem: '丙', earthStem: '己', wuxing: '金', isValueDoor: true, hiddenStem: '壬', earthGod: '六合', tenStemPattern: { name: '火悖入刑', type: '凶', text: '内部流程牵绊' }, patterns: [] },
    { palace: '艮八宫', luoshu: 8, direction: '东北', god: '白虎', star: '天任', door: '生门', heavenStem: '丁', earthStem: '乙', wuxing: '土', hiddenStem: '辛', earthGod: '白虎', tenStemPattern: { name: '人遁吉格', type: '吉', text: '贵人助力较顺' }, patterns: ['玉女守门'] },
    { palace: '坎一宫', luoshu: 1, direction: '正北', god: '玄武', star: '天蓬', door: '休门', heavenStem: '庚', earthStem: '辛', wuxing: '水', hiddenStem: '丙', earthGod: '螣蛇', tenStemPattern: { name: '太白重锋', type: '凶', text: '摩擦成本高' }, patterns: [] },
    { palace: '乾六宫', luoshu: 6, direction: '西北', god: '九地', star: '天心', door: '开门', heavenStem: '己', earthStem: '壬', wuxing: '金', isValueSymbol: true, hiddenStem: '丁', earthGod: '九天', tenStemPattern: { name: '地户逢鬼', type: '凶', text: '思路易钻牛角尖' }, patterns: [] },
  ],
  disclaimer: '本地排盘与断语库合成，供决策参考。',
};

const sections: QimenAsyncSections = {
  strategyOverview: {
    overallAssessment: '本局主用神开门落宫有生扶。',
    riskAlerts: ['风险一', '风险二', '风险三'],
    actionSuggestions: ['建议一', '建议二', '建议三'],
  },
  timingWindows: [{ period: '辰时', guidance: '适合推进' }],
  chartSummary: '总结内容。',
};

describe('奇门结果页首屏零 AI 新视图（工单 03）', () => {
  it('显示三档态势徽章与 3 条硬依据，无分数百分比与轮询徽章，时空与日空并列', () => {
    render(
      <QimenAnalysisResult
        baseResult={baseResult}
        sections={sections}
        error={null}
        onBackToForm={() => {}}
        onRetry={() => {}}
      />
    );

    expect(screen.getAllByText('偏顺').length).toBeGreaterThan(0);
    expect(screen.getByText(/按盘面要素综合定调/)).toBeTruthy();
    expect(screen.getByText(/主用神宫见吉格/)).toBeTruthy();
    expect(screen.queryByText('%')).toBeNull();
    expect(document.body.textContent).not.toContain('%');
    expect(document.body.textContent).not.toContain('全部分块已锁定');
    expect(document.body.textContent).not.toContain('部分区块失败');
    expect(document.body.textContent).toContain('时空');
    expect(document.body.textContent).toContain('戌亥');
    expect(document.body.textContent).toContain('日空');
    expect(document.body.textContent).toContain('午未');
    expect(document.body.textContent).toContain('拆补法');
  });

  it('点选坤二宫后单宫详情显示暗干、地八神、日主客与寄干克应、白名单格局', () => {
    render(
      <QimenAnalysisResult
        baseResult={baseResult}
        sections={sections}
        error={null}
        onBackToForm={() => {}}
        onRetry={() => {}}
      />
    );
    // 点击坤二宫格
    const cell = screen.getByText('坤二宫');
    fireEvent.click(cell);

    const detail = document.querySelector('[data-testid="qimen-palace-detail"]');
    expect(detail).not.toBeNull();
    const text = detail!.textContent ?? '';
    expect(text).toContain('暗干');
    expect(text).toContain('癸');
    expect(text).toContain('地八神');
    expect(text).toContain('九地');
    expect(text).toContain('六仪击刑');
    expect(text).toContain('门迫');
    expect(text).toContain('寄干');
    expect(text).toContain('青龙合会');
    // 主卡片不展示暗干/地八神标签（只在详情面板里）
    const mainText = document.querySelector('[data-testid="qimen-palace-grid"]')!.textContent ?? '';
    expect(mainText).not.toContain('地八神');
    expect(mainText).not.toContain('暗干');
  });
});

describe('局级白名单格局区可见性（F3）', () => {
  it('中五宫含星伏吟/门伏吟时页面显示白名单格局名称与白话说明', () => {
    const fyBase: QimenAnalysisBaseResult = {
      ...baseResult,
      board: baseResult.board.map((c) =>
        c.luoshu === 5
          ? { ...c, patterns: ['星伏吟', '门伏吟'] }
          : { ...c, patterns: c.patterns?.filter((p) => p !== '三奇升殿') }
      ),
    };
    render(
      <QimenAnalysisResult
        baseResult={fyBase}
        sections={sections}
        error={null}
        onBackToForm={() => {}}
        onRetry={() => {}}
      />
    );
    const section = document.querySelector('[data-testid="qimen-global-patterns"]');
    expect(section).not.toBeNull();
    expect(section!.textContent).toContain('星伏吟');
    expect(section!.textContent).toContain('门伏吟');
    expect(section!.textContent).toContain('九星归回原位');
  });
});

describe('奇门结果页 BUG-11 入口收敛与展示收口（US-2 / US-9）', () => {
  const renderResult = (props: Partial<React.ComponentProps<typeof QimenAnalysisResult>> = {}) =>
    render(
      <QimenAnalysisResult
        baseResult={baseResult}
        sections={sections}
        error={null}
        onBackToForm={() => {}}
        onRetry={() => {}}
        onAsk={vi.fn()}
        {...props}
      />
    );

  it('结果右上只保留一个「修改起局信息」次按钮，无并列重排按钮；白话主标题与原局名副注同在', () => {
    renderResult();
    expect(screen.getByRole('button', { name: '修改起局信息' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '重新排盘' })).toBeNull();
    expect(screen.queryByRole('button', { name: '重新演化分析' })).toBeNull();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('顺势推进之局');
    expect(document.body.textContent).toContain('立春 下元 阳遁2局');
    expect(screen.getByRole('button', { name: 'AI 深度一断' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('盘局与三档定调已就绪（本地零 AI 生成）');
  });

  it('真太阳时短注时刻与标题一致，完整修正明细在查看校准明细折叠内', () => {
    const customMeta = {
      ...baseResult,
      chartMeta: {
        ...baseResult.chartMeta!,
        trueSolarTime: '21:16',
        timeCorrectionSummary: '北京标准时 2026年12月28日 21:18；修正后时间 2026年12月28日 21:16；子初 23:00 换日',
      },
    };
    renderResult({ baseResult: customMeta });
    const card = document.querySelector('[data-testid="time-correction-summary"]')!;
    expect(card).not.toBeNull();
    expect(card.textContent).toContain('真太阳时');
    expect(card.textContent).toContain('21:16');
    expect(card.textContent).toContain('查看校准明细');
    expect(card.textContent).toContain('子初 23:00 换日');
    const shortLine = card.querySelector('[data-testid="solar-time-short-hint"]')!;
    expect(shortLine.textContent).toContain('21:18');
    expect(shortLine.textContent).not.toContain('子初 23:00 换日');
  });

  it('无 stance 时回退原 chartTitle 主标题；纯前端校验残留 errorKind=validation 不渲染「分析失败」卡', () => {
    const { stance: _omitStance, ...noStanceRest } = baseResult;
    const noStance = noStanceRest as unknown as typeof baseResult;
    const view = renderResult({ baseResult: noStance });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('立春 下元 阳遁2局');
    view.unmount();

    renderResult({ baseResult: null, error: '参数错误：请先完善表单信息后再开始分析', errorKind: 'validation' });
    expect(screen.queryByText('分析失败')).toBeNull();

    view.unmount();
    renderResult({ baseResult: null, error: '请求超时，请稍后重试', errorKind: 'timeout' });
    expect(screen.getByText('分析失败')).toBeTruthy();
  });
});

it('stance.label 为空字符串时主标题回退原 chartTitle（?? 与 || 差异边界）；有盘时 validation 错误不显示内嵌错误条', () => {
  const emptyLabel = { ...baseResult, stance: { ...baseResult.stance, label: '' as never } };
  const view = render(<QimenAnalysisResult baseResult={emptyLabel} sections={sections} error={null} onBackToForm={() => {}} onRetry={() => {}} />);
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('立春 下元 阳遁2局');
  view.unmount();

  const v2 = render(<QimenAnalysisResult baseResult={baseResult} sections={sections} error="服务端提示" errorKind="validation" onBackToForm={() => {}} onRetry={() => {}} />);
  expect(screen.queryByText('服务端提示')).toBeNull();
  v2.unmount();

  render(<QimenAnalysisResult baseResult={baseResult} sections={sections} error="上游异常详情" errorKind="unknown" onBackToForm={() => {}} onRetry={() => {}} />);
  expect(screen.getByText('上游异常详情')).toBeTruthy();
});

describe('奇门首屏节气标题、白话定调首卡与预填胶囊（Q-U3 / C-2）', () => {
  it('偏顺+冬至盘名显示「冬至 · 顺势推进之局」，首卡展示 chartSummary 正文，点胶囊传 initialDraft 而非自动发送 question', () => {
    const onAsk = vi.fn();
    const baseWithTerm = {
      ...baseResult,
      chartTitle: '冬至 上元 阳遁1局',
      stance: { ...baseResult.stance, label: '偏顺' as typeof baseResult.stance.label },
    };
    render(
      <QimenAnalysisResult
        baseResult={baseWithTerm}
        sections={{ ...sections, chartSummary: '本地算出的白话盘局核心结论正文。' }}
        onAsk={onAsk}
        onBackToForm={vi.fn()} error={null} onRetry={vi.fn()}
      />
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('冬至 · 顺势推进之局');
    expect(screen.getByTestId('qimen-copilot-summary').textContent).toBe('本地算出的白话盘局核心结论正文。');
    const chips = screen.getAllByTestId('qimen-quick-chip');
    expect(chips.length).toBe(3);
    fireEvent.click(chips[0]);
    expect(onAsk).toHaveBeenCalledTimes(1);
    expect(onAsk.mock.calls[0][0]).toHaveProperty('initialDraft');
    expect(onAsk.mock.calls[0][0].question).toBeUndefined();
  });

  it('无节气词（或空 label 回退原盘名）时不额外拼节气前缀；校准明细提取只取「北京标准时」段时刻不误抓换日 23:00', () => {
    const baseNoTerm = { ...baseResult, chartTitle: '自定义无节气盘名', stance: { ...baseResult.stance, label: '未知' as unknown as typeof baseResult.stance.label } };
    const metaWithBad = {
      ...baseResult.chartMeta,
      trueSolarTime: '21:18',
      timeCorrectionSummary: '北京标准时不可用（缺分钟）；子初 23:00 换日',
    };
    const withBad = { ...baseNoTerm, chartMeta: metaWithBad };
    const view = render(<QimenAnalysisResult baseResult={withBad} sections={sections} onAsk={vi.fn()} onBackToForm={vi.fn()} error={null} onRetry={vi.fn()} />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('自定义无节气盘名');
    expect(screen.getByTestId('solar-time-short-hint').textContent).not.toContain('23:00');
    view.unmount();

    render(
      <QimenAnalysisResult
        baseResult={{ ...baseNoTerm, chartMeta: { ...metaWithBad, timeCorrectionSummary: '北京标准时 2026年12月28日 21:18；修正后 21:16；子初 23:00 换日' } }}
        sections={sections}
        onAsk={vi.fn()}
        onBackToForm={vi.fn()} error={null} onRetry={vi.fn()}
      />
    );
    expect(screen.getByTestId('solar-time-short-hint').textContent).toContain('北京时间 21:18 · 已按出生地校准');
  });
});
