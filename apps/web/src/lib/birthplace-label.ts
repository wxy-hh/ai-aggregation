/**
 * 出生地展示名格式化：保留数据层 fullName 原值用于搜索与排盘，
 * 仅把「北京市北京城区东城区」「浙江省杭州市上城区」这类无分隔拼接转成「北京 · 东城区」「杭州 · 上城区」。
 * 另提供 splitBirthplaceLabel 供候选下拉拆成「左末级区名 + 右上级城市」两段展示。
 */

export interface BirthplaceLabelInput {
  name: string;
  fullName: string;
  overseas?: boolean;
}

/** 直辖市伪层级（如「北京市北京城区东城区」中间的「北京城区」） */
const MUNICIPALITY_PREFIX_RE = /^(北京市|上海市|天津市|重庆市)(?:北京城区|上海城区|天津城区|重庆城区)?/;

function shortCityPrefix(mid: string): string {
  // 地级市名去掉末尾「市」，保留「大理白族自治州」「兴安盟」等自治州/盟全称便于识别
  return mid.endsWith('市') && !mid.endsWith('州') ? mid.slice(0, -1) : mid;
}

/** 拆出主段（末级地名）与次段（上级城市/省份简称），用于下拉候选双列排版 */
export function splitBirthplaceLabel(city: BirthplaceLabelInput): { primary: string; secondary: string | null } {
  const full = city.fullName.trim();
  if (!full || city.overseas) return { primary: full || city.name.trim(), secondary: null };

  const suffix = city.name.trim();
  if (suffix && full.endsWith(suffix) && full !== suffix) {
    const prefix = full.slice(0, full.length - suffix.length);
    const munMatch = prefix.match(MUNICIPALITY_PREFIX_RE);
    if (munMatch) {
      const cityShort = munMatch[1].slice(0, -1);
      const rest = prefix.slice(munMatch[0].length);
      // 若后缀与去掉的末级之间仍有区级残留（一般无），合并进主段防丢字
      const primary = rest ? `${rest}${suffix}` : suffix;
      return { primary, secondary: cityShort };
    }
    const provinceMatch = prefix.match(/^(.+?(?:省|自治区|特别行政区))/);
    const province = provinceMatch ? provinceMatch[1] : '';
    const mid = provinceMatch ? prefix.slice(province.length) : prefix;
    if (mid) {
      return { primary: suffix, secondary: shortCityPrefix(mid) };
    }
    // 港澳等无中间地级、剥掉特别行政/省级前缀后只剩「香港特别行政区」的情况：主段末级、次段地区简称
    if (province) {
      const regionShort = province
        .replace(/特别行政区$/, '')
        .replace(/省$/, '')
        .replace(/(壮族|回族|维吾尔)?自治区$/, '');
      return { primary: suffix, secondary: regionShort || province };
    }
  }
  return { primary: full, secondary: null };
}

export function formatBirthplaceLabel(city: BirthplaceLabelInput): string {
  const { primary, secondary } = splitBirthplaceLabel(city);
  return secondary ? `${secondary} · ${primary}` : primary;
}

/** 搜索前把展示分隔符去掉，保证选中后重开弹层时回显的 label 仍能命中搜索 */
export function normalizeBirthplaceQuery(query: string): string {
  return query.replace(/\s*·\s*/g, '').trim();
}
