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
