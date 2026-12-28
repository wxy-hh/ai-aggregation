import { describe, expect, it } from 'vitest';
import { isJargonHeavyText, resolveCoreToneDisplay } from './core-tone-display';

describe('core-tone-display', () => {
  it('识别术语化标题', () => {
    expect(isJargonHeavyText('寒金印食相生格局清透')).toBe(true);
    expect(isJargonHeavyText('先稳后发，适合长期积累')).toBe(false);
  });

  it('术语标题时改用描述中的白话句', () => {
    const result = resolveCoreToneDisplay({
      tag: '一句话看懂',
      chartSummary: '',
      headline: '寒金印食相生格局清透',
      description:
        '你整体偏内敛好学，表达与吸收力都不错，适合先打基础再逐步放大。事业上宜稳扎稳打，不宜急于求成。',
    });

    expect(result.primaryTitle).toContain('你');
    expect(result.patternLabel).toBe('寒金印食相生格局清透');
    expect(result.description).not.toContain(result.primaryTitle);
  });
});

describe('coreTone 描述句首术语括号剥离（US-7）', () => {
  it('description 以（阳刃格，强弱相当）开头时剥离进 patternLabel，正文直接从白话开始', () => {
    const r = resolveCoreToneDisplay({
      tag: '核心命理定调',
      chartSummary: '乾造：辛巳 辛卯 甲午 庚午',
      headline: '心里有主意，做事有韧劲',
      description: '（阳刃格，强弱相当）你的自身力量不差，遇到压力更愿意自己扛，适合先把权责边界说清楚。',
    });
    expect(r.patternLabel).toBe('阳刃格，强弱相当');
    expect(r.description?.startsWith('你的自身力量不差')).toBe(true);
    expect(r.description).not.toContain('（阳刃格');
    expect(r.primaryTitle).toBe('心里有主意，做事有韧劲');
  });

  it('description 不以括号开头时保持原文与 patternLabel 不变（反态）', () => {
    const r = resolveCoreToneDisplay({
      tag: '核心命理定调',
      chartSummary: '乾造：甲子',
      headline: '先稳后发，适合长期积累',
      description: '整体节奏偏稳，适合在复杂环境里靠耐心拉开差距。',
    });
    expect(r.patternLabel).toBeUndefined();
    expect(r.description).toBe('整体节奏偏稳，适合在复杂环境里靠耐心拉开差距。');
  });
});
