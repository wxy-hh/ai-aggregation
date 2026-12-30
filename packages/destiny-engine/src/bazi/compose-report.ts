/**
 * 八字本地断语确定性合成器（ADR-0093）：
 * 输入生辰请求，服务端依次完成排盘（computeBaziChart）→ 判定（analyzeBaziChart）→ 断语库拼装。
 * 同一生辰、同一农历年的输出完全一致（referenceDate 仅用于决定当前农历年，可注入便于测试）。
 */
import { computeBaziChart } from '@repo/shared/bazi-chart';
import { buildDecadeFortuneFacts } from '@repo/shared/decade-fortune';
import { lunarNewYearToSolarYmd, lunarYearOfGregorianDate } from '@repo/shared/lunar-calendar';
import { type DestinyReport, type DestinyReportRequest } from '@repo/shared/destiny-report';
import { analyzeBaziChart } from '@repo/shared/bazi-analysis';
import { buildCorpusContext } from './context';
import { composeChartSections } from './chart-corpus';
import { composeFortuneSections } from './fortune-corpus';

/** 计算指定公历日期所属农历年正月初一对应的公历年（如 2027-02-06 春节后 → 2027） */
export function lunarYearBaseYear(referenceDate: Date): number {
  const lunarYear = lunarYearOfGregorianDate(
    referenceDate.getFullYear(),
    referenceDate.getMonth() + 1,
    referenceDate.getDate()
  );
  return Number(lunarNewYearToSolarYmd(lunarYear).split('-')[0]);
}

export type ComposeBaziReportOptions = {
  input: DestinyReportRequest;
  referenceDate?: Date;
};

type DecadeDraft = ReturnType<typeof composeFortuneSections>['decadeInsights'][number];

/** 将断语库产出的大运文案与排盘真值十神合并（按序一一对应，未匹配到排盘事实时保留空十神串） */
function buildDecadeInsightsWithTenGods(
  basis: Parameters<typeof buildDecadeFortuneFacts>[0],
  drafts: ReadonlyArray<DecadeDraft>
) {
  const luckFacts = buildDecadeFortuneFacts(basis);
  return drafts.map((item, idx) => {
    const fact = luckFacts[idx];
    return {
      index: idx,
      name: item.name,
      stemTenGod: fact ? fact.stemTenGod : '',
      branchMainTenGod: fact ? fact.branchMainTenGod : '',
      summary: item.summary,
      stemPhase: item.stemPhase,
      branchPhase: item.branchPhase,
      natalNotes: item.natalNotes,
    };
  });
}

/** 报告顶层附加神煞温和解读的存放位置：挂在 baziBasis.shenShaNotes（可选扩展字段） */
export function composeBaziReport({
  input,
  referenceDate = new Date(),
}: ComposeBaziReportOptions): DestinyReport {
  const currentYear = lunarYearBaseYear(referenceDate);
  const rawBasis = computeBaziChart(input, { referenceYear: currentYear });
  const analysis = analyzeBaziChart(rawBasis);
  const basis = { ...rawBasis, analysis };

  const ctx = buildCorpusContext(basis, currentYear);
  const chart = composeChartSections(ctx);
  const fortune = composeFortuneSections(ctx);

  const pillars = basis.pillars.map((p, idx) => ({
    stem: p.stem,
    branch: p.branch,
    label: p.label,
    element: p.displayElement,
    tooltip: chart.pillarTooltips[idx],
  }));

  const decadeInsights = buildDecadeInsightsWithTenGods(basis, fortune.decadeInsights);

  // 神煞温和解读挂到 baziBasis 扩展字段（纯数据、可 JSON 序列化）
  const basisWithNotes = {
    ...basis,
    shenShaNotes: chart.shenShaNotes,
    decadeFortuneInsights: decadeInsights,
  };

  const report: DestinyReport = {
    schemaVersion: 2,
    profile: {
      name: basis.profile.name,
      genderLabel: basis.profile.genderLabel,
      birthText: basis.profile.birthText,
      locationText: basis.profile.locationText,
      lunarText: basis.profile.lunarText,
    },
    coreTone: {
      tag: chart.coreTone.tag,
      chartSummary: chart.coreTone.chartSummary,
      headline: chart.coreTone.headline,
      description: chart.coreTone.description,
    },
    baziBasis: basisWithNotes,
    pillars,
    elements: basis.elementStats.map((e) => ({ key: e.key, label: e.label, value: Math.round(e.value) })),
    tenGods: basis.tenGodStats.map((t) => ({
      key: t.key,
      label: t.label,
      value: Math.round(t.value),
      tooltip: `${t.label}在四柱天干与藏干中占比 ${Math.round(t.value)}%，反映「${t.label}」所代表的十神角色在本盘中的分量。`,
    })),
    balanceInsight: chart.balanceInsight,
    patternHighlights: chart.patternHighlights,
    lifeDimensions: chart.lifeDimensions.map((d) => ({
      key: d.key,
      label: d.label,
      level: d.level,
      summary: d.summary,
    })),
    lifeDimensionHighlights: chart.lifeDimensionHighlights,
    tenGodDomains: chart.tenGodDomains,
    modules: fortune.modules,
    timeline: fortune.timeline,
  };
  return report;
}
