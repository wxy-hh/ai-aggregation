/**
 * 安卓离线命理应用 · 引擎打包入口：紫微斗数。
 *
 * 真实打包路径：`@repo/destiny-engine/ziwei`（iztro 排盘与断语组装）。
 */
import { composeZiweiReport, computeZiweiAstrolabeAndChart } from '@repo/destiny-engine/ziwei';
import { ZIWEI_CASES } from '@/__tests__/golden/inputs';
import {
  REFERENCE_DATE,
  expose,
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
