/**
 * 安卓离线命理应用 · 引擎打包入口：八字合盘。
 *
 * 真实打包路径：`@repo/destiny-engine/compatibility`（双方起盘、视角适配分与断语组装）。
 */
import {
  buildCompatibilityChartFacts,
  composeCompatibilityReport,
} from '@repo/destiny-engine/compatibility';
import { buildScoreBasis, computeRelationFeelScore } from '@repo/destiny-engine/compatibility';
import { SCORE_BAND_COPY } from '@repo/destiny-engine/compatibility/relation-copy';
import { correctedBirthTime } from './birth';
import { COMPATIBILITY_CASES } from '@/__tests__/golden/inputs';
import {
  REFERENCE_DATE,
  envelope,
  expose,
  exposeReal,
  failure,
  parseInput,
  projectCompatibilityFacts,
  projectCompatibilityReport,
  requireCase,
} from './shared';

expose({
  id: 'compatibility',
  caseIds: COMPATIBILITY_CASES.map((c) => c.id),
  run(caseId) {
    const item = requireCase(COMPATIBILITY_CASES, caseId);
    const facts = buildCompatibilityChartFacts({ self: item.self, partner: item.partner });
    const report = composeCompatibilityReport({
      self: item.self,
      partner: item.partner,
      referenceDate: REFERENCE_DATE,
    });
    return {
      facts: projectCompatibilityFacts(facts),
      report: projectCompatibilityReport(report),
    };
  },
});

/** 真实入口：按两个人的生辰出盘 */
exposeReal({
  id: 'compatibility',
  chart(inputJson, referenceEpochMs) {
    const startedAt = Date.now();
    try {
      const input = parseInput(inputJson);
      const facts = buildCompatibilityChartFacts({ self: input.self, partner: input.partner });
      const report = composeCompatibilityReport({
        self: input.self,
        partner: input.partner,
        relationType: input.relationType,
        focusTags: input.focusTags,
        sourceBaziHistoryId: input.sourceBaziHistoryId,
        referenceDate: new Date(referenceEpochMs),
      });
      // 四视角的展示分、分档与依据，以及双方校正后的出生时间：界面要显示，随结果存下
      return envelope(
        'compatibility',
        {
          facts,
          report,
          scores: scoresOf(report),
          correct: correctedBirthTime(input.self),
          partnerCorrect: correctedBirthTime(input.partner),
        },
        startedAt,
      );
    } catch (error) {
      return failure(error);
    }
  },
});

/** 各关系视角的展示分（不含六维），口径与 Web 端首屏一致 */
function scoresOf(report: any) {
  return Object.fromEntries(
    Object.keys(report.views).map((key) => {
      const relation = key as RelationType;
      const feel = computeRelationFeelScore(report.chartFacts, relation);
      return [
        relation,
        {
          score: feel.score,
          scoreBand: feel.scoreBand,
          band: SCORE_BAND_COPY[feel.scoreBand],
          basisLines: buildScoreBasis(report.chartFacts, relation, feel).basisLines,
        },
      ];
    }),
  );
}
