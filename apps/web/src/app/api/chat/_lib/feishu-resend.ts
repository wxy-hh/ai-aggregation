/**
 * 飞书消息直发补发端点处理器（ADR-0092 / B1-Post）
 *
 * 职责：当用户点击已送达或失败飞书审批卡的「修改并再发一条」并提交正文时，
 * 跳过大模型调用与审批暂停，直接验证身份、限流、工具归属与 20 KB 上限后出站发送，
 * 并全量复用 Webhook 执行器的安全红线（HTTPS、DNS 重绑定防护、禁重定向、业务错误码判定与审计落库）。
 */

import { z } from 'zod';
import { prisma, type UserWebhookTool } from '@repo/db';
import { getRateLimiter } from '@repo/redis';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import {
  executeWebhookTool,
  tryExtractHostname,
  type WebhookExecutionResult,
} from '@/lib/webhook/executor';
import {
  buildFeishuTextPayload,
  checkFeishuPayloadByteLimit,
  isFeishuWebhookHost,
} from '@/lib/webhook/feishu-digest';
import { buildZodSchemaFromParams } from '@/lib/webhook/param-schema';
import { detectFeishuPayloadMode } from './agent/tools/user-webhook';

const resendRequestSchema = z.object({
  toolName: z.string().trim().min(1, '工具标识不能为空'),
  text: z
    .string()
    .refine((value) => value.trim().length > 0, { message: '发送内容不能为空' }),
});

/** 直发补发依赖注入点（缺省接入真实鉴权、Redis 限流、Prisma 与 Webhook 执行器） */
export interface FeishuResendDeps {
  getCurrentUser?: (req: Request) => Promise<{ id: string }>;
  checkRateLimit?: (userId: string) => Promise<{ allowed: boolean; remaining: number; reset: number }>;
  findEnabledWebhookTool?: (userId: string, callName: string) => Promise<UserWebhookTool | null>;
  executeWebhook?: (
    tool: UserWebhookTool,
    args: unknown,
    ctx: { userId: string; signal?: AbortSignal; errorId: string }
  ) => Promise<WebhookExecutionResult>;
  now?: () => number;
}

function jsonResponse(data: Record<string, unknown>, status: number, extraHeaders?: HeadersInit): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
  });
}

function defaultFindTool(userId: string, callName: string): Promise<UserWebhookTool | null> {
  return prisma.userWebhookTool.findFirst({
    where: { userId, callName, enabled: true },
  });
}

const DEFAULT_FEISHU_RESEND_DEPS = {
  getCurrentUser,
  checkRateLimit: (userId: string) => getRateLimiter().check(userId),
  findEnabledWebhookTool: defaultFindTool,
  executeWebhook: executeWebhookTool,
  now: () => Date.now(),
};

/** 创建飞书直发补发路由处理器 */
export function createFeishuResendHandler(deps?: FeishuResendDeps) {
  const {
    getCurrentUser: resolveUser,
    checkRateLimit: runRateLimit,
    findEnabledWebhookTool: findTool,
    executeWebhook: runWebhook,
    now,
  } = deps ? { ...DEFAULT_FEISHU_RESEND_DEPS, ...deps } : DEFAULT_FEISHU_RESEND_DEPS;

  return async function POST(req: Request): Promise<Response> {
    const errorId = globalThis.crypto?.randomUUID?.() || `resend-${now()}`;

    // 1. 登录鉴权
    let user: { id: string };
    try {
      user = await resolveUser(req);
    } catch (error) {
      if (error instanceof AuthError) {
        return jsonResponse(
          { error: error.message, errorId },
          error.code === 'FORBIDDEN' ? 403 : 401
        );
      }
      return jsonResponse({ error: '登录状态已失效，请重新登录', errorId }, 401);
    }

    // 2. 限流校验（限流器本身故障时 fail-open 记录日志，超限明确返回 429）
    try {
      const rate = await runRateLimit(user.id);
      if (!rate.allowed) {
        return jsonResponse(
          { error: '发送过于频繁，请稍后再试', errorId, retryAfter: 60 },
          429,
          {
            'X-RateLimit-Remaining': String(rate.remaining),
            'X-RateLimit-Reset': String(rate.reset),
            'Retry-After': '60',
          }
        );
      }
    } catch (rateErr) {
      console.warn('[feishu-resend] 限流检查异常，已放行请求', { errorId, userId: user.id, rateErr });
    }

    // 3. 解析与校验请求体
    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return jsonResponse({ error: '请求格式错误，无法解析 JSON', errorId }, 400);
    }
    const parsed = resendRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      return jsonResponse({ error: firstIssue.message, errorId }, 400);
    }

    const { toolName, text } = parsed.data;
    const callName = toolName.startsWith('wh_') ? toolName.slice(3) : toolName;
    if (!callName) {
      return jsonResponse({ error: '无效的飞书工具标识', errorId }, 400);
    }

    // 4. 校验工具归属与启用状态
    const tool = await findTool(user.id, callName);
    if (!tool) {
      return jsonResponse({ error: '对应的飞书机器人工具已停用或不存在', errorId }, 404);
    }

    // 5. 强校验目标域名为飞书官方域名，防止接口被复用为通用 Webhook 代理
    const hostname = tryExtractHostname(tool.url);
    if (!isFeishuWebhookHost(hostname)) {
      return jsonResponse({ error: '直发补发仅支持飞书群机器人工具', errorId }, 403);
    }

    // 6. 识别飞书纯文本参数载体形态、校验 20 KB UTF-8 上限与 Zod 参数契约
    const mode = detectFeishuPayloadMode(tool.params);
    if (!mode) {
      return jsonResponse(
        { error: '当前飞书工具参数配置不支持纯文本直发，请检查工具参数定义', errorId },
        400
      );
    }
    const payload = buildFeishuTextPayload({}, text, mode);
    const byteCheck = checkFeishuPayloadByteLimit(JSON.stringify(payload));
    if (!byteCheck.ok) {
      return jsonResponse(
        {
          error: `消息内容过长（当前 ${byteCheck.bytes.toLocaleString('en-US')} 字节），超过飞书 20 KB 上限，请精简后再试`,
          errorId,
        },
        400
      );
    }
    const paramValidation = buildZodSchemaFromParams(tool.params).safeParse(payload);
    if (!paramValidation.success) {
      return jsonResponse(
        { error: '当前飞书工具存在额外必填参数，请通过对话让智能体补齐后发送', errorId },
        400
      );
    }

    // 7. 走安全执行器真实出站并写入 WebhookToolCall 审计
    const startedAt = now();
    const result = await runWebhook(tool, payload, {
      userId: user.id,
      signal: req.signal,
      errorId,
    });
    const completedAt = now();
    const durationMs = Math.max(0, completedAt - startedAt);

    return jsonResponse(
      {
        ok: result.ok,
        summary: result.summaryForDisplay,
        durationMs,
        sentAt: completedAt,
        sentText: text,
      },
      200
    );
  };
}
