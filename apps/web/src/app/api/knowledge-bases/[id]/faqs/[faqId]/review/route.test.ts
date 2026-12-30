/**
 * POST /api/knowledge-bases/[id]/faqs/[faqId]/review 复核确认路由契约测试（F1 / ADR-0105 / ADR-0108）
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  kbFindUnique: vi.fn(),
  faqFindFirst: vi.fn(),
  confirmFaqIndependentUse: vi.fn(),
}));

vi.mock('@/lib/auth/get-current-user', () => ({
  getCurrentUser: mocks.getCurrentUser,
}));

vi.mock('@repo/db', () => ({
  prisma: {
    knowledgeBase: {
      findUnique: mocks.kbFindUnique,
    },
    knowledgeFaq: {
      findFirst: mocks.faqFindFirst,
    },
  },
  confirmFaqIndependentUse: mocks.confirmFaqIndependentUse,
}));

import { AuthError } from '@/lib/auth/errors';
import { ErrorCode } from '@/lib/api/responses';
import { POST } from './route';

function postJson(url: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/knowledge-bases/[id]/faqs/[faqId]/review 复核确认契约（F1）', () => {
  const defaultCtx = { params: Promise.resolve({ id: 'kb_active', faqId: 'faq_1' }) };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: 'user_1', username: 'testuser' });
    mocks.kbFindUnique.mockResolvedValue({
      id: 'kb_active',
      userId: 'user_1',
      status: 'active',
    });
    mocks.faqFindFirst.mockResolvedValue({ id: 'faq_1' });
  });

  it('跨库绕过已归档库写冻结返回 404 且不调用 confirmFaqIndependentUse', async () => {
    // 模拟数据库真实数据：faq_in_archived 仅归属 kb_archived，按活跃库 kb_active 查询返回 null
    mocks.faqFindFirst.mockImplementationOnce(
      async (args: { where: { id: string; userId: string; knowledgeBaseId: string } }) => {
        if (
          args.where.id === 'faq_in_archived' &&
          args.where.userId === 'user_1' &&
          args.where.knowledgeBaseId === 'kb_archived'
        ) {
          return { id: 'faq_in_archived' };
        }
        return null;
      }
    );

    const req = postJson(
      'http://localhost/api/knowledge-bases/kb_active/faqs/faq_in_archived/review',
      { action: 'confirm_independent', expectedEditRevision: 1 }
    );
    const res = await POST(req, {
      params: Promise.resolve({ id: 'kb_active', faqId: 'faq_in_archived' }),
    });
    const json = await res.json();

    expect(res.status).toBe(404);
    expect(json.success).toBe(false);
    expect(json.error).toContain('问答对不存在或无权操作');
    expect(mocks.faqFindFirst).toHaveBeenCalledTimes(1);
    expect(mocks.faqFindFirst).toHaveBeenCalledWith({
      where: { id: 'faq_in_archived', userId: 'user_1', knowledgeBaseId: 'kb_active' },
      select: { id: true },
    });
    expect(mocks.kbFindUnique).toHaveBeenCalledWith({
      where: { id: 'kb_active' },
      select: { id: true, userId: true, status: true },
    });
    expect(mocks.confirmFaqIndependentUse).not.toHaveBeenCalled();
  });

  it.each([
    { label: '知识库不存在', kb: null },
    { label: '知识库属于他人', kb: { id: 'kb_active', userId: 'user_other', status: 'active' } },
    { label: '知识库已归档', kb: { id: 'kb_active', userId: 'user_1', status: 'archived' } },
  ])('$label 时返回 404 且不查询 FAQ 或执行复核', async ({ kb }) => {
    mocks.kbFindUnique.mockResolvedValueOnce(kb);

    const req = postJson('http://localhost/api/knowledge-bases/kb_active/faqs/faq_1/review', {
      action: 'confirm_independent',
    });
    const res = await POST(req, defaultCtx);
    const json = await res.json();

    expect(res.status).toBe(404);
    expect(json.success).toBe(false);
    expect(json.error).toContain('知识库不存在或无权访问');
    expect(mocks.faqFindFirst).not.toHaveBeenCalled();
    expect(mocks.confirmFaqIndependentUse).not.toHaveBeenCalled();
  });

  it('请求体非合法 JSON 时返回 400', async () => {
    const req = new NextRequest(
      'http://localhost/api/knowledge-bases/kb_active/faqs/faq_1/review',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid-json',
      }
    );
    const res = await POST(req, defaultCtx);
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json.success).toBe(false);
    expect(json.error).toContain('请求体格式不正确');
    expect(mocks.faqFindFirst).not.toHaveBeenCalled();
  });

  it('非法 action 与非正整数 expectedEditRevision 返回 400', async () => {
    const badActionRes = await POST(
      postJson('http://localhost/api/knowledge-bases/kb_active/faqs/faq_1/review', {
        action: 'reject_all',
      }),
      defaultCtx
    );
    const badActionJson = await badActionRes.json();
    expect(badActionRes.status).toBe(400);
    expect(typeof badActionJson.error).toBe('string');
    expect(badActionJson.error.length).toBeGreaterThan(0);

    const badRevisionRes = await POST(
      postJson('http://localhost/api/knowledge-bases/kb_active/faqs/faq_1/review', {
        action: 'confirm_independent',
        expectedEditRevision: 0,
      }),
      defaultCtx
    );
    const badRevisionJson = await badRevisionRes.json();
    expect(badRevisionRes.status).toBe(400);
    expect(badRevisionJson.error).toContain('预期修订号必须为正整数');
    expect(mocks.confirmFaqIndependentUse).not.toHaveBeenCalled();
  });

  it('归属校验通过时调用 confirmFaqIndependentUse 并返回 200', async () => {
    const confirmedFaq = {
      id: 'faq_1',
      reviewStatus: 'approved',
      isIndependent: true,
      editRevision: 3,
    };
    mocks.confirmFaqIndependentUse.mockResolvedValueOnce({
      status: 'confirmed',
      faq: confirmedFaq,
    });

    const req = postJson('http://localhost/api/knowledge-bases/kb_active/faqs/faq_1/review', {
      action: 'confirm_independent',
      expectedEditRevision: 2,
    });
    const res = await POST(req, defaultCtx);
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.message).toBe('已确认独立使用');
    expect(json.data).toEqual({ faq: confirmedFaq });
    expect(mocks.confirmFaqIndependentUse).toHaveBeenCalledWith({
      userId: 'user_1',
      faqId: 'faq_1',
      expectedEditRevision: 2,
    });
  });

  it('confirmFaqIndependentUse 返回 not_found 时返回 404', async () => {
    mocks.confirmFaqIndependentUse.mockResolvedValueOnce({ status: 'not_found' });

    const res = await POST(
      postJson('http://localhost/api/knowledge-bases/kb_active/faqs/faq_1/review', {
        action: 'confirm_independent',
      }),
      defaultCtx
    );
    const json = await res.json();

    expect(res.status).toBe(404);
    expect(json.error).toContain('问答对不存在或无权操作');
  });

  it('confirmFaqIndependentUse 返回 conflict 时返回 409 并携带当前修订号', async () => {
    mocks.confirmFaqIndependentUse.mockResolvedValueOnce({
      status: 'conflict',
      currentEditRevision: 5,
    });

    const res = await POST(
      postJson('http://localhost/api/knowledge-bases/kb_active/faqs/faq_1/review', {
        action: 'confirm_independent',
        expectedEditRevision: 2,
      }),
      defaultCtx
    );
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.success).toBe(false);
    expect(json.errorCode).toBe(ErrorCode.INVALID_REQUEST);
    expect(json.error).toContain('条目已被其他操作修改');
    expect(json.details).toEqual({ currentEditRevision: 5 });
  });

  it('AuthError 实例与具备 name=AuthError 的跨模块鉴权对象均返回 401', async () => {
    mocks.getCurrentUser.mockRejectedValueOnce(new AuthError('未授权访问', 'UNAUTHORIZED'));
    const res1 = await POST(
      postJson('http://localhost/api/knowledge-bases/kb_active/faqs/faq_1/review', {
        action: 'confirm_independent',
      }),
      defaultCtx
    );
    expect(res1.status).toBe(401);

    mocks.getCurrentUser.mockRejectedValueOnce({
      name: 'AuthError',
      message: '登录失效',
      code: 'UNAUTHORIZED',
    });
    const res2 = await POST(
      postJson('http://localhost/api/knowledge-bases/kb_active/faqs/faq_1/review', {
        action: 'confirm_independent',
      }),
      defaultCtx
    );
    const json2 = await res2.json();
    expect(res2.status).toBe(401);
    expect(json2.error).toBe('登录失效');
  });

  it('未知异常时返回 500 且不泄露内部堆栈', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      mocks.confirmFaqIndependentUse.mockRejectedValueOnce(new Error('db down'));
      const res = await POST(
        postJson('http://localhost/api/knowledge-bases/kb_active/faqs/faq_1/review', {
          action: 'confirm_independent',
        }),
        defaultCtx
      );
      const json = await res.json();

      expect(res.status).toBe(500);
      expect(json.success).toBe(false);
      expect(json.error).toContain('复核操作失败，请稍后重试');
      expect(errorSpy).toHaveBeenCalledTimes(1);
    } finally {
      errorSpy.mockRestore();
    }
  });
});
