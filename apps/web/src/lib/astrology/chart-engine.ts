/**
 * chart-engine.ts —— 星座寰宇 · 真实星盘计算域（★ 仅服务端使用 ★）
 *
 * 依据 ADR-0095 与 spec D1–D3 实现唯一接缝 computeChartFacts(AstroBirthProfile) → AstrologyChartFacts：
 * - 星历：@astrologer/ephemera（MIT，WASM 内置星历数据），回归黄道、地心视角，直接按绝对 UTC 时刻计算；
 * - 宫制：Placidus 为默认；ephemera housesInfo 返回 fallback=true（内部用了 Porphyry 兜底）或宫头不闭合时，
 *   显式回退整宫制（Whole Sign）并在事实层标注 houseSystem = 'whole-sign'；
 * - 相位：合相 / 六合 / 刑相 / 拱相 / 对冲，容许度由 ORB_TABLE 冻结（orbTableVersion 标识）；
 * - 时间：出生城市自带 IANA 时区 + 运行时 tzdb 直接换算星盘民用时间（不做坐标反查时区，不做真太阳时）；
 * - 补充点：凯龙、北交点（真北交 TrueNode）、南交点（北交 +180°）输出到 extraPoints，不进本命十星相位表；
 * - 降级：约时在整个区间内采样校验稳定性，宫位仅当全采样落宫完全一致才填；
 *   未知时间不计算上升、天顶、宫位，只展示整日内稳定的星座与主要相位（任一参与星跨座则相位不稳定）；
 * - 行运：以出生城市当地时区自然周（当地周一 00:00 至下周一 00:00）为窗口，按行运容许度
 *   （外行星 2°、日水金火 3°、月亮 1.5°）检索，黄金分割精搜真实极小值偏差 minOrb 与峰值时刻 peakAt。
 *
 * ⚠️ 本模块依赖服务端专用 WASM 星历包 @astrologer/ephemera，只能被服务端代码引用：
 * 客户端组件、mock 与示例盘一律使用预冻结的 sample-chart.ts（纯数据），不得 import 本文件。
 *
 * 说明：本文件与 zodiac-geometry.ts / timezone.ts 会被 scripts/freeze-sample-chart.mjs 以
 * Node 原生 TS 运行时直接引入，故对本地模块使用显式 .ts 扩展名导入。
 */

import { createEphemeraSync, Body, HouseSystem as EphemerisHouseSystem, type Ephemeris } from '@astrologer/ephemera';
import { ORB_TABLE, ORB_TABLE_VERSION } from './chart-facts.ts';
import type {
  AngleFact,
  AspectFact,
  AstroBirthProfile,
  AstrologyChartFacts,
  ComputeChartFacts,
  HouseFact,
  HouseSystem,
  PlanetBody,
  PlanetPlacement,
  PointPlacement,
  StabilityStatus,
  TransitFact,
  ZodiacSign,
} from './chart-facts';
import {
  ASPECT_IDEAL,
  SIGN_ORDER,
  degreeInSign,
  deriveAspectFactsFromRanges,
  deriveAspects,
  placementStability,
  round4,
  separation,
  signOfLongitude,
} from './zodiac-geometry.ts';
import type { AspectRange, LongitudeRange } from './zodiac-geometry.ts';
import { parseLocalWallClock, resolveLocalWallTime, wallClockAt } from './timezone.ts';

/** 计算引擎版本（写入事实层 engineVersion；重算口径变化时必须递增） */
export const ENGINE_VERSION = 'astro-engine-2.0.0+ephemera1.3.0';

/** 十星体顺序（事实层数组顺序固定，消费方与冻结档案一致） */
const BODY_ORDER: PlanetBody[] = [
  'sun',
  'moon',
  'mercury',
  'venus',
  'mars',
  'jupiter',
  'saturn',
  'uranus',
  'neptune',
  'pluto',
];

/** 约时档区间采样步长（分钟）：3 小时时段约 19 个采样点 */
const APPROXIMATE_SAMPLE_STEP_MINUTES = 10;
/** 未知档民用日采样步长（分钟）：整日约 74 个采样点 */
const UNKNOWN_SAMPLE_STEP_MINUTES = 20;

const DAY_MS = 86400000;
const HOUR_MS = 3600000;
const MINUTE_MS = 60000;

/* ============================ 星历适配（ephemera） ============================ */

/** 模块级同步星历单例（WASM 加载一次缓存复用；data 默认空数组，只读内置 WASM，不读 .bin） */
let ephemerisInstance: Ephemeris | null = null;
function getEphemeris(): Ephemeris {
  if (!ephemerisInstance) {
    ephemerisInstance = createEphemeraSync({ module: '1as-chiron' });
  }
  return ephemerisInstance;
}

/** 十星体对应的 ephemera Body 编号 */
const EPHEMERIS_BODY: Record<PlanetBody, number> = {
  mercury: Body.Mercury,
  venus: Body.Venus,
  mars: Body.Mars,
  jupiter: Body.Jupiter,
  saturn: Body.Saturn,
  uranus: Body.Uranus,
  neptune: Body.Neptune,
  pluto: Body.Pluto,
  sun: Body.Sun,
  moon: Body.Moon,
};

function jdUtOf(utcMs: number): number {
  const date = new Date(utcMs);
  const eph = getEphemeris();
  const result = eph.utcToJd(
    date.getUTCFullYear(),
    date.getUTCMonth() + 1,
    date.getUTCDate(),
    date.getUTCHours(),
    date.getUTCMinutes(),
    date.getUTCSeconds() + date.getUTCMilliseconds() / 1000
  );
  if (!result) throw new Error('星历儒略日换算失败');
  return result.jdUt;
}

/** 行星黄经与逆行（黄经速度符号为负即 Math.sign(speed) === -1 时为逆行，速度恰为 0 不算逆行） */
function bodyPositionAt(utcMs: number, body: PlanetBody): { longitude: number; retrograde: boolean } {
  const pos = getEphemeris().position(EPHEMERIS_BODY[body], jdUtOf(utcMs));
  if (!pos) throw new Error('星历未能返回行星位置');
  const longitude = ((pos.longitude % 360) + 360) % 360;
  return { longitude: round4(longitude), retrograde: Math.sign(pos.longitudeSpeed) === -1 };
}

/** 补充星点位置：凯龙用 Chiron；北交用 TrueNode（真北交）；南交 = 北交 + 180°，逆行标记与北交一致 */
function extraPointPositionsAt(utcMs: number): Record<'chiron' | 'northNode' | 'southNode', { longitude: number; retrograde: boolean }> {
  const eph = getEphemeris();
  const jd = jdUtOf(utcMs);
  const chironPos = eph.position(Body.Chiron, jd);
  const nodePos = eph.position(Body.TrueNode, jd);
  if (!chironPos || !nodePos) throw new Error('星历未能返回补充星点位置'); // qa-mutate-ignore: 正常星历必同时返回凯龙与真北交，单边缺失为防御双保险
  const nnLon = ((nodePos.longitude % 360) + 360) % 360;
  return {
    chiron: { longitude: chironPos.longitude % 360, retrograde: Math.sign(chironPos.longitudeSpeed) === -1 },
    northNode: { longitude: nnLon, retrograde: Math.sign(nodePos.longitudeSpeed) === -1 },
    southNode: { longitude: (nnLon + 180) % 360, retrograde: Math.sign(nodePos.longitudeSpeed) === -1 },
  };
}

/** 单个时刻的宫位解析结果：回退整宫制时 houseSystem 标为 whole-sign */
interface ResolvedHouses {
  houseSystem: HouseSystem;
  cusps: number[] | null;
  asc: number;
  mc: number;
}

function resolveHousesAt(utcMs: number, latitude: number, longitude: number): ResolvedHouses {
  const eph = getEphemeris();
  const jd = jdUtOf(utcMs);
  const angles = eph.ascMc(jd, longitude, latitude);
  const placidus = eph.housesInfo(jd, longitude, latitude, EphemerisHouseSystem.Placidus);
  if (!placidus) throw new Error('星历未能返回宫位信息');
  if (!placidus.fallback && placidusCuspsValid(placidus.cusps)) {
    return {
      houseSystem: 'placidus',
      cusps: placidus.cusps.map((c) => ((c % 360) + 360) % 360),
      asc: round4(angles.asc % 360),
      mc: round4(angles.mc % 360),
    };
  }
  const whole = eph.houses(jd, longitude, latitude, EphemerisHouseSystem.WholeSign);
  const ascSignIndex = Math.floor((((angles.asc % 360) + 360) % 360) / 30) % 12;
  const cusps =
    whole && whole.length === 12 // qa-mutate-ignore: 星历整宫制宫头固定返回 12 个或 null，非空非 12 长度属于防御兜底
      ? whole.map((c) => ((c % 360) + 360) % 360)
      : Array.from({ length: 12 }, (_, i) => (ascSignIndex * 30 + i * 30) % 360);
  return {
    houseSystem: 'whole-sign',
    cusps,
    asc: round4(angles.asc % 360),
    mc: round4(angles.mc % 360),
  };
}

/** 给定宫头序列求某黄经所属宫号（1-12）；整宫制按宫头起点比较 */
function houseNumberAt(cusps: number[], longitude: number): number {
  const eph = getEphemeris();
  const raw = eph.housePosition(cusps, ((longitude % 360) + 360) % 360);
  if (!Number.isFinite(raw) || raw < 1) return 1; // qa-mutate-ignore: housePosition 返回有限正数且下行 Math.max(1) 已兜住 raw=1，边界分支为防御
  return Math.min(12, Math.max(1, Math.floor(raw)));
}

interface ChartSnapshot {
  utcMs: number;
  longitudes: Record<PlanetBody, number>;
  retrograde: Record<PlanetBody, boolean>;
  extraLongitudes: { chiron: number; northNode: number; southNode: number };
  extraRetrograde: { chiron: boolean; northNode: boolean; southNode: boolean };
  resolvedHouses: ResolvedHouses | null;
  /** 十星宫位号（resolvedHouses 非空时给出） */
  houseOf: Record<PlanetBody, number> | null;
}

function snapshotAt(utcMs: number, latitude: number, longitude: number, withHouses: boolean): ChartSnapshot {
  const longitudes = {} as Record<PlanetBody, number>;
  const retrograde = {} as Record<PlanetBody, boolean>;
  for (const body of BODY_ORDER) {
    const pos = bodyPositionAt(utcMs, body);
    longitudes[body] = pos.longitude;
    retrograde[body] = pos.retrograde;
  }
  const extra = extraPointPositionsAt(utcMs);
  let resolvedHouses: ResolvedHouses | null = null;
  let houseOf: Record<PlanetBody, number> | null = null;
  if (withHouses) {
    resolvedHouses = resolveHousesAt(utcMs, latitude, longitude);
    houseOf = {} as Record<PlanetBody, number>;
    for (const body of BODY_ORDER) {
      houseOf[body] = houseNumberAt(resolvedHouses.cusps!, longitudes[body]);
    }
  }
  return {
    utcMs,
    longitudes,
    retrograde,
    extraLongitudes: { chiron: extra.chiron.longitude, northNode: extra.northNode.longitude, southNode: extra.southNode.longitude },
    extraRetrograde: { chiron: extra.chiron.retrograde, northNode: extra.northNode.retrograde, southNode: extra.southNode.retrograde },
    resolvedHouses,
    houseOf,
  };
}

/** 十星体黄经（纯按绝对 UTC 时刻计算，不依赖坐标时区反查） */
export function bodyLongitudesAt(utcMs: number, _latitude?: number, _longitude?: number): Record<PlanetBody, number> {
  const longitudes = {} as Record<PlanetBody, number>;
  for (const body of BODY_ORDER) {
    longitudes[body] = bodyPositionAt(utcMs, body).longitude;
  }
  return longitudes;
}

/**
 * 宫头有效性：十二宫中任一宫头缺失 / 非有限值 / 顺序无法闭合（严格递增且总跨度不超过一圈）
 * 即判定 Placidus 在该时刻失效（文档 §9.2 的高纬回退条件）。
 */
export function placidusCuspsValid(cusps: number[] | null): cusps is number[] {
  if (!cusps || cusps.length !== 12) return false;
  if (cusps.some((cusp) => !Number.isFinite(cusp))) return false;
  let previous = cusps[0];
  let total = 0;
  for (let i = 1; i < 12; i++) {
    let cusp = cusps[i];
    while (cusp <= previous) cusp += 360;
    const span = cusp - previous;
    if (span <= 0 || span > 180) return false; // qa-mutate-ignore: 上方 while 保证 cusp>previous 故 span 恒为正，span<=0 分支数学不可达
    total += span;
    previous = cusp;
  }
  return total < 360;
}
/* ============================ 出生时刻解析 ============================ */

/** 出生档案解析出的 UTC 时刻（含夏令时歧义标记） */
export interface ResolvedBirthInstant {
  utcMs: number;
  offsetMinutes: number;
  ambiguous: boolean;
  nonexistent: boolean;
}

/** 半开区间 [startMs, endMs) 的 UTC 端点 */
export interface ResolvedBirthInterval {
  startMs: number;
  endMs: number;
}

/** 准确到分钟：本地出生时刻 → UTC 时刻（IANA 时区 + 历史夏令时） */
export function resolveProfileInstant(profile: AstroBirthProfile): ResolvedBirthInstant {
  if (!profile.birthTime) {
    throw new Error('准确到分钟的出生档案必须带出生时刻');
  }
  return resolveLocalWallTime(
    { ...profile.birthDate, hour: profile.birthTime.hour, minute: profile.birthTime.minute },
    profile.timezone,
    {
      disambiguation: profile.localTimeDisambiguation,
      preferredOffsetMinutes: profile.localTimeDisambiguation ? null : profile.utcOffsetMinutes,
    }
  );
}

/** 约时档：原始半开区间 [localStart, localEnd) 的 UTC 端点（跨夏令时按各自实例换算） */
export function resolveProfileInterval(profile: AstroBirthProfile): ResolvedBirthInterval {
  if (!profile.timeRange) {
    throw new Error('约时出生档案必须带本地区间');
  }
  const start = resolveLocalWallTime(parseLocalWallClock(profile.timeRange.localStart), profile.timeRange.timezone, {
    disambiguation: profile.localTimeDisambiguation,
    preferredOffsetMinutes: profile.utcOffsetMinutes,
  });
  const end = resolveLocalWallTime(parseLocalWallClock(profile.timeRange.localEnd), profile.timeRange.timezone, {
    disambiguation: profile.localTimeDisambiguation,
    preferredOffsetMinutes: profile.utcOffsetMinutes,
  });
  if (end.utcMs < start.utcMs) {
    throw new Error('约时区间非法：结束时刻早于开始时刻');
  }
  return { startMs: start.utcMs, endMs: end.utcMs };
}

/** 未知档：以出生城市当地民用日 [00:00, 次日 00:00) 计（文档 §9.2） */
export function resolveProfileCivilDay(profile: AstroBirthProfile): ResolvedBirthInterval {
  const { year, month, day } = profile.birthDate;
  const start = resolveLocalWallTime({ year, month, day, hour: 0, minute: 0 }, profile.timezone, {
    disambiguation: profile.localTimeDisambiguation,
    preferredOffsetMinutes: profile.utcOffsetMinutes,
  });
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  const end = resolveLocalWallTime(
    { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate(), hour: 0, minute: 0 },
    profile.timezone,
    { disambiguation: profile.localTimeDisambiguation, preferredOffsetMinutes: profile.utcOffsetMinutes }
  );
  return { startMs: start.utcMs, endMs: end.utcMs };
}

/* ============================ 采样与稳定性口径 ============================ */

/** 区间采样时刻：均匀覆盖 [start, end) 并在末尾补一个终点样本（边界跨变保守检出） */
function sampleInstants(startMs: number, endMs: number, stepMinutes: number): number[] {
  const step = stepMinutes * 60000;
  const duration = endMs - startMs;
  const count = Math.max(2, Math.ceil(duration / step));
  const instants: number[] = [];
  for (let i = 0; i < count; i++) {
    instants.push(startMs + (i * duration) / count);
  }
  instants.push(endMs);
  return instants;
}

function unwrapSeries(values: number[]): number[] {
  const unwrapped = [values[0]];
  for (let i = 1; i < values.length; i++) {
    let value = values[i];
    while (value < unwrapped[i - 1] - 180) value += 360;
    while (value > unwrapped[i - 1] + 180) value -= 360;
    unwrapped.push(value);
  }
  return unwrapped;
}

function rangeOfSeries(values: number[]): LongitudeRange {
  const unwrapped = unwrapSeries(values);
  return { min: Math.min(...unwrapped), max: Math.max(...unwrapped) };
}

/** 全采样宫位一致才填该宫号，否则返回 null */
function unanimousHouse(houses: Array<number | null>): number | null {
  const first = houses[0];
  if (first == null) return null;
  return houses.every((h) => h === first) ? first : null;
}

/* ============================ 事实层构件 ============================ */

function hiddenAngle(point: 'ascendant' | 'midheaven'): AngleFact {
  return { point, sign: null, degree: null, longitude: null, stability: 'unstable' };
}

function visibleAngle(point: 'ascendant' | 'midheaven', longitude: number): AngleFact {
  return {
    point,
    sign: signOfLongitude(longitude),
    degree: round4(degreeInSign(longitude)),
    longitude: round4(longitude),
    stability: 'stable',
  };
}

function hiddenStatus(reason: 'unstable-in-range' | 'time-unknown', detail: string): StabilityStatus {
  return { displayable: false, reason, detail };
}

/** 整宫制宫头：上升所在星座起，逐宫顺行（宫头即星座 0°） */
function wholeSignHouses(ascSign: ZodiacSign): HouseFact[] {
  const ascIndex = SIGN_ORDER.indexOf(ascSign);
  return Array.from({ length: 12 }, (_, i): HouseFact => ({
    number: i + 1,
    sign: SIGN_ORDER[(ascIndex + i) % 12],
    cuspDegree: 0,
    stability: 'stable',
  }));
}

/** Placidus 宫头 → 事实层 */
function placidusHouses(cusps: number[]): HouseFact[] {
  return cusps.map((cusp, i): HouseFact => ({
    number: i + 1,
    sign: signOfLongitude(cusp),
    cuspDegree: round4(degreeInSign(cusp)),
    stability: 'stable',
  }));
}

function revisionOf(profile: AstroBirthProfile): string {
  const canonical = [
    profile.birthDate.year,
    profile.birthDate.month,
    profile.birthDate.day,
    profile.timePrecision,
    profile.birthTime ? `${profile.birthTime.hour}:${profile.birthTime.minute}` : '-',
    profile.timeRange ? `${profile.timeRange.localStart}~${profile.timeRange.localEnd}` : '-',
    profile.city,
    profile.latitude,
    profile.longitude,
    profile.timezone,
    profile.localTimeDisambiguation ?? '-', // qa-mutate-ignore: 类型仅 'first'|'second'|null，无空串等 falsy 值，?? 与 || 结果恒等
  ].join('|');
  let hash = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i++) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `astro-${hash.toString(16).padStart(8, '0')}`;
}

function assembleFacts(
  profile: AstroBirthProfile,
  calculatedAt: string,
  transits: TransitFact[],
  parts: Omit<AstrologyChartFacts, 'zodiacSystem' | 'calculatedAt' | 'engineVersion' | 'orbTableVersion' | 'calculationRevision' | 'transits'>
): AstrologyChartFacts {
  return {
    zodiacSystem: 'tropical',
    calculatedAt,
    timezone: profile.timezone,
    engineVersion: ENGINE_VERSION,
    orbTableVersion: ORB_TABLE_VERSION,
    calculationRevision: revisionOf(profile),
    transits,
    ...parts,
  };
}

const EXTRA_POINT_LABELS: Record<'chiron' | 'northNode' | 'southNode', string> = {
  chiron: '凯龙',
  northNode: '北交点',
  southNode: '南交点',
};

function buildAccurateExtraPoints(snapshot: ChartSnapshot): AstrologyChartFacts['extraPoints'] {
  const resolved = snapshot.resolvedHouses!;
  const cusps = resolved.cusps!;
  const buildOne = (point: 'chiron' | 'northNode' | 'southNode'): PointPlacement => ({
    point,
    longitude: snapshot.extraLongitudes[point],
    sign: signOfLongitude(snapshot.extraLongitudes[point]),
    degreeInSign: round4(degreeInSign(snapshot.extraLongitudes[point])),
    house: houseNumberAt(cusps, snapshot.extraLongitudes[point]),
    retrograde: snapshot.extraRetrograde[point],
    stability: 'stable',
    label: EXTRA_POINT_LABELS[point],
  });
  return { chiron: buildOne('chiron'), northNode: buildOne('northNode'), southNode: buildOne('southNode') };
}

/* ============================ 准确到分钟 ============================ */

function buildAccurateFacts(
  profile: AstroBirthProfile,
  snapshot: ChartSnapshot,
  calculatedAt: string,
  transits: TransitFact[]
): AstrologyChartFacts {
  const resolved = snapshot.resolvedHouses!;
  const usePlacidus = resolved.houseSystem === 'placidus' && placidusCuspsValid(resolved.cusps);
  const ascSign = signOfLongitude(resolved.asc);
  const houses = usePlacidus ? placidusHouses(resolved.cusps!) : wholeSignHouses(ascSign);
  const houseSystem: HouseSystem = usePlacidus ? 'placidus' : 'whole-sign';

  const planets = BODY_ORDER.map((body): PlanetPlacement => {
    const longitude = snapshot.longitudes[body];
    return {
      body,
      sign: signOfLongitude(longitude),
      degree: round4(degreeInSign(longitude)),
      house: snapshot.houseOf![body],
      retrograde: snapshot.retrograde[body],
      stability: 'stable',
    };
  });

  const fallbackNote = usePlacidus
    ? null
    : `出生地纬度较高（${profile.latitude.toFixed(2)}°），普拉西德制宫位在该时刻不可用，已回退整宫制（ADR-0095）`;

  return assembleFacts(profile, calculatedAt, transits, {
    houseSystem,
    dataCompleteness: 'with-houses',
    planets,
    extraPoints: buildAccurateExtraPoints(snapshot),
    angles: {
      ascendant: visibleAngle('ascendant', resolved.asc),
      midheaven: visibleAngle('midheaven', resolved.mc),
    },
    houses,
    aspects: deriveAspects(snapshot.longitudes),
    factStability: {
      angles: { displayable: true, reason: null, detail: null },
      houses: usePlacidus
        ? { displayable: true, reason: null, detail: null }
        : { displayable: true, reason: null, detail: fallbackNote },
      placements: Object.fromEntries(
        BODY_ORDER.map((body) => [body, { displayable: true, reason: null, detail: null }])
      ) as Record<PlanetBody, StabilityStatus>,
      aspects: { displayable: true, reason: null, detail: null },
      note: fallbackNote,
    },
  });
}

/* ============================ 区间采样（约时 / 未知） ============================ */

interface SampledFacts {
  planets: PlanetPlacement[];
  extraPoints: NonNullable<AstrologyChartFacts['extraPoints']>;
  angles: { ascendant: AngleFact; midheaven: AngleFact };
  anglesStable: boolean;
  houses: HouseFact[];
  houseSystem: HouseSystem | null;
  aspects: AspectFact[];
  stableAspectCount: number;
}

function sampleFacts(
  profile: AstroBirthProfile,
  interval: ResolvedBirthInterval,
  options: { stepMinutes: number; showDegrees: boolean; withAngles: boolean }
): SampledFacts {
  const instants = sampleInstants(interval.startMs, interval.endMs, options.stepMinutes);
  const snapshots = instants.map((utcMs) =>
    snapshotAt(utcMs, profile.latitude, profile.longitude, options.withAngles)
  );
  const midpoint = snapshotAt(
    (interval.startMs + interval.endMs) / 2,
    profile.latitude,
    profile.longitude,
    options.withAngles
  );

  const rangeByBody = {} as Record<PlanetBody, LongitudeRange>;
  for (const body of BODY_ORDER) {
    rangeByBody[body] = rangeOfSeries(snapshots.map((s) => s.longitudes[body]));
  }

  const ascRange = rangeOfSeries(snapshots.map((s) => s.resolvedHouses?.asc ?? 0));
  const mcRange = rangeOfSeries(snapshots.map((s) => s.resolvedHouses?.mc ?? 0));
  const anglesStable =
    options.withAngles &&
    placementStability(ascRange) === 'stable' &&
    placementStability(mcRange) === 'stable';

  // 宫位数组在角点整度桶稳定时输出；每个行星/补充点的落宫另行按全采样一致才填
  const representative = snapshots[0];
  let houseSystem: HouseSystem | null = null;
  let houses: HouseFact[] = [];
  if (anglesStable) {
    const usePlacidus = representative.resolvedHouses!.houseSystem === 'placidus';
    houseSystem = usePlacidus ? 'placidus' : 'whole-sign';
    if (usePlacidus) {
      houses = representative.resolvedHouses!.cusps!.map((cusp, i): HouseFact => ({
        number: i + 1,
        sign: signOfLongitude(cusp),
        cuspDegree: round4(degreeInSign(cusp)),
        stability: 'stable',
      }));
    } else {
      houses = wholeSignHouses(signOfLongitude(representative.resolvedHouses!.asc));
    }
  }

  const planets = BODY_ORDER.map((body): PlanetPlacement => {
    const range = rangeByBody[body];
    const stability = placementStability(range);
    const retrogradeSeries = snapshots.map((s) => s.retrograde[body]);
    const retrogradeStable = retrogradeSeries.every((flag) => flag === retrogradeSeries[0]);
    const sign = stability === 'unstable' ? null : signOfLongitude(range.min);
    return {
      body,
      sign,
      degree: options.showDegrees && stability === 'stable' ? Math.floor(degreeInSign(range.min)) : null,
      house: anglesStable ? unanimousHouse(snapshots.map((s) => s.houseOf?.[body] ?? null)) : null,
      retrograde: sign === null || !retrogradeStable ? null : retrogradeSeries[0],
      stability,
    };
  });

  const buildExtraOne = (point: 'chiron' | 'northNode' | 'southNode'): PointPlacement => {
    const range = rangeOfSeries(snapshots.map((s) => s.extraLongitudes[point]));
    const stability = placementStability(range);
    const retrogradeSeries = snapshots.map((s) => s.extraRetrograde[point]);
    const retrogradeStable = retrogradeSeries.every((flag) => flag === retrogradeSeries[0]);
    const sign = stability === 'unstable' ? null : signOfLongitude(range.min);
    return {
      point,
      longitude: stability === 'unstable' ? null : round4(snapshots[0].extraLongitudes[point]),
      sign,
      degreeInSign: options.showDegrees && stability === 'stable' ? Math.floor(degreeInSign(range.min)) : null,
      house: anglesStable ? unanimousHouse(snapshots.map((s) => houseNumberAt(s.resolvedHouses!.cusps!, s.extraLongitudes[point]))) : null,
      retrograde: sign === null || !retrogradeStable ? null : retrogradeSeries[0],
      stability,
      label: EXTRA_POINT_LABELS[point],
    };
  };
  const extraPoints = {
    chiron: buildExtraOne('chiron'),
    northNode: buildExtraOne('northNode'),
    southNode: buildExtraOne('southNode'),
  };

  const planetByBody = new Map(planets.map((p) => [p.body, p]));
  const aspectRanges: AspectRange[] = [];
  for (let i = 0; i < BODY_ORDER.length; i++) {
    for (let j = i + 1; j < BODY_ORDER.length; j++) {
      const source = BODY_ORDER[i];
      const target = BODY_ORDER[j];
      // 任一参与行星区间跨星座（sign === null）时不产生任何相位记录，杜绝跨座端点连线
      if (planetByBody.get(source)!.sign === null || planetByBody.get(target)!.sign === null) continue;
      const separations = snapshots.map((s) => separation(s.longitudes[source], s.longitudes[target]));
      aspectRanges.push({
        source,
        target,
        minSep: round4(Math.min(...separations)),
        maxSep: round4(Math.max(...separations)),
        midSep: round4(separation(midpoint.longitudes[source], midpoint.longitudes[target])),
      });
    }
  }
  const aspects = deriveAspectFactsFromRanges(aspectRanges);

  return {
    planets,
    extraPoints,
    angles: anglesStable
      ? {
          ascendant: visibleAngle('ascendant', representative.resolvedHouses!.asc),
          midheaven: visibleAngle('midheaven', representative.resolvedHouses!.mc),
        }
      : { ascendant: hiddenAngle('ascendant'), midheaven: hiddenAngle('midheaven') },
    anglesStable,
    houses,
    houseSystem,
    aspects,
    stableAspectCount: aspects.filter((a) => a.stability === 'stable').length,
  };
}
/* ============================ 行运（当地自然周窗口与精确极小值检索） ============================ */

const TRANSIT_THEME: Record<PlanetBody, string> = {
  sun: '自我表达与活力',
  moon: '情绪与日常节奏',
  mercury: '沟通与思考',
  venus: '关系与审美',
  mars: '行动与冲劲',
  jupiter: '扩张与机会',
  saturn: '责任与结构',
  uranus: '变化与突破',
  neptune: '感受与想象',
  pluto: '转化与深度',
};

const ASPECT_TONE: Record<string, string> = {
  conjunction: '融合叠加',
  sextile: '顺势协作',
  square: '摩擦磨合',
  trine: '顺流推进',
  opposition: '拉扯平衡',
};

/** 当地民用日期平移 days 天后的 {year, month, day} */
function addCalendarDays(date: { year: number; month: number; day: number }, days: number) {
  const next = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() };
}

/**
 * 出生城市当地时区的自然周窗口：当地周一 00:00 至下周一 00:00 的 UTC 毫秒区间。
 * 跨夏令时的周长度可为 167 或 169 小时。
 */
export function startOfNaturalWeekLocal(
  timezone: string,
  at: Date
): ResolvedBirthInterval {
  const wall = wallClockAt(timezone, at);
  // 1970-01-01 为星期四：求当地日历日距离周一的天数
  const dayIndex = Math.floor(Date.UTC(wall.year, wall.month - 1, wall.day) / DAY_MS);
  const weekday = (((dayIndex + 4) % 7) + 7) % 7; // 周日为 0
  const daysSinceMonday = (weekday + 6) % 7;
  const monday = addCalendarDays({ year: wall.year, month: wall.month, day: wall.day }, -daysSinceMonday);
  const nextMonday = addCalendarDays(monday, 7);
  const start = resolveLocalWallTime({ ...monday, hour: 0, minute: 0 }, timezone, { disambiguation: 'first' });
  const end = resolveLocalWallTime({ ...nextMonday, hour: 0, minute: 0 }, timezone, { disambiguation: 'first' });
  return { startMs: start.utcMs, endMs: end.utcMs };
}

/** 保留供旧纯函数单测与边界工具使用的区间算法（新行运检索走下面的极小值搜索） */
export function collectInOrbSpans(
  samples: Array<{ tMs: number; delta: number }>,
  orb: number,
  bounds: ResolvedBirthInterval,
  refine?: (tMs: number) => number
): ResolvedBirthInterval[] {
  if (samples.length < 2) return [];
  const inOrb = (delta: number) => Math.abs(delta) <= orb;
  const solve = (
    a: { tMs: number; delta: number },
    b: { tMs: number; delta: number },
    target: number
  ): number => {
    let left = a;
    let right = b;
    let estimate = left.tMs;
    for (let iteration = 0; iteration < 3; iteration++) {
      const denominator = right.delta - left.delta;
      const ratio = denominator === 0 ? 0.5 : (target - left.delta) / denominator;
      estimate = left.tMs + Math.min(1, Math.max(0, ratio)) * (right.tMs - left.tMs);
      if (!refine) break;
      const actual = refine(estimate);
      if (Math.abs(actual - target) < 0.001) break;
      const point = { tMs: estimate, delta: actual };
      if ((left.delta - target) * (actual - target) <= 0) right = point;
      else left = point;
    }
    return Math.min(b.tMs, Math.max(a.tMs, estimate));
  };

  const spans: ResolvedBirthInterval[] = [];
  let openStart: number | null = inOrb(samples[0].delta) ? bounds.startMs : null;
  for (let k = 0; k < samples.length - 1; k++) {
    const a = samples[k];
    const b = samples[k + 1];
    const aIn = inOrb(a.delta);
    const bIn = inOrb(b.delta);
    if (aIn && bIn) continue;
    if (aIn && !bIn) {
      const sign = b.delta !== 0 ? Math.sign(b.delta) : Math.sign(a.delta) || 1;
      spans.push({ startMs: openStart ?? a.tMs, endMs: solve(a, b, sign * orb) });
      openStart = null;
    } else if (!aIn && bIn) {
      const sign = a.delta !== 0 ? Math.sign(a.delta) : Math.sign(b.delta) || 1;
      openStart = solve(a, b, sign * orb);
    } else if (a.delta !== 0 && b.delta !== 0 && Math.sign(a.delta) !== Math.sign(b.delta)) {
      const exact = solve(a, b, 0);
      const exactPoint = refine ? { tMs: exact, delta: refine(exact) } : { tMs: exact, delta: 0 };
      const startMs = solve(a, exactPoint, Math.sign(a.delta) * orb);
      const endMs = solve(exactPoint, b, Math.sign(b.delta) * orb);
      if (endMs > startMs) spans.push({ startMs, endMs });
    }
  }
  if (openStart !== null) spans.push({ startMs: openStart, endMs: bounds.endMs });

  return spans
    .map((span) => ({
      startMs: Math.max(span.startMs, bounds.startMs),
      endMs: Math.min(span.endMs, bounds.endMs),
    }))
    .filter((span) => span.endMs > span.startMs);
}

/** 行运容许度：木星/土星/天王/海王/冥王 2°；太阳/水星/金星/火星 3°；月亮 1.5° */
function transitOrbLimit(body: PlanetBody): number {
  if (body === 'moon') return 1.5;
  if (body === 'sun' || body === 'mercury' || body === 'venus' || body === 'mars') return 3;
  return 2;
}

/** 行运步长：月亮 1h、日水金火 3h、木土天海冥 6h */
function transitStepMs(body: PlanetBody): number {
  if (body === 'moon') return HOUR_MS;
  if (body === 'sun' || body === 'mercury' || body === 'venus' || body === 'mars') return 3 * HOUR_MS;
  return 6 * HOUR_MS;
}

/** 黄金分割极小值搜索（精度 ≤0.001° 对应时刻误差远小于分钟级，迭代上限 40 次） */
function goldenSectionMinimize(fn: (tMs: number) => number, left: number, right: number): { tMs: number; value: number } {
  const ratio = (Math.sqrt(5) - 1) / 2;
  let a = left;
  let b = right;
  let c = b - ratio * (b - a);
  let d = a + ratio * (b - a);
  let fc = fn(c);
  let fd = fn(d);
  for (let i = 0; i < 40 && b - a > 1000; i++) {
    if (fc < fd) {
      b = d;
      d = c;
      fd = fc;
      c = b - ratio * (b - a);
      fc = fn(c);
    } else {
      a = c;
      c = d;
      fc = fd;
      d = a + ratio * (b - a);
      fd = fn(d);
    }
  }
  const mid = (a + b) / 2;
  return { tMs: mid, value: fn(mid) };
}

/** 计算某黄经对理想相位的最小角距（同时考虑 ±ideal 两侧对称位置） */
function aspectOrbDistance(transitLon: number, natalLon: number, ideal: number): number {
  const diff = ((transitLon - natalLon) % 360 + 360) % 360;
  const candidates = ideal === 0 || ideal === 180 ? [ideal] : [ideal, 360 - ideal];
  let best = 180;
  for (const target of candidates) {
    let delta = Math.abs(diff - target) % 360;
    if (delta > 180) delta = 360 - delta;
    if (delta < best) best = delta;
  }
  return best;
}

/**
 * 行运事实：以 at 所在出生城市当地自然周为窗口，检索行运星与本命稳定落点的五大相位。
 * 每个（行运星、本命目标、相位）按步长采样后找入相区间并精搜真实最小偏差 minOrb 与峰值时刻 peakAt；
 * 相邻峰值间隔 <6h 的合并，同一组合只保留最紧的一段，确保近地点高速月亮零漏检。
 */
export function computeTransitFacts(
  natalLongitudes: Partial<Record<PlanetBody, number>>,
  profile: Pick<AstroBirthProfile, 'latitude' | 'longitude' | 'timezone'>,
  at: Date
): TransitFact[] {
  const bounds = startOfNaturalWeekLocal(profile.timezone, at);
  const targets = (Object.keys(natalLongitudes) as PlanetBody[]).filter(
    (body) => natalLongitudes[body] !== undefined
  );
  if (targets.length === 0) return [];

  // 单点经度缓存（按毫秒取整缓存，黄金搜索同一时刻只算一次）
  const transitLonCache = new Map<string, number>();
  const transitLongitudeAt = (body: PlanetBody, tMs: number): number => {
    const key = `${body}:${Math.round(tMs)}`;
    const hit = transitLonCache.get(key);
    if (hit !== undefined) return hit;
    const pos = getEphemeris().position(EPHEMERIS_BODY[body], jdUtOf(tMs));
    if (!pos) throw new Error('星历未能返回行运位置');
    const lon = ((pos.longitude % 360) + 360) % 360;
    transitLonCache.set(key, lon);
    return lon;
  };

  const transits: TransitFact[] = [];
  const aspectTypes = Object.keys(ASPECT_IDEAL) as Array<keyof typeof ASPECT_IDEAL>;

  for (const transitingBody of BODY_ORDER) {
    const orbLimit = transitOrbLimit(transitingBody);
    const stepMs = transitStepMs(transitingBody);

    for (const natalTarget of targets) {
      const natalLongitude = natalLongitudes[natalTarget] as number;
      for (const aspectType of aspectTypes) {
        const ideal = ASPECT_IDEAL[aspectType];
        const orbAt = (tMs: number) => aspectOrbDistance(transitLongitudeAt(transitingBody, tMs), natalLongitude, ideal);

        // 步长网格（含首尾），用于捕获入相区间和跨网格内部的精确交点
        const grid: number[] = [];
        for (let t = bounds.startMs; t <= bounds.endMs; t += stepMs) grid.push(t);
        if (grid[grid.length - 1] !== bounds.endMs) grid.push(bounds.endMs);

        const orbGrid = grid.map(orbAt);
        // 先在步长网格内找局部极小候选，再用黄金分割精搜（覆盖整周都在容许度内的情况）：
        const candidates: Array<{ peakMs: number; minOrb: number }> = [];
        for (let i = 0; i < grid.length; i++) {
          const prevOrb = i > 0 ? orbGrid[i - 1] : Infinity;
          const nextOrb = i < grid.length - 1 ? orbGrid[i + 1] : Infinity;
          if (orbGrid[i] <= orbLimit + 0.2 && orbGrid[i] <= prevOrb && orbGrid[i] <= nextOrb) {
            const lo = i > 0 ? grid[i - 1] : bounds.startMs;
            const hi = i < grid.length - 1 ? grid[i + 1] : bounds.endMs;
            const refined = goldenSectionMinimize(orbAt, lo, hi);
            candidates.push({ peakMs: refined.tMs, minOrb: refined.value });
          }
        }
        // 合并间隔 <6h 的候选峰值，再过滤 minOrb 进入容许度者
        const mergedPeaks: Array<{ peakMs: number; minOrb: number }> = [];
        for (const candidate of candidates.sort((a, b) => a.peakMs - b.peakMs)) {
          const last = mergedPeaks[mergedPeaks.length - 1];
          if (last && candidate.peakMs - last.peakMs < 6 * HOUR_MS) {
            if (candidate.minOrb < last.minOrb) {
              last.peakMs = candidate.peakMs;
              last.minOrb = candidate.minOrb;
            }
            continue;
          }
          mergedPeaks.push({ ...candidate });
        }

        const validPeaks = mergedPeaks.filter((p) => p.minOrb <= orbLimit);
        for (const peak of validPeaks) {
          // 在 [peak-步长, peak+步长] 内求左右 |orb| = orbLimit 的边界（找不到则贴到窗口边界）
          const findCrossing = (dir: -1 | 1): number => {
            const boundLimit = dir < 0 ? bounds.startMs : bounds.endMs;
            if (orbAt(boundLimit) <= orbLimit) return boundLimit;
            let inside = peak.peakMs;
            let outsidePoint = boundLimit;
            for (let step = 0.5; step <= 48; step += 0.5) {
              const probe = peak.peakMs + dir * step * HOUR_MS;
              if (probe <= bounds.startMs || probe >= bounds.endMs) {
                outsidePoint = Math.min(bounds.endMs, Math.max(bounds.startMs, probe));
                break;
              }
              outsidePoint = probe;
              if (orbAt(probe) > orbLimit) break;
            }
            let lo = Math.min(inside, outsidePoint);
            let hi = Math.max(inside, outsidePoint);
            for (let k = 0; k < 20; k++) {
              const mid = (lo + hi) / 2;
              if (orbAt(mid) <= orbLimit) {
                if (dir < 0) lo = mid;
                else hi = mid;
              } else {
                if (dir < 0) hi = mid;
                else lo = mid;
              }
            }
            return dir < 0 ? hi : lo;
          };
          const rawStart = findCrossing(-1);
          const rawEnd = findCrossing(1);
          let startMs = Math.max(bounds.startMs, Math.round(rawStart / MINUTE_MS) * MINUTE_MS);
          let endMs = Math.min(bounds.endMs, Math.round(rawEnd / MINUTE_MS) * MINUTE_MS);
          if (startMs >= bounds.endMs || endMs <= bounds.startMs) continue;
          if (endMs <= startMs) {
            startMs = Math.max(bounds.startMs, endMs - MINUTE_MS);
            endMs = Math.min(bounds.endMs, startMs + MINUTE_MS);
          }
          const peakRoundedMs = Math.round(Math.min(endMs, Math.max(startMs, peak.peakMs)));
          const minOrbRounded = Math.round(peak.minOrb * 100) / 100;
          transits.push({
            startsAt: new Date(startMs).toISOString(),
            endsAt: new Date(endMs).toISOString(),
            transitingBody,
            natalTarget,
            aspect: aspectType,
            theme: `${TRANSIT_THEME[transitingBody]}·${ASPECT_TONE[aspectType]}`,
            minOrb: minOrbRounded,
            peakAt: new Date(peakRoundedMs).toISOString(),
            exact: minOrbRounded <= 0.05,
            phase: at.getTime() < peak.peakMs ? 'applying' : 'separating',
          });
        }
      }
    }
  }

  // 同一行运键只保留 minOrb 最小的一段，并按确定性顺序输出
  const bestByKey = new Map<string, TransitFact>();
  for (const t of transits) {
    const key = `${t.transitingBody}:${t.aspect}:${t.natalTarget}`;
    const prev = bestByKey.get(key);
    if (!prev || t.minOrb < prev.minOrb || (t.minOrb === prev.minOrb && t.peakAt < prev.peakAt)) {
      bestByKey.set(key, t);
    }
  }
  return [...bestByKey.values()].sort((a, b) => {
    if (a.minOrb !== b.minOrb) return a.minOrb - b.minOrb;
    if (a.startsAt !== b.startsAt) return a.startsAt < b.startsAt ? -1 : 1;
    return a.transitingBody < b.transitingBody ? -1 : a.transitingBody > b.transitingBody ? 1 : 0;
  });
}

/** 行运目标：只取度数稳定（stable）且 sign 非空的本命星体落点 */
function transitTargetsOf(planets: PlanetPlacement[], longitudes: Record<PlanetBody, number>): Partial<Record<PlanetBody, number>> {
  const targets: Partial<Record<PlanetBody, number>> = {};
  for (const planet of planets) {
    if (planet.stability === 'stable' && planet.sign !== null) {
      targets[planet.body] = longitudes[planet.body];
    }
  }
  return targets;
}
/* ============================ 约时 / 未知档构建 ============================ */

/** 约时档：区间采样稳定性校验；角点/宫位不稳定 → 无宫位降级 */
function buildApproximateFacts(
  profile: AstroBirthProfile,
  sampled: SampledFacts,
  calculatedAt: string,
  transits: TransitFact[]
): AstrologyChartFacts {
  const withHouses = sampled.anglesStable && sampled.houses.length === 12;

  const signOnlyCount = sampled.planets.filter((p) => p.stability === 'signOnly').length;
  const unstableCount = sampled.planets.filter((p) => p.stability === 'unstable').length;
  const noteParts: string[] = [];
  if (!withHouses) noteParts.push('约时：上升、天顶与宫位在所选时段内不稳定，已按无宫位范围展示');
  if (signOnlyCount > 0) noteParts.push('部分星体度数不稳定，仅展示星座');
  if (unstableCount > 0) noteParts.push('个别星体在时段内跨星座，已隐藏');

  return assembleFacts(profile, calculatedAt, transits, {
    houseSystem: sampled.houseSystem,
    dataCompleteness: withHouses ? 'with-houses' : 'without-houses',
    planets: sampled.planets,
    extraPoints: sampled.extraPoints,
    angles: sampled.angles,
    houses: sampled.houses,
    aspects: sampled.aspects,
    factStability: {
      angles: sampled.anglesStable
        ? { displayable: true, reason: null, detail: null }
        : hiddenStatus('unstable-in-range', '上升与天顶在所选时段内不稳定（文档 §9.2）'),
      houses: withHouses
        ? { displayable: true, reason: null, detail: null }
        : hiddenStatus('unstable-in-range', '上升不稳定，宫位无法确定，已按无宫位范围降级（文档 §6.2）'),
      placements: Object.fromEntries(
        sampled.planets.map((p) => [
          p.body,
          p.stability === 'stable'
            ? { displayable: true, reason: null, detail: null }
            : p.stability === 'signOnly'
              ? { displayable: true, reason: null, detail: '该星体在所选时段内度数不稳定，仅展示星座' }
              : hiddenStatus('unstable-in-range', '该星体在所选时段内星座不稳定，已隐藏'),
        ])
      ) as Record<PlanetBody, StabilityStatus>,
      aspects: {
        displayable: true,
        reason: null,
        detail: `区间内成相且稳定的相位共 ${sampled.stableAspectCount} 条`,
      },
      note: noteParts.length > 0 ? noteParts.join('；') : null,
    },
  });
}

/** 未知档：无宫位无四轴，仅整日稳定的星座与主要相位（度数一律为 null） */
function buildUnknownFacts(
  profile: AstroBirthProfile,
  interval: ResolvedBirthInterval,
  calculatedAt: string,
  transits: TransitFact[]
): AstrologyChartFacts {
  const sampled = sampleFacts(profile, interval, {
    stepMinutes: UNKNOWN_SAMPLE_STEP_MINUTES,
    showDegrees: false,
    withAngles: false,
  });

  const unknownExtras = Object.fromEntries(
    (['chiron', 'northNode', 'southNode'] as const).map((key) => [
      key,
      { ...sampled.extraPoints[key], longitude: null, house: null, degreeInSign: null },
    ])
  ) as NonNullable<AstrologyChartFacts['extraPoints']>;

  return assembleFacts(profile, calculatedAt, transits, {
    houseSystem: null,
    dataCompleteness: 'without-houses',
    planets: sampled.planets.map((p) => ({ ...p, house: null })),
    extraPoints: unknownExtras,
    angles: { ascendant: hiddenAngle('ascendant'), midheaven: hiddenAngle('midheaven') },
    houses: [],
    aspects: sampled.aspects,
    factStability: {
      angles: hiddenStatus('time-unknown', '出生时间未知，不计算上升与天顶（文档 §9.2）'),
      houses: hiddenStatus('time-unknown', '出生时间未知，不计算十二宫（文档 §9.2）'),
      placements: Object.fromEntries(
        sampled.planets.map((p) => [
          p.body,
          // 展示口径就是「星座是否可用」：未知档一律不展示度数，星座稳定即展示
          // （快星体如月亮可能整日跨座而整颗隐藏；慢星体整日稳定，台账必须与展示一致）
          p.sign !== null
            ? {
                displayable: true,
                reason: null,
                detail:
                  p.stability === 'stable'
                    ? '该星体星座与整度数在当日稳定；时间未知档不展示度数'
                    : '该星体星座在整日内稳定，度数不展示',
              }
            : hiddenStatus('time-unknown', '该星体在当日跨星座，当前资料无法确定'),
        ])
      ) as Record<PlanetBody, StabilityStatus>,
      aspects: {
        displayable: true,
        reason: null,
        detail: `整日内成相且稳定的相位共 ${sampled.stableAspectCount} 条`,
      },
      note: '出生时间未知：未计算上升、天顶与宫位；仅展示整日内稳定的星体星座与主要相位',
    },
  });
}

/* ============================ 接缝实现 ============================ */

/**
 * 计算 at 时刻的星盘事实（含行运扩展）。
 * 测试与冻结脚本传入固定 at 即可得到完全确定的结果；本命盘部分与 at 无关（除 calculatedAt）。
 */
export function computeChartFactsAt(profile: AstroBirthProfile, at: Date): AstrologyChartFacts {
  const calculatedAt = at.toISOString();
  switch (profile.timePrecision) {
    case 'accurate': {
      const instant = resolveProfileInstant(profile);
      const snapshot = snapshotAt(instant.utcMs, profile.latitude, profile.longitude, true);
      const transitBounds = startOfNaturalWeekLocal(profile.timezone, at);
      const transits = computeTransitFacts(snapshot.longitudes, profile, at);
      return buildAccurateFacts(profile, snapshot, calculatedAt, transits);
    }
    case 'approximate': {
      const interval = resolveProfileInterval(profile);
      const sampled = sampleFacts(profile, interval, {
        stepMinutes: APPROXIMATE_SAMPLE_STEP_MINUTES,
        showDegrees: true,
        withAngles: true,
      });
      // 行运目标只取度数稳定的星体（代表时刻取区间起点，与 unstable 字段一律隐藏的口径一致）
      const representative = snapshotAt(interval.startMs, profile.latitude, profile.longitude, false);
      const transits = computeTransitFacts(
        transitTargetsOf(sampled.planets, representative.longitudes),
        profile,
        at
      );
      return buildApproximateFacts(profile, sampled, calculatedAt, transits);
    }
    case 'unknown': {
      const interval = resolveProfileCivilDay(profile);
      // 未知档不展示任何度数，落点不足以支撑行运判定（文档 §11.1：行运不可用时隐藏本周行动三角）
      return buildUnknownFacts(profile, interval, calculatedAt, []);
    }
  }
}

/**
 * 占星真值计算域真实实现（文档 §9.3 声明的唯一接缝）。
 * 注意：行运以「本次计算时刻」所在自然周为窗口，故同一出生资料在不同时间的行运事实不同，
 * 本命盘部分完全一致（确定性）。
 */
export const computeChartFacts: ComputeChartFacts = (profile) => computeChartFactsAt(profile, new Date());
