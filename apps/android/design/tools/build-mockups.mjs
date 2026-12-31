#!/usr/bin/env node
/**
 * 安卓视觉样稿生成器（工单 03 定稿，工单 08 入库到 apps/android/design/）。
 *
 * 输入：apps/android/design/mockups/data/{ziwei,ziwei-report,bazi}.json（真实排盘引擎产出）
 * 输出：apps/android/design/mockups/{index,directions,ziwei,bazi}.html
 *
 * 只读 JSON 吐 HTML，不改任何生产代码。
 *
 * 工单 08 改动（入库 + 可被 import）：
 * - 顶层读数据与写文件都挪进 main()，并加 main guard —— 校验脚本 import 本文件时
 *   不能重写样稿、也不能读数据文件。
 * - 导出 themeVars / STAR_COLORS_NIGHT / BRI_NIGHT，供安卓令牌校验逐项比对色值。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildRest } from './mockup-rest.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const MOCK = resolve(HERE, '../mockups');
const DATA = resolve(MOCK, 'data');

/* 样例数据：main() 里读，函数体在 main() 之后才被调用 */
let ziwei;
let zr;
let bazi;

/** 本盘所有星曜与宫名的字集合（杂曜缩写避撞字用），随数据一起填 */
const starCharSet = new Set();
/** 宫名 → 宫数据 */
const palaceByName = new Map();

function loadData() {
  ziwei = JSON.parse(readFileSync(resolve(DATA, 'ziwei.json'), 'utf8'));
  zr = JSON.parse(readFileSync(resolve(DATA, 'ziwei-report.json'), 'utf8'));
  bazi = JSON.parse(readFileSync(resolve(DATA, 'bazi.json'), 'utf8'));

  starCharSet.clear();
  for (const p of ziwei.palaces) {
    for (const s of [...p.majorStars, ...p.minorStars]) for (const ch of s.name) starCharSet.add(ch);
    for (const ch of p.name) starCharSet.add(ch); // 宫名也算，如「天官」不能缩成「官」（官禄宫）
  }

  palaceByName.clear();
  for (const p of ziwei.palaces) palaceByName.set(p.name, p);
}

/* ═══════════════════════════════════════════════════════════════
 * 1. 设计令牌（DESIGN.md 2.4 + Web 紫微夜幕/白昼主题 ziwei-theme.css）
 * ═══════════════════════════════════════════════════════════════ */
export const STAR_COLORS_NIGHT = {
  紫微: '#c4b5fd', 天府: '#6ee7b7', 武曲: '#93c5fd', 太阳: '#fcd34d', 太阴: '#a5b4fc',
  天机: '#5eead4', 天同: '#86efac', 廉贞: '#fda4af', 贪狼: '#fdba74', 巨门: '#cbd5e1',
  天相: '#7dd3fc', 天梁: '#bef264', 七杀: '#fca5a5', 破军: '#f0abfc',
};
const STAR_COLORS_DAY = {
  紫微: '#7738e4', 天府: '#047051', 武曲: '#2159d3', 太阳: '#9e4908', 太阴: '#4f46e5',
  天机: '#0e6e66', 天同: '#127136', 廉贞: '#be123c', 贪狼: '#af3a0b', 巨门: '#556376',
  天相: '#0369e1', 天梁: '#446d0d', 七杀: '#bf2121', 破军: '#a320b3',
};
export const BRI_NIGHT = { 庙: '#34d399', 旺: '#6ee7b7', 得: '#7dd3fc', 利: '#a5b4fc', 平: '#94a3b8', 不: '#f87171', 陷: '#fb7185', 闲: '#fbbf24' };
const BRI_DAY = { 庙: '#047051', 旺: '#04704f', 得: '#02679b', 利: '#4f46e5', 平: '#556376', 不: '#bf2121', 陷: '#bf193d', 闲: '#945104' };

const STEM_ELEMENT = { 甲: 'wood', 乙: 'wood', 丙: 'fire', 丁: 'fire', 戊: 'earth', 己: 'earth', 庚: 'metal', 辛: 'metal', 壬: 'water', 癸: 'water' };
const ELEM_LABEL = { metal: '金', wood: '木', water: '水', fire: '火', earth: '土' };
const SIHUA = { lu: { label: '禄', full: '化禄' }, quan: { label: '权', full: '化权' }, ke: { label: '科', full: '化科' }, ji: { label: '忌', full: '化忌' } };
const TEN_GOD_DOMAIN = { 比肩: 'self', 劫财: 'self', 食神: 'expr', 伤官: 'expr', 正财: 'wealth', 偏财: 'wealth', 正官: 'order', 七杀: 'order', 正印: 'res', 偏印: 'res' };
const LEVEL_LABEL = { strong: '强', good: '良', steady: '平', caution: '需留意', weak: '弱' };

/* ═══════════════════════════════════════════════════════════════
 * 2. 杂曜缩写方案
 *    规则一：默认取第 2 个字。
 *    规则二：与本盘任一主星/辅星的任一字撞字 → 保留全称（如「台辅」不缩成「辅」，免得和「左辅」混）。
 *    规则三：固定保留全称的天德、咸池、天空、旬空、空亡（撞字或同义不同字）。
 *    主星、辅星一律全称。
 * ═══════════════════════════════════════════════════════════════ */
const KEEP_FULL = new Set(['天德', '咸池', '天空', '旬空', '空亡']);
function abbrAdjective(name) {
  if (name.length <= 1 || KEEP_FULL.has(name)) return name;
  const short = name.slice(1);
  return starCharSet.has(short) ? name : short;
}

/* ═══════════════════════════════════════════════════════════════
 * 3. 传统十二宫位排布
 *    十二地支在盘面上位置固定（寅左下、巳左上、申右上、亥右下，四马位在四角），
 *    命宫排到它自己算出的地支那一格。十二宫自命宫起逆时针排：
 *    命宫→兄弟→夫妻→子女→财帛→疾厄→迁移→仆役→官禄→田宅→福德→父母
 * ═══════════════════════════════════════════════════════════════ */
const BRANCH_CELL = {
  巳: [1, 1], 午: [2, 1], 未: [3, 1], 申: [4, 1],
  辰: [1, 2], 酉: [4, 2],
  卯: [1, 3], 戌: [4, 3],
  寅: [1, 4], 丑: [2, 4], 子: [3, 4], 亥: [4, 4],
};
const RING_ORDER = ['命宫', '兄弟', '夫妻', '子女', '财帛', '疾厄', '迁移', '仆役', '官禄', '田宅', '福德', '父母'];
const ADJ_CAP = 6; // 盘面每格杂曜最多显示 6 颗，其余在点宫抽屉里看全称

const cellOf = (name) => BRANCH_CELL[palaceByName.get(name).earthlyBranch];

function sihuaMarksOf(palace) {
  const names = [...palace.majorStars, ...palace.minorStars];
  return Object.entries(SIHUA)
    .filter(([k]) => names.some((s) => s.name === ziwei.sihua[k]))
    .map(([k, m]) => ({ kind: k, star: ziwei.sihua[k], ...m }));
}

/* ═══════════════════════════════════════════════════════════════
 * 4. HTML 片段
 * ═══════════════════════════════════════════════════════════════ */
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function starChip(star, theme, kind) {
  const colors = theme === 'day' ? STAR_COLORS_DAY : STAR_COLORS_NIGHT;
  const bri = theme === 'day' ? BRI_DAY : BRI_NIGHT;
  const color = colors[star.name] || 'var(--t3)';
  const text = kind === 'adj' ? abbrAdjective(star.name) : star.name;
  const showBri = kind === 'major' && bri[star.brightness]; // 盘面只给主星标庙旺
  return (
    `<span class="st st-${kind}" style="--c:${color}"` +
    (text !== star.name ? ` title="${esc(star.name)}"` : '') +
    `>${esc(text)}` +
    (showBri ? `<i class="bri" style="--bc:${bri[star.brightness]}">${esc(star.brightness)}</i>` : '') +
    `</span>`
  );
}

function palaceCell(palace, theme, { active = false, related = false } = {}) {
  const [col, row] = BRANCH_CELL[palace.earthlyBranch];
  const total = palace.majorStars.length + palace.minorStars.length + palace.adjectiveStars.length;
  const isMing = palace.name === '命宫';
  const majors = palace.majorStars.map((s) => starChip(s, theme, 'major')).join('');
  const minors = palace.minorStars.map((s) => starChip(s, theme, 'minor')).join('');
  const shownAdj = palace.adjectiveStars.slice(0, ADJ_CAP);
  const restAdj = palace.adjectiveStars.length - shownAdj.length;
  const adjs = shownAdj.map((s) => starChip(s, theme, 'adj')).join('') + (restAdj > 0 ? `<span class="st st-more">+${restAdj}</span>` : '');
  const group = { 命宫: 'self', 兄弟: 'family', 夫妻: 'family', 子女: 'family', 财帛: 'career', 疾厄: 'spirit', 迁移: 'spirit', 仆役: 'family', 官禄: 'career', 田宅: 'career', 福德: 'spirit', 父母: 'family' }[palace.name];
  const badges = (palace.isBodyPalace ? '<i class="pg pg-shen" title="身宫">身</i>' : '') + (palace.isOriginalPalace ? '<i class="pg pg-laiyin" title="来因宫">因</i>' : '');

  return `
  <article class="pc${isMing ? ' pc-ming' : ''}${active ? ' pc-active' : ''}${related ? ' pc-related' : ''}${total >= 11 ? ' pc-dense' : ''}" style="grid-column:${col};grid-row:${row}">
    <div class="pc-top">
      <span class="pc-stem" style="--c:var(--el-${STEM_ELEMENT[palace.heavenlyStem] || 'earth'})">${esc(palace.heavenlyStem)}</span>
      <span class="pc-name" style="--dot:var(--dot-${group})">${esc(palace.name)}</span>
      ${badges}
      <span class="pc-age" title="大限起始虚岁">${palace.stageRange[0]}</span>
    </div>
    <div class="pc-body">
      <div class="st-row st-maj">${majors || '<span class="st st-empty">空宫</span>'}</div>
      ${minors ? `<div class="st-row st-min">${minors}</div>` : ''}
      ${adjs ? `<div class="st-row st-adj">${adjs}</div>` : ''}
    </div>
  </article>`;
}

function centerPanel(theme) {
  const chips = Object.keys(SIHUA).map((k) => `<span class="sh-chip shi-${k}"><i>${SIHUA[k].label}</i>${esc(ziwei.sihua[k])}</span>`).join('');
  return `
  <div class="chart-center" style="grid-column:2 / span 2;grid-row:2 / span 2">
    <div class="cc-row"><span class="cc-k">命主</span><span class="cc-v">${esc(ziwei.soul)}</span><span class="cc-k">身主</span><span class="cc-v">${esc(ziwei.body)}</span></div>
    <div class="cc-row"><span class="cc-k">五行局</span><span class="cc-v">${esc(ziwei.fiveElementsClass)}</span><span class="cc-k">命宫</span><span class="cc-v">${esc(ziwei.soulPalaceBranch)}</span></div>
    <div class="cc-div"></div>
    <div class="cc-sh">生年四化</div>
    <div class="cc-sihua">${chips}</div>
  </div>`;
}

/** 某宫的三方（地支三合，隔 4 宫）与对宫（地支相冲，隔 6 宫） */
function tripartiteOf(name) {
  const i = RING_ORDER.indexOf(name);
  return {
    trine: [RING_ORDER[(i + 4) % 12], RING_ORDER[(i + 8) % 12]],
    opposite: RING_ORDER[(i + 6) % 12],
  };
}

/** 三方四正连线：选中宫（或命宫）的三方实线三角；对宫只描金边，不画线（避免压字） */
function trineLines(activePalace = '命宫') {
  const W = 344, GAP = 3, CH = 96;
  const CW = (W - 3 * GAP) / 4;
  const cx = (c) => (c - 1) * (CW + GAP) + CW / 2;
  const cy = (r) => (r - 1) * (CH + GAP) + CH / 2;
  const P = (n) => { const [c, r] = cellOf(n); return [cx(c), cy(r)]; };
  const tp = tripartiteOf(activePalace);
  const m = P(activePalace), a = P(tp.trine[0]), b = P(tp.trine[1]);
  const line = (p, q) => `<line x1="${p[0].toFixed(1)}" y1="${p[1].toFixed(1)}" x2="${q[0].toFixed(1)}" y2="${q[1].toFixed(1)}"/>`;
  return `<svg class="trine-svg" width="${W}" height="${4 * CH + 3 * GAP}" viewBox="0 0 ${W} ${4 * CH + 3 * GAP}">${line(m, a)}${line(a, b)}${line(b, m)}</svg>`;
}

function ziweiHeader(theme) {
  return `
  <header class="appbar">
    <div class="ab-l">
      <h1 class="ab-title">紫微斗数</h1>
      <p class="ab-sub">${esc(bazi.profile.name)} · ${esc(ziwei.solarDate)} ${esc(ziwei.time)}</p>
    </div>
    <div class="ab-r"><span class="ab-chip">${theme === 'day' ? '昼' : '夜'}</span></div>
  </header>
  <div class="meta-strip">
    <span>${esc(ziwei.chineseDate.split(' ')[0])}年</span>
    <span>${esc(ziwei.time)}</span>
    <span>${esc(ziwei.fiveElementsClass)}</span>
    <span>命宫在${esc(ziwei.soulPalaceBranch)}</span>
  </div>`;
}

function ziweiFullChart(theme, { activePalace = null } = {}) {
  const tp = activePalace ? tripartiteOf(activePalace) : null;
  const cells = ziwei.palaces.map((p) => palaceCell(p, theme, {
    active: activePalace === p.name,
    related: tp ? [...tp.trine, tp.opposite].includes(p.name) : false,
  })).join('');
  return `<div class="chart chart-full">${trineLines(activePalace || '命宫')}${cells}${centerPanel(theme)}</div>`;
}

function sihuaBar(theme) {
  const chips = Object.keys(SIHUA).map((k) => {
    const holder = ziwei.palaces.find((p) => [...p.majorStars, ...p.minorStars].some((s) => s.name === ziwei.sihua[k]));
    return `<span class="sh-chip shi-${k}"><i>${SIHUA[k].label}</i>${esc(ziwei.sihua[k])}<em>${esc(holder ? holder.name : '—')}</em></span>`;
  }).join('');
  return `<div class="sihua-bar"><span class="sihua-k">生年四化</span>${chips}</div>`;
}

function ziweiMainChart(theme) {
  const big = ['命宫', '财帛', '官禄', '迁移'].map((name) => {
    const p = palaceByName.get(name);
    const total = p.majorStars.length + p.minorStars.length + p.adjectiveStars.length;
    const majors = p.majorStars.map((s) => starChip(s, theme, 'major')).join('');
    const minors = p.minorStars.map((s) => starChip(s, theme, 'minor')).join('');
    const adjs = p.adjectiveStars.map((s) => starChip(s, theme, 'adj')).join('');
    return `
      <article class="big-palace${name === '命宫' ? ' pc-ming' : ''}">
        <div class="bp-top">
          <span class="pc-stem" style="--c:var(--el-${STEM_ELEMENT[p.heavenlyStem] || 'earth'})">${esc(p.heavenlyStem)}</span>
          <span class="bp-name">${esc(name)}</span>
          <span class="bp-branch">${esc(p.earthlyBranch)}</span>
          ${p.isBodyPalace ? '<i class="pg pg-shen">身</i>' : ''}
          ${p.isOriginalPalace ? '<i class="pg pg-laiyin">因</i>' : ''}
          <span class="bp-age">大限 ${p.stageRange[0]}-${p.stageRange[1]}</span>
        </div>
        <div class="st-row st-maj">${majors || '<span class="st st-empty">空宫</span>'}</div>
        ${minors ? `<div class="st-row st-min">${minors}</div>` : ''}
        ${adjs ? `<div class="st-row st-adj">${adjs}</div>` : ''}
        <div class="bp-foot">十二长生「${esc(p.changsheng12)}」· 共 ${total} 星</div>
      </article>`;
  }).join('');

  const MAIN_PALACES = ['命宫', '财帛', '官禄', '迁移'];
  const strip = RING_ORDER.filter((n) => !MAIN_PALACES.includes(n)).map((name) => {
    const p = palaceByName.get(name);
    const marks = sihuaMarksOf(p);
    const majors = p.majorStars.map((s) => s.name).join(' ') || '空宫';
    const minors = p.minorStars.map((s) => s.name).join(' ');
    return `
      <div class="strip-palace">
        <div class="sp-top"><span class="sp-name">${esc(name)}</span><span class="sp-branch">${esc(p.earthlyBranch)}</span></div>
        <div class="sp-stars">${esc(majors)}</div>
        <div class="sp-minor">${esc(minors || '无辅星')}</div>
        <div class="sp-foot">
          <span class="sp-age">${p.stageRange[0]}岁起</span>
          ${marks.map((m) => `<span class="sh-chip shi-${m.kind} sp-sh"><i>${SIHUA[m.kind].label}</i></span>`).join('')}
        </div>
      </div>`;
  }).join('');

  return `
  <div class="chart chart-main">
    ${sihuaBar(theme)}
    <div class="big-grid">${big}</div>
    <div class="strip-head"><span>其余八宫</span><span class="strip-hint">右滑看全部</span></div>
    <div class="strip">${strip}</div>
  </div>`;
}

function palaceSheet(palaceName) {
  const p = palaceByName.get(palaceName);
  const marks = sihuaMarksOf(p);
  const pa = zr.palaceAnalysis.find((x) => x.label === palaceName);
  const group = (list, label) => list.length
    ? `<div class="sheet-group"><span class="sheet-gk">${label}</span><span class="sheet-gv">${list.map((s) => `<span class="st st-${label === '主星' ? 'major' : label === '辅星' ? 'minor' : 'adj'}">${esc(s.name)}</span>`).join('')}</span></div>`
    : '';
  return `
  <div class="scrim"></div>
  <div class="sheet">
    <div class="sheet-grab"></div>
    <div class="sheet-head">
      <span class="sheet-name">${esc(p.name)}宫</span>
      <span class="sheet-branch">${esc(p.heavenlyStem)}${esc(p.earthlyBranch)}</span>
      <span class="sheet-meta">十二长生「${esc(p.changsheng12)}」· 大限 ${p.stageRange[0]}-${p.stageRange[1]} 岁</span>
    </div>
    ${group(p.majorStars, '主星')}
    ${group(p.minorStars, '辅星')}
    ${group(p.adjectiveStars, '杂曜')}
    ${marks.length ? `<div class="sheet-group"><span class="sheet-gk">四化</span><span class="sheet-gv">${marks.map((m) => `<span class="sh-chip shi-${m.kind}"><i>${SIHUA[m.kind].label}</i>${esc(m.star)}</span>`).join('')}</span></div>` : ''}
    ${pa ? `<p class="sheet-text">${esc(pa.summary)}</p>` : ''}
  </div>`;
}

function ziweiBody() {
  const person = zr.overviewModules.personality;
  const patterns = (zr.patterns || []).slice(0, 2);
  return `
  <section class="card">
    <h2 class="card-title">${esc(person.title)}</h2>
    <p class="card-text">${esc(person.summary)}</p>
    <div class="chip-row">
      ${(person.advantages || []).map((a) => `<span class="tag tag-good">${esc(a)}</span>`).join('')}
      ${(person.suggestions || []).map((a) => `<span class="tag">${esc(a)}</span>`).join('')}
    </div>
  </section>
  ${patterns.map((p) => `
  <section class="card">
    <h2 class="card-title">格局 · ${esc(p.name)}<span class="card-note">${esc(p.source)}</span></h2>
    <p class="card-text">${esc(p.condition)}</p>
    <p class="card-text card-text-dim">${esc(p.breakHint || '')}</p>
  </section>`).join('')}`;
}

/* ── 八字 ── */
function baziPillars(theme) {
  const pillars = bazi.baziBasis.pillars;
  return `
  <section class="card card-pillars">
    <div class="pillars">
      ${pillars.map((p) => `
      <div class="pillar${p.label === '日柱' ? ' is-day' : ''}">
        <div class="pl-label">${esc(p.label)}</div>
        <div class="pl-god">${p.label === '日柱' ? '日主' : esc(p.stemTenGod)}</div>
        <div class="pl-stem" style="--c:var(--el-${p.stemElement})">${esc(p.stem)}</div>
        <div class="pl-branch" style="--c:var(--el-${p.branchElement})">${esc(p.branch)}</div>
        <div class="pl-hidden">
          ${p.hiddenStems.map((h) => `<span class="hd hd-${h.type}" style="--c:var(--el-${h.element})">${esc(h.stem)}</span>`).join('')}
        </div>
        <div class="pl-sound">${esc(p.sound)}</div>
      </div>`).join('')}
    </div>
  </section>`;
}

function barRows(rows, { scale, unit = '%' }) {
  return `<div class="bars">${rows.map((r) => `
      <div class="bar-row">
        <span class="bar-k" style="--c:${r.color}">${esc(r.label)}</span>
        <span class="bar-track">
          <span class="bar-fill" style="--c:${r.color};width:${Math.round((r.value / scale) * 100)}%"></span>
          <span class="bar-ref" style="left:${Math.round((20 / scale) * 100)}%"></span>
        </span>
        <span class="bar-v">${r.value}${unit}</span>
      </div>`).join('')}</div>`;
}

function baziElements() {
  const els = bazi.elements;
  const scale = Math.max(25, ...els.map((e) => e.value));
  return `
  <section class="card">
    <h2 class="card-title">五行分布<span class="card-note">虚线 = 五行均分 20%</span></h2>
    ${barRows(els.map((e) => ({ label: e.label, value: e.value, color: `var(--el-${e.key})` })), { scale })}
    <p class="card-text card-text-dim">${esc(bazi.balanceInsight.title)}：${esc(bazi.balanceInsight.tooltip)}</p>
  </section>`;
}

function baziTenGods() {
  const gods = bazi.tenGods.filter((t) => t.value > 0);
  const scale = Math.max(25, ...gods.map((t) => t.value));
  return `
  <section class="card">
    <h2 class="card-title">十神分布<span class="card-note">占全盘十神比重</span></h2>
    ${barRows(gods.map((t) => ({ label: t.label, value: t.value, color: `var(--god-${TEN_GOD_DOMAIN[t.label] || 'self'})` })), { scale })}
    <div class="chip-row chip-row-labeled">
      <span class="chip-k">格局</span>
      ${bazi.patternHighlights.map((p) => `<span class="tag tag-pattern">${esc(p.label)}</span>`).join('')}
    </div>
  </section>`;
}

function baziFortune() {
  const df = bazi.baziBasis.decadeFortunes;
  return `
  <section class="card">
    <h2 class="card-title">大运<span class="card-note">虚岁 · 右滑看全部</span></h2>
    <div class="df-strip">
      ${df.map((d) => `
      <div class="df-item${d.active ? ' is-active' : ''}">
        <div class="df-age">${d.startAge}-${d.endAge}</div>
        <div class="df-gz">${esc(d.name)}</div>
        <div class="df-year">${d.startYear}</div>
      </div>`).join('')}
    </div>
    <p class="card-text card-text-dim">${esc(bazi.baziBasis.childLimit.forward ? '顺行' : '逆行')}排，起运 ${bazi.baziBasis.childLimit.startAge} 岁</p>
  </section>`;
}

function baziBody() {
  return `
  <section class="card card-tone">
    <h2 class="card-title">${esc(bazi.coreTone.tag)}</h2>
    <p class="tone-headline">${esc(bazi.coreTone.headline)}</p>
    <p class="card-text">${esc(bazi.coreTone.description)}</p>
  </section>
  <section class="card">
    <h2 class="card-title">五维档位</h2>
    <div class="dims">
      ${bazi.lifeDimensions.map((d) => `
      <div class="dim-row">
        <span class="dim-k">${esc(d.label)}</span>
        <span class="dim-lv lv-${d.level}">${esc(LEVEL_LABEL[d.level] || d.level)}</span>
        <span class="dim-s">${esc(d.summary)}</span>
      </div>`).join('')}
    </div>
  </section>`;
}

/* ═══════════════════════════════════════════════════════════════
 * 5. 主题
 * ═══════════════════════════════════════════════════════════════ */
export function themeVars(theme) {
  if (theme === 'day') {
    return `
  --bg:#f7f3ea; --bg2:#efe8da; --bg3:#fbf8f2;
  --panel:rgba(255,255,255,.82); --panel-line:rgba(120,95,27,.26);
  --palace:rgba(255,255,255,.95); --palace-line:rgba(15,23,42,.14);
  --center:rgba(255,255,255,.98); --center-line:rgba(120,95,27,.34);
  --t1:#1e293b; --t2:#475569; --t3:#64748b;
  --gold:#a07d2e; --gold-text:#8a6a1f; --violet:#6d28d9;
  --dot-self:#a07d2e; --dot-family:#e11d48; --dot-career:#0284c7; --dot-spirit:#059669;
  --line:rgba(15,23,42,.11); --shadow:0 6px 18px -8px rgba(15,23,42,.18);
  --surface-1:rgba(100,116,139,.09); --surface-2:rgba(100,116,139,.15);
  --el-metal:#b45309; --el-wood:#047857; --el-water:#1d4ed8; --el-fire:#be123c; --el-earth:#57534e;
  --god-self:#64748b; --god-expr:#8a6a1f; --god-wealth:#047857; --god-order:#1d4ed8; --god-res:#6d28d9;
  --lu:#047051; --quan:#8a6a1f; --ke:#0369a1; --ji:#be123c; --lv-good:#0e6e66;
  --lu-bg:#d9f5e8; --quan-bg:#fdf0d0; --ke-bg:#d8eefb; --ji-bg:#fce1e6; --good-bg:#d5f3ef;
  --lu-ink:#047051; --quan-ink:#6b5315; --ke-ink:#0369a1; --ji-ink:#be123c; --good-ink:#0e6e66;
  --trine:rgba(160,125,46,.36);`;
  }
  return `
  --bg:#07080d; --bg2:#0c0e16; --bg3:#10131c;
  --panel:rgba(12,17,40,.86); --panel-line:rgba(231,200,115,.18);
  --palace:rgba(18,24,48,.92); --palace-line:rgba(255,255,255,.10);
  --center:rgba(13,19,48,.97); --center-line:rgba(231,200,115,.26);
  --t1:#ede7da; --t2:#c9c4d8; --t3:#8b87a0;
  --gold:#e7c873; --gold-text:#e7c873; --violet:#a78bfa;
  --dot-self:#e7c873; --dot-family:#fda4af; --dot-career:#7dd3fc; --dot-spirit:#6ee7b7;
  --line:rgba(255,255,255,.10); --shadow:0 10px 28px -12px rgba(0,0,0,.85);
  --surface-1:rgba(166,174,210,.09); --surface-2:rgba(166,174,210,.16);
  --el-metal:#f5b85c; --el-wood:#34d399; --el-water:#7dd3fc; --el-fire:#fb7185; --el-earth:#a8988c;
  --god-self:#a6aed2; --god-expr:#e7c873; --god-wealth:#34d399; --god-order:#7dd3fc; --god-res:#a78bfa;
  --lu:#6ee7b7; --quan:#e7c873; --ke:#7dd3fc; --ji:#fda4af; --lv-good:#5eead4;
  --lu-bg:#6ee7b7; --quan-bg:#e7c873; --ke-bg:#7dd3fc; --ji-bg:#fda4af; --good-bg:#5eead4;
  --lu-ink:#04241a; --quan-ink:#2b1d00; --ke-ink:#04202e; --ji-ink:#2d0508; --good-ink:#04241a;
  --trine:rgba(231,200,115,.26);`;
}

function baseCss() {
  return `
.t-night{${themeVars('night')}}
.t-day{${themeVars('day')}}
*{box-sizing:border-box;margin:0;padding:0}
html{ -webkit-text-size-adjust:100% }
body{ font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif; }
.phone{ width:360px; height:760px; border-radius:34px; position:relative; overflow:hidden;
  background:var(--bg); border:1px solid var(--line); box-shadow:var(--shadow); color:var(--t1); }
.screen{ position:absolute; inset:0; display:flex; flex-direction:column; overflow:hidden; }
.scroll{ flex:1; overflow-y:auto; scrollbar-width:none; }
.scroll::-webkit-scrollbar{ display:none }

/* 顶栏 */
.appbar{ display:flex; align-items:center; justify-content:space-between; padding:14px 16px 10px; }
.ab-title{ font-size:19px; font-weight:700; letter-spacing:-.01em; }
.ab-sub{ font-size:11px; color:var(--t3); margin-top:3px; }
.ab-chip{ font-size:11px; padding:4px 10px; border-radius:999px; border:1px solid var(--panel-line); color:var(--gold-text); background:var(--panel); }
.meta-strip{ display:flex; gap:6px; padding:0 16px 10px; flex-wrap:wrap; }
.meta-strip span{ font-size:10px; padding:3px 8px; border-radius:999px; background:var(--panel); border:1px solid var(--line); color:var(--t2); }

/* 卡片 */
.card{ margin:10px 12px; padding:14px; border-radius:20px; background:var(--panel); border:1px solid var(--panel-line); }
.card-title{ font-size:15px; font-weight:700; display:flex; align-items:baseline; gap:8px; }
.card-note{ font-size:10px; font-weight:400; color:var(--t3); margin-left:auto; }
.card-text{ font-size:12.5px; line-height:1.7; color:var(--t2); margin-top:8px; }
.card-text-dim{ color:var(--t3); }
.tone-headline{ font-size:17px; font-weight:700; color:var(--gold-text); margin-top:8px; line-height:1.5; }
.chip-row{ display:flex; flex-wrap:wrap; gap:6px; margin-top:10px; align-items:center; }
.chip-k{ font-size:10px; color:var(--t3); margin-right:2px; }
.tag{ font-size:11px; padding:4px 9px; border-radius:999px; border:1px solid var(--line); color:var(--t2); background:var(--surface-1); }
.tag-good{ color:var(--lu); border-color:color-mix(in srgb,var(--lu) 42%,transparent); }
.tag-pattern{ border-style:dashed; color:var(--t2); }

/* 四化与档位 chip：夜幕=实心底+深字；白昼=亮底+描边+深字（对比度达标） */
.sh-chip{ display:inline-flex; align-items:center; gap:3px; font-family:"Songti SC","Noto Serif SC",serif;
  font-size:10.5px; color:var(--t2); border:1px solid var(--line); border-radius:6px; padding:2px 5px; }
.sh-chip i{ font-style:normal; font-size:9px; line-height:1; padding:2px 3px; border-radius:3px; }
.sh-chip em{ font-style:normal; font-size:9px; color:var(--t3); }
.shi-lu i{ background:var(--lu-bg); color:var(--lu-ink); border:1px solid color-mix(in srgb,var(--lu) 55%,transparent); }
.shi-quan i{ background:var(--quan-bg); color:var(--quan-ink); border:1px solid color-mix(in srgb,var(--quan) 55%,transparent); }
.shi-ke i{ background:var(--ke-bg); color:var(--ke-ink); border:1px solid color-mix(in srgb,var(--ke) 55%,transparent); }
.shi-ji i{ background:var(--ji-bg); color:var(--ji-ink); border:1px solid color-mix(in srgb,var(--ji) 55%,transparent); }

/* ── 紫微盘面 ── */
.chart{ position:relative; margin:0 8px; }
.chart-full{ display:grid; grid-template-columns:repeat(4,1fr); grid-template-rows:repeat(4,96px); gap:3px; }
.trine-svg{ position:absolute; inset:0; pointer-events:none; z-index:3; }
.trine-svg line{ stroke:var(--trine); stroke-width:1; }
.pc{ position:relative; z-index:1; border-radius:10px; background:var(--palace); border:1px solid var(--palace-line);
  padding:4px 5px; overflow:hidden; display:flex; flex-direction:column; }
.pc-ming{ border-color:color-mix(in srgb,var(--gold) 58%,transparent); box-shadow:0 0 0 1px color-mix(in srgb,var(--gold) 24%,transparent), 0 0 14px color-mix(in srgb,var(--gold) 16%,transparent); }
.pc-related{ border-color:color-mix(in srgb,var(--gold) 45%,transparent); }
.pc-active{ border-color:var(--violet); box-shadow:0 0 0 1px color-mix(in srgb,var(--violet) 42%,transparent), 0 0 16px color-mix(in srgb,var(--violet) 26%,transparent); z-index:2; }
.pc-top{ display:flex; align-items:center; gap:3px; white-space:nowrap; }
.pc-stem{ font-size:10px; font-weight:700; color:var(--c); }
.pc-name{ font-family:"Songti SC","Noto Serif SC",serif; font-size:11.5px; font-weight:700; color:var(--t1); position:relative; padding-left:6px; }
.pc-ming .pc-name{ color:var(--gold-text); }
.pc-name::before{ content:''; position:absolute; left:0; top:50%; transform:translateY(-50%); width:4px; height:4px; border-radius:999px; background:var(--dot); }
.pc-age{ margin-left:auto; font-size:9px; color:var(--t3); font-variant-numeric:tabular-nums; }
.pg{ font-style:normal; font-size:8px; line-height:1; padding:2px 2px; border-radius:3px; flex:0 0 auto; }
.pg-shen{ color:var(--gold-text); border:1px solid color-mix(in srgb,var(--gold) 45%,transparent); }
.pg-laiyin{ color:var(--violet); border:1px solid color-mix(in srgb,var(--violet) 45%,transparent); }
.pc-body{ margin-top:3px; display:flex; flex-direction:column; gap:2px; overflow:hidden; }
.st-row{ display:flex; flex-wrap:wrap; align-items:baseline; gap:1px 4px; line-height:1.25; }
.st{ font-family:"Songti SC","Noto Serif SC",serif; font-size:10.5px; color:var(--c,var(--t1)); white-space:nowrap; }
.st-major{ font-size:11px; font-weight:700; }
.st-minor{ font-size:10px; }
.st-adj{ font-size:10px; color:var(--t3); font-family:-apple-system,"PingFang SC",sans-serif; }
.st-empty{ color:var(--t3); font-size:10px; font-weight:400; }
.st-more{ font-size:9.5px; color:var(--t3); font-family:-apple-system,"PingFang SC",sans-serif; }
.bri{ font-style:normal; font-size:9px; color:var(--bc); margin-left:1px; }

/* 中心盘仪 */
.chart-center{ z-index:4; margin:3px; border-radius:10px; background:var(--center); border:1px solid var(--center-line);
  padding:8px 9px; display:flex; flex-direction:column; gap:5px; justify-content:center; }
.cc-row{ display:flex; align-items:center; gap:5px; }
.cc-k{ font-size:10px; color:var(--t3); }
.cc-v{ font-family:"Songti SC","Noto Serif SC",serif; font-size:12px; font-weight:700; color:var(--gold-text); margin-right:8px; }
.cc-div{ height:1px; background:var(--panel-line); margin:2px 0; }
.cc-sh{ font-size:10px; color:var(--t3); }
.cc-sihua{ display:grid; grid-template-columns:1fr 1fr; gap:4px; }

/* 方向二：主盘 */
.sihua-bar{ display:flex; align-items:center; gap:5px; padding:0 4px 6px; flex-wrap:wrap; }
.sihua-k{ font-size:10px; color:var(--t3); }
.big-grid{ display:grid; grid-template-columns:1fr 1fr; gap:6px; padding:0 0 4px; }
.big-palace{ border-radius:14px; background:var(--palace); border:1px solid var(--palace-line); padding:9px 10px; min-height:104px; display:flex; flex-direction:column; }
.bp-top{ display:flex; align-items:center; gap:5px; margin-bottom:6px; }
.bp-name{ font-family:"Songti SC","Noto Serif SC",serif; font-size:14px; font-weight:700; color:var(--gold-text); }
.bp-branch{ font-family:"Songti SC","Noto Serif SC",serif; font-size:13px; color:var(--t2); }
.bp-age{ margin-left:auto; font-size:10px; color:var(--t3); }
.big-palace .st{ font-size:12px; } .big-palace .st-major{ font-size:13px; } .big-palace .st-minor{ font-size:11px; } .big-palace .st-adj{ font-size:10.5px; }
.bp-foot{ margin-top:auto; padding-top:7px; font-size:10px; color:var(--t3); }
.strip-head{ display:flex; align-items:baseline; gap:8px; padding:10px 14px 6px; font-size:11px; color:var(--t2); }
.strip-hint{ margin-left:auto; font-size:10px; color:var(--t3); }
.strip{ display:flex; gap:6px; overflow-x:auto; padding:0 12px 4px; scrollbar-width:none; }
.strip::-webkit-scrollbar{ display:none }
.strip-palace{ flex:0 0 96px; border-radius:12px; background:var(--palace); border:1px solid var(--palace-line); padding:8px; }
.sp-top{ display:flex; align-items:baseline; gap:4px; }
.sp-name{ font-family:"Songti SC","Noto Serif SC",serif; font-size:12px; font-weight:700; }
.sp-branch{ font-size:10px; color:var(--t3); }
.sp-stars{ font-family:"Songti SC","Noto Serif SC",serif; font-size:10.5px; color:var(--gold-text); margin-top:4px; line-height:1.35; }
.sp-minor{ font-size:10px; color:var(--t2); margin-top:2px; line-height:1.35; }
.sp-foot{ display:flex; align-items:center; gap:4px; margin-top:5px; }
.sp-age{ font-size:9.5px; color:var(--t3); margin-right:auto; }
.sp-sh{ padding:1px 3px; }
.sp-sh i{ font-size:8.5px; padding:1px 2px; }

/* 详情抽屉 */
.scrim{ position:absolute; inset:0; z-index:5; background:rgba(4,6,14,.58); }
.sheet{ position:absolute; left:0; right:0; bottom:0; z-index:6; background:var(--bg2);
  border-top:1px solid var(--panel-line); border-radius:20px 20px 0 0; padding:8px 16px 18px; box-shadow:0 -12px 30px -12px rgba(0,0,0,.7); }
.sheet-grab{ width:36px; height:4px; border-radius:999px; background:var(--surface-2); margin:0 auto 10px; }
.sheet-head{ display:flex; align-items:baseline; gap:8px; }
.sheet-name{ font-family:"Songti SC","Noto Serif SC",serif; font-size:16px; font-weight:700; color:var(--gold-text); }
.sheet-branch{ font-family:"Songti SC","Noto Serif SC",serif; font-size:13px; color:var(--t2); }
.sheet-meta{ margin-left:auto; font-size:10px; color:var(--t3); }
.sheet-group{ display:flex; gap:8px; margin-top:9px; align-items:flex-start; }
.sheet-gk{ flex:0 0 30px; font-size:10.5px; color:var(--t3); padding-top:2px; }
.sheet-gv{ display:flex; flex-wrap:wrap; gap:4px 7px; }
.sheet-gv .st{ font-size:12px; }
.sheet-text{ font-size:12px; line-height:1.7; color:var(--t2); margin-top:11px; padding-top:11px; border-top:1px solid var(--line); }

/* ── 八字 ── */
.card-pillars{ padding:12px 10px; }
.pillars{ display:grid; grid-template-columns:repeat(4,1fr); }
.pillar{ text-align:center; padding:6px 2px; border-radius:12px; }
.pillar.is-day{ background:color-mix(in srgb,var(--gold) 10%,transparent); border:1px solid color-mix(in srgb,var(--gold) 35%,transparent); }
.pl-label{ font-size:10.5px; color:var(--t3); }
.pl-god{ font-size:11px; color:var(--t2); margin:2px 0 1px; }
.pl-stem{ font-family:"Songti SC","Noto Serif SC",serif; font-size:30px; font-weight:700; color:var(--c); line-height:1.15; }
.pl-branch{ font-family:"Songti SC","Noto Serif SC",serif; font-size:26px; font-weight:700; color:var(--c); line-height:1.2; }
.pl-hidden{ margin-top:4px; display:flex; justify-content:center; gap:3px; font-family:"Songti SC","Noto Serif SC",serif; font-size:10.5px; }
.hd{ color:var(--c); } .hd-main{ font-weight:700; } .hd-middle{ opacity:.72; } .hd-residual{ opacity:.5; }
.pl-sound{ font-size:9.5px; color:var(--t3); margin-top:3px; }
.bars{ margin-top:10px; display:flex; flex-direction:column; gap:7px; }
.bar-row{ display:flex; align-items:center; gap:8px; }
.bar-k{ flex:0 0 30px; font-family:"Songti SC","Noto Serif SC",serif; font-size:12.5px; font-weight:700; color:var(--c); white-space:nowrap; }
.bar-track{ flex:1; height:7px; border-radius:999px; background:var(--surface-2); position:relative; }
.bar-fill{ display:block; height:100%; border-radius:999px; background:var(--c); }
.bar-ref{ position:absolute; top:-2px; bottom:-2px; width:1px; background:var(--t3); opacity:.7; }
.bar-v{ flex:0 0 32px; text-align:right; font-size:11px; color:var(--t2); font-variant-numeric:tabular-nums; }
.df-strip{ display:flex; gap:6px; overflow-x:auto; margin-top:10px; scrollbar-width:none; }
.df-strip::-webkit-scrollbar{ display:none }
.df-item{ flex:0 0 52px; border-radius:12px; background:var(--palace); border:1px solid var(--palace-line); padding:7px 2px; text-align:center; }
.df-item.is-active{ border-color:color-mix(in srgb,var(--gold) 55%,transparent); background:color-mix(in srgb,var(--gold) 8%,var(--palace)); }
.df-age{ font-size:9.5px; color:var(--t3); font-variant-numeric:tabular-nums; }
.df-gz{ font-family:"Songti SC","Noto Serif SC",serif; font-size:15px; font-weight:700; margin:2px 0; }
.df-year{ font-size:9.5px; color:var(--t3); font-variant-numeric:tabular-nums; }
.dims{ margin-top:10px; display:flex; flex-direction:column; gap:9px; }
.dim-row{ display:flex; align-items:baseline; gap:8px; }
.dim-k{ flex:0 0 58px; font-size:12px; font-weight:600; white-space:nowrap; }
.dim-lv{ flex:0 0 auto; min-width:40px; text-align:center; font-size:10px; padding:2px 7px; border-radius:999px; border:1px solid; }
.lv-strong{ color:var(--lu-ink); background:var(--lu-bg); border-color:color-mix(in srgb,var(--lu) 55%,transparent); }
.lv-good{ color:var(--good-ink); background:var(--good-bg); border-color:color-mix(in srgb,var(--lv-good) 55%,transparent); }
.lv-steady{ color:var(--ke-ink); background:var(--ke-bg); border-color:color-mix(in srgb,var(--ke) 55%,transparent); }
.lv-caution{ color:var(--quan-ink); background:var(--quan-bg); border-color:color-mix(in srgb,var(--quan) 55%,transparent); }
.lv-weak{ color:var(--ji-ink); background:var(--ji-bg); border-color:color-mix(in srgb,var(--ji) 55%,transparent); }
.dim-s{ flex:1; font-size:11px; color:var(--t3); line-height:1.5; }
.home-ind{ position:absolute; bottom:6px; left:50%; transform:translateX(-50%); width:104px; height:4px; border-radius:999px; background:var(--surface-2); }
`;
}

/* ═══════════════════════════════════════════════════════════════
 * 6. 页面装配
 * ═══════════════════════════════════════════════════════════════ */
function phoneFrame(theme, inner, label) {
  return `<div class="phone t-${theme}" role="img" aria-label="${esc(label)}"><div class="screen">${inner}</div><div class="home-ind"></div></div>`;
}

function ziweiPage(theme, layout, { sheet = null } = {}) {
  const chart = layout === 'full' ? ziweiFullChart(theme, { activePalace: sheet }) : ziweiMainChart(theme);
  return phoneFrame(theme, `
    ${ziweiHeader(theme)}
    <div class="scroll">${chart}${ziweiBody()}</div>
    ${sheet ? palaceSheet(sheet) : ''}`, '紫微斗数页');
}

function baziPage(theme, { scrolled = false } = {}) {
  return phoneFrame(theme, `
    <header class="appbar">
      <div class="ab-l">
        <h1 class="ab-title">八字命盘</h1>
        <p class="ab-sub">${esc(bazi.profile.name)} · ${esc(bazi.profile.birthText)} · ${esc(bazi.profile.genderLabel)}</p>
      </div>
      <div class="ab-r"><span class="ab-chip">${theme === 'day' ? '昼' : '夜'}</span></div>
    </header>
    <div class="scroll">
      <div${scrolled ? ' style="margin-top:-420px"' : ''}>
      ${baziPillars(theme)}
      ${baziElements()}
      ${baziTenGods()}
      ${baziFortune()}
      ${baziBody()}
      </div>
    </div>`, '八字命盘页');
}

const DIRECTIONS = [
  {
    key: 'A', theme: 'night', layout: 'full',
    title: '方向一 · 全盘一屏',
    sub: '整张命盘按传统十二地支位一次铺满，点宫看详情',
    up: ['十二宫 + 中央盘仪 + 三方四正连线，一屏看全盘结构', '盘面按传统地支定位（寅左下、巳左上、申右上、亥右下），和纸质命书、主流排盘软件对得上', '点任一宫从底部拉出详情，杂曜全称一次看全'],
    down: ['每格只有约 84dp 宽，副星要缩到 10px，扫读要费点劲', '一屏只能装下盘面，解读要往下滚', '命宫落在自己地支格，这张盘在左列上段，不在拇指区'],
  },
  {
    key: 'B', theme: 'night', layout: 'main',
    title: '方向二 · 主盘优先',
    sub: '把命宫、财帛、官禄、迁移四宫放大，其余八宫横滑补看',
    up: ['最重要的四宫放到最大格，星曜、庙旺、四化都写得下', '手机阅读舒服，一眼看到自己最相关的四个宫', '横滑条按十二宫环序排，带辅星和四化'],
    down: ['看不到整张盘面的方阵结构，专业感弱一点', '其余八宫要横滑才看得到', '四宫里有两宫（命宫、迁移）星少，卡片会空一半'],
  },
  {
    key: 'C', theme: 'day', layout: 'main',
    title: '方向三 · 主盘优先（白昼）',
    sub: '和方向二同一套排布，换成白天能看清的宣纸配色',
    up: ['白天、户外、给长辈看都清楚', '五行色在浅底上分得更开（金和土不易混）', '深浅两套配色以后可以跟系统切换'],
    down: ['少一点「夜空」的仪式感', '金色在白底要压深才够清晰，鎏金描边的效果打折', '四化徽章在白底要改成「亮底+描边」，不能沿用夜幕的实心徽章'],
  },
];

function directionsHtml() {
  const cards = DIRECTIONS.map((d) => `
  <section class="dir">
    <header class="dir-head"><h2>${esc(d.title)}</h2><p class="dir-sub">${esc(d.sub)}</p></header>
    <div class="dir-frames">
      <div class="dir-col"><span class="dir-label">紫微盘（默认）</span>${ziweiPage(d.theme, d.layout)}</div>
      <div class="dir-col"><span class="dir-label">紫微盘（点开疾厄宫）</span>${ziweiPage(d.theme, d.layout, { sheet: '疾厄' })}</div>
      <div class="dir-col"><span class="dir-label">八字盘（三套方向共用）</span>${baziPage(d.theme)}</div>
    </div>
    <div class="dir-notes">
      <div class="note-up"><span class="note-h">多了什么</span><ul>${d.up.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>
      <div class="note-down"><span class="note-h">少了什么</span><ul>${d.down.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>
    </div>
  </section>`).join('');

  return `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>安卓视觉方向对比 · 紫微盘与八字盘</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Noto+Serif+SC:wght@400;600;700&display=swap" rel="stylesheet">
<style>${baseCss()}
body{ background:#101218; color:#e6e8ef; padding:28px 24px 60px; }
.page-head{ max-width:1360px; margin:0 auto 26px; }
.page-head h1{ font-size:26px; font-weight:700; }
.page-head p{ margin-top:10px; font-size:14px; line-height:1.8; color:#a7adbe; max-width:960px; }
.page-head .picked{ margin-top:12px; padding:12px 14px; border-radius:14px; border:1px solid rgba(231,200,115,.35); background:rgba(231,200,115,.08); color:#f0e2b8; }
.page-head .picked a{ color:#e7c873; }
.page-head .fact{ margin-top:14px; padding:12px 14px; border-radius:14px; border:1px solid #2a3040; background:#161a24; font-size:12.5px; color:#a7adbe; line-height:1.8; }
.dir{ max-width:1360px; margin:0 auto 34px; padding:22px; border-radius:22px; background:#171b25; border:1px solid #262c3a; }
.dir-head h2{ font-size:20px; font-weight:700; }
.dir-sub{ margin-top:6px; font-size:13px; color:#9aa1b4; }
.dir-frames{ display:flex; gap:22px; margin-top:18px; }
.dir-col{ display:flex; flex-direction:column; gap:8px; }
.dir-label{ font-size:12px; color:#7d8598; }
.dir-notes{ display:grid; grid-template-columns:1fr 1fr; gap:14px; margin-top:18px; }
.note-up,.note-down{ padding:12px 14px; border-radius:14px; font-size:12.5px; line-height:1.75; }
.note-up{ background:rgba(52,211,153,.08); border:1px solid rgba(52,211,153,.25); color:#cfe9dd; }
.note-down{ background:rgba(251,113,133,.07); border:1px solid rgba(251,113,133,.22); color:#e4cdd3; }
.note-h{ font-weight:700; display:block; margin-bottom:6px; }
ul{ padding-left:18px; }
</style></head>
<body>
<div class="page-head">
  <h1>安卓命理排盘应用 · 视觉方向对比</h1>
  <p class="picked">已选定：<b>方向一 · 全盘一屏 + 深空鎏金</b>。定稿两页见 <a href="ziwei.html">ziwei.html</a> 与 <a href="bazi.html">bazi.html</a>，令牌表见 <a href="design-tokens.md">design-tokens.md</a>。本页留作挑选记录。</p>
  <p>三套方向用的是<b>同一份真实排盘数据</b>（不是占位文字），可以直接比。手机宽度统一 360dp，正好是一台主流安卓机的实际宽度。</p>
  <div class="fact">
    样例人物：陈默，1993 年 10 月 13 日巳时 9:20 出生，北京。<br>
    紫微盘：单宫星曜最密的一盘——疾厄宫 13 颗星（主星 1 + 辅星 3 + 杂耀 9），是手机窄屏最难排布的情况。<br>
    八字盘：癸酉 壬戌 丁卯 乙巳，五行金 16 / 木 22 / 水 20 / 火 23 / 土 17，五行齐全分布均衡。<br>
    数据来自仓库现有排盘引擎（iztro + @repo/shared），样稿里的每一句话、每一个星曜都是真排出来的。<br>
    本轮只定紫微页的排布：<b>八字页三套方向共用同一版</b>，只随深浅配色变。
  </div>
</div>
${cards}
</body></html>`;
}

function standaloneHtml(title, body) {
  return `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Noto+Serif+SC:wght@400;600;700&display=swap" rel="stylesheet">
<style>${baseCss()}
body{ background:#101218; color:#e6e8ef; padding:26px 20px 60px; display:flex; flex-direction:column; align-items:center; gap:22px; }
.page-note{ max-width:860px; font-size:13px; line-height:1.85; color:#a7adbe; }
.page-note b{ color:#e6e8ef; }
.page-note h2{ color:#e6e8ef; font-size:16px; margin:16px 0 6px; }
.page-note ul{ padding-left:20px; }
.dual{ display:flex; gap:22px; }
.triple{ display:flex; gap:20px; }
</style></head>
<body>${body}</body></html>`;
}

function indexHtml() {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>安卓命理排盘应用 · 视觉样稿</title>
<style>
body{ background:#101218; color:#e6e8ef; font-family:-apple-system,"PingFang SC",sans-serif; padding:40px 24px; }
main{ max-width:760px; margin:0 auto; }
h1{ font-size:26px; }
p{ font-size:14px; line-height:1.85; color:#a7adbe; }
a{ display:block; margin-top:14px; padding:14px 16px; border-radius:14px; background:#171b25; border:1px solid #262c3a; color:#e6e8ef; text-decoration:none; font-size:15px; }
a span{ display:block; margin-top:4px; font-size:12px; color:#8b93a6; }
</style></head><body><main>
<h1>安卓命理排盘应用 · 视觉样稿</h1>
<p>工单 03、05 的产出，五页为同一套第二版风格。样例人物均为虚构，盘面数据全部由仓库现有排盘引擎真实排出。</p>
<a href="directions.html">方向对比（三套）<span>每套含紫微默认态、点宫放大态、八字盘</span></a>
<a href="ziwei.html">紫微盘完整样稿<span>全盘、点宫详情、解读与格局</span></a>
<a href="bazi.html">八字盘完整样稿<span>四柱与藏干、五行、十神、大运、定调与五维</span></a>
<a href="qimen.html">奇门盘样稿<span>九宫盘、点宫详情、分析与图例</span></a>
<a href="astrology.html">星盘样稿<span>平面星盘、星体避让、清单与解读</span></a>
<a href="compatibility.html">合盘样稿<span>两人对照、四种关系视角、六维档位</span></a>
<a href="design-tokens.md">设计令牌表<span>色值、字号、间距、字体、动效意图</span></a>
</main></body></html>`;
}

/* ═══════════════════════════════════════════════════════════════
 * 7. 输出
 * ═══════════════════════════════════════════════════════════════ */
function main() {
  loadData();
  const out = {
    'directions.html': directionsHtml(),
    'index.html': indexHtml(),
    ...buildRest({
      esc, phoneFrame, standaloneHtml,
      core: { abbrAdjective, BRANCH_CELL, tripartiteOf, ADJ_CAP, STAR_COLORS_NIGHT, BRI_NIGHT, STEM_ELEMENT, SIHUA, TEN_GOD_DOMAIN, LEVEL_LABEL },
    }),
  };

  for (const [name, html] of Object.entries(out)) {
    writeFileSync(resolve(MOCK, name), html, 'utf8');
    console.log('写出', name, html.length, '字符');
  }
}

/* 直接运行时才重出样稿；被 import 时只提供令牌与函数 */
const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main();
}
