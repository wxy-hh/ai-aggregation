/**
 * 安卓离线命理应用 · 工单 01：五个模块的黄金样例比对测试。
 *
 * 职责：把固定输入（inputs.ts）喂给现有 TypeScript 引擎，把关键输出投影（projection.ts）
 * 与 snapshots/*.json 逐字段比对。任何引擎行为变化（有意或无意）都会在这里显式暴露，
 * 供打包试验（工单 02）、代码搬迁（工单 07）和安卓端结果（工单 06）复用同一份基准。
 *
 * 本文件是纯测试：生产代码零改动，因此按项目 QA 流程走快车道、豁免浏览器阶段。
 *
 * 重新生成快照（只在确认引擎变化是预期行为时使用）：
 *   cd apps/web && GOLDEN_UPDATE=1 npx vitest --run src/__tests__/golden/golden-samples.test.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildLocalQimenReport } from '@repo/shared';
import { composeBaziReport } from '@repo/destiny-engine/bazi';
import { computeZiweiAstrolabeAndChart } from '@repo/destiny-engine/ziwei';
import { composeZiweiReport } from '@repo/destiny-engine/ziwei';
import { buildCompatibilityChartFacts } from '@repo/destiny-engine/compatibility';
import { composeCompatibilityReport } from '@repo/destiny-engine/compatibility';
import {
  computeChartFactsAt,
  ENGINE_VERSION,
  resolveProfileInstant,
} from '@repo/destiny-engine/astrology/engine';
import { analyzeChartFacts } from '@repo/destiny-engine/astrology';
import { buildLocalAstrologyReport } from '@repo/destiny-engine/astrology';
import { utcOffsetMinutesAt } from '@repo/destiny-engine/astrology';
import { ORB_TABLE_VERSION } from '@repo/destiny-engine/astrology';
import {
  ASTROLOGY_CASES,
  BAZI_CASES,
  COMPATIBILITY_CASES,
  QIMEN_CASES,
  REFERENCE_DATE,
  REFERENCE_INSTANT,
  ZIWEI_CASES,
} from './inputs';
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
} from './projection';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SNAPSHOT_DIR = path.join(HERE, 'snapshots');

/** 快照里出现非有限数值说明引擎输出了不可跨端比对的量，直接判失败并指出位置 */
function assertFiniteNumbers(value: unknown, trail: string): void {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`快照投影含非有限数值：${trail} = ${String(value)}`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertFiniteNumbers(item, `${trail}[${index}]`));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      assertFiniteNumbers(item, `${trail}.${key}`);
    }
  }
}

/**
 * 与快照文件比对。默认只读；只有显式设置 GOLDEN_UPDATE=1 才重写快照文件。
 * 快照文件缺失时直接失败，不会静默生成。
 */
function expectGolden(name: string, actual: unknown): void {
  assertFiniteNumbers(actual, name);
  const file = path.join(SNAPSHOT_DIR, `${name}.json`);
  if (process.env.GOLDEN_UPDATE === '1') {
    writeFileSync(file, `${JSON.stringify(actual, null, 2)}\n`, 'utf8');
    return;
  }
  const expected = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  expect(actual).toEqual(expected);
}

/* ============================== 引擎版本 ============================== */

const SHARED_DIR = path.resolve(HERE, '../../../../..', 'packages/shared');
// 紫微（iztro）与星座星历（@astrologer/ephemera）的依赖随引擎下沉到 @repo/destiny-engine，
// 版本断言盯住真正声明依赖的包，引擎包升级时才会红（ADR-0096 决策 9）
const ENGINE_DIR = path.resolve(HERE, '../../../../..', 'packages/destiny-engine');

/**
 * 读取已安装依赖的版本号。先按 Node 解析（尊重 exports 映射），
 * 被 exports 挡住（如 tyme4ts 不暴露 package.json）时退回直接读 node_modules 清单。
 */
function installedVersion(pkg: string, anchorDir: string): string | null {
  try {
    const manifest = createRequire(path.join(anchorDir, 'package.json'))(
      `${pkg}/package.json`
    ) as { version?: string };
    if (manifest.version) return manifest.version;
  } catch {
    // 继续走文件读取
  }
  for (const dir of [anchorDir, path.resolve(anchorDir, '../..')]) {
    try {
      const manifest = JSON.parse(
        readFileSync(path.join(dir, 'node_modules', pkg, 'package.json'), 'utf8')
      ) as { version?: string };
      if (manifest.version) return manifest.version;
    } catch {
      // 继续尝试下一个目录
    }
  }
  return null;
}

describe('引擎版本与参照时间', () => {
  it('参照时刻固定为 2026-09-16T12:00:00.000Z（所有依赖当前时间的字段以它为准）', () => {
    expect(REFERENCE_DATE.toISOString()).toBe(REFERENCE_INSTANT);
    expect(REFERENCE_INSTANT).toBe('2026-09-16T12:00:00.000Z');
  });

  it('星座计算引擎与容许度表版本已固定', () => {
    expect(ENGINE_VERSION).toBe('astro-engine-2.0.0+ephemera1.3.0');
    expect(ORB_TABLE_VERSION).toBe('2026-07-26-v1');
  });

  it('排盘依赖的已安装版本与 README 记录一致', () => {
    expect({
      tyme4ts: installedVersion('tyme4ts', SHARED_DIR),
      lunarJavascript: installedVersion('lunar-javascript', SHARED_DIR),
      zhijiBazi: installedVersion('zhiji-bazi', SHARED_DIR),
      iztro: installedVersion('iztro', ENGINE_DIR),
      ephemera: installedVersion('@astrologer/ephemera', ENGINE_DIR),
    }).toEqual({
      tyme4ts: '1.4.6',
      lunarJavascript: '1.7.7',
      zhijiBazi: '0.2.1',
      iztro: '2.5.8',
      ephemera: '1.3.0',
    });
  });
});

/* ============================== 样例覆盖点自检 ============================== */

/**
 * 快照只证明「同输入同输出」，不证明样例真的走到了目标分支。
 * 本组断言直接对引擎实时输出检查覆盖点，防止样例设计缺陷（例如夏令时扣减把 23:30 移出子时）
 * 在快照重生成后被静默固化。
 */
describe('样例覆盖点自检', () => {
  const baziCase = (id: string) => BAZI_CASES.find((c) => c.id === id)!.input;
  const baziBasisOf = (id: string) =>
    composeBaziReport({ input: baziCase(id), referenceDate: REFERENCE_DATE }).baziBasis!;
  const ziweiCase = (id: string) => ZIWEI_CASES.find((c) => c.id === id)!.input;
  const qimenCase = (id: string) => QIMEN_CASES.find((c) => c.id === id)!.input;
  const astroCase = (id: string) => ASTROLOGY_CASES.find((c) => c.id === id)!.input;

  it('运行时 tzdb：中国 1986–1991 年夏令时与香港无夏令时的偏移基准', () => {
    expect(utcOffsetMinutesAt('Asia/Shanghai', new Date('1988-07-15T02:00:00Z'))).toBe(540);
    expect(utcOffsetMinutesAt('Asia/Shanghai', new Date('1988-01-15T02:00:00Z'))).toBe(480);
    expect(utcOffsetMinutesAt('Asia/Shanghai', new Date('1995-05-15T02:00:00Z'))).toBe(480);
    expect(utcOffsetMinutesAt('Asia/Hong_Kong', new Date('1990-05-15T02:00:00Z'))).toBe(480);
  });

  it('八字 · 夏令时：默认扣减 60 分钟，isStandardTime=true 关闭扣减，且时柱随之改变', () => {
    const auto = baziBasisOf('dst-1988-auto');
    const standard = baziBasisOf('dst-1988-standard');
    expect(auto.correction.dstInZone).toBe(true);
    expect(auto.correction.dstMinutes).toBe(60);
    expect(auto.solarTime.standard.text).toBe('1988年7月15日 09:00:00');
    expect(standard.correction.dstInZone).toBe(true);
    expect(standard.correction.dstMinutes).toBe(0);
    expect(standard.solarTime.standard.text).toBe('1988年7月15日 10:00:00');
    expect(auto.pillars[3]!.name).not.toBe(standard.pillars[3]!.name);
  });

  it('八字 · 子时前后：晚子与早子都落在子时，且晚子时并入次日（子时换日）', () => {
    const late = baziBasisOf('zi-late');
    const early = baziBasisOf('zi-early');
    expect(late.pillars[3]!.branch).toBe('子');
    expect(early.pillars[3]!.branch).toBe('子');
    expect(late.solarTime.corrected.hour).toBe(23);
    expect(early.solarTime.corrected.hour).toBe(0);
    // 1995-05-15 23:30（晚子）与 1995-05-16 00:30（早子）同属次日丁未日，四柱应完全一致
    expect(late.pillars.map((p) => p.name)).toEqual(early.pillars.map((p) => p.name));
    // 农历文本按换算前的实际生辰生成，因此两例的农历日不同
    expect(late.profile.lunarText).not.toBe(early.profile.lunarText);
  });

  it('八字 · 节气交接：立春前后的当前节气、年柱与月柱都不同', () => {
    const before = baziBasisOf('lichun-before');
    const after = baziBasisOf('lichun-after');
    expect(before.solarTerms.active.name).toBe('大寒');
    expect(after.solarTerms.active.name).toBe('立春');
    expect(before.pillars[0]!.name).not.toBe(after.pillars[0]!.name);
    expect(before.pillars[1]!.name).not.toBe(after.pillars[1]!.name);
  });

  it('八字 · 闰月：农历闰月输入产出带「闰」的农历文本', () => {
    expect(baziBasisOf('leap-month').profile.lunarText).toContain('闰');
  });

  it('八字 · 真太阳时开关：有无经度只改变真太阳时修正量', () => {
    const on = baziBasisOf('true-solar-on');
    const off = baziBasisOf('true-solar-off');
    expect(on.correction.longitude).not.toBeNull();
    expect(on.correction.offsetMinutes).not.toBe(0);
    expect(off.correction.longitude).toBeNull();
    expect(off.correction.offsetMinutes).toBe(0);
    expect(on.solarTime.corrected.text).not.toBe(off.solarTime.corrected.text);
  });

  it('八字 · 时区对照：同一墙上时刻，上海 1990 年扣夏令时、香港不扣', () => {
    expect(baziBasisOf('shanghai-1990').correction.dstMinutes).toBe(60);
    expect(baziBasisOf('hongkong').correction.dstMinutes).toBe(0);
  });

  it('紫微 · 子时前后：晚子时与早子时分别落到 iztro timeIndex 12 与 0，四柱同样并入次日', () => {
    const late = computeZiweiAstrolabeAndChart(ziweiCase('zi-late')).chartData;
    const early = computeZiweiAstrolabeAndChart(ziweiCase('zi-early')).chartData;
    expect(late.time).toBe('晚子时');
    expect(early.time).toBe('早子时');
    // 晚子时（timeIndex 12）须加一天，否则与次日早子时的四柱不同
    expect(late.chineseDate).toBe(early.chineseDate);
    expect(late.lunarDate).not.toBe(early.lunarDate);
  });

  it('紫微 · 闰月与夏令时：农历文本带「闰」，1988 年样例扣减 60 分钟', () => {
    expect(computeZiweiAstrolabeAndChart(ziweiCase('leap-month')).chartData.lunarDate).toContain('闰');
    expect(computeZiweiAstrolabeAndChart(ziweiCase('dst-1988')).chartData.solarCorrection).toContain(
      '夏令时扣减 60 分钟'
    );
  });

  it('奇门 · 夏令时：默认扣减与关闭扣减的时干不同', () => {
    const auto = buildLocalQimenReport(qimenCase('dst-1988-chaibu'));
    const standard = buildLocalQimenReport(qimenCase('dst-1988-standard'));
    expect(auto.baseResult.chartMeta.timeCorrectionSummary).toContain('已按夏令时扣减 60 分钟');
    expect(standard.baseResult.chartMeta.timeCorrectionSummary).toContain('已关闭夏令时扣减');
    expect(auto.baseResult.chartMeta.shiGan).not.toBe(standard.baseResult.chartMeta.shiGan);
  });

  it('奇门 · 子时：晚子时样例修正后仍落在 23 时（子初 23:00 换日）', () => {
    const late = buildLocalQimenReport(qimenCase('zi-late-chaibu'));
    expect(late.baseResult.chartMeta.trueSolarTime).toMatch(/^1995-05-15 23:/);
  });

  it('奇门 · 定局法：置闰法与茅山法在同一时刻定出不同局', () => {
    const zhirun = buildLocalQimenReport(qimenCase('lichun-after-zhirun'));
    const maoshan = buildLocalQimenReport(qimenCase('lichun-after-maoshan'));
    expect(zhirun.baseResult.chartMeta.ju).not.toBe(maoshan.baseResult.chartMeta.ju);
  });

  it('星座 · 三档精度：精确档有宫位与行运，未知档无上升/宫位/行运', () => {
    const accurate = computeChartFactsAt(astroCase('accurate-shanghai'), REFERENCE_DATE);
    const unknown = computeChartFactsAt(astroCase('unknown-shanghai'), REFERENCE_DATE);
    expect(accurate.houseSystem).toBe('placidus');
    expect(accurate.dataCompleteness).toBe('with-houses');
    expect(accurate.houses).toHaveLength(12);
    expect(accurate.transits.length).toBeGreaterThan(0);
    expect(unknown.angles.ascendant.sign).toBeNull();
    expect(unknown.houses).toHaveLength(0);
    expect(unknown.transits).toHaveLength(0);
    expect(unknown.dataCompleteness).toBe('without-houses');
  });

  it('星座 · 约时档：3 小时区间内宫位不unanimous，整体降级为无宫位', () => {
    const approximate = computeChartFactsAt(astroCase('approximate-shanghai'), REFERENCE_DATE);
    expect(approximate.dataCompleteness).toBe('without-houses');
    expect(approximate.houseSystem).toBeNull();
  });

  it('星座 · 夏令时：1988-07-15 10:00 上海按 +540 分钟换算为 01:00Z', () => {
    const resolved = resolveProfileInstant(astroCase('dst-1988-shanghai'));
    expect(resolved.offsetMinutes).toBe(540);
    expect(resolved.utcMs).toBe(Date.UTC(1988, 6, 15, 1, 0, 0));
  });

  it('合盘：双方时辰与经纬度齐全，四视角齐备且底分落在契约区间', () => {
    const item = COMPATIBILITY_CASES[0]!;
    const report = composeCompatibilityReport({
      self: item.self,
      partner: item.partner,
      referenceDate: REFERENCE_DATE,
    });
    expect(report.chartFacts.completeness.self).toBe('full');
    expect(report.chartFacts.completeness.partner).toBe('full');
    expect(Object.keys(report.views).sort()).toEqual([
      'friendship',
      'marriage',
      'partnership',
      'romance',
    ]);
    expect(report.chartFacts.score).toBeGreaterThanOrEqual(28);
    expect(report.chartFacts.score).toBeLessThanOrEqual(92);
  });
});

/* ============================== 八字 ============================== */

describe('八字黄金样例', () => {
  it.each(BAZI_CASES.map((c) => [c.id, c.covers, c.input] as const))(
    '%s：%s',
    (id, _covers, input) => {
      const report = composeBaziReport({ input, referenceDate: REFERENCE_DATE });
      expectGolden(`bazi-${id}`, {
        basis: projectBaziBasis(report.baziBasis!),
        report: projectBaziReport(report),
      });
    }
  );

  it('同输入两次运行输出完全一致（无隐藏的当前时间依赖）', () => {
    const input = BAZI_CASES[0]!.input;
    const a = composeBaziReport({ input, referenceDate: REFERENCE_DATE });
    const b = composeBaziReport({ input, referenceDate: REFERENCE_DATE });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

/* ============================== 紫微斗数 ============================== */

describe('紫微斗数黄金样例', () => {
  it.each(ZIWEI_CASES.map((c) => [c.id, c.covers, c.input] as const))(
    '%s：%s',
    (id, _covers, input) => {
      const { chartData, astrolabe } = computeZiweiAstrolabeAndChart(input);
      const report = composeZiweiReport({ input, chartData, astrolabe, referenceDate: REFERENCE_DATE });
      expectGolden(`ziwei-${id}`, {
        chart: projectZiweiChart(chartData),
        report: projectZiweiReport(report),
      });
    }
  );

  it('同输入两次运行输出完全一致（无隐藏的当前时间依赖）', () => {
    const input = ZIWEI_CASES[0]!.input;
    const a = computeZiweiAstrolabeAndChart(input);
    const b = computeZiweiAstrolabeAndChart(input);
    expect(JSON.stringify(a.chartData)).toBe(JSON.stringify(b.chartData));
  });
});

/* ============================== 奇门遁甲 ============================== */

describe('奇门遁甲黄金样例', () => {
  it.each(QIMEN_CASES.map((c) => [c.id, c.covers, c.input] as const))(
    '%s：%s',
    (id, _covers, input) => {
      expectGolden(`qimen-${id}`, projectQimenReport(buildLocalQimenReport(input)));
    }
  );

  it('同输入两次运行输出完全一致', () => {
    const input = QIMEN_CASES[0]!.input;
    expect(JSON.stringify(buildLocalQimenReport(input))).toBe(JSON.stringify(buildLocalQimenReport(input)));
  });
});

/* ============================== 星座寰宇 ============================== */

describe('星座寰宇黄金样例', () => {
  it.each(ASTROLOGY_CASES.map((c) => [c.id, c.covers, c.input] as const))(
    '%s：%s',
    (id, _covers, input) => {
      const facts = computeChartFactsAt(input, REFERENCE_DATE);
      const analysis = analyzeChartFacts(facts);
      const report = buildLocalAstrologyReport(facts, analysis, { at: REFERENCE_DATE });
      expectGolden(`astrology-${id}`, {
        facts: projectAstrologyFacts(facts),
        report: projectAstrologyReport(report),
      });
    }
  );

  it('同输入两次运行输出完全一致（行运窗口由固定参照时刻决定）', () => {
    const input = ASTROLOGY_CASES[0]!.input;
    const a = computeChartFactsAt(input, REFERENCE_DATE);
    const b = computeChartFactsAt(input, REFERENCE_DATE);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

/* ============================== 八字合盘 ============================== */

describe('八字合盘黄金样例', () => {
  it.each(COMPATIBILITY_CASES.map((c) => [c.id, c.covers, c] as const))(
    '%s：%s',
    (id, _covers, item) => {
      const facts = buildCompatibilityChartFacts({ self: item.self, partner: item.partner });
      const report = composeCompatibilityReport({
        self: item.self,
        partner: item.partner,
        referenceDate: REFERENCE_DATE,
      });
      expectGolden(`compatibility-${id}`, {
        facts: projectCompatibilityFacts(facts),
        report: projectCompatibilityReport(report),
      });
    }
  );

  it('同输入两次运行输出完全一致', () => {
    const item = COMPATIBILITY_CASES[0]!;
    const a = composeCompatibilityReport({
      self: item.self,
      partner: item.partner,
      referenceDate: REFERENCE_DATE,
    });
    const b = composeCompatibilityReport({
      self: item.self,
      partner: item.partner,
      referenceDate: REFERENCE_DATE,
    });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});
