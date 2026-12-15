/**
 * 飞书直发补发路由入口：POST /api/chat/feishu-resend
 */

import { createFeishuResendHandler } from '../_lib/feishu-resend';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = createFeishuResendHandler();
