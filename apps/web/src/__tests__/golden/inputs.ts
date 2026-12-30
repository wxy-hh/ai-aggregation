/**
 * 安卓离线命理应用 · 工单 01：五个模块的固定输入样例（黄金样例输入侧）。
 *
 * 用途：给打包试验（工单 02）、代码搬迁（工单 07）和安卓端结果（工单 06）提供唯一比对基准。
 * 本文件只放纯数据，不 import 任何引擎运行时，保证输入侧可被任意执行环境直接读取。
 *
 * 覆盖点（对应工单验收）：
 * - 子时前后：晚子 23:30 与早子 00:30
 * - 节气交接：2000 年立春（北京时间 02-04 20:40:24）前后各一例
 * - 闰月：农历 2023 年闰二月初十
 * - 中国 1986–1991 年夏令时：1988-07-15（当年夏令时 4/17–9/11，钟表快 1 小时）
 * - 真太阳时开关：有经度（乌鲁木齐，大经度差）与无经度两种
 * - 约时与未知时辰：星座 approximate / unknown 两档
 *
 * 城市坐标与时区取自 `packages/shared/src/birthplace/birthplaces.generated.json` 的真实条目，
 * 保证样例与线上城市库一致。
 */
import type {
  BaziChartInput,
  DestinyReportRequest,
  QimenLocalReportInput,
} from '@repo/shared';
import type { AstroBirthProfile } from '@/lib/astrology/chart-facts';
import type { CompatibilityPersonInput } from '@/app/api/destiny/_lib/compatibility-chart';

/** 固定参照时刻（周三 12:00Z）：所有依赖当前时间的字段（流年、大运激活、本周行运）都以它为准 */
export const REFERENCE_INSTANT = '2026-09-16T12:00:00.000Z';
export const REFERENCE_DATE = new Date(REFERENCE_INSTANT);

/** 出生城市（真实城市库条目） */
export const CITIES = {
  beijing: { name: '北京市北京城区东城区', lat: 39.928341, lon: 116.41649, timezone: 'Asia/Shanghai' },
  shanghai: { name: '上海市上海城区嘉定区', lat: 31.375869, lon: 121.265374, timezone: 'Asia/Shanghai' },
  urumqi: { name: '新疆维吾尔自治区乌鲁木齐市天山区', lat: 43.794399, lon: 87.631676, timezone: 'Asia/Shanghai' },
  hongkong: { name: '香港特别行政区中西区', lat: 22.281981, lon: 114.154373, timezone: 'Asia/Hong_Kong' },
  chengdu: { name: '四川省成都市双流区', lat: 30.574449, lon: 103.923566, timezone: 'Asia/Shanghai' },
} as const;

/** 一条样例 = 稳定 id + 覆盖点说明 + 固定输入 */
export type GoldenCase<TInput> = {
  id: string;
  covers: string;
  input: TInput;
};

function baziInput(patch: Omit<BaziChartInput, 'name' | 'gender'>): BaziChartInput {
  return { name: '样例', gender: 'male', ...patch };
}

/* ============================== 八字 ============================== */

export const BAZI_CASES: GoldenCase<BaziChartInput>[] = [
  {
    id: 'lichun-before',
    covers: '节气交接：立春前 2 分钟，仍属上一节气',
    input: baziInput({
      calendarType: 'solar',
      birthDate: { year: 2000, month: 2, day: 4 },
      birthTime: { hour: '20', minute: '38' },
      location: CITIES.beijing,
    }),
  },
  {
    id: 'lichun-after',
    covers: '节气交接：立春后 5 分钟，年柱月柱跨节气切换',
    input: baziInput({
      calendarType: 'solar',
      birthDate: { year: 2000, month: 2, day: 4 },
      birthTime: { hour: '20', minute: '45' },
      location: CITIES.beijing,
    }),
  },
  {
    id: 'zi-late',
    covers: '子时前后：晚子时 23:30（1995 年中国已停用夏令时，不会被扣减移出子时）',
    input: baziInput({
      calendarType: 'solar',
      birthDate: { year: 1995, month: 5, day: 15 },
      birthTime: { hour: '23', minute: '30' },
      location: CITIES.beijing,
    }),
  },
  {
    id: 'zi-early',
    covers: '子时前后：早子时 00:30（与 zi-late 相邻的下一个民用日）',
    input: baziInput({
      calendarType: 'solar',
      birthDate: { year: 1995, month: 5, day: 16 },
      birthTime: { hour: '00', minute: '30' },
      location: CITIES.beijing,
    }),
  },
  {
    id: 'dst-1988-auto',
    covers: '中国 1986–1991 年夏令时：默认按夏令时扣减 60 分钟',
    input: baziInput({
      calendarType: 'solar',
      birthDate: { year: 1988, month: 7, day: 15 },
      birthTime: { hour: '10', minute: '00' },
      location: CITIES.beijing,
    }),
  },
  {
    id: 'dst-1988-standard',
    covers: '中国 1986–1991 年夏令时：isStandardTime=true 关闭扣减',
    input: baziInput({
      calendarType: 'solar',
      birthDate: { year: 1988, month: 7, day: 15 },
      birthTime: { hour: '10', minute: '00', isStandardTime: true },
      location: CITIES.beijing,
    }),
  },
  {
    id: 'leap-month',
    covers: '闰月：农历 2023 年闰二月初十',
    input: baziInput({
      calendarType: 'lunar',
      birthDate: { year: 2023, month: 2, day: 10, isLeapMonth: true },
      birthTime: { hour: '12', minute: '00' },
      location: CITIES.shanghai,
    }),
  },
  {
    id: 'true-solar-on',
    covers: '真太阳时开关：开（乌鲁木齐，经度差约 32°，1995 年无夏令时干扰）',
    input: baziInput({
      calendarType: 'solar',
      birthDate: { year: 1995, month: 5, day: 15 },
      birthTime: { hour: '12', minute: '00' },
      location: CITIES.urumqi,
    }),
  },
  {
    id: 'true-solar-off',
    covers: '真太阳时开关：关（无经度，不做真太阳时修正；与 true-solar-on 仅经度不同）',
    input: baziInput({
      calendarType: 'solar',
      birthDate: { year: 1995, month: 5, day: 15 },
      birthTime: { hour: '12', minute: '00' },
      location: { name: '未选择城市', lat: null, lon: null },
    }),
  },
  {
    id: 'shanghai-1990',
    covers: '时区对照：上海 1990-05-15 处于中国夏令时（与 hongkong 同一墙上时刻、同一经度附近）',
    input: baziInput({
      calendarType: 'solar',
      birthDate: { year: 1990, month: 5, day: 15 },
      birthTime: { hour: '12', minute: '00' },
      location: CITIES.shanghai,
    }),
  },
  {
    id: 'hongkong',
    covers: '港澳台时区：Asia/Hong_Kong，1990 年香港无夏令时（与 shanghai-1990 对照）',
    input: baziInput({
      calendarType: 'solar',
      birthDate: { year: 1990, month: 5, day: 15 },
      birthTime: { hour: '12', minute: '00' },
      location: CITIES.hongkong,
    }),
  },
];

/* ============================== 紫微斗数 ============================== */

export const ZIWEI_CASES: GoldenCase<DestinyReportRequest>[] = [
  {
    id: 'zi-late',
    covers: '子时前后：晚子时 23:30（iztro timeIndex 12，农历日须加一天；1995 年无夏令时）',
    input: {
      name: '样例',
      gender: 'male',
      calendarType: 'solar',
      birthDate: { year: 1995, month: 5, day: 15 },
      birthTime: { hour: '23', minute: '30' },
      location: CITIES.beijing,
    },
  },
  {
    id: 'zi-early',
    covers: '子时前后：早子时 00:30（iztro timeIndex 0）',
    input: {
      name: '样例',
      gender: 'male',
      calendarType: 'solar',
      birthDate: { year: 1995, month: 5, day: 16 },
      birthTime: { hour: '00', minute: '30' },
      location: CITIES.beijing,
    },
  },
  {
    id: 'leap-month',
    covers: '闰月：农历 2023 年闰二月初十（月中分界 fixLeap）',
    input: {
      name: '样例',
      gender: 'female',
      calendarType: 'lunar',
      birthDate: { year: 2023, month: 2, day: 10, isLeapMonth: true },
      birthTime: { hour: '12', minute: '00' },
      location: CITIES.shanghai,
    },
  },
  {
    id: 'dst-1988',
    covers: '中国 1986–1991 年夏令时：1988-07-15 默认扣减 60 分钟',
    input: {
      name: '样例',
      gender: 'female',
      calendarType: 'solar',
      birthDate: { year: 1988, month: 7, day: 15 },
      birthTime: { hour: '10', minute: '00' },
      location: CITIES.beijing,
    },
  },
  {
    id: 'true-solar-urumqi',
    covers: '真太阳时：乌鲁木齐经度修正后跨时辰边界（1995 年无夏令时干扰）',
    input: {
      name: '样例',
      gender: 'male',
      calendarType: 'solar',
      birthDate: { year: 1995, month: 5, day: 15 },
      birthTime: { hour: '12', minute: '00' },
      location: CITIES.urumqi,
    },
  },
];

/* ============================== 奇门遁甲 ============================== */

export const QIMEN_CASES: GoldenCase<QimenLocalReportInput>[] = [
  {
    id: 'dst-1988-chaibu',
    covers: '中国 1986–1991 年夏令时：默认扣减，拆补法定局',
    input: {
      datetime: '1988-07-15 10:00',
      longitude: CITIES.beijing.lon,
      timezone: CITIES.beijing.timezone,
      juMethod: 'chaibu',
      category: 'career',
      outputLength: 'detailed',
    },
  },
  {
    id: 'dst-1988-standard',
    covers: '中国 1986–1991 年夏令时：isStandardTime=true 关闭扣减',
    input: {
      datetime: '1988-07-15 10:00',
      longitude: CITIES.beijing.lon,
      timezone: CITIES.beijing.timezone,
      isStandardTime: true,
      juMethod: 'chaibu',
      category: 'career',
      outputLength: 'detailed',
    },
  },
  {
    id: 'zi-late-chaibu',
    covers: '子时前后：晚子时 23:30 拆补法（上海经度修正后仍在 23 时以后；子初 23:00 换日）',
    input: {
      datetime: '1995-05-15 23:30',
      longitude: CITIES.shanghai.lon,
      timezone: CITIES.shanghai.timezone,
      juMethod: 'chaibu',
      category: 'wealth',
      outputLength: 'detailed',
    },
  },
  {
    id: 'lichun-after-zhirun',
    covers: '节气交接：立春后 5 分钟，置闰法（超神接气与闰奇）',
    input: {
      datetime: '2000-02-04 20:45',
      longitude: CITIES.chengdu.lon,
      timezone: CITIES.chengdu.timezone,
      juMethod: 'zhirun',
      category: 'decision',
      outputLength: 'detailed',
    },
  },
  {
    id: 'lichun-after-maoshan',
    covers: '节气交接：立春后 5 分钟，茅山法（按交节精确时差分三元）',
    input: {
      datetime: '2000-02-04 20:45',
      longitude: CITIES.chengdu.lon,
      timezone: CITIES.chengdu.timezone,
      juMethod: 'maoshan',
      category: 'decision',
      outputLength: 'detailed',
    },
  },
  {
    id: 'urumqi-chaibu',
    covers: '真太阳时：乌鲁木齐经度修正（约 2 小时），拆补法',
    input: {
      datetime: '1995-05-15 12:00',
      longitude: CITIES.urumqi.lon,
      timezone: CITIES.urumqi.timezone,
      juMethod: 'chaibu',
      category: 'love',
      outputLength: 'brief',
    },
  },
];

/* ============================== 星座寰宇 ============================== */

/**
 * 星座档案的 `utcOffsetMinutes` 是输入的一部分（引擎只在夏令时歧义时刻用它做取舍），
 * 因此按样例当时的历史偏移写死：1988 年上海夏令时为 540，其余为 480。
 * `tzdbVersion` 随运行环境变化（服务端写 `node-icu-<版本>`），不进入快照。
 */
function astroProfile(patch: Partial<AstroBirthProfile> & Pick<AstroBirthProfile, 'birthDate'>): AstroBirthProfile {
  return {
    name: null,
    birthTime: null,
    timeRange: null,
    timePrecision: 'accurate',
    city: CITIES.shanghai.name,
    latitude: CITIES.shanghai.lat,
    longitude: CITIES.shanghai.lon,
    timezone: CITIES.shanghai.timezone,
    utcOffsetMinutes: 480,
    localTimeDisambiguation: null,
    tzdbVersion: 'golden-fixed',
    ...patch,
  };
}

export const ASTROLOGY_CASES: GoldenCase<AstroBirthProfile>[] = [
  {
    id: 'accurate-shanghai',
    covers: '精确档：1995-10-08 14:30 上海（含宫位与行运）',
    input: astroProfile({
      birthDate: { year: 1995, month: 10, day: 8 },
      birthTime: { hour: 14, minute: 30 },
    }),
  },
  {
    id: 'approximate-shanghai',
    covers: '约时档：1995-10-08 [13:00, 16:00) 上海（区间采样稳定性）',
    input: astroProfile({
      birthDate: { year: 1995, month: 10, day: 8 },
      timePrecision: 'approximate',
      timeRange: {
        localStart: '1995-10-08T13:00:00+08:00',
        localEnd: '1995-10-08T16:00:00+08:00',
        timezone: 'Asia/Shanghai',
      },
    }),
  },
  {
    id: 'unknown-shanghai',
    covers: '未知时辰档：1995-10-10 上海（无上升/宫位，只保留整日稳定项）',
    input: astroProfile({
      birthDate: { year: 1995, month: 10, day: 10 },
      timePrecision: 'unknown',
      utcOffsetMinutes: null,
    }),
  },
  {
    id: 'dst-1988-shanghai',
    covers: '中国 1986–1991 年夏令时：1988-07-15 10:00 上海按民用时 540 分钟换算 UTC',
    input: astroProfile({
      birthDate: { year: 1988, month: 7, day: 15 },
      birthTime: { hour: 10, minute: 0 },
      utcOffsetMinutes: 540,
    }),
  },
  {
    id: 'accurate-hongkong',
    covers: '港澳台时区：1990-05-15 12:00 香港',
    input: astroProfile({
      birthDate: { year: 1990, month: 5, day: 15 },
      birthTime: { hour: 12, minute: 0 },
      city: CITIES.hongkong.name,
      latitude: CITIES.hongkong.lat,
      longitude: CITIES.hongkong.lon,
      timezone: CITIES.hongkong.timezone,
    }),
  },
];

/* ============================== 八字合盘 ============================== */

export type CompatibilityCase = {
  id: string;
  covers: string;
  self: CompatibilityPersonInput;
  partner: CompatibilityPersonInput;
};

function compatPerson(
  name: string,
  gender: 'male' | 'female',
  patch: Omit<CompatibilityPersonInput, 'name' | 'gender'>
): CompatibilityPersonInput {
  return { name, gender, ...patch };
}

export const COMPATIBILITY_CASES: CompatibilityCase[] = [
  {
    id: 'late-zi-x-dst',
    covers: '子时前后 × 中国夏令时：一方晚子时、一方 1988 年夏令时',
    self: compatPerson('我方', 'male', {
      calendarType: 'solar',
      birthDate: { year: 1995, month: 5, day: 15 },
      birthTime: { hour: '23', minute: '30' },
      location: CITIES.beijing,
    }),
    partner: compatPerson('对方', 'female', {
      calendarType: 'solar',
      birthDate: { year: 1988, month: 7, day: 15 },
      birthTime: { hour: '10', minute: '00' },
      location: CITIES.shanghai,
    }),
  },
  {
    id: 'leap-x-true-solar',
    covers: '闰月 × 真太阳时：一方农历闰月、一方乌鲁木齐经度修正',
    self: compatPerson('我方', 'female', {
      calendarType: 'lunar',
      birthDate: { year: 2023, month: 2, day: 10, isLeapMonth: true },
      birthTime: { hour: '12', minute: '00' },
      location: CITIES.shanghai,
    }),
    partner: compatPerson('对方', 'male', {
      calendarType: 'solar',
      birthDate: { year: 1995, month: 5, day: 15 },
      birthTime: { hour: '12', minute: '00' },
      location: CITIES.urumqi,
    }),
  },
];
