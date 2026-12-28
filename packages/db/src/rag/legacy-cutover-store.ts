/**
 * 存量资料只读核对、可证明幂等回填与安全隔离访问层 (legacy-cutover-store.ts · 工单 14 / ADR-0108)
 *
 * 核心不变量：
 * 1. auditLegacyDocumentIntegrity 严格只读，绝不修改任何数据；
 * 2. 仅对原件（非占位 storageKey）、版次（唯一有切片版本 === doc.version）与切片数（>0）可证明的文档幂等回填；
 * 3. 对无法证明对应关系的存量资料安全隔离（清空 serving*、写入中文修复提示），
 *    完整保留用户自定义 metadata/tags 与人工编辑，绝不猜测旧引用，绝不把归属不明对象加入删除或回收队列；
 * 4. 首次构建未完成或无有效版本的记录明确归类为 no_effective_version（不可检索），不误隔离；
 * 5. 回填与隔离均在行级锁 FOR UPDATE 事务内复核，重复运行完全幂等。
 */

import type { Prisma, StorageReclaimTask } from '@prisma/client';
import { prisma } from '../client';

type PrismaLike = Prisma.TransactionClient | typeof prisma;

export type LegacyDocumentClassification =
  | 'verified'
  | 'backfillable'
  | 'no_effective_version'
  | 'unprovable_quarantine';

export interface LegacyAuditFilter {
  userId?: string;
  knowledgeBaseId?: string;
  limit?: number;
  db?: PrismaLike;
}

export interface LegacyDocumentAuditItem {
  documentId: string;
  knowledgeBaseId: string;
  userId: string;
  name: string;
  status: string;
  version: number;
  servingVersion: number | null;
  storageKey: string;
  servingStorageKey: string | null;
  servingChunkCount: number;
  chunkCountsByVersion: Record<number, number>;
  classification: LegacyDocumentClassification;
  reason: string;
  alreadyQuarantined: boolean;
}

export interface LegacyDocumentAuditResult {
  counts: {
    total: number;
    verified: number;
    backfillable: number;
    no_effective_version: number;
    unprovable_quarantine: number;
  };
  items: LegacyDocumentAuditItem[];
}

export interface BackfillLegacyOptions extends LegacyAuditFilter {
  dryRun?: boolean;
}

export interface BackfillLegacyResult {
  dryRun: boolean;
  auditedCount: number;
  verifiedCount: number;
  backfilledCount: number;
  quarantinedCount: number;
  noEffectiveVersionCount: number;
  skippedCount: number;
  items: LegacyDocumentAuditItem[];
}

export interface UnownedObjectSafetyCheckResult {
  safe: boolean;
  checkedKeys: string[];
  scheduledKeys: string[];
  tasks: StorageReclaimTask[];
}

/** 判断存储键是否为有效非占位键 */
function isValidStorageKey(key: string | null | undefined): boolean {
  if (!key) return false;
  const trimmed = key.trim();
  return trimmed.length > 0 && trimmed !== 'pending';
}

/** 将未知 metadata 安全规范为普通对象拷贝 */
function toPlainMetadata(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return { ...(value as Record<string, unknown>) };
  }
  return {};
}

/** 构造单一文档的分类与中文原因说明 */
function classifyDocument(params: {
  status: string;
  version: number;
  servingVersion: number | null;
  storageKey: string;
  servingStorageKey: string | null;
  servingChunkCount: number;
  metadata: unknown;
  versions: Array<{
    version: number;
    status: string;
    storageKey: string;
    chunkCount: number;
  }>;
  chunkCountsByVersion: Record<number, number>;
}): {
  classification: LegacyDocumentClassification;
  reason: string;
  alreadyQuarantined: boolean;
} {
  const meta = toPlainMetadata(params.metadata);
  const alreadyQuarantined =
    params.servingVersion === null &&
    params.servingStorageKey === null &&
    params.servingChunkCount === 0 &&
    meta.legacyIntegrityStatus === 'quarantined' &&
    typeof meta.legacyRepairHint === 'string' &&
    meta.legacyRepairHint.trim().length > 0;

  const nonZeroVersions = Object.entries(params.chunkCountsByVersion)
    .filter(([, count]) => count > 0)
    .map(([ver, count]) => ({ version: Number(ver), count }));

  const validSourceKey = isValidStorageKey(params.storageKey);
  const validServingKey = isValidStorageKey(params.servingStorageKey);

  // 1. 优先识别已完整验证对齐的 servingVersion
  if (params.servingVersion !== null) {
    const servingChunkCountActual = params.chunkCountsByVersion[params.servingVersion] ?? 0;
    const servingVersionRow = params.versions.find(
      (row) => row.version === params.servingVersion
    );

    if (!validServingKey) {
      return {
        classification: 'unprovable_quarantine',
        reason: '当前检索版本的对象存储键缺失或为占位值 pending，请重新上传核对',
        alreadyQuarantined,
      };
    }

    if (servingChunkCountActual <= 0) {
      return {
        classification: 'unprovable_quarantine',
        reason: `当前检索版本 v${params.servingVersion} 实际切片数为 0，无法证明内容有效，请重新上传修复`,
        alreadyQuarantined,
      };
    }

    if (
      servingVersionRow &&
      servingVersionRow.status === 'ready' &&
      isValidStorageKey(servingVersionRow.storageKey) &&
      servingVersionRow.chunkCount === servingChunkCountActual &&
      params.servingChunkCount === servingChunkCountActual
    ) {
      return {
        classification: 'verified',
        reason: `当前检索版本 v${params.servingVersion} 的原件、版次与切片数已完整对齐`,
        alreadyQuarantined,
      };
    }

    // 仅当唯一切片版本 === doc.version === servingVersion 且原件有效时，可幂等补齐版本记录与计数
    if (
      params.status === 'ready' &&
      validSourceKey &&
      nonZeroVersions.length === 1 &&
      nonZeroVersions[0].version === params.version &&
      params.servingVersion === params.version
    ) {
      return {
        classification: 'backfillable',
        reason: `当前检索版本 v${params.version} 与唯一切片版本一致，可幂等补齐版本元数据`,
        alreadyQuarantined,
      };
    }

    return {
      classification: 'unprovable_quarantine',
      reason: `当前检索版本 v${params.servingVersion} 与版本记录或实际切片分布不一致，请重新上传核对`,
      alreadyQuarantined,
    };
  }

  // 2. servingVersion 为空时的分类
  if (params.status === 'ready') {
    if (!validSourceKey) {
      return {
        classification: 'unprovable_quarantine',
        reason: '文档标记为已就绪但原件存储键缺失或为占位值 pending，请重新上传修复',
        alreadyQuarantined,
      };
    }

    if (nonZeroVersions.length === 0) {
      return {
        classification: 'unprovable_quarantine',
        reason: '文档标记为已就绪但实际切片数为 0，无法证明可检索内容，请重新上传修复',
        alreadyQuarantined,
      };
    }

    if (nonZeroVersions.length > 1) {
      return {
        classification: 'unprovable_quarantine',
        reason: `检测到多个版本并存切片（${nonZeroVersions.map((v) => `v${v.version}:${v.count}片`).join('、')}）且缺少明确检索版本，请人工核对并重新上传`,
        alreadyQuarantined,
      };
    }

    const sole = nonZeroVersions[0];
    if (sole.version !== params.version) {
      return {
        classification: 'unprovable_quarantine',
        reason: `唯一切片版本 v${sole.version} 与最新提交版本 v${params.version} 不一致且缺少检索版本指向，请重新上传核对`,
        alreadyQuarantined,
      };
    }

    return {
      classification: 'backfillable',
      reason: `文档状态为 ready，原件有效且唯一切片版本 v${sole.version}（${sole.count} 片）与最新提交版本一致，可幂等回填`,
      alreadyQuarantined,
    };
  }

  // 非 ready 状态且有占位存储键或孤立切片，需谨慎判断
  if (nonZeroVersions.length > 0 && !validSourceKey) {
    return {
      classification: 'unprovable_quarantine',
      reason: '存在孤立切片但原件存储键无效或为占位值 pending，请重新上传修复',
      alreadyQuarantined,
    };
  }

  return {
    classification: 'no_effective_version',
    reason: '首次构建未完成或尚无有效检索版本，当前明确不可检索',
    alreadyQuarantined,
  };
}

/**
 * 批量查询一组文档按 (document_id, document_version) 分组的实际切片数。
 */
async function loadChunkCountsByDocument(
  documentIds: string[],
  db: PrismaLike
): Promise<Map<string, Record<number, number>>> {
  const result = new Map<string, Record<number, number>>();
  if (documentIds.length === 0) return result;

  const rows = await db.$queryRaw<
    Array<{ document_id: string; document_version: number; chunk_count: number }>
  >`
    SELECT
      "document_id",
      "document_version",
      COUNT(*)::int AS chunk_count
    FROM "document_chunks"
    WHERE "document_id" = ANY(${documentIds}::text[])
    GROUP BY "document_id", "document_version";
  `;

  for (const row of rows) {
    const map = result.get(row.document_id) ?? {};
    map[Number(row.document_version)] = Number(row.chunk_count);
    result.set(row.document_id, map);
  }
  return result;
}

/**
 * 严格只读核对存量文档的原件、版次与分版本实际切片数一致性。
 */
export async function auditLegacyDocumentIntegrity(
  options: LegacyAuditFilter = {}
): Promise<LegacyDocumentAuditResult> {
  const db = options.db ?? prisma;
  const where: Prisma.DocumentWhereInput = {
    deletedAt: null,
  };
  if (options.userId) {
    where.userId = options.userId;
  }
  if (options.knowledgeBaseId) {
    where.knowledgeBaseId = options.knowledgeBaseId;
  }

  const docs = await db.document.findMany({
    where,
    include: {
      versions: {
        select: {
          version: true,
          status: true,
          storageKey: true,
          chunkCount: true,
        },
      },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    ...(typeof options.limit === 'number' ? { take: options.limit } : {}),
  });

  const chunkCountMap = await loadChunkCountsByDocument(
    docs.map((doc) => doc.id),
    db
  );

  const counts = {
    total: docs.length,
    verified: 0,
    backfillable: 0,
    no_effective_version: 0,
    unprovable_quarantine: 0,
  };

  const items: LegacyDocumentAuditItem[] = [];

  for (const doc of docs) {
    const chunkCountsByVersion = chunkCountMap.get(doc.id) ?? {};
    const classified = classifyDocument({
      status: doc.status,
      version: doc.version,
      servingVersion: doc.servingVersion,
      storageKey: doc.storageKey,
      servingStorageKey: doc.servingStorageKey,
      servingChunkCount: doc.servingChunkCount,
      metadata: doc.metadata,
      versions: doc.versions,
      chunkCountsByVersion,
    });

    counts[classified.classification] += 1;
    items.push({
      documentId: doc.id,
      knowledgeBaseId: doc.knowledgeBaseId,
      userId: doc.userId,
      name: doc.name,
      status: doc.status,
      version: doc.version,
      servingVersion: doc.servingVersion,
      storageKey: doc.storageKey,
      servingStorageKey: doc.servingStorageKey,
      servingChunkCount: doc.servingChunkCount,
      chunkCountsByVersion,
      classification: classified.classification,
      reason: classified.reason,
      alreadyQuarantined: classified.alreadyQuarantined,
    });
  }

  return { counts, items };
}

/**
 * 幂等回填可证明的存量文档并安全隔离无法证明的记录。
 * - dryRun=true 时严格零写库；
 * - 对可证明文档在 FOR UPDATE 事务内补齐 servingVersion/servingStorageKey/servingChunkCount 与 DocumentVersion(ready)；
 * - 对无法证明文档清空 serving* 并写入中文修复提示 legacyRepairHint，完整保留 tags/metadata 与人工编辑，
 *   绝不猜测旧引用，绝不将归属不明对象写入删除或回收队列。
 */
export async function backfillProvableLegacyDocuments(
  options: BackfillLegacyOptions = {}
): Promise<BackfillLegacyResult> {
  const dryRun = options.dryRun ?? false;
  const audit = await auditLegacyDocumentIntegrity(options);

  if (dryRun) {
    return {
      dryRun: true,
      auditedCount: audit.counts.total,
      verifiedCount: audit.counts.verified,
      backfilledCount: audit.counts.backfillable,
      quarantinedCount: audit.counts.unprovable_quarantine,
      noEffectiveVersionCount: audit.counts.no_effective_version,
      skippedCount: audit.counts.verified + audit.counts.no_effective_version,
      items: audit.items,
    };
  }

  // 若调用方传入了事务客户端，则直接复用；否则使用顶层 prisma 开启独立行锁事务
  const executeTx = async <T>(fn: (tx: PrismaLike) => Promise<T>): Promise<T> => {
    const targetDb = options.db ?? prisma;
    if ('$transaction' in targetDb && typeof targetDb.$transaction === 'function') {
      return targetDb.$transaction((tx) => fn(tx));
    }
    return fn(targetDb);
  };

  let backfilledCount = 0;
  let quarantinedCount = 0;
  let skippedCount = audit.counts.verified + audit.counts.no_effective_version;

  for (const item of audit.items) {
    if (item.classification === 'verified' || item.classification === 'no_effective_version') {
      continue;
    }

    if (item.classification === 'backfillable') {
      const updated = await executeTx(async (tx) => {
        const lockedRows = await tx.$queryRaw<
          Array<{
            id: string;
            knowledge_base_id: string;
            user_id: string;
            status: string;
            version: number;
            serving_version: number | null;
            storage_key: string;
            serving_storage_key: string | null;
            serving_chunk_count: number;
            metadata: unknown;
            deleted_at: Date | null;
            updated_at: Date;
          }>
        >`
          SELECT
            "id", "knowledge_base_id", "user_id", "status", "version",
            "serving_version", "storage_key", "serving_storage_key",
            "serving_chunk_count", "metadata", "deleted_at", "updated_at"
          FROM "documents"
          WHERE "id" = ${item.documentId}
          FOR UPDATE;
        `;

        const locked = lockedRows[0];
        if (!locked || locked.deleted_at !== null) {
          return false;
        }

        const versions = await tx.documentVersion.findMany({
          where: { documentId: locked.id },
          select: { version: true, status: true, storageKey: true, chunkCount: true },
        });
        const chunkMap = await loadChunkCountsByDocument([locked.id], tx);
        const chunkCounts = chunkMap.get(locked.id) ?? {};

        const recheck = classifyDocument({
          status: locked.status,
          version: locked.version,
          servingVersion: locked.serving_version,
          storageKey: locked.storage_key,
          servingStorageKey: locked.serving_storage_key,
          servingChunkCount: locked.serving_chunk_count,
          metadata: locked.metadata,
          versions,
          chunkCountsByVersion: chunkCounts,
        });

        if (recheck.classification !== 'backfillable') {
          return false;
        }

        const chunkCount = chunkCounts[locked.version] ?? 0;
        if (chunkCount <= 0 || !isValidStorageKey(locked.storage_key)) {
          return false;
        }

        const existingVer = await tx.documentVersion.findUnique({
          where: {
            documentId_version: {
              documentId: locked.id,
              version: locked.version,
            },
          },
          select: { publishedAt: true },
        });

        await tx.documentVersion.upsert({
          where: {
            documentId_version: {
              documentId: locked.id,
              version: locked.version,
            },
          },
          create: {
            documentId: locked.id,
            knowledgeBaseId: locked.knowledge_base_id,
            userId: locked.user_id,
            version: locked.version,
            storageKey: locked.storage_key,
            status: 'ready',
            chunkCount,
            publishedAt: locked.updated_at,
          },
          update: {
            storageKey: locked.storage_key,
            status: 'ready',
            chunkCount,
            errorMessage: null,
            publishedAt: existingVer?.publishedAt ?? locked.updated_at,
          },
        });

        // 仅更新版本服务指针与切片数，保留用户 tags/metadata 不变
        await tx.document.update({
          where: { id: locked.id },
          data: {
            servingVersion: locked.version,
            servingStorageKey: locked.storage_key,
            servingChunkCount: chunkCount,
            chunkCount,
          },
        });

        return true;
      });

      if (updated) {
        backfilledCount += 1;
      } else {
        skippedCount += 1;
      }
      continue;
    }

    // unprovable_quarantine 安全隔离：绝不删切片、绝不将对象写入回收队列、绝不丢人工编辑
    const quarantined = await executeTx(async (tx) => {
      const lockedRows = await tx.$queryRaw<
        Array<{
          id: string;
          status: string;
          version: number;
          serving_version: number | null;
          storage_key: string;
          serving_storage_key: string | null;
          serving_chunk_count: number;
          metadata: unknown;
          deleted_at: Date | null;
        }>
      >`
        SELECT
          "id", "status", "version", "serving_version",
          "storage_key", "serving_storage_key", "serving_chunk_count",
          "metadata", "deleted_at"
        FROM "documents"
        WHERE "id" = ${item.documentId}
        FOR UPDATE;
      `;

      const locked = lockedRows[0];
      if (!locked || locked.deleted_at !== null) {
        return false;
      }

      const versions = await tx.documentVersion.findMany({
        where: { documentId: locked.id },
        select: { version: true, status: true, storageKey: true, chunkCount: true },
      });
      const chunkMap = await loadChunkCountsByDocument([locked.id], tx);
      const recheck = classifyDocument({
        status: locked.status,
        version: locked.version,
        servingVersion: locked.serving_version,
        storageKey: locked.storage_key,
        servingStorageKey: locked.serving_storage_key,
        servingChunkCount: locked.serving_chunk_count,
        metadata: locked.metadata,
        versions,
        chunkCountsByVersion: chunkMap.get(locked.id) ?? {},
      });

      if (recheck.classification !== 'unprovable_quarantine' || recheck.alreadyQuarantined) {
        return false;
      }

      const mergedMetadata = {
        ...toPlainMetadata(locked.metadata),
        legacyIntegrityStatus: 'quarantined',
        legacyRepairHint: recheck.reason,
      };

      await tx.document.update({
        where: { id: locked.id },
        data: {
          servingVersion: null,
          servingStorageKey: null,
          servingChunkCount: 0,
          metadata: mergedMetadata as Prisma.InputJsonValue,
        },
      });

      return true;
    });

    if (quarantined) {
      quarantinedCount += 1;
    } else {
      skippedCount += 1;
    }
  }

  return {
    dryRun: false,
    auditedCount: audit.counts.total,
    verifiedCount: audit.counts.verified,
    backfilledCount,
    quarantinedCount,
    noEffectiveVersionCount: audit.counts.no_effective_version,
    skippedCount,
    items: audit.items,
  };
}

/**
 * 核验归属不明的旧存储对象未被写入 StorageReclaimTask 回收队列，防止误删。
 */
export async function verifyUnownedObjectsNotScheduledForReclaim(
  storageKeys: string[],
  db: PrismaLike = prisma
): Promise<UnownedObjectSafetyCheckResult> {
  const checkedKeys = [...new Set(storageKeys.map((k) => k.trim()).filter(Boolean))];
  if (checkedKeys.length === 0) {
    return {
      safe: true,
      checkedKeys: [],
      scheduledKeys: [],
      tasks: [],
    };
  }

  const tasks = await db.storageReclaimTask.findMany({
    where: {
      storageKey: { in: checkedKeys },
    },
    orderBy: [{ createdAt: 'asc' }],
  });

  const scheduledKeys = [...new Set(tasks.map((t) => t.storageKey))];
  return {
    safe: scheduledKeys.length === 0,
    checkedKeys,
    scheduledKeys,
    tasks,
  };
}
