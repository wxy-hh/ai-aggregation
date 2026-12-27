import { afterEach, describe, expect, it } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { ZiweiPalaceGrid, isRelatedTo } from './ziwei-palace-grid';
import type { ZiweiChartData } from '@/app/destiny/_components/types';

describe('ziwei-palace-grid 辅助函数与样式分支精确断言', () => {
  afterEach(cleanup);

  it('isRelatedTo：自身返回 false、未知宫名（t 为 null）返回 false、对宫与三合返回 true、无关宫返回 false', () => {
    expect(isRelatedTo('命宫', '命宫')).toBe(false); // 若改为 true 立即失败
    expect(isRelatedTo('财帛', '不存在宫')).toBe(false); // !t 分支
    expect(isRelatedTo('迁移', '命宫')).toBe(true);
    expect(isRelatedTo('财帛', '命宫')).toBe(true);
    expect(isRelatedTo('官禄', '命宫')).toBe(true);
    expect(isRelatedTo('兄弟', '命宫')).toBe(false);
  });

  it('对宫宫名在 palaces 中缺失时返回 null 不渲染借星；STEM_COLORS 缺键精确使用 zw-stem-metal 类而非 || 分支', () => {
    const branches = ['寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥', '子', '丑'];
    const names = ['命宫', '兄弟', '夫妻', '子女', '财帛', '疾厄', '迁移', '仆役', '官禄', '田宅', '福德', '父母'];
    const chart = {
      solarDate: '1990-5-15', lunarDate: '', chineseDate: '', time: '', timeRange: '', sign: '', zodiac: '',
      yearStem: '庚', yearBranch: '午', soulPalaceBranch: '寅', bodyPalaceBranch: '午', soul: '', body: '',
      fiveElementsClass: '木三局', sihua: { lu: '', quan: '', ke: '', ji: '' },
      palaces: branches.map((b, i) => ({
        name: names[i], heavenlyStem: i === 0 ? '?' : '甲', earthlyBranch: b, isBodyPalace: false, isOriginalPalace: false,
        majorStars: i === 6 ? [{ name: '贪狼', type: 'major', brightness: '旺' }] : [], // 对宫（index 6，申）放贪狼
        minorStars: [], adjectiveStars: [], changsheng12: '长生', stageRange: [3, 12], stageStem: '甲', ages: [],
      })),
    } as unknown as ZiweiChartData;

    const { container, rerender } = render(<ZiweiPalaceGrid chart={chart} activePalaceLabel="命宫" onPalaceSelect={() => {}} />);
    // 天干的 span class 精确为 'text-xs font-bold zw-stem-metal'（验证 ?? 'zw-stem-metal' 为真值返回该字符串）
    const stemSpan = Array.from(container.querySelectorAll('span')).find((s) => s.textContent === '?');
    expect(stemSpan?.className).toBe('text-xs font-bold zw-stem-metal');

    // 命宫的借星区在 命宫 卡片内展示贪狼（对宫迁移主星贪狼）
    const buttons = Array.from(container.querySelectorAll('button'));
    const mingBtn = buttons.find((b) => (b.textContent || '').includes('命宫'))!;
    expect(mingBtn.textContent).toContain('贪狼');

    // 把对宫（name 为「迁移」的那一项）从 palaces 中删掉 → getOppositePalace 找不到 → 借星不显示贪狼
    const withoutMove = { ...chart, palaces: chart.palaces.filter((p) => p.name !== '迁移') };
    rerender(<ZiweiPalaceGrid chart={withoutMove} activePalaceLabel="命宫" onPalaceSelect={() => {}} />);
    const buttons2 = Array.from(container.querySelectorAll('button'));
    const mingBtn2 = buttons2.find((b) => (b.textContent || '').includes('命宫'))!;
    expect(mingBtn2.textContent).not.toContain('贪狼');
  });
});
