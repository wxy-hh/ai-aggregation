/**
 * 农历月表：安卓日期选择器做公历/农历换算用（不依赖引擎沙箱）。
 *
 * 由引擎同一份 `lunar-javascript` 生成。每个农历年给出正月初一的公历日期和逐月的
 * [月号, 天数]（闰月的月号是负数），公历日期 = 初一 + 此前各月天数之和。
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { Lunar, LunarYear } = createRequire(path.join(REPO, 'packages/shared/package.json'))('lunar-javascript');

/** 覆盖公历 1900-01-01（农历 1899 年末）到奇门可选的 2100 年底 */
export const FIRST_YEAR = 1899;
export const LAST_YEAR = 2100;

export function lunarTableJson() {
  const years = [];
  for (let year = FIRST_YEAR; year <= LAST_YEAR; year += 1) {
    const months = LunarYear.fromYear(year)
      .getMonths()
      .filter((m) => m.getYear() === year)
      .map((m) => [m.getMonth(), m.getDayCount()]);
    years.push({ year, start: Lunar.fromYmd(year, 1, 1).getSolar().toYmd(), months });
  }
  return `${JSON.stringify({ firstYear: FIRST_YEAR, years })}\n`;
}
