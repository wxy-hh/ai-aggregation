/**
 * POST /api/knowledge-bases/[id]/deposits/[intentId]/undo 路由单元测试（工单 26）
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  currentUser: { id: 'user_1', username: 'owner' } as { id: string; username: string } | null,
  undoKnowledgeDeposit: vi.fn(),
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

vi.mock('@/lib/rag/deposit-undo-service', async () => {
  const actual = await vi.importActual<typeof import('@/lib/rag/deposit-undo-service')>(
    '@/lib/rag/deposit-undo-service'
  );
  return {
    ...actual,
    undoKnowledgeDeposit: mocks.undoKnowledgeDeposit,
  };
});

import { POST } from './route';
import {
  DepositUndoInProgressError,
  DepositUndoModifiedError,
  DepositUndoNotFoundError,
  DepositUndoNotSavedError,
} from '@/lib/rag/deposit-undo-service';

describe('POST /api/knowledge-bases/[id]/deposits/[intentId]/undo', () => {
  const routeContext = {
    params: Promise.resolve({ id: 'kb_1', intentId: 'intent_1' }),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUser = { id: 'user_1', username: 'owner' };
  });

  it('未登录返回 401', async () => {
    mocks.currentUser = null;
    const req = new NextRequest(
      'http://localhost:3030/api/knowledge-bases/kb_1/deposits/intent_1/undo',
      { method: 'POST' }
    );
    const res = await POST(req, routeContext);
    expect(res.status).toBe(401);
  });

  it('撤销成功返回 200 及共享契约数据结构', async () => {
    mocks.undoKnowledgeDeposit.mockResolvedValueOnce({
      message: '已撤销本次入库，该问答对已退出检索',
      data: {
        outcome: 'revoked',
        alreadyRevoked: false,
        assetKind: 'faq',
        intentId: 'intent_1',
        knowledgeBaseId: 'kb_1',
        targetFaqId: 'faq_1',
        targetDocumentId: null,
        revokedAt: '2026-12-29T08:00:00.000Z',
      },
    });

    const req = new NextRequest(
      'http://localhost:3030/api/knowledge-bases/kb_1/deposits/intent_1/undo',
      {
        method: 'POST',
        body: JSON.stringify({ conversationId: 'conv_12' }),
      }
    );
    const res = await POST(req, routeContext);

    expect(res.status).toBe(200);
    expect(mocks.undoKnowledgeDeposit).toHaveBeenCalledWith({
      userId: 'user_1',
      knowledgeBaseId: 'kb_1',
      intentId: 'intent_1',
      conversationId: 'conv_12',
    });
    const body = await res.json();
    expect(body).toEqual({
      success: true,
      message: '已撤销本次入库，该问答对已退出检索',
      data: {
        outcome: 'revoked',
        alreadyRevoked: false,
        assetKind: 'faq',
        intentId: 'intent_1',
        knowledgeBaseId: 'kb_1',
        targetFaqId: 'faq_1',
        targetDocumentId: null,
        revokedAt: '2026-12-29T08:00:00.000Z',
      },
    });
  });

  it('编辑或换版受阻返回 409 且包含 code + errorCode + details', async () => {
    const details = {
      assetKind: 'artifact' as const,
      knowledgeBaseId: 'kb_1',
      targetFaqId: null,
      targetDocumentId: 'doc_1',
      initialVersion: 1,
      currentVersion: 2,
      initialEditRevision: 1,
      currentEditRevision: 1,
      manageUrl: '/knowledge?kbId=kb_1&docId=doc_1&fromChat=1',
    };
    mocks.undoKnowledgeDeposit.mockRejectedValueOnce(
      new DepositUndoModifiedError('该文档已产生新版本或换版，请前往知识库查看并处理', details)
    );

    const req = new NextRequest(
      'http://localhost:3030/api/knowledge-bases/kb_1/deposits/intent_1/undo',
      { method: 'POST' }
    );
    const res = await POST(req, routeContext);

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body).toEqual({
      success: false,
      error: '该文档已产生新版本或换版，请前往知识库查看并处理',
      code: 'DEPOSIT_ASSET_MODIFIED',
      errorCode: 'DEPOSIT_ASSET_MODIFIED',
      details,
    });
  });

  it('处理中与未保存返回 409 对应错误码', async () => {
    mocks.undoKnowledgeDeposit.mockRejectedValueOnce(
      new DepositUndoInProgressError('该入库操作仍在处理中，请稍后再试')
    );
    const r1 = await POST(
      new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/deposits/intent_1/undo', {
        method: 'POST',
      }),
      routeContext
    );
    expect(r1.status).toBe(409);
    expect(await r1.json()).toMatchObject({
      success: false,
      code: 'DEPOSIT_IN_PROGRESS',
      errorCode: 'DEPOSIT_IN_PROGRESS',
    });

    mocks.undoKnowledgeDeposit.mockRejectedValueOnce(
      new DepositUndoNotSavedError('该入库记录尚未完成保存，无法撤销')
    );
    const r2 = await POST(
      new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/deposits/intent_1/undo', {
        method: 'POST',
      }),
      routeContext
    );
    expect(r2.status).toBe(409);
    expect(await r2.json()).toMatchObject({
      success: false,
      code: 'DEPOSIT_NOT_SAVED',
      errorCode: 'DEPOSIT_NOT_SAVED',
    });
  });

  it('不存在或跨用户越权返回 404', async () => {
    mocks.undoKnowledgeDeposit.mockRejectedValueOnce(
      new DepositUndoNotFoundError('未找到可撤销的入库记录')
    );
    const res = await POST(
      new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/deposits/intent_x/undo', {
        method: 'POST',
      }),
      { params: Promise.resolve({ id: 'kb_1', intentId: 'intent_x' }) }
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toContain('未找到可撤销的入库记录');
  });

  it('query 传 conversationId 且 body 为空白字符串时回退使用 query 参数', async () => {
    mocks.undoKnowledgeDeposit.mockResolvedValueOnce({
      message: '已撤销',
      data: {
        outcome: 'revoked',
        alreadyRevoked: false,
        assetKind: 'faq',
        intentId: 'intent_1',
        knowledgeBaseId: 'kb_1',
        targetFaqId: 'faq_1',
        targetDocumentId: null,
        revokedAt: '2026-12-29T08:00:00.000Z',
      },
    });
    const req = new NextRequest(
      'http://localhost:3030/api/knowledge-bases/kb_1/deposits/intent_1/undo?conversationId=conv_from_query',
      {
        method: 'POST',
        body: JSON.stringify({ conversationId: '   ' }),
      }
    );
    const res = await POST(req, routeContext);
    expect(res.status).toBe(200);
    expect(mocks.undoKnowledgeDeposit).toHaveBeenCalledWith({
      userId: 'user_1',
      knowledgeBaseId: 'kb_1',
      intentId: 'intent_1',
      conversationId: 'conv_from_query',
    });
  });
});
