import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyInternalChannelAuth } from '../_lib/auth';
import { executeFeishuRetryImage } from '../_lib/retry-image-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const retryImageSchema = z.object({
  userId: z.string().min(1),
  externalMessageId: z.string().min(1),
  imageIndex: z.number().int().min(1).max(3).nullable().optional(),
  retryAllFailed: z.boolean().optional(),
});

/** 飞书半成功橙卡局部补画端点 */
export async function POST(request: Request) {
  const authError = verifyInternalChannelAuth(request);
  if (authError) return authError;

  const rawBody = await request.json().catch(() => null);
  const parsed = retryImageSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ error: '局部补画参数无效' }, { status: 400 });
  }

  const result = await executeFeishuRetryImage(parsed.data, request.signal);
  if (!result.ok) {
    return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });
  }

  return NextResponse.json(result.data);
}
