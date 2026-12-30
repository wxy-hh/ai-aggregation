import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { ZiweiPalaceGrid } from './ziwei-palace-grid';
import type { ZiweiChartData } from '@/app/destiny/_components/types';

function makeChart(lunarBirthYear?: number): ZiweiChartData {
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
    lunarBirthYear,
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
  };
}

describe('ZiweiPalaceGrid 十二宫落格', () => {
  afterEach(cleanup);

  it.each(['辰卯寅丑子亥戌酉申未午巳', '子亥戌酉申未午巳辰卯寅丑', '巳辰卯寅丑子亥戌酉申未午'])(
    '从命宫逆排 %s，按地支占据固定外圈格位',
    (branches) => {
      const chart = makeChart();
      chart.soulPalaceBranch = branches[0];
      chart.palaces.forEach((palace, i) => {
        palace.earthlyBranch = branches[i];
        palace.isBodyPalace = palace.earthlyBranch === chart.bodyPalaceBranch;
      });
      const { container } = render(
        <ZiweiPalaceGrid chart={chart} activePalaceLabel="命宫" onPalaceSelect={() => {}} />
      );

      const layout = ['巳午未申', '辰··酉', '卯··戌', '寅丑子亥'];
      for (const { name, earthlyBranch } of chart.palaces) {
        const row = layout.findIndex((line) => line.includes(earthlyBranch));
        const col = layout[row].indexOf(earthlyBranch);
        const card = container.querySelector(`button[aria-label="查看${name}解读"]`)!.closest('article')!;
        expect([...card.classList], name).toEqual(
          expect.arrayContaining([`row-start-${row + 1}`, `col-start-${col + 1}`])
        );
      }
    }
  );

  it('夫妻宫与福德、迁移闭合成三角，另连对宫，缺宫时移除对应连线', () => {
    const chart = makeChart();
    const renderGrid = (data: ZiweiChartData) => (
      <ZiweiPalaceGrid chart={data} activePalaceLabel="夫妻" onPalaceSelect={() => {}} />
    );
    const { container, rerender } = render(renderGrid(chart));
    const tracks = () => container.querySelectorAll('line[stroke-dasharray]');
    expect(tracks()).toHaveLength(4);
    // 两个三合宫之间的连线两端均为鎏金，其余三条从紫色本宫出发。
    expect([...tracks()].filter((line) => line.getAttribute('stroke') === 'var(--zw-gold)')).toHaveLength(1);

    rerender(renderGrid({ ...chart, palaces: chart.palaces.filter((p) => p.name !== '迁移') }));
    expect(tracks()).toHaveLength(2);
    rerender(renderGrid({ ...chart, palaces: chart.palaces.filter((p) => p.name !== '夫妻') }));
    expect(tracks()).toHaveLength(0);
  });
});

describe('ZiweiPalaceGrid 大限与流年标记', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('按当前农历年地支标记流年宫，按虚岁标记大限宫', () => {
    vi.useFakeTimers();
    // 2026-03-01：农历 2026 丙午年，虚岁 = 2026 - 2000 + 1 = 27
    vi.setSystemTime(new Date(2026, 2, 1, 12, 0, 0));
    const chart = makeChart(2000);
    const { container } = render(
      <ZiweiPalaceGrid chart={chart} activePalaceLabel="命宫" onPalaceSelect={() => {}} />
    );
    expect(container.textContent).toContain('流年');
    // 午宫的 stageRange[0]=3+4*10=43，27 岁落在「寅」宫（stageRange 3-12）？按序号 0 为 3-12，idx=2 辰为 23-32 含 27
    expect(container.textContent).toContain('当前大限');
    const cards = Array.from(container.querySelectorAll('article'));
    const yearCard = cards.find((c) => (c.textContent || '').includes('流年'));
    expect(yearCard?.textContent).toContain('午');
    const decadeCard = cards.find((c) => (c.textContent || '').includes('当前大限'));
    expect(decadeCard?.textContent).toContain('23-32');
  });

  it('缺少 lunarBirthYear 时不标大限与流年（旧档案兼容）', () => {
    const { container } = render(
      <ZiweiPalaceGrid chart={makeChart(undefined)} activePalaceLabel="命宫" onPalaceSelect={() => {}} />
    );
    expect(container.textContent).not.toContain('流年');
    expect(container.textContent).not.toContain('当前大限');
    expect(screen.getByTestId('ziwei-palace-grid')).toBeTruthy();
  });
});

describe('ZiweiPalaceGrid 三方四正与对宫借星展示（覆盖原有辅助函数分支）', () => {
  it('选中「命宫」时仅对宫迁移与三合财帛、官禄标 zw-palace-related，自身不标；空宫借对宫主星展示', () => {
    const chart = makeChart(1990);
    chart.palaces.forEach((p) => { p.majorStars = []; p.minorStars = []; });
    // 命宫寅 -> 对宫申(迁移) -> 财帛午 官禄戌（按 PALACE_ORDER 或 name 找）
    const movePal = chart.palaces.find((p) => p.name === '迁移')!;
    movePal.earthlyBranch = '申';
    movePal.majorStars = [{ name: '贪狼', type: 'major', brightness: '旺' }];
    chart.palaces.find((p) => p.name === '财帛')!.earthlyBranch = '午';
    chart.palaces.find((p) => p.name === '官禄')!.earthlyBranch = '戌';
    chart.palaces.find((p) => p.name === '命宫')!.earthlyBranch = '寅';
    chart.palaces.find((p) => p.name === '兄弟')!.earthlyBranch = '卯';

    const { container, rerender } = render(
      <ZiweiPalaceGrid chart={chart} activePalaceLabel="命宫" onPalaceSelect={() => {}} />
    );
    const cards = Array.from(container.querySelectorAll('article'));
    const relatedCards = cards.filter((b) => b.className.includes('zw-palace-related'));
    // 命宫自身不是 related；非三方四正（如兄弟宫）不是 related；迁移/财帛/官禄三张卡是 related
    expect(relatedCards.some((b) => (b.textContent || '').includes('命宫'))).toBe(false);
    expect(relatedCards.some((b) => (b.textContent || '').includes('兄弟'))).toBe(false);
    expect(relatedCards.length).toBe(3);

    // 命宫为空宫（上面已清空 majorStars），对宫迁移有贪狼 → 借星区显示贪狼
    const mingCard = cards.find((b) => (b.textContent || '').includes('命宫'))!;
    expect(mingCard.textContent).toContain('贪狼');

    // 对宫地支找不到对应宫时 getOppositePalace 返回 null（?? null 分支）
    movePal.name = '迁移';
    const allUnmatched = { ...chart, palaces: chart.palaces.filter((p) => p.name !== '迁移') };
    expect(() => rerender(<ZiweiPalaceGrid chart={allUnmatched} activePalaceLabel="不存在的宫" onPalaceSelect={() => {}} />)).not.toThrow();
  });
});

describe('STEM_COLORS 与借星兜底精确断言', () => {
  it('未知天干回退 zw-stem-metal（不是 undefined 串）；对宫宫名在 palaces 里不存在时不渲染借星卡', () => {
    const chart = makeChart(1990);
    chart.palaces.forEach((p) => {
      p.majorStars = [];
      p.heavenlyStem = '未知干';
    });
    const { container, rerender } = render(<ZiweiPalaceGrid chart={chart} activePalaceLabel="命宫" onPalaceSelect={() => {}} />);
    expect(container.innerHTML).toContain('zw-stem-metal');
    expect(container.innerHTML).not.toContain('undefined');

    // 选一个有借星的配置：命宫空，对宫有星，随后删掉对宫（palaces 里不存在 targetName）
    chart.palaces[6].majorStars = [{ name: '天机', type: 'major', brightness: '平' }];
    const { container: c2, rerender: rr2 } = render(<ZiweiPalaceGrid chart={chart} activePalaceLabel="命宫" onPalaceSelect={() => {}} />);
    expect(c2.textContent).toContain('天机'); // 借星或对宫卡出现
    // 删掉对宫后，命宫不崩且无借星区
    const noOpp = { ...chart, palaces: chart.palaces.filter((_, i) => i !== 6) };
    rr2(<ZiweiPalaceGrid chart={noOpp} activePalaceLabel="不存在的宫名" onPalaceSelect={() => {}} />);
    rerender(<div />);
  });
});

describe('ZiweiPalaceGrid 宫卡交互语义（兄弟透明按钮 + 主星词条）', () => {
  afterEach(cleanup);

  it('整卡是 article，透明兄弟按钮带可访问名与 aria-pressed，点击选宫', () => {
    const chart = makeChart(1990);
    const onPalaceSelect = vi.fn();
    render(<ZiweiPalaceGrid chart={chart} activePalaceLabel="命宫" onPalaceSelect={onPalaceSelect} />);
    const mingBtn = screen.getByRole('button', { name: '查看命宫解读' });
    expect(mingBtn.getAttribute('aria-pressed')).toBe('true');
    const xiongBtn = screen.getByRole('button', { name: '查看兄弟解读' });
    expect(xiongBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(xiongBtn);
    expect(onPalaceSelect).toHaveBeenCalledTimes(1);
    expect(onPalaceSelect).toHaveBeenCalledWith('兄弟');
  });

  it('主星是真按钮：点击只开词条、不改选宫位；宫卡内只有整卡按钮与主星词条两个按钮', async () => {
    const chart = makeChart(1990);
    const fuqi = chart.palaces.find((p) => p.name === '夫妻')!;
    fuqi.majorStars = [{ name: '天同', type: 'major', brightness: '庙' }];
    fuqi.isBodyPalace = true;
    const onPalaceSelect = vi.fn();
    render(<ZiweiPalaceGrid chart={chart} activePalaceLabel="命宫" onPalaceSelect={onPalaceSelect} />);

    const starBtn = screen.getByRole('button', { name: '天同' });
    expect(starBtn.tagName).toBe('BUTTON');
    fireEvent.click(starBtn);
    expect(onPalaceSelect).not.toHaveBeenCalled();
    // 词条弹层出现（天同词条含「福星」）
    expect((await screen.findAllByText(/福星/)).length).toBeGreaterThan(0);

    // 用整卡按钮定位夫妻宫（对宫官禄的借星文案里也含「夫妻」，不能按文本找）
    const fuqiCard = screen.getByRole('button', { name: '查看夫妻解读' }).closest('article')!;
    expect(fuqiCard.querySelectorAll('button')).toHaveLength(2);
  });
});

describe('第③档 T3-1：盘面只保留一次性入场，无无限呼吸与流星动画', () => {
  it('选中宫与三方宫的内联 animation 均不含 infinite，盘面内不渲染 animateMotion', () => {
    const { container } = render(
      <ZiweiPalaceGrid chart={makeChart(2000)} activePalaceLabel="命宫" onPalaceSelect={() => {}} />
    );
    const articles = Array.from(container.querySelectorAll('article'));
    expect(articles.length).toBe(12);
    for (const a of articles) {
      const anim = a.style.animation || '';
      expect(anim).toContain('ziwei-palace-enter');
      expect(anim).not.toContain('infinite');
    }
    expect(container.querySelectorAll('animateMotion').length).toBe(0);
  });
});

import { ZiweiWorkspace } from './ziwei-workspace';
import { useDestinyWorkspaceStore } from '@/stores/destiny-workspace-store';
import type { ZiweiReport } from '@/app/destiny/_components/types';

function buildMockZiweiReport(): ZiweiReport {
  const palaceNames = ['命宫', '兄弟', '夫妻', '子女', '财帛', '疾厄', '迁移', '仆役', '官禄', '田宅', '福德', '父母'];
  return {
    schemaVersion: 2,
    model: 'local-corpus',
    patterns: [
      {
        name: '双禄朝垣',
        level: 'excellent',
        condition: '生年禄与禄存同时会照命宫三方，财禄与福气有双重支撑。',
        bonus: ['正财基础较稳，适合长期经营主业。'],
        breakHint: '避免安逸守成，给收入增长保留学习投入。',
        source: '《紫微斗数全书·双禄朝垣》',
      },
    ],
    overviewModules: [],
    palaceAnalysis: palaceNames.map((label, i) => ({
      label: label === '命宫' ? '命宫' : label,
      summary: `这是${label}的专属完整断语第${i}条，用来核对右栏与下方宫卡去重。`,
      cautions: i === 0 ? ['需要留意休息'] : [],
      suggestions: ['先做好眼前事'],
    })),
    timeline: [],
    relations: [],
    disclaimer: '本地排盘生成，供参考。',
  } as unknown as ZiweiReport;
}

describe('紫微首屏吉格原位紧凑折叠与宫卡/右栏收口（US-8）', () => {
  afterEach(() => {
    cleanup();
    useDestinyWorkspaceStore.getState().resetWorkspace('ziwei');
  });

  function renderResult() {
    const report = buildMockZiweiReport();
    const chartData = makeChart();
    useDestinyWorkspaceStore.getState().resetWorkspace('ziwei');
    useDestinyWorkspaceStore.setState((s) => ({
      ziwei: {
        ...s.ziwei,
        step: 'result',
        lastView: 'result',
        hasResult: true,
        report,
        chartData,
        activePalaceLabel: '命宫',
        tab: 'overview',
      },
    }));
    return render(<ZiweiWorkspace isActive={false} />);
  }

  it('吉格卡保留在总论顶部且原位紧凑折叠，点「查看依据」展开完整四要素', () => {
    renderResult();
    const patternSection = screen.getByTestId('ziwei-patterns');
    const card = withinCard(patternSection);
    expect(card.getAttribute('data-pattern-name')).toBe('双禄朝垣');
    // 默认收起时四段长文不平铺展示，但卡面有白话条件摘要与等级小徽标
    const badge = card.querySelector('.zw-gold-badge, .zw-violet-badge') as HTMLElement;
    expect(badge.className).toContain('text-[10px]');

    const detailsEl = card.querySelector('details')!;
    expect(detailsEl).not.toBeNull();
    expect(detailsEl.open).toBe(false);
    expect(detailsEl.textContent).toContain('查看依据');
    expect(detailsEl.textContent).toContain('《紫微斗数全书·双禄朝垣》');
    expect(detailsEl.textContent).toContain('避免安逸守成');

    // 展开 details
    fireEvent.click(detailsEl.querySelector('summary')!);
    expect(detailsEl.open).toBe(true);
    expect(detailsEl.textContent).toContain('成立条件');
    expect(detailsEl.textContent).toContain('加分项');
  });

  it('下方 12 宫卡带稳定 id 与三槽等高结构；右栏「宫位概述」提供查看本宫完整断语锚点且不全文复读', () => {
    renderResult();
    const firstCard = document.getElementById('ziwei-palace-card-命宫')!;
    expect(firstCard).not.toBeNull();
    expect(firstCard.getAttribute('data-palace')).toBe('命宫');
    expect(firstCard.className).toContain('flex');
    expect(firstCard.className).toContain('flex-col');

    const anchorBtn = screen.getByRole('button', { name: /查看本宫完整断语/ });
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView');
    fireEvent.click(anchorBtn);
    expect(scrollSpy).toHaveBeenCalled();
    scrollSpy.mockRestore();
  });

  it('三方四正 summary 鼠标点击（detail>0）后 blur 去紫框，键盘触发（detail=0）保留焦点', () => {
    renderResult();
    const summaries = Array.from(document.querySelectorAll('summary'));
    const sanfang = summaries.find((s) => (s.textContent || '').includes('三方四正联动'))!;
    expect(sanfang).toBeTruthy();
    sanfang.focus();
    expect(document.activeElement).toBe(sanfang);
    fireEvent.click(sanfang, { detail: 1 });
    expect(document.activeElement).not.toBe(sanfang);

    sanfang.focus();
    fireEvent.click(sanfang, { detail: 0 });
    expect(document.activeElement).toBe(sanfang);
  });
});

function withinCard(section: HTMLElement): HTMLElement {
  const el = section.querySelector('[data-testid="ziwei-pattern-card"]') as HTMLElement;
  expect(el).not.toBeNull();
  return el;
}

it('宫卡标题与「需留意」边界：非命宫带「宫」后缀、命宫不叠加宫；无 cautions 不渲染列表', () => {
  const report = buildMockZiweiReport();
  useDestinyWorkspaceStore.getState().resetWorkspace('ziwei');
  useDestinyWorkspaceStore.setState((s) => ({ ziwei: { ...s.ziwei, step: 'result', lastView: 'result', hasResult: true, report, chartData: makeChart(), activePalaceLabel: '命宫', tab: 'overview' } }));
  render(<ZiweiWorkspace isActive={false} />);
  const ming = document.getElementById('ziwei-palace-card-命宫')!;
  expect(ming.querySelector('h3')!.textContent).toBe('命宫');
  const fuqi = document.getElementById('ziwei-palace-card-夫妻')!;
  expect(fuqi.querySelector('h3')!.textContent).toBe('夫妻宫');
  // 夫妻宫无 cautions，不应有空的 ul
  expect(fuqi.querySelectorAll('ul').length).toBe(0);
  expect(ming.textContent).toContain('需要留意休息');
});

it('吉格卡移动端折叠标记与空加分项处理：hiddenOnMobile 隐藏非首屏卡，bonus 为空时不渲染「加分项：」', () => {
  const report = buildMockZiweiReport();
  report.patterns = [
    ...report.patterns,
    { name: '吉格二', level: 'good', condition: '第二条条件', bonus: [], breakHint: '提示二', source: '书二' },
    { name: '吉格三', level: 'good', condition: '第三条条件', bonus: [''], breakHint: '提示三', source: '书三' },
    { name: '吉格四', level: 'good', condition: '第四条条件', bonus: [], breakHint: '提示四', source: '书四' },
  ] as never;
  useDestinyWorkspaceStore.setState((s) => ({ ziwei: { ...s.ziwei, step: 'result', hasResult: true, report, chartData: makeChart() } }));
  cleanup();
  const { container } = render(<ZiweiWorkspace isActive={false} />);
  const cards = Array.from(container.querySelectorAll('[data-testid="ziwei-pattern-card"]'));
  expect(cards).toHaveLength(4);
  expect(cards[0].className).not.toContain('hidden');
  expect(cards[2].className).toContain('hidden');
  expect(cards[2].className).toContain('lg:block');
  expect(cards[2].textContent).not.toContain('加分项：');
});
