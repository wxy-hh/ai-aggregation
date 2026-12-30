/**
 * Worker 切换/回退门控与周期性维护调度测试 (cutover-gate.test.ts · 工单 14 / ADR-0108)
 */
import { describe, expect, it, vi } from 'vitest';
import type { RagIndexJobData } from '@repo/queue';
import { processRagIndexJob } from '../processor';

const makeJob = (version = 2): RagIndexJobData => ({
  documentId: 'doc_cutover_1',
  knowledgeBaseId: 'kb_cutover_1',
  userId: 'user_cutover_1',
  version,
  storageKey: `docs/user_cutover_1/doc_cutover_1/v${version}/note.md`,
  fileName: 'note.md',
});

const makeEmbedding = () => [new Array(1024).fill(0.01)];

describe('processRagIndexJob 切换/回退门控', () => {
  it('处于 paused 或 rollback 且文档已有 servingVersion 时，不覆盖原可用版本且保留退避待恢复意图', async () => {
    for (const mode of ['paused', 'rollback'] as const) {
      const intentUpdates: Array<{ where: unknown; data: Record<string, unknown> }> = [];
      const docUpdates: Array<{ where: unknown; data: Record<string, unknown> }> = [];
      const replaceChunks = vi.fn(async () => ({ chunkCount: 1 }));
      const recordDispatchFailureFn = vi.fn();

      const mockDb = {
        document: {
          findUnique: vi.fn(async () => ({
            id: 'doc_cutover_1',
            knowledgeBaseId: 'kb_cutover_1',
            userId: 'user_cutover_1',
            name: 'note.md',
            sourceType: 'file',
            storageKey: 'docs/user_cutover_1/doc_cutover_1/v2/note.md',
            status: 'ready',
            version: 2,
            servingVersion: 1,
            servingStorageKey: 'docs/user_cutover_1/doc_cutover_1/v1/note.md',
            servingChunkCount: 1,
            deletedAt: null,
            metadata: {},
            tags: ['保留标签'],
            knowledgeBase: { status: 'active' },
          })),
          update: vi.fn(async (args: { where: unknown; data: Record<string, unknown> }) => {
            docUpdates.push(args);
            return args.data;
          }),
        },
        documentDispatchIntent: {
          updateMany: vi.fn(async (args: { where: unknown; data: Record<string, unknown> }) => {
            intentUpdates.push(args);
            return { count: 1 };
          }),
        },
      } as any;

      const result = await processRagIndexJob(makeJob(2), {
        prismaClient: mockDb,
        storage: {
          download: vi.fn(async () => Buffer.from('# 新版内容\n\n这是第二版正文。', 'utf8')),
          upload: vi.fn(),
          delete: vi.fn(),
        } as any,
        embedTextsFn: vi.fn(async () => makeEmbedding()),
        replaceChunksFn: replaceChunks,
        claimDispatchFn: vi.fn(async () => ({
          status: 'claimed' as const,
          leaseToken: 'lease_cutover_1',
          leaseExpiresAt: new Date(Date.now() + 60_000),
          intent: {} as any,
        })),
        recordDispatchFailureFn,
        env: { RAG_DUAL_VERSION_CUTOVER_MODE: mode },
      });

      expect(result.success).toBe(false);
      expect(result.paused).toBe(true);
      expect(replaceChunks).not.toHaveBeenCalled();
      expect(recordDispatchFailureFn).not.toHaveBeenCalled();
      expect(docUpdates).toHaveLength(0);
      expect(intentUpdates).toHaveLength(1);
      expect(intentUpdates[0].data.deliveryStage).toBe('queued');
      expect(intentUpdates[0].data.leaseToken).toBeNull();
      expect(intentUpdates[0].data.leaseExpiresAt).toBeNull();
      expect(intentUpdates[0].data.nextRetryAt).toBeInstanceOf(Date);
    }
  });

  it('paused 模式下删除保护仍然生效，文档被删时绝不发布且回收对象', async () => {
    let readCount = 0;
    const replaceChunks = vi.fn();
    const mockDb = {
      document: {
        findUnique: vi.fn(async () => {
          readCount += 1;
          if (readCount >= 2) {
            return {
              id: 'doc_cutover_1',
              deletedAt: new Date(),
              knowledgeBaseId: 'kb_cutover_1',
              knowledgeBase: { status: 'active' },
            };
          }
          return {
            id: 'doc_cutover_1',
            knowledgeBaseId: 'kb_cutover_1',
            userId: 'user_cutover_1',
            name: 'note.md',
            sourceType: 'file',
            storageKey: 'docs/user_cutover_1/doc_cutover_1/v2/note.md',
            status: 'ready',
            version: 2,
            servingVersion: 1,
            deletedAt: null,
            metadata: {},
            knowledgeBase: { status: 'active' },
          };
        }),
        update: vi.fn(),
      },
    } as any;

    const result = await processRagIndexJob(makeJob(2), {
      prismaClient: mockDb,
      storage: {
        download: vi.fn(async () => Buffer.from('# 内容\n\n正文', 'utf8')),
        upload: vi.fn(),
        delete: vi.fn(),
      } as any,
      embedTextsFn: vi.fn(async () => makeEmbedding()),
      replaceChunksFn: replaceChunks,
      env: { RAG_DUAL_VERSION_CUTOVER_MODE: 'paused' },
    });

    expect(result.success).toBe(false);
    expect(result.errorMessage).toContain('已删除');
    expect(replaceChunks).not.toHaveBeenCalled();
  });

  it('paused 模式下迟到旧版本拦截仍然生效', async () => {
    const replaceChunks = vi.fn();
    const mockDb = {
      document: {
        findUnique: vi.fn(async () => ({
          id: 'doc_cutover_1',
          knowledgeBaseId: 'kb_cutover_1',
          userId: 'user_cutover_1',
          name: 'note.md',
          sourceType: 'file',
          storageKey: 'docs/user_cutover_1/doc_cutover_1/v3/note.md',
          status: 'ready',
          version: 3,
          servingVersion: 1,
          deletedAt: null,
          metadata: {},
          knowledgeBase: { status: 'active' },
        })),
        update: vi.fn(),
      },
    } as any;

    const result = await processRagIndexJob(makeJob(2), {
      prismaClient: mockDb,
      storage: {
        download: vi.fn(),
        upload: vi.fn(),
        delete: vi.fn(),
      } as any,
      embedTextsFn: vi.fn(),
      replaceChunksFn: replaceChunks,
      env: { RAG_DUAL_VERSION_CUTOVER_MODE: 'paused' },
    });

    expect(result.success).toBe(false);
    expect(result.errorMessage).toContain('已过期');
    expect(replaceChunks).not.toHaveBeenCalled();
  });

  it('runRagMaintenanceTick 在 paused/rollback 下跳过补投但始终执行对象安全回收', async () => {
    const { runRagMaintenanceTick } = await import('../dispatch-recovery');
    const recoverFn = vi.fn(async () => ({ scanned: 1, requeued: 1, skipped: 0, failed: 0 }));
    const drainFn = vi.fn(async () => ({
      scanned: 1,
      reclaimed: 1,
      skippedReferenced: 0,
      failed: 0,
      exhausted: 0,
    }));
    const storageFactory = vi.fn(() => ({ delete: vi.fn() }) as any);

    const pausedRes = await runRagMaintenanceTick({
      env: { RAG_DUAL_VERSION_CUTOVER_MODE: 'paused' },
      recoverFn,
      drainReclaimFn: drainFn,
      createStorageFn: storageFactory,
    });
    expect(pausedRes.recoverySkipped).toBe(true);
    expect(recoverFn).not.toHaveBeenCalled();
    expect(drainFn).toHaveBeenCalledTimes(1);

    const enabledRes = await runRagMaintenanceTick({
      env: { RAG_DUAL_VERSION_CUTOVER_MODE: 'enabled' },
      recoverFn,
      drainReclaimFn: drainFn,
      createStorageFn: storageFactory,
    });
    expect(enabledRes.recoverySkipped).toBe(false);
    expect(recoverFn).toHaveBeenCalledTimes(1);
    expect(drainFn).toHaveBeenCalledTimes(2);
  });
});
