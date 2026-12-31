/**
 * 安卓离线命理应用 · 引擎打包入口：奇门遁甲。
 *
 * 真实打包路径：`@repo/destiny-engine/qimen`（只再导出 `@repo/shared/qimen` 的本地起局报告）。
 */
import { buildLocalQimenReport } from '@repo/destiny-engine/qimen';
import { QIMEN_CASES } from '@/__tests__/golden/inputs';
import {
  envelope,
  expose,
  exposeReal,
  failure,
  parseInput,
  projectQimenReport,
  requireCase,
} from './shared';

expose({
  id: 'qimen',
  caseIds: QIMEN_CASES.map((c) => c.id),
  run(caseId) {
    const item = requireCase(QIMEN_CASES, caseId);
    return projectQimenReport(buildLocalQimenReport(item.input));
  },
});

/** 真实入口：按起局参数出盘 */
exposeReal({
  id: 'qimen',
  chart(inputJson, referenceEpochMs) {
    const startedAt = Date.now();
    try {
      const input = parseInput(inputJson);
      return envelope('qimen', buildLocalQimenReport(input), startedAt);
    } catch (error) {
      return failure(error);
    }
  },
});
