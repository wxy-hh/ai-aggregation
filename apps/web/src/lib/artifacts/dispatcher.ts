/**
 * Artifact 一键直发统一注册表（T4 / ADR-0100 决策 5）
 *
 * 扩展契约：
 * - 本期默认注册 `'webhook'` 分发器（复用 executeWebhookTool 写入 WebhookToolCall 审计）；
 * - 后续 T6（语雀）与 T7（飞书云文档）只需调用 registerArtifactDispatcher('connector', handler)
 *   即可零改造接入工作台右上角「发送到…」直发入口。
 */

import { prisma } from '@repo/db';
import { executeWebhookTool } from '@/lib/webhook/executor';
import { renderBodyTemplate } from '@/lib/webhook/body-template';
import type {
  ArtifactDispatchInput,
  ArtifactDispatchTargetKind,
} from '@/schemas/artifact-dispatch.schema';
import {
  buildDeterministicArtifactPreview,
  buildWebhookDispatchArgs,
  getWebhookArtifactMaxBytes,
  getWebhookPlatformHardBytes,
  measureUtf8Bytes,
  resolveWebhookArtifactMapping,
} from './dispatch-preview';

export interface ArtifactDispatchContext {
  userId: string;
  signal: AbortSignal;
  errorId: string;
}

export type ArtifactDispatchResult =
  | {
      ok: true;
      targetKind: ArtifactDispatchTargetKind;
      targetId: string;
      targetName: string;
      summary: string;
      statusCode: number | null;
      truncated: boolean;
    }
  | {
      ok: false;
      httpStatus: 400 | 404;
      error: string;
    };

export type ArtifactDispatcherHandler = (
  input: ArtifactDispatchInput,
  ctx: ArtifactDispatchContext
) => Promise<ArtifactDispatchResult>;

const dispatcherRegistry = new Map<ArtifactDispatchTargetKind, ArtifactDispatcherHandler>();

/** 注册指定目标类型的分发处理器 */
export function registerArtifactDispatcher(
  targetKind: ArtifactDispatchTargetKind,
  handler: ArtifactDispatcherHandler
): void {
  dispatcherRegistry.set(targetKind, handler);
}

/** 获取指定目标类型的分发处理器 */
export function getArtifactDispatcher(
  targetKind: ArtifactDispatchTargetKind
): ArtifactDispatcherHandler | undefined {
  return dispatcherRegistry.get(targetKind);
}

/** 默认 Webhook 分发器 */
const webhookArtifactDispatcher: ArtifactDispatcherHandler = async (input, ctx) => {
  const tool = await prisma.userWebhookTool.findUnique({
    where: { id: input.targetId },
  });
  if (!tool || tool.userId !== ctx.userId) {
    return {
      ok: false,
      httpStatus: 404,
      error: '目标工具不存在或无权访问',
    };
  }
  if (!tool.enabled) {
    return {
      ok: false,
      httpStatus: 400,
      error: '该工具已停用，请先在「我的工具」中启用后再发送',
    };
  }

  const mapping = resolveWebhookArtifactMapping(tool);
  if (!mapping.supported) {
    return {
      ok: false,
      httpStatus: 400,
      error: mapping.reason,
    };
  }

  const maxBodyBytes = getWebhookArtifactMaxBytes(tool.url);
  const preview = buildDeterministicArtifactPreview({
    title: input.overrides?.title ?? input.title, // qa-mutate-ignore: 经 schema 校验非空串，?? 与 || 等价
    content: input.overrides?.body ?? input.content, // qa-mutate-ignore: 经 schema 校验非空串，?? 与 || 等价
    type: input.type,
    maxBytes: maxBodyBytes,
  });

  // 用户在弹窗中显式编辑正文时，以编辑原值进入硬字节校验（不静默二次截断用户已审文案）
  const effectiveTitle = (input.overrides?.title ?? preview.title).trim(); // qa-mutate-ignore: 经 schema 校验非空串，?? 与 || 等价
  const effectiveBody = input.overrides?.body !== undefined ? input.overrides.body : preview.body;
  const truncated = input.overrides?.body !== undefined ? false : preview.truncated;

  const args = buildWebhookDispatchArgs(tool, {
    title: effectiveTitle,
    body: effectiveBody,
  });

  // 计算最终出站载荷字节数并与目标平台硬上限比对
  let serializedPayload: string;
  if (tool.bodyTemplate?.trim()) {
    try {
      serializedPayload = JSON.stringify(renderBodyTemplate(tool.bodyTemplate, args));
    } catch (error) {
      return {
        ok: false,
        httpStatus: 400,
        error: error instanceof Error ? error.message : '请求体模板渲染失败',
      };
    }
  } else {
    serializedPayload = JSON.stringify(args);
  }

  const hardBytes = getWebhookPlatformHardBytes(tool.url);
  const payloadBytes = measureUtf8Bytes(serializedPayload);
  if (payloadBytes > hardBytes) {
    return {
      ok: false,
      httpStatus: 400,
      error: `发送内容超出目标平台字节上限（当前 ${payloadBytes} 字节，上限 ${hardBytes} 字节），请精简后再试`,
    };
  }

  const execResult = await executeWebhookTool(tool, args, {
    userId: ctx.userId,
    signal: ctx.signal,
    errorId: ctx.errorId,
  });

  if (!execResult.ok) {
    return {
      ok: false,
      httpStatus: 400,
      error: execResult.summaryForDisplay || '发送失败，请检查目标工具配置',
    };
  }

  const statusMatch = /HTTP\s+(\d{3})/i.exec(execResult.summaryForDisplay);
  const statusCode = statusMatch ? Number(statusMatch[1]) : null;

  return {
    ok: true,
    targetKind: 'webhook',
    targetId: tool.id,
    targetName: tool.name,
    summary: execResult.summaryForDisplay,
    statusCode,
    truncated,
  };
};

// 初始化默认 Webhook 分发器
registerArtifactDispatcher('webhook', webhookArtifactDispatcher);

/** 统一分发入口 */
export async function dispatchArtifact(
  input: ArtifactDispatchInput,
  ctx: ArtifactDispatchContext
): Promise<ArtifactDispatchResult> {
  const handler = getArtifactDispatcher(input.targetKind);
  if (!handler) {
    return {
      ok: false,
      httpStatus: 400,
      error: '该目标连接器暂未开通，请先选择已启用的 Webhook 工具',
    };
  }
  return handler(input, ctx);
}
