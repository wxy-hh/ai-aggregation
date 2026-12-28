/**
 * 飞书结果卡快捷收尾处理器（R12「存一下 / 存到 X 库」「发原图」与失败卡「重试」，PRD-06）
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  buildFeishuIngestDuplicateSkippedCard,
  buildFeishuIngestPendingCard,
  buildFeishuMarkdownStorageKey,
  formatFeishuPlainCopyText,
  type FeishuImageMeta,
  type FeishuRouteDecision,
} from '@repo/shared';
import {
  getUserChannelSessionAnchor,
  prisma,
  resolveOrCreateDefaultKnowledgeBase,
  type ChannelDbClient,
  type UserChannelBinding,
} from '@repo/db';
import { createStorageProvider } from '@repo/storage';
import { processRagIndexJob } from '../workers/rag-index/processor';
import { indexMarkdownToKnowledgeBase, type FeishuIngestDeps } from './ingest-service';
import { fetchOutputImages, storeOutputImages } from './output-image-ingest';
import type { FeishuBotApi, FeishuMessageBundle } from './types';

export interface FeishuResultShortcutDeps extends FeishuIngestDeps {
  db?: ChannelDbClient;
  onRetryCompositeChat?: (params: {
    binding: UserChannelBinding;
    bundle: FeishuMessageBundle;
    api: FeishuBotApi;
    conversationId: string | null;
  }) => Promise<void>;
}

/** 统一取回结果卡关联的完整正文（优先完整 Artifact 或 payloadMeta.copyText，兼容旧短导语） */
async function resolveAnchorFullCopyText(
  db: ChannelDbClient,
  userId: string,
  anchor: {
    channelMessageId: string | null;
  },
  metaCopyText?: string
): Promise<string> {
  let dbContent = '';
  let dbArtifactBody = '';

  if (anchor.channelMessageId) {
    const msgRow = await db.channelMessage.findFirst({
      where: { id: anchor.channelMessageId, conversation: { userId } },
      select: { content: true, artifacts: true },
    });
    if (msgRow?.content) {
      dbContent = msgRow.content;
    }
    if (Array.isArray(msgRow?.artifacts) && msgRow.artifacts.length > 0) {
      const blocks = msgRow.artifacts
        .map((raw) => {
          if (!raw || typeof raw !== 'object') return '';
          const art = raw as Record<string, unknown>;
          const content = typeof art.content === 'string' ? art.content.trim() : '';
          if (!content) return '';
          const title = typeof art.title === 'string' ? art.title.trim() : '';
          return title && !/^#{1,2}\s/.test(content) ? `## ${title}\n\n${content}` : content;
        })
        .filter(Boolean);
      if (blocks.length > 0) {
        dbArtifactBody = blocks.join('\n\n---\n\n');
      }
    }
  }

  const trimmedMeta = metaCopyText?.trim() ?? '';
  if (trimmedMeta && trimmedMeta.length >= dbContent.trim().length) {
    return trimmedMeta;
  }
  return dbArtifactBody || dbContent || trimmedMeta;
}

/**
 * 列出可用知识库（默认库置顶，最多 8 个），用于显式目的地未匹配时引导用户重打
 */
async function listSelectableKnowledgeBases(
  userId: string,
  defaultKbId: string | null,
  db: ChannelDbClient
): Promise<Array<{ id: string; name: string }>> {
  const rows = await db.knowledgeBase.findMany({
    where: { userId, status: 'active' },
    orderBy: { updatedAt: 'desc' },
    take: 20,
    select: { id: true, name: true },
  });
  const defaultKb = defaultKbId ? rows.find((kb) => kb.id === defaultKbId) : undefined;
  const others = rows.filter((kb) => kb.id !== defaultKbId);
  return (defaultKb ? [defaultKb, ...others] : others).slice(0, 8);
}

/**
 * 判重身份：正文 + 本次实际入库的配图（ADR-0097 决策 4）
 *
 * 无配图时不拼图键，指纹与上一轮逐字节一致；带配图时补画或补齐后存的是新的一篇。
 */
function computeOutputContentHash(bodyMarkdown: string, imageKeys: string[]): string {
  const payload = imageKeys.length > 0 ? `${bodyMarkdown}\n${imageKeys.join(',')}` : bodyMarkdown;
  return createHash('sha256').update(payload).digest('hex');
}

/** 同库同指纹是否已入库 */
async function findExistingOutputDocument(
  db: ChannelDbClient,
  userId: string,
  kbId: string,
  contentHash: string
): Promise<{ id: string; name: string } | null> {
  return db.document.findFirst({
    where: {
      userId,
      knowledgeBaseId: kbId,
      contentHash,
      deletedAt: null,
    },
    select: { id: true, name: true },
  });
}

/** 处理引用图文结果卡或失败卡的快捷动作 */
export async function handleFeishuChatResultShortcut(input: {
  binding: UserChannelBinding;
  bundle: FeishuMessageBundle;
  route: FeishuRouteDecision;
  anchorExternalMessageId: string;
  api: FeishuBotApi;
  deps?: FeishuResultShortcutDeps;
}): Promise<void> {
  const { binding, bundle, route, anchorExternalMessageId, api } = input;
  const deps = input.deps ?? {};
  const db = deps.db ?? prisma;
  const shortcut = route.chatResultShortcut;
  if (!shortcut) return;

  const anchor = await getUserChannelSessionAnchor(
    binding.userId,
    'feishu',
    anchorExternalMessageId,
    db
  );
  if (!anchor) {
    await api.replyText(bundle.primaryMessageId, '未找到该结果卡对应的历史生成记录。');
    return;
  }

  const meta = (anchor.payloadMeta ?? {}) as {
    shortTitle?: string;
    copyText?: string;
    generatedImages?: FeishuImageMeta[];
  };

  // 1. 发原图：逐张发送独立 image 气泡
  if (shortcut.type === 'send_original_images') {
    const imgs = Array.isArray(meta.generatedImages) ? meta.generatedImages : [];
    const keys = imgs
      .filter((img) => img.status === 'succeeded' && Boolean(img.feishuImgKey))
      .map((img) => img.feishuImgKey!);

    if (keys.length === 0) {
      await api.replyText(bundle.primaryMessageId, '该卡片中暂未包含可导出的成功配图。');
      return;
    }

    for (const key of keys) {
      await api.sendImage('chat_id', bundle.chatId, key);
    }
    return;
  }

  // 2. 发纯文本：按需输出去除寒暄与 Markdown 符号的干净可复制纯文本
  if (shortcut.type === 'send_plain_text') {
    const rawContent = await resolveAnchorFullCopyText(db, binding.userId, anchor, meta.copyText);
    if (!rawContent.trim()) {
      await api.replyText(bundle.primaryMessageId, '该卡片关联的正文内容为空，暂无可发送的纯文本。');
      return;
    }
    await api.replyText(bundle.primaryMessageId, formatFeishuPlainCopyText(rawContent));
    return;
  }

  // 3. 存一下 / 存到 X 库：直接将该版定稿正文切片入库
  if (shortcut.type === 'save_to_kb') {
    // 3.1 显式目的地未匹配：不写入任何内容，明说并列出可用库名（静默落默认库会让用户事后才发现存错地方）
    if (shortcut.targetKbName && !shortcut.matchedKb) {
      const selectableKbs = await listSelectableKnowledgeBases(
        binding.userId,
        binding.defaultKbId,
        db
      );
      const kbLines = selectableKbs.map((kb, idx) => `${idx + 1}. 《${kb.name}》`).join('  ');
      await api.replyText(
        bundle.primaryMessageId,
        `没找到《${shortcut.targetKbName}》，未入库。\n你的知识库：${kbLines}\n回复「存到 + 库名」重新存。`
      );
      return;
    }

    const copyContent = await resolveAnchorFullCopyText(db, binding.userId, anchor, meta.copyText);

    if (!copyContent.trim()) {
      await api.replyText(bundle.primaryMessageId, '该卡片关联的正文内容为空，无法存入知识库。');
      return;
    }

    let kbId = shortcut.matchedKb?.kbId ?? null;
    let kbName = shortcut.matchedKb?.kbName ?? '';

    if (!kbId) {
      const resolved = await resolveOrCreateDefaultKnowledgeBase(binding.userId, binding, db);
      kbId = resolved.id;
      kbName = resolved.name;
    }

    // 目标知识库活跃态核验（兼容精简 mock）
    const kbFinder = (db as unknown as {
      knowledgeBase?: { findFirst?: (args: unknown) => Promise<{ id: string; name: string } | null> };
    }).knowledgeBase?.findFirst;
    if (typeof kbFinder === 'function') {
      const activeKb = await kbFinder({
        where: { id: kbId, userId: binding.userId, status: 'active' },
        select: { id: true, name: true },
      });
      if (!activeKb) {
        await api.replyText(
          bundle.primaryMessageId,
          `目标知识库《${kbName}》已删除或归档，无法保存，未入库。`
        );
        return;
      }
    }

    const title = meta.shortTitle || `飞书定稿-${new Date().toISOString().slice(11, 16)}`;
    const bodyMarkdown = `# ${title}\n\n${copyContent}`;
    const operationKey = `feishu-shortcut:${bundle.primaryMessageId}`;
    const shortcutChannel = 'feishu_shortcut';

    // 候选配图：状态成功的图算「本应入库」，其中带飞书 image_key 的才取得到
    const generatedImages = Array.isArray(meta.generatedImages) ? meta.generatedImages : [];
    const succeededImages = generatedImages.filter((img) => img.status === 'succeeded');
    const fetchableImages = succeededImages.filter((img) => Boolean(img.feishuImgKey));

    // 若同一次快捷入库消息已存在就绪意图，先发蓝卡后直接交给幂等入库函数复用（避免重复取图与上传）
    const intentFinder = (db as unknown as {
      documentDispatchIntent?: {
        findUnique?: (args: unknown) => Promise<{
          deliveryStage: string;
          document?: { id: string; deletedAt?: Date | null; servingVersion?: number | null } | null;
        } | null>;
      };
    }).documentDispatchIntent?.findUnique;
    if (typeof intentFinder === 'function') {
      const existingIntent = await intentFinder({
        where: {
          userId_knowledgeBaseId_channel_requestId: {
            userId: binding.userId,
            knowledgeBaseId: kbId,
            channel: shortcutChannel,
            requestId: operationKey,
          },
        },
        include: { document: true },
      });
      if (existingIntent) {
        const pendingReply = await api.replyCard(
          bundle.primaryMessageId,
          buildFeishuIngestPendingCard({
            kbName,
            objectLabel: `定稿《${title}》`,
            hasImages: fetchableImages.length > 0,
          })
        );
        await indexMarkdownToKnowledgeBase({
          db,
          storage: deps.storage ?? createStorageProvider(),
          processRagFn: deps.processRagIndexFn ?? processRagIndexJob,
          ragProcessorDeps: deps.ragProcessorDeps,
          api,
          binding,
          bundle,
          pendingMessageId: pendingReply.messageId,
          kbRes: { kbId, kbName, fallbackNotice: null },
          title: `${title}.md`,
          markdown: bodyMarkdown,
          sourceType: 'file',
          contentHash: computeOutputContentHash(
            bodyMarkdown,
            fetchableImages.map((img) => img.feishuImgKey!)
          ),
          operationKey,
          channel: shortcutChannel,
          summaryHint: copyContent.slice(0, 110),
          storedImageCount: fetchableImages.length,
          omittedImageCount: succeededImages.length - fetchableImages.length,
          publicBaseUrl: deps.publicBaseUrl ?? process.env.NEXT_PUBLIC_APP_URL ?? null,
        });
        return;
      }
    }

    // 3.2 预判判重：按「正文 + 全部候选图」查一次，命中即回文字、不发卡（覆盖绝大多数真重复）
    const precheckHash = computeOutputContentHash(
      bodyMarkdown,
      fetchableImages.map((img) => img.feishuImgKey!)
    );
    const precheckDoc = await findExistingOutputDocument(
      db,
      binding.userId,
      kbId,
      precheckHash
    );
    if (precheckDoc) {
      await api.replyText(
        bundle.primaryMessageId,
        `这条已经存进《${kbName}》了，不重复存。`
      );
      return;
    }

    const storage = deps.storage ?? createStorageProvider();
    const processRagFn = deps.processRagIndexFn ?? processRagIndexJob;
    const publicBaseUrl = deps.publicBaseUrl ?? process.env.NEXT_PUBLIC_APP_URL ?? null;

    // 主键先定，配图资产键由它派生（须在取图前拿到）
    const storageKey = buildFeishuMarkdownStorageKey({
      userId: binding.userId,
      timestamp: Date.now(),
      randomToken: randomUUID().slice(0, 8),
    });

    const pendingReply = await api.replyCard(
      bundle.primaryMessageId,
      buildFeishuIngestPendingCard({
        kbName,
        objectLabel: `定稿《${title}》`,
        hasImages: fetchableImages.length > 0,
      })
    );

    // 3.3 取图（只落内存，不上传）：取图放在发卡之后，手机端不出现十几秒无反馈
    const fetched = await fetchOutputImages({
      images: fetchableImages,
      cardMessageId: anchor.externalMessageId,
      api,
    });

    // 3.4 转存配图：包一层存储记住哪些图真的写进去了
    //     最终判重身份必须与「实际入库的图」一致 —— 上传失败或超总体积上限被跳过的图不在身份里，
    //     否则文档指纹会高于实际内容，且「补齐后重存」会被预判指纹永久拦下（ADR-0097 决策 4）
    const uploadedBuffers = new Set<Buffer>();
    const trackingStorage = {
      upload: async (key: string, data: Buffer, contentType?: string): Promise<string> => {
        const result = await storage.upload(key, data, contentType);
        uploadedBuffers.add(data);
        return result;
      },
    };
    const stored = await storeOutputImages({
      fetched,
      storageKey,
      storage: trackingStorage,
    });
    const storedImageKeys = fetched
      .filter((item) => uploadedBuffers.has(item.buffer))
      .map((item) => item.image.feishuImgKey!);

    // 3.5 最终判重：以实际入库的图算身份
    const contentHash = computeOutputContentHash(bodyMarkdown, storedImageKeys);
    const existingDoc = await findExistingOutputDocument(
      db,
      binding.userId,
      kbId,
      contentHash
    );
    if (existingDoc) {
      // 命中重复：回收刚上传的配图资产，不在对象存储里留孤儿文件
      if (typeof storage.delete === 'function') {
        await Promise.allSettled(stored.storedAssetKeys.map((key) => storage.delete(key)));
      }
      await api.patchCard(
        pendingReply.messageId,
        buildFeishuIngestDuplicateSkippedCard({ kbName })
      );
      await api.replyText(
        bundle.primaryMessageId,
        `这条已经存进《${kbName}》了，不重复存。`
      );
      return;
    }

    // 3.6 拼出配图小节；单张失败已被取图环节跳过，未入库张数如实记账
    const markdown = stored.markdownSection
      ? `${bodyMarkdown}\n\n${stored.markdownSection}`
      : bodyMarkdown;
    const omittedImageCount = succeededImages.length - stored.storedAssetKeys.length;

    try {
      await indexMarkdownToKnowledgeBase({
        db,
        storage,
        processRagFn,
        ragProcessorDeps: deps.ragProcessorDeps,
        api,
        binding,
        bundle,
        pendingMessageId: pendingReply.messageId,
        kbRes: { kbId, kbName, fallbackNotice: null },
        title: `${title}.md`,
        markdown,
        sourceType: 'file',
        contentHash,
        operationKey,
        channel: shortcutChannel,
        storageKey,
        preStoredAssetKeys: stored.storedAssetKeys,
        summaryHint: copyContent.slice(0, 110),
        storedImageCount: stored.storedAssetKeys.length,
        omittedImageCount,
        publicBaseUrl,
      });
    } catch (err) {
      // 入库主流程抛错且文档行尚未建立时，收回刚上传的配图资产，避免孤儿文件；
      // 文档已建立则保留资产（文档仍引用它们，后续撤回可正常回收）
      let docExists = true;
      try {
        const created = await db.document.findFirst({
          where: { userId: binding.userId, storageKey },
          select: { id: true },
        });
        docExists = Boolean(created);
      } catch {
        docExists = true;
      }
      if (!docExists && typeof storage.delete === 'function') {
        await Promise.allSettled(stored.storedAssetKeys.map((key) => storage.delete(key)));
      }
      throw err;
    }
    return;
  }

  // 4. 引用失败红卡回复「重试」
  if (shortcut.type === 'retry_failed_task' && deps.onRetryCompositeChat) {
    await deps.onRetryCompositeChat({
      binding,
      bundle,
      api,
      conversationId: anchor.conversationId,
    });
  }
}
