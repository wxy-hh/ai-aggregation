/**
 * RAG 切片存储访问模块 (ChunkStore)
 *
 * 核心设计契约：
 * 1. 向量列 (embedding vector(1024)) 与词法全文检索生成列 (content_tsv tsvector)
 *    为 Prisma Unsupported 类型，严禁经由 ORM 进行读写，这两类列的读写必须收敛于本模块 raw SQL。
 *    普通预览字段（切片正文、元数据、页码等）不属于该约束，调用方可直接用 Prisma 查询，
 *    不为此增加仅一层转发的间接层。
 * 2. 检索阶段 ACL 权限控制（userId / knowledgeBaseId）必须在 SQL 层前置过滤，严禁全量拉取后在应用层过滤。
 * 3. 稠密向量路基于 cosine 距离运算符 (<=>)，词法检索路基于 simple 字典与 ts_rank_cd。
 */

import { prisma } from '../client';
import type { Prisma } from '@prisma/client';
import {
  buildChunkInheritedMetadata,
  deriveParsedContentKey,
  type ChunkInheritanceFacts,
} from '@repo/shared';
import { buildMetadataFilterClause, type MetadataFilter } from './metadata-filter';
import { DispatchLeaseLostError, completeDispatchIntent } from './document-dispatch-store';
import {
  DocumentUnavailableError,
  StaleDocumentVersionError,
} from './document-version-store';

/**
 * 文档切片记录自声明类型
 */
export interface DocumentChunkRow {
  id: string;
  documentId: string;
  documentName: string;
  knowledgeBaseId: string;
  userId: string;
  documentVersion: number;
  chunkIndex: number;
  content: string;
  contentSegmented: string;
  headingPath: string | null;
  pageNumber: number | null;
  tokenCount: number;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

/**
 * 稠密向量检索命中的文档切片结果
 */
export interface DocumentChunkDenseMatch extends DocumentChunkRow {
  similarity: number;
}

/**
 * 词法全文检索命中的文档切片结果
 */
export interface DocumentChunkLexicalMatch extends DocumentChunkRow {
  rank: number;
}

/**
 * 插入文档切片入参
 */
export interface InsertDocumentChunkInput {
  id?: string;
  documentId: string;
  knowledgeBaseId: string;
  userId: string;
  documentVersion: number;
  chunkIndex: number;
  content: string;
  contentSegmented: string;
  headingPath?: string | null;
  pageNumber?: number | null;
  tokenCount?: number;
  metadata?: Record<string, unknown>;
  embedding: number[];
}

/**
 * 会话记忆切片记录自声明类型
 */
export interface ConversationMemoryChunkRow {
  id: string;
  userId: string;
  sessionId: string;
  messageId: string | null;
  chunkIndex: number;
  content: string;
  contentSegmented: string;
  tokenCount: number;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

/**
 * 插入会话记忆切片入参
 */
export interface InsertMemoryChunkInput {
  id?: string;
  userId: string;
  sessionId: string;
  messageId?: string | null;
  chunkIndex: number;
  content: string;
  contentSegmented: string;
  tokenCount?: number;
  metadata?: Record<string, unknown>;
  embedding: number[];
}

/**
 * 格式化向量数组为 PostgreSQL vector 文本格式
 */
function formatVector(embedding: number[]): string {
  return `[${embedding.join(',')}]`;
}

/**
 * 生成 cuid 兼容的前缀唯一 ID（未指定 id 时使用）
 */
function generateId(): string {
  return 'chk_' + Math.random().toString(36).substring(2, 15) + Date.now().toString(36);
}

/**
 * 批量插入文档切片（使用 raw SQL 写入 Unsupported vector 字段）
 * 支持传入 Prisma 事务客户端在事务内执行
 *
 * 私有原语：仅供本模块内 replaceDocumentChunksInTransaction 与
 * insertDocumentChunksWithInheritance 使用，外部调用者必须经带继承事实的高层接口，
 * 由共享构造规则统一拼装切片元数据 (C1 / ADR-0032 修订)。
 */
async function insertDocumentChunks(
  chunks: InsertDocumentChunkInput[],
  client: Prisma.TransactionClient | typeof prisma = prisma
): Promise<number> {
  if (chunks.length === 0) return 0;

  let insertedCount = 0;
  for (const chunk of chunks) {
    const id = chunk.id || generateId();
    const vectorStr = formatVector(chunk.embedding);
    const metadataStr = JSON.stringify(chunk.metadata ?? {});

    await client.$executeRawUnsafe(
      `
      INSERT INTO "document_chunks" (
        "id", "document_id", "knowledge_base_id", "user_id",
        "document_version", "chunk_index", "content", "content_segmented",
        "heading_path", "page_number", "token_count", "metadata",
        "embedding", "created_at"
      ) VALUES (
        $1, $2, $3, $4,
        $5, $6, $7, $8,
        $9, $10, $11, $12::jsonb,
        $13::vector, CURRENT_TIMESTAMP
      )
      ON CONFLICT ("document_id", "document_version", "chunk_index") DO UPDATE SET
        "content" = EXCLUDED."content",
        "content_segmented" = EXCLUDED."content_segmented",
        "heading_path" = EXCLUDED."heading_path",
        "page_number" = EXCLUDED."page_number",
        "token_count" = EXCLUDED."token_count",
        "metadata" = EXCLUDED."metadata",
        "embedding" = EXCLUDED."embedding";
      `,
      id,
      chunk.documentId,
      chunk.knowledgeBaseId,
      chunk.userId,
      chunk.documentVersion,
      chunk.chunkIndex,
      chunk.content,
      chunk.contentSegmented,
      chunk.headingPath ?? null,
      chunk.pageNumber ?? null,
      chunk.tokenCount ?? 0,
      metadataStr,
      vectorStr
    );
    insertedCount++;
  }

  return insertedCount;
}

/**
 * 删除指定文档的切片（支持指定特定版本或清除全版本）
 * 支持传入 Prisma 事务客户端在事务内执行
 */
export async function deleteDocumentChunks(
  documentId: string,
  version?: number,
  client: Prisma.TransactionClient | typeof prisma = prisma
): Promise<number> {
  if (typeof version === 'number') {
    return client.$executeRaw`
      DELETE FROM "document_chunks"
      WHERE "document_id" = ${documentId} AND "document_version" = ${version};
    `;
  }
  return client.$executeRaw`
    DELETE FROM "document_chunks"
    WHERE "document_id" = ${documentId};
  `;
}

/**
 * 解析阶段负责合并写入 Document.metadata 的字段白名单。
 * 发布事务重读最新用户编辑的 metadata 后，仅用本次解析结果覆盖这些字段（若本次提供），
 * 其余用户自定义属性一律以锁内最新读到的为准，防止覆盖构建期间的人工编辑。
 */
const PARSER_OWNED_METADATA_KEYS = new Set<string>(['outline', 'storedAssetKeys', 'parseCoverage']);

/**
 * 在事务内原子替换文档切片并切换当前检索版本（对齐 QA-007 与 ADR-0108）
 * 严格门控与并发安全步骤：
 * 1. 最先对 documents 行加 FOR UPDATE 锁，校验所属知识库为 active、文档未删除且归属匹配；
 * 2. 校验 params.version === doc.version（拒绝迟到旧任务，防止 v2 晚于 v3 受理后覆写）；
 * 3. 校验该版本尚未成功发布（防重复发布）；
 * 4. 若携带 leaseToken，在同一事务内校验并原子推进投递意图为 ready；
 * 5. 在锁内重读最新 doc.tags 与 doc.metadata，仅合并本次解析负责的字段（如 outline）；
 * 6. 原子写入新版本切片、更新 document_versions（旧版标 superseded，新版标 ready）、
 *    切换 Document.servingVersion / servingStorageKey / servingChunkCount。
 *    任一步骤失败均整体回滚，保留原可用服务版本。
 */
export async function replaceDocumentChunksInTransaction(params: {
  documentId: string;
  version: number;
  chunks: InsertDocumentChunkInput[];
  metadata?: Record<string, unknown>;
  inheritance?: ChunkInheritanceFacts;
  /** 可选源资产对象键（来自索引任务 jobData.storageKey），缺省取文档当前 storageKey */
  storageKey?: string;
  /** 可选派生提纯 Markdown 对象键（DOCX/XLSX/CSV） */
  derivedContentKey?: string | null;
  /** 可选执行权租约令牌：传入时必须在同一事务内校验并原子推进投递意图为 ready */
  leaseToken?: string;
}): Promise<{ chunkCount: number }> {
  return prisma.$transaction(async (tx) => {
    // 1. 最先锁定文档行，并读取最新元数据、标签、版本及知识库状态
    interface LockedDocForPublish {
      id: string;
      knowledge_base_id: string;
      user_id: string;
      name: string;
      source_type: string;
      storage_key: string;
      content_hash: string | null;
      version: number;
      serving_version: number | null;
      tags: string[] | null;
      metadata: Record<string, unknown> | null;
      deleted_at: Date | null;
      kb_status: string;
    }

    const lockedRows = await tx.$queryRaw<LockedDocForPublish[]>`
      SELECT
        d."id",
        d."knowledge_base_id",
        d."user_id",
        d."name",
        d."source_type",
        d."storage_key",
        d."content_hash",
        d."version",
        d."serving_version",
        d."tags",
        d."metadata",
        d."deleted_at",
        kb."status" AS "kb_status"
      FROM "documents" d
      INNER JOIN "knowledge_bases" kb ON d."knowledge_base_id" = kb."id"
      WHERE d."id" = ${params.documentId}
      FOR UPDATE OF d;
    `;

    const lockedDoc = lockedRows[0];
    if (!lockedDoc || lockedDoc.deleted_at !== null || lockedDoc.kb_status !== 'active') {
      throw new DocumentUnavailableError(
        params.documentId,
        !lockedDoc || lockedDoc.deleted_at !== null
          ? '文档不存在或已删除，放弃发布'
          : '所属知识库已归档或不可用，放弃发布'
      );
    }

    // 2. 校验任务版本等于最新提交版本，绝不允许迟到旧任务（如 v2）覆盖新任务（如 v3）
    if (params.version !== lockedDoc.version) {
      throw new StaleDocumentVersionError(
        params.documentId,
        params.version,
        lockedDoc.version,
        lockedDoc.serving_version
      );
    }

    // 3. 校验该版本尚未成功发布
    const existingVersionRow = await tx.documentVersion.findUnique({
      where: {
        documentId_version: {
          documentId: params.documentId,
          version: params.version,
        },
      },
      select: { status: true },
    });
    if (
      existingVersionRow?.status === 'ready' ||
      lockedDoc.serving_version === params.version
    ) {
      throw new StaleDocumentVersionError(
        params.documentId,
        params.version,
        lockedDoc.version,
        lockedDoc.serving_version,
        `文档版本 v${params.version} 已发布，拒绝重复发布`
      );
    }

    // 4. 若携带执行权租约令牌，原子核对并推进投递意图为 ready
    if (params.leaseToken) {
      const completed = await completeDispatchIntent(
        {
          documentId: params.documentId,
          documentVersion: params.version,
          leaseToken: params.leaseToken,
        },
        tx
      );
      if (!completed.updated) {
        throw new DispatchLeaseLostError(params.documentId, params.version);
      }
    }

    // 5. 锁内重读并合并最新 tags 与 metadata：仅覆盖解析负责的字段，保留用户并发编辑的属性
    const latestTags = Array.isArray(lockedDoc.tags) ? lockedDoc.tags : [];
    const latestMetadata =
      lockedDoc.metadata &&
      typeof lockedDoc.metadata === 'object' &&
      !Array.isArray(lockedDoc.metadata)
        ? { ...lockedDoc.metadata }
        : {};

    const mergedDocMetadata: Record<string, unknown> = { ...latestMetadata };
    if (params.metadata) {
      // 若本次解析未产出新的 outline，则清理旧版遗留的 outline
      if (!('outline' in params.metadata)) {
        delete mergedDocMetadata.outline;
      }
      for (const [key, value] of Object.entries(params.metadata)) {
        if (PARSER_OWNED_METADATA_KEYS.has(key) || !(key in mergedDocMetadata)) {
          mergedDocMetadata[key] = value;
        }
      }
    }

    const effectiveStorageKey = params.storageKey ?? lockedDoc.storage_key;
    const inheritedMetadata = buildChunkInheritedMetadata({
      sourceType: params.inheritance?.sourceType ?? lockedDoc.source_type,
      name: params.inheritance?.name ?? lockedDoc.name,
      storageKey: effectiveStorageKey,
      tags: latestTags,
      metadata: mergedDocMetadata,
    });

    const chunksToInsert = params.chunks.map((chunk) => ({
      ...chunk,
      metadata: { ...inheritedMetadata, ...(chunk.metadata ?? {}) },
    }));

    // 6. 事务内清理旧版本与当前版本残留切片（所有门控通过后才执行，任一失败整体回滚保留原服务版）
    await tx.$executeRaw`
      DELETE FROM "document_chunks"
      WHERE "document_id" = ${params.documentId}
        AND ("document_version" < ${params.version} OR "document_version" = ${params.version});
    `;

    // 7. 事务内插入新版本切片
    await insertDocumentChunks(chunksToInsert, tx);

    // 8. 原子切换 document_versions：旧的 ready 版本标记为 superseded，当前版本标记为 ready
    const now = new Date();
    await tx.documentVersion.updateMany({
      where: {
        documentId: params.documentId,
        version: { not: params.version },
        status: 'ready',
      },
      data: {
        status: 'superseded',
      },
    });

    await tx.documentVersion.upsert({
      where: {
        documentId_version: {
          documentId: params.documentId,
          version: params.version,
        },
      },
      create: {
        documentId: params.documentId,
        knowledgeBaseId: lockedDoc.knowledge_base_id,
        userId: lockedDoc.user_id,
        version: params.version,
        storageKey: effectiveStorageKey,
        derivedContentKey: params.derivedContentKey ?? null,
        contentHash: lockedDoc.content_hash,
        status: 'ready',
        chunkCount: chunksToInsert.length,
        errorMessage: null,
        publishedAt: now,
      },
      update: {
        storageKey: effectiveStorageKey,
        derivedContentKey: params.derivedContentKey ?? undefined,
        status: 'ready',
        chunkCount: chunksToInsert.length,
        errorMessage: null,
        publishedAt: now,
      },
    });

    // 9. 事务内原子切换主表当前检索版本与就绪态
    await tx.document.update({
      where: { id: params.documentId },
      data: {
        status: 'ready',
        servingVersion: params.version,
        servingStorageKey: effectiveStorageKey,
        servingChunkCount: chunksToInsert.length,
        chunkCount: chunksToInsert.length,
        errorMessage: null,
        metadata: mergedDocMetadata as Prisma.InputJsonValue,
      },
    });

    // 10. 正式切换版本瞬间暂停依赖旧版本的非独立 FAQ，并标记旧版依赖为 invalidated_version_changed
    // 仅在真正换版发布时执行（首次发布无旧版依赖），绝不修改 enabled 与 editRevision
    if (lockedDoc.serving_version !== null && lockedDoc.serving_version < params.version) {
      const staleDeps = await tx.knowledgeSourceDependency.findMany({
        where: {
          userId: lockedDoc.user_id,
          consumerType: 'knowledge_faq',
          sourceDocumentId: params.documentId,
          status: 'active',
          OR: [
            { sourceDocumentVersion: null },
            { sourceDocumentVersion: { lt: params.version } },
          ],
        },
        select: { id: true, consumerId: true },
      });

      const faqOrConditions: Prisma.KnowledgeFaqWhereInput[] = [
        {
          sourceDocumentId: params.documentId,
          OR: [
            { sourceDocumentVersion: null },
            { sourceDocumentVersion: { lt: params.version } },
          ],
        },
      ];
      if (staleDeps.length > 0) {
        faqOrConditions.push({ id: { in: staleDeps.map((dep) => dep.consumerId) } });
      }

      await tx.knowledgeFaq.updateMany({
        where: {
          userId: lockedDoc.user_id,
          isIndependent: false,
          OR: faqOrConditions,
        },
        data: {
          reviewStatus: 'pending_review',
          reviewReason: `来源文档已切换至 v${params.version}，等待换版核验`,
          revalidationEpoch: { increment: 1 },
        },
      });

      if (staleDeps.length > 0) {
        await tx.knowledgeSourceDependency.updateMany({
          where: {
            id: { in: staleDeps.map((dep) => dep.id) },
            status: 'active',
          },
          data: {
            status: 'invalidated_version_changed',
            invalidationReason: `version_changed_to_v${params.version}`,
            invalidatedAt: now,
          },
        });
      }
    }

    return { chunkCount: chunksToInsert.length };
  });
}

/**
 * 带继承事实的文档切片批量插入（C1：ArtifactKnowledgeDeposit 等同步入库路径使用）
 * 切片 metadata 由共享构造规则统一拼装，调用者不再自行拼元数据。
 */
export async function insertDocumentChunksWithInheritance(
  chunks: InsertDocumentChunkInput[],
  inheritance: ChunkInheritanceFacts,
  client: Prisma.TransactionClient | typeof prisma = prisma
): Promise<number> {
  const inheritedMetadata = buildChunkInheritedMetadata(inheritance);
  return insertDocumentChunks(
    chunks.map((chunk) => ({
      ...chunk,
      metadata: { ...inheritedMetadata, ...(chunk.metadata ?? {}) },
    })),
    client
  );
}

/**
 * 回填切片缺失的系统派生键（B 层）核心逻辑 (migrations/002 的数据面)
 *
 * 仅补齐缺失的 sourceType / fileName / storageKey / parsedContentKey
 * （从 documents 主表权威重算），不触碰 tags 与自定义键，不覆盖已有值。
 * 按文档游标分批，幂等可重跑（二次执行 updatedChunks 为 0）。
 */
export async function reconcileChunkMetadataFields(params?: {
  onProgress?: (doc: { id: string; name: string }, updatedChunks: number) => void;
  batchSize?: number;
}): Promise<{
  processedDocs: number;
  updatedChunks: number;
  details: Record<
    string,
    { name: string; oldValues: Record<string, unknown>; newValues: Record<string, unknown>; updatedChunks: number }
  >;
}> {
  const batchSize = params?.batchSize ?? 100;
  const details: Record<
    string,
    { name: string; oldValues: Record<string, unknown>; newValues: Record<string, unknown>; updatedChunks: number }
  > = {};
  let processedDocs = 0;
  let updatedChunksTotal = 0;
  let cursor: string | null = null;

  const findDirtyDocs = async (afterId: string | null): Promise<Array<{ document_id: string }>> => {
    const dirtyCondition = `
      AND (
        NOT (dc.metadata ? 'sourceType')
        OR NOT (dc.metadata ? 'storageKey')
        OR NOT (dc.metadata ? 'fileName')
        OR NOT (dc.metadata ? 'parsedContentKey')
      )`;
    if (afterId) {
      return prisma.$queryRawUnsafe(
        `SELECT DISTINCT dc.document_id
         FROM "document_chunks" dc
         JOIN "documents" d ON d.id = dc.document_id
         WHERE d.deleted_at IS NULL
           AND dc.document_id > $1
           ${dirtyCondition}
         ORDER BY dc.document_id
         LIMIT $2;`,
        afterId,
        batchSize
      );
    }
    return prisma.$queryRawUnsafe(
      `SELECT DISTINCT dc.document_id
       FROM "document_chunks" dc
       JOIN "documents" d ON d.id = dc.document_id
       WHERE d.deleted_at IS NULL
         ${dirtyCondition}
       ORDER BY dc.document_id
       LIMIT $1;`,
      batchSize
    );
  };

  for (;;) {
    const dirtyDocs = await findDirtyDocs(cursor);
    if (dirtyDocs.length === 0) break;
    cursor = dirtyDocs[dirtyDocs.length - 1].document_id;

    for (const row of dirtyDocs) {
      const doc = await prisma.document.findUnique({
        where: { id: row.document_id },
        select: { id: true, name: true, sourceType: true, storageKey: true },
      });
      if (!doc) continue;

      const newValues: Record<string, unknown> = {
        sourceType: doc.sourceType,
        fileName: doc.name,
        storageKey: doc.storageKey,
        parsedContentKey: deriveParsedContentKey(doc.storageKey),
      };

      // 记录修复前的旧值供审计（缺失键为 null）
      const beforeChunks = await prisma.$queryRaw<Array<{ metadata: Record<string, unknown> }>>`
        SELECT "metadata" FROM "document_chunks"
        WHERE "document_id" = ${doc.id} AND "document_version" = (
          SELECT COALESCE("serving_version", "version") FROM "documents" WHERE "id" = ${doc.id}
        )
        LIMIT 1;
      `;
      const oldMetadata = (beforeChunks[0]?.metadata ?? {}) as Record<string, unknown>;
      const oldValues: Record<string, unknown> = {};
      for (const key of Object.keys(newValues)) {
        oldValues[key] = oldMetadata[key] ?? null;
      }

      const updated = await prisma.$executeRaw`
        UPDATE "document_chunks" dc
        SET "metadata" = dc."metadata" || jsonb_build_object(
          'sourceType', ${doc.sourceType},
          'fileName', ${doc.name},
          'storageKey', ${doc.storageKey},
          'parsedContentKey', ${deriveParsedContentKey(doc.storageKey)}
        )
        FROM "documents" d
        WHERE dc."document_id" = d.id
          AND dc."document_id" = ${doc.id}
          AND dc."document_version" = COALESCE(d."serving_version", d."version")
          AND (
            NOT (dc."metadata" ? 'sourceType')
            OR NOT (dc."metadata" ? 'storageKey')
            OR NOT (dc."metadata" ? 'fileName')
            OR NOT (dc."metadata" ? 'parsedContentKey')
          );
      `;

      processedDocs += 1;
      updatedChunksTotal += updated;
      details[doc.id] = { name: doc.name, oldValues, newValues, updatedChunks: updated };
      params?.onProgress?.({ id: doc.id, name: doc.name }, updated);
    }
  }

  return { processedDocs, updatedChunks: updatedChunksTotal, details };
}

/**
 * 转义 SQL LIKE 查询中的特殊通配符（%、_ 与 \）以防止注入或通配符放大攻击 (S-H2 / security.md)
 */
function escapeLikeWildcards(text: string): string {
  return text.replace(/([%_\\])/g, '\\$1');
}

/**
 * 稠密向量相似度检索（基于 cosine 距离 <=>，SQL 层前置执行用户/知识库 ACL、软删除过滤、有效服务版本过滤与章节路径前缀收敛）
 */
export async function searchDocumentChunksDense(params: {
  userId: string;
  knowledgeBaseId: string;
  queryVector: number[];
  topK?: number;
  filter?: MetadataFilter;
  headingPath?: string | null;
  documentId?: string | null;
  /** 可选显式指定检索版本；若不等于当前 servingVersion（未就绪或已失效）则不返回旧版代答 */
  documentVersion?: number | null;
}): Promise<DocumentChunkDenseMatch[]> {
  const {
    userId,
    knowledgeBaseId,
    queryVector,
    topK = 20,
    filter,
    headingPath,
    documentId,
    documentVersion,
  } = params;
  const vectorStr = formatVector(queryVector);

  const filterRes = buildMetadataFilterClause(filter, 4, 'dc');
  const whereClauses = [
    `dc."user_id" = $2`,
    `dc."knowledge_base_id" = $3`,
    `kb."status" = 'active'`,
    `d."deleted_at" IS NULL`,
    `d."serving_version" IS NOT NULL`,
    `dc."document_version" = d."serving_version"`,
    `dc."embedding" IS NOT NULL`,
    ...filterRes.sqlClauses,
  ];

  let currentParamIndex = filterRes.nextParamIndex;
  const extraParams: unknown[] = [];

  if (headingPath) {
    const escaped = escapeLikeWildcards(headingPath);
    whereClauses.push(`(dc."heading_path" = $${currentParamIndex} OR dc."heading_path" LIKE $${currentParamIndex + 1} || ' > %')`);
    extraParams.push(headingPath, escaped);
    currentParamIndex += 2;
  }

  if (documentId) {
    whereClauses.push(`dc."document_id" = $${currentParamIndex}`);
    extraParams.push(documentId);
    currentParamIndex++;
  }

  if (typeof documentVersion === 'number') {
    whereClauses.push(`dc."document_version" = $${currentParamIndex}`);
    extraParams.push(documentVersion);
    currentParamIndex++;
  }

  const limitPlaceholder = `$${currentParamIndex}`;
  const queryParams = [vectorStr, userId, knowledgeBaseId, ...filterRes.params, ...extraParams, topK];

  interface RawDenseRow {
    id: string;
    document_id: string;
    document_name: string;
    knowledge_base_id: string;
    user_id: string;
    document_version: number;
    chunk_index: number;
    content: string;
    content_segmented: string;
    heading_path: string | null;
    page_number: number | null;
    token_count: number;
    metadata: Record<string, unknown>;
    created_at: Date;
    similarity: number;
  }

  const rows = await prisma.$queryRawUnsafe<RawDenseRow[]>(
    `
    SELECT
      dc."id",
      dc."document_id",
      d."name" AS "document_name",
      dc."knowledge_base_id",
      dc."user_id",
      dc."document_version",
      dc."chunk_index",
      dc."content",
      dc."content_segmented",
      dc."heading_path",
      dc."page_number",
      dc."token_count",
      dc."metadata",
      dc."created_at",
      (1 - (dc."embedding" <=> $1::vector)) AS "similarity"
    FROM "document_chunks" dc
    INNER JOIN "documents" d ON dc."document_id" = d."id"
    INNER JOIN "knowledge_bases" kb ON d."knowledge_base_id" = kb."id"
    WHERE ${whereClauses.join('\n      AND ')}
    ORDER BY dc."embedding" <=> $1::vector ASC
    LIMIT ${limitPlaceholder};
    `,
    ...queryParams
  );

  return rows.map((row) => ({
    id: row.id,
    documentId: row.document_id,
    documentName: row.document_name,
    knowledgeBaseId: row.knowledge_base_id,
    userId: row.user_id,
    documentVersion: row.document_version,
    chunkIndex: row.chunk_index,
    content: row.content,
    contentSegmented: row.content_segmented,
    headingPath: row.heading_path,
    pageNumber: row.page_number,
    tokenCount: row.token_count,
    metadata: row.metadata,
    createdAt: row.created_at,
    similarity: Number(row.similarity),
  }));
}

/**
 * 词法全文检索（基于 ts_rank_cd 与 content_tsv 生成列，SQL 层前置执行用户/知识库 ACL、软删除过滤、有效服务版本过滤与章节路径前缀收敛）
 */
export async function searchDocumentChunksLexical(params: {
  userId: string;
  knowledgeBaseId: string;
  query: string;
  topK?: number;
  filter?: MetadataFilter;
  headingPath?: string | null;
  documentId?: string | null;
  /** 可选显式指定检索版本；若不等于当前 servingVersion（未就绪或已失效）则不返回旧版代答 */
  documentVersion?: number | null;
}): Promise<DocumentChunkLexicalMatch[]> {
  const {
    userId,
    knowledgeBaseId,
    query,
    topK = 20,
    filter,
    headingPath,
    documentId,
    documentVersion,
  } = params;

  const filterRes = buildMetadataFilterClause(filter, 4, 'dc');
  const baseWhereClauses = [
    `dc."user_id" = $2`,
    `dc."knowledge_base_id" = $3`,
    `kb."status" = 'active'`,
    `d."deleted_at" IS NULL`,
    `d."serving_version" IS NOT NULL`,
    `dc."document_version" = d."serving_version"`,
    ...filterRes.sqlClauses,
  ];

  let currentParamIndex = filterRes.nextParamIndex;
  const extraParams: unknown[] = [];

  if (headingPath) {
    const escaped = escapeLikeWildcards(headingPath);
    baseWhereClauses.push(`(dc."heading_path" = $${currentParamIndex} OR dc."heading_path" LIKE $${currentParamIndex + 1} || ' > %')`);
    extraParams.push(headingPath, escaped);
    currentParamIndex += 2;
  }

  if (documentId) {
    baseWhereClauses.push(`dc."document_id" = $${currentParamIndex}`);
    extraParams.push(documentId);
    currentParamIndex++;
  }

  if (typeof documentVersion === 'number') {
    baseWhereClauses.push(`dc."document_version" = $${currentParamIndex}`);
    extraParams.push(documentVersion);
    currentParamIndex++;
  }

  const limitPlaceholder = `$${currentParamIndex}`;
  const queryParams = [query, userId, knowledgeBaseId, ...filterRes.params, ...extraParams, topK];

  interface RawLexicalRow {
    id: string;
    document_id: string;
    document_name: string;
    knowledge_base_id: string;
    user_id: string;
    document_version: number;
    chunk_index: number;
    content: string;
    content_segmented: string;
    heading_path: string | null;
    page_number: number | null;
    token_count: number;
    metadata: Record<string, unknown>;
    created_at: Date;
    rank: number;
  }

  let rows = await prisma.$queryRawUnsafe<RawLexicalRow[]>(
    `
    SELECT
      dc."id",
      dc."document_id",
      d."name" AS "document_name",
      dc."knowledge_base_id",
      dc."user_id",
      dc."document_version",
      dc."chunk_index",
      dc."content",
      dc."content_segmented",
      dc."heading_path",
      dc."page_number",
      dc."token_count",
      dc."metadata",
      dc."created_at",
      ts_rank_cd(dc."content_tsv", plainto_tsquery('simple', $1)) AS "rank"
    FROM "document_chunks" dc
    INNER JOIN "documents" d ON dc."document_id" = d."id"
    INNER JOIN "knowledge_bases" kb ON d."knowledge_base_id" = kb."id"
    WHERE ${[...baseWhereClauses, `dc."content_tsv" @@ plainto_tsquery('simple', $1)`].join('\n      AND ')}
    ORDER BY "rank" DESC
    LIMIT ${limitPlaceholder};
    `,
    ...queryParams
  );

  // 若默认严格 AND 未命中且包含多词，使用 OR (to_tsquery) 平滑降级
  if (rows.length === 0 && query && query.includes(' ')) {
    const rawTokens = query.split(/\s+/).map((t) => t.trim()).filter((t) => t.length > 0);
    const cleanTokens = rawTokens
      .map((t) => t.replace(/[^a-zA-Z0-9_一-龥]/g, ''))
      .filter((t) => t.length > 0);

    if (cleanTokens.length > 0) {
      const orQuery = cleanTokens.join(' | ');
      try {
        const orRows = await prisma.$queryRawUnsafe<RawLexicalRow[]>(
          `
          SELECT
            dc."id",
            dc."document_id",
            d."name" AS "document_name",
            dc."knowledge_base_id",
            dc."user_id",
            dc."document_version",
            dc."chunk_index",
            dc."content",
            dc."content_segmented",
            dc."heading_path",
            dc."page_number",
            dc."token_count",
            dc."metadata",
            dc."created_at",
            ts_rank_cd(dc."content_tsv", to_tsquery('simple', $1)) AS "rank"
          FROM "document_chunks" dc
          INNER JOIN "documents" d ON dc."document_id" = d."id"
          INNER JOIN "knowledge_bases" kb ON d."knowledge_base_id" = kb."id"
          WHERE ${[...baseWhereClauses, `dc."content_tsv" @@ to_tsquery('simple', $1)`].join('\n            AND ')}
          ORDER BY "rank" DESC
          LIMIT ${limitPlaceholder};
          `,
          orQuery,
          userId,
          knowledgeBaseId,
          ...filterRes.params,
          ...extraParams,
          topK
        );
        if (orRows.length > 0) {
          rows = orRows;
        }
      } catch {
        // 忽略降级解析异常，维持原空结果
      }
    }
  }

  return rows.map((row) => ({
    id: row.id,
    documentId: row.document_id,
    documentName: row.document_name,
    knowledgeBaseId: row.knowledge_base_id,
    userId: row.user_id,
    documentVersion: row.document_version,
    chunkIndex: row.chunk_index,
    content: row.content,
    contentSegmented: row.content_segmented,
    headingPath: row.heading_path,
    pageNumber: row.page_number,
    tokenCount: row.token_count,
    metadata: row.metadata,
    createdAt: row.created_at,
    rank: Number(row.rank),
  }));
}

/**
 * 顺序章节通读窗口返回结果（工单 20）
 */
export interface SequentialChapterWindowResult {
  /** 本窗口实际返回的连续切片 */
  chunks: DocumentChunkRow[];
  /** 实际已读切片索引闭区间 [start, end]；为空时 null */
  readChunkRange: [number, number] | null;
  /** 目标范围内总切片数 */
  totalChunksInScope: number;
  /** 后续是否仍有未读切片 */
  hasMore: boolean;
  /** 建议的下一批续读起点 chunk_index；已读完时 null */
  nextChunkIndex: number | null;
  /** 本次读取的文档当前服务版本号；多文档或未命中时 null */
  documentVersion: number | null;
  /** 调用方传入的旧游标版本与当前服务版本是否不一致 */
  versionChanged: boolean;
  /** 因换版拒绝沿用旧位置并重置到新版开头时为 true */
  resetToStart: boolean;
  /** 未覆盖全部相关行时的禁止全表极值警告文案 */
  partialCoverageWarning: string | null;
}

/**
 * 章节顺序连续切片提取（基于 chunk_index 升序，支持指定 headingPath 前缀收敛、documentId 与 startChunkIndex 续读，ADR-0036 / 工单 20）
 */
export async function getSequentialChapterChunks(params: {
  userId: string;
  knowledgeBaseId: string;
  headingPath?: string | null;
  documentId?: string | null;
  /** 可选显式指定检索版本；若不等于当前 servingVersion 则不返回旧版代答 */
  documentVersion?: number | null;
  /** 可选续读起始切片序号（含该序号，chunk_index >= startChunkIndex） */
  startChunkIndex?: number;
  limit?: number;
}): Promise<DocumentChunkRow[]> {
  const {
    userId,
    knowledgeBaseId,
    headingPath,
    documentId,
    documentVersion,
    startChunkIndex,
    limit = 20,
  } = params;

  const whereClauses = [
    `dc."user_id" = $1`,
    `dc."knowledge_base_id" = $2`,
    `d."deleted_at" IS NULL`,
    `d."serving_version" IS NOT NULL`,
    `dc."document_version" = d."serving_version"`,
  ];
  const queryParams: unknown[] = [userId, knowledgeBaseId];
  let paramIdx = 3;

  if (headingPath) {
    const escaped = escapeLikeWildcards(headingPath);
    whereClauses.push(`(dc."heading_path" = $${paramIdx} OR dc."heading_path" LIKE $${paramIdx + 1} || ' > %')`);
    queryParams.push(headingPath, escaped);
    paramIdx += 2;
  }

  if (documentId) {
    whereClauses.push(`dc."document_id" = $${paramIdx}`);
    queryParams.push(documentId);
    paramIdx++;
  }

  if (typeof documentVersion === 'number') {
    whereClauses.push(`dc."document_version" = $${paramIdx}`);
    queryParams.push(documentVersion);
    paramIdx++;
  }

  if (typeof startChunkIndex === 'number' && Number.isInteger(startChunkIndex) && startChunkIndex > 0) {
    whereClauses.push(`dc."chunk_index" >= $${paramIdx}`);
    queryParams.push(startChunkIndex);
    paramIdx++;
  }

  const limitPlaceholder = `$${paramIdx}`;
  queryParams.push(limit);

  interface RawSequentialRow {
    id: string;
    document_id: string;
    document_name: string;
    knowledge_base_id: string;
    user_id: string;
    document_version: number;
    chunk_index: number;
    content: string;
    content_segmented: string;
    heading_path: string | null;
    page_number: number | null;
    token_count: number;
    metadata: Record<string, unknown>;
    created_at: Date;
  }

  const rows = await prisma.$queryRawUnsafe<RawSequentialRow[]>(
    `
    SELECT
      dc."id",
      dc."document_id",
      d."name" AS "document_name",
      dc."knowledge_base_id",
      dc."user_id",
      dc."document_version",
      dc."chunk_index",
      dc."content",
      dc."content_segmented",
      dc."heading_path",
      dc."page_number",
      dc."token_count",
      dc."metadata",
      dc."created_at"
    FROM "document_chunks" dc
    INNER JOIN "documents" d ON dc."document_id" = d."id"
    WHERE ${whereClauses.join('\n      AND ')}
    ORDER BY dc."document_id" ASC, dc."chunk_index" ASC
    LIMIT ${limitPlaceholder};
    `,
    ...queryParams
  );

  return rows.map((row) => ({
    id: row.id,
    documentId: row.document_id,
    documentName: row.document_name,
    knowledgeBaseId: row.knowledge_base_id,
    userId: row.user_id,
    documentVersion: row.document_version,
    chunkIndex: row.chunk_index,
    content: row.content,
    contentSegmented: row.content_segmented,
    headingPath: row.heading_path,
    pageNumber: row.page_number,
    tokenCount: row.token_count,
    metadata: row.metadata,
    createdAt: row.created_at,
  }));
}

/**
 * 章节顺序续读窗口：按 limit 与 maxTokens 预算返回连续切片，并强制执行换版不沿用旧位置检查（工单 20）
 */
export async function getSequentialChapterWindow(params: {
  userId: string;
  knowledgeBaseId: string;
  headingPath?: string | null;
  documentId?: string | null;
  documentVersion?: number | null;
  /** 期望续读的起始切片序号（0-based） */
  startChunkIndex?: number;
  /** 调用方上一批续读游标所绑定的文档版本号；与当前 servingVersion 不一致时强制重置 */
  cursorDocumentVersion?: number | null;
  /** 单窗口最大切片数量 */
  limit?: number;
  /** 单窗口可选 Token 预算上限（至少返回 1 条避免死循环） */
  maxTokens?: number;
}): Promise<SequentialChapterWindowResult> {
  const {
    userId,
    knowledgeBaseId,
    headingPath,
    documentId,
    documentVersion,
    startChunkIndex = 0,
    cursorDocumentVersion,
    limit = 20,
    maxTokens,
  } = params;

  let currentServingVersion: number | null = null;
  let partialCoverageWarning: string | null = null;
  let versionChanged = false;
  let resetToStart = false;
  let effectiveStartIndex = Math.max(0, startChunkIndex);

  if (documentId) {
    const doc = await prisma.document.findFirst({
      where: {
        id: documentId,
        userId,
        knowledgeBaseId,
        deletedAt: null,
      },
      select: {
        servingVersion: true,
        metadata: true,
      },
    });
    currentServingVersion = doc?.servingVersion ?? null;

    if (
      typeof cursorDocumentVersion === 'number' &&
      currentServingVersion !== null &&
      cursorDocumentVersion !== currentServingVersion
    ) {
      versionChanged = true;
      resetToStart = true;
      effectiveStartIndex = 0;
    }

    const docMetadata =
      doc?.metadata && typeof doc.metadata === 'object' && !Array.isArray(doc.metadata)
        ? (doc.metadata as Record<string, unknown>)
        : null;
    const parseCoverage = docMetadata?.parseCoverage as
      | { status?: string; fullTableExtremumSafe?: boolean; omissionReasons?: string[] }
      | undefined;
    if (
      parseCoverage &&
      (parseCoverage.status === 'partial' || parseCoverage.fullTableExtremumSafe === false)
    ) {
      const reasons = Array.isArray(parseCoverage.omissionReasons)
        ? parseCoverage.omissionReasons.filter(Boolean).join('；')
        : '';
      partialCoverageWarning = `该文档为部分收录${
        reasons ? `（${reasons}）` : ''
      }，未覆盖全部相关行前不得宣称全表极值。`;
    }
  }

  // 统计范围内总切片数
  const countWhereClauses = [
    `dc."user_id" = $1`,
    `dc."knowledge_base_id" = $2`,
    `d."deleted_at" IS NULL`,
    `d."serving_version" IS NOT NULL`,
    `dc."document_version" = d."serving_version"`,
  ];
  const countParams: unknown[] = [userId, knowledgeBaseId];
  let countIdx = 3;
  if (headingPath) {
    const escaped = escapeLikeWildcards(headingPath);
    countWhereClauses.push(
      `(dc."heading_path" = $${countIdx} OR dc."heading_path" LIKE $${countIdx + 1} || ' > %')`
    );
    countParams.push(headingPath, escaped);
    countIdx += 2;
  }
  if (documentId) {
    countWhereClauses.push(`dc."document_id" = $${countIdx}`);
    countParams.push(documentId);
    countIdx++;
  }
  if (typeof documentVersion === 'number') {
    countWhereClauses.push(`dc."document_version" = $${countIdx}`);
    countParams.push(documentVersion);
    countIdx++;
  }

  const countRows = await prisma.$queryRawUnsafe<Array<{ total: bigint | number }>>(
    `
    SELECT COUNT(*) AS "total"
    FROM "document_chunks" dc
    INNER JOIN "documents" d ON dc."document_id" = d."id"
    WHERE ${countWhereClauses.join('\n      AND ')};
    `,
    ...countParams
  );
  const totalChunksInScope = Number(countRows[0]?.total ?? 0);

  // 多取 1 条用于准确判断是否仍有后续切片
  const candidates = await getSequentialChapterChunks({
    userId,
    knowledgeBaseId,
    headingPath,
    documentId,
    documentVersion,
    startChunkIndex: effectiveStartIndex,
    limit: Math.max(1, limit) + 1,
  });

  const selected: DocumentChunkRow[] = [];
  let tokenSum = 0;
  let truncatedByBudget = false;
  for (let i = 0; i < candidates.length; i++) {
    if (selected.length >= limit) {
      truncatedByBudget = true;
      break;
    }
    const candidate = candidates[i]!;
    const itemTokens = candidate.tokenCount ?? 0;
    if (
      typeof maxTokens === 'number' &&
      maxTokens > 0 &&
      selected.length > 0 &&
      tokenSum + itemTokens > maxTokens
    ) {
      truncatedByBudget = true;
      break;
    }
    selected.push(candidate);
    tokenSum += itemTokens;
  }

  const hasMore = truncatedByBudget || candidates.length > selected.length;
  const firstSelected = selected[0];
  const lastSelected = selected[selected.length - 1];
  const nextChunkIndex =
    hasMore && lastSelected ? lastSelected.chunkIndex + 1 : null;
  const readChunkRange: [number, number] | null =
    firstSelected && lastSelected
      ? [firstSelected.chunkIndex, lastSelected.chunkIndex]
      : null;

  return {
    chunks: selected,
    readChunkRange,
    totalChunksInScope,
    hasMore,
    nextChunkIndex,
    documentVersion:
      currentServingVersion ?? (firstSelected ? firstSelected.documentVersion : null),
    versionChanged,
    resetToStart,
    partialCoverageWarning,
  };
}

/** 记忆切片写入的执行器：Prisma 客户端或事务上下文 */
type MemoryChunkExecutor = {
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
};

/**
 * 写入一批会话记忆切片（raw SQL 维护 Unsupported 字段）。
 * 普通写入与事务守卫写入共用同一段 SQL，避免表结构变更时分叉。
 */
async function insertMemoryChunkRows(
  executor: MemoryChunkExecutor,
  chunks: InsertMemoryChunkInput[]
): Promise<number> {
  let insertedCount = 0;
  for (const chunk of chunks) {
    const id = chunk.id || generateId();
    const vectorStr = formatVector(chunk.embedding);
    const metadataStr = JSON.stringify(chunk.metadata ?? {});

    await executor.$executeRawUnsafe(
      `
      INSERT INTO "conversation_memory_chunks" (
        "id", "user_id", "session_id", "message_id",
        "chunk_index", "content", "content_segmented", "token_count",
        "metadata", "embedding", "created_at"
      ) VALUES (
        $1, $2, $3, $4,
        $5, $6, $7, $8,
        $9::jsonb, $10::vector, CURRENT_TIMESTAMP
      )
      ON CONFLICT ("session_id", "chunk_index") DO UPDATE SET
        "content" = EXCLUDED."content",
        "content_segmented" = EXCLUDED."content_segmented",
        "token_count" = EXCLUDED."token_count",
        "metadata" = EXCLUDED."metadata",
        "embedding" = EXCLUDED."embedding";
      `,
      id,
      chunk.userId,
      chunk.sessionId,
      chunk.messageId ?? null,
      chunk.chunkIndex,
      chunk.content,
      chunk.contentSegmented,
      chunk.tokenCount ?? 0,
      metadataStr,
      vectorStr
    );
    insertedCount++;
  }
  return insertedCount;
}

/**
 * 插入会话记忆切片（使用 raw SQL 写入 Unsupported 字段）
 */
export async function insertMemoryChunks(
  chunks: InsertMemoryChunkInput[]
): Promise<number> {
  if (chunks.length === 0) return 0;
  return insertMemoryChunkRows(prisma, chunks);
}

/**
 * 插入会话记忆切片，并在同一事务内锁定用户行复核记忆开关（ADR-0058）。
 *
 * 与关闭记忆的 profile 事务共用同一把用户行锁：若关闭先提交，本函数读到 false 后返回 0；
 * 若本函数先提交，关闭事务随后会删除已写入的切片。返回 0 表示未写入。
 */
export async function insertMemoryChunksIfEnabled(
  chunks: InsertMemoryChunkInput[]
): Promise<number> {
  if (chunks.length === 0) return 0;

  const userId = chunks[0]!.userId;
  if (chunks.some((chunk) => chunk.userId !== userId)) {
    throw new Error('insertMemoryChunksIfEnabled 要求所有切片属于同一用户');
  }

  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ memory_search_enabled: boolean }>>`
      SELECT "memory_search_enabled" FROM "users" WHERE "id" = ${userId} FOR UPDATE
    `;

    if (!rows[0]?.memory_search_enabled) return 0;

    return insertMemoryChunkRows(tx, chunks);
  });
}

/**
 * 清除指定用户的全部会话记忆切片（用户关闭记忆开关时彻底清理）
 */
export async function deleteMemoryChunksByUser(userId: string): Promise<number> {
  return prisma.$executeRaw`
    DELETE FROM "conversation_memory_chunks"
    WHERE "user_id" = ${userId};
  `;
}

/**
 * 清除指定会话的全部记忆切片（会话删除级联调用）
 */
export async function deleteMemoryChunksBySession(sessionId: string): Promise<number> {
  return prisma.$executeRaw`
    DELETE FROM "conversation_memory_chunks"
    WHERE "session_id" = ${sessionId};
  `;
}

/**
 * 稠密向量命中的会话记忆切片结果
 */
export interface ConversationMemoryChunkDenseMatch extends ConversationMemoryChunkRow {
  similarity: number;
}

/**
 * 词法全文检索命中的会话记忆切片结果
 */
export interface ConversationMemoryChunkLexicalMatch extends ConversationMemoryChunkRow {
  rank: number;
}

/**
 * 会话记忆切片稠密向量检索（基于 cosine 距离 <=>，SQL 层前置强制过滤当前用户 userId）
 */
export async function searchMemoryChunksDense(params: {
  userId: string;
  queryVector: number[];
  topK?: number;
}): Promise<ConversationMemoryChunkDenseMatch[]> {
  const { userId, queryVector, topK = 20 } = params;
  const vectorStr = formatVector(queryVector);

  interface RawMemoryDenseRow {
    id: string;
    user_id: string;
    session_id: string;
    message_id: string | null;
    chunk_index: number;
    content: string;
    content_segmented: string;
    token_count: number;
    metadata: Record<string, unknown>;
    created_at: Date;
    similarity: number;
  }

  const rows = await prisma.$queryRawUnsafe<RawMemoryDenseRow[]>(
    `
    SELECT
      cmc."id",
      cmc."user_id",
      cmc."session_id",
      cmc."message_id",
      cmc."chunk_index",
      cmc."content",
      cmc."content_segmented",
      cmc."token_count",
      cmc."metadata",
      cmc."created_at",
      (1 - (cmc."embedding" <=> $1::vector)) AS "similarity"
    FROM "conversation_memory_chunks" cmc
    WHERE cmc."user_id" = $2
      AND cmc."embedding" IS NOT NULL
    ORDER BY cmc."embedding" <=> $1::vector ASC
    LIMIT $3;
    `,
    vectorStr,
    userId,
    topK
  );

  return rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    sessionId: row.session_id,
    messageId: row.message_id,
    chunkIndex: row.chunk_index,
    content: row.content,
    contentSegmented: row.content_segmented,
    tokenCount: row.token_count,
    metadata: row.metadata,
    createdAt: row.created_at,
    similarity: Number(row.similarity),
  }));
}

/**
 * 会话记忆切片词法全文检索（基于 ts_rank_cd 与 content_tsv 生成列，SQL 层前置强制过滤当前用户 userId）
 */
export async function searchMemoryChunksLexical(params: {
  userId: string;
  query: string;
  topK?: number;
}): Promise<ConversationMemoryChunkLexicalMatch[]> {
  const { userId, query, topK = 20 } = params;

  interface RawMemoryLexicalRow {
    id: string;
    user_id: string;
    session_id: string;
    message_id: string | null;
    chunk_index: number;
    content: string;
    content_segmented: string;
    token_count: number;
    metadata: Record<string, unknown>;
    created_at: Date;
    rank: number;
  }

  const rows = await prisma.$queryRawUnsafe<RawMemoryLexicalRow[]>(
    `
    SELECT
      cmc."id",
      cmc."user_id",
      cmc."session_id",
      cmc."message_id",
      cmc."chunk_index",
      cmc."content",
      cmc."content_segmented",
      cmc."token_count",
      cmc."metadata",
      cmc."created_at",
      ts_rank_cd(cmc."content_tsv", plainto_tsquery('simple', $1)) AS "rank"
    FROM "conversation_memory_chunks" cmc
    WHERE cmc."user_id" = $2
      AND cmc."content_tsv" @@ plainto_tsquery('simple', $1)
    ORDER BY "rank" DESC
    LIMIT $3;
    `,
    query,
    userId,
    topK
  );

  return rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    sessionId: row.session_id,
    messageId: row.message_id,
    chunkIndex: row.chunk_index,
    content: row.content,
    contentSegmented: row.content_segmented,
    tokenCount: row.token_count,
    metadata: row.metadata,
    createdAt: row.created_at,
    rank: Number(row.rank),
  }));
}

/**
 * 原地即时同步更新文档及其切片的标签与元数据 (ADR-0032 / ADR-0032 2026-11-10 修订)
 * 无需重新切块与重新向量化，毫秒级原子更新。
 * 切片 metadata 采用合并语义：仅覆写 A 层（用户继承键）与 B 层（系统派生键，主表权威重算），
 * 切片私有键因 `metadata || $1` 拼接天然保留，历史缺失的系统字段在下次编辑时自动补齐。
 */
export async function updateDocumentMetadataInPlace(params: {
  documentId: string;
  userId: string;
  tags: string[];
  metadata?: Record<string, unknown>;
  client?: Prisma.TransactionClient | typeof prisma;
}): Promise<{ documentId: string; updatedChunkCount: number; editRevision: number }> {
  const { documentId, userId, tags, metadata = {}, client } = params;

  const runWithClient = async (tx: Prisma.TransactionClient | typeof prisma) => {
    // 1. 先以 FOR UPDATE 锁定文档行，与 replaceDocumentChunksInTransaction 串行化，防止发布覆盖标签与属性
    const lockedRows = await tx.$queryRaw<
      Array<{
        id: string;
        version: number;
        serving_version: number | null;
        serving_storage_key: string | null;
        source_type: string;
        name: string;
        storage_key: string;
      }>
    >`
      SELECT "id", "version", "serving_version", "serving_storage_key", "source_type", "name", "storage_key"
      FROM "documents"
      WHERE "id" = ${documentId}
        AND "user_id" = ${userId}
        AND "deleted_at" IS NULL
      FOR UPDATE;
    `;

    const doc = lockedRows[0];
    if (!doc) {
      throw new Error('文档不存在或无权操作');
    }

    const targetVersion = doc.serving_version ?? doc.version;
    const targetStorageKey = doc.serving_storage_key ?? doc.storage_key;

    // 2. 构造打平继承后的切片元数据载荷（A 层编辑后值 + B 层主表重算值，剔除 outline）
    const mergedChunkMetadata = buildChunkInheritedMetadata({
      sourceType: doc.source_type,
      name: doc.name,
      storageKey: targetStorageKey,
      tags,
      metadata,
    });
    const metadataJsonStr = JSON.stringify(mergedChunkMetadata);

    // 3. 原地批量合并更新当前服务版本的所有切片（切片私有键保留，B 层自愈）
    const updatedChunkCount = await tx.$executeRawUnsafe(
      `
      UPDATE "document_chunks"
      SET "metadata" = "metadata" || $1::jsonb
      WHERE "document_id" = $2
        AND "document_version" = $3
        AND "user_id" = $4;
      `,
      metadataJsonStr,
      documentId,
      targetVersion,
      userId
    );

    // 4. 更新文档主表并递增人工修订号（用于撤销编辑保护判定）
    const updatedDoc = await tx.document.update({
      where: { id: documentId },
      data: {
        tags,
        metadata: metadata as Prisma.InputJsonValue,
        editRevision: { increment: 1 },
      },
      select: {
        editRevision: true,
      },
    });

    return {
      documentId,
      updatedChunkCount: Number(updatedChunkCount),
      editRevision: updatedDoc.editRevision,
    };
  };

  if (client) {
    return runWithClient(client);
  }

  return (prisma as any).$transaction(async (tx: Prisma.TransactionClient) => {
    return runWithClient(tx);
  });
}


