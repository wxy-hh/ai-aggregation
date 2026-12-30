/**
 * 安卓离线命理应用 · 引擎打包入口：八字合盘。
 *
 * 真实打包路径：`@repo/destiny-engine/compatibility`（双方起盘、视角适配分与断语组装）。
 */
import { buildCompatibilityChartFacts, composeCompatibilityReport } from '@repo/destiny-engine/compatibility';
import { COMPATIBILITY_CASES } from '@/__tests__/golden/inputs';
import {
  REFERENCE_DATE,
  expose,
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
