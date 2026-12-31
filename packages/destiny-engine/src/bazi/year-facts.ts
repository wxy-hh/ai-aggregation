/**
 * 追问所问年份的确定性事实：流年干支、十神与所在大运。
 * 年份一律按农历年标签计，与大运表、三年流年参考同一口径。
 */
import type { BaziChartBasis } from '@repo/shared/bazi-chart';
import { luckTenGods, yearCycleName } from './fortune-corpus';

const MAX_ASKED_YEARS = 6;

/** 从问题里认出公历年份：四位数字后接「年」，或作为「2027到2029年」这类区间的起点 */
export function extractAskedYears(text: string): number[] {
  const matches = text.matchAll(/(?<!\d)(\d{4})(?=\s*(?:年|[-—~～至到]\s*\d{4}\s*年))/g);
  const years = [...matches].map((m) => Number(m[1])).filter((y) => y >= 1900 && y <= 2200);
  return [...new Set(years)].slice(0, MAX_ASKED_YEARS);
}

/** 某年的流年干支与对日主的十神 */
export function describeYearCycle(dayStem: string, year: number): string {
  const name = yearCycleName(year);
  const { stemTenGod, branchTenGod } = luckTenGods(dayStem, name);
  return `流年${name}，天干${name[0]}为${stemTenGod}，地支${name[1]}本气为${branchTenGod}`;
}

/** 某年的完整事实行：干支、十神与所在大运；未起运、超出六步、早于出生均明确写出 */
export function describeBaziYear(basis: BaziChartBasis, year: number): string {
  if (year < basis.originalInput.birthDate.year) {
    return `${year}年：早于出生年份，不在本盘范围`;
  }
  const decades = basis.decadeFortunes;
  const first = decades[0];
  const last = decades[decades.length - 1];
  const decade = decades.find((d) => year >= d.startYear && year <= d.endYear);
  let luck: string;
  if (decade) {
    luck = `所在大运${decade.name}（${decade.startAge}-${decade.endAge}岁，${decade.startYear}-${decade.endYear}年）`;
  } else if (year < first.startYear) {
    luck = `尚未起运（首步大运${first.name}自${first.startYear}年起）`;
  } else {
    luck = `超出本盘所列六步大运（到${last.endYear}年为止）`;
  }
  return `${year}年：${describeYearCycle(basis.dayMaster.stem, year)}；${luck}`;
}
