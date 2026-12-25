/**
 * Artifact 一键直发统一注册表（T4 / ADR-0100 决策 5）
 *
 * 扩展契约：
 * - 本期默认注册 `'webhook'` 分发器（复用 executeWebhookTool 写入 WebhookToolCall 审计）；
 * - 后续 T6（语雀）与 T7（飞书云文档）只需调用 registerArtifactDispatcher('connector', handler)
 *   即可零改造接入工作台右上角「发送到…」直发入口。
 */

import { prisma } from '@repo/db';
import { decryptChannelSecret } from '@repo/shared/server';
import { createFeishuDocsClient } from '@/lib/connectors/feishu-docs-client';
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
      url?: string;
      warnings?: string[];
    }
  | {
      ok: false;
      httpStatus: 400 | 404;
      error: string;
      url?: string;
      message?: string;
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

/**
 * 飞书云文档连接器分发器（T7 / ADR-0101）：
 * - 校验启用行归属与 enabled 状态（targetId 可为启用行 id 或固定标识 'feishu_docs'）；
 * - 投递完整 Markdown（不按群消息字节裁剪）；
 * - 弹窗确认即显式人审，结果写入连接器元数据审计。
 */
const feishuDocsArtifactDispatcher: ArtifactDispatcherHandler = async (input, ctx) => {
  const row = await prisma.userConnector.findUnique({
    where: { userId_provider: { userId: ctx.userId, provider: 'feishu_docs' } },
  });
  if (!row || row.userId !== ctx.userId || (input.targetId !== row.id && input.targetId !== 'feishu_docs')) {
    return { ok: false, httpStatus: 404, error: '目标连接器不存在' };
  }
  if (!row.enabled) {
    return { ok: false, httpStatus: 400, error: '飞书云文档连接器已停用，请先在「我的工具」中启用' };
  }

  const binding = await prisma.userChannelBinding.findUnique({
    where: { userId_channelType: { userId: ctx.userId, channelType: 'feishu' } },
  });
  if (!binding || binding.status !== 'connected' || !binding.externalUserId) {
    return {
      ok: false,
      httpStatus: 400,
      error: '飞书渠道未处于已连接状态，或尚未获取你的飞书标识，请先在「消息渠道」检查绑定',
    };
  }

  const title = (input.overrides?.title ?? input.title).trim();
  const markdown = input.overrides?.body !== undefined ? input.overrides.body : input.content;
  const startedAt = Date.now();

  try {
    const appSecret = decryptChannelSecret(binding.encryptedAppSecret);
    const client = createFeishuDocsClient({ appId: binding.appId, appSecret });
    const result = await client.createDocFromMarkdown(
      { title, markdown, ownerOpenId: binding.externalUserId },
      ctx.signal
    );

    try {
      await prisma.connectorAuditRecord.create({
        data: {
          userId: ctx.userId,
          provider: 'feishu_docs',
          action: 'create',
          outcome: result.ok ? 'success' : 'failed',
          errorKind: result.ok ? null : result.errorKind ?? 'create_failed',
          durationMs: Date.now() - startedAt,
          documentToken: result.docToken ?? null,
        },
      });
    } catch (auditError) {
      console.warn('[artifacts/dispatch] 写连接器审计失败:', auditError);
    }

    if (!result.ok || !result.url) {
      return {
        ok: false,
        httpStatus: 400,
        error: result.url
          ? `文档已生成但访问权限未完成授予（请勿重试），链接：${result.url}`
          : result.message || '创建飞书文档失败，请检查连接器权限后重试',
        message: result.message || '',
      };
    }

    const warnings = result.warnings ?? [];
    return {
      ok: true,
      targetKind: 'connector',
      targetId: row.id,
      targetName: '飞书云文档',
      summary: warnings.length > 0 ? `已创建飞书文档（${warnings.join('；')}）` : '已创建飞书云文档',
      statusCode: 200,
      truncated: false,
      url: result.url,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : '创建飞书文档异常';
    try {
      await prisma.connectorAuditRecord.create({
        data: {
          userId: ctx.userId,
          provider: 'feishu_docs',
          action: 'create',
          outcome: 'failed',
          errorKind: 'network_error',
          durationMs: Date.now() - startedAt,
        },
      });
    } catch {
      // 审计失败不掩盖原始错误
    }
    return {
      ok: false,
      httpStatus: 400,
      error: `创建飞书文档异常，文档可能已在后台生成，请先在飞书确认再决定是否重试（${message.slice(0, 80)}）`,
    };
  }
};

/** 注册平台默认分发器（模块初始化时调用；测试替换注册项后可据此恢复） */
export function registerDefaultArtifactDispatchers(): void {
  registerArtifactDispatcher('webhook', webhookArtifactDispatcher);
  registerArtifactDispatcher('connector', feishuDocsArtifactDispatcher);
}

registerDefaultArtifactDispatchers();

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
      error: '该目标类型暂未支持，请选择已启用的 Webhook 工具或官方连接器',
    };
  }
  return handler(input, ctx);
}
