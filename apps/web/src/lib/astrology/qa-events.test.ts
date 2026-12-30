/**
 * qa-events.test.ts —— 星语问答引用片解析（ADR-0095 第 17 条 / spec D8）
 *
 * 白名单收敛与新增键前缀（angle:* / point:* / ruler:* / pattern:*）支持，
 * point/ruler/angle 不强转为 PlanetBody（body 为 null，用 ref 定位）。
 */

import { describe, expect, it } from 'vitest';
import {
  computeChartFacts,
} from '@repo/destiny-engine/astrology/engine';
import { analyzeChartFacts } from '@repo/destiny-engine/astrology';
import { buildFactReferenceKeys } from '@repo/destiny-engine/astrology';
import { SAMPLE_PROFILE_ACCURATE } from './sample-chart';
import { buildQaCitation, buildQaCitations, type QaCitationContext } from './qa-events';

const facts = computeChartFacts(SAMPLE_PROFILE_ACCURATE);
const analysis = analyzeChartFacts(facts);
const allowedRefs = new Set(
  buildFactReferenceKeys(facts, { analysis, transitRefKeys: [] })
);

function ctx(refs: string[] = [...allowedRefs]): QaCitationContext {
  return {
    facts,
    allowedRefs: new Set(refs),
    modules: [{ id: 'love', title: '在关系里说清楚' }],
  };
}

describe('buildQaCitation（引用键 → 引用片）', () => {
  it('angle:ascendant / angle:midheaven（含 :sign）标签区分上升/天顶，body 为 null 且带 ref', () => {
    for (const key of ['angle:ascendant:sign', 'angle:midheaven:sign']) {
      const c = buildQaCitation(key, ctx());
      expect(c, key).not.toBeNull();
      expect(c!.label).toMatch(key.includes('ascendant') ? /上升/ : /天顶/);
      expect(c!.body).toBeNull();
      expect(c!.ref).toBe(key);
    }
  });

  it('point:*（凯龙/北交）标签含中文点名字、body 为 null，绝不强转 PlanetBody', () => {
    const chiron = buildQaCitation('point:chiron:sign', ctx());
    expect(chiron).not.toBeNull();
    expect(chiron!.label).toContain('凯龙');
    expect(chiron!.body).toBeNull();
    expect(chiron!.ref).toBe('point:chiron:sign');

    const node = buildQaCitation('point:northNode:sign', ctx());
    expect(node).not.toBeNull();
    expect(node!.label).toContain('北交');
    expect(node!.body).toBeNull();
  });

  it('ruler:*（ascendant/7/10）标签为命主星/7 宫主/10 宫主，body 取宫主星行星', () => {
    const c = buildQaCitation('ruler:7', ctx());
    expect(c).not.toBeNull();
    expect(c!.label).toContain('7 宫主');
    expect(c!.ref).toBe('ruler:7');

    expect(buildQaCitation('ruler:ascendant', ctx())!.label).toMatch(/命主星|上升/);
    expect(buildQaCitation('ruler:10', ctx())!.label).toContain('10 宫主');
  });

  it('pattern:*（analysis.patterns 的 id）标签为格局中文名，body 为 null', () => {
    const pattern = analysis.patterns[0];
    expect(pattern).toBeDefined();
    const c = buildQaCitation(pattern.id, ctx());
    expect(c).not.toBeNull();
    expect(c!.label.length).toBeGreaterThan(0);
    expect(c!.label).not.toBe(pattern.id);
    expect(c!.ref).toBe(pattern.id);
    // pattern.id 规范使用连字符（pattern:grand-trine:… / pattern:t-square:… / pattern:grand-cross:… / pattern:stellium:…）
    for (const slug of ['grand-trine', 't-square', 'grand-cross', 'stellium']) {
      const key = `pattern:${slug}:fire:sun-mars-jupiter`;
      const hit = buildQaCitation(key, ctx([key]));
      expect(hit, slug).not.toBeNull();
      expect(hit!.label.length).toBeGreaterThan(0);
    }
  });

  it('白名单外键、无白名单 pattern、未知 module 一律丢弃；模块引用保留 moduleId 与 ref', () => {
    expect(buildQaCitation('point:chiron:sign', ctx(['planet:sun:sign']))).toBeNull();
    expect(buildQaCitation('planet:fake:sign', ctx())).toBeNull();
    expect(buildQaCitation('module:career', ctx())).toBeNull();
    const mod = buildQaCitation('module:love', ctx());
    expect(mod).toMatchObject({ moduleId: 'love', label: '在关系里说清楚' });
  });

  it('buildQaCitations 去重、剔除编造键并封顶 3 条', () => {
    const out = buildQaCitations(
      ['angle:midheaven:sign', 'angle:midheaven:sign', 'point:chiron:sign', 'ruler:7', 'planet:sun:sign'],
      ctx()
    );
    expect(out).toHaveLength(3);
    expect(out[0].ref).toBe('angle:midheaven:sign');
  });
});

describe('buildQaCitation 补充边界：逆行后缀与未知星点/无落座星点', () => {
  it('planet:<body>:retrograde 标签以「 逆行」结尾而非落座；非逆行键不含「逆行」', () => {
    const ref = 'planet:mars:retrograde';
    const c = buildQaCitation(ref, ctx([ref]));
    expect(c).not.toBeNull();
    expect(c!.label).toBe('火星 逆行');
    expect(c!.label).not.toContain('白羊座');
    const signC = buildQaCitation('planet:mars:sign', ctx(['planet:mars:sign']));
    expect(signC!.label).not.toContain('逆行');
  });

  it('point 分支：未知点 id 返回 null，已知点但 sign 为 null 也返回 null，有 sign 时返回「中文名 · 星座」', () => {
    const unknownPt = buildQaCitation('point:unknownBody:sign', ctx(['point:unknownBody:sign']));
    expect(unknownPt).toBeNull();

    const noSignFacts = {
      ...facts,
      extraPoints: { ...facts.extraPoints!, chiron: { ...facts.extraPoints!.chiron, sign: null } },
    };
    const noSignCtx: QaCitationContext = { facts: noSignFacts, allowedRefs: new Set(['point:chiron:sign']), modules: [] };
    expect(buildQaCitation('point:chiron:sign', noSignCtx)).toBeNull();

    // 反例：正常凯龙有 sign 时返回非空
    const okCtx: QaCitationContext = { facts, allowedRefs: new Set(['point:chiron:sign']), modules: [] };
    expect(buildQaCitation('point:chiron:sign', okCtx)).not.toBeNull();
  });
});
