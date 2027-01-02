/**
 * 工单 05：Worker 重投次数上限收尾集成测试
 *
 * 验证 processRagIndexJob 在以下场景的行为：
 * 1. 发布阶段抛 DispatchLeaseLostError 后在事务外调用 markExhaustedDispatchIntentIfNeeded，
 *    不调用 recordDispatchFailure 覆盖新执行者状态，且收尾异常不掩盖原返回；
 * 2. 主动续期失权检查点放弃时同样尝试耗尽收尾；
 * 3. 领取返回 exhausted_failed 时直接返回 success=false 与中文原因，不下载、不解析、不向量化（交上层正常结束不重投）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DispatchLeaseLostError } from '@repo/db';
import type { RagIndexJobData } from '@repo/queue';
import { processRagIndexJob } from '../processor';

const jobData: RagIndexJobData = {
  documentId: 'doc_cap_1',
  knowledgeBaseId: 'kb_cap_1',
  userId: 'user_cap_1',
  version: 1,
  storageKey: 'docs/user_cap_1/doc_cap_1/v1/cap.md',
  fileName: 'cap.md',
};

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

const makeMockDb = () =>
  ({
    document: {
      findUnique: vi.fn(async () => makeDoc()),
      update: vi.fn(async () => makeDoc()),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    documentVersion: {
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    documentDispatchIntent: {
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
  }) as any;

const makeClaim = () => ({
  status: 'claimed' as const,
  leaseToken: 'lease_cap_token_1',
  leaseExpiresAt: new Date(Date.now() + 60_000),
  intent: { id: 'intent_cap_1', deliveryStage: 'processing', attemptCount: 3, maxAttempts: 3 } as any,
});

const makeDepsBase = (overrides: Record<string, unknown> = {}) => {
  const replaceChunksFn = vi.fn(async (params: any) => ({ chunkCount: params.chunks.length }));
  const recordDispatchFailureFn = vi.fn(async () => ({
    updated: true,
    exhausted: false,
    intent: null,
  }));
  const markExhaustedIfNeededFn = vi.fn(async () => ({
    markedFailed: true,
    intent: { deliveryStage: 'failed', lastError: '索引任务多次执行超时' } as any,
  }));
  const storageDownload = vi.fn(async () => Buffer.from('# 次数上限测试正文\n用于验证上限收尾。', 'utf8'));
  const embedTextsFn = vi.fn(async (values: string[]) => values.map(() => new Array(1024).fill(0.1)));
  const deps = {
    prismaClient: makeMockDb(),
    storage: {
      download: storageDownload,
      upload: vi.fn(async () => undefined),
      delete: vi.fn(async () => undefined),
      getUrl: vi.fn(async () => 'https://example.test/url'),
    } as any,
    embedTextsFn: embedTextsFn as any,
    replaceChunksFn: replaceChunksFn as any,
    recordDispatchFailureFn: recordDispatchFailureFn as any,
    claimDispatchFn: vi.fn(async () => makeClaim()),
    markExhaustedIfNeededFn: markExhaustedIfNeededFn as any,
    ...overrides,
  };
  return {
    deps,
    replaceChunksFn,
    recordDispatchFailureFn,
    markExhaustedIfNeededFn,
    storageDownload,
    embedTextsFn,
  };
};

describe('RAG 索引重投次数上限收尾 (工单 05)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('replaceChunks 抛 DispatchLeaseLostError 时在事务外调用耗尽收尾且不调用 recordDispatchFailure', async () => {
    const { deps, recordDispatchFailureFn, markExhaustedIfNeededFn } = makeDepsBase({
      replaceChunksFn: vi.fn(async () => {
        throw new DispatchLeaseLostError(jobData.documentId, jobData.version, '租约已过期拒绝发布');
      }),
    });

    const result = await processRagIndexJob(jobData, deps);

    expect(result.success).toBe(false);
    expect(markExhaustedIfNeededFn).toHaveBeenCalledTimes(1);
    expect(markExhaustedIfNeededFn).toHaveBeenCalledWith(
      expect.objectContaining({
        documentId: jobData.documentId,
        documentVersion: jobData.version,
      }),
      expect.anything()
    );
    expect(recordDispatchFailureFn).not.toHaveBeenCalled();
  });

  it('DispatchLeaseLostError 收尾函数抛异常时仅记录告警兜底，不掩盖放弃发布返回', async () => {
    const { deps } = makeDepsBase({
      replaceChunksFn: vi.fn(async () => {
        throw new DispatchLeaseLostError(jobData.documentId, jobData.version);
      }),
      markExhaustedIfNeededFn: vi.fn(async () => {
        throw new Error('数据库连接失败');
      }),
    });

    const result = await processRagIndexJob(jobData, deps);

    expect(result.success).toBe(false);
    expect(result.errorMessage).toBeTruthy();
  });

  it('主动检查点检测到失权放弃时调用耗尽收尾且不调用 recordDispatchFailure', async () => {
    const { deps, replaceChunksFn, recordDispatchFailureFn, markExhaustedIfNeededFn } =
      makeDepsBase({
        renewLeaseFn: vi.fn(async () => ({ renewed: false })),
        leaseMs: 100,
        leaseRenewIntervalMs: 10_000,
      });

    const result = await processRagIndexJob(jobData, deps);

    expect(result.success).toBe(false);
    expect(result.errorMessage).toContain('执行权已失效');
    expect(replaceChunksFn).not.toHaveBeenCalled();
    expect(recordDispatchFailureFn).not.toHaveBeenCalled();
    expect(markExhaustedIfNeededFn).toHaveBeenCalledWith(
      expect.objectContaining({
        documentId: jobData.documentId,
        documentVersion: jobData.version,
      }),
      expect.anything()
    );
  });

  it('claim 返回 exhausted_failed 时返回 success=false 与中文原因，不下载、不向量化、不写切片', async () => {
    const chineseReason = '索引任务多次执行超时或未完成，已达到最大重试次数，请重新上传文档';
    const { deps, storageDownload, embedTextsFn, replaceChunksFn, recordDispatchFailureFn } =
      makeDepsBase({
        claimDispatchFn: vi.fn(async () => ({
          status: 'exhausted_failed' as const,
          intent: { id: 'intent_cap_1', deliveryStage: 'failed', lastError: chineseReason } as any,
        })),
      });

    const result = await processRagIndexJob(jobData, deps);

    expect(result.success).toBe(false);
    expect(result.errorMessage).toBe(chineseReason);
    expect(storageDownload).not.toHaveBeenCalled();
    expect(embedTextsFn).not.toHaveBeenCalled();
    expect(replaceChunksFn).not.toHaveBeenCalled();
    expect(recordDispatchFailureFn).not.toHaveBeenCalled();
  });
});
