import { describe, expect, it } from 'vitest';
import { buildBaziPromptPayload, computeBaziChart, type BaziChartInput } from '../bazi-chart';

/**
 * 节气时间基准边界命例（ADR-0093 工单 02）：
 * 年柱、月柱、起运、大运、节气上下文、流年虚岁按「扣夏令时后的北京时间」（`solarTime.standard`）；
 * 日柱、时柱按出生地真太阳时（`solarTime.corrected`）。
 *
 * 期望值与 tyme4ts 独立核对：
 * - 2000 年立春 20:40:24、惊蛰 03-05 14:42:40、清明 04-04 19:31:58、芒种 06-05 16:58:34、小暑 07-07 03:13:56
 * - 2024 年立春 02-04 16:27:07、大雪 12-06 23:17:03
 * - 1988 年立夏 05-05 15:01:43、白露 09-07 18:11:31（当年中国夏令时 4/17–9/11，期间钟表快 1 小时）
 */
type Case = {
  title: string;
  input: Partial<BaziChartInput> & Pick<BaziChartInput, 'birthDate' | 'birthTime' | 'location'>;
  pillars: string[];
  standard: string;
  corrected: string;
  startForward?: boolean;
  startDuration?: [number, number, number, number];
  activeTerm?: string;
  nextTerm?: string;
  lunarText?: string;
  nominalAge?: number;
};

const city = (name: string, lat: number, lon: number) => ({ name, lat, lon });
const BJ = city('北京', 39.9, 116.4);
const URC = city('乌鲁木齐', 43.83, 87.62);

const CASES: Case[] = [
  {
    title: '立春前 2 分钟（北京）：仍属己卯年丁丑月',
    input: { birthDate: { year: 2000, month: 2, day: 4 }, birthTime: { hour: '20', minute: '38' }, location: BJ },
    pillars: ['己卯', '丁丑', '壬辰', '庚戌'],
    standard: '2000年2月4日 20:38:00',
    corrected: '2000年2月4日 20:10:00',
    startForward: false,
    startDuration: [9, 9, 28, 2],
    activeTerm: '大寒',
    nextTerm: '立春',
  },
  {
    title: '立春后 5 分钟（北京）：改庚辰年戊寅月（原 bug：拿真太阳时 20:17 比立春，错排为己卯丁丑）',
    input: { birthDate: { year: 2000, month: 2, day: 4 }, birthTime: { hour: '20', minute: '45' }, location: BJ },
    pillars: ['庚辰', '戊寅', '壬辰', '庚戌'],
    standard: '2000年2月4日 20:45:00',
    corrected: '2000年2月4日 20:17:00',
    startForward: true,
    startDuration: [9, 10, 29, 19],
    activeTerm: '立春',
    nextTerm: '雨水',
  },
  {
    title: '立春后 30 分钟（乌鲁木齐）：真太阳时 18:46 仍在立春前，年柱月柱须按北京时间判为庚辰戊寅',
    input: { birthDate: { year: 2000, month: 2, day: 4 }, birthTime: { hour: '21', minute: '10' }, location: URC },
    pillars: ['庚辰', '戊寅', '壬辰', '己酉'],
    standard: '2000年2月4日 21:10:00',
    corrected: '2000年2月4日 18:46:00',
    startForward: true,
    startDuration: [9, 10, 27, 17],
    activeTerm: '立春',
    nextTerm: '雨水',
  },
  {
    title: '立春前 1 分钟（乌鲁木齐）：年柱月柱仍为前一柱，时柱按真太阳时',
    input: { birthDate: { year: 2000, month: 2, day: 4 }, birthTime: { hour: '20', minute: '39' }, location: URC },
    pillars: ['己卯', '丁丑', '壬辰', '己酉'],
    standard: '2000年2月4日 20:39:00',
    corrected: '2000年2月4日 18:15:00',
    activeTerm: '大寒',
    nextTerm: '立春',
  },
  {
    title: '2024 立春前 2 分钟（拉萨）',
    input: { birthDate: { year: 2024, month: 2, day: 4 }, birthTime: { hour: '16', minute: '25' }, location: city('拉萨', 29.65, 91.1) },
    pillars: ['癸卯', '乙丑', '戊戌', '己未'],
    standard: '2024年2月4日 16:25:00',
    corrected: '2024年2月4日 14:15:00',
    startForward: false,
    activeTerm: '大寒',
    nextTerm: '立春',
  },
  {
    title: '2024 立春后 2 分钟（拉萨）',
    input: { birthDate: { year: 2024, month: 2, day: 4 }, birthTime: { hour: '16', minute: '29' }, location: city('拉萨', 29.65, 91.1) },
    pillars: ['甲辰', '丙寅', '戊戌', '己未'],
    standard: '2024年2月4日 16:29:00',
    corrected: '2024年2月4日 14:19:00',
    startForward: true,
    activeTerm: '立春',
    nextTerm: '雨水',
  },
  {
    title: '惊蛰前 3 分钟（乌鲁木齐）',
    input: { birthDate: { year: 2000, month: 3, day: 5 }, birthTime: { hour: '14', minute: '39' }, location: URC },
    pillars: ['庚辰', '戊寅', '壬戌', '丙午'],
    standard: '2000年3月5日 14:39:00',
    corrected: '2000年3月5日 12:17:00',
    activeTerm: '雨水',
    nextTerm: '惊蛰',
  },
  {
    title: '惊蛰后 3 分钟（乌鲁木齐）：月柱进卯月',
    input: { birthDate: { year: 2000, month: 3, day: 5 }, birthTime: { hour: '14', minute: '46' }, location: URC },
    pillars: ['庚辰', '己卯', '壬戌', '丙午'],
    standard: '2000年3月5日 14:46:00',
    corrected: '2000年3月5日 12:24:00',
    activeTerm: '惊蛰',
    nextTerm: '春分',
  },
  {
    title: '清明前 2 分钟（喀什，偏西约 3 小时经度）',
    input: { birthDate: { year: 2000, month: 4, day: 4 }, birthTime: { hour: '19', minute: '30' }, location: city('喀什', 39.47, 75.99) },
    pillars: ['庚辰', '己卯', '壬辰', '戊申'],
    standard: '2000年4月4日 19:30:00',
    corrected: '2000年4月4日 16:31:00',
    activeTerm: '春分',
    nextTerm: '清明',
  },
  {
    title: '清明后 2 分钟（喀什）',
    input: { birthDate: { year: 2000, month: 4, day: 4 }, birthTime: { hour: '19', minute: '34' }, location: city('喀什', 39.47, 75.99) },
    pillars: ['庚辰', '庚辰', '壬辰', '戊申'],
    standard: '2000年4月4日 19:34:00',
    corrected: '2000年4月4日 16:35:00',
    activeTerm: '清明',
    nextTerm: '谷雨',
  },
  {
    title: '芒种前 2 分钟（西安，女命）：年干庚为阳，女命逆排',
    input: { gender: 'female', birthDate: { year: 2000, month: 6, day: 5 }, birthTime: { hour: '16', minute: '56' }, location: city('西安', 34.34, 108.94) },
    pillars: ['庚辰', '辛巳', '甲午', '壬申'],
    standard: '2000年6月5日 16:56:00',
    corrected: '2000年6月5日 16:13:00',
    startForward: false,
    activeTerm: '小满',
    nextTerm: '芒种',
  },
  {
    title: '芒种后 2 分钟（西安，女命）：月柱进午月',
    input: { gender: 'female', birthDate: { year: 2000, month: 6, day: 5 }, birthTime: { hour: '17', minute: '1' }, location: city('西安', 34.34, 108.94) },
    pillars: ['庚辰', '壬午', '甲午', '壬申'],
    standard: '2000年6月5日 17:01:00',
    corrected: '2000年6月5日 16:18:00',
    startForward: false,
    activeTerm: '芒种',
    nextTerm: '夏至',
  },
  {
    title: '小暑后 3 分钟（乌鲁木齐）：真太阳时 01:03 远在小暑前，月柱须按北京时间进未月',
    input: { birthDate: { year: 2000, month: 7, day: 7 }, birthTime: { hour: '3', minute: '17' }, location: URC },
    pillars: ['庚辰', '癸未', '丙寅', '己丑'],
    standard: '2000年7月7日 03:17:00',
    corrected: '2000年7月7日 01:03:00',
    activeTerm: '小暑',
    nextTerm: '大暑',
  },
  {
    title: '1988 立夏前 2 分钟（北京夏令时钟表 15:59 = 标准时 14:59）：未交立夏',
    input: { birthDate: { year: 1988, month: 5, day: 5 }, birthTime: { hour: '15', minute: '59' }, location: { ...BJ, timezone: 'Asia/Shanghai' } },
    pillars: ['戊辰', '丙辰', '庚申', '癸未'],
    standard: '1988年5月5日 14:59:00',
    corrected: '1988年5月5日 14:48:00',
    startForward: true,
    startDuration: [0, 0, 0, 5],
    activeTerm: '谷雨',
    nextTerm: '立夏',
  },
  {
    title: '1988 立夏后 2 分钟（北京夏令时钟表 16:03 = 标准时 15:03）：交立夏后月柱进巳，起运跳至芒种',
    input: { birthDate: { year: 1988, month: 5, day: 5 }, birthTime: { hour: '16', minute: '3' }, location: { ...BJ, timezone: 'Asia/Shanghai' } },
    pillars: ['戊辰', '丁巳', '庚申', '癸未'],
    standard: '1988年5月5日 15:03:00',
    corrected: '1988年5月5日 14:52:00',
    startForward: true,
    startDuration: [10, 4, 20, 23],
    activeTerm: '立夏',
    nextTerm: '小满',
  },
  {
    title: '1988 立夏关闭夏令时扣减（钟表 16:03 视为标准时）：真太阳时 15:52 已交立夏，时柱按申时',
    input: { birthDate: { year: 1988, month: 5, day: 5 }, birthTime: { hour: '16', minute: '3', isStandardTime: true }, location: { ...BJ, timezone: 'Asia/Shanghai' } },
    pillars: ['戊辰', '丁巳', '庚申', '甲申'],
    standard: '1988年5月5日 16:03:00',
    corrected: '1988年5月5日 15:52:00',
    startDuration: [10, 4, 15, 23],
    activeTerm: '立夏',
    nextTerm: '小满',
  },
  {
    title: '1988 白露前 2 分钟（乌鲁木齐夏令时钟表 19:10 = 标准时 18:10）：未交白露',
    input: { birthDate: { year: 1988, month: 9, day: 7 }, birthTime: { hour: '19', minute: '10' }, location: { ...URC, timezone: 'Asia/Shanghai' } },
    pillars: ['戊辰', '庚申', '乙丑', '甲申'],
    standard: '1988年9月7日 18:10:00',
    corrected: '1988年9月7日 16:03:00',
    activeTerm: '处暑',
    nextTerm: '白露',
  },
  {
    title: '1988 白露后 2 分钟（乌鲁木齐夏令时钟表 19:14 = 标准时 18:14）：月柱进酉',
    input: { birthDate: { year: 1988, month: 9, day: 7 }, birthTime: { hour: '19', minute: '14' }, location: { ...URC, timezone: 'Asia/Shanghai' } },
    pillars: ['戊辰', '辛酉', '乙丑', '甲申'],
    standard: '1988年9月7日 18:14:00',
    corrected: '1988年9月7日 16:07:00',
    activeTerm: '白露',
    nextTerm: '秋分',
  },
  {
    title: '乌鲁木齐真太阳时退回前一日亥时（北京时 00:20 → 真太阳时前一日 22:10）：日柱按真太阳时前一日',
    input: { birthDate: { year: 2000, month: 6, day: 15 }, birthTime: { hour: '0', minute: '20' }, location: URC },
    pillars: ['庚辰', '壬午', '癸卯', '癸亥'],
    standard: '2000年6月15日 00:20:00',
    corrected: '2000年6月14日 22:10:00',
    startDuration: [7, 4, 14, 11],
    lunarText: '农历庚辰年五月十四癸亥时',
  },
  {
    title: '乌鲁木齐晚子时跨日（北京时次日 01:20 → 真太阳时当日 23:10）：日柱时柱按真太阳时当日换日',
    input: { birthDate: { year: 2000, month: 6, day: 16 }, birthTime: { hour: '1', minute: '20' }, location: URC },
    pillars: ['庚辰', '壬午', '乙巳', '丙子'],
    standard: '2000年6月16日 01:20:00',
    corrected: '2000年6月15日 23:10:00',
    startDuration: [7, 0, 9, 11],
  },
  {
    title: '北京晚子时 23:30（修正语义：standard 不再等于 corrected）',
    input: { birthDate: { year: 2000, month: 6, day: 15 }, birthTime: { hour: '23', minute: '30' }, location: BJ },
    pillars: ['庚辰', '壬午', '乙巳', '丙子'],
    standard: '2000年6月15日 23:30:00',
    corrected: '2000年6月15日 23:15:00',
    startDuration: [7, 0, 18, 15],
  },
  {
    title: '抚远（东经 134.3°）真太阳时跨入晚子时（北京时 22:50 → 真太阳时 23:47）',
    input: { birthDate: { year: 2000, month: 6, day: 15 }, birthTime: { hour: '22', minute: '50' }, location: city('抚远', 48.36, 134.29) },
    pillars: ['庚辰', '壬午', '乙巳', '丙子'],
    standard: '2000年6月15日 22:50:00',
    corrected: '2000年6月15日 23:47:00',
  },
  {
    title: '大雪前（哈尔滨）：年柱甲辰，月柱丙子（已过 12/6 23:17 大雪）',
    input: { birthDate: { year: 2024, month: 12, day: 6 }, birthTime: { hour: '23', minute: '20' }, location: city('哈尔滨', 45.8, 126.53) },
    pillars: ['甲辰', '丙子', '乙巳', '丙子'],
    standard: '2024年12月6日 23:20:00',
    corrected: '2024年12月6日 23:54:00',
    activeTerm: '大雪',
    nextTerm: '冬至',
    nominalAge: 3,
  },
  {
    title: '农历闰六月十五（2025）：农历文本带「闰」，月柱按公历 8/8 已过立秋',
    input: { gender: 'female', calendarType: 'lunar', birthDate: { year: 2025, month: 6, day: 15, isLeapMonth: true }, birthTime: { hour: '12', minute: '0' }, location: BJ },
    pillars: ['乙巳', '甲申', '己酉', '庚午'],
    standard: '2025年8月8日 12:00:00',
    corrected: '2025年8月8日 11:40:00',
    activeTerm: '立秋',
    nextTerm: '处暑',
    lunarText: '农历乙巳年闰六月十五庚午时',
  },
  {
    title: '农历非闰六月十五（2025）：不带「闰」，反面对照',
    input: { gender: 'female', calendarType: 'lunar', birthDate: { year: 2025, month: 6, day: 15, isLeapMonth: false }, birthTime: { hour: '12', minute: '0' }, location: BJ },
    pillars: ['乙巳', '癸未', '己卯', '庚午'],
    standard: '2025年7月9日 12:00:00',
    corrected: '2025年7月9日 11:41:00',
    activeTerm: '小暑',
    nextTerm: '大暑',
    lunarText: '农历乙巳年六月十五庚午时',
  },
  {
    title: '公历 2025-08-08（恰逢闰六月）：农历文本按公历换算带「闰」',
    input: { gender: 'female', calendarType: 'solar', birthDate: { year: 2025, month: 8, day: 8 }, birthTime: { hour: '12', minute: '0' }, location: BJ },
    pillars: ['乙巳', '甲申', '己酉', '庚午'],
    standard: '2025年8月8日 12:00:00',
    corrected: '2025年8月8日 11:40:00',
    lunarText: '农历乙巳年闰六月十五庚午时',
  },
];

function inputOf(c: Case): BaziChartInput {
  return {
    name: '测试',
    gender: 'male',
    calendarType: 'solar',
    ...c.input,
  };
}

describe('computeBaziChart 节气时间基准与时间链（US-1 / US-2）', () => {
  it.each(CASES.map((c) => [c.title, c] as const))('%s', (_title, c) => {
    const basis = computeBaziChart(inputOf(c), { referenceYear: 2026 });

    expect(basis.pillars.map((p) => p.name)).toEqual(c.pillars);
    expect(basis.solarTime.standard.text).toBe(c.standard);
    expect(basis.solarTime.corrected.text).toBe(c.corrected);

    if (c.startForward !== undefined) {
      expect(basis.childLimit.forward).toBe(c.startForward);
    }
    if (c.startDuration) {
      const { years, months, days, hours } = basis.childLimit.duration;
      expect([years, months, days, hours]).toEqual(c.startDuration);
    }
    if (c.activeTerm) {
      expect(basis.solarTerms.active.name).toBe(c.activeTerm);
    }
    if (c.nextTerm) {
      expect(basis.solarTerms.next.name).toBe(c.nextTerm);
    }
    if (c.lunarText) {
      expect(basis.profile.lunarText).toBe(c.lunarText);
    }
    if (c.nominalAge !== undefined) {
      expect(basis.annualCycles[0].age).toBe(c.nominalAge);
    }
  });

  it('起运时刻按标准时而非真太阳时计算（立春后 5 分钟北京）', () => {
    const basis = computeBaziChart(inputOf(CASES[1]), { referenceYear: 2026 });
    expect(basis.childLimit.startTime.text).toBe('2000年2月4日 20:45:00');
    // 逆/顺排以交节方向决定：阳年男顺排至下一个「节」
    expect(basis.childLimit.endTime.year).toBeGreaterThanOrEqual(2000);
  });

  it('反向用例：远离节气的生辰四柱与起运不受北京时间/真太阳时基准切换影响', () => {
    const input: BaziChartInput = {
      name: '测试',
      gender: 'male',
      calendarType: 'solar',
      birthDate: { year: 1993, month: 10, day: 1 },
      birthTime: { hour: '9', minute: '31' },
      location: city('上海', 31.23, 121.47),
    };
    const basis = computeBaziChart(input, { referenceYear: 2026 });
    expect(basis.pillars.map((p) => p.name)).toEqual(['癸酉', '辛酉', '乙卯', '辛巳']);
    expect(basis.childLimit.forward).toBe(false);
    expect(basis.solarTerms.active.name).toBe('秋分');
  });

  it('时间链：standard 为扣夏令时后的北京时间，corrected 为真太阳时，二者不相等', () => {
    const basis = computeBaziChart(inputOf(CASES[1]), { referenceYear: 2026 });
    expect(basis.solarTime.standard.text).not.toBe(basis.solarTime.corrected.text);
    expect(basis.correction.dstMinutes).toBe(0);
    expect(basis.profile.birthText).toContain('2000年2月4日 20:45');
  });

  it('紫微与奇门共用的 resolveBirthTime 顶层字段（year/hour 等为真太阳时）保持不变', async () => {
    const { resolveBirthTime } = await import('../birthplace/birth-time');
    const resolved = resolveBirthTime({
      calendarType: 'solar',
      birthDate: { year: 2000, month: 2, day: 4 },
      birthTime: { hour: '20', minute: '45' },
      longitude: 116.4,
      timezone: 'Asia/Shanghai',
    });
    expect(resolved.hour).toBe(20);
    expect(resolved.minute).toBe(17);
    expect(resolved.standard).toEqual({ year: 2000, month: 2, day: 4, hour: 20, minute: 45 });
  });
});

describe('尚未起运的流年不回填第一步大运', () => {
  const born = (year: number) =>
    computeBaziChart(
      inputOf({ input: { birthDate: { year, month: 6, day: 15 }, birthTime: { hour: '12', minute: '00' }, location: { name: '' } } } as Case),
      { referenceYear: 2026 },
    );

  it('早于首运的年份大运为空，交运当年起才填首运', () => {
    const basis = born(2025);
    expect(basis.decadeFortunes[0].startYear).toBe(2028);
    expect(basis.annualCycles.map((c) => c.decadeFortune)).toEqual(['', '', basis.decadeFortunes[0].name]);
    expect(basis.reportSeed.timeline[0].summary).toContain('尚未起运');
    expect(basis.reportSeed.timeline[0].summary).not.toContain('大运');
    expect(basis.reportSeed.timeline[0].detail.opportunities[0]).not.toContain('大运');
    expect(basis.reportSeed.timeline[2].summary).toContain(`当前处于${basis.decadeFortunes[0].name}大运`);
  });
});

describe('buildReportSeed 与 litePromptPayload 不使用错误起运口径', () => {
  it('未起运年份的 risks 不拿小运字段牵引大运压力，提示流年主题', () => {
    const basis = computeBaziChart(
      inputOf({ input: { birthDate: { year: 2025, month: 6, day: 15 }, birthTime: { hour: '12', minute: '00' }, location: { name: '' } } } as Case),
      { referenceYear: 2026 },
    );
    expect(basis.annualCycles[0].decadeFortune).toBe('');
    expect(basis.reportSeed.timeline[0].detail.risks[0]).not.toBe(`注意 ${basis.annualCycles[0].annualFortune} 对节奏与压力感的牵引`);
    expect(basis.reportSeed.timeline[0].detail.risks[0]).toContain('尚未起运');
  });

  it('litePromptPayload.startFortune.startAge 与首步大运虚岁一致（1990 男为 8 而非 childLimit 的 1）', () => {
    const basis = computeBaziChart(
      inputOf({ input: { birthDate: { year: 1990, month: 6, day: 15 }, birthTime: { hour: '12', minute: '00' }, location: { name: '' } } } as Case),
      { referenceYear: 2026 },
    );
    expect(basis.childLimit.startAge).toBe(1);
    expect(basis.decadeFortunes[0].startAge).toBe(8);
    const lite = buildBaziPromptPayload(basis).litePromptPayload as { startFortune: { startAge: number } };
    expect(lite.startFortune.startAge).toBe(8);
  });
});

describe('农历文本时辰与时柱一致', () => {
  it('固定 300 例：时辰恒等于时柱，农历日期仍按钟表生日', () => {
    let seed = 20261231;
    const draw = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((n * seed) / 4294967296);
    };
    const pad = (v: number) => String(v).padStart(2, '0');
    const bad: string[] = [];
    for (let i = 0; i < 300; i++) {
      const basis = computeBaziChart(
        inputOf({
          input: {
            birthDate: { year: 1960 + draw(60), month: 1 + draw(12), day: 1 + draw(28) },
            birthTime: { hour: pad(draw(24)), minute: pad(draw(60)) },
            location: BJ,
          },
        } as Case),
        { referenceYear: 2026 },
      );
      if (!basis.profile.lunarText.endsWith(`${basis.pillars[3].name}时`)) bad.push(basis.profile.birthText);
    }
    expect(bad).toEqual([]);
  }, 30_000);
});
