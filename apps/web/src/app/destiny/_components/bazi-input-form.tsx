'use client';

import { useEffect, useMemo, useRef, useState, useCallback, useId } from 'react';
import { motion } from 'framer-motion';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { DstSwitch } from '@/components/destiny/dst-switch';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { formatBirthplaceLabel, normalizeBirthplaceQuery, splitBirthplaceLabel } from '@/lib/birthplace-label';
import { Calendar, Check, ChevronsUpDown, Clock, MapPin, User, Users } from 'lucide-react';
import { searchBirthplaces, getPopularBirthplaces, getLunarLeapMonth, lunarToSolarDate } from '@repo/shared';
import type { BaziFormData } from './bazi-types';

type BaziInputFormProps = {
  value: BaziFormData;
  submitting: boolean;
  error: string | null;
  fieldErrors: Partial<Record<keyof BaziFormData, string>>;
  onChange: <K extends keyof BaziFormData>(key: K, next: BaziFormData[K]) => void;
  onSubmit: () => void;
  onReset: () => void;
  /** 八字开启：出生地必须从列表选定（带经纬度），否则禁止提交；紫微复用时保持默认 false */
  requireExactLocation?: boolean;
  /** 是否显示「1/2」步骤徽章；默认 false（表单本身为单页，仅明确多步场景显式传 true 时展示） */
  showStepBadge?: boolean;
};

// 生成年份选项（最近 100 年）
const yearOptions = Array.from({ length: 100 }, (_, i) => new Date().getFullYear() - i);
const monthOptions = Array.from({ length: 12 }, (_, i) => i + 1);
const dayOptions = Array.from({ length: 31 }, (_, i) => i + 1);
const hourOptions = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const minuteOptions = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

const shellClass = cn(
  'relative rounded-[32px] border border-white/60 p-4 pb-28 sm:p-6 sm:pb-32 md:p-8 md:pb-32 lg:pb-8',
  'bg-gradient-to-b from-white/[0.72] via-white/[0.42] to-white/[0.16]',
  'shadow-[0_20px_40px_-15px_rgba(59,130,246,0.14),0_8px_20px_-10px_rgba(0,0,0,0.05)]',
  'backdrop-blur-xl backdrop-saturate-150 lg:backdrop-blur-2xl',
  'dark:border-white/10 dark:from-slate-900/[0.72] dark:via-slate-900/[0.38] dark:to-slate-900/[0.12]'
);

/** 内层分组：实色浅半透不加 blur，遵循玻璃不套玻璃（DESIGN §11.1） */
const panelClass = cn(
  'relative rounded-2xl border border-slate-200/50 px-4 py-4 sm:px-5',
  'bg-white/70 dark:border-white/10 dark:bg-slate-900/45'
);

const labelClass = 'text-xs font-semibold text-slate-500 dark:text-slate-400';

const inputClass = cn(
  'h-11 rounded-xl border-slate-200/50 bg-white/80 text-sm text-slate-700',
  'shadow-[0_1px_2px_0_rgba(0,0,0,0.03),0_1px_1px_0_rgba(0,0,0,0.02)]',
  'transition-[border-color,background-color,box-shadow] duration-200 ease-out',
  'focus-visible:border-blue-500/50 focus-visible:bg-white/95 focus-visible:ring-2 focus-visible:ring-blue-500/10',
  'dark:border-slate-800/50 dark:bg-slate-900/80 dark:text-slate-100 dark:placeholder:text-slate-400',
  'dark:focus-visible:border-blue-500/50 dark:focus-visible:bg-slate-950/90'
);

const segmentListClass = cn(
  'grid grid-cols-2 rounded-xl border border-slate-200/50 bg-white/40 p-1',
  'shadow-[0_1px_2px_0_rgba(0,0,0,0.03)] backdrop-blur-md backdrop-saturate-150',
  'dark:border-white/10 dark:bg-slate-900/40'
);

const popoverContentClass = cn(
  'border border-slate-200/50 bg-white/95 p-0 backdrop-blur-2xl backdrop-saturate-150',
  'shadow-[0_20px_40px_-15px_rgba(59,130,246,0.12),0_8px_20px_-10px_rgba(0,0,0,0.05)]',
  'dark:border-white/10 dark:bg-slate-900/95'
);

const selectContentClass = cn(
  'border border-slate-200/50 bg-white/95 backdrop-blur-2xl backdrop-saturate-150',
  'shadow-[0_20px_40px_-15px_rgba(59,130,246,0.12),0_8px_20px_-10px_rgba(0,0,0,0.05)]',
  'dark:border-white/10 dark:bg-slate-900/95'
);

const primaryBtnClass = cn(
  'relative min-h-11 overflow-hidden rounded-full px-6 text-sm font-semibold text-white',
  'bg-gradient-to-r from-blue-600 to-indigo-600',
  'shadow-[0_12px_20px_-8px_rgba(15,23,42,0.08),0_4px_10px_-2px_rgba(15,23,42,0.04)]',
  'transition-[background-color,border-color,box-shadow,transform] duration-200 ease-out',
  'hover:shadow-[0_12px_20px_-8px_rgba(59,130,246,0.25)]',
  'active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-950',
  // 禁用态：实底灰 + 深灰字（各自对比达标），不再整钮半透明成看不出字形的「幽灵按钮」
  'disabled:pointer-events-none disabled:bg-none disabled:bg-slate-200 disabled:text-slate-600 disabled:opacity-100 disabled:shadow-none dark:disabled:bg-slate-800 dark:disabled:text-slate-400'
);

const secondaryBtnClass = cn(
  'relative min-h-11 overflow-hidden rounded-full border border-slate-200/50 px-6 text-sm font-semibold',
  'bg-white/40 text-slate-700 backdrop-blur-xl backdrop-saturate-150',
  'shadow-[0_1px_2px_0_rgba(0,0,0,0.03),0_1px_1px_0_rgba(0,0,0,0.02)]',
  'transition-[background-color,border-color,box-shadow,transform] duration-200 ease-out',
  'hover:bg-white/60 hover:shadow-[0_0_15px_rgba(59,130,246,0.15)]',
  'active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2',
  'dark:border-slate-800/50 dark:bg-slate-900/40 dark:text-slate-200 dark:hover:bg-slate-800/60 dark:focus-visible:ring-offset-slate-950',
  'disabled:opacity-40 disabled:pointer-events-none'
);

const sectionTitleClass =
  'flex items-center gap-2 text-lg font-semibold text-slate-800 dark:text-slate-200';

const iconAccentClass = 'h-4 w-4 text-blue-500 dark:text-blue-400';

export function BaziInputForm({
  value,
  submitting,
  error,
  fieldErrors,
  onChange,
  onSubmit,
  onReset,
  requireExactLocation = false,
  showStepBadge = true,
}: BaziInputFormProps) {
  const instanceId = useId();
  const nameLength = value.name.trim().length;
  const locationLength = value.location.name.trim().length;

  // 城市搜索：Popover 开关 + 搜索结果
  const [cityPopoverOpen, setCityPopoverOpen] = useState(false);
  const [cityQuery, setCityQuery] = useState(value.location.name);
  const cityInputRef = useRef<HTMLInputElement>(null);
  // 记录打开闰月前的普通月份，供关闭开关时还原（BUG-01）；非闰月状态下随已选月份同步
  const prevMonthBeforeLeapRef = useRef<number>(value.birthDate.month);

  // 父组件重置表单后，同步清空城市搜索输入
  // Popover 打开时不覆盖（用户正在自由输入）
  useEffect(() => {
    if (!cityPopoverOpen && value.location.name !== cityQuery) {
      setCityQuery(value.location.name);
    }
    // 仅在外部 value 变化时同步
  }, [value.location.name]);

  const cityResults = useMemo(() => {
    const q = normalizeBirthplaceQuery(cityQuery);
    if (!q) {
      // 空输入显示热门城市
      return getPopularBirthplaces().slice(0, 8);
    }
    return searchBirthplaces(q, { limit: 20, scope: 'china' });
  }, [cityQuery]);

  const hasExactLocation = value.location.lat != null && value.location.lon != null;
  const cityQueryEdited = cityQuery.trim() !== value.location.name.trim();
  const mustSelectCity = requireExactLocation && (!hasExactLocation || cityQueryEdited);
  const canSubmit = nameLength > 0 && locationLength > 0 && !mustSelectCity;
  const locationHint = !hasExactLocation
    ? '请从城市列表中点选一个城市，以获取经纬度用于真太阳时校准'
    : cityQueryEdited
      ? '出生地已改动，请在城市列表中重新选定后再测算（用于经纬度校正）'
      : '';
  // 提交按钮禁用时说明缺什么（常驻文字，不依赖 hover）
  const submitHint = canSubmit
    ? ''
    : nameLength === 0
      ? locationLength === 0
        ? '请填写姓名和出生地点后再开始测算'
        : '请填写姓名后再开始测算'
      : mustSelectCity
        ? locationHint
        : '请填写出生地点后再开始测算';
  const nameId = `${instanceId}-name`;
  const yearLabelId = `${instanceId}-year-label`;
  const monthLabelId = `${instanceId}-month-label`;
  const dayLabelId = `${instanceId}-day-label`;
  const hourLabelId = `${instanceId}-hour-label`;
  const minuteLabelId = `${instanceId}-minute-label`;
  const cityLabelId = `${instanceId}-city-label`;
  const cityHintId = `${instanceId}-city-hint`;
  const submitHintId = `${instanceId}-submit-hint`;

  // 农历闰月检测
  const leapMonth = useMemo(() => {
    if (value.calendarType !== 'lunar') return 0;
    return getLunarLeapMonth(value.birthDate.year);
  }, [value.calendarType, value.birthDate.year]);

  useEffect(() => {
    if (!value.birthDate.isLeapMonth) {
      prevMonthBeforeLeapRef.current = value.birthDate.month;
    }
  }, [value.birthDate.isLeapMonth, value.birthDate.month]);

  // 切换年份或月份时，若目标年份/月份不是该闰月则清除闰月勾选
  const handleMonthChange = useCallback(
    (next: number) => {
      // 如果选中了闰月但该月不是当前年份的闰月，取消闰月
      const newLeap = leapMonth > 0 && next === leapMonth ? value.birthDate.isLeapMonth : false;
      onChange('birthDate', { ...value.birthDate, month: next, isLeapMonth: newLeap });
    },
    [leapMonth, onChange, value.birthDate]
  );

  const handleYearChange = useCallback(
    (next: number) => {
      const nextLeapMonth = value.calendarType === 'lunar' ? getLunarLeapMonth(next) : 0;
      const keepLeap =
        Boolean(value.birthDate.isLeapMonth) &&
        nextLeapMonth > 0 &&
        value.birthDate.month === nextLeapMonth;
      onChange('birthDate', {
        ...value.birthDate,
        year: next,
        isLeapMonth: keepLeap ? value.birthDate.isLeapMonth : false,
      });
    },
    [onChange, value.birthDate, value.calendarType]
  );

  // 夏令时开关必须按公历日期判定：农历（含闰月）先转公历，非法日期回退原值
  const dstSolarDate = useMemo(() => {
    const { year, month, day, isLeapMonth } = value.birthDate;
    if (value.calendarType !== 'lunar') return { year, month, day };
    try {
      return lunarToSolarDate({ year, month, day, isLeapMonth });
    } catch {
      return { year, month, day };
    }
  }, [value.birthDate, value.calendarType]);

  return (
    <div className={shellClass}>
      {/* 顶部边框高光 */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/60 to-transparent dark:via-white/20"
        aria-hidden
      />

      <div className="relative flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="font-heading text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 sm:text-xl">
            生辰信息输入
          </h2>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
            请准确填写出生信息，系统将为你生成完整命理解读
          </p>
        </div>
        {showStepBadge && (
          <span data-testid="bazi-local-badge" className="inline-flex shrink-0 items-center rounded-full border border-indigo-200/80 bg-indigo-50/80 px-3 py-1 text-xs font-semibold text-indigo-700 dark:border-indigo-400/25 dark:bg-indigo-950/40 dark:text-indigo-300">
            本地免费排盘
          </span>
        )}
      </div>

      <div className="relative mt-6 grid grid-cols-1 items-stretch gap-4 xl:grid-cols-2">
        {/* 基本信息 */}
        <section className={panelClass}>
          <h3 className={sectionTitleClass}>
            <User className={iconAccentClass} />
            基本信息
          </h3>
          <div className="mt-4 space-y-4">
            <div className="space-y-2">
              <Label htmlFor={nameId} className={labelClass}>
                姓名
              </Label>
              <Input
                id={nameId}
                value={value.name}
                onChange={(e) => onChange('name', e.target.value)}
                placeholder="请输入您的姓名"
                className={inputClass}
                disabled={submitting}
                aria-invalid={Boolean(fieldErrors.name)}
                aria-describedby={fieldErrors.name ? `${nameId}-error` : undefined}
              />
              {fieldErrors.name && <p id={`${nameId}-error`} className="text-xs text-rose-500">{fieldErrors.name}</p>}
            </div>

            <div className="space-y-2">
              <Label className={labelClass}>
                <Users className="mr-1 inline h-4 w-4 text-blue-500" />
                性别
              </Label>
              <div
                role="radiogroup"
                aria-label="选择性别"
                className={segmentListClass}
              >
                {[
                  { value: 'male', label: '乾（男）' },
                  { value: 'female', label: '坤（女）' },
                ].map((item) => {
                  const active = value.gender === item.value;
                  return (
                    <button
                      key={item.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      disabled={submitting}
                      onClick={() => onChange('gender', item.value as 'male' | 'female')}
                      className={cn(
                        'relative flex min-h-11 items-center justify-center rounded-lg text-sm font-semibold outline-none select-none transition-colors duration-200 active:scale-[0.97]',
                        active
                          ? 'text-blue-600 dark:text-blue-400'
                          : 'text-slate-600 hover:text-slate-800 dark:text-slate-300 dark:hover:text-slate-100'
                      )}
                    >
                      {active && (
                        <motion.div
                          layoutId={`baziGenderIndicator-${instanceId}`}
                          className="absolute inset-0 rounded-lg bg-white shadow-sm ring-1 ring-blue-500/20 dark:bg-slate-800"
                          transition={{ type: 'spring', stiffness: 500, damping: 35 }}
                        />
                      )}
                      <span className="relative z-10">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        {/* 出生日期 */}
        <section className={panelClass}>
          <h3 className={sectionTitleClass}>
            <Calendar className={iconAccentClass} />
            出生日期
          </h3>
          <div className="mt-4 space-y-4">
            <div className="space-y-2">
              <Label className={labelClass}>历法</Label>
              <div
                role="radiogroup"
                aria-label="选择历法"
                className={segmentListClass}
              >
                {[
                  { value: 'lunar', label: '农历' },
                  { value: 'solar', label: '阳历' },
                ].map((item) => {
                  const active = value.calendarType === item.value;
                  return (
                    <button
                      key={item.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      disabled={submitting}
                      onClick={() => onChange('calendarType', item.value as 'lunar' | 'solar')}
                      className={cn(
                        'relative flex min-h-11 items-center justify-center rounded-lg text-sm font-semibold outline-none select-none transition-colors duration-200 active:scale-[0.97]',
                        active
                          ? 'text-blue-600 dark:text-blue-400'
                          : 'text-slate-600 hover:text-slate-800 dark:text-slate-300 dark:hover:text-slate-100'
                      )}
                    >
                      {active && (
                        <motion.div
                          layoutId={`baziCalendarIndicator-${instanceId}`}
                          className="absolute inset-0 rounded-lg bg-white shadow-sm ring-1 ring-blue-500/20 dark:bg-slate-800"
                          transition={{ type: 'spring', stiffness: 500, damping: 35 }}
                        />
                      )}
                      <span className="relative z-10">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-2">
                <Label id={yearLabelId} className={labelClass}>年</Label>
                <Select
                  value={String(value.birthDate.year)}
                  onValueChange={(next) => handleYearChange(Number(next))}
                  disabled={submitting}
                >
                  <SelectTrigger className={cn(inputClass, 'px-2 text-[13px] sm:px-3 sm:text-sm')} aria-labelledby={yearLabelId}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className={selectContentClass}>
                    {yearOptions.map((year) => (
                      <SelectItem key={year} value={String(year)}>
                        {year}年
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label id={monthLabelId} className={labelClass}>月</Label>
                <Select
                  value={String(value.birthDate.month)}
                  onValueChange={(next) => handleMonthChange(Number(next))}
                  disabled={submitting}
                >
                  <SelectTrigger className={cn(inputClass, 'px-2 text-[13px] sm:px-3 sm:text-sm')} aria-labelledby={monthLabelId}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className={selectContentClass}>
                    {monthOptions.map((month) => (
                      <SelectItem key={month} value={String(month)}>
                        {month}月
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label id={dayLabelId} className={labelClass}>日</Label>
                <Select
                  value={String(value.birthDate.day)}
                  onValueChange={(next) =>
                    onChange('birthDate', { ...value.birthDate, day: Number(next) })
                  }
                  disabled={submitting}
                >
                  <SelectTrigger className={cn(inputClass, 'px-2 text-[13px] sm:px-3 sm:text-sm')} aria-labelledby={dayLabelId}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className={selectContentClass}>
                    {dayOptions.map((day) => (
                      <SelectItem key={day} value={String(day)}>
                        {day}日
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {value.calendarType === 'lunar' && leapMonth > 0 && (
              <div className="flex items-center gap-3 pt-1">
                <Switch
                  id={`${instanceId}-leap-month`}
                  checked={value.birthDate.isLeapMonth ?? false}
                  onCheckedChange={(checked) => {
                    if (checked) {
                      // 若当前已处于闰月直接重复开启，不覆盖原备份
                      if (!value.birthDate.isLeapMonth) {
                        prevMonthBeforeLeapRef.current = value.birthDate.month;
                      }
                      onChange('birthDate', {
                        ...value.birthDate,
                        month: leapMonth,
                        isLeapMonth: true,
                      });
                    } else {
                      const restoreMonth = value.birthDate.isLeapMonth
                        ? prevMonthBeforeLeapRef.current
                        : value.birthDate.month;
                      onChange('birthDate', {
                        ...value.birthDate,
                        month: restoreMonth,
                        isLeapMonth: false,
                      });
                    }
                  }}
                  disabled={submitting}
                />
                <Label
                  htmlFor={`${instanceId}-leap-month`}
                  className="cursor-pointer select-none text-sm font-medium text-slate-600 dark:text-slate-300"
                >
                  闰{['正', '二', '三', '四', '五', '六', '七', '八', '九', '十', '冬', '腊'][leapMonth - 1]}月
                </Label>
                <Popover>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      aria-label="闰月勾选说明"
                      className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-xs font-bold text-slate-500 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/30 dark:text-slate-300 dark:hover:bg-white/10"
                    >
                      <span className="flex h-5 w-5 items-center justify-center rounded-full border border-slate-300 text-[11px] leading-none" aria-hidden>?</span>
                    </button>
                  </PopoverTrigger>
                  <PopoverContent side="top" align="start" className="w-64 text-xs leading-relaxed">
                    仅农历含闰月的年份需要勾选（如该年有闰四月才勾选闰四月）；普通月份请保持关闭，避免把月份拨到下一月。
                  </PopoverContent>
                </Popover>
              </div>
            )}
          </div>
        </section>

        {/* 出生时间 */}
        <section className={panelClass}>
          <h3 className={sectionTitleClass}>
            <Clock className={iconAccentClass} />
            出生时间
          </h3>
          <div className="mt-4 space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label id={hourLabelId} className={labelClass}>时</Label>
                <Select
                  value={value.birthTime.hour}
                  onValueChange={(next) =>
                    onChange('birthTime', { ...value.birthTime, hour: next })
                  }
                  disabled={submitting}
                >
                  <SelectTrigger className={inputClass} aria-labelledby={hourLabelId}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className={selectContentClass}>
                    {hourOptions.map((hour) => (
                      <SelectItem key={hour} value={hour}>
                        {hour}时
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label id={minuteLabelId} className={labelClass}>分</Label>
                <Select
                  value={value.birthTime.minute}
                  onValueChange={(next) =>
                    onChange('birthTime', { ...value.birthTime, minute: next })
                  }
                  disabled={submitting}
                >
                  <SelectTrigger className={inputClass} aria-labelledby={minuteLabelId}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className={selectContentClass}>
                    {minuteOptions.map((minute) => (
                      <SelectItem key={minute} value={minute}>
                        {minute}分
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              出生时间用于精准排盘，请尽量准确填写；若只知大致时辰，解读仅供参考
            </p>
            <DstSwitch
              year={dstSolarDate.year}
              month={dstSolarDate.month}
              day={dstSolarDate.day}
              hour={value.birthTime.hour}
              minute={value.birthTime.minute}
              timezone={value.location.timezone}
              isStandardTime={value.birthTime.isStandardTime}
              disabled={submitting}
              onChange={(isStandardTime) =>
                onChange('birthTime', { ...value.birthTime, isStandardTime })
              }
            />
          </div>
        </section>

        {/* 出生地点 */}
        <section className={panelClass}>
          <h3 className={sectionTitleClass}>
            <MapPin className={iconAccentClass} />
            出生地点
          </h3>
          <div className="mt-4 space-y-4">
            <div className="space-y-2">
              <Label id={cityLabelId} className={labelClass}>城市或地区</Label>
              <Popover open={cityPopoverOpen} onOpenChange={setCityPopoverOpen}>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    role="combobox"
                    aria-expanded={cityPopoverOpen}
                    aria-labelledby={cityLabelId}
                    aria-describedby={cityHintId}
                    aria-invalid={Boolean(fieldErrors.location) || mustSelectCity}
                    className={cn(
                      'h-11 w-full justify-between font-normal',
                      inputClass,
                      !value.location.name && 'text-slate-400 dark:text-slate-500'
                    )}
                    disabled={submitting}
                  >
                    {hasExactLocation ? value.location.name : value.location.name || '搜索城市'}
                    <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  className={cn(
                    popoverContentClass,
                    'flex max-h-[var(--radix-popover-content-available-height)] w-[min(var(--radix-popover-trigger-width),calc(100vw-2rem))] flex-col overflow-hidden'
                  )}
                  align="start"
                  side="bottom"
                  sideOffset={4}
                  collisionPadding={12}
                >
                  <div className="flex min-h-0 flex-1 flex-col p-2">
                    <Input
                      ref={cityInputRef}
                      value={cityQuery}
                      onChange={(e) => {
                        setCityQuery(e.target.value);
                        if (hasExactLocation) {
                          onChange('location', { name: e.target.value, lat: null, lon: null });
                        }
                      }}
                      placeholder="输入城市或地区名称..."
                      className={cn(inputClass, 'mb-2')}
                      autoFocus
                    />
                    <div className="min-h-0 flex-1 overflow-y-auto custom-scrollbar max-h-56">
                      {cityResults.length > 0 ? (
                        cityResults.map((city, idx) => {
                          const isSelected =
                            hasExactLocation &&
                            value.location.lat === city.lat &&
                            value.location.lon === city.lon;
                          return (
                            <button
                              key={`${city.fullName}-${city.lat}-${idx}`}
                              type="button"
                              className={cn(
                                'flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors duration-200',
                                isSelected
                                  ? 'bg-blue-500/10 font-medium text-blue-600 dark:text-blue-400'
                                  : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800/50'
                              )}
                              onClick={() => {
                                const label = formatBirthplaceLabel(city);
                                onChange('location', {
                                  name: label,
                                  lat: city.lat,
                                  lon: city.lon,
                                  timezone: city.timezone,
                                });
                                setCityQuery(label);
                                setCityPopoverOpen(false);
                              }}
                            >
                              {isSelected && <Check className="h-4 w-4 shrink-0 text-blue-500" />}
                              {(() => {
                                const parts = splitBirthplaceLabel(city);
                                return (
                                  <span className={cn('flex min-w-0 flex-1 items-baseline gap-3', !isSelected && 'ml-6')}>
                                    <span data-city-primary="true" className="truncate font-medium text-slate-800 dark:text-slate-100">{parts.primary}</span>
                                    {parts.secondary ? (
                                      <span data-city-secondary="true" className="ml-auto shrink-0 truncate text-xs text-day-muted dark:text-night-muted">{parts.secondary}</span>
                                    ) : null}
                                  </span>
                                );
                              })()}
                            </button>
                          );
                        })
                      ) : (
                        <p className="px-3 py-6 text-center text-sm text-slate-500 dark:text-slate-400">
                          未找到匹配城市，试试输入城市简称（如「北京」「上海」）
                        </p>
                      )}
                    </div>
                  </div>
                </PopoverContent>
              </Popover>
              {mustSelectCity ? (
                <p id={cityHintId} role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-300">
                  {locationHint}
                </p>
              ) : fieldErrors.location ? (
                <p id={cityHintId} className="text-xs text-rose-500">{fieldErrors.location}</p>
              ) : (
                <p id={cityHintId} className="text-xs text-slate-500 dark:text-slate-400">
                  {hasExactLocation
                    ? `坐标 ${value.location.lat?.toFixed(2)}, ${value.location.lon?.toFixed(2)}`
                    : '输入城市名称搜索，用于真太阳时校准'}
                </p>
              )}
            </div>
          </div>
        </section>
      </div>

      {error && (
        <div className="mt-6 rounded-2xl border border-rose-500/30 bg-rose-50/80 px-4 py-3 text-sm text-rose-700 shadow-[0_4px_12px_-2px_rgba(15,23,42,0.04),0_2px_6px_-1px_rgba(15,23,42,0.03)] dark:bg-rose-950/40 dark:text-rose-300">
          {error}
        </div>
      )}

      <div
        data-testid="bazi-action-bar"
        className="fixed inset-x-0 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-20 mx-4 flex items-center gap-2 rounded-2xl border border-white/60 bg-white/90 p-3 shadow-[0_-8px_32px_-8px_rgba(15,23,42,0.14)] backdrop-blur-xl lg:static lg:mx-0 lg:mt-6 lg:rounded-none lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none lg:backdrop-blur-none"
      >
        <Button
          type="button"
          className={cn(primaryBtnClass, 'flex-1 lg:flex-none')}
          onClick={onSubmit}
          disabled={submitting || !canSubmit}
          aria-describedby={!canSubmit ? submitHintId : undefined}
        >
          <span className="pointer-events-none absolute inset-x-0 top-0 h-px bg-white/20" aria-hidden />
          {submitting ? '测算中...' : '开始测算'}
        </Button>
        <Button
          type="button"
          variant="outline"
          className={cn(secondaryBtnClass, 'min-h-11 shrink-0')}
          onClick={onReset}
          disabled={submitting}
        >
          <span className="pointer-events-none absolute inset-x-0 top-0 h-px bg-white/20 dark:bg-white/10" aria-hidden />
          重置表单
        </Button>
      </div>

      <p id={submitHintId} className="mt-2 min-h-4 text-center text-xs text-slate-500 dark:text-slate-400">
        {submitHint}
      </p>

      <p className="mt-4 text-center text-xs text-slate-500 dark:text-slate-400">
        您的出生信息仅用于本地排盘与命理顾问追问，我们不会向第三方泄露
      </p>
    </div>
  );
}
