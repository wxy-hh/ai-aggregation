import { z } from 'zod';
import { isChinaTimeZone } from '@repo/shared';

/** 紫微出生资料请求契约（排盘与追问共用） */
export const ZiweiBirthRequestSchema = z.object({
  name: z.string().trim().min(1, '姓名不能为空'),
  gender: z.enum(['male', 'female']),
  calendarType: z.enum(['lunar', 'solar']).default('lunar'),
  birthDate: z.object({
    year: z.number().int().min(1900).max(2100),
    month: z.number().int().min(1).max(12),
    day: z.number().int().min(1).max(31),
    isLeapMonth: z.boolean().optional(),
  }),
  birthTime: z.object({
    hour: z.string().regex(/^\d{2}$/),
    minute: z.string().regex(/^\d{2}$/),
    isStandardTime: z.boolean().optional(),
  }),
  location: z.object({
    name: z.string().trim().min(1, '出生地不能为空'),
    lat: z.number().nullable(),
    lon: z.number().nullable(),
    timezone: z
      .string()
      .refine((v) => isChinaTimeZone(v), '仅支持中国大陆、香港、澳门、台湾的城市时区')
      .optional(),
  }),
});
