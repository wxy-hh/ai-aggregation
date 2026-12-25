/**
 * MCP 单工具受控试运行路由（ADR-0100 决策 4 · 严守零业务审计落库）
 *
 * 契约与安全红线：
 * - POST /api/mcp-servers/[id]/tools/dry-run
 * - 独立限流 FEATURE_RATE_LIMITS.mcpServersTest（10 次/分钟，fail-closed 429）；
 * - 本人归属校验（越权/不存在 404）；
 * - 目标工具必须存在于当前有效快照且受支持，入参必须通过 Ajv 2020-12 校验；
 * - 静态鉴权凭证解密失败直接拒绝（fail-closed，绝不降级为无鉴权）；
 * - 使用一次性 McpClientManager，try/finally 保证 dispose() 释放连接；
 * - 严禁写入 McpAuditRecord 业务审计表。
 */

import { NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@repo/db';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';
import { FEATURE_RATE_LIMITS, enforceFeatureRateLimit } from '@/lib/rate-limit/feature-rate-limit';
import { decryptWebhookSecret } from '@/lib/crypto/webhook-secret';
import { createMcpClientManager } from '@/lib/agent/mcp/client';
import { evaluateMcpToolSupport } from '@/lib/agent/mcp/snapshot';
import { validateMcpToolArguments } from '@/lib/agent/mcp/schema';
import { projectMcpToolResult } from '@/lib/agent/mcp/call-result';
import type { McpToolDefinition } from '@/lib/agent/mcp/contracts';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/** 试运行入参上限（64 KB UTF-8） */
const MAX_DRY_RUN_ARGS_BYTES = 64 * 1024;
/** 试运行预览正文截断上限（字符） */
const MAX_DRY_RUN_PREVIEW_CHARS = 4_000;
/** 试运行单次调用超时（毫秒，沿用 ADR-0064 §5） */
const DRY_RUN_TIMEOUT_MS = 15_000;

const dryRunRequestSchema = z.object({
  toolName: z.string().trim().min(1, '工具名不能为空').max(128, '工具名过长'),
  args: z.record(z.string(), z.unknown()).default({}),
});

/** 截断试运行预览文本 */
function truncatePreview(raw: string): { preview: string; truncated: boolean } {
  if (raw.length <= MAX_DRY_RUN_PREVIEW_CHARS) {
    return { preview: raw, truncated: false };
  }
  return {
    preview: `${raw.slice(0, MAX_DRY_RUN_PREVIEW_CHARS)}\n…（已截断，仅展示前 ${MAX_DRY_RUN_PREVIEW_CHARS} 字符）`,
    truncated: true,
  };
}

export async function POST(req: NextRequest, context: RouteContext) {
  try {
    const user = await getCurrentUser(req);

    const limited = await enforceFeatureRateLimit(req, FEATURE_RATE_LIMITS.mcpServersTest, user.id);
    if (limited) {
      return limited;
    }

    const { id } = await context.params;
    const server = await prisma.mcpServerConfig.findUnique({ where: { id } });
    if (!server || server.userId !== user.id) {
      return ApiError.notFound('MCP 服务器不存在或无权访问');
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return ApiError.badRequest('请求体格式不正确');
    }

    const parsed = dryRunRequestSchema.safeParse(body);
    if (!parsed.success) {
      return ApiError.badRequest('请求参数错误', 'INVALID_REQUEST', {
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    const input = parsed.data;

    const argsBytes = Buffer.byteLength(JSON.stringify(input.args), 'utf8');
    if (argsBytes > MAX_DRY_RUN_ARGS_BYTES) {
      return ApiError.badRequest('试运行参数超过 64 KB 上限', 'INVALID_REQUEST');
    }

    if (server.snapshotVersion === null) {
      return ApiError.badRequest('该服务尚无有效工具快照，请先刷新工具', 'INVALID_REQUEST');
    }

    const snapshot = await prisma.mcpToolSnapshot.findFirst({
      where: { serverId: server.id, version: server.snapshotVersion },
    });
    const tools = (snapshot?.tools as McpToolDefinition[] | undefined) ?? []; // qa-mutate-ignore: 仅在快照缺失时回落空数组，?? 与 || 等价
    const tool = tools.find((item) => item.toolName === input.toolName);
    if (!tool) {
      return ApiError.badRequest('目标工具不在当前有效快照中，请先刷新工具', 'INVALID_REQUEST');
    }

    const support = evaluateMcpToolSupport(tool);
    if (!support.supported) {
      return ApiError.badRequest(support.reason ?? '该工具不受支持，无法试运行', 'INVALID_REQUEST');
    }

    // Ajv 2020-12 入参校验
    const validation = validateMcpToolArguments(tool.inputSchema, input.args);
    if (!validation.ok) {
      return ApiError.badRequest(validation.reason, 'INVALID_REQUEST');
    }

    // 解密静态鉴权头（失败关闭，绝不降级为无鉴权）
    const authHeaders: Record<string, string> = {};
    if (server.authHeaderName && server.authHeaderValueEnc) {
      try {
        authHeaders[server.authHeaderName] = decryptWebhookSecret(server.authHeaderValueEnc);
      } catch {
        return ApiError.badRequest('鉴权凭证解密失败，请重新配置凭证后再试', 'INVALID_REQUEST');
      }
    }

    const startedAt = Date.now();
    const manager = createMcpClientManager();
    try {
      const callResult = await manager.callTool(server.url, tool.toolName, validation.value, {
        ...(Object.keys(authHeaders).length > 0 ? { authHeaders } : {}),
        timeoutMs: DRY_RUN_TIMEOUT_MS,
        signal: req.signal,
      });
      const durationMs = Math.max(0, Date.now() - startedAt);

      if (!callResult.ok) {
        const errorKind =
          callResult.errorCode === 'MCP_OUTBOUND_BLOCKED'
            ? 'outbound_blocked'
            : callResult.errorCode === 'MCP_OUTBOUND_TOO_LARGE'
              ? 'response_too_large'
              : callResult.errorCode === 'MCP_OUTBOUND_TIMEOUT'
                ? 'timeout_or_aborted'
                : callResult.errorCode ?? 'call_failed';
        return createSuccessResponse({
          ok: false,
          statusCode: callResult.statusCode ?? null,
          durationMs,
          responseBytes: callResult.responseBytes ?? 0,
          summary: callResult.reason || '试运行调用失败',
          outputPreview: '',
          truncated: false,
          errorKind,
        });
      }

      const projected = projectMcpToolResult(callResult.content, {
        serverName: server.name,
        toolName: tool.toolName,
      });
      const resolvedStatusCode = callResult.statusCode ?? 200;
      if (projected.errorKind === 'response_too_large') {
        return createSuccessResponse({
          ok: false,
          statusCode: resolvedStatusCode,
          durationMs,
          responseBytes: projected.responseBytes,
          summary: projected.summaryForDisplay,
          outputPreview: '',
          truncated: false,
          errorKind: 'response_too_large',
        });
      }
      const rawText = (() => {
        if (typeof callResult.content === 'string') return callResult.content;
        try {
          return JSON.stringify(callResult.content, null, 2);
        } catch {
          return projected.contentForModel;
        }
      })();
      const { preview, truncated } = truncatePreview(rawText);

      return createSuccessResponse({
        ok: projected.ok,
        statusCode: resolvedStatusCode,
        durationMs,
        responseBytes: callResult.responseBytes ?? projected.responseBytes,
        summary: projected.summaryForDisplay,
        outputPreview: preview,
        truncated,
        errorKind: projected.errorKind ?? null,
      });
    } finally {
      await manager.dispose();
    }
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[mcp-servers/dry-run] 试运行失败:', error);
    return ApiError.internalError('试运行发生异常，请稍后重试');
  }
}
