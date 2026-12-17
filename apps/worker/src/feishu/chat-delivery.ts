/**
 * 飞书复合图文成果交付与内网流消费共享模块（PRD-06 / ADR-0093 / ADR-0094）
 *
 * 供 `chat-orchestrator.ts`（常规对话）与 `approval-service.ts`（多步审批恢复续跑）共用，
 * 确保地址解析、NDJSON 消费、配图转传、成果卡片原位更新、锚点写入与私聊纯文本气泡规则保持单一事实源。
 */

import { logger } from '@repo/logger';
import {
  buildFeishuChatPartialCard,
  buildFeishuChatSuccessCard,
  FEISHU_AUTO_PLAIN_BUBBLE_MAX_CHARS,
  type FeishuCardJson,
  type FeishuImageMeta,
  type FeishuInternalExecuteStreamEvent,
} from '@repo/shared';
import {
  upsertChannelSessionAnchor,
  type ChannelDbClient,
  type Prisma,
  type UserChannelBinding,
} from '@repo/db';
import type { FeishuBotApi } from './types';

/** 解析 Web 内网执行地址：优先显式注入，其次 WEB_INTERNAL_URL / BILLING_API_URL / WEB_PORT */
export function resolveWebInternalUrl(explicitUrl?: string): string {
  const candidates = [
    explicitUrl,
    process.env.WEB_INTERNAL_URL,
    process.env.BILLING_API_URL,
  ];
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (trimmed) {
      return trimmed.replace(/\/+$/, '');
    }
  }
  const rawPort = process.env.WEB_PORT?.trim() || process.env.PORT?.trim();
  if (rawPort && /^\d+$/.test(rawPort)) {
    return `http://127.0.0.1:${rawPort}`;
  }
  return 'http://127.0.0.1:3000';
}

/** 提炼短标题供飞书状态卡片页头展示 */
export function deriveShortTitle(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '图文创作任务';
  return cleaned.length > 18 ? `${cleaned.slice(0, 17)}…` : cleaned;
}

/** 构造版本标签（如 v2 或 v2 · 续接上一轮） */
export function formatVersionBadge(
  versionNumber: number,
  isImplicitRecentContinue: boolean
): string | undefined {
  if (versionNumber <= 1 && !isImplicitRecentContinue) return undefined;
  if (isImplicitRecentContinue) {
    return `v${versionNumber} · 续接上一轮`;
  }
  return `v${versionNumber}`;
}

/** 消费来自 `/api/internal/feishu/execute` 的 NDJSON 流式事件 */
export async function consumeNdjsonStream(
  response: Response,
  onEvent: (event: FeishuInternalExecuteStreamEvent) => Promise<void> | void
): Promise<void> {
  if (!response.body) {
    throw new Error('内网执行接口未返回有效流响应体');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const drain = async (flushAll: boolean) => {
    const lines = buffer.split('\n');
    buffer = flushAll ? '' : (lines.pop() ?? '');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const ev = JSON.parse(trimmed) as FeishuInternalExecuteStreamEvent;
        await onEvent(ev);
      } catch {
        // 忽略非法行
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      buffer += decoder.decode();
      await drain(true);
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    await drain(false);
  }
}

/** 将生成的图片下载并上传至飞书换取 image_key */
export async function uploadGeneratedImagesToFeishu(
  images: FeishuImageMeta[],
  api: FeishuBotApi,
  fetchFn: typeof fetch
): Promise<FeishuImageMeta[]> {
  const result: FeishuImageMeta[] = [];
  for (const img of images) {
    const copy = { ...img };
    if (copy.status === 'succeeded' && copy.url && !copy.feishuImgKey) {
      try {
        const res = await fetchFn(copy.url);
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          const contentType = res.headers.get('content-type') || 'image/png';
          copy.feishuImgKey = await api.uploadImage(buf, `img-${copy.index}.png`, contentType);
        } else {
          logger.warn('[feishu-chat] 下载生成图片失败，跳过上传飞书', {
            index: copy.index,
            status: res.status,
          });
        }
      } catch (err) {
        // 单张转传飞书失败不影响其余图
        logger.warn('[feishu-chat] 生成图片转传飞书失败，跳过该图', {
          index: copy.index,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    result.push(copy);
  }
  return result;
}

/**
 * 将 `completed` 阶段事件交付为最终图文成功卡 / 半成功橙卡、持久化结果锚点并按私聊设置补发纯净文本气泡
 */
export async function deliverFeishuChatCompletion(input: {
  binding: UserChannelBinding;
  chatId: string;
  chatType: 'p2p' | 'group' | 'web';
  targetMessageId: string;
  shortTitle: string;
  done: Extract<FeishuInternalExecuteStreamEvent, { type: 'completed' }>;
  isImplicitRecentContinue?: boolean;
  saveToKbHint?: boolean;
  publicBaseUrl?: string | null;
  api: FeishuBotApi;
  fetchFn: typeof fetch;
  db: ChannelDbClient;
  flushCardFn?: (card: FeishuCardJson) => Promise<void>;
}): Promise<{ uploadedImages: FeishuImageMeta[]; anchorType: 'chat_result' | 'chat_partial' }> {
  const { binding, chatId, chatType, targetMessageId, shortTitle, done, api, fetchFn, db } = input;
  const finalVersionBadge = formatVersionBadge(
    done.versionNumber,
    Boolean(input.isImplicitRecentContinue)
  );
  const uploadedImages = await uploadGeneratedImagesToFeishu(done.images, api, fetchFn);
  const succeededCardImgs = uploadedImages
    .filter((img) => img.status === 'succeeded' && Boolean(img.feishuImgKey))
    .map((img) => ({ feishuImgKey: img.feishuImgKey! }));
  const failedImgItems = uploadedImages
    .filter((img) => img.status === 'failed')
    .map((img) => ({ index: img.index, reason: img.error || '生成失败' }));

  const isPartial = done.outcome === 'partial' || failedImgItems.length > 0;
  const finalCard = isPartial
    ? buildFeishuChatPartialCard({
        shortTitle,
        copyText: done.copyText,
        succeededImages: succeededCardImgs,
        failedImages:
          failedImgItems.length > 0 ? failedImgItems : [{ index: 1, reason: '生图未成功' }],
        conversationId: done.conversationId,
        versionLabel: finalVersionBadge,
        publicBaseUrl: input.publicBaseUrl,
      })
    : buildFeishuChatSuccessCard({
        shortTitle,
        copyText: done.copyText,
        images: succeededCardImgs,
        citations: done.citations,
        conversationId: done.conversationId,
        versionLabel: finalVersionBadge,
        saveToKbHint: input.saveToKbHint,
        publicBaseUrl: input.publicBaseUrl,
      });

  if (input.flushCardFn) {
    await input.flushCardFn(finalCard);
  } else {
    await api.patchCard(targetMessageId, finalCard);
  }

  const anchorType = failedImgItems.length > 0 ? 'chat_partial' : 'chat_result';
  await upsertChannelSessionAnchor(
    {
      userId: binding.userId,
      channelType: 'feishu',
      externalMessageId: targetMessageId,
      externalChatId: chatId,
      anchorType,
      conversationId: done.conversationId,
      channelMessageId: done.channelMessageId,
      payloadMeta: {
        shortTitle,
        copyText: done.copyText,
        citations: done.citations,
        generatedImages: uploadedImages,
        versionNumber: done.versionNumber,
      } as unknown as Prisma.InputJsonValue,
    },
    db
  );

  // 仅当私聊开启开关且正文属于 ≤ 600 字短文案时自动附带纯文本气泡；长文默认单卡折叠（可回「发纯文本」按需索取）
  const plainCharCount = done.copyText.replace(/\s+/g, '').length;
  if (
    chatType === 'p2p' &&
    binding.p2pPlainTextBubble &&
    done.cleanBubbleText &&
    plainCharCount <= FEISHU_AUTO_PLAIN_BUBBLE_MAX_CHARS
  ) {
    await api.replyText(targetMessageId, done.cleanBubbleText).catch(() => undefined);
  }

  return { uploadedImages, anchorType };
}
