/**
 * 飞书随手转发知识库入库服务（R1 / R3 / R5 / R7 / R9 / R10 / R11，PRD-06）
 *
 * 全流程：
 * - 入库不扣除对话 QuotaAccount（仅图片视觉提纯受每日 30 张 Redis 频控限制）；
 * - 优先命中模糊匹配 ≥0.8 的目标库，未命中则经 DefaultKbSelfHealing 回退最近活跃库或懒创建「飞书收件箱」；
 * - 1 秒内回复接单蓝卡并写入 ChannelSessionAnchor，完成切片向量化后原位 PATCH 绿卡并刷新绑定 lastSyncAt。
 */

import { createHash, randomUUID } from 'node:crypto';
import type { Prisma, UserChannelBinding } from '@repo/db';
import {
  buildFeishuIngestDedupCard,
  buildFeishuIngestFailedCard,
  buildFeishuIngestPendingCard,
  buildFeishuIngestSuccessCard,
  buildFeishuMarkdownStorageKey,
  buildFileStorageKey,
  buildUrlStorageKey,
  RAG_CAPACITY_LIMITS,
  validateRagDocument,
  type FeishuRouteDecision,
  type IngestFailCategory,
} from '@repo/shared';
import { guardedFetch, SsrfSecurityError, validateUrlLiteral } from '@repo/shared/server';
import {
  enqueueStorageReclaimTasks,
  findDuplicateUserDocument,
  getUserChannelSessionAnchor,
  prisma,
  resolveOrCreateDefaultKnowledgeBase,
  updateUserChannelBindingConfig,
  upsertChannelSessionAnchor,
  type ChannelDbClient,
} from '@repo/db';
import { analyzeImageWithVision } from '@repo/providers';
import { createStorageProvider, type StorageProvider } from '@repo/storage';
import {
  processRagIndexJob,
  type ProcessRagIndexDependencies,
} from '../workers/rag-index/processor';
import { extractContentFromHtml, type WebArticlePlatform } from '../workers/rag-index/html-extractor';
import { fetchAndExtractWebArticle } from '../workers/rag-index/web-article-fetcher';
import { mirrorArticleImagesToStorage } from '../workers/rag-index/article-image-mirror';
import { DocumentParseError } from '../workers/rag-index/parser';
import type { FeishuBotApi, FeishuMessageBundle, FeishuMergedSubMessage } from './types';

const DEFAULT_VISION_DAILY_LIMIT = 30;
const FEISHU_RESCUE_TTL_SECONDS = 300;

export interface FeishuRescueSlotPayload {
  userId: string;
  chatId: string;
  sourceUrl: string;
  kbId: string;
  kbName: string;
  createdAt: number;
}

export interface FeishuRedisLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ...args: unknown[]): Promise<unknown>;
  del(key: string): Promise<unknown>;
  incrby(key: string, increment: number): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
}

export interface FeishuIngestDeps {
  db?: ChannelDbClient;
  storage?: StorageProvider;
  redis?: FeishuRedisLike | null;
  processRagIndexFn?: typeof processRagIndexJob;
  ragProcessorDeps?: ProcessRagIndexDependencies;
  analyzeVisionFn?: typeof analyzeImageWithVision;
  guardedFetchFn?: typeof guardedFetch;
  extractHtmlFn?: typeof extractContentFromHtml;
  fallbackFetchFn?: typeof fetch;
  enableUrlFallback?: boolean;
  enableImageMirror?: boolean;
  publicBaseUrl?: string | null;
  visionDailyLimit?: number;
}

interface TargetKbResolution {
  kbId: string;
  kbName: string;
  fallbackNotice: string | null;
}

function sha256Hex(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** 从 Markdown 正文中提取干净纯文本摘要，避免飞书绿卡露出原始图片链接或排版标记 */
export function extractPlainSummarySnippet(
  markdown: string,
  fallback = '已完成正文提取与切片索引。'
): string {
  const stripped = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}|>+|\*|-|\d+\.)\s+/gm, '')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped) return fallback;
  return stripped.slice(0, 110);
}

function formatDaysAgoLabel(createdAt: Date): string {
  const diffDays = Math.floor((Date.now() - createdAt.getTime()) / (24 * 60 * 60 * 1000));
  if (diffDays <= 0) return '今天';
  if (diffDays === 1) return '昨天';
  return `${diffDays} 天前`;
}

function buildRescueSlotKey(userId: string, chatId: string): string {
  return `feishu:rescue:${userId}:${chatId}`;
}

function buildVisionDailyKey(userId: string): string {
  const day = new Date().toISOString().slice(0, 10);
  return `feishu:vision:daily:${userId}:${day}`;
}

/** 写入或消费 5 分钟反爬补救槽 */
async function saveFeishuRescueSlot(
  redis: FeishuRedisLike | null | undefined,
  payload: FeishuRescueSlotPayload
): Promise<void> {
  if (!redis) return;
  await redis.set(
    buildRescueSlotKey(payload.userId, payload.chatId),
    JSON.stringify(payload),
    'EX',
    FEISHU_RESCUE_TTL_SECONDS
  );
}

export async function peekFeishuRescueSlot(
  redis: FeishuRedisLike | null | undefined,
  userId: string,
  chatId: string
): Promise<FeishuRescueSlotPayload | null> {
  if (!redis) return null;
  const raw = await redis.get(buildRescueSlotKey(userId, chatId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as FeishuRescueSlotPayload;
  } catch {
    return null;
  }
}

async function consumeFeishuRescueSlot(
  redis: FeishuRedisLike | null | undefined,
  userId: string,
  chatId: string
): Promise<FeishuRescueSlotPayload | null> {
  const slot = await peekFeishuRescueSlot(redis, userId, chatId);
  if (slot && redis) {
    await redis.del(buildRescueSlotKey(userId, chatId)).catch(() => undefined);
  }
  return slot;
}

/** 检查并扣减用户每日视觉提取限额（默认 30 张/天） */
async function checkAndConsumeVisionQuota(
  redis: FeishuRedisLike | null | undefined,
  userId: string,
  imageCount: number,
  dailyLimit: number
): Promise<{ allowed: boolean; current: number }> {
  if (!redis || imageCount <= 0) {
    return { allowed: true, current: imageCount };
  }
  const key = buildVisionDailyKey(userId);
  const currentRaw = await redis.get(key);
  const current = currentRaw ? Number.parseInt(currentRaw, 10) || 0 : 0;
  if (current + imageCount > dailyLimit) {
    return { allowed: false, current };
  }
  const next = await redis.incrby(key, imageCount);
  if (next === imageCount) {
    await redis.expire(key, 86_400);
  }
  return { allowed: true, current: next };
}

/** 识别网页抓取或飞书云文档失败根因（R5 / 4 类根因分级） */
export function classifyUrlFetchFailure(
  url: string,
  error: unknown
): { category: IngestFailCategory; reasonDetail: string } {
  const lowerUrl = url.toLowerCase();
  if (
    /feishu\.cn\/(docx|docs|wiki|sheets|base)/i.test(lowerUrl) ||
    /larksuite\.com\/(docx|docs|wiki|sheets|base)/i.test(lowerUrl)
  ) {
    return {
      category: 'feishu_doc_no_permission',
      reasonDetail: '飞书云文档需要授权或仅对组织内可见',
    };
  }

  if (error instanceof SsrfSecurityError) {
    return {
      category: 'anti_crawl',
      reasonDetail: error.message || '目标网址被安全策略拦截',
    };
  }

  const msg = error instanceof Error ? error.message : String(error);
  if (
    /401|403|429|验证码|登录|反爬|安全验证|环境异常|HTTP 403|HTTP 401/i.test(msg)
  ) {
    let host = '目标网站';
    try {
      host = new URL(url).hostname;
    } catch {
      // 忽略解析失败
    }
    return {
      category: 'anti_crawl',
      reasonDetail: `${host} 触发了访问限制或登录验证（${msg.slice(0, 80)}）`,
    };
  }

  if (error instanceof DocumentParseError) {
    return {
      category: 'anti_crawl',
      reasonDetail: error.message,
    };
  }

  return {
    category: 'anti_crawl',
    reasonDetail: msg.slice(0, 100) || '网页抓取未成功',
  };
}

/** 提取合并转发消息树中的内嵌图片视觉描述（供 R7 入库与 R8 提炼复用，受日视觉频控约束） */
export async function extractMergeForwardImageDescriptions(input: {
  children: FeishuMergedSubMessage[];
  binding: Pick<UserChannelBinding, 'userId'>;
  api: FeishuBotApi;
  redis?: FeishuRedisLike | null;
  analyzeVisionFn?: typeof analyzeImageWithVision;
  visionDailyLimit?: number;
  maxImages?: number;
}): Promise<Map<string, string>> {
  const visionDescMap = new Map<string, string>();
  const maxImages = input.maxImages ?? 5;
  const analyzeVisionFn = input.analyzeVisionFn ?? analyzeImageWithVision;
  const visionDailyLimit =
    input.visionDailyLimit ??
    (Number(process.env.FEISHU_VISION_DAILY_LIMIT) || DEFAULT_VISION_DAILY_LIMIT);

  const imageTargets: Array<{ messageId: string; imageKey: string }> = [];
  for (const child of input.children) {
    if (child.msgType !== 'image' || !child.id) continue;
    try {
      const p = JSON.parse(child.content || '{}') as { image_key?: string };
      if (p.image_key) {
        imageTargets.push({ messageId: child.id, imageKey: p.image_key });
      }
    } catch {
      // 忽略非法 JSON 子消息体
    }
    if (imageTargets.length >= maxImages) break;
  }

  if (imageTargets.length === 0) {
    return visionDescMap;
  }

  const quota = await checkAndConsumeVisionQuota(
    input.redis,
    input.binding.userId,
    imageTargets.length,
    visionDailyLimit
  );
  if (!quota.allowed) {
    return visionDescMap;
  }

  for (const target of imageTargets) {
    try {
      const dl = await input.api.downloadMessageResource(
        target.messageId,
        target.imageKey,
        'image'
      );
      const vision = await analyzeVisionFn({
        imageBuffer: dl.buffer,
        mimeType: dl.contentType || 'image/png',
      });
      const desc = vision.summary || vision.markdown;
      if (desc) {
        visionDescMap.set(target.imageKey, desc);
      }
    } catch {
      // 单张子图理解失败不阻断整体合并转发处理
    }
  }

  return visionDescMap;
}

/** 将合并转发子消息树格式化为结构化 Markdown */
export function formatMergeForwardMarkdown(
  items: FeishuMergedSubMessage[],
  visionDescriptions: Map<string, string>
): string {
  const lines: string[] = ['# 飞书合并转发聊天记录', ''];
  for (const item of items) {
    let bodyText = '';
    try {
      const parsed = JSON.parse(item.content || '{}') as Record<string, unknown>;
      if (item.msgType === 'text' && typeof parsed.text === 'string') {
        bodyText = parsed.text;
      } else if (item.msgType === 'image' && typeof parsed.image_key === 'string') {
        const desc = visionDescriptions.get(parsed.image_key);
        bodyText = desc ? `[图片理解]\n${desc}` : '[图片]';
      } else if (item.msgType === 'file' && typeof parsed.file_name === 'string') {
        bodyText = `[文件：${parsed.file_name}]`;
      } else {
        bodyText = item.content || `[${item.msgType}]`;
      }
    } catch {
      bodyText = item.content || `[${item.msgType}]`;
    }

    const speaker = item.senderName ? `**${item.senderName}**` : '**成员**';
    lines.push(`- ${speaker}：${bodyText}`);
  }
  return lines.join('\n');
}

/** 从 URL 文本生成简洁文档名称 */
function deriveTitleFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const tail = parsed.pathname.split('/').filter(Boolean).pop();
    return tail ? `${parsed.hostname}-${tail.slice(0, 24)}.md` : `${parsed.hostname}-网页文章.md`;
  } catch {
    return '网页文章.md';
  }
}

/** 执行单个入库流（含接单蓝卡、内容拉取/视觉提纯/索引、防重与结果回执） */
export async function executeFeishuIngestBundle(input: {
  binding: UserChannelBinding;
  bundle: FeishuMessageBundle;
  route: FeishuRouteDecision;
  api: FeishuBotApi;
  deps?: FeishuIngestDeps;
  replyAnchor?: Awaited<ReturnType<typeof getUserChannelSessionAnchor>> | null;
  preExtractedMergeForward?: {
    children: FeishuMergedSubMessage[];
    visionDescMap: Map<string, string>;
  };
}): Promise<void> {
  const { binding, bundle, route, api } = input;
  const deps = input.deps ?? {};
  const db = deps.db ?? prisma;
  const storage = deps.storage ?? createStorageProvider();
  const processRagFn = deps.processRagIndexFn ?? processRagIndexJob;
  const analyzeVisionFn = deps.analyzeVisionFn ?? analyzeImageWithVision;
  const publicBaseUrl = deps.publicBaseUrl ?? process.env.NEXT_PUBLIC_APP_URL ?? null;
  const visionDailyLimit =
    deps.visionDailyLimit ??
    (Number(process.env.FEISHU_VISION_DAILY_LIMIT) || DEFAULT_VISION_DAILY_LIMIT);

  // 1. 解析目标知识库（R10 优先继承失败锚点或 5 分钟补救槽的目标库，避免被默认库满额误拦）
  let kbRes = await resolveTargetKnowledgeBase(binding, route, db);
  let rescueSourceUrl: string | undefined;

  if (route.rule === 'R10') {
    const resolveActiveRescuedKb = async (
      candidateKbId?: string | null,
      candidateKbName?: string | null
    ): Promise<TargetKbResolution> => {
      if (!candidateKbId) return kbRes;
      const candidateDb = db as {
        knowledgeBase?: {
          findFirst?: (args: unknown) => Promise<{ id: string; name: string } | null>;
        };
      };
      if (typeof candidateDb.knowledgeBase?.findFirst === 'function') {
        const found = await candidateDb.knowledgeBase.findFirst({
          where: { id: candidateKbId, userId: binding.userId, status: 'active' },
          select: { id: true, name: true },
        });
        if (!found) {
          return {
            ...kbRes,
            fallbackNotice: `原目标知识库已不存在，已自动归入《${kbRes.kbName}》。`,
          };
        }
        return {
          kbId: found.id,
          kbName: found.name,
          fallbackNotice: null,
        };
      }
      return {
        kbId: candidateKbId,
        kbName: candidateKbName || kbRes.kbName,
        fallbackNotice: null,
      };
    };

    const anchor = input.replyAnchor;
    if (anchor && anchor.anchorType === 'ingest_failed') {
      rescueSourceUrl = anchor.sourceUrl ?? undefined;
      const anchorMeta = (anchor.payloadMeta ?? {}) as { kbName?: string };
      kbRes = await resolveActiveRescuedKb(anchor.kbId, anchorMeta.kbName);
      const slot = await peekFeishuRescueSlot(deps.redis, binding.userId, bundle.chatId);
      if (slot && (!rescueSourceUrl || slot.sourceUrl === rescueSourceUrl)) {
        await consumeFeishuRescueSlot(deps.redis, binding.userId, bundle.chatId);
      }
    } else {
      const slot = await consumeFeishuRescueSlot(deps.redis, binding.userId, bundle.chatId);
      if (slot) {
        rescueSourceUrl = slot.sourceUrl;
        kbRes = await resolveActiveRescuedKb(slot.kbId, slot.kbName);
      }
    }
  }

  // 2. 立即回复接单蓝卡（1 秒内）
  const objectLabel = resolvePendingObjectLabel(bundle, route);
  const pendingReply = await api.replyCard(
    bundle.primaryMessageId,
    buildFeishuIngestPendingCard({ kbName: kbRes.kbName, objectLabel })
  );

  // 辅助：失败原位 PATCH 红卡并记录锚点（多 URL 场景支持指定独立接单卡消息 ID）
  const failWithRedCard = async (
    category: IngestFailCategory,
    reasonDetail: string,
    extraMeta?: { sourceUrl?: string; targetPendingMessageId?: string }
  ) => {
    const targetMsgId = extraMeta?.targetPendingMessageId ?? pendingReply.messageId;
    await api.patchCard(
      targetMsgId,
      buildFeishuIngestFailedCard({ category, reasonDetail, kbName: kbRes.kbName })
    );
    await upsertChannelSessionAnchor(
      {
        userId: binding.userId,
        channelType: 'feishu',
        externalMessageId: targetMsgId,
        externalChatId: bundle.chatId,
        anchorType: 'ingest_failed',
        kbId: kbRes.kbId,
        sourceUrl: extraMeta?.sourceUrl ?? null,
        payloadMeta: { category, reasonDetail, kbName: kbRes.kbName },
      },
      db
    );
  };

  // 检查目标库 50 篇容量上限
  const docCountInTarget = await db.document.count({
    where: { knowledgeBaseId: kbRes.kbId, deletedAt: null },
  });
  if (docCountInTarget >= RAG_CAPACITY_LIMITS.maxDocumentsPerKnowledgeBase) {
    await failWithRedCard(
      'kb_capacity_exceeded',
      `《${kbRes.kbName}》已达到单库 ${RAG_CAPACITY_LIMITS.maxDocumentsPerKnowledgeBase} 篇文档上限`,
      rescueSourceUrl ? { sourceUrl: rescueSourceUrl } : undefined
    );
    return;
  }

  try {
    // 分支 A：R1 文件入库
    if (route.rule === 'R1' && bundle.fileMessages.length > 0) {
      const fileMsg = bundle.fileMessages[0]!;
      const rawName = fileMsg.fileName || '飞书文档.txt';
      const downloaded = await api.downloadMessageResource(
        fileMsg.messageId,
        fileMsg.fileKey!,
        'file'
      );
      const validation = validateRagDocument({
        name: rawName,
        size: downloaded.buffer.length,
        type: downloaded.contentType || '',
      });
      if (!validation.valid) {
        await failWithRedCard('unsupported_or_oversize', validation.error);
        return;
      }

      const contentHash = sha256Hex(downloaded.buffer);
      const dup = await findDuplicateUserDocument({ userId: binding.userId, contentHash }, db);
      if (dup) {
        await sendDedupCard({
          api,
          pendingMessageId: pendingReply.messageId,
          binding,
          bundle,
          dup,
          pendingReplacePayload: {
            kind: 'file',
            fileName: validation.safeName,
            contentBase64: downloaded.buffer.toString('base64'),
            contentHash,
          },
          publicBaseUrl,
          db,
        });
        return;
      }

      await indexFileBufferToKnowledgeBase({
        db,
        storage,
        processRagFn,
        ragProcessorDeps: deps.ragProcessorDeps,
        api,
        binding,
        bundle,
        pendingMessageId: pendingReply.messageId,
        kbRes,
        fileName: validation.safeName,
        buffer: downloaded.buffer,
        contentHash,
        contentType: downloaded.contentType || 'application/octet-stream',
        operationKey: `feishu:${bundle.primaryMessageId}`,
        summaryHint: `文件《${validation.safeName}》已提取内容并切片建立检索索引。`,
        publicBaseUrl,
      });
      return;
    }

    // 分支 B：R3 / R7 图片单张或 3.5 秒连发多图合并视觉入库
    if (route.rule === 'R3' && bundle.imageMessages.length > 0) {
      const quota = await checkAndConsumeVisionQuota(
        deps.redis,
        binding.userId,
        bundle.imageMessages.length,
        visionDailyLimit
      );
      if (!quota.allowed) {
        await failWithRedCard(
          'vision_quota_exceeded',
          `今日已使用 ${quota.current}/${visionDailyLimit} 张视觉理解配额，当前 ${bundle.imageMessages.length} 张图片将超出上限`
        );
        return;
      }

      const sections: string[] = [];
      const downloadedBuffers: Buffer[] = [];
      let primaryOriginalImageKey: string | null = null;
      let summarySnippet = '';

      for (let idx = 0; idx < bundle.imageMessages.length; idx++) {
        const img = bundle.imageMessages[idx]!;
        const dl = await api.downloadMessageResource(img.messageId, img.imageKey, 'image');
        downloadedBuffers.push(dl.buffer);

        if (idx === 0) {
          primaryOriginalImageKey = `docs/${binding.userId}/feishu-img-${Date.now()}-${randomUUID().slice(0, 8)}.png`;
          await storage.upload(primaryOriginalImageKey, dl.buffer, dl.contentType || 'image/png');
        }

        const vision = await analyzeVisionFn({
          imageBuffer: dl.buffer,
          mimeType: dl.contentType || 'image/png',
          fileName: `图片_${idx + 1}`,
        });
        if (!summarySnippet) summarySnippet = vision.summary;
        sections.push(
          bundle.imageMessages.length > 1
            ? `## 第 ${idx + 1} 张图片提纯\n\n${vision.markdown}`
            : vision.markdown
        );
      }

      const contentHash = sha256Hex(Buffer.concat(downloadedBuffers));
      const dup = await findDuplicateUserDocument({ userId: binding.userId, contentHash }, db);
      const mdTitle =
        bundle.imageMessages.length > 1
          ? `飞书连续截图组（${bundle.imageMessages.length} 张）.md`
          : `飞书截图笔记-${new Date().toISOString().slice(11, 16)}.md`;
      const combinedMd = `# ${mdTitle.replace(/\.md$/, '')}\n\n${sections.join('\n\n---\n\n')}`;

      if (dup) {
        await sendDedupCard({
          api,
          pendingMessageId: pendingReply.messageId,
          binding,
          bundle,
          dup,
          pendingReplacePayload: {
            kind: 'markdown',
            fileName: mdTitle,
            markdown: combinedMd,
            contentHash,
          },
          publicBaseUrl,
          db,
        });
        return;
      }

      await indexMarkdownToKnowledgeBase({
        db,
        storage,
        processRagFn,
        ragProcessorDeps: deps.ragProcessorDeps,
        api,
        binding,
        bundle,
        pendingMessageId: pendingReply.messageId,
        kbRes,
        title: mdTitle,
        markdown: combinedMd,
        sourceType: 'file',
        contentHash,
        operationKey: `feishu:${bundle.primaryMessageId}`,
        extraMetadata: {
          visionBatchCount: bundle.imageMessages.length,
          ...(primaryOriginalImageKey ? { originalImageStorageKey: primaryOriginalImageKey } : {}),
        },
        summaryHint: summarySnippet || '已通过视觉理解提取画面内容与文字。',
        publicBaseUrl,
      });
      return;
    }

    // 分支 C：R5 网页链接入库（单次支持 1~3 条 URL，每条独立卡片、独立锚点与容量校验，互不阻断）
    if (route.rule === 'R5' && route.urls.length > 0) {
      const targetUrls = route.urls.slice(0, 3);
      for (let idx = 0; idx < targetUrls.length; idx++) {
        const targetUrl = targetUrls[idx]!;
        const itemPendingId =
          idx === 0
            ? pendingReply.messageId
            : (
                await api.replyCard(
                  bundle.primaryMessageId,
                  buildFeishuIngestPendingCard({
                    kbName: kbRes.kbName,
                    objectLabel: targetUrl,
                  })
                )
              ).messageId;

        if (idx > 0) {
          const latestCount = await db.document.count({
            where: { knowledgeBaseId: kbRes.kbId, deletedAt: null },
          });
          if (latestCount >= RAG_CAPACITY_LIMITS.maxDocumentsPerKnowledgeBase) {
            await failWithRedCard(
              'kb_capacity_exceeded',
              `《${kbRes.kbName}》已达到单库 ${RAG_CAPACITY_LIMITS.maxDocumentsPerKnowledgeBase} 篇文档上限`,
              { sourceUrl: targetUrl, targetPendingMessageId: itemPendingId }
            );
            continue;
          }
        }

        const dup = await findDuplicateUserDocument(
          { userId: binding.userId, sourceUrl: targetUrl },
          db
        );
        if (dup) {
          await sendDedupCard({
            api,
            pendingMessageId: itemPendingId,
            binding,
            bundle,
            dup,
            pendingReplacePayload: {
              kind: 'url',
              sourceUrl: targetUrl,
            },
            publicBaseUrl,
            db,
          });
          continue;
        }

        const guard = validateUrlLiteral(targetUrl);
        if (!guard.ok) {
          const classified = classifyUrlFetchFailure(targetUrl, new SsrfSecurityError(guard.reason));
          await saveFeishuRescueSlot(deps.redis, {
            userId: binding.userId,
            chatId: bundle.chatId,
            sourceUrl: targetUrl,
            kbId: kbRes.kbId,
            kbName: kbRes.kbName,
            createdAt: Date.now(),
          });
          await failWithRedCard(classified.category, classified.reasonDetail, {
            sourceUrl: targetUrl,
            targetPendingMessageId: itemPendingId,
          });
          continue;
        }

        try {
          const extracted = await fetchAndExtractWebArticle(targetUrl, {
            guardedFetchFn: deps.guardedFetchFn,
            extractHtmlFn: deps.extractHtmlFn,
            fallbackFetchFn: deps.fallbackFetchFn,
            enableFallback: deps.enableUrlFallback,
            analyzeVisionFn,
            consumeVisionQuotaFn: async (count) => {
              const quota = await checkAndConsumeVisionQuota(
                deps.redis,
                binding.userId,
                count,
                visionDailyLimit
              );
              return quota.allowed;
            },
          });
          const contentHash = sha256Hex(extracted.markdown);

          await indexMarkdownToKnowledgeBase({
            db,
            storage,
            processRagFn,
            ragProcessorDeps: deps.ragProcessorDeps,
            api,
            binding,
            bundle,
            pendingMessageId: itemPendingId,
            kbRes,
            title: extracted.title || deriveTitleFromUrl(targetUrl),
            markdown: extracted.markdown,
            sourceType: 'url',
            sourceUrl: targetUrl,
            contentHash,
            operationKey: `feishu:${bundle.primaryMessageId}:url:${idx}`,
            platform: extracted.platform,
            enableImageMirror: deps.enableImageMirror ?? !deps.guardedFetchFn,
            guardedFetchFn: deps.guardedFetchFn,
            summaryHint: extractPlainSummarySnippet(extracted.markdown),
            publicBaseUrl,
          });
        } catch (err) {
          const classified = classifyUrlFetchFailure(targetUrl, err);
          if (classified.category === 'anti_crawl') {
            await saveFeishuRescueSlot(deps.redis, {
              userId: binding.userId,
              chatId: bundle.chatId,
              sourceUrl: targetUrl,
              kbId: kbRes.kbId,
              kbName: kbRes.kbName,
              createdAt: Date.now(),
            });
          }
          await failWithRedCard(classified.category, classified.reasonDetail, {
            sourceUrl: targetUrl,
            targetPendingMessageId: itemPendingId,
          });
          continue;
        }
      }
      return;
    }

    // 分支 D：R7 合并转发消息入库
    if (route.rule === 'R7' && bundle.mergeForwardMessageIds.length > 0) {
      const preExtracted = input.preExtractedMergeForward;
      const children =
        preExtracted?.children ??
        (await api.getMergeForwardChildren(bundle.mergeForwardMessageIds[0]!));
      if (children.length === 0) {
        await failWithRedCard('empty_or_scanned', '未能拉取到合并转发中的有效子消息内容');
        return;
      }

      const visionDescMap =
        preExtracted?.visionDescMap ??
        (await extractMergeForwardImageDescriptions({
          children,
          binding,
          api,
          redis: deps.redis,
          analyzeVisionFn,
          visionDailyLimit,
        }));

      const md = formatMergeForwardMarkdown(children, visionDescMap);
      const contentHash = sha256Hex(md);
      const title = `飞书讨论归档-${new Date().toISOString().slice(0, 10)}.md`;
      const dup = await findDuplicateUserDocument({ userId: binding.userId, contentHash }, db);
      if (dup) {
        await sendDedupCard({
          api,
          pendingMessageId: pendingReply.messageId,
          binding,
          bundle,
          dup,
          pendingReplacePayload: {
            kind: 'text',
            title,
            markdown: md,
            sourceType: 'file',
            contentHash,
          },
          publicBaseUrl,
          db,
        });
        return;
      }

      await indexMarkdownToKnowledgeBase({
        db,
        storage,
        processRagFn,
        ragProcessorDeps: deps.ragProcessorDeps,
        api,
        binding,
        bundle,
        pendingMessageId: pendingReply.messageId,
        kbRes,
        title,
        markdown: md,
        sourceType: 'file',
        contentHash,
        operationKey: `feishu:${bundle.primaryMessageId}`,
        summaryHint: `已整理 ${children.length} 条聊天记录并入库。`,
        publicBaseUrl,
      });
      return;
    }

    // 分支 E：R9 显式文本片段或 R10 补救入库（已前置继承原目标库与 sourceUrl）
    if (route.rule === 'R9' || route.rule === 'R10') {
      const textBody = route.strippedText.trim();
      if (!textBody) {
        await failWithRedCard(
          'empty_or_scanned',
          '文本内容为空，未找到可入库的有效信息',
          rescueSourceUrl ? { sourceUrl: rescueSourceUrl } : undefined
        );
        return;
      }

      const firstLine = textBody.split(/\r?\n/)[0]?.trim() || '';
      const safeTitle =
        firstLine.replace(/[#*`]/g, '').slice(0, 28) ||
        `飞书笔记-${new Date().toISOString().slice(11, 16)}`;
      const md = `# ${safeTitle}\n\n${
        rescueSourceUrl ? `> 来源链接：${rescueSourceUrl}\n\n` : ''
      }${textBody}`;
      const contentHash = sha256Hex(textBody);

      await indexMarkdownToKnowledgeBase({
        db,
        storage,
        processRagFn,
        ragProcessorDeps: deps.ragProcessorDeps,
        api,
        binding,
        bundle,
        pendingMessageId: pendingReply.messageId,
        kbRes,
        title: `${safeTitle}.md`,
        markdown: md,
        sourceType: rescueSourceUrl ? 'url' : 'file',
        sourceUrl: rescueSourceUrl,
        contentHash,
        operationKey: `feishu:${bundle.primaryMessageId}`,
        summaryHint: extractPlainSummarySnippet(textBody),
        publicBaseUrl,
      });
    }
  } catch (err) {
    if (err instanceof DocumentParseError) {
      await failWithRedCard('empty_or_scanned', err.message);
      return;
    }
    const reason = err instanceof Error ? err.message : String(err);
    await failWithRedCard('unsupported_or_oversize', `入库处理失败：${reason.slice(0, 120)}`);
  }
}

async function resolveTargetKnowledgeBase(
  binding: UserChannelBinding,
  route: FeishuRouteDecision,
  db: ChannelDbClient
): Promise<TargetKbResolution> {
  if (route.matchedKb) {
    return {
      kbId: route.matchedKb.kbId,
      kbName: route.matchedKb.kbName,
      fallbackNotice: null,
    };
  }

  const hadExplicitKbAttempt = /(?:存到|存入|归入|放到)《?[^\s，。]+》?/u.test(route.strippedText);
  const resolved = await resolveOrCreateDefaultKnowledgeBase(binding.userId, binding, db);

  let fallbackNotice: string | null = null;
  if (resolved.autoCreated) {
    fallbackNotice = `你名下暂无知识库，已为你自动创建《${resolved.name}》并存入。`;
  } else if (hadExplicitKbAttempt) {
    fallbackNotice = `未匹配到指定库名，已自动存入默认库《${resolved.name}》。`;
  }

  return {
    kbId: resolved.id,
    kbName: resolved.name,
    fallbackNotice,
  };
}

function resolvePendingObjectLabel(
  bundle: FeishuMessageBundle,
  route: FeishuRouteDecision
): string {
  if (bundle.fileMessages.length > 0) {
    return bundle.fileMessages[0]!.fileName || '文档文件';
  }
  if (bundle.imageMessages.length > 0) {
    return bundle.imageMessages.length > 1
      ? `${bundle.imageMessages.length} 张截图`
      : '图片截图';
  }
  if (route.urls.length > 0) {
    return route.urls[0]!;
  }
  if (bundle.hasMergeForward) {
    return '合并转发聊天记录';
  }
  if (route.rule === 'R10') {
    return '补救粘贴正文';
  }
  return '文本笔记片段';
}

async function ensureTargetKbActiveForIngest(
  db: ChannelDbClient,
  userId: string,
  kbId: string
): Promise<boolean> {
  const candidate = db as unknown as {
    knowledgeBase?: {
      findFirst?: (args: unknown) => Promise<{ id: string } | null>;
    };
  };
  if (typeof candidate.knowledgeBase?.findFirst !== 'function') {
    return true;
  }
  const found = await candidate.knowledgeBase.findFirst({
    where: { id: kbId, userId, status: 'active' },
    select: { id: true },
  });
  return Boolean(found);
}

interface FeishuIntentMatch {
  id: string;
  documentId: string;
  documentVersion: number;
  contentHash: string;
  deliveryStage: string;
  leaseExpiresAt?: Date | null;
  document?: {
    id: string;
    name?: string;
    chunkCount?: number;
    servingChunkCount?: number;
    servingVersion?: number | null;
    version?: number;
    deletedAt?: Date | null;
  } | null;
}

async function findFeishuDispatchIntent(
  db: ChannelDbClient,
  params: {
    userId: string;
    knowledgeBaseId: string;
    channel: string;
    requestId: string;
  }
): Promise<FeishuIntentMatch | null> {
  const candidate = db as unknown as {
    documentDispatchIntent?: {
      findUnique?: (args: unknown) => Promise<FeishuIntentMatch | null>;
    };
  };
  if (typeof candidate.documentDispatchIntent?.findUnique !== 'function') {
    return null;
  }
  return candidate.documentDispatchIntent.findUnique({
    where: {
      userId_knowledgeBaseId_channel_requestId: {
        userId: params.userId,
        knowledgeBaseId: params.knowledgeBaseId,
        channel: params.channel,
        requestId: params.requestId,
      },
    },
    include: {
      document: true,
    },
  });
}

function isPrismaUniqueConflict(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { code?: string }).code === 'P2002');
}

/**
 * 清理未成功落库的本次新上传孤儿对象：逐个核对删除结果，删除失败或接口不可用时登记 late_worker_orphan 兜底。
 * 仅在写库事务尚未提交、对象未成为任何已受理版本源文件时调用。
 */
async function cleanupOrphanUploadedKeys(params: {
  keys: string[];
  db: ChannelDbClient;
  storage: StorageProvider;
  userId: string;
  knowledgeBaseId: string;
  documentId?: string | null;
  documentVersion?: number | null;
}): Promise<void> {
  const { keys, db, storage, userId, knowledgeBaseId, documentId, documentVersion } = params;
  if (keys.length === 0) return;

  const failedKeys: string[] = [];
  if (typeof storage.delete === 'function') {
    const settled = await Promise.allSettled(keys.map((key) => storage.delete(key)));
    settled.forEach((item, index) => {
      if (item.status === 'rejected') failedKeys.push(keys[index]!);
    });
  } else {
    failedKeys.push(...keys);
  }
  if (failedKeys.length === 0) return;

  const reclaimDb = db as unknown as {
    storageReclaimTask?: { findFirst?: unknown; create?: unknown };
  };
  if (
    typeof reclaimDb.storageReclaimTask?.findFirst !== 'function' ||
    typeof reclaimDb.storageReclaimTask?.create !== 'function'
  ) {
    console.warn('[feishu/ingest] 数据库客户端不支持回收任务表，跳过孤儿回收登记:', failedKeys);
    return;
  }

  try {
    await enqueueStorageReclaimTasks(
      failedKeys.map((key) => ({
        userId,
        knowledgeBaseId,
        ...(documentId ? { documentId } : {}),
        ...(typeof documentVersion === 'number' ? { documentVersion } : {}),
        storageKey: key,
        reason: 'late_worker_orphan' as const,
      })),
      reclaimDb as Parameters<typeof enqueueStorageReclaimTasks>[1]
    );
  } catch (reclaimErr) {
    console.warn('[feishu/ingest] 登记存储回收兜底任务失败:', {
      keys: failedKeys,
      error: reclaimErr instanceof Error ? reclaimErr.message : String(reclaimErr),
    });
  }
}

/** 读取已复用意图版本已登记的源文件 storageKey，避免幂等重入另起目录导致与 DB 不一致 */
async function resolveRegisteredStorageKey(
  db: ChannelDbClient,
  documentId: string,
  version: number
): Promise<string | null> {
  const candidate = db as unknown as {
    documentVersion?: {
      findUnique?: (args: unknown) => Promise<{ storageKey?: string | null } | null>;
    };
    document?: {
      findUnique?: (args: unknown) => Promise<{ storageKey?: string | null } | null>;
    };
  };

  if (typeof candidate.documentVersion?.findUnique === 'function') {
    const row = await candidate.documentVersion
      .findUnique({
        where: { documentId_version: { documentId, version } },
        select: { storageKey: true },
      })
      .catch(() => null);
    if (row?.storageKey && row.storageKey !== 'pending') return row.storageKey;
  }

  if (typeof candidate.document?.findUnique === 'function') {
    const doc = await candidate.document
      .findUnique({
        where: { id: documentId },
        select: { storageKey: true },
      })
      .catch(() => null);
    if (doc?.storageKey && doc.storageKey !== 'pending') return doc.storageKey;
  }
  return null;
}

async function createDocumentWithVersionAndIntent(
  db: ChannelDbClient,
  input: {
    docData: Record<string, unknown>;
    userId: string;
    knowledgeBaseId: string;
    storageKey: string;
    contentHash: string;
    channel: string;
    operationKey: string;
  }
): Promise<{ id: string }> {
  const dbAny = db as unknown as {
    $transaction?: <T>(fn: (tx: Record<string, unknown>) => Promise<T>) => Promise<T>;
    document: { create: (args: { data: Record<string, unknown> }) => Promise<{ id: string }> };
    documentVersion?: { upsert?: (args: unknown) => Promise<unknown> };
    documentDispatchIntent?: { create?: (args: unknown) => Promise<unknown> };
  };

  const supportsVersion = typeof dbAny.documentVersion?.upsert === 'function';
  const supportsIntent = typeof dbAny.documentDispatchIntent?.create === 'function';

  const runWrite = async (tx: typeof dbAny) => {
    const doc = await tx.document.create({
      data: input.docData,
    });
    if (typeof tx.documentVersion?.upsert === 'function') {
      await tx.documentVersion.upsert({
        where: {
          documentId_version: {
            documentId: doc.id,
            version: 1,
          },
        },
        create: {
          documentId: doc.id,
          knowledgeBaseId: input.knowledgeBaseId,
          userId: input.userId,
          version: 1,
          storageKey: input.storageKey,
          contentHash: input.contentHash,
          status: 'pending',
          chunkCount: 0,
        },
        update: {
          storageKey: input.storageKey,
          contentHash: input.contentHash,
        },
      });
    }
    if (typeof tx.documentDispatchIntent?.create === 'function') {
      await tx.documentDispatchIntent.create({
        data: {
          userId: input.userId,
          knowledgeBaseId: input.knowledgeBaseId,
          documentId: doc.id,
          documentVersion: 1,
          channel: input.channel,
          requestId: input.operationKey,
          contentHash: input.contentHash,
          deliveryStage: 'received',
          attemptCount: 0,
          maxAttempts: 3,
          isFatal: false,
        },
      });
    }
    return doc;
  };

  if ((supportsVersion || supportsIntent) && typeof dbAny.$transaction === 'function') {
    return dbAny.$transaction((tx) => runWrite(tx as unknown as typeof dbAny));
  }
  return runWrite(dbAny);
}

async function resolvePublishedDocumentState(
  db: ChannelDbClient,
  docId: string,
  fallbackVersion: number
): Promise<{ deleted: boolean; servingVersion: number }> {
  const candidate = db as unknown as {
    document?: {
      findUnique?: (args: unknown) => Promise<{
        version?: number;
        servingVersion?: number | null;
        deletedAt?: Date | null;
      } | null>;
    };
  };
  if (typeof candidate.document?.findUnique !== 'function') {
    return { deleted: false, servingVersion: fallbackVersion };
  }
  const latest = await candidate.document.findUnique({
    where: { id: docId },
    select: { version: true, servingVersion: true, deletedAt: true },
  });
  if (!latest) {
    return { deleted: false, servingVersion: fallbackVersion };
  }
  if (latest.deletedAt) {
    return { deleted: true, servingVersion: fallbackVersion };
  }
  const effectiveVersion =
    typeof latest.servingVersion === 'number' && latest.servingVersion >= 1
      ? latest.servingVersion
      : typeof latest.version === 'number' && latest.version >= 1
        ? latest.version
        : fallbackVersion;
  return { deleted: false, servingVersion: effectiveVersion };
}

async function handleExistingFeishuIntent(params: {
  existing: FeishuIntentMatch;
  api: FeishuBotApi;
  pendingMessageId: string;
  kbRes: TargetKbResolution;
  title: string;
  summaryHint: string;
  storedImageCount?: number;
  omittedImageCount?: number;
  publicBaseUrl: string | null;
  binding: UserChannelBinding;
  bundle: Pick<FeishuMessageBundle, 'chatId' | 'primaryMessageId'>;
  sourceUrl?: string;
  db: ChannelDbClient;
}): Promise<{ handled: boolean; reuseDocId?: string; reuseVersion?: number }> {
  const {
    existing,
    api,
    pendingMessageId,
    kbRes,
    title,
    summaryHint,
    storedImageCount,
    omittedImageCount,
    publicBaseUrl,
    binding,
    bundle,
    sourceUrl,
    db,
  } = params;

  if (!existing.document || existing.document.deletedAt) {
    await api.patchCard(
      pendingMessageId,
      buildFeishuIngestFailedCard({
        category: 'unsupported_or_oversize',
        reasonDetail: '原保存文档已删除或不可用，无法重复入库',
        kbName: kbRes.kbName,
      })
    );
    return { handled: true };
  }

  if (existing.deliveryStage === 'ready' && existing.document.servingVersion !== null) {
    const version =
      typeof existing.document.servingVersion === 'number'
        ? existing.document.servingVersion
        : existing.documentVersion;
    const chunkCount =
      existing.document.servingChunkCount || existing.document.chunkCount || 1;
    await api.patchCard(
      pendingMessageId,
      buildFeishuIngestSuccessCard({
        title: (existing.document.name || title).replace(/\.md$/, ''),
        kbId: kbRes.kbId,
        kbName: kbRes.kbName,
        docId: existing.document.id,
        chunkCount,
        version,
        summary: summaryHint,
        kbFallbackNotice: kbRes.fallbackNotice,
        storedImageCount,
        omittedImageCount,
        publicBaseUrl,
      })
    );
    await upsertChannelSessionAnchor(
      {
        userId: binding.userId,
        channelType: 'feishu',
        externalMessageId: pendingMessageId,
        externalChatId: bundle.chatId,
        anchorType: 'ingest_success',
        kbId: kbRes.kbId,
        docId: existing.document.id,
        sourceUrl: sourceUrl ?? null,
        payloadMeta: {
          kbName: kbRes.kbName,
          documentName: existing.document.name || title,
          chunkCount,
          version,
          servingVersion: version,
          expectedVersion: version,
          ...(storedImageCount !== undefined ? { storedImageCount } : {}),
          ...(omittedImageCount !== undefined ? { omittedImageCount } : {}),
        },
      },
      db
    );
    return { handled: true };
  }

  if (
    existing.deliveryStage === 'processing' &&
    (!existing.leaseExpiresAt || existing.leaseExpiresAt.getTime() > Date.now())
  ) {
    await api.patchCard(
      pendingMessageId,
      buildFeishuIngestPendingCard({
        kbName: kbRes.kbName,
        objectLabel: existing.document.name || title,
        servingVersion: existing.document.servingVersion ?? null,
        latestVersion: existing.documentVersion,
      })
    );
    return { handled: true };
  }

  return {
    handled: false,
    reuseDocId: existing.documentId,
    reuseVersion: existing.documentVersion,
  };
}

async function sendDedupCard(params: {
  api: FeishuBotApi;
  pendingMessageId: string;
  binding: UserChannelBinding;
  bundle: FeishuMessageBundle;
  dup: {
    id: string;
    name: string;
    knowledgeBaseId: string;
    knowledgeBaseName: string;
    version: number;
    servingVersion?: number | null;
    createdAt: Date;
  };
  pendingReplacePayload: Prisma.InputJsonValue;
  publicBaseUrl: string | null;
  db: ChannelDbClient;
}) {
  const { api, pendingMessageId, binding, bundle, dup, pendingReplacePayload, publicBaseUrl, db } = params;
  let servingVersion: number | null =
    typeof dup.servingVersion === 'number' ? dup.servingVersion : null;
  if (servingVersion === null) {
    const dbAny = db as unknown as {
      document?: {
        findUnique?: (args: unknown) => Promise<{ servingVersion?: number | null } | null>;
      };
    };
    if (typeof dbAny.document?.findUnique === 'function') {
      const row = await dbAny.document
        .findUnique({
          where: { id: dup.id },
          select: { servingVersion: true },
        })
        .catch(() => null);
      if (row && typeof row.servingVersion === 'number') {
        servingVersion = row.servingVersion;
      }
    }
  }

  await api.patchCard(
    pendingMessageId,
    buildFeishuIngestDedupCard({
      title: dup.name,
      kbName: dup.knowledgeBaseName,
      kbId: dup.knowledgeBaseId,
      docId: dup.id,
      version: dup.version,
      servingVersion,
      daysAgoLabel: formatDaysAgoLabel(dup.createdAt),
      publicBaseUrl,
    })
  );

  await upsertChannelSessionAnchor(
    {
      userId: binding.userId,
      channelType: 'feishu',
      externalMessageId: pendingMessageId,
      externalChatId: bundle.chatId,
      anchorType: 'ingest_dedup',
      kbId: dup.knowledgeBaseId,
      docId: dup.id,
      payloadMeta: {
        duplicateDocId: dup.id,
        duplicateDocName: dup.name,
        kbName: dup.knowledgeBaseName,
        expectedVersion: dup.version,
        ...(servingVersion !== null ? { servingVersion } : {}),
        pendingReplacePayload,
      },
    },
    db
  );
}

async function indexFileBufferToKnowledgeBase(params: {
  db: ChannelDbClient;
  storage: StorageProvider;
  processRagFn: typeof processRagIndexJob;
  ragProcessorDeps?: ProcessRagIndexDependencies;
  api: FeishuBotApi;
  binding: UserChannelBinding;
  bundle: FeishuMessageBundle;
  pendingMessageId: string;
  kbRes: TargetKbResolution;
  fileName: string;
  buffer: Buffer;
  contentHash: string;
  contentType: string;
  operationKey?: string;
  channel?: string;
  summaryHint: string;
  publicBaseUrl: string | null;
}) {
  const {
    db,
    storage,
    processRagFn,
    ragProcessorDeps,
    api,
    binding,
    bundle,
    pendingMessageId,
    kbRes,
    fileName,
    buffer,
    contentHash,
    contentType,
    summaryHint,
    publicBaseUrl,
  } = params;
  const channel = params.channel ?? 'feishu';
  const operationKey = params.operationKey ?? `feishu:${bundle.primaryMessageId}`;

  // 创建前校验目标知识库仍存在且处于活跃态，避免误报成功
  const kbActive = await ensureTargetKbActiveForIngest(db, binding.userId, kbRes.kbId);
  if (!kbActive) {
    await api.patchCard(
      pendingMessageId,
      buildFeishuIngestFailedCard({
        category: 'unsupported_or_oversize',
        reasonDetail: `目标知识库《${kbRes.kbName}》已删除或归档，无法入库`,
        kbName: kbRes.kbName,
      })
    );
    return;
  }

  // 同一次飞书保存重复触发时按操作身份幂等复用
  const existingIntent = await findFeishuDispatchIntent(db, {
    userId: binding.userId,
    knowledgeBaseId: kbRes.kbId,
    channel,
    requestId: operationKey,
  });
  let reuseDocId: string | undefined;
  let targetVersion = 1;
  if (existingIntent) {
    const decision = await handleExistingFeishuIntent({
      existing: existingIntent,
      api,
      pendingMessageId,
      kbRes,
      title: fileName,
      summaryHint,
      publicBaseUrl,
      binding,
      bundle,
      db,
    });
    if (decision.handled) return;
    reuseDocId = decision.reuseDocId;
    targetVersion = decision.reuseVersion ?? 1;
  }

  let doc: { id: string };
  let storageKey: string;
  if (reuseDocId) {
    doc = { id: reuseDocId };
    // 幂等重入属于同一版本的再次执行：重传到该版本已登记的 storageKey（无有效登记时回退确定性原格式键），
    // 保证 Document / DocumentVersion.storageKey 与实际上传对象一致，补投扫描器也能下载到源文件
    const registeredKey = await resolveRegisteredStorageKey(db, doc.id, targetVersion);
    storageKey =
      registeredKey ??
      buildFileStorageKey({
        userId: binding.userId,
        documentId: doc.id,
        version: targetVersion,
        safeFileName: fileName,
      });
    await storage.upload(storageKey, buffer, contentType);
    if (db.document.update) {
      await db.document.update({ where: { id: doc.id }, data: { storageKey } }).catch(() => undefined);
    }
  } else {
    try {
      doc = await createDocumentWithVersionAndIntent(db, {
        docData: {
          userId: binding.userId,
          knowledgeBaseId: kbRes.kbId,
          name: fileName,
          storageKey: 'pending',
          status: 'pending',
          version: 1,
          servingVersion: null,
          servingStorageKey: null,
          servingChunkCount: 0,
          chunkCount: 0,
          sourceType: 'file',
          contentHash,
          metadata: {
            channelType: 'feishu',
            feishuChatId: bundle.chatId,
            feishuMessageId: bundle.primaryMessageId,
          },
        },
        userId: binding.userId,
        knowledgeBaseId: kbRes.kbId,
        storageKey: 'pending',
        contentHash,
        channel,
        operationKey,
      });
    } catch (err) {
      if (isPrismaUniqueConflict(err)) {
        const winner = await findFeishuDispatchIntent(db, {
          userId: binding.userId,
          knowledgeBaseId: kbRes.kbId,
          channel,
          requestId: operationKey,
        });
        if (winner) {
          const decision = await handleExistingFeishuIntent({
            existing: winner,
            api,
            pendingMessageId,
            kbRes,
            title: fileName,
            summaryHint,
            publicBaseUrl,
            binding,
            bundle,
            db,
          });
          if (decision.handled) return;
        }
      }
      throw err;
    }

    storageKey = buildFileStorageKey({
      userId: binding.userId,
      documentId: doc.id,
      version: 1,
      safeFileName: fileName,
      attemptToken: randomUUID().replace(/-/g, ''),
    });

    await storage.upload(storageKey, buffer, contentType);
    await db.document.update({ where: { id: doc.id }, data: { storageKey } });
    // 同步回写 DocumentVersion.storageKey，替换建库占位 'pending'，避免索引失败时版本表残留无效键
    const versionDb = db as unknown as {
      documentVersion?: { updateMany?: (args: unknown) => Promise<unknown> };
    };
    if (typeof versionDb.documentVersion?.updateMany === 'function') {
      await versionDb.documentVersion
        .updateMany({
          where: { documentId: doc.id, version: 1 },
          data: { storageKey },
        })
        .catch(() => undefined);
    }
  }

  await upsertChannelSessionAnchor(
    {
      userId: binding.userId,
      channelType: 'feishu',
      externalMessageId: pendingMessageId,
      externalChatId: bundle.chatId,
      anchorType: 'ingest_pending',
      kbId: kbRes.kbId,
      docId: doc.id,
      payloadMeta: { kbName: kbRes.kbName, documentName: fileName },
    },
    db
  );

  const indexResult = await processRagFn(
    {
      documentId: doc.id,
      knowledgeBaseId: kbRes.kbId,
      userId: binding.userId,
      version: targetVersion,
      storageKey,
      fileName,
      sourceType: 'file',
    },
    {
      storage,
      prismaClient: db,
      ...(ragProcessorDeps ?? {}),
    }
  );

  if (!indexResult.success) {
    // 已受理版本源文件必须保留供队列与补投扫描器重试下载，不在索引失败时删除源文件
    const isEmptyOrScanned = /空|扫描件|未能提取|无法提取/i.test(indexResult.errorMessage || '');
    await api.patchCard(
      pendingMessageId,
      buildFeishuIngestFailedCard({
        category: isEmptyOrScanned ? 'empty_or_scanned' : 'unsupported_or_oversize',
        reasonDetail: indexResult.errorMessage || '文档解析未产生有效内容',
        kbName: kbRes.kbName,
      })
    );
    await upsertChannelSessionAnchor(
      {
        userId: binding.userId,
        channelType: 'feishu',
        externalMessageId: pendingMessageId,
        externalChatId: bundle.chatId,
        anchorType: 'ingest_failed',
        kbId: kbRes.kbId,
        docId: doc.id,
      },
      db
    );
    return;
  }

  const publishedState = await resolvePublishedDocumentState(
    db,
    doc.id,
    indexResult.version || targetVersion
  );
  if (publishedState.deleted) {
    await api.patchCard(
      pendingMessageId,
      buildFeishuIngestFailedCard({
        category: 'unsupported_or_oversize',
        reasonDetail: '目标文档在索引完成前已被删除',
        kbName: kbRes.kbName,
      })
    );
    return;
  }

  await updateUserChannelBindingConfig(
    binding.userId,
    'feishu',
    { lastSyncAt: new Date() },
    db
  ).catch(() => undefined);

  await api.patchCard(
    pendingMessageId,
    buildFeishuIngestSuccessCard({
      title: fileName,
      kbId: kbRes.kbId,
      kbName: kbRes.kbName,
      docId: doc.id,
      chunkCount: indexResult.chunkCount,
      version: publishedState.servingVersion,
      summary: summaryHint,
      kbFallbackNotice: kbRes.fallbackNotice,
      publicBaseUrl,
    })
  );

  await upsertChannelSessionAnchor(
    {
      userId: binding.userId,
      channelType: 'feishu',
      externalMessageId: pendingMessageId,
      externalChatId: bundle.chatId,
      anchorType: 'ingest_success',
      kbId: kbRes.kbId,
      docId: doc.id,
      payloadMeta: {
        kbName: kbRes.kbName,
        documentName: fileName,
        chunkCount: indexResult.chunkCount,
        version: publishedState.servingVersion,
        servingVersion: publishedState.servingVersion,
        expectedVersion: publishedState.servingVersion,
      },
    },
    db
  );
}

/** 供 R3/R5/R7/R9/R10/R12 复用的归一化 Markdown 直接入库公共函数 */
export async function indexMarkdownToKnowledgeBase(params: {
  db: ChannelDbClient;
  storage: StorageProvider;
  processRagFn: typeof processRagIndexJob;
  ragProcessorDeps?: ProcessRagIndexDependencies;
  api: FeishuBotApi;
  binding: UserChannelBinding;
  bundle: Pick<FeishuMessageBundle, 'chatId' | 'primaryMessageId'>;
  pendingMessageId: string;
  kbRes: TargetKbResolution;
  title: string;
  markdown: string;
  sourceType: 'file' | 'url';
  sourceUrl?: string;
  contentHash: string;
  /** 飞书消息幂等操作身份；缺省按 primaryMessageId 构造 */
  operationKey?: string;
  /** 投递意图渠道标识（如 feishu / feishu_shortcut） */
  channel?: string;
  /** 由调用方预先确定的主键（配图资产键需由它派生）；缺省时本函数自行生成 */
  storageKey?: string;
  /** 调用方已转存到对象存储的配图资产键（写库失败时随主键一并回收） */
  preStoredAssetKeys?: string[];
  platform?: WebArticlePlatform;
  enableImageMirror?: boolean;
  guardedFetchFn?: typeof guardedFetch;
  extraMetadata?: Record<string, unknown>;
  summaryHint: string;
  /** 已随正文入库的配图张数；绿卡据此写明「配图 N 张」 */
  storedImageCount?: number;
  /** 本应入库但没入库的配图张数；大于 0 时绿卡明示，不得静默丢内容 */
  omittedImageCount?: number;
  publicBaseUrl: string | null;
}) {
  const {
    db,
    storage,
    processRagFn,
    ragProcessorDeps,
    api,
    binding,
    bundle,
    pendingMessageId,
    kbRes,
    title,
    markdown,
    sourceType,
    sourceUrl,
    contentHash,
    preStoredAssetKeys,
    platform,
    enableImageMirror = false,
    guardedFetchFn,
    extraMetadata,
    summaryHint,
    storedImageCount,
    omittedImageCount,
    publicBaseUrl,
  } = params;
  const channel = params.channel ?? 'feishu';
  const operationKey = params.operationKey ?? `feishu:${bundle.primaryMessageId}`;

  // 创建文档前校验目标知识库仍存在且活跃，绝不误报成功
  const kbActive = await ensureTargetKbActiveForIngest(db, binding.userId, kbRes.kbId);
  if (!kbActive) {
    await api.patchCard(
      pendingMessageId,
      buildFeishuIngestFailedCard({
        category: 'unsupported_or_oversize',
        reasonDetail: `目标知识库《${kbRes.kbName}》已删除或归档，无法入库`,
        kbName: kbRes.kbName,
      })
    );
    return;
  }

  // 同一次飞书保存重复触发时按操作身份幂等复用
  const existingIntent = await findFeishuDispatchIntent(db, {
    userId: binding.userId,
    knowledgeBaseId: kbRes.kbId,
    channel,
    requestId: operationKey,
  });
  let reuseDocId: string | undefined;
  let targetVersion = 1;
  if (existingIntent) {
    const decision = await handleExistingFeishuIntent({
      existing: existingIntent,
      api,
      pendingMessageId,
      kbRes,
      title,
      summaryHint,
      storedImageCount,
      omittedImageCount,
      publicBaseUrl,
      binding,
      bundle,
      sourceUrl,
      db,
    });
    if (decision.handled) return;
    reuseDocId = decision.reuseDocId;
    targetVersion = decision.reuseVersion ?? 1;
  }

  const storageKey =
    sourceType === 'url'
      ? buildUrlStorageKey({
          userId: binding.userId,
          timestamp: Date.now(),
          randomToken: randomUUID().slice(0, 8),
        })
      : (params.storageKey ??
        buildFeishuMarkdownStorageKey({
          userId: binding.userId,
          timestamp: Date.now(),
          randomToken: randomUUID().slice(0, 8),
        }));

  const normalizedName = title.endsWith('.md') ? title : `${title}.md`;

  let effectiveMarkdown = markdown;
  let storedAssetKeys: string[] = [...(preStoredAssetKeys ?? [])];
  if (sourceType === 'url' && enableImageMirror) {
    const mirrored = await mirrorArticleImagesToStorage({
      markdown,
      storageKey,
      storage,
      platform,
      guardedFetchFn,
    });
    effectiveMarkdown = mirrored.markdown;
    storedAssetKeys = [...storedAssetKeys, ...mirrored.storedAssetKeys];
  }

  const uploadedNow = [storageKey, ...storedAssetKeys];
  await storage.upload(
    storageKey,
    Buffer.from(effectiveMarkdown, 'utf-8'),
    'text/markdown; charset=utf-8'
  );

  let doc: { id: string };
  if (reuseDocId) {
    doc = { id: reuseDocId };
  } else {
    try {
      doc = await createDocumentWithVersionAndIntent(db, {
        docData: {
          userId: binding.userId,
          knowledgeBaseId: kbRes.kbId,
          name: normalizedName,
          storageKey,
          status: 'pending',
          version: 1,
          servingVersion: null,
          servingStorageKey: null,
          servingChunkCount: 0,
          chunkCount: 0,
          sourceType,
          sourceUrl: sourceUrl ?? null,
          contentHash,
          metadata: {
            channelType: 'feishu',
            feishuChatId: bundle.chatId,
            feishuMessageId: bundle.primaryMessageId,
            ...(storedAssetKeys.length > 0 ? { storedAssetKeys } : {}),
            ...(extraMetadata ?? {}),
          },
        },
        userId: binding.userId,
        knowledgeBaseId: kbRes.kbId,
        storageKey,
        contentHash,
        channel,
        operationKey,
      });
    } catch (err) {
      // 写库失败立即回收刚写入的 Markdown 与配图资产，删除失败时登记回收任务兜底，防止服务器留下孤儿文件
      await cleanupOrphanUploadedKeys({
        keys: uploadedNow,
        db,
        storage,
        userId: binding.userId,
        knowledgeBaseId: kbRes.kbId,
      });
      if (isPrismaUniqueConflict(err)) {
        const winner = await findFeishuDispatchIntent(db, {
          userId: binding.userId,
          knowledgeBaseId: kbRes.kbId,
          channel,
          requestId: operationKey,
        });
        if (winner) {
          const decision = await handleExistingFeishuIntent({
            existing: winner,
            api,
            pendingMessageId,
            kbRes,
            title: normalizedName,
            summaryHint,
            storedImageCount,
            omittedImageCount,
            publicBaseUrl,
            binding,
            bundle,
            sourceUrl,
            db,
          });
          if (decision.handled) return;
        }
      }
      throw err;
    }
  }

  await upsertChannelSessionAnchor(
    {
      userId: binding.userId,
      channelType: 'feishu',
      externalMessageId: pendingMessageId,
      externalChatId: bundle.chatId,
      anchorType: 'ingest_pending',
      kbId: kbRes.kbId,
      docId: doc.id,
      sourceUrl: sourceUrl ?? null,
      payloadMeta: { kbName: kbRes.kbName, documentName: normalizedName },
    },
    db
  );

  const indexResult = await processRagFn(
    {
      documentId: doc.id,
      knowledgeBaseId: kbRes.kbId,
      userId: binding.userId,
      version: targetVersion,
      storageKey,
      fileName: normalizedName,
      sourceType,
      sourceUrl,
    },
    {
      storage,
      prismaClient: db,
      ...(sourceType === 'url' ? { useStoredMarkdown: true } : {}),
      ...(ragProcessorDeps ?? {}),
    }
  );

  if (!indexResult.success) {
    // 文档与版本已落库受理，正文源文件与转存配图保留供重试与检索资产复核使用，不做索引失败即删
    await api.patchCard(
      pendingMessageId,
      buildFeishuIngestFailedCard({
        category: 'empty_or_scanned',
        reasonDetail: indexResult.errorMessage || '正文切片失败',
        kbName: kbRes.kbName,
      })
    );
    await upsertChannelSessionAnchor(
      {
        userId: binding.userId,
        channelType: 'feishu',
        externalMessageId: pendingMessageId,
        externalChatId: bundle.chatId,
        anchorType: 'ingest_failed',
        kbId: kbRes.kbId,
        docId: doc.id,
        sourceUrl: sourceUrl ?? null,
      },
      db
    );
    return;
  }

  const publishedState = await resolvePublishedDocumentState(
    db,
    doc.id,
    indexResult.version || targetVersion
  );
  if (publishedState.deleted) {
    await api.patchCard(
      pendingMessageId,
      buildFeishuIngestFailedCard({
        category: 'unsupported_or_oversize',
        reasonDetail: '目标文档在索引完成前已被删除',
        kbName: kbRes.kbName,
      })
    );
    return;
  }

  await updateUserChannelBindingConfig(
    binding.userId,
    'feishu',
    { lastSyncAt: new Date() },
    db
  ).catch(() => undefined);

  await api.patchCard(
    pendingMessageId,
    buildFeishuIngestSuccessCard({
      title: normalizedName.replace(/\.md$/, ''),
      kbId: kbRes.kbId,
      kbName: kbRes.kbName,
      docId: doc.id,
      chunkCount: indexResult.chunkCount,
      version: publishedState.servingVersion,
      summary: summaryHint,
      kbFallbackNotice: kbRes.fallbackNotice,
      storedImageCount,
      omittedImageCount,
      publicBaseUrl,
    })
  );

  await upsertChannelSessionAnchor(
    {
      userId: binding.userId,
      channelType: 'feishu',
      externalMessageId: pendingMessageId,
      externalChatId: bundle.chatId,
      anchorType: 'ingest_success',
      kbId: kbRes.kbId,
      docId: doc.id,
      sourceUrl: sourceUrl ?? null,
      payloadMeta: {
        kbName: kbRes.kbName,
        documentName: normalizedName,
        chunkCount: indexResult.chunkCount,
        version: publishedState.servingVersion,
        servingVersion: publishedState.servingVersion,
        expectedVersion: publishedState.servingVersion,
        ...(storedImageCount !== undefined ? { storedImageCount } : {}),
        ...(omittedImageCount !== undefined ? { omittedImageCount } : {}),
      },
    },
    db
  );
}
