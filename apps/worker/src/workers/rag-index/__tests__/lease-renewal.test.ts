import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RagIndexJobData } from '@repo/queue';
import { logger } from '@repo/logger';
import { processRagIndexJob } from '../processor';

const jobData: RagIndexJobData = {
  documentId: 'doc_lease_1',
  knowledgeBaseId: 'kb_lease_1',
  userId: 'user_lease_1',
  version: 1,
  storageKey: 'docs/user_lease_1/doc_lease_1/v1/lease.md',
  fileName: 'lease.md',
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const makeDoc = (overrides: Record<string, unknown> = {}) => ({
  id: jobData.documentId,
  status: 'pending',
  version: 1,
  servingVersion: null,
  deletedAt: null,
  errorMessage: null,
  sourceType: 'file',
  storageKey: jobData.storageKey,
  ...overrides,
});

const makeMockDb = (docOverrides: Record<string, unknown> = {}) =>
  ({
    document: {
      findUnique: vi.fn(async () => makeDoc(docOverrides)),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...makeDoc(), ...data })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    documentDispatchIntent: {
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
  }) as any;

const makeClaim = () => ({
  status: 'claimed' as const,
  leaseToken: 'lease_renew_token_1',
  leaseExpiresAt: new Date(Date.now() + 100),
  intent: { id: 'intent_lease_1', deliveryStage: 'processing', attemptCount: 1, maxAttempts: 3 } as any,
});

const makeDepsBase = (overrides: Record<string, unknown> = {}) => {
  const replaceChunksFn = vi.fn(async (params: any) => ({ chunkCount: params.chunks.length }));
  const recordDispatchFailureFn = vi.fn(async () => ({
    updated: true,
    exhausted: false,
    intent: null,
  }));
  const deps = {
    prismaClient: makeMockDb(),
    storage: {
      download: vi.fn(async () => Buffer.from('# 租约续期正文\n用于验证慢任务续租。', 'utf8')),
      upload: vi.fn(),
      delete: vi.fn(),
      getUrl: vi.fn(),
    } as any,
    embedTextsFn: vi.fn(async (values: string[]) => values.map(() => new Array(1024).fill(0.1))) as any,
    replaceChunksFn: replaceChunksFn as any,
    recordDispatchFailureFn: recordDispatchFailureFn as any,
    claimDispatchFn: vi.fn(async () => makeClaim()),
    ...overrides,
  };
  return { deps, replaceChunksFn, recordDispatchFailureFn };
};

describe('RAG 索引执行期租约续期与到期放弃 (工单 04)', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('慢任务期间后台多次续期，超过原始租约时长后仍成功发布并传入 leaseToken', async () => {
    const renewLeaseFn = vi.fn(async () => ({
      renewed: true,
      leaseExpiresAt: new Date(Date.now() + 100),
    }));
    const { deps, replaceChunksFn, recordDispatchFailureFn } = makeDepsBase({
      embedTextsFn: vi.fn(async (values: string[]) => {
        await sleep(180);
        return values.map(() => new Array(1024).fill(0.1));
      }) as any,
      renewLeaseFn: renewLeaseFn as any,
      leaseMs: 100,
      leaseRenewIntervalMs: 20,
    });

    const result = await processRagIndexJob(jobData, deps);

    expect(result.success).toBe(true);
    expect(renewLeaseFn.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(renewLeaseFn).toHaveBeenCalledWith(
      expect.objectContaining({
        documentId: jobData.documentId,
        documentVersion: jobData.version,
        leaseToken: 'lease_renew_token_1',
        leaseMs: 100,
      }),
      expect.anything()
    );
    expect(replaceChunksFn).toHaveBeenCalledTimes(1);
    expect(replaceChunksFn).toHaveBeenCalledWith(
      expect.objectContaining({ leaseToken: 'lease_renew_token_1' })
    );
    expect(recordDispatchFailureFn).not.toHaveBeenCalled();
  });

  it('续期返回 renewed=false 时停止向量化与发布，不调用 replaceChunks 也不记录失败', async () => {
    const renewLeaseFn = vi.fn(async () => ({ renewed: false }));
    const embedTextsFn = vi.fn(async (values: string[]) => values.map(() => new Array(1024).fill(0.1)));
    const { deps, replaceChunksFn, recordDispatchFailureFn } = makeDepsBase({
      embedTextsFn: embedTextsFn as any,
      renewLeaseFn: renewLeaseFn as any,
      leaseMs: 100,
      leaseRenewIntervalMs: 20,
    });

    const result = await processRagIndexJob(jobData, deps);

    expect(result.success).toBe(false);
    expect(result.errorMessage).toContain('执行权已失效');
    expect(embedTextsFn).not.toHaveBeenCalled();
    expect(replaceChunksFn).not.toHaveBeenCalled();
    expect(recordDispatchFailureFn).not.toHaveBeenCalled();
  });

  it('向量化期间租约失效时，发布前主动检查拦截且不调用 replaceChunks、不覆盖失败状态', async () => {
    let renewCount = 0;
    const renewLeaseFn = vi.fn(async () => {
      renewCount += 1;
      // 第 1 次（解析后向量化前主动检查）保持有效，第 2 次（向量化后发布前主动检查）返回失权
      return { renewed: renewCount < 2 };
    });
    const { deps, replaceChunksFn, recordDispatchFailureFn } = makeDepsBase({
      renewLeaseFn: renewLeaseFn as any,
      leaseMs: 100,
      leaseRenewIntervalMs: 10_000,
    });

    const result = await processRagIndexJob(jobData, deps);

    expect(result.success).toBe(false);
    expect(result.errorMessage).toContain('执行权已失效');
    expect(replaceChunksFn).not.toHaveBeenCalled();
    expect(recordDispatchFailureFn).not.toHaveBeenCalled();
  });

  it('未注入 renewLeaseFn 且 mock db 缺少 documentDispatchIntent.updateMany 时跳过定时续期', async () => {
    const db = makeMockDb();
    delete (db as any).documentDispatchIntent;
    const { deps, replaceChunksFn } = makeDepsBase({
      prismaClient: db,
      leaseMs: 60,
      leaseRenewIntervalMs: 10,
    });

    const result = await processRagIndexJob(jobData, deps);

    expect(result.success).toBe(true);
    expect(replaceChunksFn).toHaveBeenCalledTimes(1);
  });

  it('任务成功结束后清理定时器，renewLeaseFn 不再被调用', async () => {
    const renewLeaseFn = vi.fn(async () => ({
      renewed: true,
      leaseExpiresAt: new Date(Date.now() + 100),
    }));
    const { deps } = makeDepsBase({
      renewLeaseFn: renewLeaseFn as any,
      leaseMs: 100,
      leaseRenewIntervalMs: 20,
    });

    const result = await processRagIndexJob(jobData, deps);
    expect(result.success).toBe(true);
    const countAfterDone = renewLeaseFn.mock.calls.length;
    await sleep(100);
    expect(renewLeaseFn.mock.calls.length).toBe(countAfterDone);
  });

  it('向量化抛错导致任务失败后清理定时器，renewLeaseFn 不再被调用', async () => {
    const renewLeaseFn = vi.fn(async () => ({
      renewed: true,
      leaseExpiresAt: new Date(Date.now() + 100),
    }));
    const { deps } = makeDepsBase({
      embedTextsFn: vi.fn(async () => {
        throw new Error('embedding 服务超时');
      }) as any,
      renewLeaseFn: renewLeaseFn as any,
      leaseMs: 100,
      leaseRenewIntervalMs: 20,
    });

    await expect(processRagIndexJob(jobData, deps)).rejects.toThrow('embedding 服务超时');
    const countAfterError = renewLeaseFn.mock.calls.length;
    await sleep(100);
    expect(renewLeaseFn.mock.calls.length).toBe(countAfterError);
  });

  it('提前返回分支（暂停切换保留意图）同样清理定时器', async () => {
    const renewLeaseFn = vi.fn(async () => ({
      renewed: true,
      leaseExpiresAt: new Date(Date.now() + 100),
    }));
    const db = makeMockDb({ version: 2, servingVersion: 1, status: 'ready' });
    const { deps, replaceChunksFn } = makeDepsBase({
      prismaClient: db,
      renewLeaseFn: renewLeaseFn as any,
      leaseMs: 100,
      leaseRenewIntervalMs: 20,
      env: { RAG_DUAL_VERSION_CUTOVER_MODE: 'paused' },
    });
    deps.claimDispatchFn = vi.fn(async () => ({
      ...makeClaim(),
    }));

    const result = await processRagIndexJob({ ...jobData, version: 2 }, deps);

    expect(result.success).toBe(false);
    expect(result.paused).toBe(true);
    expect(replaceChunksFn).not.toHaveBeenCalled();
    const countAfterPause = renewLeaseFn.mock.calls.length;
    await sleep(100);
    expect(renewLeaseFn.mock.calls.length).toBe(countAfterPause);
  });

  it('任务版本已过期提前返回时不启动续期定时器', async () => {
    const renewLeaseFn = vi.fn(async () => ({ renewed: true }));
    const { deps } = makeDepsBase({
      prismaClient: makeMockDb({ version: 3 }),
      renewLeaseFn: renewLeaseFn as any,
      leaseMs: 100,
      leaseRenewIntervalMs: 20,
    });

    const result = await processRagIndexJob(jobData, deps);
    expect(result.success).toBe(false);
    await sleep(60);
    expect(renewLeaseFn).not.toHaveBeenCalled();
  });

  it('续期持续抛异常导致本地租约过期后判定失权并放弃发布', async () => {
    const renewLeaseFn = vi.fn(async () => {
      throw new Error('数据库连接瞬断');
    });
    const { deps, replaceChunksFn, recordDispatchFailureFn } = makeDepsBase({
      embedTextsFn: vi.fn(async (values: string[]) => {
        await sleep(160);
        return values.map(() => new Array(1024).fill(0.1));
      }) as any,
      renewLeaseFn: renewLeaseFn as any,
      leaseMs: 80,
      leaseRenewIntervalMs: 15,
    });

    const result = await processRagIndexJob(jobData, deps);

    expect(result.success).toBe(false);
    expect(result.errorMessage).toContain('执行权已失效');
    expect(renewLeaseFn.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(replaceChunksFn).not.toHaveBeenCalled();
    expect(recordDispatchFailureFn).not.toHaveBeenCalled();
  });

  it('输出解析、向量化与总耗时日志', async () => {
    const infoSpy = vi.spyOn(logger, 'info');
    const { deps } = makeDepsBase();

    const result = await processRagIndexJob(jobData, deps);

    expect(result.success).toBe(true);
    const durationLog = infoSpy.mock.calls.find((call) => {
      const meta = call[1] as Record<string, unknown> | undefined;
      return (
        meta &&
        typeof meta.parseDurationMs === 'number' &&
        typeof meta.embedDurationMs === 'number' &&
        typeof meta.totalDurationMs === 'number'
      );
    });
    expect(durationLog).toBeDefined();
  });
});
