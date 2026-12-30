/**
 * 安卓离线命理应用 · 引擎打包入口：奇门遁甲。
 *
 * 真实打包路径：`@repo/destiny-engine/qimen`（只再导出 `@repo/shared/qimen` 的本地起局报告）。
 */
import { buildLocalQimenReport } from '@repo/destiny-engine/qimen';
import { QIMEN_CASES } from '@/__tests__/golden/inputs';
import { expose, projectQimenReport, requireCase } from './shared';

expose({
  id: 'qimen',
  caseIds: QIMEN_CASES.map((c) => c.id),
  run(caseId) {
    const item = requireCase(QIMEN_CASES, caseId);
    return projectQimenReport(buildLocalQimenReport(item.input));
  },
});
