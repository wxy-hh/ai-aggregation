const demo = () => btn('sample', icon('sparkle', 16) + '填入示例', 'text');
function hero(m, editing) {
  return `<div class="sky" style="--pic:var(--pic${m})"><div class="brand">${editing ? btn('cancelEdit', icon('back', 19) + '取消修改', 'text') : `<span>${icon('brand', 27)}问春风</span>`}${historyBtn()}</div><div class="intro"><h1>${titles[m]}</h1><div>${['按出生年月日时排出四柱', '从十二宫看命盘格局', '按时间和地点排出九宫局', '从出生地仰望当时的星空', '从两人的四柱看相处之道'][m]}</div></div></div>`;
}
function err(k) {
  return u().errors[k] ? `<div class="error" data-error="${k}">${e(u().errors[k])}</div>` : '';
}
function entry(key, k, t, v, place, suffix = '') {
  return `<div class="field ${u().errors[key + k] ? 'invalid' : ''}">${btn(`${k}:${key}`, icon(k) + `<span>${t}</span><span class="value ${v ? '' : 'faint'}">${v || place}${v ? suffix : ''}</span>` + go, 'row')}${err(key + k)}</div>`;
}
function birthFields(key, m, f) {
  const p = f[key],
    astro = m === 3;
  const w = astro ? wall(f) : {},
    precise = !astro || f.precision === 'accurate';
  return `<div class="slab"><label class="row">${icon('user')}<span>称呼</span><input autocomplete="off" aria-label="${key === 'other' ? '对方' : '本人'}称呼" data-name="${key}" maxlength="40" value="${e(p.name)}" placeholder="选填" enterkeyhint="done"></label>
 ${astro ? '' : `<div class="row">${icon('gender')}<span>性别</span>${seg('gender:' + key, { male: '男', female: '女' }, p.sex, 'sex')}</div>`}
 ${entry(key, 'date', '出生日期', p.date ? (p.cal === 'lunar' ? '农历 ' : '') + dateLabel(p.date, p.cal) : '', astro ? '选择公历日期' : '公历或农历')}
 ${astro ? `<div class="prec">${seg('pick:precision', { accurate: '准确', approximate: '大约', unknown: '不知道' }, f.precision)}</div>` : ''}
 ${precise ? entry(key, 'time', '出生时间', p.time, '选择时间', !astro ? ` · ${branch(p.time)}` : '') : f.precision === 'approximate' ? `<div class="field">${btn('slot', icon('time') + '<span>出生时段</span><span class="value ' + (!f.slot ? 'faint' : '') + '">' + (f.slot.replace('-', '–') || '选择时段') + '</span>' + go, 'row')}${err('slot')}</div>` : hint('只解读当天能确定的落座和相位，不推算上升和宫位。', 'inner')}
 ${entry(key, 'city', '出生地', labelCity(p.city), m < 2 ? '选填，可校正时间' : '选择城市')}
 ${w.ambiguous ? `<div class="dst">${hint('这一天的时钟发生回拨，请确认出生时刻。')}${seg('pick:dst', w.labels, f.dst)}${err('dst')}</div>` : ''}
 </div>`;
}
function person(key, f) {
  const p = f[key],
    other = key === 'other',
    open = u().show === key;
  return `<section class="person">${bar(other ? '对方资料' : '我的资料', (!other ? btn('choose', icon('book', 15) + '从八字记录带入', 'text') : '') + btn('expand:' + key, open ? '收起' : '填写' + go, 'text'))}
 ${open ? birthFields(key, 4, f) : btn('expand:' + key, icon('user') + `<span>${e(p.name || (other ? '对方' : '本人'))} · ${p.sex === 'male' ? '男' : '女'}<small>${p.date ? (p.cal === 'lunar' ? '农历 ' : '') + dateLabel(p.date, p.cal) : '待选日期'}　${p.time || '待选时间'}<br>${labelCity(p.city) || '待选出生地'}</small></span>` + go, 'personShort')}</section>`;
}
function form() {
  const m = S.m,
    s = u(),
    f = s.f,
    { q } = f;
  let content = bar(m === 2 ? '起局信息' : m === 4 ? '关系视角' : '生辰资料', demo());
  if (m < 2)
    content +=
      birthFields('me', m, f) +
      hint(f.me.city ? '将按出生地经度校正真太阳时。' : '不选出生地时，按标准时间排盘。', 'after');
  if (m === 2)
    content +=
      `<div class="slab">${entry('q', 'date', '起局日期', dateLabel(day(q.date), 'solar'))}${entry('q', 'time', '起局时间', q.time, '', f.manual ? ' · 手动' : ' · 当前')}${entry('q', 'city', '起局地点', labelCity(q.city), '选择城市')}</div>` +
      bar('问事类别', f.manual ? btn('now', '恢复当前时间', 'text') : '') +
      chips('pick:category', cats, f.category, 'three') +
      bar('定局方法') +
      seg('pick:juMethod', methods, f.juMethod) +
      bar('报告篇幅') +
      seg('pick:outputLength', { brief: '简要', detailed: '详细' }, f.outputLength);
  if (m === 3)
    content +=
      birthFields('me', m, f) + bar('优先阅读') + chips('pick:topic', topics, f.topic, 'two');
  if (m === 4)
    content +=
      seg('pick:rel', relations, f.rel) +
      person('me', f) +
      person('other', f) +
      bar('最想了解', `<small>可多选</small>`) +
      chips(
        'tag',
        Object.fromEntries(relOptions.find((r) => r.key === f.rel).focusTags.map((t) => [t, t])),
        f.tags,
        'two'
      );
  const consent = btn(
    'agree',
    `<i>${f.agree ? icon('check', 16) : ''}</i><span>已获对方同意。本次资料和结果会保存在本机，可在历史中删除。</span>`,
    'consent',
    `role="checkbox" aria-checked="${f.agree}"`
  );
  const button = primary(
    'submit',
    ['开始排盘', '开始排盘', '开始起局', '生成星盘', '生成合盘'][m] + icon('next', 21),
    m === 4 && !f.agree
  );
  return (
    '<div class="scrollBar">' +
    (s.edit ? btn('cancelEdit', icon('back', 18) + '取消修改', 'text') : '') +
    '<h2>' +
    titles[m] +
    '</h2>' +
    historyBtn() +
    '</div>' +
    body(hero(m, s.edit) + `<div class="fields">${content}</div>`, 'form m' + m) +
    dock(
      (m === 4 ? consent : '') +
        button +
        (m === 4 ? '' : `<div class="privacy">${icon('shield', 15)}离线排盘 · 资料仅存本机</div>`)
    ) +
    nav()
  );
}
function cityResults(query = '') {
  const q = query.trim().toLowerCase().replaceAll(' ', '');
  const pool = cities.filter((c) => S.m === 3 || !c.overseas);
  const hot = [
    '北京城区东城',
    '上海城区黄浦',
    '广州市天河',
    '深圳市南山',
    '成都市锦江',
    '杭州市西湖',
    '武汉市武昌',
    '西安市雁塔',
    '南京市鼓楼',
    '重庆城区渝中',
    '台北',
    '香港',
    '澳门',
    ...(S.m === 3 ? ['纽约', '伦敦', '东京'] : []),
  ]
    .map(city)
    .filter((c) => c && pool.includes(c));
  const list = q
    ? pool
        .filter((c) =>
          [c.fullName, c.name, ...(c.aliases || [])].some((s) => s.toLowerCase().includes(q))
        )
        .sort((a, b) => Number(b.name === q) - Number(a.name === q))
    : hot;
  return list.length
    ? sub(q ? `匹配到 ${list.length} 个地点` : '常用地点') +
        `<div class="slab">${join(list.slice(0, 100), (c) => line('loc:' + cities.indexOf(c), null, labelCity(c), (c.lon < 0 ? '西经' : '东经') + Math.abs(c.lon).toFixed(2) + '°'))}</div>` +
        (list.length > 100 ? hint('请补充区县名以缩小范围。') : '')
    : empty('search', '没找到这个地点', '请试试城市全称、区县名或拼音。');
}
function cityPage() {
  return (
    head(S.target === 'q' ? '起局地点' : '出生地', S.m < 2 ? btn('loc:-1', '不填', 'text') : '') +
    `<div class="search">${icon('search')}<input aria-label="搜索地点" type="search" placeholder="搜索城市、区县或拼音" autocomplete="off"></div>` +
    body(
      hint(
        S.m === 3 ? '支持境内外城市，按当地时间换算。' : '支持中国大陆及港澳台地区，请选到区县。'
      ) +
        '<div id="matches">' +
        cityResults() +
        '</div>',
      'pad'
    )
  );
}
function picker() {
  const d = S.picker,
    q = S.target === 'q',
    date = S.ov === 'date',
    l = d.cal === 'lunar';
  const range = (a, b, fmt) => Array.from({ length: b - a + 1 }, (_, i) => [i + a, fmt(i + a)]);
  const column = (k, list, v) =>
    `<label><span>${k}</span><select aria-label="${k}" data-part="${k}">${join(list, ([num, name]) => `<option value="${num}" ${num === v ? 'selected' : ''}>${name}</option>`)}</select>${icon('down', 15)}</label>`;
  if (date) {
    const ds = months(d.year, d.cal),
      key = d.month * (d.isLeapMonth ? -1 : 1),
      max = ds.find((m) => m[0] === key)[1];
    const other = convert(d, d.cal);
    return (
      (!q && S.m !== 3 ? seg('calendar', { solar: '公历', lunar: '农历' }, d.cal) : '') +
      `<div class="picker">${column('年', range(l ? 1899 : 1900, q ? 2100 : new Date().getFullYear(), String), d.year)}${column(
        '月',
        ds.map(([n]) => [n, l ? mn(n) : pad(n)]),
        key
      )}${column('日', range(1, max, l ? dn : pad), d.day)}</div>` +
      hint(
        (l ? '公历 ' : '农历 ') +
          dateLabel(other, l ? 'solar' : 'lunar') +
          (l ? `　${max === 30 ? '大月' : '小月'} ${max} 天` : '') +
          (d.clamped ? ' · 已调整到有效日期' : ''),
        'mid'
      ) +
      `<div class="error" id="dateError"></div>`
    );
  }
  const br = branch(clock(d));
  return (
    `<div class="picker">${column('时', range(0, 23, pad), d.hour)}${column('分', range(0, 59, pad), d.minute)}</div>` +
    (q || S.m === 3
      ? hint('请选择当地时间，使用 24 小时制。', 'mid')
      : sub('按时辰选取整点') +
        `<div class="hours">${join([...'子丑寅卯辰巳午未申酉戌亥'], (x, i) => btn('period:' + i, x + `<small>${pad((i * 2 + 23) % 24)}–${pad(i * 2 + 1)}</small>`, '', `aria-pressed="${br[0] === x}"`))}</div>` +
        hint('子时从前一天 23 点至当日 1 点，点选后请核对日期和分钟。'))
  );
}
function startPicker(k, key) {
  S.target = key;
  const p = u().f[key];
  const [hour, minute] = (p.time || '09:00').split(':').map(Number);
  S.picker = {
    cal: p.cal || 'solar',
    ...(key === 'q' ? day(p.date) : p.date || day('1993-10-13')),
    hour,
    minute,
  };
  overlay(k);
}
function pickerPart(k, v) {
  const d = S.picker;
  if (k === '月') {
    d.month = Math.abs(v);
    d.isLeapMonth = v < 0;
  } else d[{ 年: 'year', 日: 'day', 时: 'hour', 分: 'minute' }[k]] = v;
  if (S.ov === 'date') {
    const set = months(d.year, d.cal);
    if (!set.some(([n]) => n === -d.month)) d.isLeapMonth = false;
    const max = set.find(([n]) => n === d.month * (d.isLeapMonth ? -1 : 1))[1];
    d.clamped = d.day > max;
    d.day = Math.min(max, d.day);
  }
  layer();
}
function finishPicker() {
  const key = S.target,
    p = u().f[key],
    d = S.picker;
  if (S.ov === 'date') {
    const { year, month, day } = d,
      selected = {
        year,
        month,
        day,
        ...(d.cal === 'lunar' ? { isLeapMonth: !!d.isLeapMonth } : {}),
      };
    const solar = d.cal === 'lunar' ? convert(selected, d.cal) : selected;
    if (iso(solar) < '1900-01-01' || iso(solar) > (key === 'q' ? '2100-12-31' : now().date)) {
      $('#dateError').textContent =
        iso(solar) < '1900-01-01' ? '最早可选公历 1900 年 1 月 1 日。' : '出生日期不能晚于今天。';
      return;
    }
    if (key === 'q') p.date = iso(selected);
    else Object.assign(p, { date: selected, cal: d.cal });
  } else p.time = clock(d);
  changed(key, S.ov);
  if (key === 'q') u().f.manual = true;
  closeLayer();
  render();
}
