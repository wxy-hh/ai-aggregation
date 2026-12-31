/**
 * 五页样稿的第二版风格层：紫微、八字、奇门、星座、合盘（由 build-mockups.mjs 引入）。
 *
 * 工单 08 入库到 apps/android/design/tools/：目录深度比 .scratch/android-app/tools/ 多一层，
 * 仓库根路径要相应多退一级（仍指向仓库根，占星字形从 apps/web 读）。
 *
 * 数据来自样例数据 JSON（dump-mockup-data.ts 产出）；样式复用 03 的 themeVars / baseCss / 手机外框，
 * 本文件只补三页独有的样式（restCss）。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = resolve(HERE, '../mockups/data');
const REPO = resolve(HERE, '../../../..');
const readJson = (name) => JSON.parse(readFileSync(resolve(DATA, name), 'utf8'));

const SERIF = '"Songti SC","Noto Serif SC",serif';

/* ═══════════════ 占星字形：直接读 Web 的自绘路径，避免两处漂移 ═══════════════ */
function loadGlyphs() {
  const src = readFileSync(resolve(REPO, 'apps/web/src/app/destiny/_components/astrology/astrology-glyphs.tsx'), 'utf8');
  const out = {};
  for (const m of src.matchAll(/export const (\w+)Glyph = createGlyph\(([\s\S]*?)\);\n/g)) {
    // 参数是纯数组字面量（路径串与圆点坐标）
    const [paths, dots = []] = new Function(`return [${m[2]}]`)();
    out[m[1].toLowerCase()] = { paths, dots };
  }
  if (Object.keys(out).length !== 22) throw new Error(`占星字形应为 22 个，实际 ${Object.keys(out).length}`);
  return out;
}

const PLANET_CN = { sun: '太阳', moon: '月亮', mercury: '水星', venus: '金星', mars: '火星', jupiter: '木星', saturn: '土星', uranus: '天王星', neptune: '海王星', pluto: '冥王星' };
const SIGNS = ['aries', 'taurus', 'gemini', 'cancer', 'leo', 'virgo', 'libra', 'scorpio', 'sagittarius', 'capricorn', 'aquarius', 'pisces'];
const SIGN_CN = { aries: '白羊', taurus: '金牛', gemini: '双子', cancer: '巨蟹', leo: '狮子', virgo: '处女', libra: '天秤', scorpio: '天蝎', sagittarius: '射手', capricorn: '摩羯', aquarius: '水瓶', pisces: '双鱼' };
const ASPECT_CN = { conjunction: '合相', sextile: '六合', square: '刑相', trine: '拱相', opposition: '对冲' };
/** 十星体主色（DESIGN.md 2.4 表） */
export const PLANET_COLOR = { sun: '#F5D491', moon: '#C9E4F5', mercury: '#C4B5FD', venus: '#F6C3D8', mars: '#F6A89D', jupiter: '#F3D9A8', saturn: '#D8CEB0', uranus: '#9BD8D3', neptune: '#AEC6F6', pluto: '#CDB4E8' };
/** 黄道四元素扇区底色：火 / 土 / 风 / 水 */
const WEDGE = ['#fb7185', '#34d399', '#7dd3fc', '#60a5fa'];

const STEM_EL = { 甲: 'wood', 乙: 'wood', 丙: 'fire', 丁: 'fire', 戊: 'earth', 己: 'earth', 庚: 'metal', 辛: 'metal', 壬: 'water', 癸: 'water' };
const BRANCH_EL = { 子: 'water', 丑: 'earth', 寅: 'wood', 卯: 'wood', 辰: 'earth', 巳: 'fire', 午: 'fire', 未: 'earth', 申: 'metal', 酉: 'metal', 戌: 'earth', 亥: 'water' };

export function buildRest({ esc, phoneFrame, standaloneHtml, core }) {
  const qimen = readJson('qimen.json');
  const astro = readJson('astrology.json');
  const compat = readJson('compatibility.json');
  const GLYPH = loadGlyphs();

  const glyph = (name, size, color, extra = '', weight = 2.1) => {
    const g = GLYPH[name];
    return `<svg ${extra} width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="${weight}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${g.paths.map((d) => `<path d="${d}"/>`).join('')}${g.dots.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${color}" stroke="none"/>`).join('')}</svg>`;
  };

  const appbar = (title, sub, action = '改资料') => `
    <header class="appbar">
      <div class="ab-l"><h1 class="ab-title">${esc(title)}</h1><p class="ab-sub">${esc(sub)}</p></div>
      <button type="button" class="ab-act">${esc(action)}</button>
    </header>`;
  const strip = (items) => `<div class="meta-strip">${items.map((i) => `<span>${esc(i)}</span>`).join('<i></i>')}</div>`;
  /** anchor 非空时，页面加载后自动滚到 data-a 同名的区块 */
  const scroll = (inner, anchor = '') => `<div class="scroll"${anchor ? ` data-anchor="${anchor}"` : ''}>${inner}</div>`;
  const frame = (label, inner) => `<div class="col"><span class="col-label">${esc(label)}</span>${phoneFrame('night', inner, label)}</div>`;

  /* ═══════════════════════ 奇门 ═══════════════════════ */
  const q = qimen.result;
  const base = q.baseResult;
  const meta = base.chartMeta;
  const JU_METHOD = { chaibu: '拆补法', zhirun: '置闰法', maoshan: '茅山法' };
  /** 洛书九宫：巽离坤 / 震中兑 / 艮坎乾 */
  const PALACE_ORDER = ['巽四宫', '离九宫', '坤二宫', '震三宫', '中五宫', '兑七宫', '艮八宫', '坎一宫', '乾六宫'];
  const cellByName = new Map(base.board.map((c) => [c.palace, c]));
  const doorTone = (door) => (/[开休生]/.test(door) ? 'good' : /[惊死伤]/.test(door) ? 'bad' : 'mid');
  const markers = (c) => [
    c.isValueSymbol && ['值符', 'gold'], c.isValueDoor && ['值使', 'gold'], c.isVoid && ['○空', 'rose'],
    c.isHorse && ['马', 'violet'], c.isPunishment && ['刑', 'dim'], c.isGrave && ['墓', 'dim'],
    c.isDoorPressure && ['迫', 'dim'], c.jiGanStem && [`寄${c.jiGanStem}`, 'dim'],
  ].filter(Boolean);
  const stanceLv = { favorable: 'strong', neutral: 'steady', unfavorable: 'caution' }[q.stance.level] || 'steady';

  /** 八卦符：三爻自上而下，1 = 阳爻。宫与卦一一对应，是结构信息不是花纹 */
  const TRIGRAM = { 乾: '111', 兑: '011', 离: '101', 震: '001', 巽: '110', 坎: '010', 艮: '100', 坤: '000' };
  const trigram = (palace, w = 12) => `<svg class="tri" width="${w}" height="${(w * 10) / 12}" viewBox="0 0 12 10">${[...TRIGRAM[palace[0]]].map((y, i) => (y === '1' ? `<rect x="0" y="${i * 4}" width="12" height="1.6"/>` : `<rect x="0" y="${i * 4}" width="5" height="1.6"/><rect x="7" y="${i * 4}" width="5" height="1.6"/>`)).join('')}</svg>`;
  const CN_NUM = '一二三四五六七八九';
  const juText = `${meta.dun}${CN_NUM[parseInt(meta.ju, 10) - 1]}局`;
  /** 解读文字里的宫名做成可点样式（Web 结果页同样支持点宫名定位） */
  const linkPalace = (text) => esc(text).replace(/[乾兑离震巽坎艮坤][一二三四六七八九]宫/g, '<b class="plink">$&</b>');

  function qimenCell(name, { selected }) {
    const c = cellByName.get(name);
    if (name === '中五宫') {
      return `
      <div class="qc qc-center">
        <svg class="qc-dial" viewBox="0 0 110 126" aria-hidden="true"><circle cx="55" cy="63" r="52"/><circle cx="55" cy="63" r="46" stroke-dasharray="1 5"/></svg>
        <div class="qc-ju">${esc(juText)}</div>
        <div class="qc-kv">旬首 <b>${esc(meta.xunshou)}</b></div>
        <div class="qc-kv">时空 <b>${esc(base.timeKongWang)}</b></div>
        <div class="qc-kv">日空 <b>${esc(base.dayKongWang)}</b></div>
        <div class="qc-qin">${esc(c.star)} ${esc(c.heavenStem)}/${esc(c.earthStem)}</div>
      </div>`;
    }
    const cls = [c.isValueSymbol || c.isValueDoor ? 'is-value' : '', c.isVoid ? 'is-void' : '', selected ? 'is-sel' : ''].join(' ');
    return `
    <div class="qc ${cls}">
      <div class="qc-top"><span class="qc-god">${esc(c.god)}</span><span class="qc-name">${esc(c.palace[0])} · ${esc(c.direction.replace('正', ''))}</span></div>
      <div class="qc-body">
        <span class="qc-star">${esc(c.star)}</span><span class="qc-hs">${esc(c.heavenStem)}</span>
        <span class="qc-door d-${doorTone(c.door)}">${esc(c.door)}</span><span class="qc-es">${esc(c.earthStem)}</span>
      </div>
      <div class="qc-marks">${markers(c).map(([t, k]) => `<i class="mk mk-${k}">${esc(t)}</i>`).join('')}</div>
    </div>`;
  }

  const qimenBoard = (selected) => `<div class="instrument" data-a="board"><div class="qboard">${PALACE_ORDER.map((n) => qimenCell(n, { selected: n === selected })).join('')}</div></div>`;

  const qimenHead = () => `
    ${appbar('奇门遁甲', `事业发展 · ${qimen.input.datetime} 北京`, '改时间')}
    ${strip([`${meta.dun}${meta.ju}`, JU_METHOD[base.juMethod], `值符${meta.valueSymbol}`, `值使${meta.valueDoor}`])}`;

  function qimenMain(selected) {
    const paragraphs = q.strategyOverview.overallAssessment;
    return `
    <div class="stance">
      <span class="seal seal-${stanceLv}">${esc(q.stance.label)}</span>
      <span class="stance-text">${linkPalace(q.stance.reasons[0])}</span>
    </div>
    ${qimenBoard(selected)}
    <p class="board-hint">右上天盘干 · 右下地盘干 · 点任一宫看详情</p>

    <section class="card">
      <h2 class="card-title">盘局基本信息</h2>
      <dl class="kv">
        <dt>真太阳时</dt><dd>${esc(meta.trueSolarTime)}</dd>
        <dt>局</dt><dd>${esc(base.chartTitle)}</dd>
        <dt>日干 / 时干</dt><dd>日干 ${esc(meta.riGan)}（自身）· 时干 ${esc(meta.shiGan)}（所问之事）</dd>
        <dt>值符 / 值使</dt><dd>${esc(meta.valueSymbol)} · ${esc(meta.valueDoor)}</dd>
        <dt>时空 / 日空</dt><dd>${esc(base.timeKongWang)} · ${esc(base.dayKongWang)}</dd>
        <dt>马星</dt><dd>${esc(meta.horsePosition)}</dd>
      </dl>
      <p class="card-text card-text-dim">${esc(meta.timeCorrectionSummary)}</p>
    </section>

    <section class="card" data-a="analysis">
      <h2 class="card-title">本局态势：${esc(q.stance.label)}</h2>
      <ul class="dots">${q.stance.reasons.map((r) => `<li>${linkPalace(r)}</li>`).join('')}</ul>
      <details class="more"><summary>完整评估</summary>${paragraphs.split(/(?<=。)(?=整体|日干|「)/).map((t) => `<p class="card-text">${linkPalace(t)}</p>`).join('')}</details>
    </section>
    <section class="card">
      <h2 class="card-title">风险提醒</h2>
      <ul class="dots dots-warn">${q.strategyOverview.riskAlerts.map((r) => `<li>${linkPalace(r)}</li>`).join('')}</ul>
    </section>
    <section class="card">
      <h2 class="card-title">行动建议</h2>
      <ol class="nums">${q.strategyOverview.actionSuggestions.map((r) => `<li>${esc(r)}</li>`).join('')}</ol>
    </section>
    <section class="card">
      <h2 class="card-title">应期窗口</h2>
      <ol class="tl">${q.timingWindows.map((w) => {
        const [label, ...when] = w.period.split('：');
        const time = when.join('：');
        return `<li><span class="tl-zhi">${time.match(/[子丑寅卯辰巳午未申酉戌亥]/)[0]}</span><div><div class="tl-when">${esc(time)}</div><div class="tl-k">${esc(label)}</div><p>${linkPalace(w.guidance)}</p></div></li>`;
      }).join('')}</ol>
    </section>
    <section class="card">
      <h2 class="card-title">整局归纳</h2>
      <details class="more"><summary>查看归纳</summary><p class="card-text">${linkPalace(q.chartSummary)}</p></details>
    </section>
    <section class="card" data-a="legend">
      <h2 class="card-title">图例</h2>
      <div class="legend">
        <span class="lg-k">八门</span><span><i class="d-good">开 休 生</i> 吉　<i class="d-bad">惊 死 伤</i> 凶　<i class="d-mid">杜 景</i> 中</span>
        <span class="lg-k">天干</span><span>右上是天盘干（会动），右下是地盘干（固定）</span>
        <span class="lg-k">宫格</span><span>金边金底 = 值符 / 值使落宫　红底 = 旬空　紫边 = 当前选中</span>
        <span class="lg-k">标记</span><span><i class="mk mk-gold">值符</i> <i class="mk mk-gold">值使</i> <i class="mk mk-rose">○空</i> <i class="mk mk-violet">马</i> <i class="mk mk-dim">刑</i> <i class="mk mk-dim">墓</i> <i class="mk mk-dim">迫</i> <i class="mk mk-dim">寄</i></span>
      </div>
      <p class="card-text card-text-dim">${esc(base.disclaimer)}</p>
    </section>`;
  }

  function qimenSheet(name) {
    const c = cellByName.get(name);
    const p = c.tenStemPattern;
    const typeLv = { 吉: 'strong', 凶: 'caution', 平: 'steady' }[p?.type] || 'steady';
    return `
    <div class="scrim"></div>
    <div class="sheet">
      <div class="sheet-grab"></div>
      <div class="sheet-head">${trigram(c.palace, 18)}<span class="sheet-name">${esc(c.palace)}</span><span class="sheet-branch">${esc(c.direction)}</span><span class="sheet-meta">五行属${esc(c.wuxing)}</span></div>
      <div class="big">
        <div class="big-stems"><div><b class="hs">${esc(c.heavenStem)}</b><span>天盘</span></div><div><b class="es">${esc(c.earthStem)}</b><span>地盘</span></div></div>
        <dl class="kv">
          <dt>八门</dt><dd><i class="d-${doorTone(c.door)}">${esc(c.door)}</i></dd>
          <dt>九星</dt><dd>${esc(c.star)}</dd>
          <dt>八神</dt><dd>${esc(c.god)}（地盘 ${esc(c.earthGod)}）</dd>
          <dt>暗干</dt><dd>${esc(c.hiddenStem)}</dd>
          <dt>标记</dt><dd>${[...markers(c).map((m) => m[0]), c.isDayVoid ? '日空' : ''].filter(Boolean).join('、') || '无'}</dd>
        </dl>
      </div>
      ${p ? `<div class="sheet-text"><b class="pat">${esc(p.name)}</b> <span class="dim-lv lv-${typeLv}">${esc(p.type)}</span><br>${esc(p.text)}</div>` : ''}
    </div>`;
  }

  const qimenFrames = [
    frame('首屏：态势 + 九宫盘', `${qimenHead()}${scroll(qimenMain(null))}`),
    frame('点开离九宫', `${qimenHead()}${scroll(qimenMain('离九宫'))}${qimenSheet('离九宫')}`),
    frame('往下滚：分析与应期', `${qimenHead()}${scroll(qimenMain(null), 'analysis')}`),
    frame('页尾：图例', `${qimenHead()}${scroll(qimenMain(null), 'legend')}`),
  ];

  /* ═══════════════════════ 星座 ═══════════════════════ */
  const facts = astro.facts;
  const planets = facts.planets
    .filter((p) => p.sign !== null)
    .map((p) => ({ ...p, lon: SIGNS.indexOf(p.sign) * 30 + p.degree }));
  const WHEEL = { size: 344, c: 172, out: 169, zin: 143, disc: 11.5, track: 123, deg: 102, house: 74, asp: 64, minGapPx: 24 };
  const ascLon = facts.angles.ascendant.longitude;

  /** 上升点在左，黄经逆时针增长（屏幕角 = 180° − 相对黄经） */
  const theta = (lon) => (((180 - (lon - ascLon)) % 360) + 360) % 360;
  const pt = (t, r) => [WHEEL.c + r * Math.cos((t * Math.PI) / 180), WHEEL.c + r * Math.sin((t * Math.PI) / 180)];
  const f = (n) => n.toFixed(1);
  const ln = (t1, r1, t2, r2, cls) => {
    const [x1, y1] = pt(t1, r1);
    const [x2, y2] = pt(t2, r2);
    return `<line x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2)}" y2="${f(y2)}" class="${cls}"/>`;
  };

  /** 避让：所有星体共用一条轨道，按角度两两推开，直到相邻圆心弧距 ≥ minGapPx */
  function spread(list) {
    const gap = (2 * Math.asin(WHEEL.minGapPx / (2 * WHEEL.track)) * 180) / Math.PI;
    const items = list.map((p) => ({ body: p.body, at: theta(p.lon) })).sort((a, b) => a.at - b.at);
    const n = items.length;
    for (let round = 0; round < 2000; round += 1) {
      let moved = false;
      for (let i = 0; i < n; i += 1) {
        const a = items[i];
        const b = items[(i + 1) % n];
        // 角度不取模：保持环上次序，被推得越过邻星时差值为负，仍会继续推开
        const d = i === n - 1 ? b.at + 360 - a.at : b.at - a.at;
        const lack = gap - d;
        if (lack > 0.001) {
          a.at -= lack / 2;
          b.at += lack / 2;
          moved = true;
        }
      }
      if (!moved) break;
    }
    return new Map(items.map((i) => [i.body, i.at]));
  }
  const placed = spread(planets);
  const lonOf = new Map(planets.map((p) => [p.body, p.lon]));
  const aspects = facts.aspects.filter((a) => a.stability === 'stable' && lonOf.has(a.source) && lonOf.has(a.target));

  function wheel(selected = null) {
    const { size, c, out, zin, disc, track, deg, house, asp } = WHEEL;
    const signs = SIGNS.map((sign, i) => {
      const a0 = theta(i * 30);
      const a1 = theta(i * 30 + 30);
      const [x0, y0] = pt(a0, out);
      const [x1, y1] = pt(a1, out);
      const [x2, y2] = pt(a1, zin);
      const [x3, y3] = pt(a0, zin);
      const [gx, gy] = pt(theta(i * 30 + 15), (out + zin) / 2);
      return `<path d="M${f(x0)} ${f(y0)} A${out} ${out} 0 0 0 ${f(x1)} ${f(y1)} L${f(x2)} ${f(y2)} A${zin} ${zin} 0 0 1 ${f(x3)} ${f(y3)} Z" class="w-seg${i % 2 ? ' is-odd' : ''}"/>
      ${glyph(sign, 14, '#BFA766', `x="${f(gx - 7)}" y="${f(gy - 7)}"`, 1.8)}`;
    }).join('');
    const ticks = Array.from({ length: 180 }, (_, i) => i * 2).map((l) => ln(theta(l), zin, theta(l), zin - (l % 30 === 0 ? 7 : l % 10 === 0 ? 4.5 : 2.2), 'w-scale')).join('');
    const axisLons = [facts.angles.ascendant.longitude, facts.angles.midheaven.longitude];
    const cusps = facts.houses.map((h, i) => {
      const lon = SIGNS.indexOf(h.sign) * 30 + h.cuspDegree;
      const next = facts.houses[(i + 1) % 12];
      const span = (((SIGNS.indexOf(next.sign) * 30 + next.cuspDegree - lon) % 360) + 360) % 360;
      // 宫位号让开轴线，免得压在线上
      let at = theta(lon + span / 2);
      for (const axis of axisLons) {
        const off = ((((at - theta(axis)) % 360) + 540) % 360) - 180;
        if (Math.abs(off) < 9) at = theta(axis) + (off < 0 ? -9 : 9);
      }
      const [nx, ny] = pt(at, house);
      return `${ln(theta(lon), asp, theta(lon), asp + 19, 'w-cusp')}<text x="${f(nx)}" y="${f(ny)}" class="w-house">${h.number}</text>`;
    }).join('');
    const axes = [['上升', axisLons[0]], ['天顶', axisLons[1]]].map(([label, lon]) => {
      const t = theta(lon);
      const [x, y] = pt(t, asp - 17);
      return `${ln(t, asp - 17, t, zin, 'w-axis')}${ln(t + 180, asp, t + 180, zin, 'w-axis w-axis-far')}
      <rect x="${f(x - 14)}" y="${f(y - 8)}" width="28" height="16" rx="3" class="w-axis-pill"/><text x="${f(x)}" y="${f(y)}" class="w-axis-text">${label}</text>`;
    }).join('');
    // 合相靠星体相邻表达，不画盘内短弦
    const lines = aspects.filter((a) => a.type !== 'conjunction').map((a) => {
      const tone = a.type === 'square' || a.type === 'opposition' ? 'hard' : 'soft';
      const on = selected && (a.source === selected || a.target === selected);
      const cls = `w-asp w-${tone}${a.type === 'sextile' ? ' w-dash' : ''}${selected ? (on ? ' w-on' : ' w-off') : ''}`;
      const ends = [a.source, a.target].map((body) => {
        const [x, y] = pt(theta(lonOf.get(body)), asp);
        return `<circle cx="${f(x)}" cy="${f(y)}" r="2" fill="${PLANET_COLOR[body]}"/>`;
      }).join('');
      return `${ln(theta(lonOf.get(a.source)), asp, theta(lonOf.get(a.target)), asp, cls)}${ends}`;
    }).join('');
    // 挤在一起的星体，度数一外一内错开，并用星体本色，避免连成一行认不清归属
    const degR = new Map();
    let inner = false;
    [...planets].sort((a, b) => placed.get(a.body) - placed.get(b.body)).forEach((p, i, list) => {
      inner = i > 0 && placed.get(p.body) - placed.get(list[i - 1].body) < 20 ? !inner : false;
      degR.set(p.body, inner ? deg - 15 : deg);
    });
    const bodies = planets.map((p) => {
      const at = placed.get(p.body);
      const real = theta(p.lon);
      const [x, y] = pt(at, track);
      const [dx, dy] = pt(at, degR.get(p.body));
      const [rx, ry] = pt(real, zin);
      const [kx, ky] = pt(real, zin - 6);
      const [ex, ey] = pt(at, track + disc);
      const color = PLANET_COLOR[p.body];
      const linked = aspects.some((a) => (a.source === selected && a.target === p.body) || (a.target === selected && a.source === p.body));
      const dim = selected && selected !== p.body && !linked ? ' opacity=".4"' : '';
      return `<g class="w-body" data-body="${p.body}"${dim}>
        <path d="M${f(rx)} ${f(ry)} L${f(kx)} ${f(ky)} L${f(ex)} ${f(ey)}" class="w-leader" stroke="${color}"/><circle cx="${f(rx)}" cy="${f(ry)}" r="1.7" fill="${color}"/>
        <circle cx="${f(x)}" cy="${f(y)}" r="${disc}" class="w-disc${selected === p.body ? ' is-sel' : ''}"/>
        <g class="w-planet" style="color:${color}">${glyph(p.body, 20, color, `x="${f(x - 10)}" y="${f(y - 10)}"`, 2.6)}</g>
        <text x="${f(dx)}" y="${f(dy)}" class="w-deg" style="fill:${color}">${Math.floor(p.degree)}°</text>
      </g>`;
    }).join('');
    return `<svg class="wheel" viewBox="0 0 ${size} ${size}" role="img" aria-label="本命星盘">
      <circle cx="${c}" cy="${c}" r="${zin}" class="w-face"/>
      ${signs}${ticks}
      <circle cx="${c}" cy="${c}" r="${out}" class="w-rim"/><circle cx="${c}" cy="${c}" r="${out + 2.5}" class="w-rim-2"/><circle cx="${c}" cy="${c}" r="${zin}" class="w-ring"/>
      <circle cx="${c}" cy="${c}" r="${asp + 19}" class="w-ring-2"/><circle cx="${c}" cy="${c}" r="${asp}" class="w-core"/>
      ${cusps}${lines}${axes}${bodies}
    </svg>`;
  }

  const fmtDeg = (d) => `${Math.floor(d)}°${String(Math.floor((d % 1) * 60)).padStart(2, '0')}′`;
  const pad = (n) => String(n).padStart(2, '0');
  const bd = astro.profile;
  const astroSub = `${bd.name} · ${bd.birthDate.year}-${pad(bd.birthDate.month)}-${pad(bd.birthDate.day)} ${pad(bd.birthTime.hour)}:${pad(bd.birthTime.minute)} 北京`;
  const rep = astro.report;
  const an = astro.analysis;

  function planetList(selected) {
    return `<div class="plist" data-a="list">${planets.map((p) => `
      <div class="prow${selected === p.body ? ' is-sel' : ''}">
        <span class="pdisc" style="--pc:${PLANET_COLOR[p.body]}">${glyph(p.body, 15, PLANET_COLOR[p.body])}</span>
        <span class="pname">${PLANET_CN[p.body]}</span>
        <span class="psign">${glyph(p.sign, 13, '#E7C873')}${SIGN_CN[p.sign]} ${fmtDeg(p.degree)}${p.retrograde ? ' <em>逆行</em>' : ''}</span>
        <span class="phouse">第 ${p.house} 宫</span>
      </div>`).join('')}</div>`;
  }

  function astroMain(selected) {
    const three = [
      ['太阳', '核心气质', planets.find((p) => p.body === 'sun'), rep.bigThree.sun],
      ['月亮', '内在情绪', planets.find((p) => p.body === 'moon'), rep.bigThree.moon],
      ['上升', '外在表达', facts.angles.ascendant, rep.bigThree.ascendant],
    ];
    const ELEM = [['fire', '火象', '#fb7185'], ['earth', '土象', '#34d399'], ['air', '风象', '#7dd3fc'], ['water', '水象', '#60a5fa']];
    const MODE = [['cardinal', '基本'], ['fixed', '固定'], ['mutable', '变动']];
    const sc = astro.structureCopy;
    return `
    <p class="headline">${esc(rep.headline.text).replace('，', '，<br>')}</p>
    <div class="three">
      ${three.map(([k, sub, p]) => `
      <div class="t3">
        <span class="t3-medal">${glyph(p.sign, 22, '#E7C873')}</span>
        <div class="t3-k">${k}<span>${sub}</span></div>
        <div class="t3-v">${SIGN_CN[p.sign]}</div>
        <div class="t3-d">${fmtDeg(p.degree)}</div>
      </div>`).join('')}
    </div>
    <section class="wheel-wrap" data-a="wheel">${wheel(selected)}</section>
    <p class="board-hint">点星体看解读　<i class="key key-hard"></i>紧张　<i class="key key-soft"></i>和谐　<i class="key key-dash"></i>六合</p>
    ${planetList(selected)}

    <section class="card" data-a="three">
      <h2 class="card-title">三要素解读</h2>
      ${three.map(([k, , p, t]) => `<div class="win"><div class="win-p">${k} · ${SIGN_CN[p.sign]}</div><p>${esc(t.plain)}</p><p class="act">本周行动：${esc(t.action)}</p></div>`).join('')}
    </section>

    <h2 class="sec" data-a="modules">生活的五个切面</h2>
    ${rep.modules.map((m, i) => `
    <details class="card acc"${i === 0 ? ' open' : ''}>
      <summary><span class="acc-no">${'一二三四五'[i]}</span><span class="acc-title">${esc(m.title)}</span><span class="chev"></span></summary>
      <div class="chip-row">${m.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>
      <p class="card-text">${esc(m.summary)}</p>
      ${m.scenario ? `<p class="card-text card-text-dim">${esc(m.scenario)}</p>` : ''}
      ${m.weekly ? `<p class="card-text">机会：${esc(m.weekly.opportunity)}</p><p class="card-text">留意：${esc(m.weekly.caution)}</p>` : ''}
      <p class="act">行动：${esc(m.action)}</p>
    </details>`).join('')}

    <section class="card" data-a="structure">
      <h2 class="card-title">命盘核心结构<span class="card-note">主导：${ELEM.find((e) => e[0] === an.dominantElement)[1]} · ${MODE.find((m) => m[0] === an.dominantMode)[1]}宫倾向</span></h2>
      <div class="bars">${ELEM.map(([k, label, color]) => {
        const pct = Math.round(an.elementPercents[k] * 100);
        return `<div class="bar-row"><span class="bar-k" style="--c:${color}">${label}</span><span class="bar-track"><span class="bar-fill" style="--c:${color};width:${pct}%"></span></span><span class="bar-v">${pct}%</span></div>`;
      }).join('')}</div>
      <div class="chip-row">${MODE.map(([k, label]) => `<span class="tag">${label}宫 ${Math.round(an.modePercents[k] * 100)}%</span>`).join('')}</div>
      ${sc.patterns.map((p) => `<div class="win"><div class="win-p">群星汇聚 · ${p.members.map((b) => PLANET_CN[b]).join(' ')}</div><p>${esc(p.text)}</p></div>`).join('')}
      <div class="win"><div class="win-p">关系 · ${esc(sc.seventh.copy.shortLabel)}</div><p>${esc(sc.seventh.copy.text)}</p></div>
      <div class="win"><div class="win-p">事业 · ${esc(sc.tenth.copy.shortLabel)}</div><p>${esc(sc.tenth.copy.text)}</p></div>
      ${sc.dignities.map((d) => `<div class="win"><div class="win-p">${PLANET_CN[d.body]} · ${esc(d.label)}</div><p>${esc(d.note)}</p></div>`).join('')}
      <div class="chip-row">${['chiron', 'northNode', 'southNode'].map((id) => { const e = facts.extraPoints[id]; return `<span class="tag">${esc(e.label)} ${SIGN_CN[e.sign]} · ${e.house} 宫</span>`; }).join('')}</div>
    </section>

    <h2 class="sec" data-a="aspects">关键相位</h2>
    ${rep.transits.keyAspects.map((k) => {
      const [, a, type, b] = k.refKey.split(':');
      return `<section class="card"><h2 class="card-title">${PLANET_CN[a]} ${ASPECT_CN[type]} ${PLANET_CN[b]}</h2><p class="card-text">${esc(k.energy)}</p><p class="card-text card-text-dim">${esc(k.life)}</p><p class="act">练习：${esc(k.practice)}</p></section>`;
    }).join('')}`;
  }

  function astroSheet(body) {
    const p = planets.find((x) => x.body === body);
    const copy = astro.planetCopy[body];
    const dig = astro.structureCopy.dignities.find((d) => d.body === body);
    const rel = aspects.filter((a) => a.source === body || a.target === body).slice(0, 3);
    return `
    <div class="sheet sheet-tall">
      <div class="sheet-grab"></div>
      <div class="sheet-head"><span class="pdisc" style="--pc:${PLANET_COLOR[body]}">${glyph(body, 15, PLANET_COLOR[body])}</span><span class="sheet-name">${PLANET_CN[body]} · ${SIGN_CN[p.sign]}</span><span class="sheet-meta">${esc(copy.theme)} · ${fmtDeg(p.degree)} · 第 ${p.house} 宫</span></div>
      <p class="sheet-text">${esc(copy.plain)}${copy.house ? `<br>${esc(copy.house)}` : ''}</p>
      ${dig ? `<p class="card-text">${esc(dig.note)}</p>` : ''}
      <div class="chip-row"><span class="chip-k">相位</span>${rel.map((a) => `<span class="tag">${ASPECT_CN[a.type]} ${PLANET_CN[a.source === body ? a.target : a.source]}</span>`).join('')}</div>
    </div>`;
  }

  const astroHead = () => `${appbar('星座寰宇', astroSub)}${strip(['含宫位完整盘', '回归黄道', '普拉西德宫位'])}`;
  const astroFrames = [
    frame('首屏：金句、三要素、星盘', `${astroHead()}${scroll(astroMain(null))}`),
    frame('点选土星', `${astroHead()}${scroll(astroMain('saturn'), 'wheel')}${astroSheet('saturn')}`),
    frame('往下滚：星体清单', `${astroHead()}${scroll(astroMain(null), 'list')}`),
    frame('生活五切面', `${astroHead()}${scroll(astroMain(null), 'modules')}`),
    frame('命盘核心结构', `${astroHead()}${scroll(astroMain(null), 'structure')}`),
  ];

  /* ═══════════════════════ 合盘 ═══════════════════════ */
  const report = compat.report;
  const cf = report.chartFacts;
  const partner = report.partnerDisplayName;
  const LEVEL = { strong: '较强', steady: '平稳', caution: '需留意' };
  const TONE = { warm: ['升温', 'strong'], advance: ['推进', 'steady'], patience: ['耐心', 'caution'] };
  const HERO_TITLE = { romance: '相合有度，久处更见默契', marriage: '把默契放进日常，关系才会更稳', friendship: '相处舒服，贵在彼此留有余地', partnership: '优势互补，规则先行' };
  const VIEW = {
    romance: { color: '#FDA4AF', eyebrow: '恋爱靠近方式', score: '合拍指数', rhythm: '靠近节奏心跳', dims: '恋爱默契图谱', needs: '你们如何感到被爱', attract: '彼此吸引', friction: '相处提醒', action: '今天就能靠近一点', order: ['hero', 'rhythm', 'dims', 'needs', 'attract', 'friction', 'action'] },
    marriage: { color: '#A5B4FC', eyebrow: '共同生活经营', score: '经营稳度', rhythm: '中长期生活节奏', board: '生活经营看板', dims: '婚姻协作图谱', needs: '你们怎样把日子过顺', attract: '互补与托底', friction: '容易卡住的日常', action: '本周可落地的一件家事', order: ['hero', 'rhythm', 'board', 'dims', 'needs', 'attract', 'friction', 'action'] },
    friendship: { color: '#6EE7B7', eyebrow: '轻松相处 · 留有余地', score: '相处舒适度', rhythm: '联系与充电节奏', attract: '为什么合得来', dims: '友谊默契图谱', needs: '你们怎样互相充电', friction: '别把友谊处成负担', action: '本周轻松联系一次', order: ['hero', 'rhythm', 'attract', 'dims', 'needs', 'friction', 'action'] },
    partnership: { color: '#A78BFA', eyebrow: '协作决策台', score: '协作指数', kpi: true, dims: '协作能力矩阵', needs: '谁更适合负责什么', rhythm: '协作推进节奏', attract: '互补战力', friction: '协作摩擦点', action: '本周可推进的协作动作', order: ['hero', 'kpi', 'dims', 'needs', 'rhythm', 'attract', 'friction', 'action'] },
  };
  const day = (p) => p.pillars.find((x) => x.label === '日柱').name;

  function pairTable() {
    const row = (p, who, cls, r) => `<span class="who ${cls}" style="grid-area:${r}/1">${who}</span>${p.pillars.map((x, i) => `<span class="gz" style="grid-area:${r}/${i + 2}"><b style="color:var(--el-${STEM_EL[x.stem]})">${x.stem}</b><b style="color:var(--el-${BRANCH_EL[x.branch]})">${x.branch}</b></span>`).join('')}`;
    const max = Math.max(...[...cf.self.elements, ...cf.partner.elements].map((e) => e.value));
    return `
    <section class="card pair" data-a="pair">
      <div class="ptable">
        <span class="day-col" aria-hidden="true"></span>
        ${cf.self.pillars.map((x, i) => `<span class="ph" style="grid-area:1/${i + 2}">${x.label}</span>`).join('')}
        ${row(cf.self, '我', 'me', 2)}
        ${row(cf.partner, esc(partner), 'ta', 3)}
      </div>
      <div class="mirror-head"><span>我的五行</span><span>${esc(partner)}的五行</span></div>
      ${cf.self.elements.map((e, i) => {
        const o = cf.partner.elements[i];
        return `<div class="mirror"><span class="mv">${e.value}%</span><span class="mt mt-l"><i style="width:${(e.value / max) * 100}%;background:var(--el-${e.key})"></i></span><span class="mk-el" style="color:var(--el-${e.key})">${e.label}</span><span class="mt"><i style="width:${(o.value / max) * 100}%;background:var(--el-${o.key})"></i></span><span class="mv">${o.value}%</span></div>`;
      }).join('')}
    </section>`;
  }

  function usefulCard() {
    return `
    <section class="card">
      <h2 class="card-title">双方用神参考<span class="card-note">子平扶抑调候口径</span></h2>
      <div class="two">
        ${[['我', cf.self], [partner, cf.partner]].map(([label, p]) => `
        <div class="uref"><div class="uref-who">${esc(label)} · ${p.dayMaster}日主 ${esc(p.analysis.strength)}</div><div class="uref-v">用神 <b>${esc(p.analysis.useful)}</b></div><div class="uref-s">${esc(p.analysis.structure)}<br>${esc(p.analysis.method)}</div></div>`).join('')}
      </div>
      <p class="card-text card-text-dim">用神只帮你看懂各自日常行事的节奏与习惯，不用来判断两人关系好坏。</p>
    </section>`;
  }

  function compatView(key) {
    const v = report.views[key];
    const cfg = VIEW[key];
    const s = compat.scores[key];
    const R = 40;
    const C = 2 * Math.PI * R;
    const tags = v.needs.self.slice(0, 3);
    const person = (p, label, cls) => `<div class="duo-p"><span class="duo-av ${cls}">${esc(label)}</span><span class="duo-gz">${day(p)}</span><span class="duo-k">日柱</span></div>`;
    const blocks = {
      hero: () => `
        <section class="card hero" style="--rel:${cfg.color}">
          <span class="eyebrow">${cfg.eyebrow}</span>
          <h2 class="hero-title">${esc(s.scoreBand === 'high' ? HERO_TITLE[key] : s.band.title)}</h2>
          <div class="duo">
            ${person(cf.self, '我', 'me')}
            <div class="ring">
              <svg width="128" height="128" viewBox="0 0 128 128"><circle cx="64" cy="64" r="48" class="ring-in"/>${Array.from({ length: 60 }, (_, i) => `<line x1="64" y1="3" x2="64" y2="${i < Math.round((s.score / 100) * 60) ? 13 : 9}" class="${i < Math.round((s.score / 100) * 60) ? 'tk-on' : 'tk'}" transform="rotate(${i * 6} 64 64)"/>`).join('')}</svg>
              <b>${s.score}</b><span>${cfg.score}</span>
            </div>
            ${person(cf.partner, partner, 'ta')}
          </div>
          <p class="hero-line">${esc(v.oneLiner)}</p>
          <div class="facts">
            <div><b>${cf.score}</b><span>命盘底分</span></div>
            <ul>${cf.scoreHints.map((h) => `<li>${esc(h)}</li>`).join('')}</ul>
          </div>
          <p class="hero-hint">${esc(s.band.hint)}</p>
          <details class="why"><summary>这个分数怎么来的？</summary><ul class="dots">${s.basis.basisLines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul></details>
        </section>`,
      rhythm: () => `
        <section class="card"><h2 class="card-title">${cfg.rhythm}</h2>
          ${v.rhythm.map((r) => `<div class="win"><div class="win-p">${esc(r.when)} <span class="dim-lv lv-${TONE[r.tone][1]}">${TONE[r.tone][0]}</span></div><p>${esc(r.advice)}</p></div>`).join('')}
        </section>`,
      board: () => `
        <section class="card"><h2 class="card-title">${cfg.board}<span class="card-note">分工 · 财务 · 边界</span></h2>
          <div class="dims">${v.dimensions.filter((d) => ['chores', 'finance', 'boundary'].includes(d.key)).map(dimRow).join('')}</div>
        </section>`,
      kpi: () => `
        <section class="card"><h2 class="card-title">互补战力</h2><p class="card-text"><b class="pat">${esc(v.attractions[0].title)}</b><br>${esc(v.attractions[0].detail)}</p></section>
        <section class="card"><h2 class="card-title">首要风险边界</h2><p class="card-text"><b class="pat">${esc(v.frictions[0].trigger)}</b><br>${esc(v.frictions[0].action)}</p></section>`,
      dims: () => `
        <section class="card" data-a="dims"><h2 class="card-title">${cfg.dims}<span class="card-note">不参与总分</span></h2>
          <div class="dims">${v.dimensions.filter((d) => !(key === 'marriage' && ['chores', 'finance', 'boundary'].includes(d.key))).map(dimRow).join('')}</div>
        </section>`,
      needs: () => `
        <section class="card" data-a="needs"><h2 class="card-title">${cfg.needs}</h2>
          ${tags.map((n) => {
            const o = v.needs.partner.find((x) => x.tag === n.tag);
            return `<div class="need"><div class="need-tag">${esc(n.tag)}</div>
              <div class="need-row is-me"><span class="need-who">我</span><p>${esc(n.text)}</p><small>${esc(n.why)}</small></div>
              ${o ? `<div class="need-row is-ta"><span class="need-who">${esc(partner)}</span><p>${esc(o.text)}</p><small>${esc(o.why)}</small></div>` : ''}
            </div>`;
          }).join('')}
        </section>`,
      attract: () => `
        <section class="card"><h2 class="card-title">${cfg.attract}</h2>
          ${v.attractions.slice(0, 3).map((a) => `<div class="win"><div class="win-p">${esc(a.title)}</div><p>${esc(a.detail)}</p></div>`).join('')}
        </section>`,
      friction: () => `
        <section class="card"><h2 class="card-title">${cfg.friction}</h2>
          ${v.frictions.slice(0, 3).map((x) => `<div class="win"><div class="win-p">${esc(x.trigger)}</div><p>惯性反应：${esc(x.reaction)}</p><p class="act">可做动作：${esc(x.action)}</p></div>`).join('')}
        </section>`,
      action: () => `
        <section class="card action" style="--rel:${cfg.color}"><h2 class="card-title">${cfg.action}</h2>
          <p class="card-text">${esc(v.weeklyActions[0].text)}</p>
          <button type="button" class="do-btn" aria-pressed="false">标记做到了</button>
          <p class="card-text card-text-dim">${v.disclaimers.map(esc).join(' ')}</p>
        </section>`,
    };
    return cfg.order.map((b) => blocks[b]()).join('');
  }
  function dimRow(d) {
    return `<div class="dim2"><div class="dim2-h"><span class="dim2-k">${esc(d.label)}</span><span class="dim-lv lv-${d.level}">${LEVEL[d.level]}</span></div><p>${esc(d.note)}</p></div>`;
  }

  function compatScreen(active, anchor) {
    const focus = [...new Set(report.views[active].needs.self.map((n) => n.tag))];
    return `
    ${appbar('八字合盘', `${cf.self.name} × ${partner} · 双方资料完整`)}
    ${scroll(`
      ${pairTable()}
      <div class="rel-tabs" role="tablist" data-a="tabs">
        ${compat.relationOptions.map((o) => `<button type="button" role="tab" aria-selected="${o.key === active}" data-rel="${o.key}" style="--rel:${VIEW[o.key].color}">${o.label}</button>`).join('')}
      </div>
      ${compat.relationOptions.map((o) => {
        const tags = o.key === active ? focus : [...new Set(report.views[o.key].needs.self.map((n) => n.tag))];
        return `<div class="rel-view" data-view="${o.key}"${o.key === active ? '' : ' hidden'}>
          <div class="focus"><span class="chip-k">当前关心（选中的排前面）</span><div class="focus-row">${tags.map((t) => `<button type="button" class="focus-chip" aria-pressed="false">${esc(t)}</button>`).join('')}</div></div>
          ${compatView(o.key)}
        </div>`;
      }).join('')}
      ${usefulCard()}
    `, anchor)}`;
  }

  const compatFrames = [
    frame('首屏：两人四柱与五行对照', compatScreen('romance', '')),
    frame('恋爱', compatScreen('romance', 'tabs')),
    frame('婚姻', compatScreen('marriage', 'tabs')),
    frame('朋友', compatScreen('friendship', 'tabs')),
    frame('合作', compatScreen('partnership', 'tabs')),
    frame('往下滚：两人需求逐项对照', compatScreen('romance', 'needs')),
  ];

  /* ═══════════════════════ 紫微 ═══════════════════════ */
  const { abbrAdjective, BRANCH_CELL, tripartiteOf, ADJ_CAP, STAR_COLORS_NIGHT, BRI_NIGHT, STEM_ELEMENT, SIHUA, TEN_GOD_DOMAIN, LEVEL_LABEL } = core;
  const ziwei = readJson('ziwei.json');
  const zr = readJson('ziwei-report.json');
  const bazi = readJson('bazi.json');
  const zByName = new Map(ziwei.palaces.map((p) => [p.name, p]));
  /** 盘内几何：格宽与 03 定稿一致（83.75），格线 1，行高 96 */
  const Z = { W: 338, H: 96, G: 1 };
  Z.CW = (Z.W - 3 * Z.G) / 4;
  Z.BOX = { x0: Z.CW + Z.G, x1: 3 * Z.CW + 2 * Z.G, y0: Z.H + Z.G, y1: 3 * Z.H + 2 * Z.G };

  const zStar = (st, kind) => {
    const bri = kind === 'major' && BRI_NIGHT[st.brightness];
    return `<span class="st st-${kind}" style="--c:${STAR_COLORS_NIGHT[st.name] || 'var(--t3)'}">${esc(kind === 'adj' ? abbrAdjective(st.name) : st.name)}${bri ? `<i class="bri" style="--bc:${bri}">${esc(st.brightness)}</i>` : ''}</span>`;
  };

  function zCell(p, { active, related }) {
    const [col, row] = BRANCH_CELL[p.earthlyBranch];
    const group = { 命宫: 'self', 财帛: 'career', 官禄: 'career', 田宅: 'career', 疾厄: 'spirit', 迁移: 'spirit', 福德: 'spirit' }[p.name] || 'family';
    const shown = p.adjectiveStars.slice(0, ADJ_CAP);
    const rest = p.adjectiveStars.length - shown.length;
    const adj = shown.map((x) => zStar(x, 'adj')).join('') + (rest > 0 ? `<span class="st st-more">+${rest}</span>` : '');
    return `
    <div class="zp${p.name === '命宫' ? ' pc-ming' : ''}${active ? ' is-active' : ''}${related ? ' is-related' : ''}" style="grid-column:${col};grid-row:${row}">
      <div class="pc-top">
        <span class="pc-stem" style="--c:var(--el-${STEM_ELEMENT[p.heavenlyStem]})">${esc(p.heavenlyStem)}</span>
        <span class="pc-name" style="--dot:var(--dot-${group})">${esc(p.name)}</span>
        ${p.isBodyPalace ? '<i class="pg pg-shen">身</i>' : ''}${p.isOriginalPalace ? '<i class="pg pg-laiyin">因</i>' : ''}
        <span class="pc-age">${p.stageRange[0]}</span>
      </div>
      <div class="pc-body">
        <div class="st-row">${p.majorStars.map((x) => zStar(x, 'major')).join('') || '<span class="st st-empty">空宫</span>'}</div>
        ${p.minorStars.length ? `<div class="st-row">${p.minorStars.map((x) => zStar(x, 'minor')).join('')}</div>` : ''}
        ${adj ? `<div class="st-row">${adj}</div>` : ''}
      </div>
    </div>`;
  }

  /** 三方连线只画在中宫里：端点 = 各宫中心点投到中宫矩形上 */
  function zAnchor(name) {
    const [c, r] = BRANCH_CELL[zByName.get(name).earthlyBranch];
    const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
    const { x0, x1, y0, y1 } = Z.BOX;
    return [clamp((c - 1) * (Z.CW + Z.G) + Z.CW / 2, x0, x1), clamp((r - 1) * (Z.H + Z.G) + Z.H / 2, y0, y1)];
  }

  let zSeq = 0;
  function zChart(selected) {
    const fid = `zfade${(zSeq += 1)}`; // 一页多张盘，内部编号必须唯一
    const focus = selected || '命宫';
    const tp = tripartiteOf(focus);
    const related = selected ? [...tp.trine, tp.opposite] : [];
    const tri = [focus, ...tp.trine].map(zAnchor);
    const { x0, x1, y0, y1 } = Z.BOX;
    const svg = `<svg class="ztri" viewBox="0 0 ${Z.W} ${4 * Z.H + 3 * Z.G}" preserveAspectRatio="none" aria-hidden="true">
      <defs><radialGradient id="${fid}-g"><stop offset=".45" stop-color="#000"/><stop offset=".95" stop-color="#fff"/></radialGradient>
        <mask id="${fid}" maskUnits="userSpaceOnUse" x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}"><rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" fill="#fff"/><ellipse cx="${(x0 + x1) / 2}" cy="${(y0 + y1) / 2}" rx="${(x1 - x0) * 0.62}" ry="${(y1 - y0) * 0.56}" fill="url(#${fid}-g)"/></mask></defs>
      <rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" class="ztri-bg"/>
      <polygon points="${tri.map((q) => q.join(',')).join(' ')}" mask="url(#${fid})"/>
      ${tri.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="${i === 0 ? 3.5 : 2.5}"/>`).join('')}
    </svg>`;
    const chips = Object.keys(SIHUA).map((k) => `<span class="sh-chip shi-${k}"><i>${SIHUA[k].label}</i>${esc(ziwei.sihua[k])}</span>`).join('');
    return `
    <div class="instrument zframe" data-a="board"><div class="zgrid">
      ${svg}
      ${ziwei.palaces.map((p) => zCell(p, { active: selected === p.name, related: related.includes(p.name) })).join('')}
      <div class="zc">
        <div class="zc-name">${esc(bazi.profile.name)} · ${esc(bazi.profile.genderLabel.slice(0, 2))}</div>
        <div class="zc-date">阳历 ${esc(ziwei.solarDate)} ${esc(bazi.profile.birthText.split(' ')[1])}<br>农历 ${esc(ziwei.lunarDate.split('年')[1])} ${esc(ziwei.time)}</div>
        <div class="zc-ju">${esc(ziwei.fiveElementsClass)}</div>
        <div class="zc-lords">命主 <b>${esc(ziwei.soul)}</b>　身主 <b>${esc(ziwei.body)}</b></div>
        <div class="zc-sihua">${chips}</div>
      </div>
    </div></div>`;
  }

  function zMain(selected) {
    const person = zr.overviewModules.personality;
    return `
    ${zChart(selected)}
    <p class="board-hint">点任一宫看全部星曜 · 中宫连线 = ${esc(selected || '命宫')}${selected ? '宫' : ''}的三方</p>
    <section class="card" data-a="read">
      <h2 class="card-title">${esc(person.title)}</h2>
      <p class="card-text">${esc(person.summary)}</p>
      <div class="pros">
        <div><span class="pros-k">长处</span>${(person.advantages || []).map((x) => `<p>${esc(x)}</p>`).join('')}</div>
        <div class="is-tip"><span class="pros-k">建议</span>${(person.suggestions || []).map((x) => `<p>${esc(x)}</p>`).join('')}</div>
      </div>
    </section>
    <section class="card">
      <h2 class="card-title">命中格局</h2>
      ${(zr.patterns || []).slice(0, 2).map((g) => `
      <div class="geju">
        <div class="geju-h"><span class="geju-name">${esc(g.name)}</span><span class="geju-src">${esc(g.source)}</span></div>
        <p>${esc(g.condition)}</p>
        ${(g.bonus || []).map((b) => `<p>${esc(b)}</p>`).join('')}
        <p class="geju-break">${esc(g.breakHint || '')}</p>
        <div class="geju-palaces">${g.palaces.map((n) => `<b class="plink">${esc(n)}</b>`).join('')}</div>
      </div>`).join('')}
    </section>`;
  }

  function zSheet(name) {
    const p = zByName.get(name);
    const pa = zr.palaceAnalysis.find((x) => x.label === name);
    const marks = Object.keys(SIHUA).filter((k) => [...p.majorStars, ...p.minorStars].some((x) => x.name === ziwei.sihua[k]));
    const group = (list, label) => (list.length ? `<dt>${label}</dt><dd>${list.map((x) => `<span>${esc(x.name)}</span>`).join('')}</dd>` : '');
    return `
    <div class="scrim"></div>
    <div class="sheet">
      <div class="sheet-grab"></div>
      <div class="sheet-head"><span class="sheet-name">${esc(p.name)}宫</span><span class="sheet-branch">${esc(p.heavenlyStem)}${esc(p.earthlyBranch)}</span><span class="sheet-meta">长生「${esc(p.changsheng12)}」· 大限 ${p.stageRange[0]}–${p.stageRange[1]} 岁</span></div>
      <div class="zs-major">${p.majorStars.map((x) => `<div><b style="color:${STAR_COLORS_NIGHT[x.name]}">${esc(x.name)}</b><span style="color:${BRI_NIGHT[x.brightness] || 'var(--t3)'}">${esc(x.brightness || '主星')}</span></div>`).join('') || '<div><b>空宫</b></div>'}</div>
      <dl class="zs-list">${group(p.minorStars, '辅星')}${group(p.adjectiveStars, '杂曜')}${marks.length ? `<dt>四化</dt><dd>${marks.map((k) => `<span class="sh-chip shi-${k}"><i>${SIHUA[k].label}</i>${esc(ziwei.sihua[k])}</span>`).join('')}</dd>` : ''}</dl>
      ${pa ? `<p class="sheet-text">${esc(pa.summary)}</p>` : ''}
    </div>`;
  }

  const zHead = () => appbar('紫微斗数', `${bazi.profile.name} · ${ziwei.solarDate} ${ziwei.time}`);
  const ziweiFrames = [
    frame('首屏：全盘', `${zHead()}${scroll(zMain(null))}`),
    frame('点开疾厄宫', `${zHead()}${scroll(zMain('疾厄'))}${zSheet('疾厄')}`),
    frame('往下滚：解读与格局', `${zHead()}${scroll(zMain(null), 'read')}`),
  ];

  /* ═══════════════════════ 八字 ═══════════════════════ */
  const bb = bazi.baziBasis;
  const at = (r, c) => `style="grid-area:${r}/${c}"`;

  function bzTable() {
    const rows = ['十神', '天干', '地支', '藏干', '纳音'];
    return `
    <div class="instrument bz" data-a="pillars">
      <div class="bz-grid">
        <span class="bz-day" style="grid-area:1/4/7/5" aria-hidden="true"></span>
        ${rows.map((r, i) => `<span class="bz-k" ${at(i + 2, 1)}>${r}</span>`).join('')}
        ${bb.pillars.map((p, i) => {
          const c = i + 2;
          return `<span class="bz-label" ${at(1, c)}>${p.label}</span>
          <span class="bz-god" ${at(2, c)}>${p.label === '日柱' ? '日主' : esc(p.stemTenGod)}</span>
          <span class="bz-gz" style="grid-area:3/${c};color:var(--el-${p.stemElement})">${esc(p.stem)}</span>
          <span class="bz-gz" style="grid-area:4/${c};color:var(--el-${p.branchElement})">${esc(p.branch)}</span>
          <span class="bz-hid" ${at(5, c)}>${p.hiddenStems.map((h) => `<span class="hid-${h.type}"><b style="color:var(--el-${h.element})">${esc(h.stem)}</b>${esc(h.tenGod)}</span>`).join('')}</span>
          <span class="bz-sound" ${at(6, c)}>${esc(p.sound)}</span>`;
        }).join('')}
      </div>
    </div>`;
  }

  function bzMain() {
    const els = bazi.elements;
    const top = Math.max(30, ...els.map((e) => e.value));
    const gods = bazi.tenGods.filter((g) => g.value > 0);
    const godTop = Math.max(25, ...gods.map((g) => g.value));
    return `
    ${bzTable()}
    <section class="card">
      <h2 class="card-title">五行分布<span class="card-note">虚线 = 均分 20%</span></h2>
      <div class="wx"><em class="wx-ref" style="bottom:${(20 / top) * 84 + 27}px"></em>${els.map((e) => `<div class="wx-col" style="--c:var(--el-${e.key})"><span class="wx-v">${e.value}%</span><span class="wx-tube"><i style="height:${(e.value / top) * 100}%"></i></span><span class="wx-k">${e.label}</span></div>`).join('')}</div>
      <p class="card-text">${esc(bazi.balanceInsight.tooltip)}</p>
    </section>
    <section class="card" data-a="gods">
      <h2 class="card-title">十神分布<span class="card-note">占全盘比重</span></h2>
      <div class="bars">${gods.map((g) => `<div class="bar-row"><span class="bar-k" style="--c:var(--god-${TEN_GOD_DOMAIN[g.label] || 'self'})">${esc(g.label)}</span><span class="bar-track"><span class="bar-fill" style="--c:var(--god-${TEN_GOD_DOMAIN[g.label] || 'self'});width:${(g.value / godTop) * 100}%"></span></span><span class="bar-v">${g.value}%</span></div>`).join('')}</div>
      <div class="geju-row">${bazi.patternHighlights.map((x) => `<span>${esc(x.label)}</span>`).join('')}</div>
    </section>
    <section class="card">
      <h2 class="card-title">大运<span class="card-note">虚岁 · ${bb.childLimit.forward ? '顺行' : '逆行'} · ${bb.childLimit.startAge} 岁起运</span></h2>
      <div class="dy">${bb.decadeFortunes.map((d) => `
        <div class="dy-i${d.active ? ' is-on' : ''}"><span class="dy-age">${d.startAge}–${d.endAge}</span><span class="dy-dot"></span><span class="dy-gz"><b style="color:var(--el-${STEM_EL[d.name[0]]})">${d.name[0]}</b><b style="color:var(--el-${BRANCH_EL[d.name[1]]})">${d.name[1]}</b></span><span class="dy-year">${d.startYear}</span></div>`).join('')}
      </div>
    </section>
    <section class="tone" data-a="tone">
      <span class="tone-tag">${esc(bazi.coreTone.tag)}</span>
      <p class="tone-head">${esc(bazi.coreTone.headline).replace('，', '，<br>')}</p>
      <p class="card-text">${esc(bazi.coreTone.description)}</p>
    </section>
    <section class="card">
      <h2 class="card-title">五维档位</h2>
      ${bazi.lifeDimensions.map((d) => `<div class="dim2"><div class="dim2-h"><span class="dim2-k">${esc(d.label)}</span><span class="dim-lv lv-${d.level}">${esc(LEVEL_LABEL[d.level] || d.level)}</span></div><p>${esc(d.summary)}</p></div>`).join('')}
    </section>`;
  }

  const bzHead = () => `${appbar('八字命盘', `${bazi.profile.name} · ${bazi.profile.birthText} · ${bazi.profile.genderLabel.slice(0, 2)}`)}${strip([bazi.profile.lunarText.replace('农历', '农历 '), '北京'])}`;
  const baziFrames = [
    frame('首屏：四柱与五行', `${bzHead()}${scroll(bzMain())}`),
    frame('往下滚：十神与大运', `${bzHead()}${scroll(bzMain(), 'gods')}`),
    frame('页尾：定调与五维', `${bzHead()}${scroll(bzMain(), 'tone')}`),
  ];

  const script = `<script>
  const jump = () => document.querySelectorAll('.scroll[data-anchor]').forEach((s) => {
    const t = [...s.querySelectorAll('[data-a="' + s.dataset.anchor + '"]')].find((e) => e.offsetParent);
    // 吸顶标签会盖住目标区块的标题，落点要让出它的高度
    const tabs = s.querySelector('.rel-tabs');
    const offset = tabs && s.dataset.anchor !== 'tabs' ? tabs.offsetHeight + 12 : 10;
    if (t) s.scrollTop += t.getBoundingClientRect().top - s.getBoundingClientRect().top - offset;
  });
  document.querySelectorAll('.scroll').forEach((s) => s.addEventListener('scroll', () => {
    const screen = s.closest('.screen');
    // 进出阈值错开，避免顶栏高度变化引起来回抖动
    if (s.scrollTop > 90) screen.classList.add('is-scrolled');
    else if (s.scrollTop < 8) screen.classList.remove('is-scrolled');
  }, { passive: true }));
  document.fonts.ready.then(jump);
  document.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-rel]');
    if (tab) {
      const screen = tab.closest('.screen');
      screen.querySelectorAll('[data-rel]').forEach((b) => b.setAttribute('aria-selected', String(b === tab)));
      screen.querySelectorAll('[data-view]').forEach((v) => { v.hidden = v.dataset.view !== tab.dataset.rel; });
    }
    const t = e.target.closest('.focus-chip,.do-btn');
    if (t) t.setAttribute('aria-pressed', String(t.getAttribute('aria-pressed') !== 'true'));
  });
  </script>`;

  const page = (title, note, frames) => standaloneHtml(title, `
    <style>${restCss()}</style>
    <div class="page-note">${note}</div>
    <div class="rack">${frames.join('')}</div>${script}`);

  return {
    'ziwei.html': page('紫微盘样稿 · 深空鎏金', '<b>紫微斗数 · 360dp 手机稿。</b>手机框内可以上下滚动。盘面按传统十二地支定位。主星、辅星写全称；杂曜默认取第 2 个字，撞字的保留全称，每格最多 6 颗，其余写成「+N」，点宫看全称。', ziweiFrames),
    'bazi.html': page('八字盘样稿 · 深空鎏金', '<b>八字命盘 · 360dp 手机稿。</b>手机框内可以上下滚动。四柱含藏干与各自的十神。', baziFrames),
    'qimen.html': page('奇门盘样稿 · 深空鎏金', '<b>奇门遁甲 · 360dp 手机稿。</b>手机框内可以上下滚动。起局时刻为 2026-09-16 20:00 北京、问事业发展，全部内容由本地引擎生成。', qimenFrames),
    'astrology.html': page('星盘样稿 · 深空鎏金', `<b>星座寰宇 · 360dp 手机稿（平面星盘）。</b>样例生日特意挑了星体最扎堆的一天：30° 内挤着 ${astro.clusterSize} 颗星。圆点会自动推开、互不重叠，细线指回它真实的位置。手机框内可以上下滚动。`, astroFrames),
    'compatibility.html': page('合盘样稿 · 深空鎏金', '<b>八字合盘 · 360dp 手机稿。</b>两人数据都是虚构样例。四种关系视角的标签可以点着切换；手机框内可以上下滚动。', compatFrames),
  };
}

function restCss() {
  return `
.rack{ display:flex; flex-wrap:wrap; justify-content:center; gap:22px; }
.col{ display:flex; flex-direction:column; gap:8px; }
.col-label{ font-size:12px; color:#8b93a6; }
.board-hint{ margin:6px 14px 0; font-size:10px; color:var(--t3); text-align:center; }
.sec{ margin:16px 16px 0; font-size:15px; font-weight:700; }
.win{ margin-top:10px; padding-top:10px; border-top:1px solid var(--line); }
.win-p{ font-size:12px; font-weight:700; color:var(--gold-text); }
.win p{ margin-top:4px; font-size:12.5px; line-height:1.7; color:var(--t2); }
.act,.win p.act{ margin-top:8px; font-size:12px; line-height:1.7; color:var(--lu); }
.kv{ display:grid; grid-template-columns:auto 1fr; gap:6px 12px; margin-top:10px; font-size:12px; line-height:1.6; }
.kv dt{ color:var(--t3); white-space:nowrap; }
.kv dd{ color:var(--t1); }
.dots,.nums{ margin-top:8px; padding-left:18px; font-size:12.5px; line-height:1.7; color:var(--t2); }
.dots-warn li::marker{ color:var(--ji); }
.nums li::marker{ color:var(--gold); }
.pat{ color:var(--t1); font-size:13px; }

/* ── 奇门 ── */
.stance{ display:flex; align-items:center; gap:8px; margin:0 12px 8px; }
.stance .dim-lv{ font-size:12px; padding:3px 10px; }
.stance-text{ font-size:11px; line-height:1.5; color:var(--t2); }
.qboard{ display:grid; grid-template-columns:repeat(3,1fr); grid-auto-rows:124px; gap:4px; margin:0 8px; }
.qc{ border-radius:10px; background:var(--palace); border:1px solid var(--palace-line); padding:6px 7px; display:flex; flex-direction:column; }
.qc.is-value{ border-color:color-mix(in srgb,var(--gold) 58%,transparent); box-shadow:0 0 12px color-mix(in srgb,var(--gold) 14%,transparent); }
.qc.is-void{ border-style:dashed; border-color:color-mix(in srgb,var(--ji) 55%,transparent); }
.qc.is-sel{ border-style:solid; border-color:var(--violet); box-shadow:0 0 0 1px color-mix(in srgb,var(--violet) 45%,transparent); }
.qc-top{ display:flex; justify-content:space-between; align-items:baseline; white-space:nowrap; }
.qc-god{ font-family:${SERIF}; font-size:11px; color:var(--t2); }
.qc-name{ font-size:10px; color:var(--t3); }
.qc-body{ flex:1; display:grid; grid-template-columns:1fr auto; grid-template-rows:1fr 1fr; align-items:center; margin-top:2px; }
.qc-star{ font-family:${SERIF}; font-size:13px; color:var(--t1); }
.qc-door{ font-family:${SERIF}; font-size:16px; font-weight:700; }
.qc-hs{ font-family:${SERIF}; font-size:24px; font-weight:700; color:var(--gold-text); text-align:right; }
.qc-es{ font-family:${SERIF}; font-size:17px; font-weight:700; color:var(--t2); text-align:right; padding-right:3px; }
.d-good,.d-bad,.d-mid{ font-style:normal; }
.d-good{ color:var(--lu); } .d-bad{ color:var(--ji); } .d-mid{ color:var(--ke); }
.qc-marks{ display:flex; gap:2px; min-height:16px; white-space:nowrap; }
.mk{ font-style:normal; font-size:10px; line-height:14px; padding:0 2px; border-radius:4px; border:1px solid var(--line); color:var(--t2); }
.mk-gold{ color:var(--gold-text); border-color:color-mix(in srgb,var(--gold) 45%,transparent); }
.mk-rose{ color:var(--ji); border-color:color-mix(in srgb,var(--ji) 45%,transparent); }
.mk-violet{ color:var(--violet); border-color:color-mix(in srgb,var(--violet) 45%,transparent); }
.qc-center{ background:var(--center); border-color:var(--center-line); justify-content:center; align-items:center; gap:3px; }
.qc-ju{ font-family:${SERIF}; font-size:15px; font-weight:700; color:var(--gold-text); white-space:nowrap; }
.qc-kv{ font-size:10px; color:var(--t3); }
.qc-kv b{ font-family:${SERIF}; font-size:12px; color:var(--t1); }
.qc-qin{ font-size:10px; color:var(--t3); margin-top:2px; }
.legend{ display:grid; grid-template-columns:auto 1fr; gap:8px 12px; margin-top:10px; font-size:11px; line-height:1.7; color:var(--t2); }
.lg-k{ color:var(--t3); }

/* ── 星座 ── */
.headline{ margin:2px 16px 10px; font-size:17px; font-weight:700; line-height:1.5; color:var(--gold-text); }
.three{ display:grid; grid-template-columns:repeat(3,1fr); gap:6px; margin:0 12px 10px; }
.t3{ display:flex; flex-direction:column; align-items:center; gap:3px; padding:8px 4px; border-radius:14px; background:var(--panel); border:1px solid var(--panel-line); }
.t3-k{ font-size:11px; font-weight:700; }
.t3-k span{ margin-left:4px; font-size:10px; font-weight:400; color:var(--t3); }
.t3-v{ font-family:${SERIF}; font-size:15px; font-weight:700; }
.t3-d{ font-size:10px; color:var(--t3); font-variant-numeric:tabular-nums; }
.wheel-wrap{ margin:0 8px; }
.wheel{ display:block; width:100%; height:auto; }
.wheel text{ text-anchor:middle; dominant-baseline:central; font-size:10px; fill:var(--t2); font-variant-numeric:tabular-nums; }
.w-bg{ fill:var(--bg2); }
.w-ring{ fill:none; stroke:var(--panel-line); }
.w-wedge{ stroke:var(--panel-line); stroke-width:.5; }
.w-cusp{ stroke:var(--line); }
.wheel .w-house{ fill:var(--t3); }
.w-axis{ stroke:var(--gold); stroke-width:1.2; opacity:.75; }
.w-axis-pill{ fill:var(--bg2); stroke:var(--center-line); }
.wheel .w-axis-text{ fill:var(--gold-text); }
.w-asp{ stroke-width:1; opacity:.55; }
.w-hard{ stroke:var(--ji); } .w-soft{ stroke:var(--gold); }
.w-dash{ stroke-dasharray:3 4; }
.w-on{ opacity:1; stroke-width:1.6; } .w-off{ opacity:.12; }
.w-tick{ stroke:var(--t1); stroke-width:1.2; }
.w-leader{ stroke:var(--t3); stroke-width:.8; }
.w-sel{ fill:none; stroke:var(--violet); stroke-width:2; }
.wheel .w-deg{ paint-order:stroke; stroke:var(--bg2); stroke-width:3px; }
.plist{ margin:10px 12px 0; border-radius:16px; background:var(--panel); border:1px solid var(--panel-line); overflow:hidden; }
.prow{ display:flex; align-items:center; gap:8px; min-height:44px; padding:0 12px; border-bottom:1px solid var(--line); font-size:12px; }
.prow:last-child{ border-bottom:0; }
.prow.is-sel{ background:color-mix(in srgb,var(--violet) 14%,transparent); }
.pdisc{ display:inline-flex; align-items:center; justify-content:center; width:20px; height:20px; border-radius:999px; flex:0 0 auto; }
.pname{ flex:0 0 42px; font-weight:700; }
.psign{ flex:1; display:flex; align-items:center; gap:4px; color:var(--t2); font-variant-numeric:tabular-nums; }
.psign em{ font-style:normal; font-size:10px; color:var(--ji); }
.phouse{ font-size:11px; color:var(--t3); }
.prow.is-sel .phouse{ color:var(--t2); }
.sheet-tall .sheet-head{ align-items:center; }
.acc summary{ display:flex; align-items:center; justify-content:space-between; min-height:44px; margin:-14px 0; cursor:pointer; list-style:none; }
.acc[open] summary{ margin-bottom:0; }
.acc summary::-webkit-details-marker{ display:none }
.chev{ color:var(--t3); }
.acc[open] .chev{ transform:rotate(180deg); }

/* ── 合盘 ── */
.ptable{ display:grid; grid-template-columns:40px repeat(4,1fr); gap:6px 4px; align-items:center; text-align:center; }
.ph{ font-size:10px; color:var(--t3); }
.who{ display:inline-flex; align-items:center; justify-content:center; width:34px; height:34px; border-radius:999px; font-size:11px; font-weight:700; white-space:nowrap; justify-self:start; flex:0 0 auto; }
.me{ color:var(--ke-ink); background:var(--ke-bg); }
.ta{ color:var(--ji-ink); background:var(--ji-bg); }
.gz{ display:flex; justify-content:center; gap:2px; padding:7px 0; border-radius:10px; font-family:${SERIF}; font-size:20px; background:var(--palace); border:1px solid var(--palace-line); }
.gz.is-day{ border-color:color-mix(in srgb,var(--gold) 45%,transparent); background:color-mix(in srgb,var(--gold) 9%,var(--palace)); }
.mirror-head{ display:flex; justify-content:space-between; margin:14px 0 6px; font-size:10px; color:var(--t3); }
.mirror{ display:grid; grid-template-columns:30px 1fr 22px 1fr 30px; align-items:center; gap:5px; height:18px; }
.mv{ font-size:10px; color:var(--t2); font-variant-numeric:tabular-nums; }
.mirror .mv:last-child{ text-align:right; }
.mt{ display:flex; height:7px; border-radius:999px; background:var(--surface-2); overflow:hidden; }
.mt-l{ justify-content:flex-end; }
.mt i{ display:block; height:100%; }
.mk-el{ font-family:${SERIF}; font-size:12px; font-weight:700; text-align:center; }
.rel-tabs{ position:sticky; top:0; z-index:4; display:grid; grid-template-columns:repeat(4,1fr); gap:4px; margin:0 12px; padding:6px 0; background:var(--bg); }
.rel-tabs button{ min-height:44px; border-radius:12px; border:1px solid var(--line); background:var(--surface-1); color:var(--t3); font-size:13px; font-weight:700; cursor:pointer; }
.rel-tabs button[aria-selected="true"]{ color:var(--rel); border-color:var(--rel); background:color-mix(in srgb,var(--rel) 14%,transparent); }
.focus{ margin:4px 12px 0; }
.focus-row{ display:flex; gap:6px; overflow-x:auto; scrollbar-width:none; margin-top:4px; }
.focus-chip{ flex:0 0 auto; min-height:44px; padding:0 14px; border-radius:999px; border:1px solid var(--line); background:var(--surface-1); color:var(--t2); font-size:12px; cursor:pointer; }
.focus-chip[aria-pressed="true"]{ color:var(--violet); border-color:var(--violet); }
.hero{ border-color:color-mix(in srgb,var(--rel) 34%,transparent); }
.eyebrow{ display:inline-block; font-size:11px; font-weight:700; color:var(--rel); border:1px solid color-mix(in srgb,var(--rel) 45%,transparent); border-radius:999px; padding:2px 9px; }
.hero-title{ margin-top:8px; font-size:17px; font-weight:700; line-height:1.5; }
.duo{ display:flex; align-items:center; justify-content:space-between; margin-top:12px; }
.duo-p{ display:flex; flex-direction:column; align-items:center; gap:4px; width:72px; }
.duo-av{ display:inline-flex; align-items:center; justify-content:center; width:40px; height:40px; border-radius:999px; font-size:12px; font-weight:700; }
.duo-gz{ font-family:${SERIF}; font-size:15px; font-weight:700; }
.duo-k{ font-size:10px; color:var(--t3); }
.ring{ position:relative; width:96px; height:96px; display:flex; flex-direction:column; align-items:center; justify-content:center; }
.ring svg{ position:absolute; inset:0; }
.ring-bg{ fill:none; stroke:var(--surface-2); stroke-width:7; }
.ring-fg{ fill:none; stroke:var(--rel); stroke-width:7; stroke-linecap:round; }
.ring b{ font-size:28px; line-height:1.1; font-variant-numeric:tabular-nums; }
.ring span{ font-size:10px; color:var(--t3); }
.why{ margin-top:6px; }
.why summary{ min-height:44px; display:flex; align-items:center; font-size:12px; color:var(--gold-text); cursor:pointer; }
.dim-k-w{ flex-basis:84px; }
.need{ margin-top:10px; padding-top:10px; border-top:1px solid var(--line); }
.need-tag{ font-size:12px; font-weight:700; color:var(--gold-text); }
.need-row{ display:flex; gap:8px; margin-top:8px; }
.need-row .who{ width:30px; height:30px; font-size:10px; }
.need-row p{ font-size:12.5px; line-height:1.6; color:var(--t1); }
.need-row small{ display:block; margin-top:2px; font-size:11px; line-height:1.6; color:var(--t3); }
.action{ border-color:color-mix(in srgb,var(--rel) 34%,transparent); }
.do-btn{ margin-top:10px; width:100%; min-height:44px; border-radius:12px; border:1px solid var(--rel); background:transparent; color:var(--rel); font-size:13px; font-weight:700; cursor:pointer; }
.do-btn[aria-pressed="true"]{ background:var(--rel); color:#0b0e1a; }
.two{ display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-top:10px; }
.uref{ border-radius:12px; background:var(--palace); border:1px solid var(--palace-line); padding:10px; }
.uref-who{ font-size:11px; color:var(--t2); }
.uref-v{ margin-top:4px; font-size:12px; color:var(--t3); }
.uref-v b{ font-family:${SERIF}; font-size:22px; color:var(--gold-text); }
.uref-s{ margin-top:4px; font-size:10px; line-height:1.6; color:var(--t3); }

/* ═══════════ 第二版：盘是器物，解读是安静的排版 ═══════════ */
.screen{ background:
  radial-gradient(1px 1px at 12% 9%, rgba(237,231,218,.45), transparent 60%),
  radial-gradient(1px 1px at 68% 5%, rgba(237,231,218,.35), transparent 60%),
  radial-gradient(1px 1px at 87% 14%, rgba(237,231,218,.3), transparent 60%),
  radial-gradient(1px 1px at 41% 13%, rgba(237,231,218,.22), transparent 60%),
  radial-gradient(120% 46% at 50% 0%, rgba(34,44,98,.55), transparent 70%); }
.appbar{ padding:16px 16px 8px; }
.ab-title{ font-family:${SERIF}; font-size:22px; letter-spacing:.08em; color:var(--t1); }
.ab-act{ min-height:44px; padding:0 2px 0 14px; border:0; background:none; color:var(--gold-text); font-size:12px; cursor:pointer; }
.meta-strip{ align-items:center; gap:8px; padding:0 16px 10px; }
.meta-strip span{ padding:0; border:0; background:none; font-size:11px; }
.meta-strip i{ width:3px; height:3px; transform:rotate(45deg); background:var(--gold); opacity:.6; }

/* 解读区去掉卡片框：只留菱形标题和一根渐隐线 */
.card{ margin:22px 16px 0; padding:0; border:0; border-radius:0; background:none; }
.card:last-child{ margin-bottom:24px; }
.card-title{ align-items:center; font-family:${SERIF}; font-size:16px; letter-spacing:.06em; }
.card-title::before{ content:''; width:6px; height:6px; flex:0 0 auto; transform:rotate(45deg); background:var(--gold); }
.card-title::after{ content:''; flex:1; height:1px; order:1; background:linear-gradient(90deg, color-mix(in srgb,var(--gold) 34%,transparent), transparent); }
.card-note{ order:2; margin-left:0; }
.sec{ margin-top:26px; font-family:${SERIF}; letter-spacing:.06em; }
.win-p{ font-family:${SERIF}; font-size:13px; }
.tag{ border-color:var(--panel-line); background:none; }

/* 器物框：双线加四角 */
.instrument,.card.pair,.card.hero{ position:relative; border:1px solid color-mix(in srgb,var(--gold) 36%,transparent); border-radius:6px; background:linear-gradient(180deg, rgba(20,27,62,.92), rgba(9,12,28,.92)); box-shadow:0 14px 30px -18px rgba(0,0,0,.9), inset 0 0 0 3px var(--bg), inset 0 0 0 4px color-mix(in srgb,var(--gold) 18%,transparent); }
.instrument::after,.card.pair::after,.card.hero::after{ content:''; position:absolute; inset:-1px; pointer-events:none; --c:var(--gold);
  background:
    linear-gradient(var(--c),var(--c)) 0 0/10px 1.5px, linear-gradient(var(--c),var(--c)) 0 0/1.5px 10px,
    linear-gradient(var(--c),var(--c)) 100% 0/10px 1.5px, linear-gradient(var(--c),var(--c)) 100% 0/1.5px 10px,
    linear-gradient(var(--c),var(--c)) 0 100%/10px 1.5px, linear-gradient(var(--c),var(--c)) 0 100%/1.5px 10px,
    linear-gradient(var(--c),var(--c)) 100% 100%/10px 1.5px, linear-gradient(var(--c),var(--c)) 100% 100%/1.5px 10px;
  background-repeat:no-repeat; }

/* ── 奇门 ── */
.stance{ gap:12px; margin:0 14px 12px; }
.seal{ flex:0 0 auto; display:flex; align-items:center; justify-content:center; width:46px; height:46px; border-radius:5px; font-family:${SERIF}; font-size:17px; font-weight:700; line-height:1.1; letter-spacing:.1em; writing-mode:vertical-rl; border:1.5px solid currentColor; box-shadow:inset 0 0 0 2px var(--bg), inset 0 0 0 3px currentColor; }
.seal-strong{ color:var(--lu); } .seal-steady{ color:var(--ke); } .seal-caution{ color:var(--quan); }
.stance-text{ font-size:12px; line-height:1.65; }
.plink{ font-weight:700; color:var(--gold-text); border-bottom:1px solid color-mix(in srgb,var(--gold) 50%,transparent); }
.instrument{ margin:0 8px; padding:6px; }
.qboard{ grid-auto-rows:126px; gap:1px; margin:0; background:color-mix(in srgb,var(--gold) 20%,var(--bg)); border:1px solid color-mix(in srgb,var(--gold) 20%,var(--bg)); }
.qc{ position:relative; border:0; border-radius:0; background:#0E1330; padding:6px 6px 5px; }
.qc.is-void{ background:linear-gradient(0deg, rgba(120,36,60,.30), transparent 62%), #0E1330; }
.qc.is-value{ background:linear-gradient(180deg, rgba(150,112,38,.34), rgba(92,66,24,.14)), #0E1330; box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--gold) 70%,transparent); }
.qc.is-void{ border:0; box-shadow:none; }
.qc.is-sel{ box-shadow:inset 0 0 0 1.5px var(--violet), inset 0 0 18px color-mix(in srgb,var(--violet) 34%,transparent); }
.qc-name{ display:flex; align-items:center; gap:3px; }
.tri{ fill:var(--gold); opacity:.75; flex:0 0 auto; }
.qc-star{ font-size:13.5px; color:var(--t2); }
.qc-door{ font-size:20px; letter-spacing:.04em; }
.qc-hs{ font-size:25px; }
.qc-es{ font-size:15px; color:var(--t3); }
.qc-center{ position:relative; background:radial-gradient(circle at 50% 50%, rgba(42,54,118,.6), #0B0F26 72%); gap:2px; }
.qc-dial{ position:absolute; inset:0; width:100%; height:100%; fill:none; stroke:color-mix(in srgb,var(--gold) 30%,transparent); stroke-width:1; }
.qc-center>div{ position:relative; }
.qc-ju{ font-size:17px; letter-spacing:.06em; margin-bottom:2px; }
.qc-center .qc-kv,.qc-center .qc-qin,.qc.is-value .qc-name,.qc.is-value .qc-es{ color:var(--t2); }
.big{ display:grid; grid-template-columns:104px 1fr; gap:14px; margin-top:12px; align-items:center; }
.big-stems{ display:grid; grid-template-columns:1fr 1fr; gap:1px; background:var(--panel-line); border:1px solid var(--panel-line); border-radius:8px; overflow:hidden; text-align:center; }
.big-stems>div{ display:flex; flex-direction:column; padding:10px 0; background:var(--palace); }
.big-stems b{ font-family:${SERIF}; font-size:28px; }
.big-stems .hs{ color:var(--gold-text); } .big-stems .es{ color:var(--t2); }
.big-stems span{ font-size:10px; color:var(--t3); }
.big .kv{ margin-top:0; }
.sheet{ border-top-color:color-mix(in srgb,var(--gold) 55%,transparent); background:linear-gradient(180deg, #141A3A, var(--bg2) 46%); }
.sheet-head{ align-items:center; }

/* ── 星盘 ── */
.headline{ margin:4px 24px 16px; text-align:center; font-family:${SERIF}; font-size:18px; line-height:1.75; letter-spacing:.04em; }
.headline::before{ content:'◆'; display:block; font-size:8px; margin-bottom:6px; opacity:.7; }
.three{ gap:0; margin:0 16px 14px; }
.t3{ gap:3px; padding:0 4px; border:0; border-radius:0; background:none; }
.t3+.t3{ border-left:1px solid var(--panel-line); }
.t3-medal{ display:flex; align-items:center; justify-content:center; width:44px; height:44px; border-radius:999px; border:1px solid color-mix(in srgb,var(--gold) 45%,transparent); box-shadow:0 0 0 3px var(--bg), 0 0 0 4px color-mix(in srgb,var(--gold) 16%,transparent); margin-bottom:5px; }
.t3-v{ font-size:16px; }
.wheel-wrap{ margin:0 6px; }
.wheel{ filter:drop-shadow(0 10px 22px rgba(40,56,140,.35)); }
.w-face{ fill:#090D22; }
.w-seg{ fill:#161D45; stroke:color-mix(in srgb,var(--gold) 30%,transparent); stroke-width:.6; }
.w-seg.is-odd{ fill:#111738; }
.w-rim{ fill:none; stroke:color-mix(in srgb,var(--gold) 75%,transparent); stroke-width:1.2; }
.w-rim-2{ fill:none; stroke:color-mix(in srgb,var(--gold) 22%,transparent); }
.w-ring{ fill:none; stroke:color-mix(in srgb,var(--gold) 55%,transparent); }
.w-ring-2{ fill:none; stroke:color-mix(in srgb,var(--gold) 24%,transparent); }
.w-core{ fill:#0C1130; stroke:color-mix(in srgb,var(--gold) 34%,transparent); }
.w-scale{ stroke:color-mix(in srgb,var(--gold) 55%,transparent); stroke-width:.7; }
.w-cusp{ stroke:color-mix(in srgb,var(--gold) 34%,transparent); }
.w-axis{ stroke:var(--gold); stroke-width:1.1; opacity:.85; }
.w-axis-far{ opacity:.3; }
.w-axis-pill{ fill:#0C1130; stroke:color-mix(in srgb,var(--gold) 60%,transparent); }
.w-leader{ fill:none; stroke-width:.9; opacity:.55; }
.w-disc{ fill:#090D22; }
.w-disc.is-sel{ stroke:var(--violet); stroke-width:1.6; fill:color-mix(in srgb,var(--violet) 24%,#090D22); }
.w-asp{ opacity:.9; stroke-width:1.1; }
.w-on{ opacity:1; stroke-width:1.8; } .w-off{ opacity:.12; }
.board-hint .key{ display:inline-block; width:12px; height:0; border-top:2px solid; vertical-align:middle; margin-right:3px; }
.key-hard{ border-color:var(--ji)!important; } .key-soft{ border-color:var(--gold)!important; } .key-dash{ border-top-style:dashed!important; border-color:var(--gold)!important; }
.plist{ margin:14px 16px 0; border:0; border-radius:0; background:none; border-top:1px solid var(--panel-line); }
.prow{ padding:0 2px; }
.pdisc{ box-shadow:0 0 8px rgba(174,198,246,.22); }
.pname{ font-family:${SERIF}; font-size:13px; }
.acc{ margin-top:14px; padding:14px; border:1px solid var(--panel-line); border-radius:10px; background:rgba(12,17,40,.6); }
.acc .card-title{ flex:1; }
.acc .card-title::after{ display:none; }
.acc+.card:not(.acc){ margin-top:26px; }

/* ── 合盘 ── */
.card.pair{ margin:4px 12px 0; padding:14px 12px 16px; }
.ptable{ position:relative; }
.ptable>*{ position:relative; z-index:1; }
.ptable>.day-col{ z-index:0; grid-column:4; grid-row:1 / span 3; align-self:stretch; border-radius:999px; background:linear-gradient(180deg, color-mix(in srgb,var(--gold) 22%,transparent), color-mix(in srgb,var(--gold) 8%,transparent)); border:1px solid color-mix(in srgb,var(--gold) 45%,transparent); }
.ph{ padding-top:3px; }
.gz{ flex-direction:column; align-items:center; gap:0; padding:4px 0; border:0; background:none; font-size:22px; line-height:1.2; }
.ptable>.gz+.gz{ border-left:0; }
.ptable>.who{ justify-self:center; width:36px; height:36px; }
.mirror{ height:20px; grid-template-columns:30px 1fr 24px 1fr 30px; }
.mt{ height:8px; border-radius:2px; }
.mk-el{ font-size:13px; }
.rel-tabs{ gap:0; margin:12px 12px 0; padding:0; border:1px solid var(--panel-line); border-radius:12px; background:var(--bg2); overflow:hidden; box-shadow:0 0 0 12px var(--bg); clip-path:inset(-12px -12px 0 -12px round 0); }
.rel-tabs button{ border:0; border-radius:0; background:none; font-family:${SERIF}; font-size:14px; letter-spacing:.1em; }
.rel-tabs button[aria-selected="true"]{ background:linear-gradient(180deg, transparent, color-mix(in srgb,var(--rel) 20%,transparent)); box-shadow:inset 0 -2px 0 var(--rel); }
.focus{ margin:10px 0 0; padding:0 12px; }
.focus-row{ flex-wrap:wrap; overflow:visible; gap:4px; }
.focus-chip{ background:none; border-color:var(--panel-line); }
.card.hero{ margin:12px 12px 0; padding:16px 14px 6px; text-align:center; }
.eyebrow{ border:0; font-family:${SERIF}; letter-spacing:.2em; }
.eyebrow::before,.eyebrow::after{ content:'—'; margin:0 6px; opacity:.5; }
.hero-title{ font-family:${SERIF}; font-size:18px; letter-spacing:.04em; margin-top:4px; }
.hero .card-text,.hero .why{ text-align:left; }
.duo{ justify-content:space-between; margin-top:10px; }
.duo-p{ width:68px; }
.duo-av{ width:34px; height:34px; }
.duo-gz{ font-size:19px; }
.ring,.ring svg{ width:128px; height:128px; }
.ring b{ font-family:${SERIF}; font-size:38px; }
.tk{ stroke:var(--surface-2); stroke-width:2; }
.tk-on{ stroke:var(--rel); stroke-width:2; }
.ring-in{ fill:none; stroke:color-mix(in srgb,var(--rel) 30%,transparent); }
.dim2{ padding:10px 0; border-bottom:1px solid var(--line); }
.dim2:last-child{ border-bottom:0; }
.dim2-h{ display:flex; align-items:center; justify-content:space-between; }
.dim2-k{ font-family:${SERIF}; font-size:13.5px; font-weight:700; }
.dim2 p{ margin-top:4px; font-size:12px; line-height:1.65; color:var(--t2); }
.uref{ background:none; border-radius:8px; }
.do-btn{ border-radius:8px; }
.need-tag{ font-family:${SERIF}; font-size:13px; }

/* ── 第三轮：降噪与节奏 ── */
.scroll{ padding-bottom:30px; }
.screen::after{ content:''; position:absolute; left:0; right:0; bottom:0; height:30px; z-index:4; pointer-events:none; background:linear-gradient(transparent, var(--bg) 78%); }
.pdisc{ width:28px; height:28px; border:1px solid color-mix(in srgb,var(--pc) 45%,transparent); background:color-mix(in srgb,var(--pc) 9%,transparent); box-shadow:none; }
.pname{ flex-basis:44px; }

/* 生活切面 */
.acc{ margin:0 16px; padding:0; border:0; border-radius:0; background:none; border-bottom:1px solid var(--panel-line); }
.sec+.acc{ margin-top:8px; border-top:1px solid var(--panel-line); }
.acc summary{ justify-content:flex-start; gap:12px; min-height:52px; margin:0; }
.acc-no{ display:flex; align-items:center; justify-content:center; width:24px; height:24px; font-family:${SERIF}; font-size:12px; color:var(--gold-text); border:1px solid color-mix(in srgb,var(--gold) 45%,transparent); border-radius:3px; }
.acc-title{ flex:1; font-family:${SERIF}; font-size:15px; font-weight:700; letter-spacing:.05em; }
.chev{ width:7px; height:7px; border-right:1.5px solid var(--t3); border-bottom:1.5px solid var(--t3); transform:rotate(45deg); margin:0 4px 4px 0; }
.acc[open] .chev{ transform:rotate(225deg); margin-bottom:-4px; }
.acc[open]>:last-child{ margin-bottom:14px; }

/* 奇门 */
.qc>*{ position:relative; z-index:1; }
.mk{ border:0; padding:0 1px; font-family:${SERIF}; font-size:11px; }
.mk-gold{ padding:0 3px; border-radius:2px; color:#1d1503; background:var(--gold); font-weight:700; }
.mk-rose{ color:var(--ji); } .mk-violet{ color:var(--violet); } .mk-dim{ color:var(--t2); }
.qc-marks{ gap:4px; }
.card .plink{ border-bottom:0; font-weight:600; }
.card .dots{ list-style:none; padding-left:0; }
.card .dots li{ position:relative; padding-left:14px; margin-top:9px; }
.card .dots li::before{ content:''; position:absolute; left:1px; top:.68em; width:4px; height:4px; transform:rotate(45deg); background:var(--gold); }
.card .dots-warn li::before{ background:var(--ji); }
.card .card-text{ margin-top:12px; }
.tl{ list-style:none; margin-top:14px; }
.tl li{ position:relative; display:flex; gap:12px; padding-bottom:18px; }
.tl li:not(:last-child)::before{ content:''; position:absolute; left:17px; top:36px; bottom:0; width:1px; background:color-mix(in srgb,var(--gold) 30%,transparent); }
.tl-zhi{ flex:0 0 36px; height:36px; display:flex; align-items:center; justify-content:center; border-radius:999px; font-family:${SERIF}; font-size:17px; font-weight:700; color:var(--gold-text); border:1px solid color-mix(in srgb,var(--gold) 55%,transparent); }
.tl-when{ font-family:${SERIF}; font-size:13.5px; font-weight:700; }
.tl-k{ font-size:11px; color:var(--t3); margin-top:1px; }
.tl p{ font-size:12.5px; line-height:1.7; color:var(--t2); margin-top:6px; }

/* 合盘 */
.ptable>.who,.duo-av{ background:transparent; border:1.5px solid currentColor; font-family:${SERIF}; }
.me{ color:var(--ke); background:transparent; } .ta{ color:var(--ji); background:transparent; }
.ptable>.day-col{ background:color-mix(in srgb,var(--gold) 9%,transparent); border-color:color-mix(in srgb,var(--gold) 34%,transparent); border-radius:8px; }
.focus-chip{ position:relative; isolation:isolate; flex:1 0 auto; border:0; background:none; padding:0 8px; font-size:11.5px; }
.focus-chip::before{ content:''; position:absolute; inset:7px 0; z-index:-1; border-radius:999px; border:1px solid var(--panel-line); }
.focus-chip[aria-pressed="true"]::before{ border-color:var(--violet); background:color-mix(in srgb,var(--violet) 14%,transparent); }
.need{ border-top:0; margin-top:16px; padding-top:0; }
.need-tag{ display:flex; align-items:center; gap:10px; }
.need-tag::after{ content:''; flex:1; height:1px; background:var(--line); }
.need-row{ display:block; margin-top:10px; padding-left:12px; border-left:2px solid; }
.need-row.is-me{ border-color:var(--ke); } .need-row.is-ta{ border-color:var(--ji); }
.need-who{ display:block; font-size:10px; font-weight:700; margin-bottom:2px; }
.is-me .need-who{ color:var(--ke); } .is-ta .need-who{ color:var(--ji); }
.hero-line{ margin-top:14px; font-family:${SERIF}; font-size:14.5px; line-height:1.85; text-align:left; color:var(--t1); }
.facts{ display:flex; align-items:center; gap:12px; margin-top:12px; padding:10px 0; border-top:1px solid color-mix(in srgb,var(--rel) 24%,transparent); border-bottom:1px solid color-mix(in srgb,var(--rel) 24%,transparent); text-align:left; }
.facts>div{ display:flex; flex-direction:column; align-items:center; flex:0 0 52px; border-right:1px solid var(--line); padding-right:10px; }
.facts b{ font-family:${SERIF}; font-size:22px; color:var(--gold-text); line-height:1.1; }
.facts span{ font-size:10px; color:var(--t3); white-space:nowrap; }
.facts ul{ list-style:none; font-size:12px; line-height:1.65; color:var(--t2); }
.hero-hint{ margin-top:10px; font-size:12px; line-height:1.7; text-align:left; color:var(--t2); }
.why{ margin-top:2px; }

/* ── 第四轮 ── */
.is-scrolled .appbar{ padding:6px 16px; border-bottom:1px solid var(--panel-line); }
.is-scrolled .ab-title{ font-size:16px; }
.is-scrolled .ab-sub,.is-scrolled .meta-strip{ display:none; }
.w-planet{ filter:drop-shadow(0 0 2.5px color-mix(in srgb, currentColor 55%, transparent)); }
.wheel .w-deg{ fill:var(--t1); font-size:10px; }
.w-leader{ opacity:.5; stroke-width:.8; }
/* 行动建议序号与生活切面编号同一套 */
.card .nums{ list-style:none; padding-left:0; counter-reset:n; }
.card .nums li{ position:relative; counter-increment:n; padding-left:32px; margin-top:12px; }
.card .nums li::before{ content:counter(n, cjk-ideographic); position:absolute; left:0; top:1px; width:20px; height:20px; display:flex; align-items:center; justify-content:center; font-family:${SERIF}; font-size:11px; color:var(--gold-text); border:1px solid color-mix(in srgb,var(--gold) 45%,transparent); border-radius:3px; }
.more summary{ display:flex; align-items:center; gap:8px; min-height:44px; margin-top:4px; font-size:12px; color:var(--gold-text); cursor:pointer; list-style:none; }
.more summary::-webkit-details-marker{ display:none; }
.more summary::after{ content:''; width:6px; height:6px; border-right:1.5px solid; border-bottom:1.5px solid; transform:rotate(45deg) translateY(-2px); }
.more[open] summary::after{ transform:rotate(225deg); }
.more .card-text:first-of-type{ margin-top:0; }
.sec{ display:flex; align-items:center; gap:8px; font-size:16px; }
.sec::before{ content:''; width:6px; height:6px; flex:0 0 auto; transform:rotate(45deg); background:var(--gold); }
.sec::after{ content:''; flex:1; height:1px; background:linear-gradient(90deg, color-mix(in srgb,var(--gold) 34%,transparent), transparent); }

.qc>.qc-dial{ position:absolute; z-index:0; }

/* ── 紫微 ── */
.zframe{ margin:0 6px; padding:4px; }
.zgrid{ position:relative; display:grid; grid-template-columns:repeat(4,1fr); grid-template-rows:repeat(4,96px); gap:1px; background:color-mix(in srgb,var(--gold) 20%,var(--bg)); border:0; }
.zp{ position:relative; z-index:1; display:flex; flex-direction:column; overflow:hidden; padding:4px 5px; background:#0E1330; }
.zp.pc-ming{ background:linear-gradient(180deg, rgba(150,112,38,.34), rgba(92,66,24,.14)), #0E1330; box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--gold) 70%,transparent); }
.zp.is-related{ box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--gold) 50%,transparent); }
.zp.is-active{ box-shadow:inset 0 0 0 1.5px var(--violet), inset 0 0 18px color-mix(in srgb,var(--violet) 34%,transparent); }
.zp.pc-ming .pc-name{ color:var(--gold-text); }
.ztri{ position:absolute; inset:0; width:100%; height:100%; z-index:1; pointer-events:none; }
.ztri-bg{ fill:#0B0F27; }
.ztri polygon{ fill:color-mix(in srgb,var(--gold) 5%,transparent); stroke:color-mix(in srgb,var(--gold) 34%,transparent); stroke-width:1; }
.ztri circle{ fill:var(--gold); }
.zc{ position:relative; z-index:2; grid-column:2 / span 2; grid-row:2 / span 2; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:5px; text-align:center; text-shadow:0 0 4px #0B0F27, 0 0 4px #0B0F27, 0 0 8px #0B0F27; }
.zc-name{ font-family:${SERIF}; font-size:13px; font-weight:700; letter-spacing:.1em; }
.zc-date{ font-size:10px; line-height:1.6; color:var(--t2); font-variant-numeric:tabular-nums; }
.zc-ju{ font-family:${SERIF}; font-size:20px; font-weight:700; letter-spacing:.2em; color:var(--gold-text); margin:2px 0 0 .2em; }
.zc-lords{ font-size:10px; color:var(--t3); }
.zc-lords b{ font-family:${SERIF}; font-size:12.5px; color:var(--t1); }
.zc-sihua{ display:grid; grid-template-columns:auto auto; gap:4px; margin-top:3px; text-shadow:none; }
.zc-sihua .sh-chip{ background:#0E1330; font-size:11px; }
.pros{ display:grid; grid-template-columns:1fr 1fr; margin-top:14px; border-top:1px solid var(--panel-line); }
.pros>div{ padding:10px 10px 0 0; }
.pros>div+div{ padding:10px 0 0 12px; border-left:1px solid var(--panel-line); }
.pros-k{ font-family:${SERIF}; font-size:12px; font-weight:700; color:var(--lu); }
.is-tip .pros-k{ color:var(--gold-text); }
.pros p{ margin-top:6px; font-size:12px; line-height:1.6; color:var(--t2); }
.geju{ margin-top:16px; padding-left:12px; border-left:2px solid color-mix(in srgb,var(--gold) 55%,transparent); }
.geju-h{ display:flex; flex-direction:column; gap:2px; }
.geju-name{ font-family:${SERIF}; font-size:17px; font-weight:700; letter-spacing:.1em; color:var(--gold-text); }
.geju-src{ font-size:10px; color:var(--t3); }
.geju p{ margin-top:7px; font-size:12.5px; line-height:1.7; color:var(--t2); }
.geju p.geju-break{ color:var(--t3); }
.geju-palaces{ display:flex; gap:14px; margin-top:9px; font-size:12px; }
.zs-major{ display:flex; gap:22px; margin-top:14px; }
.zs-major div{ display:flex; align-items:baseline; gap:5px; }
.zs-major b{ font-family:${SERIF}; font-size:26px; }
.zs-major span{ font-size:11px; }
.zs-list{ display:grid; grid-template-columns:auto 1fr; gap:9px 12px; margin-top:12px; }
.zs-list dt{ font-size:10.5px; color:var(--t3); padding-top:2px; }
.zs-list dd{ display:flex; flex-wrap:wrap; gap:3px 10px; font-family:${SERIF}; font-size:13px; }

/* ── 八字 ── */
.bz{ margin:0 8px; padding:12px 8px 14px; }
.bz-grid{ display:grid; grid-template-columns:28px repeat(4,1fr); row-gap:4px; align-items:center; justify-items:center; }
.bz-grid>*{ position:relative; z-index:1; }
.bz-grid>.bz-day{ z-index:0; align-self:stretch; justify-self:stretch; margin:-4px 3px -6px; border-radius:6px; background:linear-gradient(180deg, color-mix(in srgb,var(--gold) 15%,transparent), color-mix(in srgb,var(--gold) 4%,transparent)); border:1px solid color-mix(in srgb,var(--gold) 40%,transparent); }
.bz-k{ font-size:10px; color:var(--t3); }
.bz-label{ font-size:11px; color:var(--t3); padding:2px 0; }
.bz-god{ font-family:${SERIF}; font-size:12.5px; color:var(--t1); }
.bz-gz{ font-family:${SERIF}; font-size:36px; font-weight:700; line-height:1.18; text-shadow:0 0 14px color-mix(in srgb,currentColor 34%,transparent); }
.bz-hid{ align-self:start; display:flex; flex-direction:column; align-items:center; gap:2px; margin-top:6px; padding-top:7px; width:80%; border-top:1px solid var(--line); font-size:10px; color:var(--t3); }
.bz-hid b{ font-family:${SERIF}; font-size:13px; margin-right:4px; }
.bz-hid .hid-main{ color:var(--t2); }
.bz-sound{ font-size:10px; color:var(--t3); margin-top:4px; }
.bz-grid>.bz-k:nth-of-type(5){ align-self:start; margin-top:14px; }
.wx{ position:relative; display:grid; grid-template-columns:repeat(5,1fr); margin-top:14px; }
.wx-ref{ position:absolute; left:4px; right:4px; height:0; border-top:1px dashed color-mix(in srgb,var(--gold) 55%,transparent); z-index:1; }
.wx-col{ display:flex; flex-direction:column; align-items:center; gap:6px; }
.wx-v{ font-size:11px; color:var(--t2); font-variant-numeric:tabular-nums; }
.wx-tube{ position:relative; width:10px; height:84px; border-radius:5px; background:var(--surface-1); box-shadow:inset 0 0 0 1px var(--line); }
.wx-tube i{ position:absolute; left:0; right:0; bottom:0; border-radius:5px; background:linear-gradient(180deg, var(--c), color-mix(in srgb,var(--c) 35%,#0B0F27)); box-shadow:0 0 10px color-mix(in srgb,var(--c) 30%,transparent); }
.wx-k{ font-family:${SERIF}; font-size:15px; line-height:21px; font-weight:700; color:var(--c); }
.card .bar-track{ height:4px; }
.card .bar-fill{ box-shadow:0 0 8px color-mix(in srgb,var(--c) 30%,transparent); }
.card .bars{ margin-top:14px; gap:10px; }
.geju-row{ display:flex; flex-wrap:wrap; gap:8px; margin-top:16px; }
.geju-row span{ font-family:${SERIF}; font-size:12px; letter-spacing:.08em; color:var(--gold-text); padding:5px 10px; border:1px solid color-mix(in srgb,var(--gold) 40%,transparent); border-radius:3px; }
.dy{ display:flex; overflow-x:auto; margin-top:14px; scrollbar-width:none; }
.dy::-webkit-scrollbar{ display:none; }
.dy-i{ flex:0 0 58px; display:flex; flex-direction:column; align-items:center; gap:5px; padding:6px 0; border-radius:6px; }
.dy-age,.dy-year{ font-size:10px; color:var(--t3); font-variant-numeric:tabular-nums; }
.dy-dot{ position:relative; align-self:stretch; height:9px; }
.dy-dot::before{ content:''; position:absolute; left:0; right:0; top:4px; height:1px; background:color-mix(in srgb,var(--gold) 34%,transparent); }
.dy-dot::after{ content:''; position:absolute; left:50%; top:1.5px; width:6px; height:6px; margin-left:-3px; transform:rotate(45deg); background:var(--bg); border:1px solid color-mix(in srgb,var(--gold) 70%,transparent); box-sizing:border-box; }
.dy-gz{ display:flex; flex-direction:column; align-items:center; font-family:${SERIF}; font-size:19px; line-height:1.2; }
.dy-i.is-on{ background:linear-gradient(180deg, color-mix(in srgb,var(--gold) 16%,transparent), color-mix(in srgb,var(--gold) 4%,transparent)); box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--gold) 55%,transparent); }
.dy-i.is-on .dy-dot::after{ background:var(--gold); }
.dy-i.is-on .dy-age,.dy-i.is-on .dy-year{ color:var(--t1); }
.tone{ margin:30px 16px 0; text-align:center; }
.tone-tag{ font-family:${SERIF}; font-size:11px; letter-spacing:.3em; color:var(--t3); }
.tone-head{ margin-top:10px; font-family:${SERIF}; font-size:20px; font-weight:700; line-height:1.75; letter-spacing:.04em; color:var(--gold-text); }
.tone .card-text{ text-align:left; margin-top:12px; }
.tone+.card{ margin-top:28px; }

/* 格局是静态结论，用菱形分隔的文字，不做成按钮模样 */
.geju-row{ gap:0; align-items:center; }
.geju-row span{ padding:0; border:0; font-size:13px; }
.geju-row span+span::before{ content:''; display:inline-block; width:4px; height:4px; margin:0 12px 2px; transform:rotate(45deg); background:var(--gold); opacity:.6; }
/* 档位徽章改细描边，五页统一 */
.dim-lv,.lv-strong,.lv-good,.lv-steady,.lv-caution,.lv-weak{ background:transparent; }
.dim-lv{ border-radius:3px; font-size:11px; font-family:${SERIF}; letter-spacing:.08em; }
.lv-strong{ color:var(--lu); } .lv-good{ color:var(--lv-good,#5EEAD4); } .lv-steady{ color:var(--ke); } .lv-caution{ color:var(--quan); } .lv-weak{ color:var(--ji); }
/* 大运横滑：右缘渐隐提示还有内容 */
.dy{ -webkit-mask-image:linear-gradient(90deg,#000 calc(100% - 34px),transparent); mask-image:linear-gradient(90deg,#000 calc(100% - 34px),transparent); }
.tone-head{ line-height:1.6; }
.ztri polygon{ stroke:color-mix(in srgb,var(--gold) 26%,transparent); }
.zp.pc-ming .pc-age,.zp.pc-ming .st-minor,.zp.pc-ming .st-adj,.zc-lords{ color:var(--t2); }
.zp .pc-age,.zp .bri,.zp .st-more{ font-size:10px; }
.zp .pg{ font-size:10px; padding:1px; }
.zp .pc-top{ gap:2px; }
.zp{ padding-left:4px; padding-right:4px; }
.zp .pc-name{ padding-left:6px; }
.sh-chip i{ font-size:10px; }
.zp .st-major{ font-size:12px; letter-spacing:0; }
.ztri polygon{ stroke:color-mix(in srgb,var(--gold) 42%,transparent); }
.w-leader{ opacity:.38; }
`;
}
