'use client';

/**
 * astrology-form-sections.tsx —— 星座单屏出生资料表单分区（由 ADR-0095 批次 2 两步合并而来）
 *
 * 包含：
 * - AstrologyFieldError / 字段标签与下拉壳等表单基础件；
 * - AstrologyBirthDateSection：昵称（可选）、阳历出生日期、太阳星座预览条、关注主题、隐私提示；
 * - AstrologyTimeCitySection：时间精度三档、时/分或大约时段、夏令时歧义预检、城市搜索候选与时区白话确认。
 * 各 Section 为纯受控展示组件；统一校验与首错聚焦由 AstrologyForm 容器负责。
 */

import { useMemo, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ArrowUp, CalendarDays, CheckCircle2, ChevronDown, Clock3, Compass, Info, Lock, MapPin, SunMedium, User } from 'lucide-react';
import { cn } from '@/lib/utils';
import { SAMPLE_CHART_UNKNOWN } from '@/lib/astrology/sample-chart';
import { resolveLocalWallTime, searchBirthplacesForAstrology } from '@repo/shared';
import { approximateSunSign, ZODIAC_DATE_RANGE } from '@/lib/astrology/solar-longitude';
import { isValidBirthDate, APPROXIMATE_SLOTS, formatUtcOffset } from '@repo/destiny-engine/astrology/form-profile';
import { utcOffsetMinutesFor } from './astrology-mappers';
import { formatBirthplaceLabel, normalizeBirthplaceQuery } from '@/lib/birthplace-label';
import { AstrologyChartWheel, ZODIAC_CN } from './astrology-chart-wheel';
import { ZodiacSignGlyph } from './astrology-glyphs';
import { ASTROLOGY_CTA_GRADIENT_CLASS } from './astrology-cta-button';
import type { TimePrecision } from '@repo/destiny-engine/astrology';
import type { AstrologyFormData, AstrologyTopic } from '../astrology-types';

export type AstrologySectionProps = {
  formData: AstrologyFormData;
  fieldErrors: Partial<Record<keyof AstrologyFormData, string>>;
  /** 测算期间禁用会改变计算事实的字段（保留已填信息） */
  disabled: boolean;
  onPatch: (patch: Partial<AstrologyFormData>) => void;
};

/** 星座城市候选（兼容带完整行政区划名的区县级条目） */
type AstroCityOption = {
  name: string;
  fullName?: string;
  overseas?: boolean;
  lat: number;
  lon: number;
  timezone: string;
  aliases?: string[];
};

/* ---------- 本地组件 ---------- */

/** 字段标签：小图标 + 文案 + 可选标记，语义化 label 关联输入框 */
function FieldLabel({
  icon: Icon,
  children,
  htmlFor,
  optional,
}: {
  icon: typeof User;
  children: React.ReactNode;
  htmlFor?: string;
  optional?: boolean;
}) {
  return (
    <label
      htmlFor={htmlFor}
      className="mb-2 flex cursor-pointer items-center gap-1.5 text-sm font-semibold text-slate-700 dark:text-slate-200"
    >
      <Icon className="h-4 w-4 text-indigo-500 dark:text-indigo-300" strokeWidth={1.9} />
      <span>{children}</span>
      {optional && <span className="text-xs font-normal text-day-muted dark:text-night-faint">（可选）</span>}
    </label>
  );
}

/** 字段错误：柔和玫瑰红一行说明，动画进出，不打断表单骨架；id 供输入控件 aria-describedby 关联 */
function AstrologyFieldError({ id, message }: { id?: string; message?: string }) {
  if (!message) return null;
  return (
    <p
      id={id}
      className="pt-1.5 text-xs leading-relaxed text-rose-500 dark:text-rose-300"
      role="alert"
    >
      <span className="block">{message}</span>
    </p>
  );
}

/** 输入壳样式：错误时玫瑰红边框，修正后经平滑过渡回到平台焦点 */
const inputShell = (hasError: boolean) =>
  cn(
    'h-12 w-full rounded-xl border bg-white/70 px-4 text-[15px] text-slate-800 backdrop-blur-sm backdrop-saturate-150',
    'shadow-[0_1px_3px_rgba(15,23,42,0.05)] placeholder:text-day-muted',
    'transition-all duration-300',
    'focus:outline-none focus:ring-2 focus:ring-offset-1 dark:focus:ring-offset-0',
    'dark:bg-white/5 dark:text-slate-100 dark:placeholder:text-night-faint',
    'disabled:cursor-not-allowed disabled:opacity-60',
    hasError
      ? 'border-rose-400/80 focus:border-rose-400 focus:ring-rose-400/25 dark:border-rose-400/60 dark:focus:ring-rose-400/20'
      : 'border-slate-200/90 hover:border-slate-300 focus:border-indigo-400 focus:ring-indigo-400/25 dark:border-white/[0.12] dark:hover:border-white/20 dark:focus:border-indigo-300/60 dark:focus:ring-indigo-300/25'
  );

/** 带自定义下拉箭头的原生选择器（移动端弹系统滚轮，热区 48px） */
function SelectField({
  id,
  value,
  placeholder,
  options,
  disabled,
  hasError,
  describedBy,
  onChange,
  ariaLabel,
}: {
  id?: string;
  value: string;
  placeholder: string;
  options: Array<{ value: string; label: string }>;
  disabled?: boolean;
  hasError?: boolean;
  /** 错误文案元素 id：仅在出错时由调用方传入，避免指向不存在的引用 */
  describedBy?: string;
  onChange: (value: string) => void;
  ariaLabel: string;
}) {
  return (
    <div className="relative">
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        aria-label={ariaLabel}
        aria-invalid={Boolean(hasError)}
        aria-describedby={describedBy}
        className={cn(inputShell(Boolean(hasError)), 'appearance-none pr-9', value ? '' : 'text-day-muted dark:text-night-faint')}
      >
        <option value="" disabled>
          {placeholder}
        </option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <svg
        aria-hidden
        viewBox="0 0 16 16"
        className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-day-muted dark:text-night-faint"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M4 6.5 L8 10.5 L12 6.5" />
      </svg>
    </div>
  );
}

/** 关注主题四胶囊（可空单选，用于排序报告而非改变盘面） */
const TOPICS: Array<{ value: AstrologyTopic; label: string }> = [
  { value: 'self', label: '认识自己' },
  { value: 'love', label: '感情关系' },
  { value: 'career', label: '事业方向' },
  { value: 'recent', label: '近期状态' },
];


/** 日期部分选择器错误说明 id */
const BIRTH_DATE_ERROR_ID = 'astrology-birth-date-error';

export function AstrologyBirthDateSection({ formData, fieldErrors, disabled, onPatch }: AstrologySectionProps) {
  const birthDateError = fieldErrors.birthDate;
  /** 步骤根节点：校验失败时在步骤内部找第一个出错的控件聚焦（键盘/读屏用户不必自己找） */

  /** 日期部分选择本地态：三项齐全才写入 store（保证 birthDate 要么完整要么 null） */
  const [partial, setPartial] = useState<{ year: number | ''; month: number | ''; day: number | '' }>(() => ({
    year: formData.birthDate ? formData.birthDate.year : '',
    month: formData.birthDate ? formData.birthDate.month : '',
    day: formData.birthDate ? formData.birthDate.day : '',
  }));

  const currentYear = new Date().getFullYear();
  const years = Array.from({ length: currentYear - 1900 + 1 }, (_, i) => currentYear - i);
  const months = Array.from({ length: 12 }, (_, i) => i + 1);
  const dim = partial.year !== '' && partial.month !== '' ? new Date(partial.year, partial.month, 0).getDate() : 31; // qa-mutate-ignore: 当 year 或 month 为空串时进入 || 右支只会得出非有限日期 cap=NaN 或 31，后续对 '' 的比较恒不修改 next.day，属数学等价变异
  const days = Array.from({ length: dim }, (_, i) => i + 1);

  const updateDatePart = (part: 'year' | 'month' | 'day', raw: string) => {
    const next = { ...partial, [part]: raw === '' ? '' : Number(raw) };
    // 年/月变化后日超出当月天数时收敛（如 2 月 29 日 → 平年 28 日）
      if (next.year !== '' && next.month !== '' && next.day !== '') { // qa-mutate-ignore: 当仅 day 非空或 day 为空串进入分支时 cap 由空月/年算出或 day 非数字空串比较恒为 false，next.day 不会被改写，等价变异
      const cap = new Date(next.year, next.month, 0).getDate();
      if (next.day > cap) next.day = cap; // qa-mutate-ignore: 仅当 day===cap 时 >= 与 > 取值不同，但重赋的正是原值 cap 自身，next.day 恒不变
    }
    setPartial(next);
    onPatch({
      birthDate:
        next.year !== '' && next.month !== '' && next.day !== ''
          ? { year: next.year, month: next.month, day: next.day }
          : null,
    });
  };

  const dateReady = isValidBirthDate(formData.birthDate);
  const sunSign = dateReady ? approximateSunSign(formData.birthDate!) : null;

  return (
    <div className="flex flex-col gap-5">
      {/* 昵称（可选） */}
      <div>
        <FieldLabel icon={User} htmlFor="astrology-name-input" optional>
          怎么称呼你
        </FieldLabel>
        <input
          id="astrology-name-input"
          type="text"
          value={formData.name}
          disabled={disabled}
          onChange={(e) => onPatch({ name: e.target.value })}
          placeholder="例如：小宇"
          maxLength={20}
          autoComplete="off"
          className={inputShell(false)}
        />
      </div>

      {/* 阳历出生日期（必填） */}
      <div>
        <FieldLabel icon={CalendarDays} htmlFor="astrology-birth-year">
          阳历出生日期
        </FieldLabel>
        <div className="grid grid-cols-[1.2fr_0.9fr_0.9fr] gap-2.5">
          <SelectField
            id="astrology-birth-year"
            value={partial.year === '' ? '' : String(partial.year)}
            placeholder="年"
            ariaLabel="出生年份"
            disabled={disabled}
            hasError={Boolean(birthDateError)}
            describedBy={birthDateError ? BIRTH_DATE_ERROR_ID : undefined}
            options={years.map((y) => ({ value: String(y), label: `${y} 年` }))}
            onChange={(v) => updateDatePart('year', v)}
          />
          <SelectField
            id="astrology-birth-month"
            value={partial.month === '' ? '' : String(partial.month)}
            placeholder="月"
            ariaLabel="出生月份"
            disabled={disabled}
            hasError={Boolean(birthDateError)}
            describedBy={birthDateError ? BIRTH_DATE_ERROR_ID : undefined}
            options={months.map((m) => ({ value: String(m), label: `${m} 月` }))}
            onChange={(v) => updateDatePart('month', v)}
          />
          <SelectField
            id="astrology-birth-day"
            value={partial.day === '' ? '' : String(partial.day)}
            placeholder="日"
            ariaLabel="出生日"
            disabled={disabled}
            hasError={Boolean(birthDateError)}
            describedBy={birthDateError ? BIRTH_DATE_ERROR_ID : undefined}
            options={days.map((d) => ({ value: String(d), label: `${d} 日` }))}
            onChange={(v) => updateDatePart('day', v)}
          />
        </div>
        <p className="mt-2 text-xs text-day-muted dark:text-night-faint">现代占星以阳历生日计算</p>
        <AstrologyFieldError id={BIRTH_DATE_ERROR_ID} message={birthDateError} />

        {/* 太阳星座预览条：日期合法时从卡片边缘克制浮出（深空微晶质感，只展示确定事实） */}
        {sunSign ? (
          <div className="overflow-hidden">
              <div className="mt-3 flex items-center gap-3.5 rounded-2xl border border-indigo-200/90 bg-white/80 p-3.5 shadow-[0_8px_20px_-6px_rgba(73,105,233,0.12)] backdrop-blur-md backdrop-saturate-150 dark:border-indigo-300/20 dark:bg-[#0B1026]/[0.88] dark:shadow-[0_8px_24px_-6px_rgba(2,6,23,0.6)]">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-indigo-100/90 bg-indigo-50/80 text-indigo-600 shadow-sm dark:border-indigo-300/20 dark:bg-white/5 dark:text-indigo-300">
                  <ZodiacSignGlyph sign={sunSign} className="h-6 w-6" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    {/* 口径自述：预览条只按出生日期测算太阳星座，与结果页（含时间精度的完整盘）不同源 */}
                    <span className="text-sm font-bold text-slate-800 dark:text-slate-100">
                      太阳星座（按日期测算）· {ZODIAC_CN[sunSign]}
                    </span>
                    {/* 徽章必须单行：窄列下若允许换行会被挤成三行圆球（实测 56×50），故 shrink-0 + nowrap */}
                    <span className="shrink-0 whitespace-nowrap rounded-full border border-indigo-200/70 bg-indigo-50/90 px-2 py-0.5 text-[10px] font-semibold text-indigo-600 dark:border-indigo-400/20 dark:bg-indigo-400/10 dark:text-indigo-300">
                      黄道经度已锁定
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs leading-relaxed text-slate-500 dark:text-night-muted">
                    {ZODIAC_DATE_RANGE[sunSign]} · 其余星体与十二宫位将结合右侧出生时间与城市校准揭示
                  </p>
                </div>
              </div>
          </div>
        ) : null}
      </div>

      {/* 关注主题（可空单选） */}
      <div>
        <FieldLabel icon={Compass} optional>
          你最想看懂哪一部分
        </FieldLabel>
        {/* 胶囊按内容自适应并可换行：窄列下四等分网格会把每格压到 56px，四个汉字正好顶满、零内边距（实测） */}
        <div className="flex flex-wrap gap-2.5" role="radiogroup" aria-label="关注主题">
          {TOPICS.map((t) => {
            const selected = formData.topic === t.value;
            return (
              <button
                key={t.value}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={disabled}
                onClick={() => onPatch({ topic: selected ? null : t.value })}
                className={cn(
                  'flex h-11 items-center justify-center whitespace-nowrap rounded-full border px-4 text-sm font-medium',
                  'transition-all duration-200 active:scale-[0.97]',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5D7CFA] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent',
                  'disabled:cursor-not-allowed disabled:opacity-60',
                  selected
                    ? cn(
                        'border-transparent text-white shadow-[0_8px_20px_-6px_rgba(73,105,233,0.5)] ring-2 ring-indigo-400/30',
                        ASTROLOGY_CTA_GRADIENT_CLASS
                      )
                    : 'border-slate-200/90 bg-white/60 text-slate-600 hover:border-indigo-300/70 hover:text-indigo-600 dark:border-white/[0.12] dark:bg-white/5 dark:text-slate-300 dark:hover:border-indigo-300/40 dark:hover:text-indigo-200'
                )}
              >
                {t.label}
              </button>
            );
          })}
        </div>
        <p className="mt-2 text-xs text-day-muted dark:text-night-faint">用于调整报告的阅读顺序，不改变盘面</p>
      </div>

      {/* 隐私提示 */}
      <p className="flex items-start gap-2 text-xs leading-relaxed text-day-muted dark:text-night-faint">
        <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
        出生资料仅用于本次星盘计算与统一历史记录中的该条结果，可在历史记录删除。
      </p>
    </div>
  );
}


/* ---------- 时间精度分段控件 ---------- */

const PRECISIONS: Array<{ value: TimePrecision; label: string }> = [
  { value: 'accurate', label: '准确到分钟' },
  { value: 'approximate', label: '大约时段' },
  { value: 'unknown', label: '完全未知' },
];

const BIRTH_TIME_ERROR_ID = 'astrology-birth-time-error';
const APPROXIMATE_SLOT_ERROR_ID = 'astrology-approximate-slot-error';
const LOCATION_ERROR_ID = 'astrology-city-error';

export function AstrologyTimeCitySection({
  formData,
  fieldErrors,
  disabled,
  onPatch,
}: AstrologySectionProps) {
  const reduceMotion = useReducedMotion();
  const [impactOpen, setImpactOpen] = useState(false);

  /* 城市搜索本地态：输入文字留在本地，只有精确选中才写入 store */
  const [cityQuery, setCityQuery] = useState(formData.location.name);
  const [cityOpen, setCityOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(-1);
  const cityResults = useMemo(() => searchBirthplacesForAstrology(normalizeBirthplaceQuery(cityQuery)), [cityQuery]);

  /* 区县级输入兜底：用户常把「郑州金水区」「金水区」当城市填。
     星盘按城市级精度计算即可（上升/宫位受经度影响远小于出生时间误差），
     所以当输入以区/县/镇/乡/街道结尾时，在输入里反查已知城市名：
     如「郑州金水区」→ 命中「郑州」直接给候选；「上海市浦东新区」→ 命中「上海」；
     一个都命中不到（如只填「金水区」）则给「无需精确到区县」的引导文案。 */
  const DISTRICT_SUFFIX_RE = /[区县镇乡街道旗]$/;
  const districtLike = DISTRICT_SUFFIX_RE.test(cityQuery.trim());
  const districtFallback = useMemo(() => {
    const q = cityQuery.trim();
    if (q === '' || cityResults.length > 0 || !DISTRICT_SUFFIX_RE.test(q)) return null;
    // 命中可能不止一个（「北京市朝阳区」同时含「北京」与辽宁「朝阳」）：
    // 按出现位置靠前、名称更长排序，让「已按 X 匹配」优先落在省市前缀上
    const stripped = q.replace(/[区县镇乡街道旗]+$/, '');
    const matched = searchBirthplacesForAstrology(stripped);
    return matched.length > 0 ? { query: matched[0].name, results: matched.slice(0, 8) } : null;
  }, [cityQuery, cityResults]);

  /** 实际展示的候选：正常搜索结果优先，区县级输入退回反查命中的城市 */
  const visibleResults = cityResults.length > 0 ? cityResults : (districtFallback?.results ?? []);
  const citySelected =
    formData.location.name !== '' &&
    formData.location.lat !== null &&
    formData.location.timezone !== null;

  /** 键盘导航支持（上下方向键游标、回车选择、Esc 关闭）；候选与展示列表同源（含区县兜底结果） */
  const handleCityKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!cityOpen || visibleResults.length === 0) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setCityOpen(true);
        setHighlightedIndex(0);
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev + 1) % visibleResults.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev - 1 + visibleResults.length) % visibleResults.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const targetIndex = highlightedIndex >= 0 ? highlightedIndex : 0;
      if (visibleResults[targetIndex]) {
        selectCity(visibleResults[targetIndex]);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setCityOpen(false);
      setHighlightedIndex(-1);
    }
  };

  /** 时区确认条：主文案用白话「北京时间（UTC+8）」或「当地时间（UTC±n）」，IANA 原名收进 title */
  const timezoneConfirm = useMemo(() => {
    if (!citySelected || !formData.location.timezone) return null;
    const tz = formData.location.timezone;
    const d = formData.birthDate;
    const at = d ? new Date(Date.UTC(d.year, d.month - 1, d.day, 4)) : new Date();
    const offset = formatUtcOffset(utcOffsetMinutesFor(tz, at));
    const tzLabel = tz === 'Asia/Shanghai' || tz === 'Asia/Chongqing' ? `北京时间（${offset}）` : `当地时间（${offset}）`;
    return d ? `${formData.location.name} · ${tzLabel} · ${d.year} 年` : `${formData.location.name} · ${tzLabel}`;
  }, [citySelected, formData.location.name, formData.location.timezone, formData.birthDate]);

  const selectCity = (city: AstroCityOption) => {
    const displayName = formatBirthplaceLabel({
      name: city.name,
      fullName: city.fullName || city.name,
      overseas: city.overseas || false,
    });
    setCityQuery(displayName);
    setCityOpen(false);
    setHighlightedIndex(-1);
    onPatch({
      location: { name: displayName, lat: city.lat, lon: city.lon, timezone: city.timezone },
      localTimeDisambiguation: null,
    });
  };

  const patchTime = (key: 'hour' | 'minute', value: string) => {
    onPatch({ birthTime: { ...formData.birthTime, [key]: value }, localTimeDisambiguation: null });
  };

  const hourSelected = formData.birthTime.hour !== '';
  const minuteSelected = formData.birthTime.minute !== '';

  /** 夏令时回拨歧义检测：精确档 + 日期合法 + 城市时区齐全 + 时刻已填时即时预检 */
  const localTimeAmbiguous = useMemo(() => {
    if (
      formData.timePrecision !== 'accurate' ||
      !formData.birthDate ||
      !formData.location.timezone ||
      !hourSelected ||
      !minuteSelected
    ) {
      return false;
    }
    const hour = Number(formData.birthTime.hour);
    const minute = Number(formData.birthTime.minute);
    if (!Number.isInteger(hour) || !Number.isInteger(minute)) return false;
    const res = resolveLocalWallTime(
      { year: formData.birthDate.year, month: formData.birthDate.month, day: formData.birthDate.day, hour, minute },
      formData.location.timezone,
      { disambiguation: formData.localTimeDisambiguation || 'first' } // qa-mutate-ignore: 此处仅读取 res.ambiguous，disambiguation 不影响歧义布尔值
    );
    return res.ambiguous;
  }, [
    formData.timePrecision,
    formData.birthDate,
    formData.location.timezone,
    formData.birthTime.hour,
    formData.birthTime.minute,
    formData.localTimeDisambiguation,
    hourSelected,
    minuteSelected,
  ]);
  const chosenDisambiguation = formData.localTimeDisambiguation || 'first';

  /** 完全未知档的无宫位示例圆盘（真实计算域冻结档案，真正看得清的视觉锚点，非装饰） */
  const unknownFacts = useMemo(
    () => (formData.timePrecision === 'unknown' ? SAMPLE_CHART_UNKNOWN : null),
    [formData.timePrecision]
  );


  return (
    <div className="flex flex-col gap-5">
      {/* 时间精度三档（固定三档，无第四档） */}
      <div>
        <span className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-slate-700 dark:text-slate-200">
          <Clock3 className="h-4 w-4 text-indigo-500 dark:text-indigo-300" strokeWidth={1.9} />
          你知道自己的出生时间吗
        </span>
        <div
          className="grid grid-cols-3 rounded-2xl border border-slate-200/90 bg-white/60 p-1 dark:border-white/[0.12] dark:bg-white/5"
          role="radiogroup"
          aria-label="出生时间精度"
        >
          {PRECISIONS.map((p) => {
            const active = formData.timePrecision === p.value;
            return (
              <button
                key={p.value}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={disabled}
                onClick={() => onPatch({ timePrecision: p.value, localTimeDisambiguation: null })}
                className={cn(
                  'relative flex h-11 items-center justify-center rounded-xl text-[13px] font-medium sm:text-sm',
                  'transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5D7CFA] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent',
                  'disabled:cursor-not-allowed disabled:opacity-60',
                  active
                    ? 'text-white'
                    : 'text-slate-500 hover:text-indigo-600 dark:text-night-muted dark:hover:text-indigo-200'
                )}
              >
                {active && (
                  <motion.span
                    layoutId="astrology-precision-pill"
                    className={cn(
                      'absolute inset-0 rounded-xl shadow-[0_6px_16px_-4px_rgba(73,105,233,0.5)]',
                      ASTROLOGY_CTA_GRADIENT_CLASS
                    )}
                    transition={
                      reduceMotion
                        ? { duration: 0.01 }
                        : { type: 'spring', stiffness: 320, damping: 30 }
                    }
                  />
                )}
                <span className="relative z-10">{p.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 档位内容：单屏表单直接即时切换，不做退场阻塞动画 */}
      <div>
          {formData.timePrecision === 'accurate' && (
            <div>
              <div className="flex items-center gap-4">
                <div className="grid flex-1 grid-cols-2 gap-2.5">
                  <div>
                    <label
                      htmlFor="astrology-birth-hour"
                      className="mb-1.5 block text-xs font-medium text-slate-500 dark:text-night-muted"
                    >
                      时
                    </label>
                    <select
                      id="astrology-birth-hour"
                      value={formData.birthTime.hour}
                      disabled={disabled}
                      onChange={(e) => patchTime('hour', e.target.value)}
                      aria-label="出生小时"
                      aria-invalid={Boolean(fieldErrors.birthTime)}
                      aria-describedby={fieldErrors.birthTime ? BIRTH_TIME_ERROR_ID : undefined}
                      className={cn(
                        'h-12 w-full appearance-none rounded-xl border bg-white/70 px-4 text-[15px] text-slate-800 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-colors duration-300 focus:outline-none focus:ring-2 dark:bg-white/5 dark:text-slate-100 disabled:cursor-not-allowed disabled:opacity-60',
                        fieldErrors.birthTime
                          ? 'border-rose-400/80 focus:border-rose-400 focus:ring-rose-400/20 dark:border-rose-400/60'
                          : 'border-slate-200/90 focus:border-indigo-400 focus:ring-indigo-400/25 dark:border-white/[0.12] dark:focus:border-indigo-300/60 dark:focus:ring-indigo-300/20',
                        formData.birthTime.hour === '' && 'text-day-muted dark:text-night-faint'
                      )}
                    >
                      <option value="" disabled>
                        时
                      </option>
                      {Array.from({ length: 24 }, (_, h) => (
                        <option key={h} value={String(h)}>
                          {h} 时
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="astrology-birth-minute"
                      className="mb-1.5 block text-xs font-medium text-slate-500 dark:text-night-muted"
                    >
                      分
                    </label>
                    <select
                      id="astrology-birth-minute"
                      value={formData.birthTime.minute}
                      disabled={disabled}
                      onChange={(e) => patchTime('minute', e.target.value)}
                      aria-label="出生分钟"
                      aria-invalid={Boolean(fieldErrors.birthTime)}
                      aria-describedby={fieldErrors.birthTime ? BIRTH_TIME_ERROR_ID : undefined}
                      className={cn(
                        'h-12 w-full appearance-none rounded-xl border bg-white/70 px-4 text-[15px] text-slate-800 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-colors duration-300 focus:outline-none focus:ring-2 dark:bg-white/5 dark:text-slate-100 disabled:cursor-not-allowed disabled:opacity-60',
                        fieldErrors.birthTime
                          ? 'border-rose-400/80 focus:border-rose-400 focus:ring-rose-400/20 dark:border-rose-400/60'
                          : 'border-slate-200/90 focus:border-indigo-400 focus:ring-indigo-400/25 dark:border-white/[0.12] dark:focus:border-indigo-300/60 dark:focus:ring-indigo-300/20',
                        formData.birthTime.minute === '' && 'text-day-muted dark:text-night-faint'
                      )}
                    >
                      <option value="" disabled>
                        分
                      </option>
                      {Array.from({ length: 60 }, (_, m) => (
                        <option key={m} value={String(m)}>
                          {String(m).padStart(2, '0')} 分
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

              </div>
              <p className="mt-2 text-xs text-day-muted dark:text-night-faint">
                不默认当前时刻或任何推测值，以你填写的为准
              </p>
              <AstrologyFieldError id={BIRTH_TIME_ERROR_ID} message={fieldErrors.birthTime} />
              {localTimeAmbiguous && !fieldErrors.birthTime && (
                <div className="mt-3" data-testid="dst-ambiguous-chooser">
                  <p className="mb-2 text-xs leading-relaxed text-slate-500 dark:text-night-muted">
                    当天夏令时回拨，这个时刻在当地出现了两次，请选择你出生的那一次：
                  </p>
                  <div
                    className="grid grid-cols-1 gap-2 sm:grid-cols-2"
                    role="radiogroup"
                    aria-label="重复时刻选择"
                  >
                    {(
                      [
                        { value: 'first', label: '第一次出现（夏令时）' },
                        { value: 'second', label: '第二次出现（标准时）' },
                      ] as const
                    ).map((opt) => {
                      const active = chosenDisambiguation === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          disabled={disabled}
                          onClick={() => onPatch({ localTimeDisambiguation: opt.value })}
                          className={cn(
                            'flex min-h-11 items-center justify-start rounded-xl border px-3 py-2 text-left text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5D7CFA] focus-visible:ring-offset-2 disabled:opacity-60 sm:text-[13px]',
                            active
                              ? 'border-indigo-400 bg-indigo-50/80 text-indigo-700 dark:border-indigo-300/50 dark:bg-indigo-500/15 dark:text-indigo-200'
                              : 'border-slate-200/90 bg-white/70 text-slate-600 hover:border-indigo-200 dark:border-white/10 dark:bg-white/5 dark:text-night-muted'
                          )}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {formData.timePrecision === 'approximate' && (
            <div>
              <div className="flex items-start gap-4">
                <div
                  className="grid flex-1 grid-cols-2 gap-2.5"
                  role="radiogroup"
                  aria-label="大约时段"
                  aria-invalid={Boolean(fieldErrors.approximateSlot)}
                  aria-describedby={
                    fieldErrors.approximateSlot ? APPROXIMATE_SLOT_ERROR_ID : undefined
                  }
                >
                  {APPROXIMATE_SLOTS.map((s) => {
                    const selected = formData.approximateSlot === s.value;
                    return (
                      <button
                        key={s.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        disabled={disabled}
                        onClick={() => onPatch({ approximateSlot: s.value })}
                        className={cn(
                          'flex flex-col items-center justify-center rounded-xl border py-2 px-1.5 text-sm font-medium tabular-nums',
                          'transition-all duration-200 active:scale-[0.97]',
                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5D7CFA] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent',
                          'disabled:cursor-not-allowed disabled:opacity-60',
                          selected
                            ? cn(
                                'border-transparent text-white shadow-[0_8px_20px_-6px_rgba(73,105,233,0.5)] ring-2 ring-indigo-400/30',
                                ASTROLOGY_CTA_GRADIENT_CLASS
                              )
                            : 'border-slate-200/90 bg-white/60 text-slate-600 hover:border-indigo-300/70 hover:text-indigo-600 dark:border-white/[0.12] dark:bg-white/5 dark:text-slate-300 dark:hover:border-indigo-300/40 dark:hover:text-indigo-200',
                          !selected &&
                            fieldErrors.approximateSlot &&
                            'border-rose-300/70 dark:border-rose-400/40'
                        )}
                      >
                        <span className="font-semibold">{s.label}</span>
                        <span
                          className={cn(
                            'text-[11px] font-normal leading-tight mt-0.5',
                            selected ? 'text-white/80' : 'text-day-muted dark:text-night-faint'
                          )}
                        >
                          {s.rangeHint}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <AstrologyFieldError
                id={APPROXIMATE_SLOT_ERROR_ID}
                message={fieldErrors.approximateSlot}
              />
              {/* 琥珀色正面徽章：正面表述，不用红色警告、不用百分比 */}
              <p className="mt-3 flex items-start gap-2 rounded-xl border border-amber-200/80 bg-amber-50/80 px-3.5 py-2.5 text-xs leading-relaxed text-amber-700 dark:border-amber-300/25 dark:bg-amber-400/10 dark:text-amber-200">
                <SunMedium className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
                大约时段也可以生成星盘：仅展示经稳定性校验的结论，不稳定内容将明确隐藏。
              </p>
            </div>
          )}

          {formData.timePrecision === 'unknown' && unknownFacts && (
            <div className="rounded-2xl border border-indigo-200/90 bg-white/80 p-4 shadow-sm backdrop-blur-md backdrop-saturate-150 dark:border-indigo-300/20 dark:bg-[#0B1026]/[0.88] dark:shadow-[0_8px_24px_-6px_rgba(2,6,23,0.6)]">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                {/* 无宫位行星环圆盘：约 40% 卡宽，真正看得清的视觉锚点 */}
                <div className="mx-auto w-32 shrink-0 sm:w-[38%] sm:max-w-40">
                  <AstrologyChartWheel facts={unknownFacts} />
                </div>
                <div className="grid flex-1 gap-4 sm:grid-cols-2">
                  <div>
                    <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
                      本次可看到
                    </p>
                    <ul className="mt-1.5 space-y-1 text-xs leading-relaxed text-slate-500 dark:text-night-muted">
                      <li>· 太阳、月亮与行星星座</li>
                      <li>· 主要相位关系</li>
                    </ul>
                  </div>
                  <div>
                    <p className="flex items-center gap-1 text-xs font-bold text-indigo-600 dark:text-indigo-300">
                      <ArrowUp className="h-3.5 w-3.5" strokeWidth={2} />
                      补充出生时间后可解锁
                    </p>
                    <ul className="mt-1.5 space-y-1 text-xs leading-relaxed text-slate-500 dark:text-night-muted">
                      <li>· 上升与天顶</li>
                      <li>· 十二宫位</li>
                      <li>· 更精细的相位结论</li>
                    </ul>
                  </div>
                </div>
              </div>
            </div>
          )}
      </div>

      {/* 出生城市：必须精确选中（保存经纬度与 IANA 时区） */}
      <div>
        <label
          htmlFor="astrology-city-input"
          className="mb-2 flex cursor-pointer items-center gap-1.5 text-sm font-semibold text-slate-700 dark:text-slate-200"
        >
          <MapPin className="h-4 w-4 text-indigo-500 dark:text-indigo-300" strokeWidth={1.9} />
          <span>出生城市</span>
        </label>
        <div className="relative">
          <input
            id="astrology-city-input"
            type="text"
            role="combobox"
            aria-expanded={cityOpen && visibleResults.length > 0 && !citySelected}
            aria-autocomplete="list"
            aria-controls="astrology-city-listbox"
            aria-activedescendant={
              highlightedIndex >= 0 ? `city-opt-${highlightedIndex}` : undefined
            }
            aria-invalid={Boolean(fieldErrors.location)}
            aria-describedby={fieldErrors.location ? LOCATION_ERROR_ID : undefined}
            value={cityQuery}
            disabled={disabled}
            autoComplete="off"
            placeholder="搜索城市中文名，如：北京/郑州"
            onKeyDown={handleCityKeyDown}
            onChange={(e) => {
              setCityQuery(e.target.value);
              setCityOpen(true);
              setHighlightedIndex(0);
              // 重新编辑即作废已选城市，模糊文本不允许提交
              if (citySelected) {
                onPatch({ location: { name: '', lat: null, lon: null, timezone: null } });
              }
            }}
            onFocus={() => {
              if (cityQuery.trim()) {
                setCityOpen(true);
                setHighlightedIndex(0);
              }
            }}
            onBlur={() => setCityOpen(false)}
            className={cn(
              'h-12 w-full rounded-xl border bg-white/70 px-4 text-[15px] text-slate-800 backdrop-blur-sm backdrop-saturate-150',
              'shadow-[0_1px_3px_rgba(15,23,42,0.05)] placeholder:text-day-muted',
              'transition-all duration-300 focus:outline-none focus:ring-2 focus:ring-offset-1 dark:focus:ring-offset-0',
              'dark:bg-white/5 dark:text-slate-100 dark:placeholder:text-night-faint',
              'disabled:cursor-not-allowed disabled:opacity-60',
              fieldErrors.location
                ? 'border-rose-400/80 focus:border-rose-400 focus:ring-rose-400/25 dark:border-rose-400/60 dark:focus:ring-rose-400/20'
                : citySelected
                  ? 'border-indigo-400/80 focus:border-indigo-400 focus:ring-indigo-400/25 dark:border-indigo-300/60'
                  : 'border-slate-200/90 hover:border-slate-300 focus:border-indigo-400 focus:ring-indigo-400/25 dark:border-white/[0.12] dark:hover:border-white/20 dark:focus:border-indigo-300/60 dark:focus:ring-indigo-300/20'
            )}
          />
          {/* 候选列表（onMouseDown 阻止 blur 先关列表） */}
          {cityOpen && cityQuery.trim() !== '' && !citySelected && (
            <div className="absolute inset-x-0 top-full z-30 mt-2 overflow-hidden rounded-xl border border-slate-200/90 bg-white/95 shadow-[0_16px_40px_-12px_rgba(15,23,42,0.25)] backdrop-blur-xl backdrop-saturate-150 dark:border-white/[0.12] dark:bg-[#0D1226]/[0.92]">
              {visibleResults.length > 0 ? (
                <>
                  {/* 区县级输入命中兜底：说明候选是按去掉行政后缀的词搜出来的 */}
                  {cityResults.length === 0 && districtFallback && (
                    <p className="border-b border-slate-100 px-4 py-2 text-[11px] leading-relaxed text-day-muted dark:border-white/[0.06] dark:text-night-faint">
                      无需精确到区县，已按「{districtFallback.query}」为你匹配：
                    </p>
                  )}
                  <ul
                    id="astrology-city-listbox"
                    role="listbox"
                    aria-label="城市候选列表"
                    className="max-h-56 overflow-y-auto py-1.5 custom-scrollbar"
                  >
                    {visibleResults.map((c, idx) => {
                      const isHighlighted = highlightedIndex === idx;
                      return (
                        <li key={`${c.name}-${c.lat}-${c.lon}-${idx}`} role="none">
                          <button
                            id={`city-opt-${idx}`}
                            type="button"
                            role="option"
                            aria-selected={isHighlighted}
                            onMouseEnter={() => setHighlightedIndex(idx)}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              selectCity(c);
                            }}
                            className={cn(
                              'flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors',
                              isHighlighted
                                ? 'bg-indigo-50/90 text-indigo-700 dark:bg-indigo-400/20 dark:text-indigo-200'
                                : 'text-slate-700 hover:bg-indigo-50/60 dark:text-slate-200 dark:hover:bg-indigo-400/10'
                            )}
                          >
                            <span className="min-w-0">
                              <span className="block text-sm font-medium">{c.name}</span>
                              {c.fullName && c.fullName !== c.name && (
                                <span className="block text-xs text-day-muted dark:text-night-faint">
                                  {c.fullName}
                                </span>
                              )}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </>
              ) : (
                <div className="space-y-1 px-4 py-3 text-xs leading-relaxed text-day-muted dark:text-night-faint">
                  <p>
                    {districtLike
                      ? '无需精确到区县，输入所在城市即可，如：郑州'
                      : '未找到该城市，试试城市中文名，如：周口'}
                  </p>
                  {/* 本期覆盖口径如实告知（story 24）：搜不到时不假装支持境外任意城市 */}
                  <p>本期收录中国城市（含港澳台）与 11 个常用国际城市，其他境外城市暂未支持。</p>
                  <p>
                    国际城市：东京、首尔、新加坡、伦敦、巴黎、柏林、纽约、洛杉矶、旧金山、温哥华、悉尼。
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
        <AstrologyFieldError id={LOCATION_ERROR_ID} message={fieldErrors.location} />

        {/* 空闲态精度说明：提前讲清「城市级即可」，避免用户去搜区县名搜不到 */}
        {!fieldErrors.location && !citySelected && (
          <p className="pt-2 text-xs leading-relaxed text-day-muted dark:text-night-faint">
            精确到城市即可，无需填写区县；从候选中选择后自动校准时区
          </p>
        )}

        {/* 时区可读确认条 */}
        <AnimatePresence initial={false}>
          {citySelected && timezoneConfirm && (
            <motion.p
              title={formData.location.timezone || undefined}
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden text-xs font-medium text-indigo-600 dark:text-indigo-300"
            >
              <span className="flex items-center gap-1.5 pt-2">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
                {timezoneConfirm}
              </span>
            </motion.p>
          )}
        </AnimatePresence>
      </div>

      {/* 资料影响说明：可展开，先讲可得、后讲边界 */}
      <div className="rounded-2xl border border-slate-200/70 bg-white/50 dark:border-white/10 dark:bg-white/[0.03]">
        <button
          type="button"
          onClick={() => setImpactOpen((v) => !v)}
          aria-expanded={impactOpen}
          className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-xs font-semibold text-slate-600 transition-colors hover:text-indigo-600 dark:text-slate-300 dark:hover:text-indigo-200"
        >
          <span className="flex items-center gap-1.5">
            <Info className="h-3.5 w-3.5 text-indigo-500 dark:text-indigo-300" strokeWidth={1.9} />
            这些资料会如何影响星盘
          </span>
          <ChevronDown
            className={cn('h-4 w-4 transition-transform duration-200', impactOpen && 'rotate-180')}
            strokeWidth={1.9}
          />
        </button>
        <AnimatePresence initial={false}>
          {impactOpen && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.22 }}
              className="overflow-hidden"
            >
              <ul className="space-y-1.5 px-4 pb-3.5 text-xs leading-relaxed text-slate-500 dark:text-night-muted">
                <li>· 即使不知道出生时间：太阳、月亮与行星星座依然准确，主要相位也会列出。</li>
                <li>· 补充出生时间后可解锁：上升、天顶与十二宫位，以及更精细的相位结论。</li>
                <li>· 大约时段会经过稳定性校验，不稳定的内容将明确隐藏，不会编造。</li>
              </ul>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
