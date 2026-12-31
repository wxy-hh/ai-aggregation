const params = new URLSearchParams(location.search),
  standalone = params.has('screen');
const groups = [
  [
    'input',
    '生辰填写',
    {
      launch: '启动',
      f0: '八字填写',
      demo0: '八字示例',
      f1: '紫微填写',
      demo1: '紫微示例',
      date: '公历日期',
      lunar: '农历闰月',
      time: '出生时间',
      city: '出生地',
      error: '必填提示',
      edit: '修改资料',
    },
  ],
  [
    'input-modules',
    '其他填写',
    {
      f2: '奇门起局',
      moreQ: '局法与篇幅',
      demo2: '手动起局',
      f3: '星座填写',
      demo3: '星座示例',
      moreA: '阅读主题',
      slot: '大约时段',
      unknownForm: '不知道时间',
      repeat: '重复时刻',
      gap: '不存在的时间',
      f4: '合盘填写',
      demo4: '双方资料',
      partner: '填写对方',
      morePair: '合作与关注',
      agree: '已获同意',
      choose: '带入记录',
      long: '长称呼',
    },
  ],
  [
    'bazi',
    '八字命盘',
    {
      r0: '四柱',
      d0: '点柱',
      s0: '五行',
      decade: '大运',
      shift: '跨时辰',
      raw: '未校正',
      h0: '八字只读',
    },
  ],
  [
    'ziwei',
    '紫微斗数',
    {
      r1: '十二宫',
      dense: '身因同宫',
      d1: '点宫',
      core: '生年四化',
      s1: '格局与概览',
      h1: '紫微只读',
    },
  ],
  [
    'qimen',
    '奇门遁甲',
    { r2: '九宫', d2: '点宫', middle: '中五宫', s2: '本局判断', h2: '奇门只读' },
  ],
  [
    'astrology',
    '星座寰宇',
    {
      r3: '本命星盘',
      d3: '点星',
      s3: '星体落座',
      approx: '约时无宫位',
      unknown: '未知时刻',
      polar: '高纬度',
      h3: '星座只读',
    },
  ],
  [
    'compatibility',
    '八字合盘',
    {
      r4: '恋爱',
      marriage: '婚姻',
      friendship: '朋友',
      partnership: '合作',
      d4: '评分依据',
      s4: '双方需求',
      compare: '两人对照',
      h4: '合盘只读',
    },
  ],
  [
    'records',
    '档案与设置',
    {
      history: '命理档案',
      empty: '空档案',
      old: '旧版记录',
      delete: '确认删除',
      settings: '备份与设置',
      clear: '清除资料',
      export: '导出提示',
      saveFile: '保存文件',
      files: '选择文件',
      processing: '处理中',
      corrupt: '文件损坏',
      version: '版本过新',
      dup: '重复导入',
      failure: '读写失败',
      done: '导入成功',
      saved: '导出成功',
      privacy: '隐私说明',
      license: '开源许可',
      update: '更新提示',
      offline: '离线提示',
    },
  ],
  [
    'states',
    '等待与异常',
    {
      waiting: '起盘动效',
      pending: '仍在计算',
      timeout: '计算超时',
      failed: '计算失败',
      saveFail: '写入失败',
      all: '整机不支持',
      astro: '仅星座不支持',
    },
  ],
];
let S, task, notice, animTimer;
const homeState = () => ({
  f: draft(),
  dirty: false,
  result: null,
  edit: false,
  show: '',
  errors: {},
  fp: 0,
  rp: 0,
  rel: 'romance',
  folds: [],
});
const u = () => S.slots[S.m],
  reading = () => (S.route === 'record' ? S.read : u());
function seed() {
  return ['4', '1', 'raw', '0', '2', '3', 'old'].map((k, i) => ({
    ...(k === 'old' ? { id: 'old', m: 0, old: true } : clone(samples[k])),
    stamp:
      i > 4
        ? Date.parse('2025-11-20') - i * 60000
        : Date.parse('2026-09-16T09:22:00Z') - i * 2660000,
  }));
}
function initial(records = seed()) {
  return {
    m: 0,
    slots: modules.map(homeState),
    records,
    last: null,
    shared: null,
    route: 'home',
    ov: '',
    filter: 'all',
    blocked: '',
    motion: 'auto',
    skip: false,
    labSize: '390x844',
    font: '100',
    fromHistory: false,
    hp: 0,
  };
}
function reset() {
  abort();
  S = { ...initial(), labSize: S?.labSize || '390x844', font: S?.font || '100' };
}
function sync(m) {
  const a = S.slots[m];
  if (a.result || a.edit) return;
  if (m === 2) {
    if (!a.f.manual) Object.assign(a.f.q, now());
    return;
  }
  if (a.dirty) return;
  const p = clone(S.shared || S.last || blank());
  if (m === 3 && p.cal === 'lunar') {
    p.date = convert(p.date, 'lunar');
    p.cal = 'solar';
  }
  if (m !== 3 && p.city?.overseas) p.city = null;
  a.f.me = p;
}
function share() {
  const a = u(),
    m = S.m;
  if (a.edit || m === 2 || !a.dirty) return;
  const p = clone(a.f.me),
    prev = S.shared || S.last;
  if (m === 3) {
    if (a.f.precision !== 'accurate') {
      const oldDate = prev?.date
        ? prev.cal === 'lunar'
          ? convert(prev.date, 'lunar')
          : prev.date
        : null;
      p.time =
        prev?.name === p.name && p.date && oldDate && iso(p.date) === iso(oldDate) ? prev.time : '';
    }
    if (
      prev?.cal === 'lunar' &&
      prev.date &&
      p.date &&
      iso(convert(prev.date, 'lunar')) === iso(p.date)
    ) {
      p.date = clone(prev.date);
      p.cal = 'lunar';
    }
  }
  S.shared = p;
  for (const [i, other] of S.slots.entries()) {
    if (i === m || i === 2 || other.edit || other.result) continue;
    const t = clone(p);
    if (i !== 3 && t.city?.overseas) t.city = null;
    if (i === 3 && t.cal === 'lunar') {
      t.date = convert(t.date, 'lunar');
      t.cal = 'solar';
    }
    if (JSON.stringify(other.f.me) !== JSON.stringify(t)) {
      other.f.from = null;
      other.f.dst = '';
      other.errors = {};
      other.f.me = t;
    }
  }
}
function changed(key, k) {
  const a = u();
  a.dirty = true;
  if (key === 'other') a.f.agree = false;
  if (key === 'me') {
    a.f.from = null;
    if (['date', 'city', 'time'].includes(k)) {
      a.f.dst = '';
      delete a.errors.metime;
      delete a.errors.dst;
    }
  }
  delete a.errors[key + k];
}
function validate() {
  const a = u(),
    { f } = a,
    m = S.m;
  const errors = {};
  for (const key of m === 4 ? ['me', 'other'] : m === 2 ? ['q'] : ['me']) {
    const p = f[key];
    if (!p.date) errors[key + 'date'] = '请选择出生日期';
    if (!p.time && !(m === 3 && f.precision !== 'accurate'))
      errors[key + 'time'] = '请选择出生时间';
    if (m === 3 && f.precision === 'approximate' && !f.slot) errors.slot = '请选择一个时段';
    if (m >= 2 && !p.city) errors[key + 'city'] = m === 2 ? '请选择起局地点' : '请选择出生地';
    if (m !== 3 && p.city?.overseas) errors[key + 'city'] = '请重新选择境内或港澳台城市';
  }
  if (m === 3) {
    const w = wall(f);
    if (w.nonexistent) errors.metime = '夏令时拨快，当地没有这一时刻，请重新选择。';
    if (w.ambiguous && !f.dst) errors.dst = '请选择第一次或第二次。';
  }
  a.errors = errors;
  if (Object.keys(errors).length) {
    if (m === 4) a.show = Object.keys(errors)[0].startsWith('me') ? 'me' : 'other';
    render();
    $('[data-error]')?.scrollIntoView({ block: 'center' });
    return false;
  }
  return true;
}
function savePos() {
  const main = $('main');
  if (!main || !S) return;
  if (S.route === 'history') S.hp = main.scrollTop;
  if (S.route !== 'home' && S.route !== 'record') return;
  const a = reading();
  if (main.classList.contains('form')) a.fp = main.scrollTop;
  if (main.classList.contains('result')) {
    a.rp = main.scrollTop;
    a.folds = all('main details').map((d) => d.open);
    a.dx = $('.decades')?.scrollLeft;
  }
}
function navigate(route) {
  savePos();
  S.route = route;
  S.ov = '';
  render();
}
function toast(t) {
  const n = $('#toast');
  clearTimeout(notice);
  n.textContent = t;
  n.hidden = false;
  notice = setTimeout(() => (n.hidden = true), 2600);
}
function overlay(k, key = '') {
  S.focus = document.activeElement?.dataset?.a;
  S.ov = k;
  S.key = key;
  layer();
  $('#layer button:not([disabled])')?.focus({ preventScroll: true });
}
function closeLayer() {
  S.ov = '';
  layer();
  if (S.focus) $(`[data-a="${S.focus}"]`)?.focus({ preventScroll: true });
}
function tab(m) {
  savePos();
  share();
  S.m = m;
  S.route = 'home';
  sync(m);
  render();
}
function load(rec, ro = false) {
  const a = ro ? (S.read = homeState()) : u();
  a.result = rec;
  a.rel = rec.f.rel;
  a.focus = {};
  a.f = clone(rec.f);
  a.edit = false;
  a.rp = 0;
  a.folds = [];
  a.dx = 0;
  a.dirty = false;
  a.errors = {};
  a.fp = 0;
  if (ro) S.route = 'record';
}
function edit(rec, history = false) {
  savePos();
  S.ov = '';
  if (history) {
    S.prior ??= {};
    S.prior[rec.m] = {
      record: S.read.result,
      source: S.m,
      slot: clone(S.prior[rec.m]?.slot || S.slots[rec.m]),
    };
    S.m = rec.m;
  }
  const a = u();
  a.f = clone(rec.f);
  a.edit = true;
  a.fp = 0;
  a.errors = {};
  a.dirty = true;
  a.show = '';
  if (rec.m === 4) a.f.agree = false;
  if (rec.m === 2) a.f.manual = true;
  S.route = 'home';
  render();
}
function cancelEdit() {
  if (S.prior?.[S.m]) {
    const prior = S.prior[S.m];
    delete S.prior[S.m];
    S.slots[S.m] = prior.slot;
    S.m = prior.source;
    if (S.records.some((r) => r.id === prior.record.id)) load(prior.record, true);
    else S.route = 'history';
  } else {
    const a = u();
    a.edit = false;
    a.dirty = false;
    a.f = clone(a.result.f);
    a.errors = {};
  }
  render();
}
function back() {
  if (document.activeElement?.matches('input')) {
    document.activeElement.blur();
    return;
  }
  if (S.ov) {
    if (S.ov === 'saveFail') return justRead();
    closeLayer();
    return;
  }
  switch (S.route) {
    case 'waiting':
    case 'processing':
      abort();
      S.route = S.route === 'waiting' ? 'home' : 'settings';
      render();
      return;
    case 'settings':
    case 'record':
    case 'old':
      navigate('history');
      return;
    case 'files':
      navigate('settings');
      toast('已取消，原有记录不变');
      return;
    case 'history':
    case 'choose':
    case 'launch':
    case 'city':
      navigate('home');
      return;
  }
  if (u().edit) return cancelEdit();
  if (u().result) {
    const a = u();
    a.result = null;
    a.dirty = false;
    sync(S.m);
    a.f.agree = false;
    a.fp = 0;
    render();
    return;
  }
  if (S.m) return tab(0);
  toast('已到八字首页');
}
function abort() {
  if (task) {
    task.worker?.terminate();
    clearTimeout(task.timer);
    clearTimeout(task.finish);
    task = null;
  }
  clearTimeout(animTimer);
}
function run(mode = '') {
  if (task || !validate() || (S.m === 4 && !u().f.agree)) return;
  if (!mode) mode = $('#sim')?.value || '';
  if ($('#sim')) $('#sim').value = '';
  if (S.m === 2 && !u().f.manual) Object.assign(u().f.q, now());
  const data = { f: prepare(S.m, u().f), m: S.m, at: Date.now() };
  savePos();
  S.ov = '';
  S.route = 'waiting';
  S.skip = matchMedia('(prefers-reduced-motion:reduce)').matches || S.motion === 'low';
  render();
  const t = (task = {
    start: performance.now(),
    id: crypto.randomUUID?.() || String(Date.now()),
    mode,
    data,
  });
  t.timer = setTimeout(() => fail('timeout'), mode === 'timeout' ? 2400 : 120000);
  if (!S.skip) animTimer = setTimeout(skip, S.motion === 'high' ? 950 : 720);
  if (mode === 'timeout') return;
  const blob = URL.createObjectURL(new Blob([workerSrc], { type: 'text/javascript' }));
  function fail(k, reason = '') {
    if (task !== t) return;
    abort();
    S.route = 'home';
    S.reason = reason;
    render();
    overlay(k);
  }
  try {
    t.worker = new Worker(blob);
    URL.revokeObjectURL(blob);
    t.worker.onerror = () => fail('failed');
    t.worker.onmessage = ({ data: reply }) => {
      if (task !== t) return;
      if (!reply.ok) return fail('failed', reply.reason);
      if (mode === 'failed') return fail('failed');
      t.record = { ...data, payload: reply.payload, id: t.id, stamp: Date.now() };
      if (mode === 'slow') t.finish = setTimeout(() => settle(t), 4100);
      else if (S.skip) settle(t);
    };
    t.worker.postMessage(data);
  } catch {
    fail('failed');
  }
}
function skip() {
  S.skip = true;
  if (task?.record && task.mode !== 'slow') settle(task);
  else if (S.route === 'waiting') render();
}
function settle(t) {
  if (!t || task !== t) return;
  abort();
  S.pending = t.record;
  if (t.mode === 'saveFail') {
    S.route = 'home';
    render();
    overlay('saveFail');
  } else save();
}
function showPending() {
  if (S.prior) delete S.prior[S.m];
  S.route = 'home';
  S.ov = '';
  load(S.pending);
  S.pending = null;
  render();
}
function justRead() {
  showPending();
  toast('仅本次查看，未保存到历史');
}
function save() {
  const rec = S.pending;
  if (!rec) return;
  if (!S.records.some((r) => r.id === rec.id)) S.records.unshift(rec);
  if (rec.m !== 2) {
    const p = clone(rec.f.me);
    if (rec.m === 3) {
      const old = S.shared || S.last,
        oldDate = old?.date ? (old.cal === 'solar' ? old.date : convert(old.date, 'lunar')) : null;
      const same = oldDate && iso(oldDate) === iso(p.date) && old.name === p.name;
      if (rec.f.precision !== 'accurate') p.time = same ? old.time : '';
      if (same && old.cal === 'lunar') {
        p.date = old.date;
        p.cal = 'lunar';
      }
      delete p.solar;
    }
    S.last = p;
    S.shared = clone(p);
    const a = u();
    a.edit = false;
    a.dirty = true;
    a.f.me = clone(p);
    if (rec.m === 3 && p.cal === 'lunar') {
      a.f.me.date = convert(p.date, 'lunar');
      a.f.me.cal = 'solar';
    }
    share();
  }
  showPending();
}
function processFile(k) {
  S.route = 'processing';
  S.ov = '';
  render();
  task = {
    timer: setTimeout(() => {
      task = null;
      S.route = 'settings';
      render();
      if (k === 'export') {
        S.backup = clone(S.records);
        overlay('saved');
        return;
      }
      if (k === 'ok') {
        const restore = S.backup || [
          { ...clone(samples.shift), id: 'import-demo', stamp: Date.parse('2025-12-15') },
        ];
        const add = restore.filter((a) => !S.records.some((b) => b.id === a.id));
        S.added = add.length;
        S.records = [...S.records, ...add].sort((a, b) => b.stamp - a.stamp);
        overlay(add.length ? 'done' : 'dup');
      } else overlay(k);
    }, 850),
  };
}
function action(a, ev) {
  const [k, v, z] = a.split(':'),
    s = u(),
    f = s.f;
  if (
    ['processing', 'waiting'].includes(S.route) &&
    !['skip', 'abort', 'back', 'jump', 'size', 'font'].includes(k)
  )
    return;
  if (S.ov && ev?.target?.closest('#lab') && k !== 'jump' && k !== 'back') return back();
  if (S.ov && ['back', 'close'].includes(k)) {
    if (S.ov === 'saveFail') return justRead();
    return closeLayer();
  }
  switch (k) {
    case 'jump':
      return jump(v);
    case 'home':
      return navigate('home');
    case 'tab':
      return tab(+v);
    case 'history':
      S.filter = 'all';
      S.hp = 0;
      return navigate('history');
    case 'settings':
    case 'choose':
      return navigate(k);
    case 'record': {
      savePos();
      const rec = S.records.find((r) => r.id === v);
      if (rec.old) return navigate('old');
      load(rec, true);
      return render();
    }
    case 'again':
      if (S.slots[S.read.result.m].dirty) return overlay('replace');
      return edit(S.read.result, true);
    case 'replace':
      return edit(S.read.result, true);
    case 'delete':
      return overlay('delete', v);
    case 'confirmDelete':
      S.records = S.records.filter((r) => r.id !== S.key);
      S.ov = '';
      render();
      return toast('记录已删除');
    case 'filter':
      S.filter = v === 'all' ? 'all' : String('abcde'.indexOf(v));
      S.hp = 0;
      return render();
    case 'take':
      f.me = clone(S.records.find((r) => r.id === v).f.me);
      if (f.me.city?.overseas) f.me.city = null;
      f.from = v;
      s.dirty = true;
      s.show = '';
      s.errors = {};
      return navigate('home');
    case 'dialog':
      return overlay(v);
    case 'export':
    case 'import':
      S.exporting = k === 'export';
      return navigate('files');
    case 'pickFile':
      return navigate('files');
    case 'process':
      return processFile(v);
    case 'seeHistory':
      S.filter = 'all';
      S.hp = 0;
      return navigate('history');
    case 'clear':
      S.last = null;
      S.shared = null;
      S.prior = null;
      S.slots.forEach((slot, i) => {
        if (i !== 2) Object.assign(slot, homeState());
      });
      S.ov = '';
      render();
      return toast('本人资料已清除');
    case 'motion':
      S.motion = v;
      break;
    case 'sample':
      s.f = sample(S.m);
      s.errors = {};
      s.dirty = true;
      s.show = '';
      s.fp = 0;
      render();
      return toast('已填入虚构示例');
    case 'edit':
      return edit(s.result);
    case 'cancelEdit':
      return cancelEdit();
    case 'submit':
    case 'retry':
      return run();
    case 'save':
      return save();
    case 'justRead':
      return justRead();
    case 'skip':
      return skip();
    case 'back':
    case 'abort':
      return back();
    case 'expand':
      s.show = s.show === v ? '' : v;
      break;
    case 'gender':
      f[v].sex = z;
      changed(v, 'sex');
      break;
    case 'date':
    case 'time':
      return startPicker(k, v);
    case 'calendar': {
      const d = S.picker;
      if (d.cal !== v) {
        S.picker = { ...convert(d, d.cal), cal: v };
        layer();
      }
      return;
    }
    case 'period':
      S.picker.hour = +v * 2;
      S.picker.minute = 0;
      return layer();
    case 'ok':
      return finishPicker();
    case 'city':
      S.target = v;
      return navigate('city');
    case 'loc':
      f[S.target].city = cities[+v] || null;
      changed(S.target, 'city');
      return navigate('home');
    case 'pick':
      if (v === 'rel' && f.rel !== z) f.tags = [];
      if (v === 'precision') {
        delete s.errors.metime;
        delete s.errors.slot;
        delete s.errors.dst;
      }
      f[v] = z;
      s.dirty = true;
      delete s.errors[v];
      break;
    case 'now':
      Object.assign(f.q, now());
      f.manual = false;
      break;
    case 'slot':
      return overlay('slot');
    case 'slotPick':
      f.slot = a.slice(9);
      delete s.errors.slot;
      s.dirty = true;
      S.ov = '';
      break;
    case 'tag':
      f.tags = f.tags.includes(v) ? f.tags.filter((x) => x !== v) : f.tags.concat(v);
      s.dirty = true;
      break;
    case 'agree':
      f.agree = !f.agree;
      s.dirty = true;
      break;
    case 'view': {
      const a = reading();
      if (a.rel === v) return;
      a.rel = v;
      a.folds = [];
      a.rp = $('.rel-tabs').offsetTop;
      render();
      $(`[data-a="view:${v}"]`)?.focus({ preventScroll: true });
      return;
    }
    case 'focus': {
      savePos();
      const a = reading(),
        data = a.result.f;
      const tag = relOptions.find((o) => o.key === a.rel).focusTags[+v];
      const set = a.focus[a.rel] ?? (a.rel === data.rel ? data.tags : []);
      a.focus[a.rel] = set.includes(tag) ? set.filter((t) => t !== tag) : [...set, tag];
      render();
      $(`[data-a="focus:${v}"]`)?.focus({ preventScroll: true });
      return;
    }
    case 'explain': {
      const panel = $('#explanation'),
        row = ev.target.closest('button');
      const show = row.getAttribute('aria-expanded') !== 'true';
      all('.stars button').forEach((n) =>
        n.setAttribute('aria-expanded', String(show && n === row))
      );
      const chart = reading().result.payload.chart;
      const star = chart.palaces[+S.key.split(':')[1]].majorStars[+v].name;
      panel.textContent = chart.personalizedGlossary?.[star] || gloss(star) || '暂无术语说明';
      panel.hidden = !show;
      if (show) panel.scrollIntoView({ block: 'nearest' });
      return;
    }
    case 'detail':
      return overlay('detail', a.slice(7));
    case 'wheel': {
      const rect = $('.wheel').getBoundingClientRect();
      const dist = (n) =>
        Math.hypot(
          ((ev.clientX - rect.left) * 344) / rect.width - n.dataset.x,
          ((ev.clientY - rect.top) * 344) / rect.height - n.dataset.y
        );
      const g = all('[data-star]').sort((a, b) => dist(a) - dist(b))[0];
      if (g) return overlay('detail', 'star:' + g.dataset.star);
      return;
    }
    case 'top':
      $('main').scrollTop = 0;
      return;
    default:
      return;
  }
  savePos();
  render();
}
function lab() {
  $('#lab').innerHTML =
    `<div class="labtitle"><div class="appicon">${icon('brand', 39)}</div><div><h1>问春风</h1><small>遇事不决，可问春风</small></div></div>
 <div class="caption">页面预览</div><div class="routes">${join(modules, (t, i) => `<div id="route${i}">${icon(i, 21)}<strong>${t}</strong>${btn('jump:f' + i, '填写')}${btn('jump:r' + i, '结果')}</div>`)}</div>
 <div class="controls">${btn('back', icon('back', 17) + '返回')}${btn('jump:history', '历史')}${btn('jump:settings', '设置')}</div>
 <div class="caption">预览选项</div><div class="selects"><select id="size" aria-label="预览尺寸">${join(['390x844', '360x760', '360x640', '430x932', '800x600'], (t) => `<option value="${t}">${t.replace('x', ' × ')}</option>`)}</select><select id="font" aria-label="正文字号"><option value="100">字号 100%</option><option value="130">字号 130%</option><option value="160">字号 160%</option></select></div>
 <select id="scene" aria-label="跳转状态"><option value="">更多页面和特殊状态</option>${join(groups, ([id, t, items]) => `<optgroup label="${t}">${join(Object.entries(items), ([k, v]) => `<option value="${k}">${v}</option>`)}</optgroup>`)}</select>
 <select id="sim" aria-label="下次模拟"><option value="">下次排盘 · 正常</option><option value="slow">延迟返回</option><option value="failed">计算失败</option><option value="timeout">计算超时</option><option value="saveFail">写入失败</option></select>
 <div class="links"><a href="index.html">全部样稿 ${icon('go', 14)}</a><a href="compare.html" target="_blank" rel="noopener">新旧对照 ${icon('go', 14)}</a></div>
 <p>点手机内的「填入示例」即可试排。<br>左侧跳转会重置体验，备份和更新为模拟。</p>`;
}
function resize() {
  const [w, h] = S.labSize.split('x').map(Number);
  const mobile =
    standalone ||
    innerWidth < 750 ||
    (matchMedia('(pointer:coarse)').matches && innerWidth <= 1100);
  document.body.classList.toggle('mobile', mobile);
  document.documentElement.style.setProperty('--font', S.font / 100 + 'px');
  const scale = mobile ? 1 : Math.min(1, (innerHeight - 58) / h, (innerWidth - 370) / w);
  for (const [k, v] of Object.entries({
    w: w + 'px',
    h: h + 'px',
    scale,
    fw: w * scale + 'px',
    fh: h * scale + 'px',
  }))
    document.documentElement.style.setProperty('--' + k, v);
}
function render() {
  $('#toast').hidden = true;
  const a = reading(),
    name = S.route;
  const h = {
    home: () =>
      blocked(S.m) ? unsupported() : a.result && !a.edit ? result(a.result, false) : form(),
    history: () => historyPage(false),
    choose: () => historyPage(true),
    settings,
    record: () => result(a.result, true),
    old: () =>
      pageFrame(
        empty('book', '记录来自旧版本', '这条记录的格式暂不支持显示，可保留并随档案导出。'),
        '记录详情'
      ),
    city: cityPage,
    launch: () => launch(),
    waiting: () => launch(true),
    files,
    processing: () =>
      pageFrame(
        empty(
          'save',
          '正在处理备份',
          '请稍候。取消不会改动现有档案。',
          btn('back', '取消', 'secondary')
        ),
        '备份与设置'
      ),
  }[name]();
  const page = $('#page');
  page.innerHTML = h;
  page.dataset.route = name;
  $('#phone').classList.toggle('large', S.font !== '100');
  $('#phone').classList.toggle('power', S.motion === 'low');
  const main = $('main');
  page.classList.toggle('classic', !!main?.classList.contains('result'));
  page.classList.remove('is-scrolled');
  if (main?.classList.contains('result')) {
    const compact = () => page.classList.toggle('is-scrolled', main.scrollTop > 90);
    main.onscroll = compact;
    all('main details').forEach((d, i) => (d.open = a.folds[i] ?? d.open));
    main.scrollTop = a.rp;
    compact();
    if ($('.decades'))
      $('.decades').scrollLeft = a.dx ?? Math.max(0, ($('.decades .today')?.offsetLeft || 0) - 125);
  }
  if (main?.classList.contains('form')) {
    main.scrollTop = a.fp;
    main.onscroll = () => main.classList.toggle('scrolled', main.scrollTop > 80);
  }
  if (name === 'history') main.scrollTop = S.hp;
  all('.routes>div').forEach((el, i) => el.classList.toggle('active', S.m === i));
  layer();
}
function jump(k) {
  reset();
  const i = +k.slice(-1);
  if (/^[rshdf][0-4]$/.test(k) || /^demo[0-4]$/.test(k)) {
    S.m = i;
    if (k.startsWith('demo')) {
      u().f = sample(i);
      u().dirty = true;
    } else if (k[0] !== 'f') load(clone(samples[i]), k[0] === 'h');
  }
  if (['dense', 'shift', 'raw', 'approx', 'unknown', 'polar'].includes(k)) {
    S.m = samples[k].m;
    load(clone(samples[k]));
  }
  if (['marriage', 'friendship', 'partnership', 'compare'].includes(k)) {
    S.m = 4;
    load(clone(samples[4]));
    if (k !== 'compare') u().rel = k;
  }
  if (['moreQ', 'moreA', 'morePair', 'partner'].includes(k)) {
    S.m = k === 'moreQ' ? 2 : k === 'moreA' ? 3 : 4;
    u().f = sample(S.m);
    u().dirty = true;
    if (k === 'partner') u().show = 'other';
    if (k === 'morePair') {
      u().f.rel = 'partnership';
      u().f.tags = ['如何分工', '如何决策'];
      u().f.agree = true;
    }
  }
  if (k === 'edit') {
    load(clone(samples[0]));
    return edit(u().result);
  }
  if (k === 'core') {
    S.m = 1;
    load(clone(samples[1]));
  }
  if (k === 'middle') {
    S.m = 2;
    load(clone(samples[2]));
  }
  if (k === 'decade') load(clone(samples[0]));
  if (
    [
      'date',
      'time',
      'lunar',
      'city',
      'error',
      'failed',
      'timeout',
      'saveFail',
      'waiting',
      'pending',
    ].includes(k)
  ) {
    u().f = sample(0);
    u().dirty = true;
  }
  if (k === 'lunar') u().f.me.date = day('2023-03-23');
  if (['long', 'agree', 'choose'].includes(k)) {
    S.m = 4;
    u().f = sample(4, k);
    u().f.agree = k === 'agree';
    u().dirty = true;
  }
  if (['repeat', 'gap', 'slot', 'unknownForm'].includes(k)) {
    S.m = 3;
    u().f = sample(3, k === 'unknownForm' ? 'unknown' : k);
    if (k === 'slot') u().f.precision = 'approximate';
    u().dirty = true;
  }
  if (['history', 'empty', 'delete'].includes(k)) {
    S.route = 'history';
    if (k === 'empty') S.records = [];
  }
  if (['old', 'launch', 'choose', 'processing', 'city', 'files', 'settings'].includes(k))
    S.route = k;
  if (k === 'processing' && !window.staticShot) return processFile('ok');
  if (k === 'saveFile') {
    S.route = 'files';
    S.exporting = true;
  }
  if (k === 'waiting' || k === 'pending') {
    if (!window.staticShot) {
      run(k === 'pending' ? 'slow' : '');
      if (k === 'pending') skip();
      return;
    }
    S.route = 'waiting';
    S.skip = k === 'pending';
  }
  if (k === 'city') S.target = 'me';
  if (k === 'all' || k === 'astro') {
    S.blocked = k;
    S.m = k === 'astro' ? 3 : 0;
  }
  if (
    [
      'export',
      'clear',
      'privacy',
      'license',
      'update',
      'offline',
      'corrupt',
      'version',
      'dup',
      'failure',
      'done',
      'saved',
    ].includes(k)
  ) {
    S.route = 'settings';
    S.ov = k;
  }
  if (k === 'saveFail') S.pending = { ...clone(samples[0]), id: 'recover', stamp: Date.now() };
  render();
  if (['marriage', 'friendship', 'partnership', 'd4'].includes(k))
    $('main').scrollTop = $('.rel-tabs').offsetTop;
  if (k === 'decade') $('main').scrollTop = $('.dy').offsetTop - 110;
  if (k === 'd3') $('main').scrollTop = Math.max(0, $('.wheel-wrap').offsetTop - 26);
  if (k === 'delete') overlay(k, S.records[0].id);
  if (['saveFail', 'failed', 'timeout', 'slot'].includes(k)) overlay(k);
  if (/^d\d$/.test(k)) overlay('detail', ['pillar:2', 'palace:2', 'q:9', 'star:sun', 'score'][i]);
  if (['middle', 'core', 'decade'].includes(k))
    overlay('detail', k === 'middle' ? 'q:5' : k === 'decade' ? 'decade:3' : 'core');
  if (['date', 'time', 'lunar'].includes(k)) {
    startPicker(k === 'time' ? 'time' : 'date', 'me');
    if (k === 'lunar') action('calendar:lunar');
  }
  if (k === 'error') {
    u().f = draft();
    validate();
  }
  if (k === 'gap') validate();
  if (k === 'repeat') $('.dst')?.scrollIntoView({ block: 'center' });
  if (k === 'long') $('.personShort')?.scrollIntoView({ block: 'center' });
  if (['moreQ', 'moreA', 'morePair', 'partner'].includes(k)) {
    const main = $('main');
    main.scrollTop =
      k === 'partner'
        ? $('.person:last-of-type').offsetTop + $('.sky').offsetHeight - 50
        : main.scrollHeight;
    main.classList.toggle('scrolled', main.scrollTop > 80);
  }
  if (/^s\d$/.test(k) || k === 'compare') {
    const el = $(k === 'compare' ? '.compare' : '#read'),
      main = $('main');
    main.scrollTop =
      el.getBoundingClientRect().top - main.getBoundingClientRect().top - (S.m === 4 ? 60 : 0);
  }
}
document.addEventListener('click', (ev) => {
  const a = ev.target.closest('[data-a]');
  if (!a) return;
  if (a.matches('.scrim') && S.ov === 'saveFail') return;
  action(a.dataset.a, ev);
});
document.addEventListener('input', ({ target: t }) => {
  if (t.dataset.name) {
    const k = t.dataset.name;
    u().f[k].name = t.value;
    changed(k, 'name');
    if (k === 'other') {
      $('.consent').setAttribute('aria-checked', 'false');
      $('.consent i').innerHTML = '';
      $('footer .primary').disabled = true;
    }
  }
  if (t.type === 'search') {
    $('#matches').innerHTML = cityResults(t.value);
    $('main').scrollTop = 0;
  }
});
document.addEventListener('change', ({ target: t }) => {
  if (t.dataset.part) return pickerPart(t.dataset.part, +t.value);
  if (t.id === 'scene' && t.value) {
    jump(t.value);
    t.value = '';
  }
  if (t.id === 'size' || t.id === 'font') {
    savePos();
    S.labSize = $('#size').value;
    S.font = $('#font').value;
    resize();
    render();
  }
});
document.addEventListener('keydown', (ev) => {
  // 打开着弹窗或抽屉（dialog）时，back() 只关最上层那一个
  if (ev.key === 'Escape' && !ev.defaultPrevented) {
    ev.preventDefault();
    back();
  }
  if (ev.key === 'Enter' && ev.target.tagName === 'INPUT') ev.target.blur();
  if (ev.key === 'Tab' && S.ov) {
    const controls = all('#layer :is(button,select,[tabindex],summary)');
    const first = controls[0],
      last = controls.at(-1);
    if (document.activeElement === (ev.shiftKey ? first : last)) {
      ev.preventDefault();
      (ev.shiftKey ? last : first).focus();
    }
  }
});
window.addEventListener('resize', resize);
document.addEventListener('focusin', (ev) => {
  if (ev.target.matches('[data-name]')) ev.target.scrollIntoView({ block: 'center' });
});
document.addEventListener('visibilitychange', () =>
  document.body.classList.toggle('paused', document.hidden)
);
if (location.protocol !== 'file:') {
  history.replaceState({ base: true }, '');
  history.pushState({ preview: true }, '');
  onpopstate = () => {
    if (S.route === 'home' && !S.ov && !u().edit && !u().result && !S.m) {
      history.back();
      return;
    }
    history.pushState({ preview: true }, '');
    back();
  };
}
lab();
S = initial();
resize();
jump(params.get('screen') || params.get('page') || 'f0');
if (params.has('zoom')) {
  S.font = params.get('zoom');
  resize();
  render();
}
