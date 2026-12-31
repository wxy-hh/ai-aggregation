/**
 * 词条解释：星曜给基础词条原文（不做字词替换），四化用审定的落宫断语。
 */
import { describe, expect, it } from 'vitest';
import { ZIWEI_BASE_GLOSSARY } from '@repo/shared/ziwei-glossary';
import { SIHUA_LABEL, SIHUA_PALACE_CORPUS, type PalaceName, type SihuaKey } from './corpus';
import { computeZiweiChart } from './ziwei-chart';

/** 1984–1993 连续十年覆盖十个年干，四化星各不相同 */
const CHARTS = Array.from({ length: 10 }, (_, i) =>
  computeZiweiChart({
    name: '词条样本',
    gender: 'male',
    calendarType: 'solar',
    birthDate: { year: 1984 + i, month: 5, day: 20 },
    birthTime: { hour: '10', minute: '00' },
    location: { name: '北京', lat: 39.9, lon: 116.4 },
  })
);

const starsOf = (chart: (typeof CHARTS)[number]) =>
  chart.palaces.flatMap((p) => [...p.majorStars, ...p.minorStars].map((s) => s.name));

describe('星曜词条', () => {
  it('正文与基础词条逐字一致，段标题为「星曜特质」', () => {
    for (const chart of CHARTS) {
      for (const name of starsOf(chart)) {
        const entry = chart.personalizedGlossary![name];
        expect(entry, name).toContain(`【星曜特质】${ZIWEI_BASE_GLOSSARY[name]}`);
        expect(entry, name).not.toContain('【对你的影响】');
      }
    }
  });
});

describe('四化词条', () => {
  it('说明用该落宫的审定断语，与宫位卡同一套文字', () => {
    for (const chart of CHARTS) {
      for (const key of ['lu', 'quan', 'ke', 'ji'] as SihuaKey[]) {
        const star = chart.sihua[key];
        const palace = chart.palaces.find((p) => [...p.majorStars, ...p.minorStars].some((s) => s.name === star))!
          .name as PalaceName;
        const entry = chart.personalizedGlossary![SIHUA_LABEL[key]];
        const display = palace === '命宫' ? '命宫' : `${palace}宫`;
        expect(entry, `${chart.chineseDate} ${key}`).toContain(`您的${SIHUA_LABEL[key]}是${star}，落入${display}（`);
        expect(entry.endsWith(`具体来说：${SIHUA_PALACE_CORPUS[key][palace]}`), `${chart.chineseDate} ${key}`).toBe(true);
      }
    }
  });
});
