/**
 * 只给 Node 用的投影辅助脚本（不进 assets，也不进 APK）。
 *
 * 真实入口轮要在沙箱里把「引擎返回的完整结果」投影成与黄金快照可比对的结构，
 * 而投影函数住在 `apps/web/src/__tests__/golden/projection.ts`（测试侧代码）。
 * 这个脚本把投影挂到 globalThis.__project，让沙箱里的调用能直接用。
 */
import {
  projectAstrologyFacts,
  projectAstrologyReport,
  projectBaziBasis,
  projectBaziReport,
  projectCompatibilityFacts,
  projectCompatibilityReport,
  projectQimenReport,
  projectZiweiChart,
  projectZiweiReport,
} from '@/__tests__/golden/projection';

const project = {
  bazi(payload: any) {
    return { basis: projectBaziBasis(payload.baziBasis), report: projectBaziReport(payload) };
  },
  ziwei(payload: any) {
    return { chart: projectZiweiChart(payload.chart), report: projectZiweiReport(payload.report) };
  },
  qimen(payload: any) {
    return projectQimenReport(payload);
  },
  astrology(payload: any) {
    return { facts: projectAstrologyFacts(payload.facts), report: projectAstrologyReport(payload.report) };
  },
  compatibility(payload: any) {
    return { facts: projectCompatibilityFacts(payload.facts), report: projectCompatibilityReport(payload.report) };
  },
};

(globalThis as unknown as { __project: typeof project }).__project = project;
