import { z } from 'zod';
import { isChinaTimeZone } from '@repo/shared';

/** 八字出生资料请求契约（排盘与追问共用；经纬度必填，须从城市列表选定） */
export const BaziBirthRequestSchema = z.object({
  name: z.string().trim().min(1, '姓名不能为空'),
  gender: z.enum(['male', 'female']),
  calendarType: z.enum(['lunar', 'solar']).default('solar'),
  birthDate: z.object({
    year: z.number().int().min(1900).max(2100),
    month: z.number().int().min(1).max(12),
    isLeapMonth: z.boolean().optional(),
    day: z.number().int().min(1).max(31),
  }),
  birthTime: z.object({
    hour: z.string().regex(/^\d{2}$/),
    minute: z.string().regex(/^\d{2}$/),
    isStandardTime: z.boolean().optional(),
  }),
  location: z.object({
    name: z.string().trim().min(1, '出生地不能为空'),
    lat: z.number().finite('请从城市列表中选定出生地'),
    lon: z.number().finite('请从城市列表中选定出生地'),
    timezone: z
      .string()
      .refine((v) => isChinaTimeZone(v), '仅支持中国大陆、香港、澳门、台湾的城市时区')
      .optional(),
  }),
});
