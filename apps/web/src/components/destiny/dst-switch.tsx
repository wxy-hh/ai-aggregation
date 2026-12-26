'use client';

import { useMemo } from 'react';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { isDaylightSavingWallTime, isChinaTimeZone } from '@repo/shared';

type DstSwitchProps = {
  year: number;
  month: number;
  day: number;
  hour: string | number;
  minute: string | number;
  timezone?: string | null;
  /** true 表示所填已是标准时间（用户关闭了夏令时扣减） */
  isStandardTime?: boolean;
  onChange: (isStandardTime: boolean) => void;
  disabled?: boolean;
  idSuffix?: string;
};

/**
 * 夏令时扣减开关：出生时刻落在当地夏令时时段（钟表快于东八区）时显示。
 * 默认开启扣减；用户关闭即声明所填已是标准时间。
 */
export function DstSwitch({
  year,
  month,
  day,
  hour,
  minute,
  timezone,
  isStandardTime = false,
  onChange,
  disabled,
  idSuffix,
}: DstSwitchProps) {
  const h = Number(hour);
  const m = Number(minute);
  const dstInZone = useMemo(() => {
    if (!Number.isFinite(h) || !Number.isFinite(m)) return false;
    return isDaylightSavingWallTime(
      { year, month, day, hour: h, minute: m },
      timezone && isChinaTimeZone(timezone) ? timezone : 'Asia/Shanghai'
    );
  }, [year, month, day, h, m, timezone]);

  if (!dstInZone) return null;

  const id = idSuffix ? `dst-switch-${idSuffix}` : 'dst-switch-default';

  return (
    <div className="flex min-h-11 items-center gap-3 pt-1" data-testid="dst-switch">
      <label htmlFor={id} className="relative flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center">
      <Switch
        id={id}
        checked={!isStandardTime}
        onCheckedChange={(checked) => onChange(!checked)}
        disabled={disabled}
      />
      </label>
      <Label htmlFor={id} className="cursor-pointer select-none text-sm font-medium text-slate-600 dark:text-slate-300">
        按夏令时扣减 1 小时（已自行换算可关闭）
      </Label>
    </div>
  );
}
