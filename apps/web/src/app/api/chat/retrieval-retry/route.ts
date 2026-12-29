/**
 * 分库补查路由入口：POST /api/chat/retrieval-retry（工单 19）
 *
 * 严格遵循 Next.js 15 App Router 约束：route.ts 仅导出路由配置与 HTTP 方法，
 * 处理器工厂位于 ../_lib/retrieval-retry.ts。
 */

import { createRetrievalRetryHandler } from '../_lib/retrieval-retry';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = createRetrievalRetryHandler();
