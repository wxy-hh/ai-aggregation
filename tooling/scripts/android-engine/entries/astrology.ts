/**
 * 安卓离线命理应用 · 引擎打包入口：星座寰宇。
 *
 * 真实打包路径：`@repo/destiny-engine/astrology`（盘面分析与断语组装）
 * + `@repo/destiny-engine/astrology/engine`（星历内核，服务端专用入口）。
 *
 * 星历 WASM 的字节由宿主注入，打包脚本把星历包别名到引擎包内的替身。
 */
import {
  analyzeChartFacts,
  buildLocalAstrologyReport,
  resolveLocalWallTime,
} from '@repo/destiny-engine/astrology';
import { computeChartFactsAt } from '@repo/destiny-engine/astrology/engine';
import { ASTROLOGY_CASES } from '@/__tests__/golden/inputs';
import {
  REFERENCE_DATE,
  RealInputError,
  envelope,
  expose,
  exposeReal,
  failure,
  parseInput,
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

/**
 * 真实入口：按生辰出盘。
 *
 * 宿主给的是表单级输入；这里按 Web 端 `astrology-mappers.ts` 的准确档口径归一成
 * 出生档案（`utcOffsetMinutes`、夏令时歧义都在沙箱里用 Intl 算）。
 */
exposeReal({
  id: 'astrology',
  chart(inputJson, referenceEpochMs) {
    const startedAt = Date.now();
    try {
      const form = parseInput(inputJson);
      const profile = toBirthProfile(form);
      const at = new Date(referenceEpochMs);
      const facts = computeChartFactsAt(profile, at);
      const analysis = analyzeChartFacts(facts);
      const report = buildLocalAstrologyReport(facts, analysis, { at });
      return envelope('astrology', { facts, analysis, report }, startedAt);
    } catch (error) {
      return failure(error);
    }
  },
});

/** 表单级输入 → 出生档案（准确档；歧义取第一次） */
function toBirthProfile(form: any) {
  if (form.timePrecision !== 'accurate') {
    // 首期的真实入口只做准确档；约时档与未知时辰档留给后续工单
    throw new RealInputError('INVALID_INPUT', '首期只支持准确档（精确到分钟）');
  }
  const wall = {
    year: form.birthDate.year,
    month: form.birthDate.month,
    day: form.birthDate.day,
    hour: form.birthTime.hour,
    minute: form.birthTime.minute,
  };
  const resolved = resolveLocalWallTime(wall, form.timezone, { disambiguation: 'first' });
  if (resolved.nonexistent) {
    throw new RealInputError(
      'INVALID_INPUT',
      '该出生时间因夏令时拨快而不存在，请核对或改选其他时间',
    );
  }
  return {
    name: form.name ?? null,
    birthDate: form.birthDate,
    birthTime: form.birthTime,
    timeRange: null,
    timePrecision: 'accurate',
    city: form.city,
    latitude: form.latitude,
    longitude: form.longitude,
    timezone: form.timezone,
    utcOffsetMinutes: resolved.offsetMinutes,
    localTimeDisambiguation: resolved.ambiguous ? 'first' : null,
    tzdbVersion: 'android-intl',
  };
}
