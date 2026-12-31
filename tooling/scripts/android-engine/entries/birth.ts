/**
 * 校正后的出生时间（夏令时与真太阳时）：界面要显示，随结果一起存下，历史回看不重算。
 */
import { resolveBirthTime } from '@repo/shared/birth-time';

export function correctedBirthTime(input: any) {
  return resolveBirthTime({
    ...input,
    longitude: input.location?.lon ?? null,
    timezone: input.location?.timezone,
  });
}
