// 五个模块复用原版盘面、图例和解读顺序，数据都来自当前记录。
const esc = e;
const classicSection = (title, content) =>
  `<section class="card"><h2 class="card-title">${title}</h2>${content}</section>`;
const years = (r) =>
  classicSection(
    '流年',
    join(r.timeline, (t) => fold(`${t.year}　${e(t.title)}`, notes([t.summary]) + words(t.detail)))
  );
const STAR_COLORS_NIGHT = {
  紫微: '#c4b5fd',
  天府: '#6ee7b7',
  武曲: '#93c5fd',
  太阳: '#fcd34d',
  太阴: '#a5b4fc',
  天机: '#5eead4',
  天同: '#86efac',
  廉贞: '#fda4af',
  贪狼: '#fdba74',
  巨门: '#cbd5e1',
  天相: '#7dd3fc',
  天梁: '#bef264',
  七杀: '#fca5a5',
  破军: '#f0abfc',
};
const BRI_NIGHT = {
  庙: '#34d399',
  旺: '#6ee7b7',
  得: '#7dd3fc',
  利: '#a5b4fc',
  平: '#94a3b8',
  不: '#f87171',
  陷: '#fb7185',
  闲: '#fbbf24',
};
const STEM_ELEMENT = {
  甲: 'wood',
  乙: 'wood',
  丙: 'fire',
  丁: 'fire',
  戊: 'earth',
  己: 'earth',
  庚: 'metal',
  辛: 'metal',
  壬: 'water',
  癸: 'water',
};

const SIHUA = {
  lu: { label: '禄', full: '化禄' },
  quan: { label: '权', full: '化权' },
  ke: { label: '科', full: '化科' },
  ji: { label: '忌', full: '化忌' },
};
const TEN_GOD_DOMAIN = {
  比肩: 'self',
  劫财: 'self',
  食神: 'expr',
  伤官: 'expr',
  正财: 'wealth',
  偏财: 'wealth',
  正官: 'order',
  七杀: 'order',
  正印: 'res',
  偏印: 'res',
};
const LEVEL_LABEL = { strong: '强', good: '良', steady: '平', caution: '需留意', weak: '弱' };
const BRANCH_CELL = {
  巳: [1, 1],
  午: [2, 1],
  未: [3, 1],
  申: [4, 1],
  辰: [1, 2],
  酉: [4, 2],
  卯: [1, 3],
  戌: [4, 3],
  寅: [1, 4],
  丑: [2, 4],
  子: [3, 4],
  亥: [4, 4],
};

const SIGN_CN = Object.fromEntries(zodiacs.map((s, i) => [s, zNames[i]]));
const ASPECT_CN = aspects;
/** 十星体主色（DESIGN.md 2.4 表） */
const PLANET_COLOR = {
  sun: '#F5D491',
  moon: '#C9E4F5',
  mercury: '#C4B5FD',
  venus: '#F6C3D8',
  mars: '#F6A89D',
  jupiter: '#F3D9A8',
  saturn: '#D8CEB0',
  uranus: '#9BD8D3',
  neptune: '#AEC6F6',
  pluto: '#CDB4E8',
};

const BRANCH_EL = {
  子: 'water',
  丑: 'earth',
  寅: 'wood',
  卯: 'wood',
  辰: 'earth',
  巳: 'fire',
  午: 'fire',
  未: 'earth',
  申: 'metal',
  酉: 'metal',
  戌: 'earth',
  亥: 'water',
};
const glyph = (name, size, color, extra = '', weight = 2.1) => {
  const [paths, dots = []] = glyphs[name];
  return `<svg ${extra} width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="${weight}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths.map((d) => `<path d="${d}"/>`).join('')}${dots.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${color}" stroke="none"/>`).join('')}</svg>`;
};

function chartHeader(rec, ro) {
  const {
    m,
    f,
    payload: { r, correct: t, facts, chart },
  } = rec;
  const p = f.me,
    name = e(p.name || '本人'),
    cityName = shortCity(p.city);
  let sub = '',
    items = [];
  if (m < 2) {
    const solar = p.cal === 'solar' ? p.date : convert(p.date, 'lunar');
    const changed = iso(solar) !== iso(t) || branch(p.time) !== branch(clock(t));
    sub =
      m === 0
        ? `${name} · ${dateLabel(solar, 'solar')} ${p.time} · ${p.sex === 'male' ? '乾造' : '坤造'}`
        : `${name} · ${chart.solarDate} ${chart.time}`;
    if (m === 0) {
      const lunar = convert(t, 'solar');
      items.push(
        `农历 ${iso(solar) === iso(t) ? r.profile.lunarText.replace(/^农历/, '').replace(/..时$/, '') : dateLabel(lunar, 'lunar')}${r.baziBasis.pillars[3].name}时`
      );
      if (cityName) items.push(cityName);
    }
    if (!p.city) items.push('未做真太阳时校正');
    if (changed) items.push(correction(p, t));
  } else if (m === 2) {
    const meta = r.baseResult.chartMeta;
    sub = `${cats[f.category]} · ${f.q.date} ${f.q.time} ${shortCity(f.q.city)}`;
    items = [
      meta.dun + meta.ju,
      methods[f.juMethod],
      '值符' + meta.valueSymbol,
      '值使' + meta.valueDoor,
    ];
  } else if (m === 3) {
    sub = `${name} · ${iso(p.date)} ${textTime(f)} ${cityName}`;
    items =
      facts.dataCompleteness === 'with-houses'
        ? ['含宫位完整盘', '回归黄道', facts.houseSystem === 'placidus' ? '普拉西德宫位' : '整宫制']
        : ['无宫位', '仅展示稳定信息', topics[f.topic]];
  } else sub = `${name} × ${e(f.other.name || '对方')} · 双方资料完整`;
  const actions = ro
    ? blocked(m)
      ? ''
      : btn('again', '重新排', 'ab-act')
    : btn('edit', m === 2 ? '改时间' : '改资料', 'ab-act') + btn('history', '历史', 'ab-act');
  return `<div class="appbar">${ro ? ib('back', 'back', '返回') : ''}${btn('detail:info', `<span class="ab-title">${ro ? modules[m] + '记录 · 只读' : titles[m]}</span><span class="ab-sub">${sub}</span>`, 'ab-l')}<div class="ab-actions">${actions}</div></div>${items.length ? `<div class="meta-strip meta">${join(items, (i) => `<span>${i}</span>`).replaceAll('</span><span>', '</span><i></i><span>')}</div>` : ''}`;
}
function result(rec, ro) {
  const m = rec.m,
    content = [bazi, ziwei, qimen, astrology, pair][m](rec.payload, rec.f);
  return (
    chartHeader(rec, ro) +
    body(
      `<div class="resultbody">${content}${hint('仅供传统文化参考。', 'mid bottomnote')}${btn('top', '回到盘面', 'secondary')}</div>`,
      'result r' + m
    ) +
    (ro ? '' : nav())
  );
}
function bazi({ r: bazi }) {
  const bb = bazi.baziBasis;
  const at = (r, c) => `style="grid-area:${r}/${c}"`;

  function bzTable() {
    const rows = ['十神', '天干', '地支', '藏干', '纳音'];
    return `
    <div class="instrument bz pillars" >
      <div class="bz-grid">
        <span class="bz-day" style="grid-area:1/4/7/5" aria-hidden="true"></span>
        ${rows.map((r, i) => `<span class="bz-k" ${at(i + 2, 1)}>${r}</span>`).join('')}
        ${bb.pillars
          .map((p, i) => {
            const c = i + 2;
            return `<button type="button" class="pillar-hit" data-a="detail:pillar:${i}" aria-label="${p.label} ${p.name}，查看详情" style="grid-area:1/${c}/7/${c + 1}"></button><span class="bz-label" ${at(1, c)}>${p.label}</span>
          <span class="bz-god" ${at(2, c)}>${p.label === '日柱' ? '日主' : esc(p.stemTenGod)}</span>
          <span class="bz-gz" style="grid-area:3/${c};color:var(--el-${p.stemElement})">${esc(p.stem)}</span>
          <span class="bz-gz" style="grid-area:4/${c};color:var(--el-${p.branchElement})">${esc(p.branch)}</span>
          <span class="bz-hid" ${at(5, c)}>${p.hiddenStems.map((h) => `<span class="hid-${h.type}"><b style="color:var(--el-${h.element})">${esc(h.stem)}</b>${esc(h.tenGod)}</span>`).join('')}</span>
          <span class="bz-sound" ${at(6, c)}>${esc(p.sound)}</span>`;
          })
          .join('')}
      </div>
    </div>`;
  }

  function bzMain() {
    const els = bazi.elements;
    const leaders = [...els].sort((a, b) => b.value - a.value).slice(0, 2);
    const balance =
      leaders[0].value - leaders[1].value <= 1
        ? bazi.balanceInsight.tooltip.replace(
            /全局以.气最显眼/,
            '本盘以' + leaders.map((x) => x.label + ' ' + x.value + '%').join('、') + '居前'
          )
        : bazi.balanceInsight.tooltip;
    const top = Math.max(30, ...els.map((e) => e.value));
    const gods = bazi.tenGods.filter((g) => g.value > 0);
    const godTop = Math.max(25, ...gods.map((g) => g.value));
    return `
    ${bzTable()}
    <section class="card" id="read">
      <h2 class="card-title">五行分布<span class="card-note">虚线 = 均分 20%</span></h2>
      <div class="wx"><em class="wx-ref" style="bottom:${(20 / top) * 84 + 27}px"></em>${els.map((e, i) => `<button data-a="detail:element:${i}" class="wx-col" style="--c:var(--el-${e.key})"><span class="wx-v">${e.value}%</span><span class="wx-tube"><i style="height:${(e.value / top) * 100}%"></i></span><span class="wx-k">${e.label}</span></button>`).join('')}</div>
      <p class="card-text">${esc(balance)}<span class="card-text-dim"> 各项独立取整，合计 ${els.reduce((n, a) => n + a.value, 0)}%。</span></p>
    </section>
    <section class="card">
      <h2 class="card-title">十神分布<span class="card-note">占全盘比重</span></h2>
      <div class="bars">${gods.map((g) => `<div class="bar-row"><span class="bar-k" style="--c:var(--god-${TEN_GOD_DOMAIN[g.label] || 'self'})">${esc(g.label)}</span><span class="bar-track"><span class="bar-fill" style="--c:var(--god-${TEN_GOD_DOMAIN[g.label] || 'self'});width:${(g.value / godTop) * 100}%"></span></span><span class="bar-v">${g.value}%</span></div>`).join('')}</div>
      <div class="geju-row">${bazi.patternHighlights.map((x) => `<span>${esc(x.label)}</span>`).join('')}</div>
    </section>
    <section class="card">
      <h2 class="card-title">大运<span class="card-note">虚岁 · ${bb.childLimit.forward ? '顺行' : '逆行'} · 左右滑动</span></h2>
      <div class="dy decades">${bb.decadeFortunes
        .map(
          (d, i) => `
        <button data-a="detail:decade:${i}" class="dy-i${d.active ? ' is-on' : ''}"><span class="dy-age">${d.startAge}–${d.endAge}</span><span class="dy-dot"></span><span class="dy-gz"><b style="color:var(--el-${STEM_ELEMENT[d.name[0]]})">${d.name[0]}</b><b style="color:var(--el-${BRANCH_EL[d.name[1]]})">${d.name[1]}</b></span><span class="dy-year">${d.startYear}</span></button>`
        )
        .join('')}
      </div>
<p class="card-text card-text-dim">实际交运于 ${esc(bb.childLimit.endTime.text)}。</p>
    </section>
    <section class="tone">
      <span class="tone-tag">${esc(bazi.coreTone.tag)}</span>
      <p class="tone-head">${esc(bazi.coreTone.headline).replace('，', '，<br>')}</p>
      <p class="card-text">${esc(bazi.coreTone.description)}</p>
    </section>
    <section class="card">
      <h2 class="card-title">五维档位</h2>
      ${bazi.lifeDimensions.map((d) => `<div class="dim2"><div class="dim2-h"><span class="dim2-k">${esc(d.label)}</span><span class="dim-lv lv-${d.level}">${esc(LEVEL_LABEL[d.level] || d.level)}</span></div><p>${esc(d.summary)}</p></div>`).join('')}
    </section>`;
  }

  const b = bb,
    r = bazi,
    a = bb.analysis,
    x = b.childLimit.duration;
  return (
    bzMain() +
    classicSection(
      '命局解读',
      fold(
        '旺衰与格局',
        group('日主得令、得地、得势', [
          ['deLing', 'deDi', 'deShi'].map((k) => (a.strength[k] ? '是' : '否')).join(' · '),
        ]) +
          notes([a.structure.formation, a.useful.method]) +
          join(r.patternHighlights, (h) => group(h.label, h.tooltip))
      ) +
        fold(
          '干支关系与神煞',
          notes(a.relations?.map((v) => v.text)) +
            group('空亡', a.voidBranches?.join('、')) +
            join(b.shenShaNotes, (n) => group(n.name + ' · ' + n.title, [n.body, n.action]))
        ) +
        fold(
          '排盘依据',
          group(
            '节气',
            Object.values(b.solarTerms).map((v) => v.name + ' · ' + v.solarTime.text)
          ) +
            group('十二长生', a.dayMasterStages.join('　')) +
            group(
              '起运',
              `出生后 ${x.years} 年 ${x.months} 个月 ${x.days} 天交运 · ${b.childLimit.forward ? '顺排' : '逆排'}，${b.childLimit.endTime.text} 起。`
            )
        )
    ) +
    classicSection(
      '十神与生活',
      join(r.tenGods, (g) => fold(e(g.label) + ' · ' + g.value + '%', notes([g.tooltip]))) +
        join(r.tenGodDomains, (d) =>
          fold(e(d.label), notes([d.description, d.positive, d.negative]))
        )
    ) +
    classicSection('五项解读', reportModules(r.modules)) +
    years(r)
  );
}
function ziwei({ r: zr, chart: ziwei, correct }, form, selected = null) {
  const KEEP_FULL = new Set(['天德', '咸池', '天空', '旬空', '空亡']);
  const starCharSet = new Set();
  for (const p of ziwei.palaces) {
    for (const s of [...p.majorStars, ...p.minorStars])
      for (const ch of s.name) starCharSet.add(ch);
    for (const ch of p.name) starCharSet.add(ch); // 宫名也算，如「天官」不能缩成「官」（官禄宫）
  }
  function abbrAdjective(name) {
    if (name.length <= 1 || KEEP_FULL.has(name)) return name;
    const short = name.slice(1);
    return starCharSet.has(short) ? name : short;
  }

  const ADJ_CAP = 6,
    tripartiteOf = (name) => {
      const [a, b, c] = relatives(ziwei, zByName.get(name));
      return { trine: [a.name, b.name], opposite: c.name };
    };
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
    const group =
      {
        命宫: 'self',
        财帛: 'career',
        官禄: 'career',
        田宅: 'career',
        疾厄: 'spirit',
        迁移: 'spirit',
        福德: 'spirit',
      }[p.name] || 'family';
    const dense = p.isBodyPalace && p.isOriginalPalace;
    // 辅星与身因同宫时为杂曜留出一行，完整星名放在详情。
    const shown = p.adjectiveStars.slice(0, dense ? 2 : ADJ_CAP);
    const minor = p.minorStars.slice(0, dense || p.minorStars.length > 3 ? 2 : 3);
    const remaining = p.minorStars.length - minor.length;
    const rest = p.adjectiveStars.length - shown.length;
    const adj =
      shown.map((x) => zStar(x, 'adj')).join('') +
      (rest > 0 ? `<span class="st st-more">+${rest}</span>` : '');
    return `
    <button data-a="detail:palace:${ziwei.palaces.indexOf(p)}" class="zp${p.name === '命宫' ? ' pc-ming' : ''}${active ? ' is-active' : ''}${related ? ' is-related' : ''}" style="grid-column:${col};grid-row:${row}">
      <div class="pc-top${dense ? ' busy' : ''}">
        <span class="pc-stem" style="--c:var(--el-${STEM_ELEMENT[p.heavenlyStem]})">${esc(p.heavenlyStem)}</span>
        <span class="pc-name" style="--dot:var(--dot-${group})">${esc(p.name)}</span>
        ${dense ? '<span class="dual">' : ''}${p.isBodyPalace ? '<i class="pg pg-shen">身</i>' : ''}${p.isOriginalPalace ? '<i class="pg pg-laiyin">因</i>' : ''}
        <span class="pc-age">${dense ? p.stageRange.join('–') : p.stageRange[0]}</span>${dense ? '</span>' : ''}
      </div>
      <div class="pc-body">
        <div class="st-row">${p.majorStars.map((x) => zStar(x, 'major')).join('') || '<span class="st st-empty">空宫</span>'}</div>
        ${p.minorStars.length ? `<div class="st-row">${minor.map((x) => zStar(x, 'minor')).join('')}${remaining ? `<span class="st st-more">+${remaining}</span>` : ''}</div>` : ''}
        ${adj ? `<div class="st-row">${adj}</div>` : ''}
      </div>
    </button>`;
  }

  /** 三方连线只画在中宫里：端点 = 各宫中心点投到中宫矩形上 */
  function zAnchor(name) {
    const [c, r] = BRANCH_CELL[zByName.get(name).earthlyBranch];
    const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
    const { x0, x1, y0, y1 } = Z.BOX;
    return [
      clamp((c - 1) * (Z.CW + Z.G) + Z.CW / 2, x0, x1),
      clamp((r - 1) * (Z.H + Z.G) + Z.H / 2, y0, y1),
    ];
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
    const chips = Object.keys(SIHUA)
      .map(
        (k) =>
          `<span class="sh-chip shi-${k}"><i>${SIHUA[k].label}</i>${esc(ziwei.sihua[k])}</span>`
      )
      .join('');
    return `
    <div class="instrument zframe zw"><div class="zgrid">
      ${svg}
      ${ziwei.palaces.map((p) => zCell(p, { active: selected === p.name, related: related.includes(p.name) })).join('')}
      <button data-a="detail:core" class="zc">
        <div class="zc-name">${esc(form.me.name || '本人')} · ${form.me.sex === 'male' ? '乾造' : '坤造'}</div>
        <div class="zc-date">阳历 ${esc(ziwei.solarDate)} ${clock(correct)}<br>农历 ${esc(ziwei.lunarDate.split('年')[1])} ${esc(ziwei.time)}</div>
        <div class="zc-ju">${esc(ziwei.fiveElementsClass)}</div>
        <div class="zc-lords">命主 <b>${esc(ziwei.soul)}</b>　身主 <b>${esc(ziwei.body)}</b></div>
        <div class="zc-sihua">${chips}</div>
      </button>
    </div></div>`;
  }

  function zMain(selected) {
    const person = zr.overviewModules.personality;
    return `
    ${zChart(selected)}
    <p class="board-hint">点任一宫看全部星曜 · 中宫连线 = ${esc(titleCase(selected || '命宫'))}的三方</p>
    <section class="card" id="read">
      <h2 class="card-title">${esc(person.title)}</h2>
      <p class="card-text">${esc(person.summary)}</p>
      <div class="pros">
        <div><span class="pros-k">长处</span>${(person.advantages || []).map((x) => `<p>${esc(x)}</p>`).join('')}</div>
        <div class="is-tip"><span class="pros-k">建议</span>${(person.suggestions || []).map((x) => `<p>${esc(x)}</p>`).join('')}</div>
      </div>
    </section>
    <section class="card">
      <h2 class="card-title">命中格局</h2>
      ${zr.patterns?.length ? '' : '<p class="card-text">暂无格局</p>'}${(zr.patterns || [])
        .map(
          (g) => `
      <div class="geju">
        <div class="geju-h"><span class="geju-name">${esc(g.name)}</span><span class="geju-src">${esc(g.source)}</span></div>
        <p>${esc(g.condition)}</p>
        ${(g.bonus || []).map((b) => `<p>${esc(b)}</p>`).join('')}
        <p class="geju-break">${esc(g.breakHint || '')}</p>
        <div class="geju-palaces">${g.palaces
          .map((n) => {
            const i = ziwei.palaces.findIndex((p) => titleCase(p.name) === titleCase(n));
            return i < 0 ? esc(n) : btn('detail:palace:' + i, esc(n), 'plink');
          })
          .join('')}</div>
      </div>`
        )
        .join('')}
    </section>`;
  }

  if (selected !== null) return zChart(selected || null);
  return (
    zMain(null) +
    classicSection('五项概览', reportModules(zr.overviewModules)) +
    classicSection(
      '十二宫详解',
      join(ziwei.palaces, (p, i) =>
        line(
          'detail:palace:' + i,
          null,
          titleCase(p.name),
          p.majorStars.map((s) => s.name).join('、') || '空宫'
        )
      )
    ) +
    classicSection('人际关系', words(zr.relations)) +
    years(zr)
  );
}
function qimen({ r: q }) {
  const base = q.baseResult;
  const meta = base.chartMeta;

  /** 洛书九宫：巽离坤 / 震中兑 / 艮坎乾 */
  const PALACE_ORDER = [
    '巽四宫',
    '离九宫',
    '坤二宫',
    '震三宫',
    '中五宫',
    '兑七宫',
    '艮八宫',
    '坎一宫',
    '乾六宫',
  ];
  const cellByName = new Map(base.board.map((c) => [c.palace, c]));
  const doorTone = (door) =>
    /[开休生]/.test(door) ? 'good' : /[惊死伤]/.test(door) ? 'bad' : 'mid';
  const markers = (c) =>
    [
      c.isValueSymbol && ['值符', 'gold'],
      c.isValueDoor && ['值使', 'gold'],
      c.isVoid && ['○空', 'rose'],
      c.isHorse && ['马', 'violet'],
      c.isPunishment && ['刑', 'dim'],
      c.isGrave && ['墓', 'dim'],
      c.isDoorPressure && ['迫', 'dim'],
      c.jiGanStem && [`寄${c.jiGanStem}`, 'dim'],
    ].filter(Boolean);
  const stanceLv =
    { favorable: 'strong', neutral: 'steady', unfavorable: 'caution' }[q.stance.level] || 'steady';

  const CN_NUM = '一二三四五六七八九';
  const juText = `${meta.dun}${CN_NUM[parseInt(meta.ju, 10) - 1]}局`;
  /** 解读文字里的宫名做成可点样式（Web 结果页同样支持点宫名定位） */
  const palacePattern = /[乾兑离震巽坎艮坤][一二三四六七八九]宫/g;
  const linkPalace = (text) =>
    esc(text).replace(palacePattern, (name) =>
      btn('detail:q:' + cellByName.get(name).luoshu, name, 'plink inline-palace')
    );
  const firstReason = q.stance.reasons[0] || '';
  const primaryPalace = cellByName.get(firstReason.match(palacePattern)?.[0]);
  const reasonText = esc(firstReason).replace(palacePattern, '<b class="plink">$&</b>');

  function qimenCell(name, { selected }) {
    const c = cellByName.get(name);
    if (name === '中五宫') {
      return `
      <button data-a="detail:q:5" class="qc qc-center">
        <svg class="qc-dial" viewBox="0 0 110 126" aria-hidden="true"><circle cx="55" cy="63" r="52"/><circle cx="55" cy="63" r="46" stroke-dasharray="1 5"/></svg>
        <div class="qc-ju">${esc(juText)}</div>
        <div class="qc-kv">旬首 <b>${esc(meta.xunshou)}</b></div>
        <div class="qc-kv">时空 <b>${esc(base.timeKongWang)}</b></div>
        <div class="qc-kv">日空 <b>${esc(base.dayKongWang)}</b></div>
        <div class="qc-qin">${esc(c.star)} ${esc(c.heavenStem)}/${esc(c.earthStem)}</div>
      </button>`;
    }
    const cls = [
      c.isValueSymbol || c.isValueDoor ? 'is-value' : '',
      c.isVoid ? 'is-void' : '',
      selected ? 'is-sel' : '',
    ].join(' ');
    return `
    <button data-a="detail:q:${c.luoshu}" class="qc ${cls}">
      <div class="qc-top"><span class="qc-god">${esc(c.god)}</span><span class="qc-name">${esc(c.palace[0])} · ${esc(c.direction.replace('正', ''))}</span></div>
      <div class="qc-body">
        <span class="qc-star">${esc(c.star)}</span><span class="qc-hs">${esc(c.heavenStem)}</span>
        <span class="qc-door d-${doorTone(c.door)}">${esc(c.door)}</span><span class="qc-es">${esc(c.earthStem)}</span>
      </div>
      <div class="qc-marks">${(markers(c).length > 3 ? [...markers(c).slice(0, 2), ['+' + (markers(c).length - 2), 'dim']] : markers(c)).map(([t, k]) => `<i class="mk mk-${k}">${esc(t)}</i>`).join('')}</div>
    </button>`;
  }

  const qimenBoard = (selected) =>
    `<div class="instrument" ><div class="qboard qgrid">${PALACE_ORDER.map((n) => qimenCell(n, { selected: n === selected })).join('')}</div></div>`;
  function qimenMain(selected) {
    const paragraphs = q.strategyOverview.overallAssessment;
    return `
    <div class="stance">
      <span class="seal seal-${stanceLv}">${esc(q.stance.label)}</span>
      ${primaryPalace ? btn('detail:q:' + primaryPalace.luoshu, reasonText, 'stance-text') : `<span class="stance-text">${reasonText}</span>`}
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

    <section class="card" id="read">
      <h2 class="card-title">本局态势：${esc(q.stance.label)}</h2>
      <ul class="dots">${q.stance.reasons.map((r) => `<li>${linkPalace(r)}</li>`).join('')}</ul>
      <details class="more"><summary>完整评估</summary>${paragraphs
        .split(/(?<=。)(?=整体|日干|「)/)
        .map((t) => `<p class="card-text">${linkPalace(t)}</p>`)
        .join('')}</details>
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
      <ol class="tl">${q.timingWindows.length ? '' : '暂无时间窗口'}${q.timingWindows
        .map((w) => {
          const [label, ...when] = w.period.split('：');
          const time = when.join('：') || w.period;
          return `<li><span class="tl-zhi">${time.match(/[子丑寅卯辰巳午未申酉戌亥]/)?.[0] || '时'}</span><div><div class="tl-when">${esc(time)}</div><div class="tl-k">${esc(label)}</div><p>${linkPalace(w.guidance)}</p></div></li>`;
        })
        .join('')}</ol>
    </section>
    <section class="card">
      <h2 class="card-title">整局归纳</h2>
      <details class="more"><summary>查看归纳</summary><p class="card-text">${linkPalace(q.chartSummary)}</p></details>
    </section>
    <section class="card">
      <h2 class="card-title">图例</h2>
      <div class="legend">
        <span class="lg-k">八门</span><span><i class="d-good">开 休 生</i> 吉　<i class="d-bad">惊 死 伤</i> 凶　<i class="d-mid">杜 景</i> 中</span>
        <span class="lg-k">天干</span><span>右上是天盘干，右下是地盘干。</span>
        <span class="lg-k">宫格</span><span>金边金底 = 值符 / 值使落宫　红底 = 旬空　紫边 = 当前选中</span>
        <span class="lg-k">标记</span><span><i class="mk mk-gold">值符</i> <i class="mk mk-gold">值使</i> <i class="mk mk-rose">○空</i> <i class="mk mk-violet">马</i> <i class="mk mk-dim">刑</i> <i class="mk mk-dim">墓</i> <i class="mk mk-dim">迫</i> <i class="mk mk-dim">寄</i></span>
      </div>
      <p class="card-text card-text-dim">${esc(base.disclaimer)}</p>
    </section>`;
  }

  return qimenMain(null);
}
function astrology({ r: rep, facts, an, notes: ns, patterns }, form, focus) {
  const full = facts.dataCompleteness === 'with-houses';
  const week = rep.transits;
  const planets = facts.planets
    .filter(stable)
    .map((p) => ({ ...p, lon: zodiacs.indexOf(p.sign) * 30 + p.degree }));
  const WHEEL = {
    size: 344,
    c: 172,
    out: 169,
    zin: 143,
    disc: 11.5,
    track: 123,
    deg: 102,
    house: 74,
    asp: 64,
    minGapPx: 24,
  };
  const ascLon = facts.angles?.ascendant?.longitude;

  /** 上升点在左，黄经逆时针增长（屏幕角 = 180° − 相对黄经） */
  const theta = (lon) => (((180 - (lon - ascLon)) % 360) + 360) % 360;
  const pt = (t, r) => [
    WHEEL.c + r * Math.cos((t * Math.PI) / 180),
    WHEEL.c + r * Math.sin((t * Math.PI) / 180),
  ];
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
  const aspects = facts.aspects.filter(
    (a) => a.stability === 'stable' && lonOf.has(a.source) && lonOf.has(a.target)
  );

  function wheel(selected = null) {
    const { size, c, out, zin, disc, track, deg, house, asp } = WHEEL;
    const signs = zodiacs
      .map((sign, i) => {
        const a0 = theta(i * 30);
        const a1 = theta(i * 30 + 30);
        const [x0, y0] = pt(a0, out);
        const [x1, y1] = pt(a1, out);
        const [x2, y2] = pt(a1, zin);
        const [x3, y3] = pt(a0, zin);
        const [gx, gy] = pt(theta(i * 30 + 15), (out + zin) / 2);
        return `<path d="M${f(x0)} ${f(y0)} A${out} ${out} 0 0 0 ${f(x1)} ${f(y1)} L${f(x2)} ${f(y2)} A${zin} ${zin} 0 0 1 ${f(x3)} ${f(y3)} Z" class="w-seg${i % 2 ? ' is-odd' : ''}"/>
      ${glyph(sign, 14, '#BFA766', `x="${f(gx - 7)}" y="${f(gy - 7)}"`, 1.8)}`;
      })
      .join('');
    const ticks = Array.from({ length: 180 }, (_, i) => i * 2)
      .map((l) =>
        ln(theta(l), zin, theta(l), zin - (l % 30 === 0 ? 7 : l % 10 === 0 ? 4.5 : 2.2), 'w-scale')
      )
      .join('');
    const axisLons = [facts.angles.ascendant.longitude, facts.angles.midheaven.longitude];
    const cusps = facts.houses
      .map((h, i) => {
        const lon = zodiacs.indexOf(h.sign) * 30 + h.cuspDegree;
        const next = facts.houses[(i + 1) % 12];
        const span =
          (((zodiacs.indexOf(next.sign) * 30 + next.cuspDegree - lon) % 360) + 360) % 360;
        // 宫位号让开轴线，免得压在线上
        let at = theta(lon + span / 2);
        for (const axis of axisLons) {
          const off = ((((at - theta(axis)) % 360) + 540) % 360) - 180;
          if (Math.abs(off) < 9) at = theta(axis) + (off < 0 ? -9 : 9);
        }
        const [nx, ny] = pt(at, house);
        return `${ln(theta(lon), asp, theta(lon), asp + 19, 'w-cusp')}<text x="${f(nx)}" y="${f(ny)}" class="w-house">${h.number}</text>`;
      })
      .join('');
    const axes = [
      ['上升', axisLons[0]],
      ['天顶', axisLons[1]],
    ]
      .map(([label, lon]) => {
        const t = theta(lon);
        const [x, y] = pt(t, asp - 17);
        return `${ln(t, asp - 17, t, zin, 'w-axis')}${ln(t + 180, asp, t + 180, zin, 'w-axis w-axis-far')}
      <rect x="${f(x - 14)}" y="${f(y - 8)}" width="28" height="16" rx="3" class="w-axis-pill"/><text x="${f(x)}" y="${f(y)}" class="w-axis-text">${label}</text>`;
      })
      .join('');
    // 合相靠星体相邻表达，不画盘内短弦
    const lines = aspects
      .filter((a) => a.type !== 'conjunction')
      .map((a) => {
        const tone = a.type === 'square' || a.type === 'opposition' ? 'hard' : 'soft';
        const on = selected && (a.source === selected || a.target === selected);
        const cls = `w-asp w-${tone}${a.type === 'sextile' ? ' w-dash' : ''}${selected ? (on ? ' w-on' : ' w-off') : ''}`;
        const ends = [a.source, a.target]
          .map((body) => {
            const [x, y] = pt(theta(lonOf.get(body)), asp);
            return `<circle cx="${f(x)}" cy="${f(y)}" r="2" fill="${PLANET_COLOR[body]}"/>`;
          })
          .join('');
        return `${ln(theta(lonOf.get(a.source)), asp, theta(lonOf.get(a.target)), asp, cls)}${ends}`;
      })
      .join('');
    // 挤在一起的星体，度数一外一内错开，并用星体本色，避免连成一行认不清归属
    const degR = new Map();
    let inner = false;
    [...planets]
      .sort((a, b) => placed.get(a.body) - placed.get(b.body))
      .forEach((p, i, list) => {
        inner = i > 0 && placed.get(p.body) - placed.get(list[i - 1].body) < 20 ? !inner : false;
        degR.set(p.body, inner ? deg - 15 : deg);
      });
    const bodies = planets
      .map((p) => {
        const at = placed.get(p.body);
        const real = theta(p.lon);
        const [x, y] = pt(at, track);
        const [dx, dy] = pt(at, degR.get(p.body));
        const [rx, ry] = pt(real, zin);
        const [kx, ky] = pt(real, zin - 6);
        const [ex, ey] = pt(at, track + disc);
        const color = PLANET_COLOR[p.body];
        const linked = aspects.some(
          (a) =>
            (a.source === selected && a.target === p.body) ||
            (a.target === selected && a.source === p.body)
        );
        const dim = selected && selected !== p.body && !linked ? ' opacity=".4"' : '';
        return `<g class="w-body" data-star="${p.body}" data-x="${x}" data-y="${y}"${dim}>
        <path d="M${f(rx)} ${f(ry)} L${f(kx)} ${f(ky)} L${f(ex)} ${f(ey)}" class="w-leader" stroke="${color}"/><circle cx="${f(rx)}" cy="${f(ry)}" r="1.7" fill="${color}"/>
        <circle cx="${f(x)}" cy="${f(y)}" r="${disc}" class="w-disc${selected === p.body ? ' is-sel' : ''}"/>
        <g class="w-planet" style="color:${color}">${glyph(p.body, 20, color, `x="${f(x - 10)}" y="${f(y - 10)}"`, 2.6)}</g>
        <text x="${f(dx)}" y="${f(dy)}" class="w-deg" style="fill:${color}">${Math.floor(p.degree)}°</text>
      </g>`;
      })
      .join('');
    return `<svg class="wheel" viewBox="0 0 ${size} ${size}" role="img" aria-label="本命星盘">
      <circle cx="${c}" cy="${c}" r="${zin}" class="w-face"/>
      ${signs}${ticks}
      <circle cx="${c}" cy="${c}" r="${out}" class="w-rim"/><circle cx="${c}" cy="${c}" r="${out + 2.5}" class="w-rim-2"/><circle cx="${c}" cy="${c}" r="${zin}" class="w-ring"/>
      <circle cx="${c}" cy="${c}" r="${asp + 19}" class="w-ring-2"/><circle cx="${c}" cy="${c}" r="${asp}" class="w-core"/>
      ${cusps}${lines}${axes}${bodies}
    </svg>`;
  }

  const fmtDeg = deg;
  if (focus !== undefined) return full ? wheel(focus) : '';
  function planetList(selected) {
    return `<div class="plist" id="read">${planets
      .map(
        (p) => `
      <button data-a="detail:star:${p.body}" class="prow${selected === p.body ? ' is-sel' : ''}">
        <span class="pdisc" style="--pc:${PLANET_COLOR[p.body]}">${glyph(p.body, 15, PLANET_COLOR[p.body])}</span>
        <span class="pname">${astroNames[p.body]}</span>
        <span class="psign">${glyph(p.sign, 13, '#E7C873')}${SIGN_CN[p.sign]} ${p.stability === 'signOnly' ? '' : fmtDeg(p.degree)}${p.retrograde ? ' <em>逆行</em>' : ''}</span>
        <span class="phouse">${p.house ? '第 ' + p.house + ' 宫' : ''}</span>
      </button>`
      )
      .join('')}</div>`;
  }

  function astroMain(selected) {
    const three = [
      ['太阳', '核心气质', planets.find((p) => p.body === 'sun'), rep.bigThree.sun],
      ['月亮', '内在情绪', planets.find((p) => p.body === 'moon'), rep.bigThree.moon],
      ['上升', '外在表达', facts.angles?.ascendant, rep.bigThree.ascendant],
    ];
    const ELEM = [
      ['fire', '火象', '#fb7185'],
      ['earth', '土象', '#34d399'],
      ['air', '风象', '#7dd3fc'],
      ['water', '水象', '#60a5fa'],
    ];
    const MODE = [
      ['cardinal', '基本'],
      ['fixed', '固定'],
      ['mutable', '变动'],
    ];

    return `
    <p class="headline">${esc(rep.headline.text).replace('，', '，<br>')}</p>
    <div class="three">
      ${three
        .map(
          (
            [k, sub, p],
            i
          ) => `<button class="t3" data-a="detail:star:${['sun', 'moon', 'ascendant'][i]}">
      <span class="t3-medal">${stable(p) ? glyph(p.sign, 22, '#E7C873') : '—'}</span>
      <span class="t3-k">${k}<span>${sub}</span></span>
      <span class="t3-v">${stable(p) ? SIGN_CN[p.sign] : '未确定'}</span>
      <span class="t3-d">${stable(p) && p.stability !== 'signOnly' ? deg(p.degree) : '　'}</span></button>`
        )
        .join('')}
    </div>
    ${
      full
        ? `<button class="wheel-wrap" data-a="wheel" aria-label="点选星体查看解读">${wheel(selected)}</button>
    <p class="board-hint keyline">点星体看解读　<i class="key key-hard"></i>紧张　<i class="key key-soft"></i>和谐　<i class="key key-dash"></i>六合</p>
    ${facts.houseSystem === 'placidus' ? '' : hint('高纬度地区改用整宫制。', 'mid')}`
        : hint('时刻不确定，省略宫位与不稳定落点。', 'mid')
    }
    ${planetList(selected)}
    <section class="card">${fold(
      '其他星点与宫位',
      join(Object.values(facts.extraPoints || {}).filter(stable), (p) =>
        hint(
          e(p.label) +
            ' · ' +
            sign(p.sign) +
            ' ' +
            (p.stability === 'signOnly' ? '' : deg(p.degreeInSign)) +
            (p.house ? ' · 第 ' + p.house + ' 宫' : '')
        )
      ) +
        join(facts.houses, (h) =>
          hint('第 ' + h.number + ' 宫 · ' + sign(h.sign) + ' ' + deg(h.cuspDegree))
        ) +
        (stable(facts.angles?.midheaven) ? hint('天顶 · ' + sign(facts.angles.midheaven.sign)) : '')
    )}</section>
    <section class="card">
      <h2 class="card-title">三要素解读</h2>
      ${three
        .filter(([, , p, t]) => stable(p) && t)
        .map(
          ([k, , p, t]) =>
            `<div class="win"><div class="win-p">${k} · ${SIGN_CN[p.sign]}</div><p>${esc(t.plain)}</p><p class="act">本周行动：${esc(t.action)}</p></div>`
        )
        .join('')}
    </section>

    <h2 class="sec">${rep.modules.length === 5 ? '生活的五个切面' : '生活切面'}</h2>
    ${rep.modules
      .map(
        (m, i) => `
    <details class="card acc"${i === 0 ? ' open' : ''}>
      <summary><span class="acc-no">${'一二三四五六七八九'[i] || i + 1}</span><span class="acc-title">${esc(m.title)}</span><span class="chev"></span></summary>
      <div class="chip-row">${(m.tags || []).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>
      <p class="card-text">${esc(m.summary)}</p>
      ${m.scenario ? `<p class="card-text card-text-dim">${esc(m.scenario)}</p>` : ''}
      ${m.weekly ? `<p class="card-text">机会：${esc(m.weekly.opportunity)}</p><p class="card-text">留意：${esc(m.weekly.caution)}</p>` : ''}
      <p class="act">行动：${esc(m.action)}</p>
    </details>`
      )
      .join('')}

    <section class="card">
      <h2 class="card-title">命盘核心结构<span class="card-note">主导：${ELEM.find((e) => e[0] === an.dominantElement)[1]} · ${MODE.find((m) => m[0] === an.dominantMode)[1]}宫倾向</span></h2>
      <div class="bars">${ELEM.map(([k, label, color]) => {
        const pct = Math.round(an.elementPercents[k] * 100);
        return `<div class="bar-row"><span class="bar-k" style="--c:${color}">${label}</span><span class="bar-track"><span class="bar-fill" style="--c:${color};width:${pct}%"></span></span><span class="bar-v">${pct}%</span></div>`;
      }).join('')}</div>
      <div class="chip-row">${MODE.map(([k, label]) => `<span class="tag">${label}宫 ${Math.round(an.modePercents[k] * 100)}%</span>`).join('')}</div>
      ${join(patterns, (text) => `<div class="win"><div class="win-p">群星汇聚</div><p>${esc(text)}</p></div>`)}
      ${join(ns, ([title, n]) => `<div class="win"><div class="win-p">${esc(title)}</div><p>${esc(n?.text || n)}</p></div>`)}
    </section>
    <h2 class="sec">关键相位</h2>
    <section class="card">${notes(facts.aspects.filter((a) => validAspect(a, facts)).map(aspectLabel))}</section>
    ${join(week?.keyAspects, (k) => {
      const [, a, type, b] = k.refKey.split(':');
      return classicSection(
        [astroNames[a], ASPECT_CN[type], astroNames[b]].filter(Boolean).join(' ') || '相位解读',
        `<p class="card-text">${esc(k.energy)}</p><p class="card-text card-text-dim">${esc(k.life)}</p><p class="act">练习：${esc(k.practice)}</p>`
      );
    })}
    ${week?.transitNote ? classicSection('近期状态 · ' + e(week.weekRange), notes([week.transitNote, week.opportunity, week.caution, week.action].filter(Boolean))) : ''}`;
  }
  return astroMain(null);
}
function pair({ r: report, scores }, form) {
  const state = reading(),
    active = state.rel;
  const focus = state.focus[active] ?? (form.rel === active ? form.tags : []);
  const shortName = (s) => (Array.from(s).length > 2 ? '对方' : e(s));
  const cf = report.chartFacts;
  const partner = report.partnerDisplayName || '对方';
  const LEVEL = { strong: '较强', steady: '平稳', caution: '需留意' };
  const TONE = {
    warm: ['升温', 'strong'],
    advance: ['推进', 'steady'],
    patience: ['耐心', 'caution'],
  };
  const HERO_TITLE = {
    romance: '相合有度，久处更见默契',
    marriage: '把默契放进日常，关系才会更稳',
    friendship: '相处舒服，贵在彼此留有余地',
    partnership: '优势互补，规则先行',
  };
  const VIEW = {
    romance: {
      color: '#FDA4AF',
      eyebrow: '恋爱靠近方式',
      score: '合拍指数',
      rhythm: '靠近节奏心跳',
      dims: '恋爱默契图谱',
      needs: '你们如何感到被爱',
      attract: '彼此吸引',
      friction: '相处提醒',
      action: '今天就能靠近一点',
      order: ['hero', 'rhythm', 'dims', 'needs', 'attract', 'friction', 'action'],
    },
    marriage: {
      color: '#A5B4FC',
      eyebrow: '共同生活经营',
      score: '经营稳度',
      rhythm: '中长期生活节奏',
      board: '生活经营看板',
      dims: '婚姻协作图谱',
      needs: '你们怎样把日子过顺',
      attract: '互补与托底',
      friction: '容易卡住的日常',
      action: '本周可落地的一件家事',
      order: ['hero', 'rhythm', 'board', 'dims', 'needs', 'attract', 'friction', 'action'],
    },
    friendship: {
      color: '#6EE7B7',
      eyebrow: '轻松相处 · 留有余地',
      score: '相处舒适度',
      rhythm: '联系与充电节奏',
      attract: '为什么合得来',
      dims: '友谊默契图谱',
      needs: '你们怎样互相充电',
      friction: '别把友谊处成负担',
      action: '本周轻松联系一次',
      order: ['hero', 'rhythm', 'attract', 'dims', 'needs', 'friction', 'action'],
    },
    partnership: {
      color: '#A78BFA',
      eyebrow: '协作决策台',
      score: '协作指数',
      kpi: true,
      dims: '协作能力矩阵',
      needs: '谁更适合负责什么',
      rhythm: '协作推进节奏',
      attract: '互补战力',
      friction: '协作摩擦点',
      action: '本周可推进的协作动作',
      order: ['hero', 'kpi', 'dims', 'needs', 'rhythm', 'attract', 'friction', 'action'],
    },
  };
  const day = (p) => p.pillars.find((x) => x.label === '日柱').name;

  function pairTable() {
    const row = (p, who, cls, r) =>
      `<span class="who ${cls}" style="grid-area:${r}/1">${who}</span>${p.pillars.map((x, i) => `<button class="gz" data-a="detail:pair:${r - 2}:${i}" style="grid-area:${r}/${i + 2}"><b style="color:var(--el-${STEM_ELEMENT[x.stem]})">${x.stem}</b><b style="color:var(--el-${BRANCH_EL[x.branch]})">${x.branch}</b></button>`).join('')}`;
    const max = Math.max(...[...cf.self.elements, ...cf.partner.elements].map((e) => e.value));
    return `
    <section class="card pair compare">
      <div class="ptable">
        <span class="day-col" aria-hidden="true"></span>
        ${cf.self.pillars.map((x, i) => `<span class="ph" style="grid-area:1/${i + 2}">${x.label}</span>`).join('')}
        ${row(cf.self, '我', 'me', 2)}
        ${row(cf.partner, shortName(partner), 'ta', 3)}
      </div>
      <div class="mirror-head"><span>我的五行</span><span>${esc(partner)}的五行</span></div>
      ${cf.self.elements
        .map((e, i) => {
          const o = cf.partner.elements[i];
          return `<div class="mirror"><span class="mv">${e.value}%</span><span class="mt mt-l"><i style="width:${(e.value / max) * 100}%;background:var(--el-${e.key})"></i></span><span class="mk-el" style="color:var(--el-${e.key})">${e.label}</span><span class="mt"><i style="width:${(o.value / max) * 100}%;background:var(--el-${o.key})"></i></span><span class="mv">${o.value}%</span></div>`;
        })
        .join('')}
    </section>`;
  }

  function usefulCard() {
    return `
    <section class="card">
      <h2 class="card-title">双方用神参考<span class="card-note">子平扶抑调候口径</span></h2>
      <div class="two">
        ${[
          ['我', cf.self],
          [partner, cf.partner],
        ]
          .map(
            ([label, p]) => `
        <div class="uref"><div class="uref-who">${esc(label)} · ${p.dayMaster}日主 ${esc(p.analysis.strength)}</div><div class="uref-v">用神 <b>${esc(p.analysis.useful)}</b></div><div class="uref-s">${esc(p.analysis.structure)}<br>${esc(p.analysis.method)}</div></div>`
          )
          .join('')}
      </div>
      <p class="card-text card-text-dim">用神只帮你看懂各自日常行事的节奏与习惯，不用来判断两人关系好坏。</p>
    </section>`;
  }

  function compatView(key) {
    const v = report.views[key];
    const cfg = VIEW[key];
    const s = scores[key];

    const priority = (n) => (focus.includes(n.tag) ? focus.indexOf(n.tag) : focus.length);
    const tags = [...v.needs.self].sort((a, b) => priority(a) - priority(b));
    const person = (p, label, cls) =>
      `<div class="duo-p"><span class="duo-av ${cls}">${shortName(label)}</span><span class="duo-gz">${day(p)}</span><span class="duo-k">日柱</span></div>`;
    const blocks = {
      hero: () => `
        <section class="card hero" style="--rel:${cfg.color}">
          <span class="eyebrow">${cfg.eyebrow}</span>
          <h2 class="hero-title">${esc(s.scoreBand === 'high' ? HERO_TITLE[key] : s.band.title)}</h2>
          <div class="duo">
            ${person(cf.self, '我', 'me')}
            <button class="ring dial" data-a="detail:score">
              <svg width="128" height="128" viewBox="0 0 128 128"><circle cx="64" cy="64" r="48" class="ring-in"/>${Array.from({ length: 60 }, (_, i) => `<line x1="64" y1="3" x2="64" y2="${i < Math.round((s.score / 100) * 60) ? 13 : 9}" class="${i < Math.round((s.score / 100) * 60) ? 'tk-on' : 'tk'}" transform="rotate(${i * 6} 64 64)"/>`).join('')}</svg>
              <b>${s.score}</b><span>${cfg.score}</span>
            </button>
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
          <div class="dims">${v.dimensions
            .filter((d) => ['chores', 'finance', 'boundary'].includes(d.key))
            .map(dimRow)
            .join('')}</div>
        </section>`,
      kpi: () => `
        <section class="card"><h2 class="card-title">互补战力</h2><p class="card-text"><b class="pat">${esc(v.attractions[0].title)}</b><br>${esc(v.attractions[0].detail)}</p></section>
        <section class="card"><h2 class="card-title">首要风险边界</h2><p class="card-text"><b class="pat">${esc(v.frictions[0].trigger)}</b><br>${esc(v.frictions[0].action)}</p></section>`,
      dims: () => `
        <section class="card"><h2 class="card-title">${cfg.dims}<span class="card-note">不参与总分</span></h2>
          <div class="dims">${v.dimensions
            .filter(
              (d) => !(key === 'marriage' && ['chores', 'finance', 'boundary'].includes(d.key))
            )
            .map(dimRow)
            .join('')}</div>
        </section>`,
      needs: () => `
        <section class="card" id="read"><h2 class="card-title">${cfg.needs}</h2>
          ${tags
            .map((n) => {
              const o = v.needs.partner.find((x) => x.tag === n.tag);
              return `<div class="need"><div class="need-tag">${esc(n.tag)}</div>
              <div class="need-row is-me"><span class="need-who">我</span><p>${esc(n.text)}</p><small>${esc(n.why)}</small></div>
              ${o ? `<div class="need-row is-ta"><span class="need-who">${esc(partner)}</span><p>${esc(o.text)}</p><small>${esc(o.why)}</small></div>` : ''}
            </div>`;
            })
            .join('')}
        </section>`,
      attract: () => `
        <section class="card"><h2 class="card-title">${cfg.attract}</h2>
          ${v.attractions.map((a) => `<div class="win"><div class="win-p">${esc(a.title)}</div><p>${esc(a.detail)}</p></div>`).join('')}
        </section>`,
      friction: () => `
        <section class="card"><h2 class="card-title">${cfg.friction}</h2>
          ${v.frictions.map((x) => `<div class="win"><div class="win-p">${esc(x.trigger)}</div><p>惯性反应：${esc(x.reaction)}</p><p class="act">可做动作：${esc(x.action)}</p></div>`).join('')}
        </section>`,
      action: () => `
        <section class="card action" style="--rel:${cfg.color}"><h2 class="card-title">${cfg.action}</h2>
          ${join(v.weeklyActions, (a) => `<p class="card-text">${e(a.text)}</p>`)}
          <p class="card-text card-text-dim">${v.disclaimers.map(esc).join(' ')}</p>
        </section>`,
    };
    return cfg.order.map((b) => blocks[b]()).join('');
  }
  function dimRow(d) {
    return `<div class="dim2"><div class="dim2-h"><span class="dim2-k">${esc(d.label)}</span><span class="dim-lv lv-${d.level}">${LEVEL[d.level]}</span></div><p>${esc(d.note)}</p></div>`;
  }

  const tags = relOptions.find((o) => o.key === active).focusTags;
  return (
    pairTable() +
    `<div class="rel-tabs" aria-label="关系视角">
  ${join(relOptions, (o) => btn('view:' + o.key, o.label, '', `aria-pressed="${o.key === active}" style="--rel:${VIEW[o.key].color}"`))}
 </div><div class="rel-view">
 <div class="focus"><span class="chip-k">当前关心（选中的排前面）</span><div class="focus-row">${join(tags, (t, i) => btn('focus:' + i, e(t), 'focus-chip', `aria-pressed="${focus.includes(t)}"`))}</div></div>
 ${compatView(active)}</div>${usefulCard()}${hint('五行各项独立取整，合计可能与 100% 略有出入。', 'mid')}`
  );
}
