/**
 * 流年卡与六亲缘分：四化齐全且落宫与运限一致，行动与六亲内容随盘变化。
 */
import { describe, expect, it } from 'vitest';
import { lunarNewYearToSolarYmd } from '@repo/shared/lunar-calendar';
import { composeZiweiReport } from './compose-report';
import { SIHUA_PALACE_CORPUS, type PalaceName } from './corpus';
import { computeZiweiAstrolabeAndChart } from './ziwei-chart';

const birth = (year: number, month: number, day: number) => ({
  name: '流年样本',
  gender: 'male' as const,
  calendarType: 'solar' as const,
  birthDate: { year, month, day },
  birthTime: { hour: '10', minute: '00' },
  location: { name: '北京', lat: 39.9, lon: 116.4 },
});

function reportFor(input: ReturnType<typeof birth>, referenceDate = '2026-12-31T12:00:00') {
  const { chartData, astrolabe } = computeZiweiAstrolabeAndChart(input);
  return { astrolabe, report: composeZiweiReport({ input, chartData, astrolabe, referenceDate: new Date(referenceDate) }) };
}

/** 从 iztro 运限独立推出某农历年的四化星与各自落的流年宫 */
function yearlyFacts(astrolabe: ReturnType<typeof reportFor>['astrolabe'], lunarYear: number) {
  const yearly = astrolabe.horoscope(lunarNewYearToSolarYmd(lunarYear)).yearly;
  const palaces = yearly.mutagen.map(
    (star) =>
      yearly.palaceNames[
        astrolabe.palaces.findIndex((p) => [...p.majorStars, ...p.minorStars].some((s) => s.name === star))
      ] as PalaceName
  );
  return { stars: yearly.mutagen as string[], palaces };
}

const position = (palace: PalaceName) => (palace === '命宫' ? '流年命位' : `流年${palace}宫`);

/** 1990-05-01 这张盘 2026–2028 年分别有化科、化禄落在流年命宫，覆盖「命位」写法 */
const SAMPLES = [birth(1990, 5, 1), birth(1990, 5, 20), birth(1987, 11, 3), birth(1972, 2, 14)];

describe('流年卡四化', () => {
  it('摘要列出禄权科忌各落的流年宫，机会与风险用对应落宫的审定断语', () => {
    for (const input of SAMPLES) {
      const { astrolabe, report } = reportFor(input);
      report.timeline.forEach((item, k) => {
        const { stars, palaces } = yearlyFacts(astrolabe, 2026 + k);
        const [lu, quan, ke, ji] = palaces;
        const tag = `${input.birthDate.year}-${input.birthDate.day} ${2026 + k}`;
        expect(item.summary, tag).toContain(
          `流年四化：${stars[0]}化禄落${position(lu)}、${stars[1]}化权落${position(quan)}、${stars[2]}化科落${position(ke)}、${stars[3]}化忌落${position(ji)}。`
        );
        expect(item.detail!.opportunities, tag).toEqual([
          `流年${stars[0]}${SIHUA_PALACE_CORPUS.lu[lu]}`,
          `流年${stars[2]}${SIHUA_PALACE_CORPUS.ke[ke]}`,
        ]);
        expect(item.detail!.risks, tag).toEqual([
          `流年${stars[3]}化忌入${ji === '命宫' ? '命' : `${ji}宫`}：${SIHUA_PALACE_CORPUS.ji[ji]}`,
        ]);
        expect(item.detail!.actions, tag).toHaveLength(2);
        expect(item.detail!.actions[1], tag).toBe(`流年${stars[1]}${SIHUA_PALACE_CORPUS.quan[quan]}`);
        expect(item.summary, tag).not.toContain('命宫宫');
      });
    }
  });

  it('起运前的年份机会、风险、行动维持原样，起运后换成落宫断语', () => {
    // 2025-06-15 火六局，农历 2030 年起运；参考日取 2029 年中，三张卡跨过起运年
    const input = birth(2025, 6, 15);
    const { astrolabe, report } = reportFor(input, '2029-06-01T12:00:00');
    const [before, first] = report.timeline;
    const childFacts = yearlyFacts(astrolabe, 2029);
    expect(before.summary).toContain('尚未起运（童限）');
    expect(before.summary).toContain(`${childFacts.stars[1]}化权落${position(childFacts.palaces[1])}`);
    expect(before.detail!.opportunities[0]).toBe(`${childFacts.stars[2]}化科，适合靠专业积累与好口碑打开局面`);
    expect(before.detail!.risks[0]).toContain(`${childFacts.stars[3]}化忌提醒：`);
    expect(before.detail!.actions[1]).toBe('重要决定预留一周冷静期再拍板');

    const adultFacts = yearlyFacts(astrolabe, 2030);
    expect(first.summary).toContain('大限（虚岁 6–15）');
    expect(first.detail!.actions[1]).toBe(`流年${adultFacts.stars[1]}${SIHUA_PALACE_CORPUS.quan[adultFacts.palaces[1]]}`);
  });
});

describe('六亲缘分', () => {
  const RELATIVES = ['父母', '兄弟', '夫妻', '子女'];

  it('机会与建议取父母、兄弟、夫妻、子女四宫各自的首条优势与建议', () => {
    for (const input of SAMPLES) {
      const { report } = reportFor(input);
      const of = (label: string) => report.palaceAnalysis.find((p) => p.label === label)!;
      expect(report.relations.opportunities).toEqual(RELATIVES.map((n) => `${n}宫：${of(n).advantages![0]}`));
      expect(report.relations.actions).toEqual(RELATIVES.map((n) => `${n}宫：${of(n).suggestions[0]}`));
    }
  });

  it('不同的盘给出不同内容', () => {
    const a = reportFor(SAMPLES[0]).report.relations;
    const b = reportFor(SAMPLES[2]).report.relations;
    expect(a.opportunities).not.toEqual(b.opportunities);
    expect(a.actions).not.toEqual(b.actions);
  });
});
