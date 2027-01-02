/**
 * 文档索引补投恢复扫描器单元测试 (dispatch-recovery.test.ts)
 */
import { describe, expect, it, vi } from 'vitest';
import { recoverPendingDocumentDispatches } from '../dispatch-recovery';

describe('recoverPendingDocumentDispatches 补投恢复扫描器', () => {
  it('扫描待补投、到期重试与过期租约记录，逐篇入队并确认后更新为 queued', async () => {
    const listFn = vi.fn(async () => [
      {
        id: 'intent_1',
        userId: 'u_1',
        knowledgeBaseId: 'kb_1',
        documentId: 'doc_1',
        documentVersion: 1,
        attemptCount: 0,
        deliveryStage: 'received',
        document: {
          id: 'doc_1',
          storageKey: 'docs/u_1/doc_1/v1/a.md',
          name: 'a.md',
          sourceType: 'file',
          sourceUrl: null,
          deletedAt: null,
        },
      },
      {
        id: 'intent_2',
        userId: 'u_1',
        knowledgeBaseId: 'kb_1',
        documentId: 'doc_2',
        documentVersion: 2,
        attemptCount: 1,
        deliveryStage: 'processing',
        document: {
          id: 'doc_2',
          storageKey: 'docs/u_1/doc_2/v2/b.pdf',
          name: 'b.pdf',
          sourceType: 'file',
          sourceUrl: null,
          deletedAt: null,
        },
      },
    ] as any);

    const queueAdd = vi.fn(async () => ({ id: 'job_ok' }));
    const markQueuedFn = vi.fn(async () => ({ updated: true, intent: null }));

    const result = await recoverPendingDocumentDispatches({
      listRecoverableFn: listFn,
      queueAddFn: queueAdd,
      markQueuedFn,
    });

    expect(result).toEqual({
      scanned: 2,
      requeued: 2,
      skipped: 0,
      failed: 0,
    });
    expect(queueAdd).toHaveBeenCalledTimes(2);
    expect(queueAdd).toHaveBeenNthCalledWith(
      1,
      'index-document',
      expect.objectContaining({
        documentId: 'doc_1',
        version: 1,
        storageKey: 'docs/u_1/doc_1/v1/a.md',
      }),
      expect.objectContaining({
        jobId: 'rag-index-doc_1-v1-a0',
      })
    );
    expect(queueAdd).toHaveBeenNthCalledWith(
      2,
      'index-document',
      expect.objectContaining({
        documentId: 'doc_2',
        version: 2,
        storageKey: 'docs/u_1/doc_2/v2/b.pdf',
      }),
      expect.objectContaining({
        jobId: 'rag-index-doc_2-v2-a1',
      })
    );
    expect(markQueuedFn).toHaveBeenCalledTimes(2);
  });

  it('单篇入队失败时不阻断后续篇目恢复，且失败项不误标 queued', async () => {
    const listFn = vi.fn(async () => [
      {
        id: 'intent_fail',
        userId: 'u_1',
        knowledgeBaseId: 'kb_1',
        documentId: 'doc_fail',
        documentVersion: 1,
        attemptCount: 0,
        deliveryStage: 'received',
        document: {
          id: 'doc_fail',
          storageKey: 'docs/u_1/doc_fail/v1/fail.md',
          name: 'fail.md',
          sourceType: 'file',
          sourceUrl: null,
          deletedAt: null,
        },
      },
      {
        id: 'intent_ok',
        userId: 'u_1',
        knowledgeBaseId: 'kb_1',
        documentId: 'doc_ok',
        documentVersion: 1,
        attemptCount: 0,
        deliveryStage: 'received',
        document: {
          id: 'doc_ok',
          storageKey: 'docs/u_1/doc_ok/v1/ok.md',
          name: 'ok.md',
          sourceType: 'file',
          sourceUrl: null,
          deletedAt: null,
        },
      },
    ] as any);

    const queueAdd = vi
      .fn()
      .mockRejectedValueOnce(new Error('Redis 暂时不可用'))
      .mockResolvedValueOnce({ id: 'job_2' });
    const markQueuedFn = vi.fn(async () => ({ updated: true, intent: null }));

    const result = await recoverPendingDocumentDispatches({
      listRecoverableFn: listFn,
      queueAddFn: queueAdd,
      markQueuedFn,
    });

    expect(result).toEqual({
      scanned: 2,
      requeued: 1,
      skipped: 0,
      failed: 1,
    });
    expect(markQueuedFn).toHaveBeenCalledTimes(1);
    expect(markQueuedFn).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: 'doc_ok', documentVersion: 1 })
    );
  });

  it('已发布项或已软删项自动跳过，不重复入队', async () => {
    const listFn = vi.fn(async () => [
      {
        id: 'intent_ready',
        userId: 'u_1',
        knowledgeBaseId: 'kb_1',
        documentId: 'doc_ready',
        documentVersion: 1,
        attemptCount: 1,
        deliveryStage: 'ready',
        document: {
          id: 'doc_ready',
          storageKey: 'docs/u_1/doc_ready/v1/ready.md',
          name: 'ready.md',
          sourceType: 'file',
          sourceUrl: null,
          deletedAt: null,
        },
      },
      {
        id: 'intent_del',
        userId: 'u_1',
        knowledgeBaseId: 'kb_1',
        documentId: 'doc_del',
        documentVersion: 1,
        attemptCount: 0,
        deliveryStage: 'received',
        document: {
          id: 'doc_del',
          storageKey: 'docs/u_1/doc_del/v1/del.md',
          name: 'del.md',
          sourceType: 'file',
          sourceUrl: null,
          deletedAt: new Date(),
        },
      },
    ] as any);

    const queueAdd = vi.fn();
    const markQueuedFn = vi.fn();

    const result = await recoverPendingDocumentDispatches({
      listRecoverableFn: listFn,
      queueAddFn: queueAdd,
      markQueuedFn,
    });

    expect(result).toEqual({
      scanned: 2,
      requeued: 0,
      skipped: 2,
      failed: 0,
    });
    expect(queueAdd).not.toHaveBeenCalled();
    expect(markQueuedFn).not.toHaveBeenCalled();
  });

  it('所属知识库已归档的投递意图应跳过补投，不入队也不改状态', async () => {
    const listFn = vi.fn(async () => [
      {
        id: 'intent_arch',
        userId: 'u_1',
        knowledgeBaseId: 'kb_arch',
        documentId: 'doc_arch',
        documentVersion: 1,
        attemptCount: 0,
        deliveryStage: 'received',
        isFatal: false,
        document: {
          id: 'doc_arch',
          storageKey: 'docs/u_1/doc_arch/v1/a.md',
          name: 'a.md',
          sourceType: 'file',
          sourceUrl: null,
          deletedAt: null,
          knowledgeBase: { status: 'archived' },
        },
      },
    ] as any);

    const queueAdd = vi.fn();
    const markQueuedFn = vi.fn();

    const result = await recoverPendingDocumentDispatches({
      listRecoverableFn: listFn,
      queueAddFn: queueAdd,
      markQueuedFn,
    });

    expect(result).toEqual({
      scanned: 1,
      requeued: 0,
      skipped: 1,
      failed: 0,
    });
    expect(queueAdd).not.toHaveBeenCalled();
    expect(markQueuedFn).not.toHaveBeenCalled();
  });

  it('处于 paused 或 rollback 模式时跳过补投并返回 paused: true，不丢弃既有投递意图', async () => {
    const listFn = vi.fn(async () => [
      {
        id: 'intent_p1',
        userId: 'u_1',
        knowledgeBaseId: 'kb_1',
        documentId: 'doc_p1',
        documentVersion: 2,
        attemptCount: 0,
        deliveryStage: 'received',
        isFatal: false,
        document: {
          id: 'doc_p1',
          storageKey: 'docs/u_1/doc_p1/v2/a.md',
          name: 'a.md',
          sourceType: 'file',
          sourceUrl: null,
          deletedAt: null,
        },
      },
    ] as any);
    const queueAdd = vi.fn();
    const markQueuedFn = vi.fn();

    for (const mode of ['paused', 'rollback'] as const) {
      const result = await recoverPendingDocumentDispatches({
        listRecoverableFn: listFn,
        queueAddFn: queueAdd,
        markQueuedFn,
        env: { RAG_DUAL_VERSION_CUTOVER_MODE: mode },
      });
      expect(result).toEqual({
        scanned: 0,
        requeued: 0,
        skipped: 0,
        failed: 0,
        paused: true,
      });
    }

    expect(listFn).not.toHaveBeenCalled();
    expect(queueAdd).not.toHaveBeenCalled();
    expect(markQueuedFn).not.toHaveBeenCalled();
  });
});

describe('工单 05 补投次数上限防御', () => {
  it('扫描列表若混入已达 maxAttempts 的记录，扫描器跳过入队并标记为耗尽', async () => {
    const listFn = vi.fn(async () => [
      {
        id: 'intent_over',
        userId: 'u_1',
        knowledgeBaseId: 'kb_1',
        documentId: 'doc_over',
        documentVersion: 1,
        attemptCount: 3,
        maxAttempts: 3,
        deliveryStage: 'processing',
        document: {
          id: 'doc_over',
          storageKey: 'docs/u_1/doc_over/v1/over.md',
          name: 'over.md',
          sourceType: 'file',
          sourceUrl: null,
          deletedAt: null,
        },
      },
    ] as any);
    const queueAdd = vi.fn(async () => ({ id: 'job' }));
    const markQueuedFn = vi.fn(async () => ({ updated: true, intent: null }));

    const result = await recoverPendingDocumentDispatches({
      listRecoverableFn: listFn,
      queueAddFn: queueAdd,
      markQueuedFn,
    });

    expect(result.requeued).toBe(0);
    expect(queueAdd).not.toHaveBeenCalled();
    expect(markQueuedFn).not.toHaveBeenCalled();
  });
});
