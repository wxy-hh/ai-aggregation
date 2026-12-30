import { NextResponse } from 'next/server';
import { withAuth } from '@/lib/api/with-auth';
import { computeZiweiAstrolabeAndChart } from '@repo/destiny-engine/ziwei';
import { composeZiweiReport } from '@repo/destiny-engine/ziwei';

import { ZiweiBirthRequestSchema } from '../_lib/ziwei/request-schema';

/** 本地纯算术校验公历日期真实存在（避免 Date 自动顺延如 2月30日 变 3月2日） */
function isRealGregorianDate(year: number, month: number, day: number): boolean {
  const isLeap = (year % 4 === 0) !== (year % 100 === 0) || year % 400 === 0;
  const days = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && days[month - 1] !== undefined && day >= 1 && day <= days[month - 1];
}

export const runtime = 'nodejs';

/**
 * 紫微首屏报告接口（ADR-0091）：
 * 纯本地排盘 + 本地断语库确定性拼装，一次返回 JSON，不调用模型、不扣配额。
 */
export async function POST(req: Request) {
  return withAuth(req, async () => {
    try {
      const body = await req.json().catch(() => null);
      const parsed = ZiweiBirthRequestSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error: '请求参数错误',
            details: parsed.error.errors.map((item) => ({
              path: item.path.join('.'),
              message: item.message,
            })),
          },
          { status: 400 }
        );
      }

      const input = parsed.data;
      const hNum = Number(input.birthTime.hour);
      const mNum = Number(input.birthTime.minute);
      if (hNum < 0 || hNum > 23 || mNum < 0 || mNum > 59) {
        return NextResponse.json({ error: '出生时间不正确：小时需在 0–23、分钟需在 0–59 之间' }, { status: 400 });
      }
      if (input.calendarType === 'solar' && !isRealGregorianDate(input.birthDate.year, input.birthDate.month, input.birthDate.day)) {
        return NextResponse.json({ error: '出生日期不存在：请检查所填公历年月日是否为有效日期' }, { status: 400 });
      }
      let composed: ReturnType<typeof composeZiweiReport>;
      try {
        const { chartData, astrolabe } = computeZiweiAstrolabeAndChart(input);
        composed = composeZiweiReport({ input, chartData, astrolabe });
      } catch (chartError) {
        const msg = chartError instanceof Error ? chartError.message : '请检查生辰';
        // 农历日期/闰月不存在的输入错误属于 4xx
        if (msg.includes('请检查生辰')) {
          return NextResponse.json({ error: msg }, { status: 400 });
        }
        return NextResponse.json({ error: `排盘失败：${msg}` }, { status: 500 });
      }

      return NextResponse.json(composed, { status: 200 });
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : '紫微排盘失败，请稍后重试' },
        { status: 500 }
      );
    }
  });
}
