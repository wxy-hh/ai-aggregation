import { NextResponse } from 'next/server';
import { type DestinyReportRequest } from '@repo/shared';
import { withAuth } from '@/lib/api/with-auth';
import { composeBaziReport } from '../_lib/bazi/compose-report';
import { BaziBirthRequestSchema } from '../_lib/bazi/request-schema';

export const runtime = 'nodejs';

/** 农历日期有效性（含闰月与大小月 overflow）交给 lunarToSolarDate 排盘校验 */
const RequestSchema = BaziBirthRequestSchema;

function isRealGregorianDate(year: number, month: number, day: number): boolean {
  const isLeap = (year % 4 === 0) !== (year % 100 === 0) || year % 400 === 0;
  const days = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1];
}

/**
 * 个人八字首屏报告接口（ADR-0093）：
 * 纯本地排盘 + 判定层 + 断语库确定性拼装，一次返回 JSON（schemaVersion: 2），不调用模型、不扣配额。
 */
export async function POST(req: Request) {
  return withAuth(req, async () => {
    try {
      const body = await req.json().catch(() => null);
      const parsed = RequestSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error: '请求参数错误：请确认姓名、出生日期、时间，并从城市列表中选定出生地',
            details: parsed.error.errors.map((item) => ({
              path: item.path.join('.'),
              message: item.message,
            })),
          },
          { status: 400 }
        );
      }

      const input = parsed.data as DestinyReportRequest & { location: { lat: number; lon: number } };
      const hNum = Number(input.birthTime.hour);
      const mNum = Number(input.birthTime.minute);
      if (hNum > 23 || mNum > 59) {
        return NextResponse.json(
          { error: '出生时间不正确：小时需在 0–23、分钟需在 0–59 之间' },
          { status: 400 }
        );
      }
      if (input.calendarType === 'solar' && !isRealGregorianDate(input.birthDate.year, input.birthDate.month, input.birthDate.day)) {
        return NextResponse.json({ error: '出生日期不存在：请检查所填公历年月日是否为有效日期' }, { status: 400 });
      }

      try {
        const report = composeBaziReport({ input });
        return NextResponse.json(report, { status: 200 });
      } catch (chartError) {
        const msg = chartError instanceof Error ? chartError.message : '请检查生辰';
        if (msg.includes('请检查生辰') || msg.includes('不存在') || msg.includes('闰月')) {
          return NextResponse.json({ error: msg }, { status: 400 });
        }
        return NextResponse.json({ error: `排盘失败：${msg}` }, { status: 500 });
      }
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : '八字排盘失败，请稍后重试' },
        { status: 500 }
      );
    }
  });
}
