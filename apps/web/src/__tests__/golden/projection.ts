/**
 * 安卓离线命理应用 · 工单 01：五个模块的关键输出投影（黄金样例输出侧）。
 *
 * 快照不直接存引擎完整返回值，而是存「关键输出投影」：
 * - 只保留跨端必须一致的字段（盘面结构、时间换算、确定性断语文本），去掉展示层噪声；
 * - 所有浮点按固定位数舍入（见 README 的舍入规则），因此快照可以按字节精确比对；
 * - 依赖运行环境的字段（如星座 `tzdbVersion`）不进入投影，避免快照在换机器时误报。
 *
 * 本文件只做纯数据变换，不 import 任何引擎运行时；引擎调用集中在 golden-samples.test.ts。
 */
import type {
  BaziChartBasis,
  CompatibilityChartFacts,
  CompatibilityReport,
  CompatibilityViewPayload,
  DestinyReport,
  QimenLocalReport,
  ZiweiChartData,
  ZiweiReport,
} from '@repo/shared';
import type { AngleFact, AstrologyChartFacts, PointPlacement } from '@repo/destiny-engine/astrology';
import type { AstrologyInterpretationReport } from '@repo/destiny-engine/astrology';

/** 浮点舍入到固定位数；结果为 0 时统一成正零，避免 -0 与 0 在快照比对中被判为不同 */
export function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  const rounded = Math.round(value * factor) / factor;
  return rounded === 0 ? 0 : rounded;
}

const round1 = (v: number) => roundTo(v, 1);
const round2 = (v: number) => roundTo(v, 2);
const round4 = (v: number) => roundTo(v, 4);

/* ============================== 八字 ============================== */

export function projectBaziBasis(basis: BaziChartBasis): Record<string, unknown> {
  return {
    profile: {
      genderLabel: basis.profile.genderLabel,
      locationText: basis.profile.locationText,
      birthText: basis.profile.birthText,
      lunarText: basis.profile.lunarText,
      solarText: basis.profile.solarText,
      chartSummary: basis.profile.chartSummary,
    },
    solarTime: {
      standard: basis.solarTime.standard.text,
      corrected: basis.solarTime.corrected.text,
    },
    correction: {
      applied: basis.correction.applied,
      dstMinutes: basis.correction.dstMinutes ?? 0,
      dstInZone: basis.correction.dstInZone ?? false,
      longitude: basis.correction.longitude,
      standardMeridian: basis.correction.standardMeridian,
      longitudeOffset: basis.correction.longitudeOffset,
      equationOfTime: basis.correction.equationOfTime,
      offsetSeconds: basis.correction.offsetSeconds,
      offsetMinutes: round1(basis.correction.offsetMinutes),
      summary: basis.correction.summary,
    },
    dayMaster: { ...basis.dayMaster },
    pillars: basis.pillars.map((p) => ({
      label: p.label,
      name: p.name,
      stem: p.stem,
      branch: p.branch,
      displayElement: p.displayElement,
      stemElement: p.stemElement,
      branchElement: p.branchElement,
      stemTenGod: p.stemTenGod,
      sound: p.sound,
      hiddenStems: p.hiddenStems.map((h) => ({
        stem: h.stem,
        type: h.type,
        element: h.element,
        tenGod: h.tenGod,
      })),
    })),
    solarTerms: {
      active: {
        name: basis.solarTerms.active.name,
        type: basis.solarTerms.active.type,
        text: basis.solarTerms.active.solarTime.text,
      },
      previous: {
        name: basis.solarTerms.previous.name,
        type: basis.solarTerms.previous.type,
        text: basis.solarTerms.previous.solarTime.text,
      },
      next: {
        name: basis.solarTerms.next.name,
        type: basis.solarTerms.next.type,
        text: basis.solarTerms.next.solarTime.text,
      },
    },
    elementStats: basis.elementStats.map((e) => ({
      key: e.key,
      label: e.label,
      value: round2(e.value),
      weight: round2(e.weight),
      sources: { ...e.sources },
    })),
    tenGodStats: basis.tenGodStats.map((t) => ({
      key: t.key,
      label: t.label,
      domain: t.domain,
      value: round2(t.value),
      weight: round2(t.weight),
      visibleStems: t.visibleStems,
      hiddenStems: t.hiddenStems,
    })),
    childLimit: {
      forward: basis.childLimit.forward,
      startAge: basis.childLimit.startAge,
      endAge: basis.childLimit.endAge,
      startTime: basis.childLimit.startTime.text,
      endTime: basis.childLimit.endTime.text,
      duration: { ...basis.childLimit.duration },
    },
    decadeFortunes: basis.decadeFortunes.map((d) => ({
      index: d.index,
      name: d.name,
      startAge: d.startAge,
      endAge: d.endAge,
      startYear: d.startYear,
      endYear: d.endYear,
      sixtyCycle: d.sixtyCycle,
      active: d.active,
    })),
    // 流年与大运激活依赖参照年份，全量保留以便验证「固定参照时间」确实生效
    annualCycles: basis.annualCycles.map((a) => ({
      year: a.year,
      yearCycle: a.yearCycle,
      age: a.age,
      decadeFortune: a.decadeFortune,
      annualFortune: a.annualFortune,
    })),
    analysis: basis.analysis
      ? {
          strength: { ...basis.analysis.strength },
          structure: { ...basis.analysis.structure },
          useful: { ...basis.analysis.useful },
          relations: basis.analysis.relations.map((r) => ({
            type: r.type,
            scope: r.scope,
            text: r.text,
            branches: [...r.branches],
            stems: [...r.stems],
            positions: [...r.positions],
          })),
          shenSha: basis.analysis.shenSha.map((s) => ({
            name: s.name,
            branches: [...s.branches],
            positions: [...s.positions],
          })),
          voidBranches: [...basis.analysis.voidBranches],
          dayMasterStages: [...basis.analysis.dayMasterStages],
        }
      : null,
  };
}

export function projectBaziReport(report: DestinyReport): Record<string, unknown> {
  const basis = report.baziBasis as (BaziChartBasis & { shenShaNotes?: unknown }) | undefined;
  return {
    coreTone: { ...report.coreTone },
    pillars: report.pillars.map((p) => ({ ...p })),
    elements: report.elements.map((e) => ({ ...e })),
    tenGods: report.tenGods.map((t) => ({ key: t.key, label: t.label, value: t.value })),
    balanceInsight: { ...report.balanceInsight },
    patternHighlights: report.patternHighlights.map((p) => ({ ...p })),
    modules: {
      career: { title: report.modules.career.title, summary: report.modules.career.summary },
      love: { title: report.modules.love.title, summary: report.modules.love.summary },
      wealth: { title: report.modules.wealth.title, summary: report.modules.wealth.summary },
      health: { title: report.modules.health.title, summary: report.modules.health.summary },
      personality: {
        title: report.modules.personality.title,
        summary: report.modules.personality.summary,
      },
    },
    timeline: report.timeline.map((t) => ({ year: t.year, title: t.title, summary: t.summary })),
    shenShaNotes: basis?.shenShaNotes ?? null,
    decadeFortuneInsights: (basis?.decadeFortuneInsights ?? []).map((d) => ({
      index: d.index,
      name: d.name,
      stemTenGod: d.stemTenGod,
      branchMainTenGod: d.branchMainTenGod,
      summary: d.summary,
    })),
  };
}

/* ============================== 紫微斗数 ============================== */

export function projectZiweiChart(chart: ZiweiChartData): Record<string, unknown> {
  return {
    solarDate: chart.solarDate,
    lunarDate: chart.lunarDate,
    lunarBirthYear: chart.lunarBirthYear ?? null,
    chineseDate: chart.chineseDate,
    time: chart.time,
    timeRange: chart.timeRange,
    sign: chart.sign,
    zodiac: chart.zodiac,
    yearStem: chart.yearStem,
    yearBranch: chart.yearBranch,
    soulPalaceBranch: chart.soulPalaceBranch,
    bodyPalaceBranch: chart.bodyPalaceBranch,
    soul: chart.soul,
    body: chart.body,
    fiveElementsClass: chart.fiveElementsClass,
    sihua: { ...chart.sihua },
    solarCorrection: chart.solarCorrection ?? null,
    palaces: chart.palaces.map((p) => ({
      name: p.name,
      heavenlyStem: p.heavenlyStem,
      earthlyBranch: p.earthlyBranch,
      isBodyPalace: p.isBodyPalace,
      isOriginalPalace: p.isOriginalPalace,
      majorStars: p.majorStars.map((s) => ({ name: s.name, type: s.type, brightness: s.brightness })),
      minorStars: p.minorStars.map((s) => ({ name: s.name, type: s.type, brightness: s.brightness })),
      adjectiveStars: p.adjectiveStars.map((s) => ({ name: s.name, type: s.type })),
      changsheng12: p.changsheng12,
      stageRange: [...p.stageRange],
      stageStem: p.stageStem,
    })),
    personalizedGlossary: chart.personalizedGlossary ? { ...chart.personalizedGlossary } : null,
  };
}

export function projectZiweiReport(report: ZiweiReport): Record<string, unknown> {
  return {
    patterns: report.patterns.map((p) => ({
      name: p.name,
      level: p.level,
      condition: p.condition,
      bonus: [...p.bonus],
      breakHint: p.breakHint,
      source: p.source,
      palaces: p.palaces ? [...p.palaces] : null,
    })),
    overviewModules: {
      personality: {
        title: report.overviewModules.personality.title,
        summary: report.overviewModules.personality.summary,
      },
      career: {
        title: report.overviewModules.career.title,
        summary: report.overviewModules.career.summary,
      },
      wealth: {
        title: report.overviewModules.wealth.title,
        summary: report.overviewModules.wealth.summary,
      },
      love: { title: report.overviewModules.love.title, summary: report.overviewModules.love.summary },
      health: {
        title: report.overviewModules.health.title,
        summary: report.overviewModules.health.summary,
      },
    },
    palaceAnalysis: report.palaceAnalysis.map((p) => ({
      key: p.key,
      label: p.label,
      summary: p.summary,
      advantages: p.advantages ? [...p.advantages] : null,
      suggestions: [...p.suggestions],
      cautions: [...p.cautions],
      borrowed: p.borrowed ? { oppositeLabel: p.borrowed.oppositeLabel, stars: [...p.borrowed.stars] } : null,
      mainStars: p.mainStars ? [...p.mainStars] : null,
    })),
    relations: {
      summary: report.relations.summary,
      opportunities: [...report.relations.opportunities],
      risks: [...report.relations.risks],
      actions: [...report.relations.actions],
    },
    timeline: report.timeline.map((t) => ({ year: t.year, title: t.title, summary: t.summary })),
  };
}

/* ============================== 奇门遁甲 ============================== */

export function projectQimenReport(report: QimenLocalReport): Record<string, unknown> {
  const base = report.baseResult;
  return {
    chartTitle: base.chartTitle,
    juMethod: base.juMethod,
    chartMeta: { ...base.chartMeta },
    timeKongWang: base.timeKongWang,
    dayKongWang: base.dayKongWang,
    board: base.board.map((cell) => ({ ...cell })),
    stance: {
      level: report.stance.level,
      label: report.stance.label,
      reasons: [...report.stance.reasons],
    },
    strategyOverview: {
      overallAssessment: report.strategyOverview.overallAssessment,
      riskAlerts: [...report.strategyOverview.riskAlerts],
      actionSuggestions: [...report.strategyOverview.actionSuggestions],
    },
    timingWindows: report.timingWindows.map((w) => ({ period: w.period, guidance: w.guidance })),
    chartSummary: report.chartSummary,
  };
}

/* ============================== 星座寰宇 ============================== */

export function projectAstrologyFacts(facts: AstrologyChartFacts): Record<string, unknown> {
  return {
    zodiacSystem: facts.zodiacSystem,
    houseSystem: facts.houseSystem,
    dataCompleteness: facts.dataCompleteness,
    calculatedAt: facts.calculatedAt,
    engineVersion: facts.engineVersion,
    orbTableVersion: facts.orbTableVersion,
    calculationRevision: facts.calculationRevision,
    planets: facts.planets.map((p) => ({
      body: p.body,
      sign: p.sign,
      degree: p.degree === null ? null : round4(p.degree),
      house: p.house,
      retrograde: p.retrograde,
      stability: p.stability,
    })),
    extraPoints: facts.extraPoints
      ? {
          chiron: projectPoint(facts.extraPoints.chiron),
          northNode: projectPoint(facts.extraPoints.northNode),
          southNode: projectPoint(facts.extraPoints.southNode),
        }
      : null,
    angles: {
      ascendant: projectAngle(facts.angles.ascendant),
      midheaven: projectAngle(facts.angles.midheaven),
    },
    houses: facts.houses.map((h) => ({
      number: h.number,
      sign: h.sign,
      cuspDegree: round4(h.cuspDegree),
      stability: h.stability,
    })),
    aspects: facts.aspects.map((a) => ({
      source: a.source,
      target: a.target,
      type: a.type,
      orb: a.orb === null ? null : round4(a.orb),
      strength: a.strength === null ? null : round4(a.strength),
      stability: a.stability,
    })),
    transits: facts.transits.map((t) => ({
      startsAt: t.startsAt,
      endsAt: t.endsAt,
      transitingBody: t.transitingBody,
      natalTarget: t.natalTarget,
      aspect: t.aspect,
      theme: t.theme,
      minOrb: round2(t.minOrb),
      peakAt: t.peakAt,
      exact: t.exact,
      phase: t.phase,
    })),
    factStability: {
      angles: { ...facts.factStability.angles },
      houses: { ...facts.factStability.houses },
      aspects: { ...facts.factStability.aspects },
      note: facts.factStability.note,
      placements: Object.fromEntries(
        Object.entries(facts.factStability.placements).map(([body, status]) => [body, { ...status }])
      ),
    },
  };
}

function projectPoint(point: PointPlacement): Record<string, unknown> {
  return {
    point: point.point,
    label: point.label,
    sign: point.sign,
    degreeInSign: point.degreeInSign === null ? null : round4(point.degreeInSign),
    longitude: point.longitude === null ? null : round4(point.longitude),
    house: point.house,
    retrograde: point.retrograde,
    stability: point.stability,
  };
}

function projectAngle(angle: AngleFact): Record<string, unknown> {
  return {
    point: angle.point,
    sign: angle.sign,
    degree: angle.degree === null ? null : round4(angle.degree),
    longitude: angle.longitude === null ? null : round4(angle.longitude),
    stability: angle.stability,
  };
}

export function projectAstrologyReport(report: AstrologyInterpretationReport): Record<string, unknown> {
  return {
    headline: report.headline
      ? { text: report.headline.text, factReferences: [...report.headline.factReferences] }
      : null,
    bigThree: report.bigThree
      ? {
          sun: report.bigThree.sun ? { ...report.bigThree.sun } : null,
          moon: report.bigThree.moon ? { ...report.bigThree.moon } : null,
          ascendant: report.bigThree.ascendant ? { ...report.bigThree.ascendant } : null,
        }
      : null,
    modules: report.modules.map((m) => ({
      id: m.id,
      title: m.title,
      summary: m.summary,
      tags: [...m.tags],
      action: m.action,
      factReferences: [...m.factReferences],
      scenario: m.scenario ?? null,
      weekly: m.weekly
        ? {
            weekRange: m.weekly.weekRange,
            transitNote: m.weekly.transitNote,
            opportunity: m.weekly.opportunity,
            caution: m.weekly.caution,
            action: m.weekly.action,
            factReferences: [...m.weekly.factReferences],
          }
        : null,
    })),
    transits: report.transits
      ? {
          weekRange: report.transits.weekRange,
          transitNote: report.transits.transitNote,
          opportunity: report.transits.opportunity,
          caution: report.transits.caution,
          action: report.transits.action,
          transitReferences: [...report.transits.transitReferences],
          keyAspects: report.transits.keyAspects.map((k) => ({
            refKey: k.refKey,
            energy: k.energy,
            life: k.life,
            practice: k.practice,
          })),
        }
      : null,
  };
}

/* ============================== 八字合盘 ============================== */

export function projectCompatibilityFacts(facts: CompatibilityChartFacts): Record<string, unknown> {
  return {
    self: {
      name: facts.self.name,
      dayMaster: facts.self.dayMaster,
      dayMasterElement: facts.self.dayMasterElement,
      pillars: facts.self.pillars.map((p) => ({ ...p })),
      elements: facts.self.elements.map((e) => ({ ...e })),
    },
    partner: {
      name: facts.partner.name,
      dayMaster: facts.partner.dayMaster,
      dayMasterElement: facts.partner.dayMasterElement,
      pillars: facts.partner.pillars.map((p) => ({ ...p })),
      elements: facts.partner.elements.map((e) => ({ ...e })),
      hasHourPillar: facts.partner.hasHourPillar,
    },
    completeness: {
      self: facts.completeness.self,
      partner: facts.completeness.partner,
      labels: [...facts.completeness.labels],
    },
    score: facts.score,
    scoreBand: facts.scoreBand,
    scoreHints: [...facts.scoreHints],
  };
}

function projectCompatView(view: CompatibilityViewPayload): Record<string, unknown> {
  return {
    relationType: view.relationType,
    oneLiner: view.oneLiner,
    needs: {
      self: view.needs.self.map((n) => ({ text: n.text, why: n.why, tag: n.tag })),
      partner: view.needs.partner.map((n) => ({ text: n.text, why: n.why, tag: n.tag })),
    },
    attractions: view.attractions.map((a) => ({ title: a.title, detail: a.detail, tag: a.tag })),
    frictions: view.frictions.map((f) => ({
      trigger: f.trigger,
      reaction: f.reaction,
      action: f.action,
      tag: f.tag,
    })),
    dimensions: view.dimensions.map((d) => ({ key: d.key, label: d.label, level: d.level, note: d.note })),
    rhythm: view.rhythm.map((r) => ({ when: r.when, tone: r.tone, advice: r.advice })),
    weeklyActions: view.weeklyActions.map((a) => ({ id: a.id, text: a.text, tag: a.tag, done: a.done })),
    disclaimers: [...view.disclaimers],
  };
}

export function projectCompatibilityReport(report: CompatibilityReport): Record<string, unknown> {
  const views = report.views as Record<string, CompatibilityViewPayload>;
  return {
    schemaVersion: report.schemaVersion,
    id: report.id,
    relationType: report.relationType,
    focusTags: [...report.focusTags],
    partnerDisplayName: report.partnerDisplayName,
    createdAt: report.createdAt,
    sourceBaziHistoryId: report.sourceBaziHistoryId,
    views: Object.fromEntries(Object.entries(views).map(([key, view]) => [key, projectCompatView(view)])),
  };
}
