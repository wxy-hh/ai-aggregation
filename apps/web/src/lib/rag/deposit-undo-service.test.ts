/**
 * 入库原子撤销编排服务单元测试（工单 26 / ADR-0107）
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  undoIntent: vi.fn(),
  drainReclaim: vi.fn(),
}));

vi.mock('@repo/db', () => ({
  undoKnowledgeDepositIntent: mocks.undoIntent,
}));

vi.mock('@/lib/rag/storage-reclaim', () => ({
  drainPendingReclaimTasksSafe: mocks.drainReclaim,
}));

import {
  DepositUndoInProgressError,
  DepositUndoModifiedError,
  DepositUndoNotFoundError,
  DepositUndoNotSavedError,
  buildDepositManageUrl,
  undoKnowledgeDeposit,
} from './deposit-undo-service';

describe('deposit-undo-service 单元测试（工单 26）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.drainReclaim.mockResolvedValue({
      scanned: 1,
      reclaimedObjects: 1,
      skippedReferenced: 0,
      residualObjects: 0,
      exhausted: 0,
    });
  });

  it('规范生成文档与 FAQ 的知识库深链（含可选 conversationId）', () => {
    expect(
      buildDepositManageUrl({
        assetKind: 'artifact',
        knowledgeBaseId: 'kb_1',
        targetDocumentId: 'doc_1',
        targetFaqId: null,
      })
    ).toBe('/knowledge?kbId=kb_1&docId=doc_1&fromChat=1');

    expect(
      buildDepositManageUrl({
        assetKind: 'artifact',
        knowledgeBaseId: 'kb_1',
        targetDocumentId: 'doc_1',
        targetFaqId: null,
        conversationId: 'conv_9',
      })
    ).toBe('/knowledge?kbId=kb_1&docId=doc_1&fromChat=1&conversationId=conv_9');

    expect(
      buildDepositManageUrl({
        assetKind: 'faq',
        knowledgeBaseId: 'kb_1',
        targetDocumentId: null,
        targetFaqId: 'faq_2',
        conversationId: 'conv_9',
      })
    ).toBe('/knowledge?kbId=kb_1&tab=faqs&faqId=faq_2&fromChat=1&conversationId=conv_9');
  });

  it('文档撤销成功后安全触发持久化回收队列并返回规范结果', async () => {
    const revokedAt = new Date('2026-12-29T08:00:00.000Z');
    mocks.undoIntent.mockResolvedValueOnce({
      status: 'revoked',
      intent: {
        id: 'intent_1',
        knowledgeBaseId: 'kb_1',
        assetKind: 'artifact',
        targetFaqId: null,
        targetDocumentId: 'doc_1',
        revokedAt,
      },
      reclaimTaskIds: ['rt_1', 'rt_2'],
      reclaimTaskCount: 2,
    });

    const result = await undoKnowledgeDeposit({
      userId: 'user_1',
      knowledgeBaseId: 'kb_1',
      intentId: 'intent_1',
    });

    expect(mocks.drainReclaim).toHaveBeenCalledWith({
      userId: 'user_1',
      taskIds: ['rt_1', 'rt_2'],
      logTag: 'deposit-undo-service',
    });
    expect(result).toEqual({
      message: '已撤销本次入库，该文档已退出检索',
      data: {
        outcome: 'revoked',
        alreadyRevoked: false,
        assetKind: 'artifact',
        intentId: 'intent_1',
        knowledgeBaseId: 'kb_1',
        targetFaqId: null,
        targetDocumentId: 'doc_1',
        revokedAt: revokedAt.toISOString(),
      },
    });
  });

  it('FAQ 撤销幂等重复调用与目标已删除均返回 200 结果且不触发存储回收', async () => {
    const revokedAt = new Date('2026-12-29T08:01:00.000Z');
    mocks.undoIntent.mockResolvedValueOnce({
      status: 'already_revoked',
      intent: {
        id: 'intent_faq',
        knowledgeBaseId: 'kb_1',
        assetKind: 'faq',
        targetFaqId: 'faq_1',
        targetDocumentId: null,
        revokedAt,
      },
      reclaimTaskIds: [],
      reclaimTaskCount: 0,
    });

    const res1 = await undoKnowledgeDeposit({
      userId: 'user_1',
      knowledgeBaseId: 'kb_1',
      intentId: 'intent_faq',
    });
    expect(res1.data.outcome).toBe('already_revoked');
    expect(res1.data.alreadyRevoked).toBe(true);
    expect(mocks.drainReclaim).not.toHaveBeenCalled();

    mocks.undoIntent.mockResolvedValueOnce({
      status: 'already_deleted',
      intent: {
        id: 'intent_faq_del',
        knowledgeBaseId: 'kb_1',
        assetKind: 'faq',
        targetFaqId: 'faq_2',
        targetDocumentId: null,
        revokedAt,
      },
      reclaimTaskIds: [],
      reclaimTaskCount: 0,
    });
    const res2 = await undoKnowledgeDeposit({
      userId: 'user_1',
      knowledgeBaseId: 'kb_1',
      intentId: 'intent_faq_del',
    });
    expect(res2.data.outcome).toBe('already_deleted');
    expect(res2.data.alreadyRevoked).toBe(false);
  });

  it('资产已人工修改或换版时抛出 DepositUndoModifiedError 并附带 manageUrl', async () => {
    mocks.undoIntent.mockResolvedValueOnce({
      status: 'modified',
      assetKind: 'faq',
      knowledgeBaseId: 'kb_1',
      targetFaqId: 'faq_9',
      targetDocumentId: null,
      initialVersion: 1,
      currentVersion: null,
      initialEditRevision: 1,
      currentEditRevision: 3,
      reason: '该标准问答已人工修改，请前往知识库查看并处理',
    });

    await expect(
      undoKnowledgeDeposit({
        userId: 'user_1',
        knowledgeBaseId: 'kb_1',
        intentId: 'intent_9',
        conversationId: 'conv_7',
      })
    ).rejects.toMatchObject({
      name: DepositUndoModifiedError.name,
      code: 'DEPOSIT_ASSET_MODIFIED',
      details: {
        assetKind: 'faq',
        knowledgeBaseId: 'kb_1',
        targetFaqId: 'faq_9',
        targetDocumentId: null,
        initialVersion: 1,
        currentVersion: null,
        initialEditRevision: 1,
        currentEditRevision: 3,
        manageUrl: '/knowledge?kbId=kb_1&tab=faqs&faqId=faq_9&fromChat=1&conversationId=conv_7',
      },
    });
  });

  it('not_found / in_progress / not_saved 映射对应业务错误类', async () => {
    mocks.undoIntent.mockResolvedValueOnce({ status: 'not_found' });
    await expect(
      undoKnowledgeDeposit({ userId: 'u', knowledgeBaseId: 'kb', intentId: 'i1' })
    ).rejects.toBeInstanceOf(DepositUndoNotFoundError);

    mocks.undoIntent.mockResolvedValueOnce({ status: 'in_progress', intent: {} });
    await expect(
      undoKnowledgeDeposit({ userId: 'u', knowledgeBaseId: 'kb', intentId: 'i2' })
    ).rejects.toBeInstanceOf(DepositUndoInProgressError);

    mocks.undoIntent.mockResolvedValueOnce({ status: 'not_saved', intent: {} });
    await expect(
      undoKnowledgeDeposit({ userId: 'u', knowledgeBaseId: 'kb', intentId: 'i3' })
    ).rejects.toBeInstanceOf(DepositUndoNotSavedError);
  });

  it('撤销成功但无待回收对象任务时不调用 drainPendingReclaimTasksSafe', async () => {
    const revokedAt = new Date('2026-12-29T08:05:00.000Z');
    mocks.undoIntent.mockResolvedValueOnce({
      status: 'revoked',
      intent: {
        id: 'intent_no_reclaim',
        knowledgeBaseId: 'kb_1',
        assetKind: 'faq',
        targetFaqId: 'faq_1',
        targetDocumentId: null,
        revokedAt,
      },
      reclaimTaskIds: [],
      reclaimTaskCount: 0,
    });

    const result = await undoKnowledgeDeposit({
      userId: 'user_1',
      knowledgeBaseId: 'kb_1',
      intentId: 'intent_no_reclaim',
    });

    expect(result.data.outcome).toBe('revoked');
    expect(result.message).toBe('已撤销本次入库，该问答对已退出检索');
    expect(mocks.drainReclaim).not.toHaveBeenCalled();
  });
});
