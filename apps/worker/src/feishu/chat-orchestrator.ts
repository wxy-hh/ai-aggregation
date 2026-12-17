/**
 * 飞书复合图文对话编排与半成功局部补画处理器（R2 / R4 / R6 / R8 / R15，PRD-06）
 */

import { logger } from '@repo/logger';
import {
  buildFeishuChatCopyReadyCard,
  buildFeishuChatFailedCard,
  buildFeishuChatPartialCard,
  buildFeishuChatPendingCard,
  buildFeishuChatSuccessCard,
  deriveSourceFormat,
  FEISHU_AUTO_PLAIN_BUBBLE_MAX_CHARS,
  resolveChannelSessionMount,
  type FeishuCardJson,
  type FeishuImageMeta,
  type FeishuInternalExecuteStreamEvent,
  type FeishuRetryImageResponse,
  type FeishuRouteDecision,
} from '@repo/shared';
import { validateUrlLiteral } from '@repo/shared/server';
import {
  findLatestCompletedP2pConversation,
  getUserChannelSessionAnchor,
  prisma,
  updateUserChannelSessionAnchor,
  upsertChannelSessionAnchor,
  type ChannelDbClient,
  type Prisma,
  type UserChannelBinding,
} from '@repo/db';
import { analyzeImageWithVision } from '@repo/providers';
import { parseDocument } from '../workers/rag-index/parser';
import {
  fetchAndExtractWebArticle,
  WebArticleHttpError,
} from '../workers/rag-index/web-article-fetcher';
import {
  executeFeishuIngestBundle,
  extractMergeForwardImageDescriptions,
  formatMergeForwardMarkdown,
  type FeishuIngestDeps,
} from './ingest-service';
import type { FeishuBotApi, FeishuMergedSubMessage, FeishuMessageBundle } from './types';

const FEISHU_CARD_MIN_PATCH_INTERVAL_MS = 1500;
const MAX_INLINE_CONTEXT_CHARS = 8000;

/** 解析 Web 内网执行地址：优先显式注入，其次 WEB_INTERNAL_URL / BILLING_API_URL / WEB_PORT */
function resolveWebInternalUrl(explicitUrl?: string): string {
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

export interface FeishuChatOrchestratorDeps extends FeishuIngestDeps {
  db?: ChannelDbClient;
  fetchFn?: typeof fetch;
  webInternalUrl?: string;
  internalSecret?: string;
  minPatchIntervalMs?: number;
  parseDocumentFn?: typeof parseDocument;
  onBackgroundIngest?: (targetRoute?: FeishuRouteDecision) => Promise<void>;
}

function deriveShortTitle(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '图文创作任务';
  return cleaned.length > 18 ? `${cleaned.slice(0, 17)}…` : cleaned;
}

/** 构造版本标签（如 v2 或 v2 · 续接上一轮） */
function formatVersionBadge(
  versionNumber: number,
  isImplicitRecentContinue: boolean
): string | undefined {
  if (versionNumber <= 1 && !isImplicitRecentContinue) return undefined;
  if (isImplicitRecentContinue) {
    return `v${versionNumber} · 续接上一轮`;
  }
  return `v${versionNumber}`;
}

/** 节流卡片原位更新控制器（确保相邻两次 PATCH 间隔 >= minIntervalMs，终态强制刷新） */
class ThrottledCardPatcher {
  private lastPatchedAt = 0;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private queuedCard: FeishuCardJson | null = null;

  constructor(
    private readonly messageId: string,
    private readonly api: FeishuBotApi,
    private readonly minIntervalMs: number
  ) {}

  schedule(card: FeishuCardJson): void {
    const elapsed = Date.now() - this.lastPatchedAt;
    if (this.lastPatchedAt === 0 || elapsed >= this.minIntervalMs) {
      this.queuedCard = null;
      if (this.pendingTimer) {
        clearTimeout(this.pendingTimer);
        this.pendingTimer = null;
      }
      this.lastPatchedAt = Date.now();
      void this.api.patchCard(this.messageId, card).catch(() => undefined);
      return;
    }

    this.queuedCard = card;
    if (!this.pendingTimer) {
      const waitMs = this.minIntervalMs - elapsed;
      this.pendingTimer = setTimeout(() => {
        this.pendingTimer = null;
        if (this.queuedCard) {
          const next = this.queuedCard;
          this.queuedCard = null;
          this.lastPatchedAt = Date.now();
          void this.api.patchCard(this.messageId, next).catch(() => undefined);
        }
      }, waitMs);
    }
  }

  async flushTerminal(card: FeishuCardJson): Promise<void> {
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    this.queuedCard = null;
    const elapsed = Date.now() - this.lastPatchedAt;
    if (this.lastPatchedAt > 0 && elapsed < this.minIntervalMs) {
      await new Promise((r) => setTimeout(r, this.minIntervalMs - elapsed));
    }
    this.lastPatchedAt = Date.now();
    await this.api.patchCard(this.messageId, card);
  }

  dispose(): void {
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
  }
}

/** 预处理 R2/R4/R6/R8 附带媒体，生成注入模型上下文的前置文本 */
async function buildPreprocessedContextPrompt(input: {
  binding: UserChannelBinding;
  bundle: FeishuMessageBundle;
  route: FeishuRouteDecision;
  api: FeishuBotApi;
  deps: FeishuChatOrchestratorDeps;
}): Promise<{ userPrompt: string; saveToKbHint: boolean }> {
  const { binding, bundle, route, api, deps } = input;
  const parseDocFn = deps.parseDocumentFn ?? parseDocument;
  const analyzeVisionFn = deps.analyzeVisionFn ?? analyzeImageWithVision;

  const contextParts: string[] = [];
  let saveToKbHint = false;

  const triggerBackgroundIngest = (
    targetRoute: FeishuRouteDecision,
    preExtractedMergeForward?: {
      children: FeishuMergedSubMessage[];
      visionDescMap: Map<string, string>;
    }
  ) => {
    const bgIngest =
      deps.onBackgroundIngest !== undefined
        ? () => deps.onBackgroundIngest!(targetRoute)
        : () =>
            executeFeishuIngestBundle({
              binding,
              bundle,
              route: targetRoute,
              api,
              deps,
              preExtractedMergeForward,
            });
    void bgIngest().catch((err) => {
      logger.warn('[feishu-chat] 复合对话后台同步入库失败', {
        rule: targetRoute.rule,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  };

  // R2：文件 + 动作词（同步解析正文挂上下文，同时后台触发入默认库）
  if (route.rule === 'R2' && bundle.fileMessages.length > 0) {
    const fileMsg = bundle.fileMessages[0]!;
    const fileName = fileMsg.fileName || '附件文档.txt';
    try {
      const dl = await api.downloadMessageResource(fileMsg.messageId, fileMsg.fileKey!, 'file');
      const sourceFormat = deriveSourceFormat({ sourceType: 'file', storageKey: fileName });
      const parsed = await parseDocFn(dl.buffer, fileName, sourceFormat);
      const rawText = parsed.fullMarkdown || parsed.map((c) => c.content).join('\n\n');
      contextParts.push(
        `【附带文件《${fileName}》提纯正文】：\n${rawText.slice(0, MAX_INLINE_CONTEXT_CHARS)}`
      );
    } catch (err) {
      contextParts.push(
        `【附带文件《${fileName}》解析提示】：文件读取失败（${
          err instanceof Error ? err.message : '格式不支持'
        }）`
      );
    }

    // 异步不阻塞后台入库（不占用本轮回复延迟）
    triggerBackgroundIngest({ ...route, rule: 'R1', category: 'ingest_file' });
  }

  // R4：图片 + 问答/风格参考重绘指令（显式「并存进知识库」时后台同步入库）
  if (route.rule === 'R4' && bundle.imageMessages.length > 0) {
    for (let idx = 0; idx < Math.min(bundle.imageMessages.length, 3); idx++) {
      const img = bundle.imageMessages[idx]!;
      try {
        const dl = await api.downloadMessageResource(img.messageId, img.imageKey, 'image');
        const vision = await analyzeVisionFn({
          imageBuffer: dl.buffer,
          mimeType: dl.contentType || 'image/png',
          userPrompt: route.strippedText,
        });
        contextParts.push(
          `【入站图片 ${idx + 1} 视觉理解】：\n${vision.markdown}`
        );
      } catch (err) {
        contextParts.push(
          `【入站图片 ${idx + 1} 理解异常】：${
            err instanceof Error ? err.message : '视觉模型暂不可用'
          }`
        );
      }
    }

    if (route.isInImageTextEditRequest) {
      contextParts.push(
        '【重要能力边界说明】：当前系统暂不支持在原图上像素级局部修改文字，仅支持基于上述视觉构图/风格特征重新绘制新参考图（如需修改原图文字，请诚实向用户说明该边界并给出风格重绘替代方案）。'
      );
    }

    if (route.alsoIngestInBackground) {
      triggerBackgroundIngest({ ...route, rule: 'R3', category: 'ingest_image' });
    }
  }

  // R6：网页链接 + 动作词（抓取正文注入上下文，显式附带「并入库」时后台入库）
  if (route.rule === 'R6' && route.urls.length > 0) {
    saveToKbHint = !route.alsoIngestInBackground;
    for (const url of route.urls.slice(0, 2)) {
      const guard = validateUrlLiteral(url);
      if (!guard.ok) {
        contextParts.push(`【网页 ${url} 抓取被安全拦截】：${guard.reason}`);
        continue;
      }
      try {
        const extracted = await fetchAndExtractWebArticle(url, {
          guardedFetchFn: deps.guardedFetchFn,
          extractHtmlFn: deps.extractHtmlFn,
          fallbackFetchFn: deps.fallbackFetchFn,
          enableFallback: deps.enableUrlFallback,
          analyzeVisionFn,
        });
        contextParts.push(
          `【网页《${extracted.title}》（${url}）提纯正文】：\n${extracted.markdown.slice(
            0,
            MAX_INLINE_CONTEXT_CHARS
          )}`
        );
      } catch (err) {
        if (err instanceof WebArticleHttpError) {
          contextParts.push(`【网页 ${url} 返回 HTTP ${err.status}，无法读取正文】`);
        } else {
          contextParts.push(
            `【网页 ${url} 抓取失败】：${err instanceof Error ? err.message : '网络超时'}`
          );
        }
      }
    }

    if (route.alsoIngestInBackground) {
      triggerBackgroundIngest({ ...route, rule: 'R5', category: 'ingest_url' });
    }
  }

  // R8：合并转发 + 提炼指令（提取内嵌图片视觉描述注入上下文，显式附带「并入库」时复用结果后台入库）
  if (route.rule === 'R8' && bundle.mergeForwardMessageIds.length > 0) {
    saveToKbHint = !route.alsoIngestInBackground;
    const children = await api.getMergeForwardChildren(bundle.mergeForwardMessageIds[0]!);
    if (children.length > 0) {
      const visionDescMap = await extractMergeForwardImageDescriptions({
        children,
        binding,
        api,
        redis: deps.redis,
        analyzeVisionFn,
        visionDailyLimit: deps.visionDailyLimit,
      });
      const md = formatMergeForwardMarkdown(children, visionDescMap);
      contextParts.push(`【合并转发聊天记录】：\n${md.slice(0, MAX_INLINE_CONTEXT_CHARS)}`);

      if (route.alsoIngestInBackground) {
        triggerBackgroundIngest(
          { ...route, rule: 'R7', category: 'ingest_merge_forward' },
          { children, visionDescMap }
        );
      }
    }
  }

  const userTask = route.strippedText || bundle.combinedText || '请根据以上材料回答。';
  const combined =
    contextParts.length > 0
      ? `${contextParts.join('\n\n')}\n\n【用户指令】：\n${userTask}`
      : userTask;

  return { userPrompt: combined, saveToKbHint };
}

/** 消费 NDJSON 响应流 */
async function consumeNdjsonStream(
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
async function uploadGeneratedImagesToFeishu(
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

/** 执行复合图文对话编排（R2/R4/R6/R8/R15） */
export async function executeFeishuCompositeChat(input: {
  binding: UserChannelBinding;
  bundle: FeishuMessageBundle;
  route: FeishuRouteDecision;
  api: FeishuBotApi;
  deps?: FeishuChatOrchestratorDeps;
  overrideConversationId?: string | null;
}): Promise<{ conversationId: string | null }> {
  const { binding, bundle, route, api } = input;
  const deps = input.deps ?? {};
  const db = deps.db ?? prisma;
  const fetchFn = deps.fetchFn ?? fetch;
  const webInternalUrl = resolveWebInternalUrl(deps.webInternalUrl);
  const internalSecret = deps.internalSecret ?? process.env.INTERNAL_CHANNEL_SECRET ?? '';
  const publicBaseUrl = deps.publicBaseUrl ?? process.env.NEXT_PUBLIC_APP_URL ?? null;
  const minPatchIntervalMs = deps.minPatchIntervalMs ?? FEISHU_CARD_MIN_PATCH_INTERVAL_MS;

  // 1. 解析会话挂载真值表（除非外层队列已强指定 conversationId）
  let targetConversationId: string | null = input.overrideConversationId ?? null;
  let isImplicitRecentContinue = false;
  let expectedNextVersion = 1;

  if (!targetConversationId) {
    let referencedConversationId: string | null = null;
    if (bundle.parentId) {
      const refAnchor = await getUserChannelSessionAnchor(
        binding.userId,
        'feishu',
        bundle.parentId,
        db
      );
      referencedConversationId = refAnchor?.conversationId ?? null;
    }

    const latestP2p =
      bundle.chatType === 'p2p'
        ? await findLatestCompletedP2pConversation(binding.userId, 'feishu', bundle.chatId, db)
        : null;

    const mount = resolveChannelSessionMount({
      chatType: bundle.chatType,
      senderOpenId: binding.externalUserId ?? bundle.senderOpenId,
      bindingExternalUserId: binding.externalUserId,
      text: route.strippedText || bundle.combinedText,
      nowMs: Date.now(),
      referencedConversationId,
      latestP2pConversation: latestP2p
        ? {
            id: latestP2p.id,
            lastCompletedAtMs: latestP2p.lastCompletedAt?.getTime() ?? null,
            latestVersionNumber: latestP2p.version,
          }
        : null,
    });

    targetConversationId = mount.conversationId;
    isImplicitRecentContinue = mount.isImplicitRecentContinue;
    if (targetConversationId && latestP2p && latestP2p.id === targetConversationId) {
      expectedNextVersion = latestP2p.version + 1;
    } else if (targetConversationId) {
      const existingConv = await db.channelConversation.findFirst({
        where: { id: targetConversationId, userId: binding.userId },
        select: { version: true },
      });
      expectedNextVersion = (existingConv?.version ?? 1) + 1;
    }
  }

  const shortTitle = deriveShortTitle(route.strippedText || bundle.combinedText);
  const versionBadge = formatVersionBadge(expectedNextVersion, isImplicitRecentContinue);

  // 2. 1 秒内回复阶段 1 接单蓝卡（每次回复均发新消息卡片，保留历史对比）
  const pendingCardReply = await api.replyCard(
    bundle.primaryMessageId,
    buildFeishuChatPendingCard({
      shortTitle,
      versionLabel: versionBadge,
    })
  );
  const patcher = new ThrottledCardPatcher(pendingCardReply.messageId, api, minPatchIntervalMs);

  let resolvedConversationId: string | null = targetConversationId;

  try {
    // 3. 准备前置上下文（R2/R4/R6/R8）
    const { userPrompt, saveToKbHint } = await buildPreprocessedContextPrompt({
      binding,
      bundle,
      route,
      api,
      deps,
    });

    const response = await fetchFn(`${webInternalUrl}/api/internal/feishu/execute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${internalSecret}`,
      },
      body: JSON.stringify({
        userId: binding.userId,
        conversationId: targetConversationId,
        externalChatId: bundle.chatId,
        chatType: bundle.chatType,
        isImplicitRecentContinue,
        userDisplayText: bundle.combinedText || shortTitle,
        messages: [{ role: 'user', content: userPrompt }],
      }),
    });

    if (!response.ok) {
      const errBody = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
      const reason =
        errBody.error ||
        (response.status === 402
          ? '账户可用额度不足，无法运行图文工具链（请先前往 Web 工作台充值）'
          : response.status === 429
            ? '同时运行中的智能体任务已达上限，请稍后再试'
            : `内网执行服务返回异常（HTTP ${response.status}）`);

      await patcher.flushTerminal(
        buildFeishuChatFailedCard({
          shortTitle,
          reason,
        })
      );
      return { conversationId: targetConversationId };
    }

    let completedEvent: Extract<FeishuInternalExecuteStreamEvent, { type: 'completed' }> | null =
      null;
    let failedEvent: Extract<FeishuInternalExecuteStreamEvent, { type: 'failed' }> | null = null;

    await consumeNdjsonStream(response, (ev) => {
      if (ev.type === 'stage_copy_ready') {
        patcher.schedule(
          buildFeishuChatCopyReadyCard({
            shortTitle,
            copyText: ev.copyText,
            expectedImageCount: ev.expectedImageCount,
            versionLabel: versionBadge,
          })
        );
      } else if (ev.type === 'completed') {
        completedEvent = ev;
        resolvedConversationId = ev.conversationId;
      } else if (ev.type === 'failed') {
        failedEvent = ev;
      }
    });

    if (failedEvent || !completedEvent) {
      const f = failedEvent as Extract<FeishuInternalExecuteStreamEvent, { type: 'failed' }> | null;
      await patcher.flushTerminal(
        buildFeishuChatFailedCard({
          shortTitle,
          reason: f?.message || '任务未能产出有效内容',
        })
      );
      return { conversationId: resolvedConversationId };
    }

    const done = completedEvent as Extract<FeishuInternalExecuteStreamEvent, { type: 'completed' }>;
    const finalVersionBadge = formatVersionBadge(done.versionNumber, isImplicitRecentContinue);

    // 上传成功生成图换取飞书 image_key
    const uploadedImages = await uploadGeneratedImagesToFeishu(done.images, api, fetchFn);
    const succeededCardImgs = uploadedImages
      .filter((img) => img.status === 'succeeded' && Boolean(img.feishuImgKey))
      .map((img) => ({ feishuImgKey: img.feishuImgKey! }));
    const failedImgItems = uploadedImages
      .filter((img) => img.status === 'failed')
      .map((img) => ({ index: img.index, reason: img.error || '生成失败' }));

    if (done.outcome === 'partial' || failedImgItems.length > 0) {
      await patcher.flushTerminal(
        buildFeishuChatPartialCard({
          shortTitle,
          copyText: done.copyText,
          succeededImages: succeededCardImgs,
          failedImages:
            failedImgItems.length > 0
              ? failedImgItems
              : [{ index: 1, reason: '生图未成功' }],
          conversationId: done.conversationId,
          versionLabel: finalVersionBadge,
          publicBaseUrl,
        })
      );
    } else {
      await patcher.flushTerminal(
        buildFeishuChatSuccessCard({
          shortTitle,
          copyText: done.copyText,
          images: succeededCardImgs,
          citations: done.citations,
          conversationId: done.conversationId,
          versionLabel: finalVersionBadge,
          saveToKbHint,
          publicBaseUrl,
        })
      );
    }

    await upsertChannelSessionAnchor(
      {
        userId: binding.userId,
        channelType: 'feishu',
        externalMessageId: pendingCardReply.messageId,
        externalChatId: bundle.chatId,
        anchorType: failedImgItems.length > 0 ? 'chat_partial' : 'chat_result',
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
      bundle.chatType === 'p2p' &&
      binding.p2pPlainTextBubble &&
      done.cleanBubbleText &&
      plainCharCount <= FEISHU_AUTO_PLAIN_BUBBLE_MAX_CHARS
    ) {
      await api.replyText(pendingCardReply.messageId, done.cleanBubbleText).catch(() => undefined);
    }

    return { conversationId: done.conversationId };
  } catch (err) {
    await patcher
      .flushTerminal(
        buildFeishuChatFailedCard({
          shortTitle,
          reason: err instanceof Error ? err.message : '执行过程异常中断',
        })
      )
      .catch(() => undefined);
    return { conversationId: resolvedConversationId };
  } finally {
    patcher.dispose();
  }
}

/** 处理阶段 3B 半成功橙卡「补画第 N 张 / 重新配图」局部重绘（零大模型直调） */
export async function handleFeishuPartialImageRetry(input: {
  binding: UserChannelBinding;
  bundle: FeishuMessageBundle;
  anchorExternalMessageId: string;
  imageIndex: number | null;
  retryAllFailed: boolean;
  api: FeishuBotApi;
  deps?: FeishuChatOrchestratorDeps;
}): Promise<void> {
  const { binding, bundle, anchorExternalMessageId, imageIndex, retryAllFailed, api } = input;
  const deps = input.deps ?? {};
  const db = deps.db ?? prisma;
  const fetchFn = deps.fetchFn ?? fetch;
  const webInternalUrl = resolveWebInternalUrl(deps.webInternalUrl);
  const internalSecret = deps.internalSecret ?? process.env.INTERNAL_CHANNEL_SECRET ?? '';
  const publicBaseUrl = deps.publicBaseUrl ?? process.env.NEXT_PUBLIC_APP_URL ?? null;

  const anchor = await getUserChannelSessionAnchor(
    binding.userId,
    'feishu',
    anchorExternalMessageId,
    db
  );
  if (!anchor) {
    await api.replyText(bundle.primaryMessageId, '未找到对应的半成功卡片记录，无法补画。');
    return;
  }

  const res = await fetchFn(`${webInternalUrl}/api/internal/feishu/retry-image`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${internalSecret}`,
    },
    body: JSON.stringify({
      userId: binding.userId,
      externalMessageId: anchorExternalMessageId,
      imageIndex,
      retryAllFailed,
    }),
  });

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    await api.replyText(bundle.primaryMessageId, err.error || '局部补画未成功，请稍后再试。');
    return;
  }

  const data = (await res.json()) as FeishuRetryImageResponse;
  const uploadedImages = await uploadGeneratedImagesToFeishu(data.images, api, fetchFn);
  const anchorMeta = (anchor.payloadMeta ?? {}) as {
    shortTitle?: string;
    versionNumber?: number;
  };

  await updateUserChannelSessionAnchor(
    binding.userId,
    anchor.id,
    {
      anchorType: data.outcome === 'success' ? 'chat_result' : 'chat_partial',
      payloadMeta: {
        ...anchorMeta,
        copyText: data.copyText,
        citations: data.citations,
        generatedImages: uploadedImages,
      } as unknown as Prisma.InputJsonValue,
    },
    db
  );

  const succeededImgs = uploadedImages
    .filter((i) => i.status === 'succeeded' && Boolean(i.feishuImgKey))
    .map((i) => ({ feishuImgKey: i.feishuImgKey! }));
  const failedImgs = uploadedImages
    .filter((i) => i.status === 'failed')
    .map((i) => ({ index: i.index, reason: i.error || '生成失败' }));

  const shortTitle = anchorMeta.shortTitle || deriveShortTitle(data.copyText);
  const versionBadge =
    anchorMeta.versionNumber && anchorMeta.versionNumber > 1
      ? `v${anchorMeta.versionNumber}`
      : undefined;

  if (failedImgs.length === 0) {
    await api.patchCard(
      anchorExternalMessageId,
      buildFeishuChatSuccessCard({
        shortTitle,
        copyText: data.copyText,
        images: succeededImgs,
        citations: data.citations,
        conversationId: data.conversationId,
        versionLabel: versionBadge,
        publicBaseUrl,
      })
    );
  } else {
    await api.patchCard(
      anchorExternalMessageId,
      buildFeishuChatPartialCard({
        shortTitle,
        copyText: data.copyText,
        succeededImages: succeededImgs,
        failedImages: failedImgs,
        conversationId: data.conversationId,
        versionLabel: versionBadge,
        publicBaseUrl,
      })
    );
  }
}
