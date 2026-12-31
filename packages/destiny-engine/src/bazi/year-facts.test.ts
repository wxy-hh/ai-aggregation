import { describe, expect, it } from 'vitest';
import { composeBaziReport } from './compose-report';
import { describeBaziYear, describeYearCycle, extractAskedYears } from './year-facts';

// 1990-06-15 12:00 北京男命：首步癸未 1997-2006，丙戌 2027-2036，末步戊子 2047-2056
const basis = composeBaziReport({
  input: {
    name: '示例',
    gender: 'male',
    calendarType: 'solar',
    birthDate: { year: 1990, month: 6, day: 15 },
    birthTime: { hour: '12', minute: '00' },
    location: { name: '北京', lat: 39.9, lon: 116.4, timezone: 'Asia/Shanghai' },
  },
  referenceDate: new Date('2026-12-31T12:00:00+08:00'),
}).baziBasis!;

describe('extractAskedYears', () => {
  it('认四位数字加「年」与年份区间两端，去重并保持出现顺序', () => {
    expect(extractAskedYears('2030年换岗，2028 年呢？还有2030年')).toEqual([2030, 2028]);
    expect(extractAskedYears('2027到2029年怎么样')).toEqual([2027, 2029]);
    expect(extractAskedYears('2031-2033年')).toEqual([2031, 2033]);
  });
  it('金额、范围外数字、更长数字串与相对年份不认', () => {
    expect(extractAskedYears('存了2000元，1899年，2201年，12030年，明年呢')).toEqual([]);
    expect(extractAskedYears('1900年和2200年')).toEqual([1900, 2200]);
  });
  it('最多取 6 个', () => {
    expect(extractAskedYears('2001年2002年2003年2004年2005年2006年2007年')).toHaveLength(6);
  });
});

describe('describeYearCycle / describeBaziYear', () => {
  it('给出干支与天干、地支本气十神', () => {
    expect(describeYearCycle('辛', 2030)).toBe('流年庚戌，天干庚为劫财，地支戌本气为正印');
  });
  it('表内年份点明所在大运', () => {
    expect(describeBaziYear(basis, 2030)).toBe(
      '2030年：流年庚戌，天干庚为劫财，地支戌本气为正印；所在大运丙戌（38-47岁，2027-2036年）',
    );
    expect(describeBaziYear(basis, 2027)).toContain('所在大运丙戌');
    expect(describeBaziYear(basis, 2026)).toContain('所在大运乙酉');
    expect(describeBaziYear(basis, 1997)).toContain('所在大运癸未');
    expect(describeBaziYear(basis, 2056)).toContain('所在大运戊子');
  });
  it('未起运、超出六步、早于出生分别写明', () => {
    expect(describeBaziYear(basis, 1996)).toContain('尚未起运（首步大运癸未自1997年起）');
    expect(describeBaziYear(basis, 2057)).toContain('超出本盘所列六步大运（到2056年为止）');
    expect(describeBaziYear(basis, 1989)).toBe('1989年：早于出生年份，不在本盘范围');
    expect(describeBaziYear(basis, 1990)).toContain('尚未起运');
  });
});
