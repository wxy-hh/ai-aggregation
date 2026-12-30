/**
 * 安卓离线命理应用 · 引擎打包入口：八字。
 *
 * 真实打包路径：`@repo/destiny-engine/bazi`（断语组装与起盘上下文）。
 */
import { composeBaziReport } from '@repo/destiny-engine/bazi';
import { BAZI_CASES } from '@/__tests__/golden/inputs';
import {
  REFERENCE_DATE,
  expose,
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
