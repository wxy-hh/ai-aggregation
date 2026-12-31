const group = (title, items) =>
  items?.length
    ? `<div class="group"><b>${title}</b>${notes(Array.isArray(items) ? items : [items])}</div>`
    : '';
const words = (o) =>
  o
    ? notes([o.summary]) +
      group('长处', o.advantages) +
      group('机会', o.opportunities) +
      group('留心', o.risks || o.cautions) +
      group('建议', o.suggestions || o.actions)
    : '';
const fold = (title, html, tag = '', cls = '') =>
  html
    ? `<details class="${cls}"><summary>${title}${tag}${icon('down', 16)}</summary><div class="reading">${html}</div></details>`
    : '';
const reportModules = (obj) => join(Object.values(obj || {}), (o) => fold(e(o.title), words(o)));
const astroNames = {
  sun: '太阳',
  moon: '月亮',
  mercury: '水星',
  venus: '金星',
  mars: '火星',
  jupiter: '木星',
  saturn: '土星',
  uranus: '天王星',
  neptune: '海王星',
  pluto: '冥王星',
  ascendant: '上升',
  midheaven: '天顶',
};
const zodiacs =
    'aries taurus gemini cancer leo virgo libra scorpio sagittarius capricorn aquarius pisces'.split(
      ' '
    ),
  zNames = '白羊 金牛 双子 巨蟹 狮子 处女 天秤 天蝎 射手 摩羯 水瓶 双鱼'.split(' '),
  sign = (k) => zNames[zodiacs.indexOf(k)] || '未确定';
const aspects = {
  conjunction: '合相',
  sextile: '六合',
  square: '刑相',
  trine: '拱相',
  opposition: '对冲',
};
function correction(p, t) {
  const sol = p.cal === 'solar' ? p.date : convert(p.date, 'lunar');
  const changedDay = iso(sol) !== iso(t);
  return `录入 ${p.time} → 排盘 ${changedDay ? iso(t) + ' ' : ''}${clock(t)}${changedDay ? ' · 跨日' : ''}${branch(p.time) !== branch(clock(t)) ? ' · 跨时辰' : ''}${!p.city ? ' · 未做真太阳时校正' : ''}`;
}
const shortCity = (c) =>
  c
    ? e(
        c.fullName
          .replace(/市.{2}城区/, '市')
          .replace('新疆维吾尔自治区', '')
          .replace(/^.*省/, '')
          .replace(/市.*$/, '') || c.name
      )
    : '';
function profileDetails(rec) {
  const {
    f,
    m,
    payload: { r, correct, second, input },
  } = rec;
  const p = (a, t) =>
    sub(e(a.name || '未署名')) +
    notes([
      (a.cal === 'lunar' ? '农历' : '公历') +
        ' ' +
        dateLabel(a.date, a.cal) +
        ' ' +
        (m === 3 ? textTime(f) : a.time),
      ...(m === 3
        ? []
        : [
            (a.cal === 'lunar' ? '公历 ' : '农历 ') +
              dateLabel(convert(a.date, a.cal), a.cal === 'lunar' ? 'solar' : 'lunar'),
          ]),
      a.city?.fullName || '未选择出生地',
    ]) +
    (a.city
      ? hint(
          (a.city.lon < 0 ? '西经' : '东经') +
            Math.abs(a.city.lon).toFixed(2) +
            '° · ' +
            (a.city.lat < 0 ? '南纬' : '北纬') +
            Math.abs(a.city.lat).toFixed(2) +
            '°'
        )
      : '') +
    (t ? group('时刻校正', [correction(a, t), t.summary].filter(Boolean)) : '');
  return (
    (m === 2
      ? notes([
          f.q.date + ' ' + f.q.time + ' · ' + f.q.city.fullName,
          r.baseResult.chartMeta.timeCorrectionSummary,
          cats[f.category] +
            ' · ' +
            methods[f.juMethod] +
            ' · ' +
            (f.outputLength === 'brief' ? '简要' : '详细'),
        ])
      : p(f.me, correct) +
        (m === 4 ? p(f.other, second) : '') +
        (m === 3
          ? hint(
              '按当地时间换算' +
                (input.localTimeDisambiguation
                  ? ' · 重复时刻取第' +
                    (input.localTimeDisambiguation === 'first' ? '一' : '二') +
                    '次'
                  : '')
            )
          : '')) +
    hint('排盘参照日期 ' + new Date(rec.at).toLocaleDateString('zh-CN') + ' · 仅供传统文化参考')
  );
}
const trans = ['禄', '权', '科', '忌'];
function relatives(c, p) {
  const i = c.palaces.indexOf(p);
  return [4, 8, 6].map((n) => c.palaces[(i + n) % 12]);
}
function palaceDetail({ chart: c, r }, i) {
  const p = c.palaces[i],
    name = titleCase(p.name),
    others = relatives(c, p);
  const rows = join(p.majorStars, (s, j) =>
    btn(
      'explain:' + j,
      `<b style="color:${STAR_COLORS_NIGHT[s.name] || 'var(--gold)'}">${e(s.name)}</b><small style="color:${BRI_NIGHT[s.brightness] || 'var(--sub)'}">${e(s.brightness || '主星')}</small>`,
      '',
      'aria-expanded="false" aria-controls="explanation"'
    )
  );
  const zh = Object.values(c.sihua)
    .map((s, j) =>
      [...p.majorStars, ...p.minorStars].some((v) => v.name === s) ? s + '化' + trans[j] : ''
    )
    .filter(Boolean);
  return [
    name + ' · ' + p.heavenlyStem + p.earthlyBranch,
    hint(
      [
        p.isBodyPalace ? '身宫' : '',
        p.isOriginalPalace ? '来因宫' : '',
        p.changsheng12,
        '大限 ' + p.stageRange.join('–') + ' 虚岁',
      ]
        .filter(Boolean)
        .join('　')
    ) +
      (rows
        ? `<div class="stars">${rows}</div><p class="term" id="explanation" hidden></p>`
        : sub('空宫')) +
      group('辅星', p.minorStars.map((s) => s.name).join('、') || '无') +
      group('杂曜', p.adjectiveStars.map((s) => s.name).join('、') || '无') +
      group('四化', zh) +
      group(
        '三方四正',
        `三方 ${others
          .slice(0, 2)
          .map((x) => titleCase(x.name))
          .join('、')} · 对宫 ${titleCase(others[2].name)}`
      ) +
      words(r.palaceAnalysis.find((v) => titleCase(v.label) === name)),
  ];
}
const qflags = (c) =>
  [
    c.isValueSymbol ? '值符' : '',
    c.isValueDoor ? '值使' : '',
    c.isVoid ? '时空' : '',
    c.isDayVoid ? '日空' : '',
    c.isHorse ? '马星' : '',
    c.isGrave ? '入墓' : '',
    c.isPunishment ? '击刑' : '',
    c.isDoorPressure ? '门迫' : '',
    c.jiGanStem ? '寄' + c.jiGanStem : '',
  ].filter(Boolean);
const deg = (v) =>
  v == null
    ? ''
    : (((Math.round(v * 60) / 60) | 0) % 30) + '°' + pad(Math.round(v * 60) % 60) + '′';
const stable = (p) => p?.sign && ['stable', 'signOnly'].includes(p.stability);
const validAspect = (a, f) =>
  a.stability === 'stable' &&
  [a.source, a.target].every((s) => stable(f.planets.find((p) => p.body === s) || f.angles?.[s]));
const aspectLabel = (a) =>
  `${astroNames[a.source]} ${aspects[a.type]} ${astroNames[a.target]}　${deg(a.orb)}`;
/** 八卦符：三爻自上而下，1 = 阳爻。宫与卦一一对应，是结构信息不是花纹 */
const TRIGRAM = {
  乾: '111',
  兑: '011',
  离: '101',
  震: '001',
  巽: '110',
  坎: '010',
  艮: '100',
  坤: '000',
};
const trigram = (palace, w = 12) =>
  `<svg class="tri" fill="currentColor" aria-hidden="true" width="${w}" height="${(w * 10) / 12}" viewBox="0 0 12 10">${[...TRIGRAM[palace[0]]].map((y, i) => (y === '1' ? `<rect x="0" y="${i * 4}" width="12" height="1.6"/>` : `<rect x="0" y="${i * 4}" width="5" height="1.6"/><rect x="7" y="${i * 4}" width="5" height="1.6"/>`)).join('')}</svg>`;

function detail(rec, key) {
  const { payload: x, f, m } = rec,
    { r, chart: c } = x,
    b = r.baziBasis;
  const [type, i, j] = key.split(':');
  if (type === 'info') return ['排盘资料', profileDetails(rec)];
  if (type === 'pillar') {
    const p = b.pillars[i];
    return [
      p.label + ' · ' + p.name,
      notes([r.pillars[i].tooltip]) +
        group(
          '藏干',
          p.hiddenStems.map((h) => h.stem + ' · ' + h.tenGod)
        ) +
        group('纳音与长生', p.sound + ' · ' + b.analysis.dayMasterStages[i]) +
        group(
          '神煞',
          b.analysis.shenSha.filter((h) => h.positions.includes(p.label[0])).map((h) => h.name)
        ),
    ];
  }
  if (type === 'element') {
    const p = b.elementStats[i],
      s = p.sources;
    return [
      p.label + ' · ' + p.value + '%',
      notes([
        `权重 ${p.weight}，其中天干 ${s.stems}、地支 ${s.branches}、藏干 ${s.hiddenStems}、月令加权 ${s.seasonalBonus}。`,
      ]) + hint('五行按权重归一后独立取整。'),
    ];
  }
  if (type === 'decade') {
    const p = b.decadeFortunes[i],
      t = b.decadeFortuneInsights?.[i];
    return [
      p.name + '大运',
      hint(`${p.startYear}–${p.endYear} · 虚岁 ${p.startAge}–${p.endAge}`) +
        (t
          ? notes([t.summary, t.stemPhase, t.branchPhase]) + group('与命局的关系', t.natalNotes)
          : hint('暂无分段解读')),
    ];
  }
  if (type === 'palace') return palaceDetail(x, +i);
  if (type === 'core')
    return [
      '中宫 · ' + c.fiveElementsClass,
      notes([
        c.lunarDate + ' ' + c.time,
        c.chineseDate,
        '命宫在' + c.soulPalaceBranch + ' · 身宫在' + c.bodyPalaceBranch,
      ]) +
        join(Object.values(c.sihua), (k, j) =>
          fold(
            k + '化' + trans[j],
            notes([c.personalizedGlossary?.['化' + trans[j]] || gloss('化' + trans[j]) || k])
          )
        ) +
        group('三方四正', gloss('三方四正')),
    ];
  if (type === 'q') {
    const a = r.baseResult.board.find((t) => t.luoshu === +i);
    return [
      a.palace + ' · ' + a.direction,
      `<div class="detailStems"><span><b>${e(a.heavenStem)}</b><small>天盘</small></span><span><b>${e(a.earthStem)}</b><small>地盘</small></span><strong>${[
        a.star,
        a.door,
        a.god,
      ]
        .filter((v) => v && v !== '-')
        .map(e)
        .join('　')}</strong></div>` +
        group(
          '宫位信息',
          `暗干 ${a.hiddenStem || '—'}　五行 ${a.wuxing}${a.earthGod && a.earthGod !== '-' ? '　地盘' + a.earthGod : ''}`
        ) +
        group('标记', qflags(a).join('、') || '无特殊标记') +
        join([a.tenStemPattern, a.jiTenStemPattern].filter(Boolean), (t) =>
          group(t.name, t.text || t.description)
        ) +
        group('格局', a.patterns) +
        group('本局', r.baseResult.chartTitle),
    ];
  }
  if (type === 'star') {
    const p = x.facts.planets.find((p) => p.body === i) || x.facts.angles?.[i],
      t = x.copy[i] || r.bigThree[i];
    return [
      astroNames[i],
      stable(p)
        ? `<div class="starInfo">${glyph(glyphs[i] ? i : p.sign, 24, PLANET_COLOR[i] || '#E7C873')}${sign(p.sign)}座 ${p.stability === 'signOnly' ? '' : deg(p.degree)}${p.house ? ' · 第 ' + p.house + ' 宫' : ''}</div>` +
          notes([t?.plain, t?.house, t?.action].filter(Boolean)) +
          group(
            '相关相位',
            x.facts.aspects
              .filter((a) => [a.source, a.target].includes(i) && validAspect(a, x.facts))
              .map(aspectLabel)
          )
        : notes(['时刻不够精确，不能确定这项落点。请核对出生时刻后再排盘。']),
    ];
  }
  if (type === 'pair') {
    const p = r.chartFacts[+i ? 'partner' : 'self'].pillars[j];
    return [
      (+i ? '对方' : '我') + ' · ' + p.label,
      sub(p.name) + notes(['天干 ' + p.stem + ' · 地支 ' + p.branch]) + profileDetails(rec),
    ];
  }
  if (type === 'score') {
    const k = reading().rel,
      s = x.scores[k];
    return [relations[k] + ' · ' + s.score + ' 分', notes([s.band.hint, ...s.basis.basisLines])];
  }
}
