import { logger } from '@repo/logger';
import {
  drainStorageReclaimTasks,
  markExpiredProcessingQuotaReservationsPending,
  reconcilePendingQuotas,
  releaseExpiredQuotaReservations,
  releaseStaleBillingPendingReservations,
} from '@repo/db';
import {
  describeCutoverPauseReason,
  isDispatchRecoveryAllowed,
  resolveRagCutoverMode,
} from '@repo/shared';
import { getRedisConnectionSummary } from '@repo/shared/server';
import { WorkerHeartbeatStore, getRedisClient, shutdownRedisClient } from '@repo/redis';
import { createStorageProvider } from '@repo/storage';
import { ragIndexWorker } from './workers/rag-index.js';
import { recoverPendingDocumentDispatches } from './workers/rag-index/dispatch-recovery';
import { memoryIndexWorker } from './workers/memory-index.js';
import { maintenanceWorker, registerMaintenanceSchedules } from './workers/maintenance';
import {
  channelBriefingWorker,
  registerChannelBriefingSchedule,
} from './workers/channel-briefing';
import { FeishuGatewayManager } from './feishu/gateway-manager';

export const activeWorkers = [
  ragIndexWorker,
  memoryIndexWorker,
  maintenanceWorker,
  channelBriefingWorker,
];

let isRunning = false;
let heartbeatTimer: NodeJS.Timeout | null = null;
let billingReconcileTimer: NodeJS.Timeout | null = null;
let ragMaintenanceTimer: NodeJS.Timeout | null = null;
let feishuGateway: FeishuGatewayManager | null = null;
let isShuttingDown = false;

const DEFAULT_RAG_MAINTENANCE_INTERVAL_MS = 30_000;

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

function getRagMaintenanceIntervalMs(): number {
  const configured = Number(
    process.env.RAG_MAINTENANCE_INTERVAL_MS ?? DEFAULT_RAG_MAINTENANCE_INTERVAL_MS
  );
  if (!Number.isInteger(configured) || configured < 10_000 || configured > 3_600_000) {
    return DEFAULT_RAG_MAINTENANCE_INTERVAL_MS;
  }
  return configured;
}

function getBillingReconcileIntervalMs(): number {
  const configured = Number(process.env.BILLING_RECONCILE_INTERVAL_MS ?? 60_000);
  if (!Number.isInteger(configured) || configured < 30_000 || configured > 3_600_000) {
    return 60_000;
  }
  return configured;
}

/** 定期释放未开始的预留，锁定执行超时的成本，重试有真实 usage 的待补账，并超时释放无可审计用量的待补账。 */
async function reconcileBilling(): Promise<void> {
  try {
    const [releasedReservations, processingReservations, pending, staleReleased] = await Promise.all([
      releaseExpiredQuotaReservations(),
      markExpiredProcessingQuotaReservationsPending(),
      reconcilePendingQuotas(),
      releaseStaleBillingPendingReservations(),
    ]);
    if (
      releasedReservations > 0 ||
      processingReservations > 0 ||
      pending.settled > 0 ||
      staleReleased > 0
    ) {
      logger.info('额度账本对账完成', {
        releasedReservations,
        processingReservations,
        pending,
        staleReleased,
      });
    }
    if (processingReservations > 0 || pending.pending > 0) {
      logger.warn('存在等待真实用量的额度记录，需要供应商回调或受保护对账接口完成补账', {
        processingReservations,
        pending,
      });
    }
  } catch (error) {
    logger.error('额度账本对账失败', error instanceof Error ? error : new Error(String(error)));
  }
}

async function main() {
  if (isRunning) {
    logger.warn('Worker 服务已在运行中，跳过重复启动');
    return;
  }

  logger.info('启动 Worker 服务...', {
    pid: process.pid,
    arkApiKey: process.env.ARK_API_KEY ? 'SET' : 'UNSET',
    redis: getRedisConnectionSummary(process.env),
  });
  isRunning = true;
  const heartbeatStore = new WorkerHeartbeatStore(getRedisClient());
  const workers = activeWorkers;

  const shutdown = async (exitCode = 0) => {
    if (isShuttingDown) {
      return;
    }

    isShuttingDown = true;
    logger.info('收到关闭信号，开始关闭...');

    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (billingReconcileTimer) {
      clearInterval(billingReconcileTimer);
      billingReconcileTimer = null;
    }
    if (ragMaintenanceTimer) {
      clearInterval(ragMaintenanceTimer);
      ragMaintenanceTimer = null;
    }

    await Promise.allSettled([
      ...workers.map((worker) => worker.close()),
      ...(feishuGateway ? [feishuGateway.stop()] : []),
    ]);
    feishuGateway = null;
    await shutdownRedisClient();
    isRunning = false;
    isShuttingDown = false;
    process.exit(exitCode);
  };

  try {
    // 检查 Worker 是否已经在运行（开发模式热重载场景）
    const runningWorkers = workers.filter((w) => w.isRunning());

    if (runningWorkers.length > 0) {
      logger.info('检测到已运行的 Workers，先关闭它们...');
      await Promise.all(runningWorkers.map((w) => w.close()));
      // 等待一小段时间确保完全关闭
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    // BullMQ 的 run 会持续阻塞到 worker 关闭，所以这里改为后台启动，
    // 再单独等待连接 ready，确保能继续写入心跳。
    for (const worker of workers) {
      worker.run().catch((error) => {
        logger.error('Worker 运行失败', error as Error, { queueName: worker.name });
        void shutdown(1);
      });
    }

    await Promise.all(workers.map((worker) => worker.waitUntilReady()));

    logger.info('所有 Workers 已启动');
    try {
      await registerMaintenanceSchedules();
    } catch (error) {
      // 定时清理属维护动作，注册失败只告警不拖垮 Worker；下次重启会重新 upsert 调度
      logger.error(
        '注册维护任务调度失败',
        error instanceof Error ? error : new Error(String(error))
      );
    }

    try {
      await registerChannelBriefingSchedule();
    } catch (error) {
      // 定时简报调度注册失败只告警不阻塞主进程启动
      logger.error(
        '注册定时简报巡检调度失败',
        error instanceof Error ? error : new Error(String(error))
      );
    }
    await heartbeatStore.beat('apps-worker');
    heartbeatTimer = setInterval(() => {
      void heartbeatStore.beat('apps-worker');
    }, 30_000);
    await reconcileBilling();
    billingReconcileTimer = setInterval(() => {
      void reconcileBilling();
    }, getBillingReconcileIntervalMs());

    await runRagMaintenanceTick();
    ragMaintenanceTimer = setInterval(() => {
      void runRagMaintenanceTick();
    }, getRagMaintenanceIntervalMs());

    // 启动多用户飞书长连接池（未配置密钥或无绑定时不阻断 Worker 主循环）
    feishuGateway = new FeishuGatewayManager();
    await feishuGateway.start().catch((err) => {
      logger.warn('启动飞书长连接池失败，已降级跳过', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  } catch (error) {
    isRunning = false;
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (billingReconcileTimer) {
      clearInterval(billingReconcileTimer);
      billingReconcileTimer = null;
    }
    if (ragMaintenanceTimer) {
      clearInterval(ragMaintenanceTimer);
      ragMaintenanceTimer = null;
    }
    await shutdownRedisClient();
    logger.error('Worker 启动失败', error instanceof Error ? error : new Error(String(error)));
    throw error;
  }

  process.on('SIGTERM', () => void shutdown(0));
  process.on('SIGINT', () => void shutdown(0));
}

if (!process.env.VITEST && process.env.NODE_ENV !== 'test') {
  main().catch((error) => {
    logger.error('Worker 启动失败', error);
    isRunning = false;
    process.exit(1);
  });
}
