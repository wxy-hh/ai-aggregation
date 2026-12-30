/**
 * 安卓离线命理应用 · 引擎打包入口：星座寰宇。
 *
 * 真实打包路径：`@repo/destiny-engine/astrology`（盘面分析与断语组装）
 * + `@repo/destiny-engine/astrology/engine`（星历内核，服务端专用入口）。
 *
 * 星历 WASM 的字节由宿主注入，打包脚本把星历包别名到引擎包内的替身。
 */
import { analyzeChartFacts, buildLocalAstrologyReport } from '@repo/destiny-engine/astrology';
import { computeChartFactsAt } from '@repo/destiny-engine/astrology/engine';
import { ASTROLOGY_CASES } from '@/__tests__/golden/inputs';
import {
  REFERENCE_DATE,
  expose,
  projectAstrologyFacts,
  projectAstrologyReport,
  requireCase,
} from './shared';

expose({
  id: 'astrology',
  caseIds: ASTROLOGY_CASES.map((c) => c.id),
  run(caseId) {
    const item = requireCase(ASTROLOGY_CASES, caseId);
    const facts = computeChartFactsAt(item.input, REFERENCE_DATE);
    const analysis = analyzeChartFacts(facts);
    const report = buildLocalAstrologyReport(facts, analysis, { at: REFERENCE_DATE });
    return {
      facts: projectAstrologyFacts(facts),
      report: projectAstrologyReport(report),
    };
  },
});
