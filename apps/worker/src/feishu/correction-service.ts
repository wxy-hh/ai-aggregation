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
  buildFeishuIngestPendingCard,
  buildFeishuIngestSuccessCard,
  buildFeishuIngestUndoneCard,
  buildFileStorageKey,
  buildUrlStorageKey,
  collectDocumentStorageKeys,
  type FeishuCardCallbackResponse,
  type FeishuRouteDecision,
} from '@repo/shared';
import { guardedFetch, validateUrlLiteral } from '@repo/shared/server';
import {
  DocumentUnavailableError,
  DocumentVersionConflictError,
  enqueueStorageReclaimTasks,
  getUserChannelSessionAnchor,
  moveDocumentToKnowledgeBase,
  prisma,
  softDeleteUserDocument,
  submitDocumentReuploadVersionInTransaction,
  transitionUserChannelSessionAnchor,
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
import type { FeishuRawCardActionEvent } from './approval-service';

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

/** 撤回软删结果：供慢步骤（存储回收与卡片改灰）复用 */
interface IngestWithdrawalDeletion {
  documentName: string;
  knowledgeBaseName: string;
  storageKey?: string | null;
  sourceType?: string | null;
  metadata?: unknown;
}

/**
 * 撤回第一步：软删入库文档（幂等 —— 重复撤回会命中「已删除」并返回失败）
 */
async function softDeleteIngestedDocument(
  binding: UserChannelBinding,
  anchor: { id: string; docId: string | null },
  db: ChannelDbClient
): Promise<
  { ok: true; deleted: IngestWithdrawalDeletion } | { ok: false; message: string }
> {
  if (!anchor.docId) {
    return {
      ok: false,
      message: '未找到该卡片对应的有效入库文档记录，请确认引用的卡片尚未被清理。',
    };
  }

  const delRes = await softDeleteUserDocument(
    { userId: binding.userId, documentId: anchor.docId },
    db
  );
  if (!delRes.ok) {
    return { ok: false, message: delRes.message };
  }

  return {
    ok: true,
    deleted: {
      documentName: delRes.documentName,
      knowledgeBaseName: delRes.knowledgeBaseName,
      storageKey: delRes.storageKey,
      sourceType: delRes.sourceType,
      metadata: delRes.metadata,
    },
  };
}

/**
 * 撤回第二步：回收对象存储资源 + 原卡改灰
 *
 * 含对象存储删除等慢步骤：卡片按钮通道（3 秒同步约束）把它放后台执行。
 * 锚点迁移由调用方负责（文字通道用无条件更新，按钮通道用 CAS），避免此处与调用方语义打架。
 */
async function finalizeIngestedWithdrawal(input: {
  binding: UserChannelBinding;
  anchor: { id: string; externalMessageId: string };
  api: FeishuBotApi;
  db: ChannelDbClient;
  storage?: StorageProvider;
  deleted: IngestWithdrawalDeletion;
}): Promise<void> {
  const { binding, anchor, api, db, deleted } = input;

  // 撤回即释放该文档在对象存储中的源正文、衍生正文与转存配图资源
  if (deleted.storageKey) {
    const keysToReclaim = collectDocumentStorageKeys({
      userId: binding.userId,
      sourceType: deleted.sourceType || 'file',
      storageKey: deleted.storageKey,
      metadata: deleted.metadata,
    });
    if (keysToReclaim.length > 0) {
      try {
        const storage = input.storage ?? createStorageProvider();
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
      title: deleted.documentName.replace(/\.md$/, ''),
      kbName: deleted.knowledgeBaseName,
    })
  );
}

/**
 * 处理飞书入库绿卡「撤回」按钮回调（`card.action.trigger`，3 秒内同步返回 Toast）
 *
 * 回调载荷无参数：以卡片消息 ID 反查锚点取文档 ID，属主强校验 Fail-Closed。
 */
export async function handleFeishuIngestUndoCardCallback(input: {
  binding: UserChannelBinding;
  rawEvent: FeishuRawCardActionEvent;
  api: FeishuBotApi;
  deps?: FeishuCorrectionDeps;
}): Promise<FeishuCardCallbackResponse> {
  const { binding, rawEvent, api } = input;
  const deps = input.deps ?? {};
  const db = deps.db ?? prisma;

  // 属主强校验 Fail-Closed：仅绑定账号本人可撤回自己的入库内容
  const ownerOpenId = binding.externalUserId?.trim() ?? '';
  const operatorOpenId = rawEvent.operator?.open_id?.trim() ?? '';
  if (!ownerOpenId || !operatorOpenId || operatorOpenId !== ownerOpenId) {
    return {
      toast: { type: 'warning', content: '仅绑定账号本人可撤回入库内容。' },
    };
  }

  const externalMessageId =
    rawEvent.context?.open_message_id?.trim() || rawEvent.open_message_id?.trim() || '';
  if (!externalMessageId) {
    return { toast: { type: 'error', content: '缺少卡片消息标识，无法撤回。' } };
  }

  const anchor = await getUserChannelSessionAnchor(
    binding.userId,
    'feishu',
    externalMessageId,
    db
  );
  if (!anchor) {
    return { toast: { type: 'warning', content: '未找到对应的入库记录。' } };
  }
  if (anchor.anchorType === 'ingest_undone') {
    return { toast: { type: 'info', content: '这条已经撤回过了。' } };
  }
  if (anchor.anchorType !== 'ingest_success' || !anchor.docId) {
    return { toast: { type: 'warning', content: '该卡片不是入库成功记录，无法撤回。' } };
  }

  // 先软删文档、再迁锚点：与 R11 文字撤回保持同一失败语义 —— 软删阶段失败时锚点不变，用户仍可重试
  const softDeleted = await softDeleteIngestedDocument(binding, anchor, db);
  if (!softDeleted.ok) {
    // 文档已不存在：若锚点已是已撤回态则按幂等回执，否则如实报告失败
    const latest = await getUserChannelSessionAnchor(
      binding.userId,
      'feishu',
      externalMessageId,
      db
    );
    if (latest?.anchorType === 'ingest_undone') {
      return { toast: { type: 'info', content: '这条已经撤回过了。' } };
    }
    return { toast: { type: 'error', content: softDeleted.message } };
  }

  // CAS 迁移锚点：并发点击时只有一方能把锚点推进到已撤回态
  let alreadyUndone = false;
  try {
    const cas = await transitionUserChannelSessionAnchor(
      {
        userId: binding.userId,
        channelType: 'feishu',
        externalMessageId,
        expectedAnchorTypes: ['ingest_success'],
        nextAnchorType: 'ingest_undone',
      },
      db
    );
    alreadyUndone = !cas.updated;
  } catch {
    // 锚点迁移失败不阻断撤回：文档已软删，卡片仍需改灰
    alreadyUndone = false;
  }

  // 慢步骤（存储回收与卡片改灰）放后台，保证 3 秒内同步返回 Toast
  void finalizeIngestedWithdrawal({
    binding,
    anchor,
    api,
    db,
    storage: deps.storage,
    deleted: softDeleted.deleted,
  }).catch(() => undefined);

  if (alreadyUndone) {
    return { toast: { type: 'info', content: '这条已经撤回过了。' } };
  }

  return {
    toast: {
      type: 'success',
      content: `已从《${softDeleted.deleted.knowledgeBaseName}》撤回《${softDeleted.deleted.documentName}》。`,
    },
  };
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
    const softDeleted = await softDeleteIngestedDocument(binding, anchor, db);
    if (!softDeleted.ok) {
      await api.replyText(bundle.primaryMessageId, softDeleted.message);
      return;
    }

    await updateUserChannelSessionAnchor(
      binding.userId,
      anchor.id,
      { anchorType: 'ingest_undone' },
      db
    );

    await finalizeIngestedWithdrawal({
      binding,
      anchor,
      api,
      db,
      storage: deps.storage,
      deleted: softDeleted.deleted,
    });

    await api.replyText(
      bundle.primaryMessageId,
      `已从《${softDeleted.deleted.knowledgeBaseName}》撤回《${softDeleted.deleted.documentName}》，原卡片已同步更新。`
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

    const meta = (anchor.payloadMeta ?? {}) as {
      chunkCount?: number;
      storedImageCount?: number;
      omittedImageCount?: number;
    };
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
        storedImageCount: meta.storedImageCount,
        omittedImageCount: meta.omittedImageCount,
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

  // 3. 防重卡「覆盖更新」（按预期版本乐观锁推进，保护正在服务的旧版与并发更新）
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
      expectedVersion?: number;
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

    const currentServingVersion: number | null =
      typeof (existingDoc as { servingVersion?: number | null }).servingVersion === 'number'
        ? (existingDoc as { servingVersion?: number | null }).servingVersion!
        : null;
    const expectedVersion =
      typeof meta.expectedVersion === 'number' && meta.expectedVersion >= 1
        ? meta.expectedVersion
        : existingDoc.version;

    // 前置乐观锁核对：防止在上传新对象前就已经与 Web 或其他渠道并发冲突
    if (expectedVersion !== existingDoc.version) {
      const servingHint =
        currentServingVersion !== null ? `，当前检索版本为 v${currentServingVersion}` : '';
      await api.replyText(
        bundle.primaryMessageId,
        `版本冲突：文档已被更新（当前最新提交版本 v${existingDoc.version}${servingHint}），请刷新后重试。`
      );
      return;
    }

    let nextVersion = expectedVersion + 1;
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

    // 每次覆盖尝试使用独立随机令牌隔离目录，避免并发尝试互相覆盖或误删对方源文件
    const attemptToken = randomUUID().replace(/-/g, '');

    if (pending.kind === 'file' && pending.contentBase64) {
      const buf = Buffer.from(pending.contentBase64, 'base64');
      nextName = pending.fileName || existingDoc.name;
      nextHash = pending.contentHash || sha256Hex(buf);
      nextStorageKey = buildFileStorageKey({
        userId: binding.userId,
        documentId: existingDoc.id,
        version: nextVersion,
        safeFileName: nextName,
        attemptToken,
      });
      nextSourceType = 'file';
      await storage.upload(nextStorageKey, buf, 'application/octet-stream');
    } else if (pending.kind === 'markdown' && pending.markdown) {
      nextName = pending.fileName || existingDoc.name;
      nextHash = pending.contentHash || sha256Hex(pending.markdown);
      nextStorageKey = `docs/${binding.userId}/feishu-md-${existingDoc.id}/v${nextVersion}/${attemptToken}/content.md`;
      nextSourceType = 'file';
      await storage.upload(
        nextStorageKey,
        Buffer.from(pending.markdown, 'utf-8'),
        'text/markdown; charset=utf-8'
      );
    } else if (pending.kind === 'url' && pending.sourceUrl) {
      const guard = validateUrlLiteral(pending.sourceUrl);
      if (!guard.ok) {
        await api.patchCard(
          anchor.externalMessageId,
          buildFeishuIngestFailedCard({
            category: 'anti_crawl',
            reasonDetail: guard.reason,
            kbName: existingDoc.knowledgeBase.name,
            servingVersion: currentServingVersion,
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
            servingVersion: currentServingVersion,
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

    const uploadedKeys = [nextStorageKey, ...newAssetKeys];
    // 仅回收本次尝试新上传的对象：逐个检查删除结果，删除失败或接口不可用时登记 late_worker_orphan 兜底
    const cleanupUploadedKeys = async () => {
      if (uploadedKeys.length === 0) return;
      const failedKeys: string[] = [];
      if (typeof storage.delete === 'function') {
        const settled = await Promise.allSettled(uploadedKeys.map((key) => storage.delete(key)));
        settled.forEach((item, index) => {
          if (item.status === 'rejected') {
            failedKeys.push(uploadedKeys[index]!);
          }
        });
      } else {
        failedKeys.push(...uploadedKeys);
      }
      if (failedKeys.length === 0) return;

      const reclaimDb = db as unknown as {
        storageReclaimTask?: { findFirst?: unknown; create?: unknown };
      };
      if (
        typeof reclaimDb.storageReclaimTask?.findFirst !== 'function' ||
        typeof reclaimDb.storageReclaimTask?.create !== 'function'
      ) {
        console.warn('[feishu/correction] 数据库客户端不支持回收任务表，跳过孤儿回收登记:', failedKeys);
        return;
      }
      try {
        await enqueueStorageReclaimTasks(
          failedKeys.map((key) => ({
            userId: binding.userId,
            knowledgeBaseId: existingDoc.knowledgeBaseId,
            documentId: existingDoc.id,
            documentVersion: nextVersion,
            storageKey: key,
            reason: 'late_worker_orphan' as const,
          })),
          reclaimDb as Parameters<typeof enqueueStorageReclaimTasks>[1]
        );
      } catch (reclaimErr) {
        console.warn('[feishu/correction] 登记存储回收兜底任务失败:', {
          keys: failedKeys,
          error: reclaimErr instanceof Error ? reclaimErr.message : String(reclaimErr),
        });
      }
    };

    // 优先经事务双版本存储原子推进版本，绝不覆写正在服务的 servingVersion
    const dbAny = db as unknown as {
      $transaction?: <T>(fn: (tx: unknown) => Promise<T>) => Promise<T>;
      documentVersion?: { upsert?: unknown };
      documentDispatchIntent?: { create?: unknown };
      document: {
        updateMany?: (args: unknown) => Promise<{ count: number }>;
        findUnique?: (args: unknown) => Promise<{
          version?: number;
          servingVersion?: number | null;
          deletedAt?: Date | null;
          knowledgeBase?: { status?: string };
        } | null>;
        update: (args: unknown) => Promise<unknown>;
      };
    };

    const supportsTransactionalVersion =
      typeof dbAny.$transaction === 'function' &&
      typeof dbAny.documentVersion?.upsert === 'function' &&
      typeof dbAny.documentDispatchIntent?.create === 'function';

    try {
      if (supportsTransactionalVersion) {
        const submitted = await dbAny.$transaction!(async (tx) => {
          const res = await submitDocumentReuploadVersionInTransaction(tx as never, {
            documentId: existingDoc.id,
            knowledgeBaseId: existingDoc.knowledgeBaseId,
            userId: binding.userId,
            name: nextName,
            expectedVersion,
            storageKey: nextStorageKey,
            contentHash: nextHash,
            channel: 'feishu_overwrite',
            requestId: `feishu-overwrite:${bundle.primaryMessageId}`,
          });
          if (nextMetadata) {
            await (tx as { document: { update: (args: unknown) => Promise<unknown> } }).document.update({
              where: { id: existingDoc.id },
              data: { metadata: nextMetadata as object },
            });
          }
          return res;
        });
        nextVersion = submitted.document.version;
      } else if (typeof dbAny.document.updateMany === 'function') {
        const updated = await dbAny.document.updateMany({
          where: {
            id: existingDoc.id,
            userId: binding.userId,
            version: expectedVersion,
            deletedAt: null,
          },
          data: {
            version: nextVersion,
            name: nextName,
            storageKey: nextStorageKey,
            contentHash: nextHash,
            status: currentServingVersion !== null ? 'ready' : 'pending',
            errorMessage: null,
            ...(nextMetadata ? { metadata: nextMetadata as object } : {}),
          },
        });
        if (updated.count === 0) {
          await cleanupUploadedKeys();
          const latest =
            typeof dbAny.document.findUnique === 'function'
              ? await dbAny.document.findUnique({
                  where: { id: existingDoc.id },
                  select: { version: true, servingVersion: true, deletedAt: true },
                })
              : null;
          if (!latest || latest.deletedAt) {
            await api.replyText(bundle.primaryMessageId, '原文档已删除或不可用，无法覆盖更新。');
            return;
          }
          const servingHint =
            typeof latest.servingVersion === 'number'
              ? `，当前检索版本为 v${latest.servingVersion}`
              : '';
          await api.replyText(
            bundle.primaryMessageId,
            `版本冲突：文档已被更新（当前最新提交版本 v${latest.version ?? existingDoc.version}${servingHint}），请刷新后重试。`
          );
          return;
        }
      } else {
        await db.document.update({
          where: { id: existingDoc.id },
          data: {
            version: nextVersion,
            name: nextName,
            storageKey: nextStorageKey,
            contentHash: nextHash,
            // 已有可用服务版本时保持主表 ready，防止构建期间旧版不可检索
            status: currentServingVersion !== null ? 'ready' : 'pending',
            errorMessage: null,
            ...(nextMetadata ? { metadata: nextMetadata as object } : {}),
          },
        });
      }
    } catch (err) {
      await cleanupUploadedKeys();
      if (err instanceof DocumentVersionConflictError) {
        const servingHint =
          err.servingVersion !== null ? `，当前检索版本为 v${err.servingVersion}` : '';
        await api.replyText(
          bundle.primaryMessageId,
          `版本冲突：文档已被更新（当前最新提交版本 v${err.currentVersion}${servingHint}），请刷新后重试。`
        );
        return;
      }
      if (err instanceof DocumentUnavailableError) {
        await api.replyText(bundle.primaryMessageId, '原文档或所属知识库已删除或不可用，无法覆盖更新。');
        return;
      }
      throw err;
    }

    // 旧版仍在服务时，构建期间明确告知「当前仍在使用 vX，正在构建 vY…」
    if (currentServingVersion !== null) {
      await api.patchCard(
        anchor.externalMessageId,
        buildFeishuIngestPendingCard({
          kbName: existingDoc.knowledgeBase.name,
          objectLabel: nextName,
          servingVersion: currentServingVersion,
          latestVersion: nextVersion,
        })
      );
    }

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
      // 新版本已被数据库事务受理并写入 Document.storageKey，源文件必须保留供补投扫描器与队列重试下载，
      // 绝不因一次索引暂时失败删除已受理源文件或旧服务版对象。

      let latestVersion = nextVersion;
      let latestServingVersion: number | null = currentServingVersion;
      let isDeletedOrArchived = false;
      if (typeof dbAny.document.findUnique === 'function') {
        const latest = await dbAny.document
          .findUnique({
            where: { id: existingDoc.id },
            select: {
              version: true,
              servingVersion: true,
              deletedAt: true,
              knowledgeBase: { select: { status: true } },
            },
          })
          .catch(() => null);
        if (latest) {
          if (latest.deletedAt || latest.knowledgeBase?.status === 'archived') {
            isDeletedOrArchived = true;
          }
          if (typeof latest.version === 'number') {
            latestVersion = latest.version;
          }
          if (typeof latest.servingVersion === 'number' || latest.servingVersion === null) {
            latestServingVersion = latest.servingVersion ?? null;
          }
        }
      }

      const reasonDetail = isDeletedOrArchived
        ? '目标文档或所属知识库已删除或归档，本次覆盖未生效'
        : latestVersion > nextVersion
          ? `已有更新版本 v${latestVersion}，本次迟到纠错（v${nextVersion}）未覆盖更新内容`
          : ragRes.errorMessage || '覆盖更新重切片失败';

      await api.patchCard(
        anchor.externalMessageId,
        buildFeishuIngestFailedCard({
          category: 'empty_or_scanned',
          reasonDetail,
          kbName: existingDoc.knowledgeBase.name,
          servingVersion: isDeletedOrArchived ? null : latestServingVersion,
          latestVersion: nextVersion,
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
        version: nextVersion,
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
          servingVersion: nextVersion,
          expectedVersion: nextVersion,
        },
      },
      db
    );
  }
}
