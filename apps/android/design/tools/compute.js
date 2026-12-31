import { composeBaziReport } from '@repo/destiny-engine/bazi';
import { composeZiweiReport, computeZiweiAstrolabeAndChart } from '@repo/destiny-engine/ziwei';
import {
  composeCompatibilityReport,
  computeRelationFeelScore,
  buildScoreBasis,
} from '@repo/destiny-engine/compatibility';
import { buildLocalQimenReport } from '@repo/destiny-engine/qimen';
import {
  analyzeChartFacts,
  buildLocalAstrologyReport,
  planetPlainSentence,
  planetHouseText,
  PLANET_CN,
  describePattern,
  DIGNITY_LABEL,
  dignityPlainNote,
  buildSeventhRulerCopy,
  buildTenthRulerCopy,
} from '@repo/destiny-engine/astrology';
import { computeChartFactsAt } from '@repo/destiny-engine/astrology/engine';
import { mapFormToAstroProfile } from '@repo/destiny-engine/astrology/form-profile';
import { SCORE_BAND_COPY } from '@repo/destiny-engine/compatibility/relation-copy';
import { resolveBirthTime } from '@repo/shared/birth-time';

const birth = (p) => {
  const [hour, minute] = p.time.split(':');
  return {
    name: p.name.trim(),
    gender: p.sex,
    calendarType: p.cal,
    birthDate: p.date,
    birthTime: { hour, minute },
    location: p.city
      ? { ...p.city, name: p.city.fullName }
      : { name: '未选择城市', lat: null, lon: null },
  };
};
const actual = (p) =>
  resolveBirthTime({ ...birth(p), longitude: p.city?.lon ?? null, timezone: p.city?.timezone });
export function compute({ m, f, at }) {
  const referenceDate = new Date(at);
  if (m === 2) {
    const { q, category, juMethod, outputLength } = f;
    return {
      r: buildLocalQimenReport({
        datetime: q.date + ' ' + q.time,
        longitude: q.city.lon,
        timezone: q.city.timezone,
        category,
        juMethod,
        outputLength,
      }),
    };
  }
  if (m === 3) {
    const p = f.me;
    const input = mapFormToAstroProfile({
      name: p.name,
      birthDate: p.solar,
      birthTime: { hour: p.time?.split(':')[0], minute: p.time?.split(':')[1] },
      timePrecision: f.precision,
      approximateSlot: f.slot,
      location: { ...p.city, name: p.city.fullName },
      localTimeDisambiguation: f.dst,
    });
    if (!input) throw Error('请核对出生时间与城市');
    const facts = computeChartFactsAt(input, referenceDate),
      an = analyzeChartFacts(facts),
      r = buildLocalAstrologyReport(facts, an, { topic: f.topic, at: referenceDate });
    const copy = Object.fromEntries(
      facts.planets
        .filter((p) => p.sign && ['stable', 'signOnly'].includes(p.stability))
        .map((p) => [
          p.body,
          { plain: planetPlainSentence(p.body, p.sign), house: planetHouseText(p.body, p.house) },
        ])
    );
    const notes = an.dignities.map((d) => [
      PLANET_CN[d.body] + ' · ' + DIGNITY_LABEL[d.dignity],
      dignityPlainNote(d.dignity, d.body, d.sign),
    ]);
    for (const h of an.houseRulers || [])
      if ([7, 10].includes(h.house) && h.placementHouse)
        notes.push([
          '第' + h.house + '宫主星 · ' + PLANET_CN[h.ruler],
          (h.house === 7 ? buildSeventhRulerCopy : buildTenthRulerCopy)(h.ruler, h.placementHouse),
        ]);
    return {
      r,
      facts,
      an,
      copy,
      notes,
      patterns: an.patterns.map((p) => describePattern(p, (k) => PLANET_CN[k])),
      input,
    };
  }
  const input = birth(f.me),
    correct = actual(f.me);
  if (m === 0) return { r: composeBaziReport({ input, referenceDate }), correct };
  if (m === 1) {
    const { chartData, astrolabe } = computeZiweiAstrolabeAndChart(input);
    return {
      r: composeZiweiReport({ input, referenceDate, chartData, astrolabe }),
      chart: chartData,
      correct,
    };
  }
  const r = composeCompatibilityReport({
    self: input,
    partner: birth(f.other),
    relationType: f.rel,
    focusTags: f.tags,
    sourceBaziHistoryId: f.from,
    referenceDate,
  });
  const scores = {};
  for (const key of Object.keys(r.views)) {
    const s = computeRelationFeelScore(r.chartFacts, key);
    scores[key] = {
      ...s,
      band: SCORE_BAND_COPY[s.scoreBand],
      basis: buildScoreBasis(r.chartFacts, key, s),
    };
  }
  return { r, scores, correct, second: actual(f.other) };
}
if (typeof self !== 'undefined')
  self.onmessage = ({ data }) => {
    try {
      self.postMessage({ ok: true, payload: compute(data) });
    } catch (e) {
      self.postMessage({
        ok: false,
        reason: /^[\u4e00-\u9fff]/.test(e.message)
          ? e.message
          : '请核对日期、地点与时间，或稍后重试。',
      });
    }
  };
