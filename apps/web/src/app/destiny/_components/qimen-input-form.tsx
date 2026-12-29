'use client';
import { previewQimenTime, searchBirthplaces, getPopularBirthplaces } from '@repo/shared';
import type { JuMethod } from '@repo/shared';
import { DstSwitch } from '@/components/destiny/dst-switch';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronsUpDown, Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { formatBirthplaceLabel, normalizeBirthplaceQuery, splitBirthplaceLabel } from '@/lib/birthplace-label';
import type {
  QimenFormData,
  QimenJuMethod,
  QimenOutputLength,
  QimenQuestionCategory,
} from './qimen-types';
import { toLocalDateTimeInputValue } from './qimen-mappers';

type QimenInputFormProps = {
  value: QimenFormData;
  submitting: boolean;
  error: string | null;
  fieldErrors: Partial<Record<keyof QimenFormData, string>>;
  onChange: <K extends keyof QimenFormData>(key: K, next: QimenFormData[K]) => void;
  onSubmit: () => void;
  onReset: () => void;
};

const categoryOptions: Array<{ value: QimenQuestionCategory; label: string }> = [
  { value: 'career', label: '事业发展' },
  { value: 'wealth', label: '财务与投资' },
  { value: 'love', label: '感情关系' },
  { value: 'health', label: '健康状态' },
  { value: 'decision', label: '重要决策' },
  { value: 'study', label: '学业进修' },
  { value: 'other', label: '其他问题' },
];

const juMethodOptions: Array<{ value: QimenJuMethod; label: string }> = [
  { value: 'chaibu', label: '拆补法（默认）' },
  { value: 'zhirun', label: '置闰法' },
  { value: 'maoshan', label: '茅山法' },
];

const outputLengthOptions: Array<{ value: QimenOutputLength; label: string }> = [
  { value: 'brief', label: '简版（2 个时间窗口）' },
  { value: 'detailed', label: '详版（4 个时间窗口）' },
];

/** 格式化时间 */
function formatTimeHM(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function formatDateTimePreview(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${formatTimeHM(date)}`;
}


const shellClass = cn(
  'relative rounded-[32px] border border-white/60 p-4 pb-28 sm:p-6 sm:pb-32 md:p-8 md:pb-32 lg:pb-8',
  'bg-gradient-to-b from-white/60 via-white/30 to-white/10',
  'shadow-[0_20px_40px_-15px_rgba(124,58,237,0.12),0_8px_20px_-10px_rgba(0,0,0,0.05)]',
  'max-lg:[backdrop-filter:none] backdrop-blur-xl backdrop-saturate-150 lg:backdrop-blur-2xl',
  'bg-white/[0.95] lg:from-white/60 lg:via-white/30 lg:to-white/10 lg:bg-transparent',
  'dark:border-white/10 dark:from-slate-900/60 dark:via-slate-900/30 dark:to-slate-900/10',
  'dark:bg-slate-900/[0.92] lg:dark:bg-transparent'
);

/** 内嵌 panel：去玻璃套娃，使用轻边框浅分区不叠 blur */
const panelClass = cn(
  'relative border-0 bg-transparent px-1 py-4 sm:px-2'
);

/** 高级排盘口径：单行折叠条，不与左卡强行等高 */
const advancedPanelClass = cn(
  'self-start rounded-2xl border border-slate-200/45 px-4 py-2',
  'bg-white/35 dark:border-white/10 dark:bg-slate-900/30'
);

const labelClass = 'text-xs font-semibold text-slate-500 dark:text-slate-400';

const inputClass = cn(
  'h-11 rounded-xl border-slate-200/50 bg-white/80 text-sm text-slate-700',
  'shadow-[0_1px_2px_0_rgba(0,0,0,0.03),0_1px_1px_0_rgba(0,0,0,0.02)]',
  'transition-all duration-200',
  'focus-visible:border-violet-500/50 focus-visible:bg-white/95 focus-visible:ring-2 focus-visible:ring-violet-500/10',
  'dark:border-slate-800/50 dark:bg-slate-900/80 dark:text-slate-100 dark:placeholder:text-slate-400',
  'dark:focus-visible:border-violet-500/50 dark:focus-visible:bg-slate-950/90'
);

const primaryBtnClass = cn(
  'min-h-11 flex-1 rounded-full px-6 text-sm font-bold text-white lg:w-auto lg:flex-none',
  'bg-gradient-to-r from-blue-600 to-indigo-600',
  'shadow-[0_10px_24px_rgba(37,99,235,0.24)] transition-all duration-200 hover:brightness-[1.03]',
  'disabled:pointer-events-none disabled:bg-none disabled:bg-slate-200 disabled:text-slate-600 disabled:opacity-100 disabled:shadow-none dark:disabled:bg-slate-800 dark:disabled:text-slate-300'
);

const secondaryBtnClass = cn(
  'min-h-11 w-full rounded-full border-slate-200/60 bg-white/80 px-6 text-sm font-semibold text-slate-700 sm:w-auto',
  'hover:bg-white dark:border-white/10 dark:bg-slate-900/60 dark:text-slate-200 dark:hover:bg-slate-900/80'
);

export function QimenInputForm({
  value,
  submitting,
  error,
  fieldErrors,
  onChange,
  onSubmit,
  onReset,
}: QimenInputFormProps) {
  const [copied, setCopied] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const copyResetTimerRef = useRef<number | null>(null);
  const descriptionLength = value.description.trim().length;

  // 城市搜索
  const [cityPopoverOpen, setCityPopoverOpen] = useState(false);
  const [cityQuery, setCityQuery] = useState(value.location.name);
  const cityInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!cityPopoverOpen && value.location.name !== cityQuery) {
      setCityQuery(value.location.name);
    }
  }, [value.location.name]);

  const cityResults = useMemo(() => {
    const q = normalizeBirthplaceQuery(cityQuery);
    if (!q) return getPopularBirthplaces().slice(0, 8);
    return searchBirthplaces(q, { limit: 20, scope: 'china' });
  }, [cityQuery]);

  const hasExactLocation = value.location.lat != null && value.location.lon != null;

  const templateText = `测算人：小王
测何事：目前有一份稳定的工作，犹豫要不要跳槽，想测这份工作发展前景、薪资、稳定度、是否适合长期做。
现在情况：还未决定，正在纠结。
最想知道：①这份工作能不能长久稳定？②发展前景好不好，是否利于我？③薪资待遇和现在相比怎么样？`;

  useEffect(() => {
    return () => {
      if (copyResetTimerRef.current != null) {
        window.clearTimeout(copyResetTimerRef.current);
      }
    };
  }, []);

  const handleCopyTemplate = async () => {
    try {
      await navigator.clipboard.writeText(templateText);
      setCopied(true);

      if (copyResetTimerRef.current != null) {
        window.clearTimeout(copyResetTimerRef.current);
      }

      copyResetTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyResetTimerRef.current = null;
      }, 1600);
    } catch {
      setCopied(false);
    }
  };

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
            起局信息输入
          </h2>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 sm:text-sm">
            已自动填入当前时间，请补充地点与问题描述后开始演化
          </p>
        </div>
        <span data-testid="qimen-local-badge" className="inline-flex shrink-0 items-center rounded-full border border-amber-200/90 bg-amber-50/90 px-3 py-1 text-xs font-semibold text-amber-800 dark:border-amber-400/30 dark:bg-amber-950/40 dark:text-amber-200">
          本地免费排盘
        </span>
      </div>

      <div className="relative mt-4 grid grid-cols-1 items-start gap-x-6 gap-y-1 divide-y divide-slate-200/80 sm:mt-6 dark:divide-white/10 xl:grid-cols-2">
        <section className={panelClass}>
          <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">基础时空信息</h3>
          <div className="mt-4 space-y-4">
            <div className="space-y-2">
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <Label htmlFor="qimen-datetime" className={labelClass}>
                    起局时间
                  </Label>
                  <Input
                    id="qimen-datetime"
                    type="datetime-local"
                    value={value.datetime}
                    onChange={(event) => onChange('datetime', event.target.value)}
                    className={inputClass}
                  />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-10 shrink-0 rounded-full border-slate-200/60 bg-white/80 text-xs font-semibold text-violet-600 transition-all hover:bg-white dark:border-white/10 dark:bg-slate-800/50 dark:text-violet-400 dark:hover:bg-slate-800/70"
                  onClick={() => onChange('datetime', toLocalDateTimeInputValue(new Date()))}
                  disabled={submitting}
                >
                  当前时间
                </Button>
              </div>
              {fieldErrors.datetime ? (
                <p className="text-xs text-rose-600">{fieldErrors.datetime}</p>
              ) : (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  时间决定局数与四柱，是盘局的根基
                </p>
              )}
            </div>

            {/* 双时钟预演（与服务端共用同一纯函数） */}
            {value.datetime && (() => {
              const formatted = value.datetime.includes('T') ? value.datetime.replace('T', ' ') : value.datetime;
              if (!hasExactLocation || typeof value.location.lon !== 'number') {
                return (
                  <div className="rounded-2xl border border-slate-200/50 bg-violet-500/5 px-4 py-3 text-xs text-slate-500 dark:border-white/10 dark:bg-violet-500/10 dark:text-slate-400">
                    起局时间 {formatted} · 请先从下方城市列表选定起局城市以校准真太阳时
                  </div>
                );
              }
              try {
                const preview = previewQimenTime(
                  formatted,
                  value.location.lon,
                  value.location.timezone,
                  value.isStandardTime
                );
                return (
                  <div className="rounded-2xl border border-slate-200/50 bg-violet-500/5 px-4 py-3 text-sm dark:border-white/10 dark:bg-violet-500/10" data-testid="qimen-time-preview">
                    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-5">
                      <div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">北京标准时（判节气）</div>
                        <div className="font-bold text-slate-800 dark:text-slate-100">{preview.beijingText.slice(5)}</div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">真太阳时（定日时柱）</div>
                        <div className="font-bold text-slate-800 dark:text-slate-100">
                          {preview.trueSolarText.slice(5)} <span className="text-violet-600 dark:text-violet-400">{preview.shiChen}</span>
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">日柱 · 时柱</div>
                        <div className="font-bold text-violet-700 dark:text-violet-300">{preview.dayGanZhi} · {preview.hourGanZhi}</div>
                      </div>
                    </div>
                    <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
                      北京时间判节气，真太阳时定日时柱，子初 23:00 换日。
                    </p>
                  </div>
                );
              } catch {
                return null;
              }
            })()}

            <div className="space-y-2">
              <Label className={labelClass}>地点</Label>
              <Popover open={cityPopoverOpen} onOpenChange={setCityPopoverOpen}>
                <PopoverTrigger asChild>
                  <Button
                    id="qimen-location-trigger"
                    variant="outline"
                    role="combobox"
                    aria-expanded={cityPopoverOpen}
                    className={cn(
                      'w-full justify-between h-11 font-normal text-sm',
                      inputClass,
                      !value.location.name && 'text-slate-500 dark:text-slate-400'
                    )}
                    disabled={submitting}
                  >
                    {value.location.name || '搜索城市'}
                    <ChevronsUpDown className="ml-2 h-3.5 w-3.5 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  className="flex max-h-[var(--radix-popover-content-available-height)] w-[var(--radix-popover-trigger-width)] flex-col overflow-hidden p-0"
                  align="start"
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
                      className="mb-2"
                      autoFocus
                    />
                    <div className="max-h-56 min-h-0 flex-1 overflow-y-auto custom-scrollbar">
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
                                'w-full text-left px-3 py-2 text-sm rounded-md transition-colors flex items-center gap-2 min-h-[44px]',
                                isSelected
                                  ? 'bg-violet-500/10 font-medium text-violet-700 dark:bg-violet-500/15 dark:text-violet-300'
                                  : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-700/50'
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
                              {isSelected && <Check className="h-4 w-4 shrink-0 text-violet-600 dark:text-violet-400" />}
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
                        <p className="px-3 py-6 text-center text-sm text-slate-400 dark:text-slate-500">
                          未找到匹配的城市
                        </p>
                      )}
                    </div>
                  </div>
                </PopoverContent>
              </Popover>
              {fieldErrors.location ? (
                <p className="text-xs text-rose-600">{fieldErrors.location}</p>
              ) : hasExactLocation ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  坐标 {value.location.lat?.toFixed(2)}, {value.location.lon?.toFixed(2)}
                  （用于真太阳时校准）
                </p>
              ) : (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  搜索并选择具体城市，用于真太阳时校准
                </p>
              )}
            </div>
          </div>
                    {(() => {
              const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value.datetime);
              if (!m) return null;
              return (
                <div className="mt-3">
                  <DstSwitch
                    year={Number(m[1])}
                    month={Number(m[2])}
                    day={Number(m[3])}
                    hour={Number(m[4])}
                    minute={Number(m[5])}
                    timezone={value.location.timezone}
                    isStandardTime={value.isStandardTime}
                    disabled={submitting}
                    idSuffix="qimen"
                    onChange={(isStandardTime) => onChange('isStandardTime', isStandardTime)}
                  />
                </div>
              );
            })()}
</section>

        <section className={panelClass}>
          <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">问题信息</h3>
          <div className="mt-4 space-y-4">
            <div className="space-y-2">
              <Label className={labelClass}>问题类别</Label>
              <Select
                value={value.category}
                onValueChange={(next) => onChange('category', next as QimenQuestionCategory)}
              >
                <SelectTrigger className={cn(inputClass, 'h-10')}>
                  <SelectValue placeholder="选择问题类别" />
                </SelectTrigger>
                <SelectContent>
                  {categoryOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="qimen-description" className={labelClass}>
                  问题描述
                </Label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-10 rounded-full border-white/60 dark:border-white/10 bg-white/40 dark:bg-slate-800/40 backdrop-blur-sm backdrop-saturate-150 px-3 text-[11px] font-semibold text-[#445ECC] dark:text-indigo-400 hover:bg-white/60 dark:hover:bg-slate-800/60 hover:border-white/80 dark:hover:border-white/20 transition-all duration-200 shadow-[0_2px_8px_rgba(93,124,250,0.08)]"
                  onClick={handleCopyTemplate}
                  disabled={submitting}
                >
                  {copied ? '已复制模板' : '复制模板'}
                </Button>
              </div>
              <Textarea
                id="qimen-description"
                value={value.description}
                onChange={(event) => onChange('description', event.target.value)}
                placeholder="请尽量描述背景、目标和当前困惑（10-300字）"
                className={cn(inputClass, 'min-h-[170px] resize-y')}
                maxLength={300}
              />
              <div className="flex items-center justify-between">
                {fieldErrors.description ? (
                  <p className="text-xs text-rose-600">{fieldErrors.description}</p>
                ) : (
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    建议写清时间范围与决策目标
                  </span>
                )}
                <span className="text-xs font-medium text-slate-400 dark:text-slate-500">
                  {descriptionLength}/300
                </span>
              </div>
            </div>
          </div>
        </section>

        <section className={panelClass}>
          <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">解读详略</h3>
          <div className="mt-4 space-y-4">
            <Select
              value={value.outputLength}
              onValueChange={(next) => onChange('outputLength', next as QimenOutputLength)}
            >
              <SelectTrigger className={cn(inputClass, 'h-10')} aria-label="解读详略">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {outputLengthOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              首屏由本地排盘与断语库即时生成，不调用大模型、不消耗配额。
            </p>
          </div>
        </section>

        <section className={advancedPanelClass}>
          <button
            type="button"
            aria-expanded={advancedOpen}
            aria-controls="qimen-advanced-ju-method"
            onClick={() => setAdvancedOpen((v) => !v)}
            className="flex min-h-11 w-full items-center justify-between text-left text-sm font-bold text-slate-800 dark:text-slate-100"
          >
            <span>高级排盘口径（默认：拆补法）</span>
            <span className="text-xs font-medium text-violet-600 dark:text-violet-400">{advancedOpen ? '收起' : '展开'}</span>
          </button>
          {advancedOpen ? (
            <div id="qimen-advanced-ju-method" className="mt-3 space-y-3">
              <Select
                value={value.juMethod}
                onValueChange={(next) => onChange('juMethod', next as JuMethod)}
              >
                <SelectTrigger className={cn(inputClass, 'h-10')} aria-label="起局法">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {juMethodOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                拆补法按交节时刻与日柱符头定局；置闰法含超神接气与闰奇；茅山法每 120 小时分一元。子初 23:00 换日。
              </p>
            </div>
          ) : null}
        </section>
      </div>

      {error && (
        <div className="mt-5 rounded-[20px] border border-rose-200/50 bg-gradient-to-br from-rose-50/60 via-rose-50/40 to-transparent backdrop-blur-sm backdrop-saturate-150 px-4 py-3 text-sm text-rose-700 shadow-[0_4px_16px_rgba(244,63,94,0.08)] dark:border-rose-500/25 dark:from-rose-950/30 dark:via-rose-950/15 dark:to-transparent dark:text-rose-300">
          {error}
        </div>
      )}

      {/* 移动端（<lg）吸底提交条抬升至全局底栏之上；桌面恢复普通流内，页面只保留这一套提交/重置按钮 */}
      <div
        data-testid="qimen-action-bar"
        className="fixed inset-x-0 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-20 mx-4 flex items-center gap-2 rounded-2xl border border-white/60 bg-white/90 p-3 shadow-[0_-8px_32px_-8px_rgba(15,23,42,0.14)] backdrop-blur-xl lg:static lg:mx-0 lg:mt-6 lg:rounded-none lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none lg:backdrop-blur-none"
      >
        <Button type="button" className={primaryBtnClass} onClick={onSubmit} disabled={submitting}>
          {submitting ? '演化分析中...' : '开始演化分析'}
        </Button>
        <Button
          type="button"
          variant="outline"
          className={cn(secondaryBtnClass, 'min-h-11 shrink-0')}
          onClick={onReset}
          disabled={submitting}
        >
          重置表单
        </Button>
      </div>

      <p className="mt-4 text-center text-[11px] text-slate-500 dark:text-slate-400 sm:text-xs">
        首屏本地即时排盘不调用模型；仅当您主动点击「AI 深度一断」追问时才会调用模型并按用量计费
      </p>
    </div>
  );
}
