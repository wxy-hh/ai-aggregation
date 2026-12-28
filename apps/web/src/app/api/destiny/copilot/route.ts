import { NextResponse } from 'next/server';
import { withAuth } from '@/lib/api/with-auth';
import { handleBaziCopilot } from '../_lib/bazi/copilot';
import { handleZiweiCopilot } from '../_lib/ziwei/copilot';
import { handleBaziCompatCopilot } from '../_lib/compatibility/copilot';
import { handleQimenCopilot } from '../_lib/qimen/copilot';

export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * 命理顾问追问入口：
 * - discipline === 'ziwei' → 紫微追问（服务端重算盘）
 * - discipline === 'bazi-compatibility' → 八字合盘追问（服务端重算双方盘面，忽略前端 report）
 * - 其余（含缺省与 discipline === 'bazi'）→ 八字追问（服务端重算盘面，忽略前端 report）
 */
export async function POST(req: Request) {
  return withAuth(req, async (user) => {
    let body: unknown = null;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: '请求体不是合法 JSON' }, { status: 400 });
    }
    if (body && typeof body === 'object' && (body as { discipline?: unknown }).discipline === 'ziwei') {
      return handleZiweiCopilot(req, user, body);
    }
    if (body && typeof body === 'object' && (body as { discipline?: unknown }).discipline === 'qimen') {
      return handleQimenCopilot(req, user, body);
    }
    if (body && typeof body === 'object' && (body as { discipline?: unknown }).discipline === 'bazi-compatibility') {
      return handleBaziCompatCopilot(req, user, body);
    }
    return handleBaziCopilot(req, user, body);
  });
}
