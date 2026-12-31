/**
 * 安卓离线命理应用 · 引擎打包入口：八字。
 *
 * 真实打包路径：`@repo/destiny-engine/bazi`（断语组装与起盘上下文）。
 */
import { composeBaziReport } from '@repo/destiny-engine/bazi';
import { correctedBirthTime } from './birth';
import { BAZI_CASES } from '@/__tests__/golden/inputs';
import {
  REFERENCE_DATE,
  envelope,
  expose,
  exposeReal,
  failure,
  parseInput,
  projectBaziBasis,
  projectBaziReport,
  requireCase,
} from './shared';

expose({
  id: 'bazi',
  caseIds: BAZI_CASES.map((c) => c.id),
  run(caseId) {
    const item = requireCase(BAZI_CASES, caseId);
    const report = composeBaziReport({ input: item.input, referenceDate: REFERENCE_DATE });
    return {
      basis: projectBaziBasis(report.baziBasis!),
      report: projectBaziReport(report),
    };
  },
});

/** 真实入口：按生辰出盘（ADR-0097 决策 1、3） */
exposeReal({
  id: 'bazi',
  chart(inputJson, referenceEpochMs) {
    const startedAt = Date.now();
    try {
      const input = parseInput(inputJson);
      const report = composeBaziReport({ input, referenceDate: new Date(referenceEpochMs) });
      return envelope('bazi', { ...report, correct: correctedBirthTime(input) }, startedAt);
    } catch (error) {
      return failure(error);
    }
  },
});
