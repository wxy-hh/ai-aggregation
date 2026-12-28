/**
 * 文档双版本存储与并发控制访问层 (DocumentVersionStore · ADR-0108)
 *
 * 核心不变量：
 * 1. 分离最新提交版本（Document.version）与可为空的当前检索版本（Document.servingVersion）；
 * 2. 重传推进版本前锁定文档行，核对 expectedVersion 防止并发覆盖丢失，冲突返回 currentVersion 与 servingVersion；
 * 3. 用户有效切片容量仅统计未删除文档的当前有效检索版本，构建中资源不挤占既有可用资料；
 * 4. 迟到旧版本任务的进度与失败回写不得破坏最新提交版本或当前服务版本状态；
 * 5. 发布事务内校验库活跃、文档未删除、任务版本等于最新提交版本且尚未发布。
 */

import type { Document, DocumentDispatchIntent, DocumentVersion, Prisma } from '@prisma/client';
import { prisma } from '../client';
import { createDispatchIntentInTransaction } from './document-dispatch-store';

type PrismaLike = Prisma.TransactionClient | typeof prisma;

/**
 * 乐观锁版本冲突异常。
 * 当并发重传时请求携带的预期版本落后于数据库当前最新提交版本时抛出。
 */
export class DocumentVersionConflictError extends Error {
  constructor(
    public readonly documentId: string,
    public readonly expectedVersion: number,
    public readonly currentVersion: number,
    public readonly servingVersion: number | null,
    message = `文档已被更新（当前最新提交版本 v${currentVersion}），请刷新后重试`
  ) {
    super(message);
    this.name = 'DocumentVersionConflictError';
  }
}

/**
 * 迟到或已发布旧版本任务异常。
 * 当 v1 服务中、v3 已受理时迟到的 v2，或已发布版本重复尝试发布时抛出。
 */
export class StaleDocumentVersionError extends Error {
  constructor(
    public readonly documentId: string,
    public readonly jobVersion: number,
    public readonly latestVersion: number,
    public readonly servingVersion: number | null,
    message = `文档版本 v${jobVersion} 已过期（当前最新提交版本 v${latestVersion}），放弃发布`
  ) {
    super(message);
    this.name = 'StaleDocumentVersionError';
  }
}

/**
 * 文档不可用异常（已删除、归档或归属不匹配）。
 */
export class DocumentUnavailableError extends Error {
  constructor(
    public readonly documentId: string,
    message = '文档不存在、已删除或所属知识库不可用'
  ) {
    super(message);
    this.name = 'DocumentUnavailableError';
  }
}

/**
 * 有效切片容量超限异常。
 */
export class DocumentCapacityExceededError extends Error {
  constructor(
    public readonly activeChunkCount: number,
    public readonly maxChunksPerUser: number,
    message = '知识库切片数量已达到上限，请先清理部分文档后重试'
  ) {
    super(message);
    this.name = 'DocumentCapacityExceededError';
  }
}

export interface CreateDocumentVersionInput {
  documentId: string;
  knowledgeBaseId: string;
  userId: string;
  version: number;
  storageKey: string;
  derivedContentKey?: string | null;
  contentHash?: string | null;
  status?: string;
  chunkCount?: number;
  errorMessage?: string | null;
  publishedAt?: Date | null;
}

/**
 * 在事务内创建文档版本记录（按 (documentId, version) 幂等写入）。
 */
export async function createDocumentVersionInTransaction(
  tx: PrismaLike,
  input: CreateDocumentVersionInput
): Promise<DocumentVersion> {
  return tx.documentVersion.upsert({
    where: {
      documentId_version: {
        documentId: input.documentId,
        version: input.version,
      },
    },
    create: {
      documentId: input.documentId,
      knowledgeBaseId: input.knowledgeBaseId,
      userId: input.userId,
      version: input.version,
      storageKey: input.storageKey,
      derivedContentKey: input.derivedContentKey ?? null,
      contentHash: input.contentHash ?? null,
      status: input.status ?? 'pending',
      chunkCount: input.chunkCount ?? 0,
      errorMessage: input.errorMessage ?? null,
      publishedAt: input.publishedAt ?? null,
    },
    update: {
      storageKey: input.storageKey,
      derivedContentKey: input.derivedContentKey ?? undefined,
      contentHash: input.contentHash ?? undefined,
    },
  });
}

/**
 * 查询指定文档版本的记录。
 */
export async function findDocumentVersion(
  params: { documentId: string; version: number },
  db: PrismaLike = prisma
): Promise<DocumentVersion | null> {
  return db.documentVersion.findUnique({
    where: {
      documentId_version: {
        documentId: params.documentId,
        version: params.version,
      },
    },
  });
}

/**
 * 批量查询多篇文档的最新版本记录（避免列表接口 N+1 查询）。
 */
export async function findLatestDocumentVersionsByDocumentIds(
  documentIds: string[],
  db: PrismaLike = prisma
): Promise<Map<string, DocumentVersion>> {
  const result = new Map<string, DocumentVersion>();
  if (documentIds.length === 0) return result;

  const versions = await db.documentVersion.findMany({
    where: { documentId: { in: documentIds } },
    orderBy: [{ documentId: 'asc' }, { version: 'desc' }],
  });

  for (const row of versions) {
    if (!result.has(row.documentId)) {
      result.set(row.documentId, row);
    }
  }
  return result;
}

/**
 * 统计用户当前有效检索版本的总切片数。
 * 严格排除已软删除文档、首次构建未完成文档（serving_version IS NULL）及非当前服务版本的在途切片。
 */
export async function countActiveServingChunksByUser(
  userId: string,
  db: PrismaLike = prisma
): Promise<number> {
  const rows = await db.$queryRaw<Array<{ count: number }>>`
    SELECT COUNT(*)::int AS count
    FROM "document_chunks" dc
    INNER JOIN "documents" d ON dc."document_id" = d."id"
    WHERE dc."user_id" = ${userId}
      AND d."deleted_at" IS NULL
      AND d."serving_version" IS NOT NULL
      AND dc."document_version" = d."serving_version";
  `;
  return Number(rows[0]?.count ?? 0);
}

export interface SubmitReuploadVersionParams {
  documentId: string;
  knowledgeBaseId: string;
  userId: string;
  name: string;
  expectedVersion: number;
  storageKey: string;
  contentHash: string;
  channel?: string;
  requestId?: string | null;
  maxChunksPerUser?: number;
}

export interface SubmitReuploadVersionResult {
  document: Document;
  documentVersion: DocumentVersion;
  dispatchIntent: DocumentDispatchIntent;
}

interface LockedDocumentVersionRow {
  id: string;
  knowledge_base_id: string;
  user_id: string;
  version: number;
  serving_version: number | null;
  serving_storage_key: string | null;
  serving_chunk_count: number;
  deleted_at: Date | null;
}

/**
 * 在事务内原子受理文档重传版本：
 * 1. 行级锁锁定 documents 行；
 * 2. 校验存活状态、归属关系及 expectedVersion 乐观锁；
 * 3. 可选复核有效切片容量（仅统计未删除文档的 servingVersion）；
 * 4. 仅推进最新提交版本 version/storageKey/contentHash，绝不改写 servingVersion/servingStorageKey/servingChunkCount；
 * 5. 若无可用旧版（servingVersion === null），将 status 置为 pending；若旧版正在服务，保持 status 为 ready；
 * 6. 同步写入新版本的 DocumentVersion(pending) 与 DocumentDispatchIntent(received)。
 */
export async function submitDocumentReuploadVersionInTransaction(
  tx: Prisma.TransactionClient,
  params: SubmitReuploadVersionParams
): Promise<SubmitReuploadVersionResult> {
  const lockedRows = await tx.$queryRaw<LockedDocumentVersionRow[]>`
    SELECT
      "id",
      "knowledge_base_id",
      "user_id",
      "version",
      "serving_version",
      "serving_storage_key",
      "serving_chunk_count",
      "deleted_at"
    FROM "documents"
    WHERE "id" = ${params.documentId}
    FOR UPDATE;
  `;

  const locked = lockedRows[0];
  if (
    !locked ||
    locked.deleted_at !== null ||
    locked.knowledge_base_id !== params.knowledgeBaseId ||
    locked.user_id !== params.userId
  ) {
    throw new DocumentUnavailableError(params.documentId);
  }

  if (locked.version !== params.expectedVersion) {
    throw new DocumentVersionConflictError(
      params.documentId,
      params.expectedVersion,
      locked.version,
      locked.serving_version
    );
  }

  if (typeof params.maxChunksPerUser === 'number') {
    const activeChunks = await countActiveServingChunksByUser(params.userId, tx);
    if (activeChunks >= params.maxChunksPerUser) {
      throw new DocumentCapacityExceededError(activeChunks, params.maxChunksPerUser);
    }
  }

  const targetVersion = locked.version + 1;

  // 若已有服务版本，保持主表 status='ready' 且不清除 serving* 字段，确保旧版继续可查/可预览/可下载
  const nextDocStatus = locked.serving_version !== null ? 'ready' : 'pending';

  const document = await tx.document.update({
    where: { id: params.documentId },
    data: {
      name: params.name,
      storageKey: params.storageKey,
      version: targetVersion,
      contentHash: params.contentHash,
      status: nextDocStatus,
      errorMessage: null,
    },
  });

  const documentVersion = await createDocumentVersionInTransaction(tx, {
    documentId: params.documentId,
    knowledgeBaseId: params.knowledgeBaseId,
    userId: params.userId,
    version: targetVersion,
    storageKey: params.storageKey,
    contentHash: params.contentHash,
    status: 'pending',
  });

  const dispatchIntent = await createDispatchIntentInTransaction(tx, {
    userId: params.userId,
    knowledgeBaseId: params.knowledgeBaseId,
    documentId: params.documentId,
    documentVersion: targetVersion,
    channel: params.channel ?? 'web_file',
    requestId: params.requestId ?? null,
    contentHash: params.contentHash,
  });

  return {
    document,
    documentVersion,
    dispatchIntent,
  };
}

/**
 * 标记指定文档版本进入处理中状态。
 * 严格保护：
 * - 迟到旧任务（version !== doc.version）只记录自身版本状态，不改写 Document；
 * - 若文档已有 servingVersion 在服务，保持主表 status='ready'，不破坏旧版服务可用性。
 */
export async function markDocumentVersionProcessing(
  params: { documentId: string; version: number; storageKey?: string },
  db: PrismaLike = prisma
): Promise<{ updatedDocument: boolean }> {
  const run = async (tx: PrismaLike) => {
    const docRows = await tx.$queryRaw<Array<{ version: number; serving_version: number | null; deleted_at: Date | null }>>`
      SELECT "version", "serving_version", "deleted_at"
      FROM "documents"
      WHERE "id" = ${params.documentId}
      FOR UPDATE;
    `;
    const doc = docRows[0];
    if (!doc || doc.deleted_at !== null) {
      return { updatedDocument: false };
    }

    await tx.documentVersion.updateMany({
      where: {
        documentId: params.documentId,
        version: params.version,
        status: { in: ['pending', 'failed'] },
      },
      data: {
        status: 'processing',
        errorMessage: null,
      },
    });

    // 迟到旧任务或已有可用服务版本时，不改写主表 status，避免影响正在服务的旧版
    if (params.version !== doc.version || doc.serving_version !== null) {
      return { updatedDocument: false };
    }

    await tx.document.update({
      where: { id: params.documentId },
      data: {
        status: 'processing',
        errorMessage: null,
      },
    });
    return { updatedDocument: true };
  };

  if ('$transaction' in db && typeof db.$transaction === 'function') {
    return db.$transaction((tx) => run(tx));
  }
  return run(db);
}
