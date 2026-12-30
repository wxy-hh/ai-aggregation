/**
 * POST /api/knowledge-bases/[id]/faqs 确认入库与防重契约测试（工单 23 / ADR-0107）
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  currentUser: { id: 'user_1', username: 'testuser' },
  kbFindUnique: vi.fn(),
  insertFaq: vi.fn(),
  depositFaq: vi.fn(),
}));

vi.mock('@/lib/auth/get-current-user', () => ({
  getCurrentUser: vi.fn(async () => {
    if (!mocks.currentUser) {
      const { AuthError } = await import('@/lib/auth/errors');
      throw new AuthError('未授权访问', 'UNAUTHORIZED');
    }
    return mocks.currentUser;
  }),
}));

vi.mock('@repo/db', () => ({
  prisma: {
    knowledgeBase: {
      findUnique: mocks.kbFindUnique,
    },
  },
  insertFaqWithQuestions: mocks.insertFaq,
  getFaqsByKnowledgeBase: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/lib/rag/faq-service', () => ({
  segmentFaqText: vi.fn((t: string) => t),
}));

vi.mock('@repo/text', () => ({
  embedText: vi.fn().mockResolvedValue(new Array(1024).fill(0)),
}));

vi.mock('@/lib/rag/faq-deposit-service', () => {
  class FaqDepositTargetNotFoundError extends Error {}
  class FaqDepositTargetUnavailableError extends Error {}
  class FaqDepositCompletenessRequiredError extends Error {}
  class FaqDepositConflictError extends Error {}
  class FaqDepositAlreadyExistsError extends Error {
    constructor(
      message: string,
      public readonly existingItems: unknown[] = []
    ) {
      super(message);
    }
  }
  return {
    depositFaqToKnowledgeBase: mocks.depositFaq,
    FaqDepositTargetNotFoundError,
    FaqDepositTargetUnavailableError,
    FaqDepositCompletenessRequiredError,
    FaqDepositConflictError,
    FaqDepositAlreadyExistsError,
  };
});

import {
  FaqDepositAlreadyExistsError,
  FaqDepositCompletenessRequiredError,
  FaqDepositConflictError,
} from '@/lib/rag/faq-deposit-service';
import { POST } from './route';

describe('POST /api/knowledge-bases/[id]/faqs 确认入库契约（工单 23）', () => {
  const ctx = { params: Promise.resolve({ id: 'kb_1' }) };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUser = { id: 'user_1', username: 'testuser' };
    mocks.kbFindUnique.mockResolvedValue({
      id: 'kb_1',
      userId: 'user_1',
      status: 'active',
    });
  });

  it('首次确认入库返回 201 并携带 pending_verification 与「已保存，等待验证」', async () => {
    mocks.depositFaq.mockResolvedValueOnce({
      outcome: 'saved',
      deduplicated: false,
      faq: { id: 'faq_1', question: 'Q', answer: 'A', editRevision: 1 },
      depositIntent: {
        id: 'kdi_1',
        operationKey: 'op_1',
        status: 'saved',
        verificationStatus: 'pending_verification',
        verificationLabel: '已保存，等待验证',
        deduplicated: false,
        initialEditRevision: 1,
        targetFaqId: 'faq_1',
        knowledgeBaseId: 'kb_1',
      },
    });

    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/faqs', {
      method: 'POST',
      body: JSON.stringify({
        question: 'Q',
        answer: 'A',
        operationKey: 'op_1',
        sourceMessageId: 'msg_1',
      }),
    });
    const res = await POST(req, ctx);
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.faq.id).toBe('faq_1');
    expect(json.data.depositIntent.verificationStatus).toBe('pending_verification');
    expect(json.data.depositIntent.verificationLabel).toBe('已保存，等待验证');
    expect(mocks.insertFaq).not.toHaveBeenCalled();
  });

  it('幂等重放已保存返回 200，并发处理中返回 202，已撤销返回 200', async () => {
    mocks.depositFaq.mockResolvedValueOnce({
      outcome: 'saved',
      deduplicated: true,
      faq: { id: 'faq_1', question: 'Q', answer: 'A', editRevision: 1 },
      depositIntent: {
        id: 'kdi_1',
        operationKey: 'op_1',
        status: 'saved',
        verificationStatus: 'pending_verification',
        verificationLabel: '已保存，等待验证',
        deduplicated: true,
        initialEditRevision: 1,
        targetFaqId: 'faq_1',
        knowledgeBaseId: 'kb_1',
      },
    });
    const r200 = await POST(
      new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/faqs', {
        method: 'POST',
        body: JSON.stringify({ question: 'Q', answer: 'A', operationKey: 'op_1' }),
      }),
      ctx
    );
    expect(r200.status).toBe(200);
    expect((await r200.json()).data.depositIntent.deduplicated).toBe(true);

    mocks.depositFaq.mockResolvedValueOnce({
      outcome: 'processing',
      depositIntent: {
        id: 'kdi_2',
        operationKey: 'op_2',
        status: 'processing',
        verificationStatus: 'pending_verification',
        verificationLabel: '正在保存处理中',
        inProgress: true,
      },
    });
    const r202 = await POST(
      new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/faqs', {
        method: 'POST',
        body: JSON.stringify({ question: 'Q', answer: 'A', operationKey: 'op_2' }),
      }),
      ctx
    );
    expect(r202.status).toBe(202);
    expect((await r202.json()).data.depositIntent.inProgress).toBe(true);

    mocks.depositFaq.mockResolvedValueOnce({
      outcome: 'revoked',
      depositIntent: {
        id: 'kdi_3',
        operationKey: 'op_3',
        status: 'revoked',
        revoked: true,
        verificationStatus: 'pending_verification',
        verificationLabel: '该入库记录已撤销',
      },
    });
    const rRevoked = await POST(
      new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/faqs', {
        method: 'POST',
        body: JSON.stringify({ question: 'Q', answer: 'A', operationKey: 'op_3' }),
      }),
      ctx
    );
    expect(rRevoked.status).toBe(200);
    const revokedJson = await rRevoked.json();
    expect(revokedJson.data.depositIntent.status).toBe('revoked');
    expect(revokedJson.data.depositIntent.revoked).toBe(true);
  });

  it('同来源已存返回 409 ALREADY_DEPOSITED，内容冲突返回 409 DEPOSIT_CONTENT_CONFLICT，缺确认返回 400 COMPLETENESS_CONFIRMATION_REQUIRED', async () => {
    mocks.depositFaq.mockRejectedValueOnce(
      new FaqDepositAlreadyExistsError('该来源已保存到目标知识库', [
        {
          intentId: 'kdi_old',
          operationKey: 'op_faq_old',
          assetKind: 'faq',
          knowledgeBaseId: 'kb_1',
          targetFaqId: 'faq_old',
          targetDocumentId: null,
          title: '已有问答',
          initialVersion: 1,
          initialEditRevision: 1,
          verificationStatus: 'pending_verification',
          sourceMessageId: 'msg_1',
          sourceArtifactId: null,
          sourceArtifactVersion: null,
          createdAt: new Date(),
        },
      ])
    );
    const rDup = await POST(
      new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/faqs', {
        method: 'POST',
        body: JSON.stringify({ question: 'Q', answer: 'A', operationKey: 'op_dup', sourceMessageId: 'msg_1' }),
      }),
      ctx
    );
    expect(rDup.status).toBe(409);
    const dupJson = await rDup.json();
    expect(dupJson.code).toBe('ALREADY_DEPOSITED');
    expect(dupJson.details.existingItems).toHaveLength(1);

    mocks.depositFaq.mockRejectedValueOnce(new FaqDepositConflictError('内容发生冲突'));
    const rConflict = await POST(
      new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/faqs', {
        method: 'POST',
        body: JSON.stringify({ question: 'Q', answer: 'A2', operationKey: 'op_1' }),
      }),
      ctx
    );
    expect(rConflict.status).toBe(409);
    expect((await rConflict.json()).code).toBe('DEPOSIT_CONTENT_CONFLICT');

    mocks.depositFaq.mockRejectedValueOnce(
      new FaqDepositCompletenessRequiredError('请先确认中断回答内容完整')
    );
    const rIncomplete = await POST(
      new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/faqs', {
        method: 'POST',
        body: JSON.stringify({
          question: 'Q',
          answer: 'A',
          operationKey: 'op_inc',
          sourceDeliveryState: 'incomplete',
        }),
      }),
      ctx
    );
    expect(rIncomplete.status).toBe(400);
    expect((await rIncomplete.json()).code).toBe('COMPLETENESS_CONFIRMATION_REQUIRED');
  });

  it('不带确认入库字段的手动创建请求保留既有兼容路径', async () => {
    mocks.insertFaq.mockResolvedValueOnce({ id: 'faq_manual', question: 'Q', answer: 'A' });
    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/faqs', {
      method: 'POST',
      body: JSON.stringify({ question: 'Q', answer: 'A' }),
    });
    const res = await POST(req, ctx);
    expect(res.status).toBe(201);
    expect(mocks.insertFaq).toHaveBeenCalledTimes(1);
    expect(mocks.depositFaq).not.toHaveBeenCalled();
  });

  it('仅传 saveMode 也触发确认入库路径，且冲突响应 success 严格为 false', async () => {
    mocks.depositFaq.mockRejectedValueOnce(new FaqDepositConflictError('冲突'));
    const res = await POST(
      new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/faqs', {
        method: 'POST',
        body: JSON.stringify({ question: 'Q', answer: 'A', saveMode: 'save_as_new' }),
      }),
      ctx
    );
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(mocks.depositFaq).toHaveBeenCalledTimes(1);
    expect(mocks.insertFaq).not.toHaveBeenCalled();

    // 非对象请求体（null）不应误入确认入库路径，直接返回 400
    mocks.depositFaq.mockClear();
    const nullRes = await POST(
      new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/faqs', {
        method: 'POST',
        body: 'null',
      }),
      ctx
    );
    expect(nullRes.status).toBe(400);
    expect(mocks.depositFaq).not.toHaveBeenCalled();

    // 仅传 operationKey（无 saveMode 等其他字段）也必须走确认入库路径
    mocks.depositFaq.mockResolvedValueOnce({
      outcome: 'saved',
      deduplicated: false,
      faq: { id: 'faq_op_only', question: 'Q', answer: 'A', editRevision: 1 },
      depositIntent: {
        id: 'kdi_op_only',
        operationKey: 'op_only_key',
        status: 'saved',
        verificationStatus: 'pending_verification',
        verificationLabel: '已保存，等待验证',
        deduplicated: false,
        initialEditRevision: 1,
        targetFaqId: 'faq_op_only',
        knowledgeBaseId: 'kb_1',
      },
    });
    const opOnlyRes = await POST(
      new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/faqs', {
        method: 'POST',
        body: JSON.stringify({ question: 'Q', answer: 'A', operationKey: 'op_only_key' }),
      }),
      ctx
    );
    expect(opOnlyRes.status).toBe(201);
    expect(mocks.depositFaq).toHaveBeenCalledTimes(1);
    expect(mocks.insertFaq).not.toHaveBeenCalled();
  });
});
