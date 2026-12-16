import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyInternalChannelAuth } from '../_lib/auth';
import {
  FeishuExecutionRejectedError,
  startFeishuInternalExecute,
} from '../_lib/execute-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const executeRequestSchema = z.object({
  userId: z.string().min(1),
  conversationId: z.string().nullable().optional(),
  externalChatId: z.string().min(1),
  chatType: z.enum(['p2p', 'group', 'web']),
  isImplicitRecentContinue: z.boolean().optional(),
  userDisplayText: z.string(),
  thinking: z.boolean().optional(),
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant', 'system']),
        content: z.string(),
      })
    )
    .min(1),
});

/** 内网受保护飞书 Agent 流式执行端点（NDJSON） */
export async function POST(request: Request) {
  const authError = verifyInternalChannelAuth(request);
  if (authError) return authError;

  const rawBody = await request.json().catch(() => null);
  const parsed = executeRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: '请求体参数无效', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  try {
    const ndjsonStream = await startFeishuInternalExecute(parsed.data, request.signal);
    return new NextResponse(ndjsonStream, {
      status: 200,
      headers: {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
      },
    });
  } catch (error) {
    if (error instanceof FeishuExecutionRejectedError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '内部执行异常', code: 'INTERNAL_ERROR' },
      { status: 500 }
    );
  }
}
