/**
 * 出生地展示名格式化：保留数据层 fullName 原值用于搜索与排盘，
 * 仅把「北京市北京城区东城区」「浙江省杭州市上城区」这类无分隔拼接转成「北京 · 东城区」「杭州 · 上城区」。
 */

/** 直辖市伪层级（如「北京市北京城区东城区」中间的「北京城区」） */
const MUNICIPALITY_PREFIX_RE = /^(北京市|上海市|天津市|重庆市)(?:北京城区|上海城区|天津城区|重庆城区)?/;

export function formatBirthplaceLabel(city: { name: string; fullName: string; overseas?: boolean }): string {
  const full = city.fullName.trim();
  if (!full) return city.name.trim();
  if (city.overseas) {
    // 海外数据形如「日本东京」「加拿大温哥华」，无行政层级分隔符，原样返回
    return full;
  }

  const munMatch = full.match(MUNICIPALITY_PREFIX_RE);
  if (munMatch) {
    const cityShort = munMatch[1].slice(0, -1);
    const rest = full.slice(munMatch[0].length);
    return rest ? `${cityShort} · ${rest}` : cityShort;
  }

  // 普通行政区：剥离省/自治区前缀后，取末级前的地级名与末级区/县/市名
  const suffix = city.name.trim();
  if (suffix && full.endsWith(suffix)) {
    const prefix = full.slice(0, full.length - suffix.length);
    const provinceMatch = prefix.match(/^(.+?(?:省|自治区|特别行政区))/);
    const mid = provinceMatch ? prefix.slice(provinceMatch[0].length) : prefix;
    if (mid) {
      // 地级市名去掉末尾「市」，保留「大理白族自治州」「兴安盟」等自治州/盟全称便于识别
      const midDisplay = mid.endsWith('市') && !mid.endsWith('州') ? mid.slice(0, -1) : mid;
      return `${midDisplay} · ${suffix}`;
    }
  }
  return full;
}

/** 搜索前把展示分隔符去掉，保证选中后重开弹层时回显的 label 仍能命中搜索 */
export function normalizeBirthplaceQuery(query: string): string {
  return query.replace(/\s*·\s*/g, '').trim();
}
