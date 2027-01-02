/**
 * RAG 文档索引任务核心处理器 (Processor)
 *
 * 核心设计契约：
 * 1. 下载：通过 @repo/storage 下载文档 Buffer；格式派生必须与下载 buffer 同源使用 jobData.storageKey
 * 2. 解析：按 SourceFormat 选择解析器，完成 PDF/MD/TXT 文本提取与 500~800 tokens 语义切块
 * 3. 分词：统一应用层分词 module，索引侧 fail-closed
 * 4. 向量化：统一批量向量化政策（64 条/批、顺序、逐批观测），不扣配额
 * 5. 事务入库：同一事务内原子删除旧版本切片 + 插入新版本切片 + 更新 Document 状态为 ready 与 chunkCount
 * 6. 衍生缓存：仅 DOCX/XLSX/CSV 按共享布局规则额外写入 content.md；MD/TXT/URL 不重复写入
 * 7. 异常控制：区分致命错误（文件损坏、空内容、未知格式、分词不可用直接置 failed 中文原因不重试）与瞬态错误（交由 BullMQ 重试）
 */

import { logger } from '@repo/logger';
import {
  prisma,
  replaceDocumentChunksInTransaction,
  claimDispatchExecution,
  recordDispatchFailure,
  renewDispatchLease,
  markExhaustedDispatchIntentIfNeeded,
  enqueueStorageReclaimTasks,
  drainStorageReclaimTasks,
  revalidateFaqsForDocumentVersion,
  DispatchLeaseLostError,
  StaleDocumentVersionError,
  DocumentUnavailableError,
} from '@repo/db';
import { createStorageProvider, StorageProvider } from '@repo/storage';
import { embedTexts } from '@repo/text';
import {
  deriveParsedContentKey,
  deriveSourceFormat,
  describeCutoverPauseReason,
  isVersionSwitchPublishAllowed,
  requiresDerivedContent,
  resolveRagCutoverMode,
} from '@repo/shared';
import { guardedFetch, SsrfSecurityError } from '@repo/shared/server';
import type { analyzeImageWithVision } from '@repo/providers';
import type { RagIndexJobData } from '@repo/queue';
import { parseDocument, DocumentParseError, ParsedDocumentChunks } from './parser';
import { extractContentFromHtml } from './html-extractor';
import {
  fetchAndExtractWebArticle,
  WebArticleHttpError,
} from './web-article-fetcher';
import { mirrorArticleImagesToStorage } from './article-image-mirror';

export interface ProcessRagIndexDependencies {
  storage?: StorageProvider;
  embedTextsFn?: typeof embedTexts;
  replaceChunksFn?: typeof replaceDocumentChunksInTransaction;
  prismaClient?: typeof prisma;
  guardedFetchFn?: typeof guardedFetch;
  extractContentFn?: typeof extractContentFromHtml;
  fallbackFetchFn?: typeof fetch;
  enableUrlFallback?: boolean;
  analyzeVisionFn?: typeof analyzeImageWithVision;
  /** 飞书入库等上游已抓取并转存完成时为 true，直接读 storageKey 跳过二次抓网页 */
  useStoredMarkdown?: boolean;
  /** 是否在 Worker 抓取 URL 时顺带转存高防盗链配图；注入自定义 guardedFetchFn 时默认关闭以保护离线单测 */
  enableImageMirror?: boolean;
  /** 可选租约领取函数（用于投递执行权并发保护与单测注入） */
  claimDispatchFn?: typeof claimDispatchExecution;
  /** 可选故障分级记录函数（用于致命错误与暂时故障指数退避管理） */
  recordDispatchFailureFn?: typeof recordDispatchFailure;
  /** 可选执行租约时长（毫秒），未传时优先读环境变量 RAG_INDEX_LEASE_MS，否则沿用存储层默认 120s */
  leaseMs?: number;
  /** 可选后台续期间隔（毫秒），默认夹在 [5s, 30s] 区间的租约时长 1/3，测试可注入小值 */
  leaseRenewIntervalMs?: number;
  /** 可选租约续期函数（用于续期行为注入与单测模拟） */
  renewLeaseFn?: typeof renewDispatchLease;
  /** 可选已达次数上限耗尽失败收尾函数（事务外独立事务落库，支持单测注入） */
  markExhaustedIfNeededFn?: typeof markExhaustedDispatchIntentIfNeeded;
  /** 可选换版后 FAQ 确定性核验函数（用于单测注入） */
  revalidateFaqsFn?: typeof revalidateFaqsForDocumentVersion;
  /** 可选环境变量映射，用于测试切换/回退门控 */
  env?: Record<string, string | undefined>;
}

export interface ProcessRagIndexResult {
  success: boolean;
  documentId: string;
  version: number;
  chunkCount: number;
  errorMessage?: string;
  isFatal?: boolean;
  /** 因切换暂停或回退门控而保留待恢复意图时为 true */
  paused?: boolean;
}

type DocumentLiveness = 'alive' | 'soft_deleted' | 'hard_deleted' | 'kb_archived' | 'unknown';

/** 判断文档关联的知识库是否处于归档状态 */
function isKnowledgeBaseArchived(doc: unknown): boolean {
  const kb = (doc as { knowledgeBase?: { status?: string } | null } | null)?.knowledgeBase;
  return kb?.status === 'archived';
}

/** 判断数据库客户端是否提供独立的 storageReclaimTask 表 */
function hasReclaimTaskTable(db: unknown): boolean {
  const table = (db as { storageReclaimTask?: { findFirst?: unknown; create?: unknown } } | null)
    ?.storageReclaimTask;
  return typeof table?.findFirst === 'function' && typeof table?.create === 'function';
}

/**
 * 探测文档存活状态与知识库归档状态（区分存活、软删、硬删、归档与数据库瞬断，防止异常兜底覆盖原始主错）
 */
async function checkDocumentLiveness(
  db: typeof prisma,
  documentId: string,
  { swallowDbError = false }: { swallowDbError?: boolean } = {}
): Promise<DocumentLiveness> {
  try {
    const current = await db.document.findUnique({
      where: { id: documentId },
      select: {
        id: true,
        deletedAt: true,
        knowledgeBaseId: true,
        knowledgeBase: { select: { status: true } },
      },
    });
    if (!current) return 'hard_deleted';
    if (current.deletedAt !== null) return 'soft_deleted';
    if (isKnowledgeBaseArchived(current)) return 'kb_archived';
    const kbId = (current as { knowledgeBaseId?: string }).knowledgeBaseId;
    if (
      kbId &&
      !(current as { knowledgeBase?: unknown }).knowledgeBase &&
      typeof db.knowledgeBase?.findUnique === 'function'
    ) {
      const kb = await db.knowledgeBase.findUnique({
        where: { id: kbId },
        select: { status: true },
      });
      if (!kb) return 'hard_deleted';
      if (kb.status === 'archived') return 'kb_archived';
    }
    return 'alive';
  } catch (err) {
    if (swallowDbError) {
      logger.warn('复查文档存活状态时数据库不可达，保留原始异常路径', {
        documentId,
        error: err instanceof Error ? err.message : String(err),
      });
      return 'unknown';
    }
    throw err;
  }
}

/**
 * 若文档已硬删、软删或所属库已归档则中止索引；
 * 支持 storageReclaimTask 时登记孤儿回收任务并安全回收，兼容无表旧桩仅在硬删时直接删除新上传对象 (ADR-0090 / ADR-0108)
 */
async function abortIfDocumentDeleted(
  db: typeof prisma,
  storage: StorageProvider,
  uploadedKeys: string[],
  documentId: string,
  version: number,
  reason: string,
  swallowDbError = false,
  context?: { userId?: string; knowledgeBaseId?: string }
): Promise<ProcessRagIndexResult | null> {
  const liveness = await checkDocumentLiveness(db, documentId, { swallowDbError });
  if (liveness === 'alive' || liveness === 'unknown') return null;
  logger.warn(reason, { documentId, liveness });

  if (liveness === 'kb_archived') {
    return {
      success: false,
      documentId,
      version,
      chunkCount: 0,
      errorMessage: '所属知识库已归档，暂停索引处理',
    };
  }

  if (uploadedKeys.length > 0) {
    if (hasReclaimTaskTable(db) && context?.userId) {
      try {
        const tasks = await enqueueStorageReclaimTasks(
          uploadedKeys.map((key) => ({
            userId: context.userId!,
            knowledgeBaseId: context.knowledgeBaseId ?? null,
            documentId,
            documentVersion: version,
            storageKey: key,
            reason: 'late_worker_orphan' as const,
          })),
          db
        );
        if (tasks.length > 0 && typeof storage.delete === 'function') {
          await drainStorageReclaimTasks(
            {
              storage,
              userId: context.userId,
              taskIds: tasks.map((t) => t.id),
            },
            db
          );
        }
      } catch (reclaimErr) {
        logger.warn('登记或执行并发删除孤儿回收任务失败，等待后台重试', {
          documentId,
          version,
          error: reclaimErr instanceof Error ? reclaimErr.message : String(reclaimErr),
        });
      }
    } else if (liveness === 'hard_deleted') {
      await reclaimUploadedKeys(storage, uploadedKeys, documentId);
    }
  }
  return buildDeletedDocumentResult(documentId, version);
}

/**
 * 尽最大努力将未删除文档状态标记为 failed；若数据库不可达或文档已删仅跳过/告警，绝不掩盖原始主异常或改写已删状态
 */
async function safeMarkDocumentFailed(
  db: typeof prisma,
  documentId: string,
  errorMessage: string
): Promise<void> {
  try {
    if (typeof db.document.updateMany === 'function') {
      await db.document.updateMany({
        where: { id: documentId, deletedAt: null },
        data: {
          status: 'failed',
          errorMessage,
        },
      });
      return;
    }
    await db.document.update({
      where: { id: documentId },
      data: {
        status: 'failed',
        errorMessage,
      },
    });
  } catch (updateErr) {
    logger.warn('更新文档失败状态时数据库写入异常，保留原始异常路径', {
      documentId,
      error: updateErr instanceof Error ? updateErr.message : String(updateErr),
    });
  }
}

/**
 * 构造已删除文档的统一跳过返回结果
 */
function buildDeletedDocumentResult(
  documentId: string,
  version: number
): ProcessRagIndexResult {
  return {
    success: false,
    documentId,
    version,
    chunkCount: 0,
    errorMessage: '文档不存在或已删除',
  };
}

/**
 * 尽最大努力回收本次任务新上传但因文档已被并发删除而变成孤儿的对象存储资产
 */
async function reclaimUploadedKeys(
  storage: StorageProvider,
  uploadedKeys: string[],
  documentId: string
): Promise<void> {
  if (uploadedKeys.length === 0 || typeof storage.delete !== 'function') {
    return;
  }
  const results = await Promise.allSettled(
    uploadedKeys.map((key) => storage.delete(key))
  );
  const failed = results
    .map((r, idx) =>
      r.status === 'rejected'
        ? {
            key: uploadedKeys[idx],
            error: r.reason instanceof Error ? r.reason.message : String(r.reason),
          }
        : null
    )
    .filter(Boolean);
  if (failed.length > 0) {
    logger.warn('回收并发已删文档的孤儿存储对象部分失败', {
      documentId,
      failed,
    });
  }
}

/**
 * 处理单篇 RAG 文档索引任务的主流管道函数
 */
export async function processRagIndexJob(
  jobData: RagIndexJobData,
  deps: ProcessRagIndexDependencies = {}
): Promise<ProcessRagIndexResult> {
  const { documentId, knowledgeBaseId, userId, version, storageKey, fileName } = jobData;
  const db = deps.prismaClient || prisma;
  const storage = deps.storage || createStorageProvider();
  const embedAll = deps.embedTextsFn || embedTexts;
  const replaceChunks = deps.replaceChunksFn || replaceDocumentChunksInTransaction;

  logger.info('开始处理 RAG 文档索引任务', {
    documentId,
    knowledgeBaseId,
    userId,
    version,
    fileName,
  });

  // 1. 查询并校验文档存在性（已软删除文档终止索引）
  const doc = await db.document.findUnique({
    where: { id: documentId },
  });

  if (!doc || doc.deletedAt !== null) {
    logger.warn('RAG 文档不存在或已被软删除，跳过索引', { documentId });
    return {
      success: false,
      documentId,
      version,
      chunkCount: 0,
      errorMessage: '文档不存在或已删除',
    };
  }

  // 1.0.0 所属知识库归档检查（归档仅暂停处理与检索，绝不标记文档已删除或失败）
  let kbStatusFromLookup: string | undefined;
  if (
    !isKnowledgeBaseArchived(doc) &&
    !(doc as { knowledgeBase?: unknown }).knowledgeBase &&
    typeof db.knowledgeBase?.findUnique === 'function'
  ) {
    const kb = await db.knowledgeBase.findUnique({
      where: { id: knowledgeBaseId },
      select: { status: true },
    });
    if (!kb) {
      logger.warn('RAG 文档所属知识库已被硬删除，跳过索引', { documentId, knowledgeBaseId });
      return buildDeletedDocumentResult(documentId, version);
    }
    kbStatusFromLookup = kb.status;
  }
  if (isKnowledgeBaseArchived(doc) || kbStatusFromLookup === 'archived') {
    logger.warn('RAG 文档所属知识库已归档，暂停索引处理', { documentId, knowledgeBaseId });
    return {
      success: false,
      documentId,
      version,
      chunkCount: 0,
      errorMessage: '所属知识库已归档，暂停索引处理',
    };
  }

  // 1.0 迟到旧版本任务门控：任务版本不等于主表最新提交版本时直接跳过，绝不改动新版或服务版状态
  const docVersion = (doc as { version?: number }).version;
  const docServingVersion = (doc as { servingVersion?: number | null }).servingVersion ?? null;
  if (typeof docVersion === 'number' && version !== docVersion) {
    logger.warn('RAG 索引任务版本已过期，跳过处理', {
      documentId,
      jobVersion: version,
      latestVersion: docVersion,
      servingVersion: docServingVersion,
    });
    const docVersionModel = (
      db as { documentVersion?: { updateMany?: (args: unknown) => Promise<unknown> } }
    ).documentVersion;
    if (typeof docVersionModel?.updateMany === 'function') {
      await docVersionModel
        .updateMany({
          where: {
            documentId,
            version,
            status: { notIn: ['ready', 'superseded'] },
          },
          data: {
            status: 'failed',
            errorMessage: `任务版本 v${version} 已过期（最新提交 v${docVersion}）`,
          },
        })
        .catch(() => {});
    }
    return {
      success: false,
      documentId,
      version,
      chunkCount: 0,
      errorMessage: `文档版本 v${version} 已过期（当前最新提交版本 v${docVersion}），跳过处理`,
    };
  }

  // 1.1 领取当前文档版本的执行权（租约令牌 leaseToken）
  // 兼容未提供 documentDispatchIntent 的旧单测桩对象；真实数据库及显式注入桩始终执行租约校验
  const hasDispatchSupport =
    Boolean(deps.claimDispatchFn) ||
    !deps.prismaClient ||
    typeof (db as { documentDispatchIntent?: unknown }).documentDispatchIntent === 'object';
  const claimDispatch = deps.claimDispatchFn ?? claimDispatchExecution;
  const recordFailure =
    deps.recordDispatchFailureFn ??
    (hasDispatchSupport ? recordDispatchFailure : undefined);

  const jobStartedAt = Date.now();
  let leaseToken: string | undefined;
  let initialLeaseExpiresAt: Date | undefined;
  if (hasDispatchSupport) {
    const claim = await claimDispatch(
      {
        documentId,
        documentVersion: version,
      },
      db
    );
    if (claim.status === 'already_ready') {
      logger.info('投递意图已就绪，跳过重复处理', { documentId, version });
      return {
        success: true,
        documentId,
        version,
        chunkCount: (doc as { chunkCount?: number }).chunkCount ?? 0,
      };
    }
    if (claim.status === 'busy') {
      logger.info('投递意图正由其他活跃执行者处理，本次跳过', { documentId, version });
      return {
        success: false,
        documentId,
        version,
        chunkCount: 0,
        errorMessage: '任务正在由其他执行者处理',
      };
    }
    if (claim.status === 'fatal_failed') {
      logger.info('投递意图已标记为致命文件错误，不再重试', { documentId, version });
      return {
        success: false,
        documentId,
        version,
        chunkCount: 0,
        errorMessage: claim.intent.lastError || '文件异常，请修复后重新上传',
        isFatal: true,
      };
    }
    if (claim.status === 'exhausted_failed') {
      logger.info('投递意图重试次数已耗尽，不再执行', { documentId, version });
      return {
        success: false,
        documentId,
        version,
        chunkCount: 0,
        errorMessage: claim.intent.lastError || '处理重试次数已耗尽',
      };
    }
    if (claim.status === 'claimed') {
      leaseToken = claim.leaseToken;
      initialLeaseExpiresAt = claim.leaseExpiresAt;
    }
  }

  /**
   * 统一记录索引失败：持有租约时走分级记录器（致命错误立即 failed，暂时故障退避重试且未耗尽不置 failed）；
   * 存量无意图文档保持兼容：仅当无可用服务版本且任务仍是最新版本时才更新文档状态。
   */
  const recordIndexedFailure = async (errorMessage: string, isFatal: boolean) => {
    if (leaseToken && recordFailure) {
      try {
        await recordFailure(
          {
            documentId,
            documentVersion: version,
            leaseToken,
            errorMessage,
            isFatal,
          },
          db
        );
      } catch (recordErr) {
        logger.warn('记录投递意图失败状态异常，保留原始异常路径', {
          documentId,
          version,
          error: recordErr instanceof Error ? recordErr.message : String(recordErr),
        });
      }
      return;
    }
    // 已有可用服务版本时绝不将主表改为 failed，避免破坏旧版检索/预览/下载
    if (docServingVersion !== null) {
      return;
    }
    await safeMarkDocumentFailed(db, documentId, errorMessage);
  };

  // 执行期租约续期与主动失权检查：仅在拿到租约令牌且具备续期能力（显式注入 renewLeaseFn 或 db 支持 updateMany）时启动
  const envLeaseMs = Number(process.env.RAG_INDEX_LEASE_MS);
  const effectiveLeaseMs =
    deps.leaseMs ??
    (Number.isFinite(envLeaseMs) && envLeaseMs > 0 ? envLeaseMs : 120_000);
  const effectiveRenewIntervalMs =
    deps.leaseRenewIntervalMs ??
    Math.min(Math.max(Math.floor(effectiveLeaseMs / 3), 5_000), 30_000);
  const renewLease = deps.renewLeaseFn ?? renewDispatchLease;
  const canRunLeaseRenewal =
    Boolean(leaseToken) &&
    (Boolean(deps.renewLeaseFn) ||
      typeof (db as { documentDispatchIntent?: { updateMany?: unknown } }).documentDispatchIntent
        ?.updateMany === 'function');

  let leaseLost = false;
  let trackedLeaseExpiresAt = initialLeaseExpiresAt ?? new Date(Date.now() + effectiveLeaseMs);
  let renewInFlight = false;
  let renewalTimer: ReturnType<typeof setInterval> | null = null;
  let parseDurationMs = 0;
  let embedDurationMs = 0;

  const runLeaseRenewOnce = async (): Promise<boolean> => {
    if (!leaseToken) return true;
    if (leaseLost) return false;
    try {
      const res = await renewLease(
        {
          documentId,
          documentVersion: version,
          leaseToken,
          leaseMs: effectiveLeaseMs,
        },
        db
      );
      if (!res.renewed) {
        leaseLost = true;
        logger.warn('索引租约续期返回未续上，本地标记执行权失效并放弃后续处理', {
          documentId,
          version,
        });
        return false;
      }
      trackedLeaseExpiresAt = res.leaseExpiresAt ?? new Date(Date.now() + effectiveLeaseMs);
      return true;
    } catch (renewErr) {
      logger.warn('索引租约续期调用异常，等待下一周期重试', {
        documentId,
        version,
        error: renewErr instanceof Error ? renewErr.message : String(renewErr),
      });
      if (Date.now() >= trackedLeaseExpiresAt.getTime()) {
        leaseLost = true;
        return false;
      }
      return !leaseLost;
    }
  };

  if (leaseToken && canRunLeaseRenewal) {
    renewalTimer = setInterval(() => {
      if (renewInFlight || leaseLost) return;
      renewInFlight = true;
      void runLeaseRenewOnce().finally(() => {
        renewInFlight = false;
      });
    }, effectiveRenewIntervalMs);
  }

  const stopLeaseRenewal = () => {
    if (renewalTimer) {
      clearInterval(renewalTimer);
      renewalTimer = null;
    }
  };

  const markExhaustedIfNeeded =
    deps.markExhaustedIfNeededFn ??
    (typeof (db as { $transaction?: unknown }).$transaction === 'function'
      ? markExhaustedDispatchIntentIfNeeded
      : undefined);

  /**
   * 事务外尽力执行已达上限的过期任务收尾：
   * 独立事务落 failed，绝不随发布事务回滚，也不覆盖已 ready 或未达上限的意图。
   */
  const tryMarkExhaustedIfNeeded = async () => {
    if (!markExhaustedIfNeeded) return;
    try {
      await markExhaustedIfNeeded(
        {
          documentId,
          documentVersion: version,
        },
        db
      );
    } catch (markErr) {
      logger.warn('事务外检查重投次数耗尽收尾失败，等待后续领取或扫描兜底', {
        documentId,
        version,
        error: markErr instanceof Error ? markErr.message : String(markErr),
      });
    }
  };

  /** 关键阶段间主动核验执行权：已标记失权或主动续期未成功时返回放弃结果，不覆盖状态 */
  const abortIfLeaseLost = async (): Promise<ProcessRagIndexResult | null> => {
    if (!leaseToken || !canRunLeaseRenewal) return null;
    if (!leaseLost) {
      // 显式注入续期函数时在检查点强制核验；默认路径仅在租约临近过期（剩余不足 1/3）时主动续期，避免高频写库
      const shouldProactivelyRenew =
        Boolean(deps.renewLeaseFn) ||
        Date.now() + Math.floor(effectiveLeaseMs / 3) >= trackedLeaseExpiresAt.getTime();
      if (shouldProactivelyRenew) {
        await runLeaseRenewOnce();
      }
    }
    if (!leaseLost) return null;
    logger.warn('索引任务检测到执行权已失效，主动放弃后续高成本步骤与发布', {
      documentId,
      version,
      totalDurationMs: Date.now() - jobStartedAt,
    });
    await tryMarkExhaustedIfNeeded();
    return {
      success: false,
      documentId,
      version,
      chunkCount: 0,
      errorMessage: '索引执行权已失效，放弃本次任务',
    };
  };

  try {
    // 2. 派生源格式：Document.sourceType 优先，jobData.sourceType 兼容旧任务回退，最后按 file-like 处理。
    //    必须使用任务自带的 storageKey（与实际下载 buffer 同源），不得使用可能已指向重传新版本的 document.storageKey。
    const sourceType = doc.sourceType || jobData.sourceType || 'file';
    const sourceFormat = deriveSourceFormat({ sourceType, storageKey });

    // 3. 标记版本进入处理中 (processing)；若已有可用 servingVersion 在服务，绝不改写主表 status，保持旧版可用
    const docVersionModel = (
      db as { documentVersion?: { updateMany?: (args: unknown) => Promise<unknown> } }
    ).documentVersion;
    if (typeof docVersionModel?.updateMany === 'function') {
      await docVersionModel
        .updateMany({
          where: {
            documentId,
            version,
            status: { in: ['pending', 'failed'] },
          },
          data: {
            status: 'processing',
            errorMessage: null,
          },
        })
        .catch(() => {});
    }
    if (docServingVersion === null) {
      await db.document.update({
        where: { id: documentId },
        data: {
          status: 'processing',
          errorMessage: null,
        },
      });
    }

    let parsedChunks: ParsedDocumentChunks;
    // 记录本次索引过程中新写入对象存储的键，便于并发删库/删文档时回收孤儿对象
    const uploadedKeys: string[] = [];
    try {
      let fileBuffer: Buffer;
      const isUrlDoc = sourceType === 'url' && Boolean(jobData.sourceUrl || doc.sourceUrl);
      const targetUrl = jobData.sourceUrl || doc.sourceUrl || '';

      if (isUrlDoc && deps.useStoredMarkdown) {
        // 上游（如飞书入库/覆盖）已完成抓取、配图转存与 Markdown 上传，直接读取源文件切片
        fileBuffer = await storage.download(storageKey);
      } else if (isUrlDoc) {
        let extracted;
        try {
          extracted = await fetchAndExtractWebArticle(targetUrl, {
            guardedFetchFn: deps.guardedFetchFn,
            extractHtmlFn: deps.extractContentFn,
            fallbackFetchFn: deps.fallbackFetchFn,
            enableFallback: deps.enableUrlFallback,
            analyzeVisionFn: deps.analyzeVisionFn,
          });
        } catch (err) {
          if (err instanceof SsrfSecurityError) {
            logger.error('RAG 外链抓取触发 SSRF 防御拦截', err, { documentId, targetUrl });
            await recordIndexedFailure(`安全拦截: ${err.message}`, true);
            return {
              success: false,
              documentId,
              version,
              chunkCount: 0,
              errorMessage: err.message,
              isFatal: true,
            };
          }
          if (err instanceof WebArticleHttpError) {
            const isFatalStatus =
              err.status === 404 || err.status === 403 || err.status === 410;
            const errorMsg = err.message;
            logger.error(errorMsg, undefined, { documentId, targetUrl, status: err.status });
            await recordIndexedFailure(errorMsg, isFatalStatus);
            return {
              success: false,
              documentId,
              version,
              chunkCount: 0,
              errorMessage: errorMsg,
              isFatal: isFatalStatus,
            };
          }
          throw err;
        }

        // 方案 3：转存高防盗链/易过期平台配图到对象存储（提前复查文档存活状态，避免并发删库写入孤儿图片）
        const abortedBeforeMirror = await abortIfDocumentDeleted(
          db,
          storage,
          uploadedKeys,
          documentId,
          version,
          'RAG 文档在抓取后已被删除，中止配图转存与上传并跳过索引',
          false,
          { userId, knowledgeBaseId }
        );
        if (abortedBeforeMirror) return abortedBeforeMirror;

        const shouldMirrorImages = deps.enableImageMirror ?? !deps.guardedFetchFn;
        let finalMarkdown = extracted.markdown;
        let mirroredAssetKeys: string[] = [];
        if (shouldMirrorImages) {
          const mirrored = await mirrorArticleImagesToStorage({
            markdown: extracted.markdown,
            storageKey,
            storage,
            platform: extracted.platform,
            guardedFetchFn: deps.guardedFetchFn,
          });
          finalMarkdown = mirrored.markdown;
          mirroredAssetKeys = mirrored.storedAssetKeys;
          if (mirroredAssetKeys.length > 0) {
            uploadedKeys.push(...mirroredAssetKeys);
          }
        }

        // URL 源资产固定为归一化 Markdown，真实标题只用于文档名称与上下文，不再为解析合成后缀
        fileBuffer = Buffer.from(finalMarkdown, 'utf8');

        // URL 上传前复查文档存活状态，防止并发删库/软删后向对象存储写入无效文件
        const abortedBeforeUrlUpload = await abortIfDocumentDeleted(
          db,
          storage,
          uploadedKeys,
          documentId,
          version,
          'RAG 文档在抓取后已被删除，中止上传并跳过索引',
          false,
          { userId, knowledgeBaseId }
        );
        if (abortedBeforeUrlUpload) return abortedBeforeUrlUpload;

        // 存储提纯后的 Markdown，保持存储与切片体系一致
        await storage.upload(storageKey, fileBuffer, 'text/markdown');
        uploadedKeys.push(storageKey);

        // 更新真实文档标题与转存图片索引键；若期间被并发硬删，由外层 catch 统一按删除状态处理并回收
        const existingMetadata =
          (doc as { metadata?: unknown }).metadata &&
          typeof (doc as { metadata?: unknown }).metadata === 'object' &&
          !Array.isArray((doc as { metadata?: unknown }).metadata)
            ? ((doc as { metadata?: Record<string, unknown> }).metadata as Record<string, unknown>)
            : {};
        await db.document.update({
          where: { id: documentId },
          data:
            mirroredAssetKeys.length > 0
              ? {
                  name: extracted.title,
                  metadata: {
                    ...existingMetadata,
                    storedAssetKeys: mirroredAssetKeys,
                  },
                }
              : { name: extracted.title },
        });
      } else {
        // 4. 从对象存储下载任务指定版本的文件
        fileBuffer = await storage.download(storageKey);
      }

      // 5. 按显式 SourceFormat 解析文档并执行语义切块与中文分词
      const parseStartedAt = Date.now();
      const parseResult = await parseDocument(fileBuffer, fileName, sourceFormat);
      parseDurationMs = Date.now() - parseStartedAt;
      parsedChunks = parseResult;

      // 6. 仅 DOCX/XLSX/CSV 通过共享布局规则写入衍生 Markdown 缓存；
      //    MD/TXT 的 fullMarkdown 只用于解析与大纲，URL 只保留自身源资产 (ADR-0053)
      if (requiresDerivedContent(sourceFormat) && parseResult.fullMarkdown) {
        // 衍生正文上传前复查文档存活状态，避免并发删库/软删后产生多余 content.md
        const abortedBeforeDerived = await abortIfDocumentDeleted(
          db,
          storage,
          uploadedKeys,
          documentId,
          version,
          'RAG 文档在解析后已被删除，中止衍生缓存写入并跳过索引',
          false,
          { userId, knowledgeBaseId }
        );
        if (abortedBeforeDerived) return abortedBeforeDerived;
        const parsedContentKey = deriveParsedContentKey(storageKey);
        try {
          await storage.upload(
            parsedContentKey,
            Buffer.from(parseResult.fullMarkdown, 'utf8'),
            'text/markdown'
          );
          uploadedKeys.push(parsedContentKey);
        } catch (uploadErr) {
          logger.warn('提纯 Markdown 缓存写入对象存储失败（不阻断主索引流程）', {
            documentId,
            error: uploadErr instanceof Error ? uploadErr.message : String(uploadErr),
          });
        }
      }
    } catch (error) {
      // 优先复查文档是否已并发删除：防止 URL 上传后遭遇致命解析错误时 db.document.update 抛 P2025 且泄漏存储键
      const abortedInParse = await abortIfDocumentDeleted(
        db,
        storage,
        uploadedKeys,
        documentId,
        version,
        'RAG 文档处理期间已被删除，终止重试并按删除类型处理对象',
        true,
        { userId, knowledgeBaseId }
      );
      if (abortedInParse) return abortedInParse;

      if (error instanceof DocumentParseError && error.isFatal) {
        // 永久性致命格式错误（损坏 PDF、空文件、不支持类型）：立即置 failed 并记录中文原因，不向外抛错以避免死循环重试
        logger.error('RAG 文档解析失败（致命错误，终止重试）', error, {
          documentId,
          fileName,
        });

        await recordIndexedFailure(error.message, true);

        return {
          success: false,
          documentId,
          version,
          chunkCount: 0,
          errorMessage: error.message,
          isFatal: true,
        };
      }

      // 下载失败或其他未知异常：按分级策略记录状态并向外抛出交由队列重试
      const errorMsg = error instanceof Error ? error.message : '文档下载或解析异常';
      logger.error('RAG 文档处理阶段出现异常', error as Error, { documentId });

      await recordIndexedFailure(`处理异常: ${errorMsg}`, false);

      throw error;
    }

    // 解析完成后、向量化开始前主动核验租约：失权时立即停止高成本向量化且不覆盖状态
    const abortedAfterParse = await abortIfLeaseLost();
    if (abortedAfterParse) return abortedAfterParse;

    // 7. 批量向量化（统一分批政策：64 条/批、顺序保持、逐批观测）
    let allEmbeddings: number[][];

    const embedStartedAt = Date.now();
    try {
      allEmbeddings = await embedAll(
        parsedChunks.map((chunk) => chunk.content),
        {
          feature: 'rag-index',
          context: { documentId, userId },
        }
      );
      embedDurationMs = Date.now() - embedStartedAt;
    } catch (error) {
      const abortedInEmbed = await abortIfDocumentDeleted(
        db,
        storage,
        uploadedKeys,
        documentId,
        version,
        'RAG 文档向量化期间已被删除，终止重试并按删除类型处理对象',
        true,
        { userId, knowledgeBaseId }
      );
      if (abortedInEmbed) return abortedInEmbed;

      const errorMsg = error instanceof Error ? error.message : 'Embedding 接口调用失败';
      logger.error('RAG 文档向量化失败', error as Error, { documentId });

      await recordIndexedFailure(`向量化失败: ${errorMsg}`, false);

      throw error;
    }

    // 8. 准备入库切片数据；切片元数据不再由 processor 拼装，
    //    改传文档继承事实，由共享构造规则在 chunk-store 层统一构造 (C1 / ADR-0032 修订)
    const rawDocMetadata =
      doc.metadata && typeof doc.metadata === 'object' && !Array.isArray(doc.metadata)
        ? (doc.metadata as Record<string, unknown>)
        : {};
    // 显式解构剔除历史旧 outline 与 parseCoverage，确保 Document 主表 metadata 干净且更新时不会残留过期结构 (P-W7 / ADR-0036 / 工单 20)
    const { outline: _oldOutline, parseCoverage: _oldCoverage, ...cleanDocMetadata } = rawDocMetadata;

    const updatedDocMetadata: Record<string, unknown> = {
      ...cleanDocMetadata,
    };
    if (parsedChunks.outline) {
      updatedDocMetadata.outline = parsedChunks.outline;
    }
    if (parsedChunks.coverage) {
      updatedDocMetadata.parseCoverage = parsedChunks.coverage;
    }

    const chunksToInsert = parsedChunks.map((chunk, idx) => {
      const chunkPrivateMetadata: Record<string, unknown> = {};
      if (chunk.sheetName) chunkPrivateMetadata.sheetName = chunk.sheetName;
      if (chunk.rowRange) chunkPrivateMetadata.rowRange = chunk.rowRange;
      if (chunk.columnRange) chunkPrivateMetadata.columnRange = chunk.columnRange;

      return {
        documentId,
        knowledgeBaseId,
        userId,
        documentVersion: version,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        contentSegmented: chunk.contentSegmented,
        headingPath: chunk.headingPath,
        pageNumber: chunk.pageNumber,
        tokenCount: chunk.tokenCount,
        embedding: allEmbeddings[idx],
        ...(Object.keys(chunkPrivateMetadata).length > 0 ? { metadata: chunkPrivateMetadata } : {}),
      };
    });

    // 9. 事务内原子删旧版本切片 + 插入新切片 + 更新 Document 状态为 ready 与 chunkCount，并持久化大纲元数据 (ADR-0036)
    // 落库前无条件复查文档存活状态：避免并发硬删残留孤儿对象，也防止 MD/TXT/PDF 软删后被错误回写为 ready
    const abortedBeforeReplace = await abortIfDocumentDeleted(
      db,
      storage,
      uploadedKeys,
      documentId,
      version,
      'RAG 文档在切片落库前已被删除，跳过入库并按删除类型处理对象',
      false,
      { userId, knowledgeBaseId }
    );
    if (abortedBeforeReplace) return abortedBeforeReplace;

    // 向量化完成后、发布前再次主动核验租约（发布事务内部亦按 leaseExpiresAt > now 兜底）
    const abortedBeforePublishByLease = await abortIfLeaseLost();
    if (abortedBeforePublishByLease) return abortedBeforePublishByLease;

    // 9.1 切换/回退门控：暂停或回退模式下且文档已有 servingVersion 时，绝不覆盖原可用版本，
    // 释放执行租约并保留退避待恢复的投递意图（删除保护与迟到旧版拦截已在前方持续生效）。
    if (!isVersionSwitchPublishAllowed(deps.env) && docServingVersion !== null) {
      const mode = resolveRagCutoverMode(deps.env);
      const pauseReason =
        describeCutoverPauseReason(mode) ?? '新版本切换发布已暂停，保留原有效版本待恢复';
      logger.info('RAG 切换处于暂停或回退模式，跳过覆盖现有服务版本并保留待处理意图', {
        documentId,
        version,
        servingVersion: docServingVersion,
        mode,
      });
      if (leaseToken && typeof db.documentDispatchIntent?.updateMany === 'function') {
        try {
          await db.documentDispatchIntent.updateMany({
            where: {
              documentId,
              documentVersion: version,
              deliveryStage: 'processing',
              leaseToken,
            },
            data: {
              deliveryStage: 'queued',
              leaseToken: null,
              leaseExpiresAt: null,
              nextRetryAt: new Date(Date.now() + 60_000),
              lastError: pauseReason,
            },
          });
        } catch (releaseErr) {
          logger.warn('暂停切换时释放投递租约失败，等待租约到期后重新恢复', {
            documentId,
            version,
            error: releaseErr instanceof Error ? releaseErr.message : String(releaseErr),
          });
        }
      }
      return {
        success: false,
        documentId,
        version,
        chunkCount: 0,
        errorMessage: pauseReason,
        paused: true,
      };
    }
    try {
      const derivedContentKey =
        requiresDerivedContent(sourceFormat) && parsedChunks.fullMarkdown
          ? deriveParsedContentKey(storageKey)
          : null;
      await replaceChunks({
        documentId,
        version,
        storageKey,
        ...(derivedContentKey ? { derivedContentKey } : {}),
        chunks: chunksToInsert,
        metadata: updatedDocMetadata,
        inheritance: {
          sourceType,
          name: fileName,
          storageKey,
          tags: (doc as { tags?: string[] }).tags || [],
          metadata: cleanDocMetadata,
        },
        ...(leaseToken ? { leaseToken } : {}),
      });

      logger.info('RAG 文档索引成功入库', {
        documentId,
        version,
        chunkCount: chunksToInsert.length,
        parseDurationMs,
        embedDurationMs,
        totalDurationMs: Date.now() - jobStartedAt,
      });

      // 换版发布成功后尽力触发确定性 FAQ 核验（容错告警，兼容未提供 knowledgeFaq 表的旧单测桩）
      if (version > 1) {
        const canRevalidate =
          Boolean(deps.revalidateFaqsFn) ||
          !deps.prismaClient ||
          typeof (db as { knowledgeFaq?: { findMany?: unknown } }).knowledgeFaq?.findMany ===
            'function';
        if (canRevalidate) {
          const revalidate = deps.revalidateFaqsFn ?? revalidateFaqsForDocumentVersion;
          try {
            await revalidate({
              userId,
              documentId,
              targetServingVersion: version,
              db,
            });
          } catch (revalErr) {
            logger.warn('文档换版后触发标准问答核验失败（不影响本次文档发布）', {
              documentId,
              version,
              error: revalErr instanceof Error ? revalErr.message : String(revalErr),
            });
          }
        }
      }

      return {
        success: true,
        documentId,
        version,
        chunkCount: chunksToInsert.length,
      };
    } catch (error) {
      if (
        error instanceof DispatchLeaseLostError ||
        error instanceof StaleDocumentVersionError ||
        error instanceof DocumentUnavailableError
      ) {
        logger.warn('发布阶段触发并发门控保护，放弃覆写且不标记失败', {
          documentId,
          version,
          errorName: error.name,
          error: error.message,
        });
        // 发布事务已回滚后，在事务外检查是否因连续超时达到次数上限并落失败（同事务写入会随回滚丢失）
        if (error instanceof DispatchLeaseLostError) {
          await tryMarkExhaustedIfNeeded();
        }
        return {
          success: false,
          documentId,
          version,
          chunkCount: 0,
          errorMessage: error.message,
        };
      }

      const abortedInReplace = await abortIfDocumentDeleted(
        db,
        storage,
        uploadedKeys,
        documentId,
        version,
        'RAG 文档切片落库期间已被删除，跳过入库并按删除类型处理对象',
        true,
        { userId, knowledgeBaseId }
      );
      if (abortedInReplace) return abortedInReplace;

      const errorMsg = error instanceof Error ? error.message : '数据库事务提交失败';
      logger.error('RAG 文档切片事务落库失败', error as Error, { documentId });

      await recordIndexedFailure(`切片落库失败: ${errorMsg}`, false);

      throw error;
    }
  } finally {
    stopLeaseRenewal();
  }
}
