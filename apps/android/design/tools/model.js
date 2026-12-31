import {
  Lunar,
  Solar,
  LunarYear,
} from '../../../../packages/shared/node_modules/lunar-javascript/index.js';
import { resolveLocalWallTime } from '@repo/shared/birth-time';
import { RELATION_OPTIONS } from '@repo/destiny-engine/compatibility/relation-copy';
import {
  APPROXIMATE_SLOTS,
  formatUtcOffset,
} from '@repo/destiny-engine/astrology/form-profile';
import { getBaseGlossary } from '@repo/shared/ziwei-glossary';
import placesFile from '../../../../apps/android/app/src/main/assets/birthplaces.json';
export const cities = placesFile.places,
  relOptions = RELATION_OPTIONS,
  slots = APPROXIMATE_SLOTS,
  gloss = getBaseGlossary;
export const modules = ['八字', '紫微', '奇门', '星座', '合盘'],
  titles = ['八字命盘', '紫微斗数', '奇门遁甲', '星座寰宇', '八字合盘'];
export const cats = {
    career: '事业发展',
    wealth: '财务投资',
    love: '感情关系',
    health: '健康状态',
    decision: '重要决策',
    study: '学业进修',
    other: '其他问题',
  },
  methods = { chaibu: '拆补法', zhirun: '置闰法', maoshan: '茅山法' },
  topics = { self: '认识自己', love: '感情关系', career: '事业方向', recent: '近期状态' },
  relations = Object.fromEntries(relOptions.map((o) => [o.key, o.label]));
export const pad = (n) => String(n).padStart(2, '0'),
  iso = (d) => [d.year, pad(d.month), pad(d.day)].join('-'),
  clock = (d) => pad(d.hour) + ':' + pad(d.minute),
  branch = (t) => '子丑寅卯辰巳午未申酉戌亥'[Math.floor((+t.slice(0, 2) + 1) / 2) % 12] + '时';
export function now() {
  const t = new Date();
  return {
    date: iso({ year: t.getFullYear(), month: t.getMonth() + 1, day: t.getDate() }),
    time: clock({ hour: t.getHours(), minute: t.getMinutes() }),
  };
}
export const day = (s) => {
  let [year, month, day] = s.split('-').map(Number);
  return { year, month, day };
};
export function convert(d, from) {
  const b =
    from === 'solar'
      ? Solar.fromYmd(d.year, d.month, d.day).getLunar()
      : Lunar.fromYmd(d.year, d.isLeapMonth ? -d.month : d.month, d.day).getSolar();
  return {
    year: b.getYear(),
    month: Math.abs(b.getMonth()),
    day: b.getDay(),
    ...(from === 'solar' ? { isLeapMonth: b.getMonth() < 0 } : {}),
  };
}
export const mn = (k) => (k < 0 ? '闰' : '') + '正二三四五六七八九十冬腊'[Math.abs(k) - 1] + '月',
  dn = (n) =>
    n === 10
      ? '初十'
      : n === 20
        ? '二十'
        : n === 30
          ? '三十'
          : '初十廿'[Math.floor(n / 10)] + '一二三四五六七八九'[(n % 10) - 1];
export const dateLabel = (d, cal) =>
  cal === 'lunar'
    ? d.year + '年' + mn(d.month * (d.isLeapMonth ? -1 : 1)) + dn(d.day)
    : `${d.year}年${d.month}月${d.day}日`;
export const months = (y, c) =>
  c === 'solar'
    ? Array.from({ length: 12 }, (_, i) => [i + 1, new Date(y, i + 1, 0).getDate()])
    : LunarYear.fromYear(y)
        .getMonths()
        .filter((m) => m.getYear() === y)
        .map((m) => [m.getMonth(), m.getDayCount()]);
export function city(s) {
  return cities.find((c) => c.fullName.includes(s));
}
export const blank = () => ({
  name: '',
  sex: 'male',
  cal: 'solar',
  date: null,
  time: '',
  city: null,
});
export const draft = (me = blank()) => ({
  me: structuredClone(me),
  other: { ...blank(), sex: 'female' },
  q: { ...now(), city: null },
  manual: false,
  precision: 'accurate',
  slot: '',
  dst: '',
  topic: 'self',
  category: 'career',
  juMethod: 'chaibu',
  outputLength: 'detailed',
  rel: 'romance',
  tags: [],
  agree: false,
  from: null,
});
export function sample(m, k = '') {
  let f = draft(),
    bj = city('北京城区东城');
  f.me = {
    ...f.me,
    name: m === 3 ? '周屿' : '陈默',
    date: day(m === 3 ? '1994-01-10' : '1993-10-13'),
    time: m === 3 ? '10:30' : '09:20',
    city: bj,
  };
  f.other = { ...f.other, name: '林晚', date: day('1995-01-16'), time: '19:40', city: bj };
  f.q = { date: '2026-09-16', time: '20:00', city: bj };
  f.manual = true;
  if (k === 'dense') Object.assign(f.me, { date: day('1993-10-21'), time: '01:20' });
  if (k === 'shift') f.me.city = city('乌鲁木齐市天山区');
  if (k === 'raw') f.me.city = null;
  if (k === 'repeat') Object.assign(f.me, { date: day('1991-09-15'), time: '01:30' });
  if (k === 'gap') Object.assign(f.me, { date: day('1991-04-14'), time: '02:30' });
  if (k === 'approx' || k === 'unknown') {
    f.precision = k === 'approx' ? 'approximate' : 'unknown';
    f.slot = k === 'approx' ? '09:00-12:00' : '';
  }
  if (k === 'polar')
    f.me.city = {
      name: '特罗姆瑟',
      fullName: '挪威特罗姆瑟',
      lat: 69.65,
      lon: 18.96,
      timezone: 'Europe/Oslo',
      overseas: true,
    };
  if (k === 'long') f.me.name = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij';
  return f;
}
export function prepare(m, f) {
  const x = structuredClone(f);
  if (m === 3) {
    x.me.solar = x.me.date;
    if (x.precision !== 'accurate') x.me.time = '';
  }
  return x;
}
export function wall(f) {
  const p = f.me;
  if (!p.date || !p.time || !p.city || f.precision !== 'accurate') return {};
  const [hour, minute] = p.time.split(':').map(Number);
  const resolve = (disambiguation) =>
    resolveLocalWallTime({ ...p.date, hour, minute }, p.city.timezone, { disambiguation });
  const a = resolve('first');
  return {
    ...a,
    labels: a.ambiguous
      ? {
          first: '第一次 ' + formatUtcOffset(a.offsetMinutes),
          second: '第二次 ' + formatUtcOffset(resolve('second').offsetMinutes),
        }
      : null,
  };
}
