import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mockGetCurrentUser = vi.fn();
const mockVerifyDeposit = vi.fn();

vi.mock('@/lib/auth/get-current-user', () => ({
  getCurrentUser: (...args: unknown[]) => mockGetCurrentUser(...args),
}));

vi.mock('@/lib/chat/deposit-verification-service', async () => {
  const actual = await vi.importActual<typeof import('@/lib/chat/deposit-verification-service')>(
    '@/lib/chat/deposit-verification-service'
  );
  return {
    ...actual,
    verifyKnowledgeDepositIntent: (...args: unknown[]) => mockVerifyDeposit(...args),
  };
});

import { POST } from './route';
import {
  DepositVerificationConflictError,
  DepositVerificationNotFoundError,
} from '@/lib/chat/deposit-verification-service';
import { AuthError } from '@/lib/auth/errors';

function makeRequest(body?: unknown): NextRequest {
  return new NextRequest('http://localhost/api/knowledge-bases/kb_1/deposits/int_1/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? '' : JSON.stringify(body),
  });
}

describe('POST /api/knowledge-bases/[id]/deposits/[intentId]/verify', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCurrentUser.mockResolvedValue({ id: 'user_1' });
  });

  it('空请求体或携带可选 customQuery 与 expectedFact 时正常调用核验服务', async () => {
    mockVerifyDeposit.mockResolvedValueOnce({
      intentId: 'int_1',
      knowledgeBaseId: 'kb_1',
      assetKind: 'faq',
      status: 'saved',
      revoked: false,
      verificationStatus: 'verified',
      verificationLabel: '已可检索',
      reasonCode: 'verified',
      reason: '核验通过',
      queryUsed: '退款期限多久？',
      verificationDurationMs: 42,
      verificationEpoch: 1,
      discardedStale: false,
      targetFaqId: 'faq_1',
      targetDocumentId: null,
      targetUrl: '/knowledge?kbId=kb_1&tab=faqs&faqId=faq_1&fromChat=1',
    });

    const res1 = await POST(makeRequest(), {
      params: Promise.resolve({ id: 'kb_1', intentId: 'int_1' }),
    });
    expect(res1.status).toBe(200);
    const json1 = await res1.json();
    expect(json1.success).toBe(true);
    expect(json1.data.verificationStatus).toBe('verified');
    expect(mockVerifyDeposit).toHaveBeenCalledWith({
      userId: 'user_1',
      knowledgeBaseId: 'kb_1',
      intentId: 'int_1',
      customQuery: undefined,
      expectedFact: undefined,
    });

    mockVerifyDeposit.mockResolvedValueOnce({
      intentId: 'int_1',
      knowledgeBaseId: 'kb_1',
      assetKind: 'artifact',
      status: 'saved',
      revoked: false,
      verificationStatus: 'verification_failed',
      verificationLabel: '核验失败',
      reasonCode: 'not_hit',
      reason: '未命中',
      verificationDurationMs: 18,
      verificationEpoch: 2,
      discardedStale: false,
      targetFaqId: null,
      targetDocumentId: 'doc_1',
      targetUrl: '/knowledge?kbId=kb_1&docId=doc_1&fromChat=1',
    });

    const res2 = await POST(
      makeRequest({
        customQuery: 'P1 故障响应时间是多少？',
        expectedFact: { value: '15', unit: '分钟' },
      }),
      { params: Promise.resolve({ id: 'kb_1', intentId: 'int_1' }) }
    );
    expect(res2.status).toBe(200);
    expect(mockVerifyDeposit).toHaveBeenLastCalledWith({
      userId: 'user_1',
      knowledgeBaseId: 'kb_1',
      intentId: 'int_1',
      customQuery: 'P1 故障响应时间是多少？',
      expectedFact: { value: '15', unit: '分钟' },
    });
  });

  it('校验非法请求体字段返 400，未认证返 401，不存在/越权返 404，非 saved 状态返 409', async () => {
    const badRes = await POST(makeRequest({ customQuery: 123 }), {
      params: Promise.resolve({ id: 'kb_1', intentId: 'int_1' }),
    });
    expect(badRes.status).toBe(400);
    const badJson = await badRes.json();
    expect(badJson.success).toBe(false);
    expect(badJson.error).toContain('string');

    mockGetCurrentUser.mockRejectedValueOnce(new AuthError('未登录', 'UNAUTHORIZED'));
    const unauthRes = await POST(makeRequest({}), {
      params: Promise.resolve({ id: 'kb_1', intentId: 'int_1' }),
    });
    expect(unauthRes.status).toBe(401);

    mockVerifyDeposit.mockRejectedValueOnce(new DepositVerificationNotFoundError());
    const notFoundRes = await POST(makeRequest({}), {
      params: Promise.resolve({ id: 'kb_1', intentId: 'int_1' }),
    });
    expect(notFoundRes.status).toBe(404);

    mockVerifyDeposit.mockRejectedValueOnce(
      new DepositVerificationConflictError('处理中', 'DEPOSIT_IN_PROGRESS')
    );
    const conflictRes = await POST(makeRequest({}), {
      params: Promise.resolve({ id: 'kb_1', intentId: 'int_1' }),
    });
    expect(conflictRes.status).toBe(409);
    const conflictJson = await conflictRes.json();
    expect(conflictJson.code).toBe('DEPOSIT_IN_PROGRESS');
  });

  it('跨模块同名 Error（非 instanceof）同样映射为 401/404/409', async () => {
    const authErr = new Error('未认证');
    authErr.name = 'AuthError';
    (authErr as { code?: string }).code = 'UNAUTHORIZED';
    mockGetCurrentUser.mockRejectedValueOnce(authErr);
    expect((await POST(makeRequest({}), { params: Promise.resolve({ id: 'kb_1', intentId: 'int_1' }) })).status).toBe(401);

    const notFoundErr = new Error('记录不存在');
    notFoundErr.name = 'DepositVerificationNotFoundError';
    mockVerifyDeposit.mockRejectedValueOnce(notFoundErr);
    expect((await POST(makeRequest({}), { params: Promise.resolve({ id: 'kb_1', intentId: 'int_1' }) })).status).toBe(404);

    const conflictErr = new Error('冲突');
    conflictErr.name = 'DepositVerificationConflictError';
    (conflictErr as { code?: string }).code = 'DEPOSIT_REVOKED';
    mockVerifyDeposit.mockRejectedValueOnce(conflictErr);
    const cRes = await POST(makeRequest({}), { params: Promise.resolve({ id: 'kb_1', intentId: 'int_1' }) });
    expect(cRes.status).toBe(409);
    expect((await cRes.json()).code).toBe('DEPOSIT_REVOKED');
  });
});
