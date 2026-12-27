import data from './birthplaces.generated.json';
import type { ChinaTimeZone } from './birth-time';

/** 公用出生城市条目 */
export type Birthplace = {
  name: string;
  fullName: string;
  lat: number;
  lon: number;
  timezone: ChinaTimeZone | string;
  overseas: boolean;
  aliases: string[];
};

/** 带时区的精简城市形状（供星座表单 selectCity 直接消费） */
export type BirthplaceWithTimeZone = {
  name: string;
  lat: number;
  lon: number;
  timezone: string;
  aliases: string[];
};

type GeneratedShape = { version: number; total: number; outlierCount: number; places: Birthplace[] };
const PLACES = (data as GeneratedShape).places;

const POPULAR_NAMES = [
  '北京市北京城区东城区',
  '北京市北京城区朝阳区',
  '上海市上海城区黄浦区',
  '上海市上海城区浦东新区',
  '广东省广州市天河区',
  '广东省深圳市南山区',
  '浙江省杭州市西湖区',
  '四川省成都市武侯区',
  '湖北省武汉市江汉区',
  '江苏省南京市玄武区',
];

/**
 * 搜索出生城市。
 * - scope='china'（默认）：只返回中国大陆、香港、澳门、台湾城市，不返回海外城市。
 * - scope='all'：包含星座可用的海外城市。
 * 支持中文名/全名包含匹配（自动忽略末尾「市」后缀）与拼音/英文别名前缀匹配；
 * 严格匹配一个都没有时走宽松兜底（「北京东城」「北京 东城」→ 北京市北京城区东城区）。
 */
export function searchBirthplaces(
  query: string,
  options: { limit?: number; scope?: 'china' | 'all' } = {}
): Birthplace[] {
  const limit = options.limit ?? 20;
  const scope = options.scope ?? 'china';
  const raw = query.trim().toLowerCase();
  const pool = scope === 'all' ? PLACES : PLACES.filter((p) => !p.overseas);
  if (!raw) return pool.filter(isPopular).slice(0, limit);

  const stripped = raw.endsWith('市') ? raw.slice(0, -1) : raw;

  const matches: Birthplace[] = [];
  // 1. 全名包含优先（如「北京市」「浙江杭州」）
  for (const p of pool) {
    const fn = p.fullName.toLowerCase();
    if (fn.includes(raw) || (stripped !== raw && fn.includes(stripped))) {
      matches.push(p);
      if (matches.length >= limit) return matches;
    }
  }
  // 2. 短名包含或拼音前缀
  for (const p of pool) {
    if (matches.includes(p)) continue;
    const nameLower = p.name.toLowerCase();
    if (nameLower.includes(raw) || (stripped !== raw && nameLower.includes(stripped))) {
      matches.push(p);
    } else if (p.aliases.some((a) => a.startsWith(raw))) {
      matches.push(p);
    }
    if (matches.length >= limit) break;
  }
  // 3. 宽松兜底：严格匹配一个都没有时才启用，避免稀释精确结果
  if (matches.length === 0) {
    const loose = normalizeLoose(raw);
    for (const p of pool) {
      if (isLooseMatch(loose, p.fullName)) {
        matches.push(p);
        if (matches.length >= limit) break;
      }
    }
  }
  return matches;
}

const ADMIN_WORD_RE = /(特别行政区|自治州|自治区|自治县|地区|省|市|区|县)/g;

/** 去掉行政后缀与空白，供宽松匹配使用 */
function normalizeLoose(text: string): string {
  return text.toLowerCase().replace(ADMIN_WORD_RE, '').replace(/\s+/g, '');
}

/**
 * 宽松匹配：query 的字符按顺序出现在 fullName 中，且开头两字连续。
 * 开头连续这一条用来挡住「京东」误命中「北京东城区」这类乱序结果。
 */
function isLooseMatch(query: string, fullName: string): boolean {
  if (query.length < 2) return false;
  const target = normalizeLoose(fullName);
  if (!target.includes(query.slice(0, 2))) return false;
  let i = 0;
  for (const ch of target) {
    if (ch === query[i]) i += 1;
    if (i === query.length) return true;
  }
  return false;
}

export function getPopularBirthplaces(): Birthplace[] {
  const list = POPULAR_NAMES.map((fn) => PLACES.find((p) => p.fullName === fn)).filter(Boolean) as Birthplace[];
  return list.length > 0 ? list : PLACES.slice(0, 8);
}

function isPopular(p: Birthplace): boolean {
  return POPULAR_NAMES.includes(p.fullName);
}

/** 星座表单专用的候选列表（含海外） */
export function searchBirthplacesForAstrology(query: string): Birthplace[] {
  return searchBirthplaces(query, { limit: 8, scope: 'all' });
}
