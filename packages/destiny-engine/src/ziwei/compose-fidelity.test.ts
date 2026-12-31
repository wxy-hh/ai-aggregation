/**
 * 解读如实反映盘面：审定断语不被裁剪、禄权科不丢失、亮度「不」有说明。
 */
import { describe, expect, it } from 'vitest';
import type { ZiweiChartPalace, ZiweiStarInfo } from '@repo/shared/destiny-report';
import { buildPalaceSummaryParts } from './compose-report';
import { MAIN_STAR_CORPUS, MAIN_STARS, PALACE_ORDER, SIHUA_PALACE_CORPUS } from './corpus';

const NO_SIHUA = { lu: '', quan: '', ke: '', ji: '' };

function mkPalace(name: string, majors: ZiweiStarInfo[], minors: ZiweiStarInfo[] = []): ZiweiChartPalace {
  return {
    name, heavenlyStem: '甲', earthlyBranch: '子', isBodyPalace: false, isOriginalPalace: false,
    majorStars: majors, minorStars: minors, adjectiveStars: [], changsheng12: '长生', stageRange: [3, 12], stageStem: '甲', ages: [],
  };
}

const major = (name: string, brightness = '庙'): ZiweiStarInfo => ({ name, type: 'major', brightness });

describe('宫位摘要保留审定断语全文', () => {
  it('168 条主星断语在单主星宫位里逐条全文出现，且不带旧的补字', () => {
    for (const star of MAIN_STARS) {
      for (const palace of PALACE_ORDER) {
        const { summary } = buildPalaceSummaryParts(mkPalace(palace, [major(star)]), undefined, NO_SIHUA);
        const tag = `${star}·${palace}`;
        expect(summary.startsWith(MAIN_STAR_CORPUS[star][palace].summary), tag).toBe(true);
        expect(summary.endsWith('。'), tag).toBe(true);
        expect(summary, tag).not.toContain('把握节奏更顺');
        expect(summary, tag).not.toContain('宜结合实际稳步经营');
      }
    }
  });
});

describe('双主星模板', () => {
  it('正文不嵌入建议条目（建议在卡片里单独展示，嵌入会重复且读不通）', () => {
    for (const palace of PALACE_ORDER) {
      const { summary, suggestions } = buildPalaceSummaryParts(
        mkPalace(palace, [major('天机'), major('巨门')]),
        undefined,
        NO_SIHUA
      );
      for (const suggestion of suggestions) expect(summary, `${palace}·${suggestion}`).not.toContain(suggestion);
      expect(summary, palace).toContain('分清主次，发挥会更稳定。');
    }
  });
});

describe('生年四化进宫位摘要', () => {
  it('化禄、化权、化科落在任一宫时，摘要含该宫对应原句', () => {
    for (const key of ['lu', 'quan', 'ke'] as const) {
      for (const palace of PALACE_ORDER) {
        const { summary } = buildPalaceSummaryParts(
          mkPalace(palace, [major('紫微')]),
          undefined,
          { ...NO_SIHUA, [key]: '紫微' }
        );
        expect(summary, `${key}·${palace}`).toContain(SIHUA_PALACE_CORPUS[key][palace]);
      }
    }
  });

  it('同宫坐两个四化时两句都在；不在本宫的四化不出现', () => {
    const { summary } = buildPalaceSummaryParts(
      mkPalace('迁移', [major('太阳'), major('太阴', '不')]),
      undefined,
      { lu: '太阳', quan: '武曲', ke: '太阴', ji: '天同' }
    );
    expect(summary).toContain(SIHUA_PALACE_CORPUS.lu['迁移']);
    expect(summary).toContain(SIHUA_PALACE_CORPUS.ke['迁移']);
    expect(summary).not.toContain(SIHUA_PALACE_CORPUS.quan['迁移']);
    expect(summary).not.toContain('化忌');
  });

  it('化忌仍只在摘要里留短提示，整句留给「需留意」', () => {
    const { summary } = buildPalaceSummaryParts(
      mkPalace('财帛', [major('武曲')]),
      undefined,
      { ...NO_SIHUA, ji: '武曲' }
    );
    expect(summary).toContain('化忌武曲入本宫');
    expect(summary).not.toContain(SIHUA_PALACE_CORPUS.ji['财帛']);
  });
});

describe('亮度说明', () => {
  it('首颗主星亮度为「不」时给出偏弱说明', () => {
    const { summary } = buildPalaceSummaryParts(mkPalace('命宫', [major('太阴', '不')]), undefined, NO_SIHUA);
    expect(summary).toContain('亮度偏弱');
  });

  it('没有亮度时不加说明', () => {
    const { summary } = buildPalaceSummaryParts(mkPalace('命宫', [major('太阴', '')]), undefined, NO_SIHUA);
    expect(summary).toBe(MAIN_STAR_CORPUS['太阴']['命宫'].summary);
  });
});
