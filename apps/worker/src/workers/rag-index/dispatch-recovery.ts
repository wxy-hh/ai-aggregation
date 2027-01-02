/**
 * RAG 文档投递中断补投恢复扫描器 (dispatch-recovery.ts · ADR-0108)
 *
 * 扫描处于 received（入队确认丢失或队列曾不可用）、到期重试（queued 且 nextRetryAt <= now）
 * 以及执行者租约过期（processing 且 leaseExpiresAt <= now）的投递意图，
 * 逐篇调用 ragIndexQueue.add 入队，仅在确认入队成功后推进为 queued。
 * 已就绪或已软删除的文档自动跳过，绝不重复发布。
 */

import { logger } from '@repo/logger';
import {
  drainStorageReclaimTasks,
  listRecoverableDispatchIntents,
  markDispatchQueued,
  type DispatchIntentWithDocument,
} from '@repo/db';
import { ragIndexQueue, type RagIndexJobData } from '@repo/queue';
import {
  describeCutoverPauseReason,
  isDispatchRecoveryAllowed,
  resolveRagCutoverMode,
} from '@repo/shared';
import { createStorageProvider } from '@repo/storage';

export interface RecoverDispatchesDependencies {
  listRecoverableFn?: typeof listRecoverableDispatchIntents;
  queueAddFn?: (
    name: string,
    data: RagIndexJobData,
    opts?: {
      jobId?: string;
      attempts?: number;
      backoff?: { type: 'exponential'; delay: number };
    }
  ) => Promise<unknown>;
  markQueuedFn?: typeof markDispatchQueued;
  limit?: number;
  now?: Date;
  /** 可选环境变量映射，用于测试切换/回退门控 */
  env?: Record<string, string | undefined>;
}

export interface RecoverDispatchesResult {
  scanned: number;
  requeued: number;
  skipped: number;
  failed: number;
  /** 处于暂停或回退模式时为 true */
  paused?: boolean;
}

/**
 * 扫描并补投所有可恢复的文档索引投递意图。
 */
export async function recoverPendingDocumentDispatches(
  deps: RecoverDispatchesDependencies = {}
): Promise<RecoverDispatchesResult> {
  if (!isDispatchRecoveryAllowed(deps.env)) {
    const mode = resolveRagCutoverMode(deps.env);
    logger.info('RAG 切换处于暂停或回退模式，跳过待处理投递补发', {
      mode,
      reason: describeCutoverPauseReason(mode),
    });
    return {
      scanned: 0,
      requeued: 0,
      skipped: 0,
      failed: 0,
      paused: true,
    };
  }

  const listFn = deps.listRecoverableFn ?? listRecoverableDispatchIntents;
  const queueAdd =
    deps.queueAddFn ??
    ((name, data, opts) => ragIndexQueue.add(name, data, opts));
  const markQueued = deps.markQueuedFn ?? markDispatchQueued;
  const now = deps.now ?? new Date();

  const items: DispatchIntentWithDocument[] = await listFn({
    limit: deps.limit ?? 50,
    now,
  });

  let requeued = 0;
  let skipped = 0;
  let failed = 0;

  for (const item of items) {
    const kbStatus = (
      item.document as { knowledgeBase?: { status?: string } | null } | null | undefined
    )?.knowledgeBase?.status;
    // 已发布、致命失败、关联文档已软删除或所属知识库已归档的记录自动跳过
    // 防御性拦截：即使扫描结果混入已达 maxAttempts 的脏数据，也不再入队或置 queued，交由领取/收尾流程落 failed
    if (
      item.deliveryStage === 'ready' ||
      item.isFatal ||
      (typeof item.maxAttempts === 'number' && item.attemptCount >= item.maxAttempts) ||
      !item.document ||
      item.document.deletedAt !== null ||
      (kbStatus !== undefined && kbStatus !== 'active')
    ) {
      skipped += 1;
      continue;
    }

    const sourceType =
      item.document.sourceType === 'url' ? 'url' : 'file';
    const jobData: RagIndexJobData = {
      documentId: item.documentId,
      knowledgeBaseId: item.knowledgeBaseId,
      userId: item.userId,
      version: item.documentVersion,
      storageKey: item.document.storageKey,
      fileName: item.document.name,
      sourceType,
      ...(item.document.sourceUrl ? { sourceUrl: item.document.sourceUrl } : {}),
    };

    // 带上 attemptCount 生成唯一任务号，避免过期去重键静默吞掉重试投递
    const jobId = `rag-index-${item.documentId}-v${item.documentVersion}-a${item.attemptCount}`;

    try {
      await queueAdd('index-document', jobData, {
        jobId,
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 2000,
        },
      });
      await markQueued({
        documentId: item.documentId,
        documentVersion: item.documentVersion,
        now,
      });
      requeued += 1;
    } catch (err) {
      failed += 1;
      logger.warn('补投文档索引任务失败，等待下一轮扫描重试', {
        documentId: item.documentId,
        version: item.documentVersion,
        attemptCount: item.attemptCount,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    scanned: items.length,
    requeued,
    skipped,
    failed,
  };
}

export interface RagMaintenanceTickDependencies {
  env?: Record<string, string | undefined>;
  recoverFn?: typeof recoverPendingDocumentDispatches;
  drainReclaimFn?: typeof drainStorageReclaimTasks;
  createStorageFn?: typeof createStorageProvider;
}

export interface RagMaintenanceTickResult {
  recoverySkipped: boolean;
  recoveryResult?: Awaited<ReturnType<typeof recoverPendingDocumentDispatches>>;
  reclaimResult?: Awaited<ReturnType<typeof drainStorageReclaimTasks>>;
}

/**
 * 周期性执行 RAG 维护：
 * 1. 仅在切换放量允许补发时执行待处理文档投递补投，暂停/回退期间保留既有待处理意图；
 * 2. 无论切换模式为何，始终执行对象存储安全回收（容错日志不拖垮 Worker）。
 */
export async function runRagMaintenanceTick(
  deps: RagMaintenanceTickDependencies = {}
): Promise<RagMaintenanceTickResult> {
  const recoverFn = deps.recoverFn ?? recoverPendingDocumentDispatches;
  const drainFn = deps.drainReclaimFn ?? drainStorageReclaimTasks;
  const storageFactory = deps.createStorageFn ?? createStorageProvider;

  let recoverySkipped = false;
  let recoveryResult: Awaited<ReturnType<typeof recoverPendingDocumentDispatches>> | undefined;
  let reclaimResult: Awaited<ReturnType<typeof drainStorageReclaimTasks>> | undefined;

  if (isDispatchRecoveryAllowed(deps.env)) {
    try {
      recoveryResult = await recoverFn({ env: deps.env });
      if (recoveryResult.requeued > 0 || recoveryResult.failed > 0) {
        logger.info('RAG 投递补投扫描完成', { ...recoveryResult });
      }
    } catch (error) {
      logger.error(
        'RAG 投递补投扫描失败',
        error instanceof Error ? error : new Error(String(error))
      );
    }
  } else {
    recoverySkipped = true;
    const mode = resolveRagCutoverMode(deps.env);
    logger.info('RAG 切换处于暂停或回退模式，跳过本轮投递补投（保留待处理意图）', {
      mode,
      reason: describeCutoverPauseReason(mode),
    });
  }

  try {
    reclaimResult = await drainFn({ storage: storageFactory() });
    if (
      reclaimResult.reclaimed > 0 ||
      reclaimResult.skippedReferenced > 0 ||
      reclaimResult.failed > 0
    ) {
      logger.info('RAG 对象存储安全回收完成', { ...reclaimResult });
    }
  } catch (error) {
    logger.error(
      'RAG 对象存储安全回收失败',
      error instanceof Error ? error : new Error(String(error))
    );
  }

  return {
    recoverySkipped,
    recoveryResult,
    reclaimResult,
  };
}
