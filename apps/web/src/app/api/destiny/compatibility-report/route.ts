/**
 * compatibility-report/route.ts —— 八字合盘首屏报告端点（ADR-0093）
 *
 * 纯本地排盘 + 本地判定 + 断语库确定性拼装，一次返回 JSON（schemaVersion: 2、四视角齐全），
 * 不调用模型、不扣配额。用户主动追问才走 /api/destiny/copilot。
 */

import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isChinaTimeZone } from '@repo/shared';
import { withAuth } from '@/lib/api/with-auth';
import { composeCompatibilityReport } from '@repo/destiny-engine/compatibility';
import type { CompatibilityPersonInput } from '@repo/destiny-engine/compatibility';

export const runtime = 'nodejs';

const PersonSchema = z.object({
  name: z.string().trim().optional().default(''),
  gender: z.enum(['male', 'female']).nullable().optional(),
  calendarType: z.enum(['lunar', 'solar']).default('solar'),
  birthDate: z.object({
    year: z.number().int().min(1900).max(2100),
    month: z.number().int().min(1).max(12),
    day: z.number().int().min(1).max(31),
    isLeapMonth: z.boolean().optional(),
  }),
  birthTime: z.object({
    hour: z.string().regex(/^\d{2}$/),
    isStandardTime: z.boolean().optional(),
    minute: z.string().regex(/^\d{2}$/),
  }),
  location: z.object({
    name: z.string().trim().min(1, '请选择出生城市'),
    lat: z.number().finite('请从城市列表中选定出生地点'),
    lon: z.number().finite('请从城市列表中选定出生地点'),
    timezone: z
      .string()
      .refine((v) => isChinaTimeZone(v), '仅支持中国大陆、香港、澳门、台湾的城市时区')
      .optional(),
  }),
});

const RequestSchema = z.object({
  self: PersonSchema.extend({
    name: z.string().trim().min(1, '我的称呼不能为空'),
  }),
  partner: PersonSchema,
  relationType: z.enum(['romance', 'marriage', 'friendship', 'partnership']).default('romance'),
  focusTags: z.array(z.string().trim().max(40)).max(8).optional().default([]),
  sourceBaziHistoryId: z.string().nullable().optional(),
  consentConfirmed: z.literal(true, {
    errorMap: () => ({ message: '请确认已获得对方同意' }),
  }),
});

function isRealGregorianDate(year: number, month: number, day: number): boolean {
  const isLeap = (year % 4 === 0) !== (year % 100 === 0) || year % 400 === 0;
  const days = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const maxDay = days[month - 1] || 0; // month 已由 schema 限定 1–12
  return day <= maxDay;
}

function toPersonInput(
  person: z.infer<typeof PersonSchema>,
  defaultName: string
): CompatibilityPersonInput {
  return {
    name: person.name?.trim() || defaultName,
    gender: person.gender ?? null,
    calendarType: person.calendarType,
    birthDate: person.birthDate,
    birthTime: person.birthTime,
    location: person.location,
  };
}

export async function POST(req: Request) {
  return withAuth(req, async () => {
    try {
      const rawBody = await req.json().catch(() => null);
      const parsed = RequestSchema.safeParse(rawBody);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error: '请求参数错误：请确认双方出生日期、时间与出生地经纬度已完整填写',
            details: parsed.error.errors.map((item) => ({
              path: item.path.join('.'),
              message: item.message,
            })),
          },
          { status: 400 }
        );
      }

      const data = parsed.data;
      for (const [label, person] of [
        ['我', data.self],
        ['对方', data.partner],
      ] as const) {
        const h = Number(person.birthTime.hour);
        const m = Number(person.birthTime.minute);
        if (h > 23 || m > 59) {
          return NextResponse.json({ error: `${label}出生时间不正确：小时需在 0–23、分钟需在 0–59 之间` }, { status: 400 });
        }
        if (person.calendarType === 'solar' && !isRealGregorianDate(person.birthDate.year, person.birthDate.month, person.birthDate.day)) {
          return NextResponse.json({ error: `${label}出生日期不存在：请检查所填公历年月日是否为有效日期` }, { status: 400 });
        }
      }

      try {
        const report = composeCompatibilityReport({
          self: toPersonInput(data.self, '我'),
          partner: toPersonInput(data.partner, 'TA'),
          relationType: data.relationType,
          focusTags: data.focusTags,
          sourceBaziHistoryId: data.sourceBaziHistoryId ?? null,
          referenceDate: new Date(),
        });
        return NextResponse.json(report, { status: 200 });
      } catch (chartError) {
        const msg = chartError instanceof Error ? chartError.message : '排盘失败';
        if (/出生时间|出生地点|不存在|闰月|请检查生辰/.test(msg)) {
          return NextResponse.json({ error: msg }, { status: 400 });
        }
        return NextResponse.json({ error: `排盘失败：${msg}` }, { status: 500 });
      }
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : '合盘排盘失败，请稍后重试' },
        { status: 500 }
      );
    }
  });
}
