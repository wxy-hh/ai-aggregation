/**
 * qa-events.ts —— 星座寰宇 · 星语问答协议与回答契约（04 工单，客户端/服务端共用）
 *
 * 生产端：apps/web/src/app/api/destiny/astrology/copilot/route.ts
 * 消费端：apps/web/src/lib/astrology/qa-request.ts（问答链路唯一异步接缝）
 *
 * 事件顺序：
 *   正常回答：text-delta…（正文增量）→ answer（完整回答 + 白名单收敛后的引用）
 *   敏感拦截：answer（kind='blocked'，安全话术与自我观察方向）——不经过 LLM，也不计费
 *   失败：error（此后不再有其它事件，流随即关闭）
 *
 * 引用铁律（与报告解读同口径）：引用键只认事实层白名单（buildFactReferenceKeys）与报告里
 * 确实存在的生活模块；模型编造的键一律丢弃，绝不落进界面——引用片可点，编造引用会指向
 * 不存在的事实。
 */

import type { AspectType, AstrologyChartFacts, PlanetBody } from '@repo/destiny-engine/astrology';
import type { ModuleId } from '@repo/destiny-engine/astrology';
import { CLASSICAL_RULER } from '@repo/destiny-engine/astrology';
import type { ChartPattern } from '@repo/destiny-engine/astrology';
import { ASPECT_CN, PLANET_CN, ZODIAC_CN } from '@repo/destiny-engine/astrology';

/**
 * 单次提问的额度预算（tokens，用于把账号可用额度折算成「还能问几次」）。
 *
 * 这两部分是一次提问在服务端预留口径下的占用：
 * - 提问提示词输入：系统提示词 + 事实层负载 + 生活模块 + 问题（满配含宫位盘实测约 4.8k tokens，
 *   降级档负载更小，此处按满配取值）；
 * - 回答输出上限：路由按 ASTROLOGY_QA_MAX_OUTPUT_TOKENS（2048）预留，即使实际回答更短也先占满。
 * 折算口径偏保守：宁可少报一次，也不承诺问不出来的额度（额度终究由服务端在提问时裁决）。
 */
export const ASTROLOGY_QA_QUESTION_UNITS = 7_000;

/** 单次回答最多展示的引用片数（多引用会稀释焦点，也与模块依据片同量级） */
export const MAX_QA_CITATIONS = 3;

/** 引用片：模块名称或事实标签；可携带点击定位目标 */
export interface QaCitation {
  /** 展示标签：模块标题（如「先稳后亮的表达者」）或事实标签（如「月亮 · 白羊座」） */
  label: string;
  /** 模块引用：点击可定位到对应生活模块 */
  moduleId?: ModuleId;
  /** 事实引用：点击可定位到星盘轮星体（宫位等无定位目标的引用为 null） */
  body?: PlanetBody | null;
  /** 事实引用键（白名单内；模块引用无此字段） */
  refKey?: string;
  /** 通用定位键（angle/point/ruler/pattern 等引用片优先据此平滑定位对应卡或锚点） */
  ref?: string;
}

/** 回答档位：普通回答 / 敏感话题安全话术（界面用琥珀色气泡区分，措辞同样不绝对化） */
export type QaAnswerKind = 'answer' | 'blocked';

export interface AstrologyQaAnswer {
  kind: QaAnswerKind;
  /** 多段文本以 \n 分隔（界面逐段渲染） */
  text: string;
  citations: QaCitation[];
}

/** 问答流事件全集（顺序见文件头） */
export type AstrologyQaEvent =
  /** 回答正文增量（边流边渲染；敏感拦截不会出现增量帧） */
  | { type: 'text-delta'; text: string }
  /** 回答收口：完整正文 + 白名单收敛后的引用（流上唯一的结论帧） */
  | { type: 'answer'; answer: AstrologyQaAnswer }
  /** 服务端失败（message 为可直接展示的中文说明），此后流关闭 */
  | { type: 'error'; error: string };

/** 模块引用键（提示词里给模型的写法：module:who） */
export function moduleRefKey(id: ModuleId): string {
  return `module:${id}`;
}

/** 引用白名单解析上下文（服务端按事实层白名单与报告模块组装） */
export interface QaCitationContext {
  facts: AstrologyChartFacts;
  /** 允许被引用的事实键（buildFactReferenceKeys 口径） */
  allowedRefs: Set<string>;
  /** 报告里存在的生活模块（id + 模型给出的标题） */
  modules: Array<{ id: ModuleId; title: string }>;
  /** 命盘分析格局列表（用于 pattern:<id> 引用标签） */
  patterns?: ChartPattern[];
}

/** pattern.id 使用连字符 slug（pattern:grand-trine:…），此处键与真实 id 分段对齐 */
const PATTERN_SLUG_CN: Record<string, string> = {
  'grand-cross': '大十字格局',
  't-square': 'T 三角格局',
  'grand-trine': '大三角格局',
  stellium: '群星汇聚',
};

const EXTRA_POINT_CN: Record<string, string> = {
  chiron: '凯龙',
  northNode: '北交点',
  southNode: '南交点',
};

/** 事实引用键 → 引用片（键不在白名单内或无法定位时返回 null） */
function factCitation(ref: string, ctx: QaCitationContext): QaCitation | null {
  if (!ctx.allowedRefs.has(ref)) return null;
  const parts = ref.split(':');
  if (parts[0] === 'planet') {
    const body = parts[1] as PlanetBody;
    if (!(body in PLANET_CN)) return null;
    const placement = ctx.facts.planets.find((p) => p.body === body);
    const base = PLANET_CN[body] ?? body;
    if (parts[2] === 'retrograde') return { label: `${base} 逆行`, body, refKey: ref, ref };
    if (!placement?.sign) return null;
    return { label: `${base} · ${ZODIAC_CN[placement.sign]}`, body, refKey: ref, ref };
  }
  if (parts[0] === 'aspect') {
    const [, source, type, target] = parts;
    return {
      label: `${PLANET_CN[source as PlanetBody] ?? source} ${ASPECT_CN[type as AspectType] ?? type} ${PLANET_CN[target as PlanetBody] ?? target}`,
      body: source as PlanetBody,
      refKey: ref,
      ref,
    };
  }
  if (parts[0] === 'transit') {
    const [, transiting, type, natalTarget] = parts;
    return {
      label: `行运${PLANET_CN[transiting as PlanetBody] ?? transiting} ${ASPECT_CN[type as AspectType] ?? type} 本命${PLANET_CN[natalTarget as PlanetBody] ?? natalTarget}`,
      body: natalTarget as PlanetBody,
      refKey: ref,
      ref,
    };
  }
  if (parts[0] === 'house') {
    const house = ctx.facts.houses.find((h) => h.number === Number(parts[1]));
    if (!house) return null;
    return { label: `第 ${house.number} 宫 · ${ZODIAC_CN[house.sign]}`, body: null, refKey: ref, ref };
  }
  if (parts[0] === 'angle') {
    const isAsc = parts[1] === 'ascendant';
    if (!isAsc && parts[1] !== 'midheaven') return null;
    const angle = isAsc ? ctx.facts.angles.ascendant : ctx.facts.angles.midheaven;
    if (!angle.sign) return null;
    const base = isAsc ? '上升' : '天顶';
    return { label: `${base} · ${ZODIAC_CN[angle.sign]}`, body: null, refKey: ref, ref };
  }
  if (parts[0] === 'point') {
    const label = EXTRA_POINT_CN[parts[1]];
    const pt = factsPointOf(ctx.facts, parts[1]);
    if (!label || !pt?.sign) return null;
    return { label: `${label} · ${ZODIAC_CN[pt.sign]}`, body: null, refKey: ref, ref };
  }
  if (parts[0] === 'ruler') {
    const tag = parts[1];
    const houseNum = tag === 'ascendant' ? 1 : tag === '7' ? 7 : tag === '10' ? 10 : null;
    if (houseNum === null) return null;
    const house = ctx.facts.houses.find((h) => h.number === houseNum);
    if (!house || house.stability !== 'stable') return null;
    const ruler = CLASSICAL_RULER[house.sign];
    const placement = ctx.facts.planets.find((p) => p.body === ruler);
    if (!placement?.sign) return null;
    const prefix = houseNum === 1 ? '命主星' : `${houseNum} 宫主`;
    return { label: `${prefix} ${PLANET_CN[ruler]}`, body: ruler, refKey: ref, ref };
  }
  if (parts[0] === 'pattern') {
    const label = PATTERN_SLUG_CN[parts[1]];
    if (!label) return null;
    return { label, body: null, refKey: ref, ref };
  }
  return null;
}

function factsPointOf(facts: AstrologyChartFacts, id: string) {
  if (!facts.extraPoints) return undefined;
  if (id === 'chiron' || id === 'northNode' || id === 'southNode') return facts.extraPoints[id];
  return undefined;
}

/** 单条引用键 → 引用片：module:<id> 或事实键；非法键返回 null（由调用方丢弃） */
export function buildQaCitation(ref: string, ctx: QaCitationContext): QaCitation | null {
  if (ref.startsWith('module:')) {
    const id = ref.slice('module:'.length) as ModuleId;
    const module = ctx.modules.find((m) => m.id === id);
    return module ? { label: module.title, moduleId: module.id } : null;
  }
  return factCitation(ref, ctx);
}

/**
 * 引用键列表 → 引用片（白名单收敛）：编造的键、报告中不存在的模块、重复引用一律丢弃，
 * 并收敛到 MAX_QA_CITATIONS 条。
 */
export function buildQaCitations(refs: string[], ctx: QaCitationContext): QaCitation[] {
  const out: QaCitation[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    if (seen.has(ref)) continue;
    const citation = buildQaCitation(ref, ctx);
    if (!citation) continue;
    seen.add(ref);
    out.push(citation);
    if (out.length >= MAX_QA_CITATIONS) break;
  }
  return out;
}
