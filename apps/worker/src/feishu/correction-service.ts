/**
 * 飞书入库纠错与防重覆盖更新服务（R11，PRD-06）
 *
 * 支持引用历史入库卡片后在聊天流内零切换调整：
 * - 引用入库成功绿卡回复「撤回 / 删除 / 删掉」→ 软删文档，原卡 PATCH 为灰卡；
 * - 引用入库成功绿卡回复「移到 X 库 / 改存到 X 库」→ 事务迁移文档与切片并原位刷新绿卡；
 * - 引用防重提示卡回复「覆盖更新」→ 递增文档 version + 1 重新切片索引并原位刷新绿卡。
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  buildFeishuIngestFailedCard,
  buildFeishuIngestSuccessCard,
  buildFeishuIngestUndoneCard,
  buildFileStorageKey,
  buildUrlStorageKey,
  collectDocumentStorageKeys,
  type FeishuRouteDecision,
} from '@repo/shared';
import { guardedFetch, validateUrlLiteral } from '@repo/shared/server';
import {
  getUserChannelSessionAnchor,
  moveDocumentToKnowledgeBase,
  prisma,
  softDeleteUserDocument,
  updateUserChannelSessionAnchor,
  type ChannelDbClient,
  type UserChannelBinding,
} from '@repo/db';
import { createStorageProvider, type StorageProvider } from '@repo/storage';
import {
  processRagIndexJob,
  type ProcessRagIndexDependencies,
} from '../workers/rag-index/processor';
import { extractContentFromHtml } from '../workers/rag-index/html-extractor';
import {
  fetchAndExtractWebArticle,
  WebArticleHttpError,
} from '../workers/rag-index/web-article-fetcher';
import { mirrorArticleImagesToStorage } from '../workers/rag-index/article-image-mirror';
import type { FeishuBotApi, FeishuMessageBundle } from './types';

export interface FeishuCorrectionDeps {
  db?: ChannelDbClient;
  storage?: StorageProvider;
  processRagIndexFn?: typeof processRagIndexJob;
  ragProcessorDeps?: ProcessRagIndexDependencies;
  guardedFetchFn?: typeof guardedFetch;
  extractHtmlFn?: typeof extractContentFromHtml;
  fallbackFetchFn?: typeof fetch;
  enableUrlFallback?: boolean;
  enableImageMirror?: boolean;
  publicBaseUrl?: string | null;
}

interface PendingReplacePayload {
  kind?: 'file' | 'markdown' | 'url';
  fileName?: string;
  contentBase64?: string;
  markdown?: string;
  sourceUrl?: string;
  contentHash?: string;
}

function sha256Hex(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** 处理引用入库卡片的 R11 纠错与覆盖更新动作 */
export async function handleFeishuIngestCorrection(input: {
  binding: UserChannelBinding;
  bundle: FeishuMessageBundle;
  route: FeishuRouteDecision;
  anchorExternalMessageId: string;
  api: FeishuBotApi;
  deps?: FeishuCorrectionDeps;
}): Promise<void> {
  const { binding, bundle, route, anchorExternalMessageId, api } = input;
  const deps = input.deps ?? {};
  const db = deps.db ?? prisma;
  const action = route.correctionAction;
  if (!action) return;

  const anchor = await getUserChannelSessionAnchor(
    binding.userId,
    'feishu',
    anchorExternalMessageId,
    db
  );

  if (!anchor || !anchor.docId) {
    await api.replyText(
      bundle.primaryMessageId,
      '未找到该卡片对应的有效入库文档记录，请确认引用的卡片尚未被清理。'
    );
    return;
  }

  const publicBaseUrl = deps.publicBaseUrl ?? process.env.NEXT_PUBLIC_APP_URL ?? null;

  // 1. 撤回 / 删除入库
  if (action.type === 'withdraw') {
    const delRes = await softDeleteUserDocument(
      { userId: binding.userId, documentId: anchor.docId },
      db
    );
    if (!delRes.ok) {
      await api.replyText(bundle.primaryMessageId, delRes.message);
      return;
    }

    // 撤回即释放该文档在对象存储中的源正文、衍生正文与转存配图资源
    if (delRes.storageKey) {
      const keysToReclaim = collectDocumentStorageKeys({
        userId: binding.userId,
        sourceType: delRes.sourceType || 'file',
        storageKey: delRes.storageKey,
        metadata: delRes.metadata,
      });
      if (keysToReclaim.length > 0) {
        try {
          const storage = deps.storage ?? createStorageProvider();
          if (typeof storage.delete === 'function') {
            await Promise.allSettled(keysToReclaim.map((key) => storage.delete(key)));
          }
        } catch {
          // 存储清理失败不阻断撤回回执
        }
      }
    }

    await api.patchCard(
      anchor.externalMessageId,
      buildFeishuIngestUndoneCard({
        title: delRes.documentName.replace(/\.md$/, ''),
        kbName: delRes.knowledgeBaseName,
      })
    );

    await updateUserChannelSessionAnchor(binding.userId, anchor.id, {
      anchorType: 'ingest_undone',
    }, db);

    await api.replyText(
      bundle.primaryMessageId,
      `已从《${delRes.knowledgeBaseName}》撤回《${delRes.documentName}》，原卡片已同步更新。`
    );
    return;
  }

  // 2. 移到 X 库（事务同步迁移 Document 与 DocumentChunk）
  if (action.type === 'move_kb') {
    if (!action.matchedKb) {
      await api.replyText(
        bundle.primaryMessageId,
        `未找到与「${action.targetKbName}」匹配的知识库，原文档保留在原库不变。发送「知识库」可查看当前全部库名。`
      );
      return;
    }

    const moveRes = await moveDocumentToKnowledgeBase(
      {
        userId: binding.userId,
        documentId: anchor.docId,
        targetKbId: action.matchedKb.kbId,
      },
      db
    );

    if (!moveRes.ok) {
      await api.replyText(bundle.primaryMessageId, moveRes.message);
      return;
    }

    const meta = (anchor.payloadMeta ?? {}) as { chunkCount?: number };
    const chunkCount = typeof meta.chunkCount === 'number' ? meta.chunkCount : 1;

    await api.patchCard(
      anchor.externalMessageId,
      buildFeishuIngestSuccessCard({
        title: moveRes.documentName.replace(/\.md$/, ''),
        kbId: moveRes.targetKbId,
        kbName: moveRes.targetKbName,
        docId: moveRes.documentId,
        chunkCount,
        summary: `已跨库迁移至《${moveRes.targetKbName}》（共更新 ${moveRes.movedChunkCount} 条检索切片）。`,
        publicBaseUrl,
      })
    );

    await updateUserChannelSessionAnchor(
      binding.userId,
      anchor.id,
      {
        anchorType: 'ingest_success',
        kbId: moveRes.targetKbId,
        payloadMeta: {
          ...meta,
          kbName: moveRes.targetKbName,
          documentName: moveRes.documentName,
          chunkCount,
        },
      },
      db
    );

    await api.replyText(
      bundle.primaryMessageId,
      `已将《${moveRes.documentName}》迁移到《${moveRes.targetKbName}》。`
    );
    return;
  }

  // 3. 防重卡「覆盖更新」（按新内容重跑切片与向量化，递增 version）
  if (action.type === 'overwrite') {
    const storage = deps.storage ?? createStorageProvider();
    const processRagFn = deps.processRagIndexFn ?? processRagIndexJob;

    const existingDoc = await db.document.findFirst({
      where: {
        id: anchor.docId,
        userId: binding.userId,
        deletedAt: null,
      },
      include: {
        knowledgeBase: { select: { id: true, name: true, status: true } },
      },
    });

    if (!existingDoc || existingDoc.knowledgeBase.status !== 'active') {
      await api.replyText(bundle.primaryMessageId, '原文档或所属知识库已不存在，无法覆盖更新。');
      return;
    }

    const meta = (anchor.payloadMeta ?? {}) as {
      pendingReplacePayload?: PendingReplacePayload;
    };
    const pending = meta.pendingReplacePayload;
    if (!pending) {
      await api.replyText(
        bundle.primaryMessageId,
        '当前卡片暂未附带待覆盖版本的内容，请重新发送最新文件或链接并覆盖。'
      );
      return;
    }

    const nextVersion = existingDoc.version + 1;
    let nextStorageKey = existingDoc.storageKey;
    let nextName = existingDoc.name;
    let nextHash = existingDoc.contentHash ?? '';
    let nextSourceType: 'file' | 'url' = existingDoc.sourceType === 'url' ? 'url' : 'file';

    const oldKeys = collectDocumentStorageKeys({
      userId: binding.userId,
      sourceType: existingDoc.sourceType,
      storageKey: existingDoc.storageKey,
      metadata: existingDoc.metadata,
    });
    const baseMeta =
      existingDoc.metadata &&
      typeof existingDoc.metadata === 'object' &&
      !Array.isArray(existingDoc.metadata)
        ? (existingDoc.metadata as Record<string, unknown>)
        : {};
    let nextMetadata: Record<string, unknown> | undefined;
    let newAssetKeys: string[] = [];

    if (pending.kind === 'file' && pending.contentBase64) {
      const buf = Buffer.from(pending.contentBase64, 'base64');
      nextName = pending.fileName || existingDoc.name;
      nextHash = pending.contentHash || sha256Hex(buf);
      nextStorageKey = buildFileStorageKey({
        userId: binding.userId,
        documentId: existingDoc.id,
        version: nextVersion,
        safeFileName: nextName,
      });
      nextSourceType = 'file';
      await storage.upload(nextStorageKey, buf, 'application/octet-stream');
    } else if (pending.kind === 'markdown' && pending.markdown) {
      nextName = pending.fileName || existingDoc.name;
      nextHash = pending.contentHash || sha256Hex(pending.markdown);
      nextStorageKey = `docs/${binding.userId}/feishu-md-${existingDoc.id}/v${nextVersion}/content.md`;
      nextSourceType = 'file';
      await storage.upload(nextStorageKey, Buffer.from(pending.markdown, 'utf-8'), 'text/markdown; charset=utf-8');
    } else if (pending.kind === 'url' && pending.sourceUrl) {
      const guard = validateUrlLiteral(pending.sourceUrl);
      if (!guard.ok) {
        await api.patchCard(
          anchor.externalMessageId,
          buildFeishuIngestFailedCard({
            category: 'anti_crawl',
            reasonDetail: guard.reason,
            kbName: existingDoc.knowledgeBase.name,
          })
        );
        return;
      }
      let extracted;
      try {
        extracted = await fetchAndExtractWebArticle(pending.sourceUrl, {
          guardedFetchFn: deps.guardedFetchFn,
          extractHtmlFn: deps.extractHtmlFn,
          fallbackFetchFn: deps.fallbackFetchFn,
          enableFallback: deps.enableUrlFallback,
        });
      } catch (err) {
        const reasonDetail =
          err instanceof WebArticleHttpError
            ? `重新抓取网页失败（HTTP ${err.status}）`
            : err instanceof Error
              ? err.message
              : '重新抓取网页失败';
        await api.patchCard(
          anchor.externalMessageId,
          buildFeishuIngestFailedCard({
            category: 'anti_crawl',
            reasonDetail,
            kbName: existingDoc.knowledgeBase.name,
          })
        );
        return;
      }
      nextName = extracted.title ? `${extracted.title}.md` : existingDoc.name;
      nextHash = sha256Hex(extracted.markdown);
      nextStorageKey = buildUrlStorageKey({
        userId: binding.userId,
        timestamp: Date.now(),
        randomToken: randomUUID().slice(0, 8),
      });
      nextSourceType = 'url';

      const shouldMirror = deps.enableImageMirror ?? !deps.guardedFetchFn;
      let finalMd = extracted.markdown;
      if (shouldMirror) {
        const mirrored = await mirrorArticleImagesToStorage({
          markdown: extracted.markdown,
          storageKey: nextStorageKey,
          storage,
          platform: extracted.platform,
          guardedFetchFn: deps.guardedFetchFn,
        });
        finalMd = mirrored.markdown;
        newAssetKeys = mirrored.storedAssetKeys;
        nextMetadata = {
          ...baseMeta,
          storedAssetKeys: newAssetKeys,
        };
      }

      await storage.upload(
        nextStorageKey,
        Buffer.from(finalMd, 'utf-8'),
        'text/markdown; charset=utf-8'
      );
    } else {
      await api.replyText(bundle.primaryMessageId, '待覆盖版本载荷不完整，请重新发送原资料。');
      return;
    }

    await db.document.update({
      where: { id: existingDoc.id },
      data: {
        version: nextVersion,
        name: nextName,
        storageKey: nextStorageKey,
        contentHash: nextHash,
        status: 'pending',
        errorMessage: null,
        ...(nextMetadata ? { metadata: nextMetadata as object } : {}),
      },
    });

    const ragRes = await processRagFn(
      {
        documentId: existingDoc.id,
        knowledgeBaseId: existingDoc.knowledgeBaseId,
        userId: binding.userId,
        version: nextVersion,
        storageKey: nextStorageKey,
        fileName: nextName,
        sourceType: nextSourceType,
        ...(existingDoc.sourceUrl ? { sourceUrl: existingDoc.sourceUrl } : {}),
      },
      {
        storage,
        prismaClient: db,
        ...(nextSourceType === 'url' ? { useStoredMarkdown: true } : {}),
        ...(deps.ragProcessorDeps ?? {}),
      }
    );

    if (!ragRes.success) {
      await api.patchCard(
        anchor.externalMessageId,
        buildFeishuIngestFailedCard({
          category: 'empty_or_scanned',
          reasonDetail: ragRes.errorMessage || '覆盖更新重切片失败',
          kbName: existingDoc.knowledgeBase.name,
        })
      );
      return;
    }

    // 覆盖更新成功后回收上一版本对象（正文与旧版转存图片），释放磁盘空间
    if (typeof storage.delete === 'function' && oldKeys.length > 0) {
      const keepSet = new Set([nextStorageKey, ...newAssetKeys]);
      const reclaimOld = oldKeys.filter((k) => !keepSet.has(k));
      if (reclaimOld.length > 0) {
        await Promise.allSettled(reclaimOld.map((k) => storage.delete(k)));
      }
    }

    await api.patchCard(
      anchor.externalMessageId,
      buildFeishuIngestSuccessCard({
        title: nextName.replace(/\.md$/, ''),
        kbId: existingDoc.knowledgeBaseId,
        kbName: existingDoc.knowledgeBase.name,
        docId: existingDoc.id,
        chunkCount: ragRes.chunkCount,
        summary: `已覆盖更新至 v${nextVersion}，检索切片已同步重建。`,
        publicBaseUrl,
      })
    );

    await updateUserChannelSessionAnchor(
      binding.userId,
      anchor.id,
      {
        anchorType: 'ingest_success',
        kbId: existingDoc.knowledgeBaseId,
        docId: existingDoc.id,
        payloadMeta: {
          kbName: existingDoc.knowledgeBase.name,
          documentName: nextName,
          chunkCount: ragRes.chunkCount,
          version: nextVersion,
        },
      },
      db
    );
  }
}
