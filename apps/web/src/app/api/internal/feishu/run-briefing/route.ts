import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyInternalChannelAuth } from '../_lib/auth';
import { executeFeishuSubscriptionBriefing } from '@/app/api/channels/_lib/briefing-runner';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const runBriefingSchema = z.object({
  userId: z.string().min(1),
  subscriptionId: z.string().min(1),
});

/** Worker 定时巡检触发飞书简报执行的受保护内网端点 */
export async function POST(request: Request) {
  const authError = verifyInternalChannelAuth(request);
  if (authError) return authError;

  const rawBody = await request.json().catch(() => null);
  const parsed = runBriefingSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: '请求体参数无效', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const result = await executeFeishuSubscriptionBriefing({
    userId: parsed.data.userId,
    subscriptionId: parsed.data.subscriptionId,
    trigger: 'schedule',
  });

  // 业务级执行失败已落库并由 { ok: false, code, error, autoPaused } 表达，非 2xx 保留给鉴权/参数/传输异常
  return NextResponse.json(result, { status: 200 });
}
