/**
 * 对话产物回写知识库服务模块 (AGENT-KB-LOOP / ADR-0034 / ADR-0108)
 *
 * 核心机制：
 * 1. 确定性指纹与幂等意图：按 (userId, knowledgeBaseId, 'web_artifact', operationKey) 唯一识别重试，
 *    内容指纹不同直接抛出冲突异常，绝不覆盖首次保存结果；
 * 2. 锁内有效容量核算：事务内锁定目标库行，校验归属与活跃态，仅统计已发布有效文档与有效切片，
 *    另设在途未发布保护上限防止无界堆积；
 * 3. 执行权与中断恢复：向量化与上传前领取租约 leaseToken，对象键按写入尝试隔离，
 *    失败记录真实进度并回收本次未发布孤儿对象，绝不将未就绪文档置为 ready；
 * 4. 原子发布：经 replaceDocumentChunksInTransaction 同步写入切片、DocumentVersion(ready)、
 *    Document.servingVersion 与投递意图完成态。
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  claimDispatchExecution,
  countActiveServingChunksByUser,
  createDispatchIntentInTransaction,
  createDocumentVersionInTransaction,
  DispatchLeaseLostError,
  DocumentUnavailableError,
  findDispatchIntentByRequestKey,
  prisma,
  recordDispatchFailure,
  replaceDocumentChunksInTransaction,
  type DispatchIntentWithDocument,
  type Document,
} from '@repo/db';
import { createStorageProvider, type StorageProvider } from '@repo/storage';
import { embedTexts, segmentForIndex } from '@repo/text';
import {
  buildArtifactStorageKey,
  estimateTokenCount,
  RAG_CAPACITY_ERROR_MESSAGES,
  RAG_CAPACITY_LIMITS,
  type DepositArtifactInput,
} from '@repo/shared';

const ARTIFACT_DEPOSIT_CHANNEL = 'web_artifact' as const;
const MAX_PENDING_ARTIFACTS_PER_KB = 20 as const;

export interface ArtifactChunkSlice {
  chunkIndex: number;
  content: string;
  contentSegmented: string;
  headingPath: string | null;
  tokenCount: number;
}

/**
 * 目标知识库不存在或无权访问错误（HTTP 404）。
 */
export class ArtifactTargetNotFoundError extends Error {
  constructor(message = '知识库不存在') {
    super(message);
    this.name = 'ArtifactTargetNotFoundError';
  }
}

/**
 * 目标知识库已归档或关联文档已删除等不可用错误（HTTP 409）。
 */
export class ArtifactTargetUnavailableError extends Error {
  constructor(message = '目标知识库或文档当前不可用') {
    super(message);
    this.name = 'ArtifactTargetUnavailableError';
  }
}

/**
 * 同一产物版本内容变更冲突或并发争写/失租冲突错误（HTTP 409）。
 */
export class ArtifactDepositConflictError extends Error {
  constructor(message = '当前产物版本发生内容冲突或执行权变更，请刷新后重试') {
    super(message);
    this.name = 'ArtifactDepositConflictError';
  }
}

/**
 * 知识库有效文档配额、在途未发布保护上限或用户有效切片上限超限错误（HTTP 429）。
 */
export class ArtifactCapacityExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArtifactCapacityExceededError';
  }
}

export type ArtifactDeliveryStage = 'received' | 'queued' | 'processing' | 'ready' | 'failed';

export interface DepositArtifactResult {
  document: Document;
  chunkCount: number;
  deliveryStage: ArtifactDeliveryStage;
  searchable: boolean;
  deduplicated: boolean;
  inProgress: boolean;
  servingVersion: number | null;
}

/**
 * 内存轻量 Markdown / 文本切块器
 * 保持标题层级栈并按段落切片（目标大小 ~500 字符，最大 800 字符）
 */
export function splitArtifactMarkdown(
  content: string,
  targetChunkSize = 500,
  maxChunkSize = 800
): Array<{ chunkIndex: number; content: string; headingPath: string | null; tokenCount: number }> {
  const normalized = content.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const lines = normalized.split('\n');
  const rawSections: Array<{ headingPath: string | null; text: string }> = [];

  const headingStack: Array<{ level: number; text: string }> = [];
  let currentBuffer: string[] = [];

  const getCurrentHeadingPath = (): string | null => {
    return headingStack.length > 0 ? headingStack.map((h) => h.text).join(' > ') : null;
  };

  const flushBuffer = () => {
    const text = currentBuffer.join('\n').trim();
    if (text) {
      rawSections.push({
        headingPath: getCurrentHeadingPath(),
        text,
      });
    }
    currentBuffer = [];
  };

  for (const line of lines) {
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      flushBuffer();
      const level = headingMatch[1].length;
      const text = headingMatch[2].trim();

      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      headingStack.push({ level, text });
      currentBuffer.push(line);
    } else {
      currentBuffer.push(line);
    }
  }
  flushBuffer();

  // 若无标题，兜底作为无标题单段
  if (rawSections.length === 0) {
    rawSections.push({ headingPath: null, text: normalized });
  }

  // 二次分块：对于超过 targetChunkSize 的段落按空行（段落）进一步切开
  const finalChunks: Array<{
    chunkIndex: number;
    content: string;
    headingPath: string | null;
    tokenCount: number;
  }> = [];

  let chunkIndex = 0;

  for (const section of rawSections) {
    if (section.text.length <= targetChunkSize) {
      finalChunks.push({
        chunkIndex: chunkIndex++,
        content: section.text,
        headingPath: section.headingPath,
        tokenCount: estimateTokenCount(section.text),
      });
      continue;
    }

    // 按段落切分
    const paragraphs = section.text.split(/\n\s*\n/);
    let accum = '';

    for (const p of paragraphs) {
      const trimmed = p.trim();
      if (!trimmed) continue;

      if (!accum) {
        accum = trimmed;
      } else if (accum.length + trimmed.length + 2 <= targetChunkSize) {
        accum += '\n\n' + trimmed;
      } else {
        finalChunks.push({
          chunkIndex: chunkIndex++,
          content: accum,
          headingPath: section.headingPath,
          tokenCount: estimateTokenCount(accum),
        });
        accum = trimmed;
      }

      // 如果单段本身超长（大于 maxChunkSize），硬切块
      while (accum.length > maxChunkSize) {
        const slice = accum.slice(0, maxChunkSize);
        finalChunks.push({
          chunkIndex: chunkIndex++,
          content: slice,
          headingPath: section.headingPath,
          tokenCount: estimateTokenCount(slice),
        });
        accum = accum.slice(maxChunkSize).trim();
      }
    }

    if (accum.trim()) {
      finalChunks.push({
        chunkIndex: chunkIndex++,
        content: accum.trim(),
        headingPath: section.headingPath,
        tokenCount: estimateTokenCount(accum.trim()),
      });
    }
  }

  if (finalChunks.length === 0 && normalized) {
    finalChunks.push({
      chunkIndex: 0,
      content: normalized.slice(0, maxChunkSize),
      headingPath: null,
      tokenCount: estimateTokenCount(normalized.slice(0, maxChunkSize)),
    });
  }

  return finalChunks;
}

export interface DepositArtifactServiceParams {
  userId: string;
  knowledgeBaseId: string;
  input: DepositArtifactInput;
  embedTextsFn?: typeof embedTexts;
  segmentFn?: typeof segmentForIndex;
  storage?: StorageProvider;
  leaseMs?: number;
  nowFn?: () => Date;
}

function computeArtifactContentHash(input: DepositArtifactInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        title: input.title.trim(),
        type: input.type,
        content: input.content,
      })
    )
    .digest('hex');
}

function resolveArtifactOperationKey(input: DepositArtifactInput): string {
  return input.requestId?.trim() || `artifact:${input.artifactId}:v${input.artifactVersion ?? 1}`;
}

function isUniqueConstraintError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { code?: string }).code === 'P2002');
}

function buildArtifactMetadata(input: DepositArtifactInput, depositedAtIso: string) {
  return {
    sourceType: 'chat_artifact',
    sourceSessionId: input.sourceSessionId || null,
    sourceArtifactId: input.artifactId,
    artifactVersion: input.artifactVersion ?? 1,
    depositedAt: depositedAtIso,
    artifactType: input.type,
  };
}

async function cleanupUnpublishedObject(storage: StorageProvider | null, key: string | null) {
  if (!storage || !key || typeof storage.delete !== 'function') return;
  try {
    await storage.delete(key);
  } catch (err) {
    console.warn('[depositArtifact] 清理未发布临时对象失败:', { key, err });
  }
}

async function ensureActiveKnowledgeBase(userId: string, knowledgeBaseId: string) {
  const kb = await prisma.knowledgeBase.findUnique({
    where: { id: knowledgeBaseId },
    select: { id: true, userId: true, status: true },
  });
  if (!kb || kb.userId !== userId) {
    throw new ArtifactTargetNotFoundError('知识库不存在');
  }
  if (kb.status !== 'active') {
    throw new ArtifactTargetUnavailableError('该知识库已归档或不可用，暂停保存产物');
  }
}

function buildReadyResult(doc: Document, deduplicated: boolean): DepositArtifactResult {
  return {
    document: doc,
    chunkCount: doc.servingChunkCount || doc.chunkCount,
    deliveryStage: 'ready',
    searchable: true,
    deduplicated,
    inProgress: false,
    servingVersion: doc.servingVersion,
  };
}

function buildInProgressResult(doc: Document): DepositArtifactResult {
  return {
    document: doc,
    chunkCount: 0,
    deliveryStage: 'processing',
    searchable: false,
    deduplicated: true,
    inProgress: true,
    servingVersion: doc.servingVersion,
  };
}

function buildFatalArtifactError(message: string): Error {
  const err = new Error(message);
  (err as { isFatal?: boolean }).isFatal = true;
  return err;
}

/**
 * 产物同步切块向量化入库核心服务（含幂等、中断恢复、并发控制与双版本原子发布）。
 */
export async function depositArtifactToKnowledgeBase(
  params: DepositArtifactServiceParams
): Promise<DepositArtifactResult> {
  const {
    userId,
    knowledgeBaseId,
    input,
    embedTextsFn = embedTexts,
    segmentFn = segmentForIndex,
    leaseMs,
    nowFn = () => new Date(),
  } = params;

  const contentHash = computeArtifactContentHash(input);
  const operationKey = resolveArtifactOperationKey(input);
  const now = nowFn();

  // 辅助：解析已存在的同操作身份意图（幂等复用、冲突拒绝、进行中透出或继续恢复）
  const evaluateExistingIntent = async (
    existing: DispatchIntentWithDocument
  ): Promise<{ returnResult: DepositArtifactResult } | { resumeDocId: string; resumeVersion: number }> => {
    if (existing.contentHash !== contentHash) {
      throw new ArtifactDepositConflictError(
        '该产物版本已保存且内容不同，无法覆盖首次保存结果，请升版或另存'
      );
    }

    if (existing.document.deletedAt !== null) {
      throw new ArtifactTargetUnavailableError('原保存文档已删除，无法继续原操作');
    }

    if (existing.deliveryStage === 'ready' && existing.document.servingVersion !== null) {
      return { returnResult: buildReadyResult(existing.document, true) };
    }

    if (
      existing.deliveryStage === 'processing' &&
      existing.leaseExpiresAt &&
      existing.leaseExpiresAt.getTime() > now.getTime()
    ) {
      return { returnResult: buildInProgressResult(existing.document) };
    }

    // 校验目标库仍活跃后允许继续恢复
    await ensureActiveKnowledgeBase(userId, knowledgeBaseId);

    // 对于非致命且未耗尽的可重试 failed 状态，先原子回退为 queued 以便重新领取租约
    if (
      existing.deliveryStage === 'failed' &&
      !existing.isFatal &&
      existing.attemptCount < existing.maxAttempts
    ) {
      await prisma.documentDispatchIntent.updateMany({
        where: {
          id: existing.id,
          deliveryStage: 'failed',
          isFatal: false,
          attemptCount: { lt: existing.maxAttempts },
        },
        data: {
          deliveryStage: 'queued',
          nextRetryAt: null,
        },
      });
    }

    return {
      resumeDocId: existing.documentId,
      resumeVersion: existing.documentVersion,
    };
  };

  // 1. 先按操作身份查重，命中已就绪/进行中/冲突时立即返回或拒绝（不触发任何切块/向量化/容量占用）
  let targetDocumentId: string;
  let targetVersion = 1;
  let deduplicated = false;
  let cachedChunks: ReturnType<typeof splitArtifactMarkdown> | null = null;

  const existingBefore = await findDispatchIntentByRequestKey({
    userId,
    knowledgeBaseId,
    channel: ARTIFACT_DEPOSIT_CHANNEL,
    requestId: operationKey,
  });

  if (existingBefore) {
    const decision = await evaluateExistingIntent(existingBefore);
    if ('returnResult' in decision) {
      return decision.returnResult;
    }
    targetDocumentId = decision.resumeDocId;
    targetVersion = decision.resumeVersion;
    deduplicated = true;
  } else {
    // 2. 纯内存切块预检，提前计算片数以便事务锁内精准校验用户有效切片容量
    cachedChunks = splitArtifactMarkdown(input.content);
    if (cachedChunks.length === 0) {
      throw buildFatalArtifactError('产物内容不能为空或无法切块');
    }

    const depositedAtIso = now.toISOString();
    const initialStorageKey = buildArtifactStorageKey({
      userId,
      timestamp: now.getTime(),
      randomToken: randomUUID().slice(0, 8),
    });

    // 3. 首次受理事务：锁目标库、核对有效容量、同事务写 Document + DocumentVersion + DocumentDispatchIntent
    try {
      const created = await prisma.$transaction(async (tx) => {
        const lockedKbs = await tx.$queryRaw<
          Array<{ id: string; user_id: string; status: string }>
        >`
          SELECT "id", "user_id", "status"
          FROM "knowledge_bases"
          WHERE "id" = ${knowledgeBaseId}
          FOR UPDATE;
        `;
        const lockedKb = lockedKbs[0];
        if (!lockedKb || lockedKb.user_id !== userId) {
          throw new ArtifactTargetNotFoundError('知识库不存在');
        }
        if (lockedKb.status !== 'active') {
          throw new ArtifactTargetUnavailableError('该知识库已归档或不可用，暂停保存产物');
        }

        // 单库有效文档数仅统计已发布 servingVersion 非空的未删除文档
        const activeDocCount = await tx.document.count({
          where: {
            knowledgeBaseId,
            deletedAt: null,
            servingVersion: { not: null },
          },
        });
        if (activeDocCount >= RAG_CAPACITY_LIMITS.maxDocumentsPerKnowledgeBase) {
          throw new ArtifactCapacityExceededError(RAG_CAPACITY_ERROR_MESSAGES.maxDocuments);
        }

        // 在途未发布文档保护上限，防止无界堆积
        const pendingDocCount = await tx.document.count({
          where: {
            knowledgeBaseId,
            deletedAt: null,
            servingVersion: null,
            status: { in: ['pending', 'processing'] },
          },
        });
        if (pendingDocCount >= MAX_PENDING_ARTIFACTS_PER_KB) {
          throw new ArtifactCapacityExceededError(
            '当前知识库有过多未完成的入库任务，请稍后重试'
          );
        }

        // 用户有效切片数仅统计未删除文档的 servingVersion
        const activeChunkCount = await countActiveServingChunksByUser(userId, tx);
        if (
          activeChunkCount >= RAG_CAPACITY_LIMITS.maxChunksPerUser ||
          activeChunkCount + cachedChunks!.length > RAG_CAPACITY_LIMITS.maxChunksPerUser
        ) {
          throw new ArtifactCapacityExceededError(RAG_CAPACITY_ERROR_MESSAGES.maxChunks);
        }

        const docMetadata = buildArtifactMetadata(input, depositedAtIso);
        const doc = await tx.document.create({
          data: {
            knowledgeBaseId,
            userId,
            name: input.title,
            storageKey: initialStorageKey,
            status: 'pending',
            version: 1,
            servingVersion: null,
            servingStorageKey: null,
            servingChunkCount: 0,
            chunkCount: 0,
            contentHash,
            sourceType: 'chat_artifact',
            tags: input.tags ?? [],
            metadata: docMetadata,
          },
        });

        await createDocumentVersionInTransaction(tx, {
          documentId: doc.id,
          knowledgeBaseId,
          userId,
          version: 1,
          storageKey: initialStorageKey,
          contentHash,
          status: 'pending',
        });

        await createDispatchIntentInTransaction(tx, {
          userId,
          knowledgeBaseId,
          documentId: doc.id,
          documentVersion: 1,
          channel: ARTIFACT_DEPOSIT_CHANNEL,
          requestId: operationKey,
          contentHash,
        });

        return doc;
      });

      targetDocumentId = created.id;
      targetVersion = 1;
    } catch (err) {
      if (!isUniqueConstraintError(err)) {
        throw err;
      }
      // 并发争写触发唯一键冲突：回查胜者意图按幂等/冲突规则响应
      const winner = await findDispatchIntentByRequestKey({
        userId,
        knowledgeBaseId,
        channel: ARTIFACT_DEPOSIT_CHANNEL,
        requestId: operationKey,
      });
      if (!winner) {
        throw new ArtifactDepositConflictError('并发写入冲突，请稍后重试');
      }
      const decision = await evaluateExistingIntent(winner);
      if ('returnResult' in decision) {
        return decision.returnResult;
      }
      targetDocumentId = decision.resumeDocId;
      targetVersion = decision.resumeVersion;
      deduplicated = true;
    }
  }

  // 4. 向量化与上传前领取执行权租约
  const claim = await claimDispatchExecution({
    documentId: targetDocumentId,
    documentVersion: targetVersion,
    leaseMs,
    now: nowFn(),
  });

  if (claim.status === 'already_ready') {
    const readyDoc = await prisma.document.findUnique({ where: { id: targetDocumentId } });
    if (!readyDoc || readyDoc.deletedAt !== null) {
      throw new ArtifactTargetUnavailableError('原保存文档已删除');
    }
    return buildReadyResult(readyDoc, true);
  }

  if (claim.status === 'busy') {
    const busyDoc = await prisma.document.findUnique({ where: { id: targetDocumentId } });
    if (!busyDoc || busyDoc.deletedAt !== null) {
      throw new ArtifactTargetUnavailableError('原保存文档已删除');
    }
    return buildInProgressResult(busyDoc);
  }

  if (claim.status === 'fatal_failed' || claim.status === 'exhausted_failed') {
    throw buildFatalArtifactError(claim.intent.lastError || '产物入库已失败且不可继续自动重试');
  }

  if (claim.status === 'not_found') {
    throw new ArtifactTargetUnavailableError('原保存文档或投递意图不存在');
  }

  const { leaseToken } = claim;
  const attemptToken = `${claim.intent.attemptCount}-${randomUUID().slice(0, 8)}`;
  const attemptStorageKey = buildArtifactStorageKey({
    userId,
    timestamp: nowFn().getTime(),
    randomToken: attemptToken,
  });

  let storage: StorageProvider | null = null;
  let uploadedAttemptKey: string | null = null;

  try {
    // 5. 内存切块（若从已有中断记录恢复则重新切块）
    const rawChunks = cachedChunks ?? splitArtifactMarkdown(input.content);
    if (rawChunks.length === 0) {
      throw buildFatalArtifactError('产物内容不能为空或无法切块');
    }

    // 6. 按写入尝试隔离上传对象存储备份（失败时优雅降级由切片聚合）
    try {
      storage = params.storage ?? createStorageProvider();
      await storage.upload(attemptStorageKey, Buffer.from(input.content, 'utf-8'), 'text/markdown');
      uploadedAttemptKey = attemptStorageKey;
    } catch (storageErr) {
      console.warn('[depositArtifact] 对象存储上传备份警告 (已优雅降级由切片聚合):', storageErr);
    }

    // 7. 统一批量向量化与应用层分词（顺序保持，失败即中止且不置 ready）
    const embeddings = await embedTextsFn(
      rawChunks.map((chunk) => chunk.content),
      {
        feature: 'artifact-deposit',
        context: { userId, knowledgeBaseId, artifactId: input.artifactId },
      }
    );
    const preparedChunks = rawChunks.map((chunk, index) => ({
      ...chunk,
      embedding: embeddings[index],
      contentSegmented: segmentFn(chunk.content),
    }));

    const docMetadata = buildArtifactMetadata(input, nowFn().toISOString());
    const chunkInputs = preparedChunks.map((pc) => ({
      documentId: targetDocumentId,
      knowledgeBaseId,
      userId,
      documentVersion: targetVersion,
      chunkIndex: pc.chunkIndex,
      content: pc.content,
      contentSegmented: pc.contentSegmented,
      headingPath: pc.headingPath,
      tokenCount: pc.tokenCount,
      embedding: pc.embedding,
    }));

    // 8. 单事务原子发布切片、版本记录、servingVersion 与投递意图完成态
    const published = await replaceDocumentChunksInTransaction({
      documentId: targetDocumentId,
      version: targetVersion,
      storageKey: attemptStorageKey,
      chunks: chunkInputs,
      metadata: docMetadata,
      inheritance: {
        sourceType: 'chat_artifact',
        name: input.title,
        storageKey: attemptStorageKey,
        tags: input.tags ?? [],
        metadata: docMetadata,
      },
      leaseToken,
    });

    // 同步当前已发布版本的源资产键到主表 storageKey（严格限定 version/servingVersion，防止覆盖并发新版本）
    await prisma.document.updateMany({
      where: {
        id: targetDocumentId,
        version: targetVersion,
        servingVersion: targetVersion,
        servingStorageKey: attemptStorageKey,
      },
      data: {
        storageKey: attemptStorageKey,
      },
    });

    const refreshedDoc = await prisma.document.findUnique({ where: { id: targetDocumentId } });
    if (!refreshedDoc || refreshedDoc.deletedAt !== null) {
      throw new ArtifactTargetUnavailableError('发布完成时目标文档已不可用');
    }

    return {
      document: refreshedDoc,
      chunkCount: published.chunkCount,
      deliveryStage: 'ready',
      searchable: true,
      deduplicated,
      inProgress: false,
      servingVersion: refreshedDoc.servingVersion,
    };
  } catch (err) {
    // 任一阶段失败立即回收本次未发布隔离对象，绝不污染既有有效版本
    await cleanupUnpublishedObject(storage, uploadedAttemptKey);

    if (err instanceof DispatchLeaseLostError) {
      throw new ArtifactDepositConflictError(err.message);
    }

    if (err instanceof DocumentUnavailableError) {
      await recordDispatchFailure({
        documentId: targetDocumentId,
        documentVersion: targetVersion,
        leaseToken,
        errorMessage: err.message,
        isFatal: true,
        now: nowFn(),
      }).catch(() => undefined);
      throw new ArtifactTargetUnavailableError(err.message);
    }

    const message = err instanceof Error ? err.message : String(err);
    const isFatal = Boolean((err as { isFatal?: boolean })?.isFatal);

    await recordDispatchFailure({
      documentId: targetDocumentId,
      documentVersion: targetVersion,
      leaseToken,
      errorMessage: message,
      isFatal,
      now: nowFn(),
    }).catch(() => undefined);

    throw err;
  }
}
