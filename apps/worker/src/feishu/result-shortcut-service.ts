/**
 * 飞书结果卡快捷收尾处理器（R12「存一下 / 存到 X 库」「发原图」与失败卡「重试」，PRD-06）
 */

import { createHash } from 'node:crypto';
import {
  buildFeishuIngestPendingCard,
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

    const title = meta.shortTitle || `飞书定稿-${new Date().toISOString().slice(11, 16)}`;
    const markdown = `# ${title}\n\n${copyContent}`;
    const contentHash = createHash('sha256').update(markdown).digest('hex');

    // 3.2 同一份内容已在目标库 → 不重复入库，避免检索召回两份相同内容
    const existingDoc = await db.document.findFirst({
      where: {
        userId: binding.userId,
        knowledgeBaseId: kbId,
        contentHash,
        deletedAt: null,
      },
      select: { id: true, name: true },
    });
    if (existingDoc) {
      await api.replyText(
        bundle.primaryMessageId,
        `这条已经存进《${kbName}》了，不重复存。`
      );
      return;
    }

    const storage = deps.storage ?? createStorageProvider();
    const processRagFn = deps.processRagIndexFn ?? processRagIndexJob;
    const publicBaseUrl = deps.publicBaseUrl ?? process.env.NEXT_PUBLIC_APP_URL ?? null;

    const pendingReply = await api.replyCard(
      bundle.primaryMessageId,
      buildFeishuIngestPendingCard({ kbName, objectLabel: `定稿《${title}》` })
    );

    // 3.3 配图本轮不入库，绿卡须明示张数，不得静默丢弃
    const omittedImageCount = (meta.generatedImages ?? []).filter(
      (img) => img.status === 'succeeded'
    ).length;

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
      summaryHint: copyContent.slice(0, 110),
      omittedImageCount,
      publicBaseUrl,
    });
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
