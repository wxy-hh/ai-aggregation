/**
 * 内网飞书受保护通道 Fail-Closed Bearer 鉴权 (ADR-0093)
 */

import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';

/** 验证 INTERNAL_CHANNEL_SECRET；配置缺失返 503，密钥不匹配返 401 */
export function verifyInternalChannelAuth(request: Request): NextResponse | null {
  const secret = process.env.INTERNAL_CHANNEL_SECRET;
  if (!secret || !secret.trim()) {
    return NextResponse.json(
      { error: '未配置 INTERNAL_CHANNEL_SECRET，内网通道已拒绝访问' },
      { status: 503 }
    );
  }

  const header = request.headers.get('authorization') || '';
  const prefix = 'Bearer ';
  if (!header.startsWith(prefix)) {
    return NextResponse.json({ error: '缺少有效的内网通道授权凭证' }, { status: 401 });
  }

  const token = header.slice(prefix.length).trim();
  const expectedBuf = Buffer.from(secret.trim(), 'utf8');
  const actualBuf = Buffer.from(token, 'utf8');
  if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
    return NextResponse.json({ error: '内网通道授权凭证无效' }, { status: 401 });
  }

  return null;
}
