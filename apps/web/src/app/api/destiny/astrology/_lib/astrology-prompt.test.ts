/**
 * astrology-prompt.test.ts —— 星语问答事实层负载与提示词（ADR-0095 第 17、22 条）
 *
 * 首屏模型 prompt（buildAstrologySystemPrompt / buildAstrologyUserPrompt）已物理删除；
 * 保留并扩展 buildAstrologyPromptPayload 供星语问答使用：高阶分析注入、降级隐藏守卫、软红线与引用白名单。
 */

import { describe, expect, it } from 'vitest';
import { describePattern } from '@repo/destiny-engine/astrology';
import { PLANET_CN } from '@repo/destiny-engine/astrology';
import type { ChartPattern } from '@repo/destiny-engine/astrology';
import type { AstroBirthProfile } from '@repo/destiny-engine/astrology';
import {
  computeChartFactsAt,
  startOfNaturalWeekLocal,
} from '@repo/destiny-engine/astrology/engine';
import { analyzeChartFacts } from '@repo/destiny-engine/astrology';
import { buildLocalAstrologyReport, ASTROLOGY_FORBIDDEN_TERMS } from '@repo/destiny-engine/astrology';
import { selectActiveTransits } from '@repo/destiny-engine/astrology';
import { SAMPLE_PROFILE_ACCURATE, SAMPLE_PROFILE_APPROXIMATE, SAMPLE_PROFILE_UNKNOWN } from '@/lib/astrology/sample-chart';
import { buildAstrologyPromptPayload, MAX_PROMPT_ASPECTS } from './astrology-prompt';
import { buildAstrologyQaSystemPrompt, buildAstrologyQaUserPrompt } from './astrology-qa-prompt';

const AT = new Date('2026-09-02T04:00:00.000Z');

function bundle(profile: AstroBirthProfile) {
  const facts = computeChartFactsAt(profile, AT);
  const analysis = analyzeChartFacts(facts);
  const report = buildLocalAstrologyReport(facts, analysis, { topic: profile.timePrecision ? null : null, at: AT });
  const week = startOfNaturalWeekLocal(profile.timezone, AT);
  const selectedTransits = selectActiveTransits(facts, { limit: 8 });
  const payload = buildAstrologyPromptPayload(facts, {
    timePrecision: profile.timePrecision,
    selectedTransits,
    analysis,
    transitsWindow: { startMs: week.startMs, endMs: week.endMs },
  });
  return { facts, analysis, report, payload, selectedTransits };
}

describe('buildAstrologyPromptPayload（高阶事实负载与降级守卫）', () => {
  it('含宫位档：注入元素/模式配比、尊贵四档+白话、命主星与 7/10 宫主飞宫、格局、extraPoints、精确行运', () => {
    const { payload, analysis } = bundle(SAMPLE_PROFILE_ACCURATE);
    expect(payload.dataCompleteness).toBe('with-houses');
    expect(payload.houses).toHaveLength(12);
    expect(payload.angles.map((a) => a.point)).toEqual(['ascendant', 'midheaven']);
    expect(payload.elements).toBeDefined();
    expect(payload.elements?.dominantMismatch).toBe(analysis.dominantMismatch);
    expect(typeof payload.elements?.dominantElementLabel).toBe('string');

    expect(Array.isArray(payload.dignities)).toBe(true);
    expect(payload.dignities).toHaveLength(analysis.dignities.length);
    if (analysis.dignities.length > 0) {
      expect(payload.dignities[0].note.length).toBeGreaterThan(4);
    }

    expect(payload.chartRuler).not.toBeNull();
    const housesInRulers = payload.houseRulers.map((h) => h.house);
    expect(housesInRulers).toContain(7);
    expect(housesInRulers).toContain(10);
    expect(payload.patterns.length).toBe(analysis.patterns.length);

    expect(payload.extraPoints.map((p) => p.id).sort()).toEqual(['chiron', 'northNode', 'southNode'].sort());

    expect(payload.transits.length).toBeLessThanOrEqual(8);
    expect(payload.transits.length).toBeGreaterThan(0);
    for (const t of payload.transits) {
      expect(typeof t.minOrb).toBe('number');
      expect(t.peakAt).toMatch(/^\d{4}-/);
      expect(['applying', 'separating']).toContain(t.phase);
      expect(t.window.length).toBeGreaterThan(4);
    }
    expect(payload.transitsWindowText).toBeTruthy();
    expect(Object.keys(payload.factReferenceKeys)).toEqual(expect.arrayContaining(analysis.patterns.map((p) => p.id)));
  });

  it('无宫位档（unknown / approximate 降级）：无上升天顶宫位、无宫主飞宫、extraPoints 不带落宫、白名单无 house/ruler/angle 键', () => {
    for (const profile of [SAMPLE_PROFILE_UNKNOWN, SAMPLE_PROFILE_APPROXIMATE]) {
      const { payload } = bundle(profile);
      if (payload.dataCompleteness !== 'without-houses') continue;
      expect(payload.houses).toEqual([]);
      expect(payload.angles).toEqual([]);
      expect(payload.chartRuler).toBeNull();
      expect(payload.houseRulers).toEqual([]);
      expect(payload.extraPoints.every((p) => p.house === null)).toBe(true);
      expect(payload.planets.every((p) => p.house === null)).toBe(true);
      const keys = Object.keys(payload.factReferenceKeys);
      expect(keys.some((k) => /^(house|ruler|angle):/.test(k))).toBe(false);
      expect(payload.hiddenFacts.join()).toContain('不可');
    }
  });

  it('相位只带稳定项、按强度降序、不超上限', () => {
    const { payload, facts } = bundle(SAMPLE_PROFILE_ACCURATE);
    const stableCount = facts.aspects.filter((a) => a.stability === 'stable').length;
    expect(payload.aspects.length).toBe(Math.min(stableCount, MAX_PROMPT_ASPECTS));
  });
});

describe('buildAstrologyQaSystemPrompt / buildAstrologyQaUserPrompt（追问提示词与软红线）', () => {
  it('系统提示词包含服务端锁定、allowedRefs 引用约束、三类软红线与断语库禁用词表', () => {
    const system = buildAstrologyQaSystemPrompt();
    expect(system).toContain('服务端');
    expect(system).toContain('allowedRefs');
    expect(system).toContain('开药');
    expect(system).toContain('停药');
    expect(system).toContain('荐股');
    expect(system).toContain('胜诉');
    expect(system).toContain('执业医生');
    expect(system).toContain('持牌');
    expect(system).toContain('执业律师');
    for (const term of ASTROLOGY_FORBIDDEN_TERMS) {
      expect(system).toContain(term);
    }
    // 软红线是「禁止模型做某事」，用「不得/禁止/不作/不给」语境表达（避免反向误读）
    expect(system).toContain('不得');
  });

  it('用户提示词携带问题、高阶负载、报告模块、allowedRefs 与隐藏清单，不含隐藏宫位键', () => {
    const { payload, report } = bundle(SAMPLE_PROFILE_UNKNOWN);
    const allowedRefs = Object.keys(payload.factReferenceKeys);
    const user = buildAstrologyQaUserPrompt({
      question: '我的性格底色是什么？',
      payload,
      modules: report.modules.map((m) => ({ id: m.id, title: m.title, summary: m.summary, action: m.action })),
      allowedRefs,
    });
    expect(user).toContain('我的性格底色是什么？');
    expect(user).toContain('allowedRefs');
    expect(user).toContain('elements');
    expect(user).toContain('extraPoints');
    expect(user).toContain('hiddenFacts');
    expect(user).not.toContain('angle:ascendant:sign');
    expect(user).not.toContain('ruler:ascendant');
  });

  it('factReferenceKeys 覆盖 point / ruler(ascendant 与 7 宫) / pattern / 命主星标签的精确中文释义', async () => {
    const { facts, analysis } = bundle(SAMPLE_PROFILE_ACCURATE);
    const { buildFactReferenceKeys } = await import('@repo/destiny-engine/astrology');
    const { PATTERN_KIND_LABEL } = await import('@repo/destiny-engine/astrology');
    const { PLANET_CN, ZODIAC_CN } = await import('@repo/destiny-engine/astrology');
    const fakePattern = {
      id: 'pattern:stellium:fake-unique-id',
      kind: 'stellium' as const,
      members: ['venus' as const, 'mars' as const],
      sign: 'leo' as const,
    };
    const customAnalysis = { ...analysis, patterns: [...analysis.patterns, fakePattern] };
    const week = startOfNaturalWeekLocal(SAMPLE_PROFILE_ACCURATE.timezone, AT);
    const payload = buildAstrologyPromptPayload(facts, {
      timePrecision: 'accurate',
      selectedTransits: [],
      analysis: customAnalysis,
      transitsWindow: { startMs: week.startMs, endMs: week.endMs },
    });
    const allowed = new Set(buildFactReferenceKeys(facts, { analysis: customAnalysis, transitRefKeys: [] }));
    expect(allowed.has('point:chiron:sign')).toBe(true);
    expect(allowed.has('ruler:ascendant')).toBe(true);
    expect(allowed.has('ruler:7')).toBe(true);
    expect(allowed.has(fakePattern.id)).toBe(true);

    const chiron = facts.extraPoints!.chiron!;
    expect(payload.factReferenceKeys['point:chiron:sign']).toBe(`凯龙落${ZODIAC_CN[chiron.sign!]}`);

    const cr = analysis.chartRuler!;
    expect(cr.house).toBe(1);
    expect(payload.factReferenceKeys['ruler:ascendant']).toBe(
      `命主星（1 宫主）${PLANET_CN[cr.ruler]}${cr.sign ? `落${ZODIAC_CN[cr.sign]}` : ''}${cr.placementHouse ? `在第 ${cr.placementHouse} 宫` : ''}`
    );

    const r7 = analysis.houseRulers.find((h) => h.house === 7)!;
    const expectedR7 = `第 7 宫宫主${PLANET_CN[r7.ruler]}${r7.sign ? `落${ZODIAC_CN[r7.sign]}` : ''}${r7.placementHouse ? `在第 ${r7.placementHouse} 宫` : ''}`;
    expect(payload.factReferenceKeys['ruler:7']).toBe(expectedR7);
    const otherRuler = analysis.houseRulers.find((h) => h.house !== 7)!;
    expect(PLANET_CN[otherRuler.ruler] === PLANET_CN[r7.ruler] && otherRuler.placementHouse === r7.placementHouse && otherRuler.sign === r7.sign).toBe(false);

    const expectedPat = `${PATTERN_KIND_LABEL[fakePattern.kind]}（${fakePattern.members.map((m) => PLANET_CN[m]).join('、')}）`;
    expect(payload.factReferenceKeys[fakePattern.id]).toBe(expectedPat);
  });

  it('buildAstrologyQaUserPrompt 盘面范围按 dataCompleteness 区分「含宫位完整盘」与「无宫位行星盘」', () => {
    const accurate = bundle(SAMPLE_PROFILE_ACCURATE);
    const fullUser = buildAstrologyQaUserPrompt({
      question: '我的事业方向？',
      payload: accurate.payload,
      modules: [],
      allowedRefs: Object.keys(accurate.payload.factReferenceKeys),
    });
    expect(fullUser).toContain('盘面范围：含宫位完整盘 · 普拉西德制');

    const unknown = bundle(SAMPLE_PROFILE_UNKNOWN);
    const noHouseUser = buildAstrologyQaUserPrompt({
      question: '我的性格底色？',
      payload: unknown.payload,
      modules: [],
      allowedRefs: Object.keys(unknown.payload.factReferenceKeys),
    });
    expect(noHouseUser).toContain('盘面范围：无宫位行星盘 · 无宫位');
  });

  it('模块引用键 module:<id> 只在报告真实模块里给出', () => {
    const { payload, report } = bundle(SAMPLE_PROFILE_ACCURATE);
    const user = buildAstrologyQaUserPrompt({
      question: '事业怎么走？',
      payload,
      modules: report.modules.map((m) => ({ id: m.id, title: m.title, summary: m.summary, action: m.action })),
      allowedRefs: Object.keys(payload.factReferenceKeys),
    });
    for (const m of report.modules) {
      expect(user).toContain(`module:${m.id}`);
    }
  });
});

describe('describePattern 元素与模式标签精确分支（headlines 变异真杀）', () => {
  it('大三角水象用「水象」而非默认火象；element 缺省回退火象', () => {
    const base: ChartPattern = { id: 'pattern:grand-trine:water:a-b-c', kind: 'grandTrine', members: ['sun', 'moon'] };
    expect(describePattern({ ...base, element: 'water' }, (b) => PLANET_CN[b])).toContain('形成水象大三角');
    expect(describePattern({ ...base, element: undefined }, (b) => PLANET_CN[b])).toContain('形成火象大三角');
  });

  it('T 三角固定宫用「固定宫」；大十字变动宫用「变动宫」；mode 缺省回退基本宫', () => {
    const t: ChartPattern = { id: 'pattern:t-square:fixed:a-b-c', kind: 'tSquare', members: ['sun', 'moon'] };
    expect(describePattern({ ...t, mode: 'fixed' }, (b) => PLANET_CN[b])).toContain('固定宫T 三角');
    expect(describePattern({ ...t, mode: undefined }, (b) => PLANET_CN[b])).toContain('基本宫T 三角');
    const c: ChartPattern = { id: 'pattern:grand-cross:mutable:a-b-c', kind: 'grandCross', members: ['sun', 'moon'] };
    expect(describePattern({ ...c, mode: 'mutable' }, (b) => PLANET_CN[b])).toContain('变动宫大十字');
    expect(describePattern({ ...c, mode: undefined }, (b) => PLANET_CN[b])).toContain('基本宫大十字');
  });
});
