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
} from '@repo/destiny-engine/astrology';
import {
  DIGNITY_LABEL,
  PLANET_CN,
  buildSeventhRulerCopy,
  buildTenthRulerCopy,
  describePattern,
  dignityPlainNote,
  planetHouseText,
  planetPlainSentence,
  type DignityKind,
  type PlanetBody,
} from '@repo/destiny-engine/astrology';
import { mapFormToAstroProfile, type AstroFormInput } from '@repo/destiny-engine/astrology/form-profile';
import { resolveLocalWallTime } from '@repo/destiny-engine/astrology';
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
 * 宿主给整份表单（时间精度、时段、重复时刻的选择、阅读主题）；换算与 Web 端共用同一份实现
 * （ADR-0098），`utcOffsetMinutes` 与夏令时歧义都在沙箱里用 Intl 算。
 */
exposeReal({
  id: 'astrology',
  chart(inputJson, referenceEpochMs) {
    const startedAt = Date.now();
    try {
      const form = parseInput(inputJson) as AstroFormInput & { topic?: any };
      const profile = mapFormToAstroProfile(form, { tzdbVersion: 'android-intl' });
      if (!profile) throw new RealInputError('INVALID_INPUT', rejectReason(form));
      const at = new Date(referenceEpochMs);
      const facts = computeChartFactsAt(profile, at);
      const analysis = analyzeChartFacts(facts);
      const report = buildLocalAstrologyReport(facts, analysis, { topic: form.topic ?? null, at });
      // profile：换算后的出生档案，结果页要显示时段与重复时刻的选择
      return envelope(
        'astrology',
        { profile, facts, analysis, report, ...readingCopy(facts, analysis) },
        startedAt,
      );
    } catch (error) {
      return failure(error);
    }
  },
});

/** 换算不出档案时给出能照着改的原因 */
function rejectReason(form: AstroFormInput): string {
  if (form.timePrecision === 'accurate' && form.birthDate && form.location?.timezone) {
    const wall = { ...form.birthDate, hour: Number(form.birthTime.hour), minute: Number(form.birthTime.minute) };
    if (resolveLocalWallTime(wall, form.location.timezone, { disambiguation: 'first' }).nonexistent) {
      return '该出生时间因夏令时拨快而不存在，请核对或改选其他时间';
    }
  }
  return '请核对出生日期、时间与出生地';
}

/** 星体详情与结构说明的文案：从共享词典组装，随结果存下（口径同定稿原型） */
function readingCopy(facts: any, analysis: any) {
  const copy = Object.fromEntries(
    facts.planets
      .filter((p: any) => p.sign && ['stable', 'signOnly'].includes(p.stability))
      .map((p: any) => [
        p.body,
        { plain: planetPlainSentence(p.body, p.sign), house: planetHouseText(p.body, p.house) },
      ]),
  );
  const notes = analysis.dignities.map((d: any) => [
    `${PLANET_CN[d.body as PlanetBody]} · ${DIGNITY_LABEL[d.dignity as DignityKind]}`,
    dignityPlainNote(d.dignity, d.body, d.sign),
  ]);
  for (const ruler of analysis.houseRulers ?? []) {
    if ((ruler.house !== 7 && ruler.house !== 10) || !ruler.placementHouse) continue;
    const build = ruler.house === 7 ? buildSeventhRulerCopy : buildTenthRulerCopy;
    notes.push([`第${ruler.house}宫主星 · ${PLANET_CN[ruler.ruler as PlanetBody]}`, build(ruler.ruler, ruler.placementHouse)]);
  }
  return {
    copy,
    notes: notes.map(([title, text]: [string, any]) => [title, typeof text === 'string' ? text : text.text]),
    patterns: analysis.patterns.map((p: any) => describePattern(p, (body) => PLANET_CN[body])),
  };
}
