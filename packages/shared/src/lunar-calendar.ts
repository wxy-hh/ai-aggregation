/// <reference path="./types/lunar-javascript.d.ts" />
import { Lunar, Solar } from 'lunar-javascript';

const BRANCHES = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'] as const;

export type LunarBirthDateInput = {
  year: number;
  month: number;
  day: number;
  isLeapMonth?: boolean;
};

/**
 * 农历（含闰月）转公历日期。非闰年的闰月抛出中文错误。
 * 返回公历年月日。
 */
export function lunarToSolarDate(input: LunarBirthDateInput): { year: number; month: number; day: number } {
  const lunarMonth = input.isLeapMonth ? -input.month : input.month;
  let lunar: Lunar;
  try {
    lunar = Lunar.fromYmd(input.year, lunarMonth, input.day);
    const solar = lunar.getSolar();
    // 反向校验：日 overflow（如小月 30 日）会被顺延到次月 1 日，须拒绝
    const back = Solar.fromYmd(solar.getYear(), solar.getMonth(), solar.getDay()).getLunar();
    if (back.getMonth() !== lunarMonth || back.getDay() !== input.day) {
      throw new Error('day overflow');
    }
    return { year: solar.getYear(), month: solar.getMonth(), day: solar.getDay() };
  } catch {
    throw new Error(
      input.isLeapMonth
        ? `${input.year} 年没有闰月（${input.month} 月）或该农历日期不存在，请检查生辰`
        : `${input.year} 年农历 ${input.month} 月 ${input.day} 日不存在，请检查生辰`
    );
  }
}

/** 公历日期对应的农历年份（正月初一换年） */
export function lunarYearOfGregorianDate(year: number, month: number, day: number): number {
  return Solar.fromYmd(year, month, day).getLunar().getYear();
}

/**
 * 按当前农历年计算虚岁与流年地支。
 * 虚岁 = 当前农历年 - 农历生年 + 1；流年地支 = 当前农历年的地支。
 */
export function getCurrentZiweiAgeAndYearBranch(
  lunarBirthYear: number,
  referenceDate: Date = new Date()
): { nominalAge: number; yearBranch: string } {
  const lunar = Solar.fromYmd(
    referenceDate.getFullYear(),
    referenceDate.getMonth() + 1,
    referenceDate.getDate()
  ).getLunar();
  const currentLunarYear = lunar.getYear();
  const zhi = lunar.getYearZhi();
  return {
    nominalAge: currentLunarYear - lunarBirthYear + 1,
    yearBranch: BRANCHES.includes(zhi as (typeof BRANCHES)[number]) ? zhi : BRANCHES[((currentLunarYear - 4) % 12 + 12) % 12],
  };
}

/** 农历正月初一对应的公历日期字符串（YYYY-M-D，供排盘运限按正月初一切换流年使用） */
export function lunarNewYearToSolarYmd(lunarYear: number): string {
  const s = Lunar.fromYmd(lunarYear, 1, 1).getSolar();
  return `${s.getYear()}-${s.getMonth()}-${s.getDay()}`;
}
