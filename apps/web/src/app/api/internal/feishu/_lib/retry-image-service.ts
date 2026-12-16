/**
 * 飞书半成功橙卡局部补画服务（零大模型直调 Agnes 文生图，单张限重试 2 次）
 */

import {
  getUserChannelSessionAnchor,
  prisma,
  safeRecordAiUsage,
  updateUserChannelMessageAttachments,
  updateUserChannelSessionAnchor,
  type ChannelDbClient,
  type Prisma,
} from '@repo/db';
import type { FeishuImageMeta, FeishuRetryImageResponse } from '@repo/shared';
import { AGNES_IMAGE_MODEL, requestAgnesImage } from '@/lib/services/agnes-image';

const MAX_IMAGE_RETRY_ATTEMPTS = 2;

export interface RetryImageInput {
  userId: string;
  externalMessageId: string;
  imageIndex?: number | null;
  retryAllFailed?: boolean;
}

export interface RetryImageDeps {
  db?: ChannelDbClient;
  requestAgnesImageFn?: typeof requestAgnesImage;
  recordUsageFn?: typeof safeRecordAiUsage;
}

/** 处理局部补画业务流程 */
export async function executeFeishuRetryImage(
  body: RetryImageInput,
  signal: AbortSignal,
  {
    db = prisma,
    requestAgnesImageFn = requestAgnesImage,
    recordUsageFn = safeRecordAiUsage,
  }: RetryImageDeps = {}
): Promise<
  | { ok: true; data: FeishuRetryImageResponse }
  | { ok: false; status: number; code: string; error: string }
> {
  const agnesFn = requestAgnesImageFn;
  const recordUsage = recordUsageFn;

  const anchor = await getUserChannelSessionAnchor(
    body.userId,
    'feishu',
    body.externalMessageId,
    db
  );

  if (!anchor || !anchor.conversationId || !anchor.channelMessageId) {
    return {
      ok: false,
      status: 404,
      code: 'ANCHOR_NOT_FOUND',
      error: '未找到该结果卡关联的图片生成记录，无法局部补画',
    };
  }

  const meta = (
    anchor.payloadMeta && typeof anchor.payloadMeta === 'object' ? anchor.payloadMeta : {}
  ) as {
    copyText?: string;
    citations?: string[];
    generatedImages?: FeishuImageMeta[];
  };

  const currentImages: FeishuImageMeta[] = Array.isArray(meta.generatedImages)
    ? meta.generatedImages.map((img) => ({ ...img }))
    : [];

  const targetList = currentImages.filter((img) => {
    if (img.status !== 'failed') return false;
    if (body.imageIndex != null) return img.index === body.imageIndex;
    return true;
  });

  if (targetList.length === 0) {
    return {
      ok: false,
      status: 400,
      code: 'NO_FAILED_IMAGE',
      error: body.imageIndex
        ? `第 ${body.imageIndex} 张配图当前并非失败状态，无需补画`
        : '当前卡片没有需要重试的失败配图',
    };
  }

  const exhausted = targetList.find((img) => img.retryCount >= MAX_IMAGE_RETRY_ATTEMPTS);
  if (exhausted) {
    return {
      ok: false,
      status: 400,
      code: 'RETRY_LIMIT_EXCEEDED',
      error: `第 ${exhausted.index} 张配图已达局部重绘上限（最多 ${MAX_IMAGE_RETRY_ATTEMPTS} 次），请修改描述后发起新一轮生成`,
    };
  }

  for (const target of targetList) {
    target.retryCount += 1;
    try {
      const generated = await agnesFn(
        {
          prompt: target.prompt,
          size: target.size || '1024x1024',
        },
        signal
      );
      target.status = 'succeeded';
      target.url = generated.url;
      delete target.error;

      await recordUsage({
        userId: body.userId,
        feature: 'image',
        action: 'image-generate',
        provider: 'agnes',
        model: AGNES_IMAGE_MODEL,
        requestId: `feishu_retry_${anchor.id}_${target.index}_${target.retryCount}`,
        status: 'success',
        meterType: 'image_task',
        usage: {
          inputTokens: null,
          outputTokens: null,
          totalTokens: null,
          cachedTokens: null,
          reasoningTokens: null,
          taskCount: 1,
        },
        metadata: {
          source: 'feishu_partial_retry',
          imageIndex: target.index,
        },
      });
    } catch (err) {
      target.status = 'failed';
      target.error = err instanceof Error ? err.message : '补画请求失败';
    }
  }

  const anyStillFailed = currentImages.some((img) => img.status === 'failed');
  const outcome: 'success' | 'partial' = anyStillFailed ? 'partial' : 'success';

  await updateUserChannelMessageAttachments(
    body.userId,
    anchor.channelMessageId,
    currentImages as unknown as Prisma.InputJsonValue,
    db
  );

  await updateUserChannelSessionAnchor(
    body.userId,
    anchor.id,
    {
      anchorType: outcome === 'success' ? 'chat_result' : 'chat_partial',
      payloadMeta: {
        ...meta,
        generatedImages: currentImages,
      } as unknown as Prisma.InputJsonValue,
    },
    db
  );

  return {
    ok: true,
    data: {
      conversationId: anchor.conversationId,
      channelMessageId: anchor.channelMessageId,
      copyText: meta.copyText || '',
      images: currentImages,
      citations: Array.isArray(meta.citations) ? meta.citations : [],
      outcome,
    },
  };
}
