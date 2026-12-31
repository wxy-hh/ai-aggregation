/**
 * 安卓离线命理应用 · 引擎打包入口：紫微斗数。
 *
 * 真实打包路径：`@repo/destiny-engine/ziwei`（iztro 排盘与断语组装）。
 */
import { composeZiweiReport, computeZiweiAstrolabeAndChart } from '@repo/destiny-engine/ziwei';
import { getBaseGlossary } from '@repo/shared/ziwei-glossary';
import { correctedBirthTime } from './birth';
import { ZIWEI_CASES } from '@/__tests__/golden/inputs';
import {
  REFERENCE_DATE,
  envelope,
  expose,
  exposeReal,
  failure,
  parseInput,
  projectZiweiChart,
  projectZiweiReport,
  requireCase,
} from './shared';

expose({
  id: 'ziwei',
  caseIds: ZIWEI_CASES.map((c) => c.id),
  run(caseId) {
    const item = requireCase(ZIWEI_CASES, caseId);
    const { chartData, astrolabe } = computeZiweiAstrolabeAndChart(item.input);
    const report = composeZiweiReport({
      input: item.input,
      chartData,
      astrolabe,
      referenceDate: REFERENCE_DATE,
    });
    return {
      chart: projectZiweiChart(chartData),
      report: projectZiweiReport(report),
    };
  },
});

/** 真实入口：按生辰出盘。payload 里不放 astrolabe（iztro 的对象不可序列化） */
exposeReal({
  id: 'ziwei',
  chart(inputJson, referenceEpochMs) {
    const startedAt = Date.now();
    try {
      const input = parseInput(inputJson);
      const { chartData, astrolabe } = computeZiweiAstrolabeAndChart(input);
      const report = composeZiweiReport({
        input,
        chartData,
        astrolabe,
        referenceDate: new Date(referenceEpochMs),
      });
      // 界面要显示的现算内容随结果一起存：校正后的出生时间、主星与四化词条
      return envelope(
        'ziwei',
        { chart: chartData, report, correct: correctedBirthTime(input), glossary: glossaryOf(chartData) },
        startedAt,
      );
    } catch (error) {
      return failure(error);
    }
  },
});

/** 盘上点得到的词条：个性化解释优先，缺的回退共享术语表 */
function glossaryOf(chart: any): Record<string, string> {
  const terms = new Set<string>(['三方四正', '化禄', '化权', '化科', '化忌']);
  for (const palace of chart.palaces) for (const star of palace.majorStars) terms.add(star.name);
  const entries = [...terms].map((term) => [term, chart.personalizedGlossary?.[term] || getBaseGlossary(term) || '']);
  return Object.fromEntries(entries.filter(([, text]) => text));
}
