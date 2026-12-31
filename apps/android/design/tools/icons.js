const {
  cities,
  relOptions,
  slots,
  gloss,
  modules,
  titles,
  cats,
  methods,
  topics,
  relations,
  pad,
  clock,
  branch,
  iso,
  now,
  day,
  convert,
  mn,
  dn,
  dateLabel,
  months,
  city,
  blank,
  draft,
  sample,
  prepare,
  wall,
} = Model;
const $ = (s, root = document) => root.querySelector(s),
  all = (s, root = document) => [...root.querySelectorAll(s)],
  clone = structuredClone;
const e = (x) =>
  String(x ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
const join = (list, render) => (list ?? []).map(render).join('');
const paths = {
  history: 'M3 11a9 9 0 1 1 2.4 7.1M3 5.5V11h5.5M12 7.5V12l3.5 2',
  user: 'M15.8 7.2a3.8 3.8 0 1 1-7.6 0 3.8 3.8 0 1 1 7.6 0M4.5 20c0-4 3-6.2 7.5-6.2s7.5 2.2 7.5 6.2',
  gender:
    'M13 13.5a5 5 0 1 1-10 0 5 5 0 1 1 10 0M8 18.5V22m-2.5-1.5h5M19 9a5 5 0 1 1-10 0 5 5 0 1 1 10 0M17.7 5.4 21 2m-4 0h4v4',
  date: 'M4 6q0-1 1-1h14q1 0 1 1v13q0 1-1 1H5q-1 0-1-1ZM4 10h16M8 3v4m8-4v4m-8 7h2m4 0h2',
  time: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6.5V12l4 2.5',
  city: 'M12 21Q4.5 14 4.5 9.5a7.5 7.5 0 1 1 15 0Q19.5 14 12 21ZM15 9.5a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  go: 'm9 6 6 6-6 6',
  down: 'm6 9 6 6 6-6',
  back: 'm14 5-7 7 7 7M7 12h14',
  close: 'M6 6l12 12M6 18 18 6',
  next: 'M3 12h17m-7-6 7 6-7 6',
  shield: 'M12 2.6 20 6v6q0 6-8 9-8-3-8-9V6ZM8.5 12l2.3 2.3 4.8-5',
  edit: 'm4 16 12-12q1-1 2 0l2 2q1 1 0 2L8 20l-5 1ZM14 6l4 4M13 21h8',
  sparkle: 'm10 4 1.9 6.1L18 12l-6.1 1.9L10 20l-1.9-6.1L2 12l6.1-1.9ZM19 2v6m-3-3h6',
  check: 'm5 12 5 5L20 7',
  delete: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15m-8 4v7m4-7v7',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  settings:
    'M3 7h10m5 0h3M3 17h3m5 0h10M18 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M11 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
  book: 'M5 3h15v18H6a2 2 0 0 1-2-2V5a2 2 0 0 1 1-2M4 18q0-2 2-2h14M9 3v7l2.5-1.6L14 10V3',
  save: 'M4 14v6h16v-6M12 3v12m-5-5 5 5 5-5',
  load: 'M4 14v6h16v-6M12 15V3M7 8l5-5 5 5',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5M12 7.6V8',
  0: 'M2 19h20M3 6h3v10H3zM8 4h3v12H8zM13 7h3v9h-3zM18 4h3v12h-3z',
  1: 'M3 3h18v18H3zM3 8h18M3 16h18M8 3v18M16 3v18M12 3v5M12 16v5M3 12h5m8 0h5',
  2: 'M3 3h18v18H3zM3 9h18M3 15h18M9 3v18M15 3v18M11.5 12h1',
  3: 'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M4 12C-7 24 29 5 20 7M12 8v5m-2.5-2.5h5M19 2v3m-1.5-1.5h3',
  4: 'M14 12a6 6 0 1 1-12 0 6 6 0 1 1 12 0M22 12a6 6 0 1 1-12 0 6 6 0 1 1 12 0M12 2v2m0 16v2',
};
function icon(k, s = 20) {
  if (k === 'brand')
    return `<svg class="ico wind" aria-hidden="true" width="${s}" height="${s}" viewBox="0 0 96 96" fill="currentColor">${wind}</svg>`;
  return `<svg class="ico" aria-hidden="true" viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="${typeof k === 'number' ? 1.32 : 1.6}" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[k]}"/></svg>`;
}
const btn = (a, t, cls = '', attr = '') =>
  `<button type="button" data-a="${e(a)}" class="${cls}" ${attr}>${t}</button>`;
const ib = (a, k, label) => btn(a, icon(k, 22), 'ib', `aria-label="${label}"`);
const primary = (a, t, disabled = false) => btn(a, t, 'primary', disabled ? 'disabled' : '');
const hint = (t, c = '') => `<p class="hint ${c}">${t}</p>`;
const head = (t, right = '', back = true) =>
  `<header>${back ? ib('back', 'back', '返回') : ''}<h1>${t}</h1>${right}</header>`;
const historyBtn = () => btn('history', icon('history', 18) + '历史', 'hist');
const nav = () =>
  `<nav aria-label="排盘模块">${join(modules, (t, i) => btn('tab:' + i, icon(i, 25) + t, '', S.m === i ? 'aria-current="page"' : ''))}</nav>`;
const seg = (a, opts, v, c = '') =>
  `<div class="seg ${c}">${join(Object.entries(opts), ([k, t]) => btn(a + ':' + k, t, '', `aria-pressed="${k === v}"`))}</div>`;
const chips = (a, opts, v, c = '') =>
  `<div class="chips ${c}">${join(Object.entries(opts), ([k, t]) => btn(a + ':' + k, t, '', `aria-pressed="${Array.isArray(v) ? v.includes(k) : v === k}"`))}</div>`;
const bar = (t, end = '') => `<div class="bar"><h2>${t}</h2>${end}</div>`;
const sub = (t) => `<h3>${t}</h3>`;
const line = (a, k, t, more = '') =>
  btn(
    a,
    (k !== null ? icon(k) : '') +
      `<span>${t}</span>` +
      (more ? `<small>${more}</small>` : '') +
      icon('go', 17),
    'line'
  );
const go = icon('go', 17);
const body = (html, c = '') => `<main class="${c}">${html}</main>`;
const labelCity = (c) =>
  e(c?.fullName?.replace(/市.{2}城区/, '市').replace('新疆维吾尔自治区', '新疆'));
const pageFrame = (content, title = '', foot = '') => head(title) + body(content, 'pad') + foot;
const dock = (content) => `<footer>${content}</footer>`;
const notes = (arr) => join(arr, (t) => `<p>${e(t)}</p>`);
const titleCase = (s) => (s.endsWith('宫') ? s : s + '宫');
const textTime = (f) =>
  f.precision === 'unknown'
    ? '时间未知'
    : f.precision === 'approximate'
      ? f.slot.replace('-', '–')
      : f.me.time;
