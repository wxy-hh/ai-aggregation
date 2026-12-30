import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => {
  return {
    currentUser: { id: 'user_1', username: 'testuser' } as { id: string; username: string } | null,
    kbFindUnique: vi.fn(),
    hybridRetrieval: vi.fn(),
    searchFaqsDense: vi.fn(),
    incrementFaqHitCount: vi.fn(),
    embedText: vi.fn(),
  };
});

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
  searchFaqsDense: mocks.searchFaqsDense,
  incrementFaqHitCount: mocks.incrementFaqHitCount,
}));

vi.mock('@repo/text', () => ({
  embedText: mocks.embedText,
}));

vi.mock('@/lib/rag/hybrid-retrieval', () => ({
  hybridRetrieval: mocks.hybridRetrieval,
}));

import { POST } from './route';

describe('POST /api/knowledge-bases/[id]/query 检索调试接口测试', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUser = { id: 'user_1', username: 'testuser' };
    mocks.kbFindUnique.mockResolvedValue({
      id: 'kb_1',
      userId: 'user_1',
      name: '研发知识库',
      status: 'active',
    });
    mocks.embedText.mockResolvedValue([1, 0, 0]);
    mocks.searchFaqsDense.mockResolvedValue([]);
    mocks.hybridRetrieval.mockResolvedValue({
      query: '连败熔断',
      preparedLexicalQuery: '连败 熔断',
      topK: 20,
      chunks: [
        {
          chunkId: 'chk_1',
          documentId: 'doc_1',
          documentName: 'adr.md',
          documentVersion: 1,
          content: '连败熔断机制详情',
          score: 0.032,
          denseRank: 1,
          lexicalRank: 1,
          citationAnchor: {
            documentId: 'doc_1',
            documentName: 'adr.md',
            documentVersion: 1,
            pageNumber: 1,
            headingPath: 'ADR-0008',
            chunkIndex: 0,
          },
        },
      ],
      denseMatches: [
        {
          id: 'chk_1',
          rank: 1,
          similarity: 0.92,
          content: '连败熔断机制详情',
          documentName: 'adr.md',
        },
      ],
      lexicalMatches: [
        {
          id: 'chk_1',
          rank: 1,
          rankScore: 0.38,
          content: '连败熔断机制详情',
          documentName: 'adr.md',
        },
      ],
      durationMs: 45,
      stats: {
        embeddingDurationMs: 15,
        denseDurationMs: 12,
        lexicalDurationMs: 10,
        fusionDurationMs: 1,
        totalDurationMs: 45,
      },
    });
  });

  it('1. 未登录时返回 401', async () => {
    mocks.currentUser = null;

    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/query', {
      method: 'POST',
      body: JSON.stringify({ query: '测试' }),
    });

    const res = await POST(req, { params: Promise.resolve({ id: 'kb_1' }) });
    expect(res.status).toBe(401);
  });

  it('2. 知识库不存在或非当前用户所有时返回 404', async () => {
    mocks.kbFindUnique.mockResolvedValue(null);

    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_not_exist/query', {
      method: 'POST',
      body: JSON.stringify({ query: '测试' }),
    });

    const res = await POST(req, { params: Promise.resolve({ id: 'kb_not_exist' }) });
    expect(res.status).toBe(404);

    // 存在但属主不匹配
    mocks.kbFindUnique.mockResolvedValue({ id: 'kb_other', userId: 'user_other' });
    const resOther = await POST(req, { params: Promise.resolve({ id: 'kb_other' }) });
    expect(resOther.status).toBe(404);
  });

  it('3. 请求体参数不合法返回 400', async () => {
    // 3.1 非法 JSON
    const reqInvalidJson = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/query', {
      method: 'POST',
      body: 'invalid-json-body',
    });
    const res1 = await POST(reqInvalidJson, { params: Promise.resolve({ id: 'kb_1' }) });
    expect(res1.status).toBe(400);

    // 3.2 空 query
    const reqEmptyQuery = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/query', {
      method: 'POST',
      body: JSON.stringify({ query: '   ' }),
    });
    const res2 = await POST(reqEmptyQuery, { params: Promise.resolve({ id: 'kb_1' }) });
    expect(res2.status).toBe(400);

    // 3.3 超出 topK 范围
    const reqInvalidTopK = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/query', {
      method: 'POST',
      body: JSON.stringify({ query: '测试', topK: 100 }),
    });
    const res3 = await POST(reqInvalidTopK, { params: Promise.resolve({ id: 'kb_1' }) });
    expect(res3.status).toBe(400);
  });

  it('4. 正常检索请求：返回 200 与混合检索明细数据', async () => {
    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/query', {
      method: 'POST',
      body: JSON.stringify({ query: '连败熔断', topK: 10 }),
    });

    const res = await POST(req, { params: Promise.resolve({ id: 'kb_1' }) });
    expect(res.status).toBe(200);

    const data = await res.json();
    expect(data.success).toBe(true);
    expect(data.data.query).toBe('连败熔断');
    expect(data.data.chunks.length).toBe(1);
    expect(data.data.denseMatches.length).toBe(1);
    expect(data.data.lexicalMatches.length).toBe(1);
    expect(data.data.stats).toBeDefined();

    expect(mocks.hybridRetrieval).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        knowledgeBaseId: 'kb_1',
        query: '连败熔断',
        topK: 10,
        enableRerank: undefined,
      })
    );
    expect(mocks.incrementFaqHitCount).not.toHaveBeenCalled();
  });

  it('5. 传递 enableRerank: true 时透传至混合检索深模块', async () => {
    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/query', {
      method: 'POST',
      body: JSON.stringify({ query: '连败熔断', topK: 10, enableRerank: true }),
    });

    const res = await POST(req, { params: Promise.resolve({ id: 'kb_1' }) });
    expect(res.status).toBe(200);

    expect(mocks.hybridRetrieval).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        knowledgeBaseId: 'kb_1',
        query: '连败熔断',
        topK: 10,
        enableRerank: true,
      })
    );
  });

  it('6. 检索底层抛出未知异常返回 500', async () => {
    mocks.hybridRetrieval.mockRejectedValue(new Error('Embedding API 超时'));

    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/query', {
      method: 'POST',
      body: JSON.stringify({ query: '连败熔断' }),
    });

    const res = await POST(req, { params: Promise.resolve({ id: 'kb_1' }) });
    expect(res.status).toBe(500);
    const data = await res.json();
    expect(data.success).toBe(false);
    expect(data.error).toContain('异常');
  });

  it('7. 归档知识库查询返回 409 中文提示，不与删除 404 混淆', async () => {
    mocks.kbFindUnique.mockResolvedValueOnce({
      id: 'kb_arch',
      userId: 'user_1',
      name: '已归档库',
      status: 'archived',
    });

    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_arch/query', {
      method: 'POST',
      body: JSON.stringify({ query: '连败熔断' }),
    });

    const res = await POST(req, { params: Promise.resolve({ id: 'kb_arch' }) });
    expect(res.status).toBe(409);
    const data = await res.json();
    expect(data.error).toContain('归档');
    expect(mocks.hybridRetrieval).not.toHaveBeenCalled();
  });

  it('8. 工单 16: 支持 documentId/documentVersion/explicitFilter/inferredFilter/includeFaqs 并返回 executionFact 且不递增 hitCount', async () => {
    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/query', {
      method: 'POST',
      body: JSON.stringify({
        query: '连败熔断',
        topK: 10,
        documentId: 'doc_1',
        documentVersion: 2,
        explicitFilter: { year: 2026 },
        inferredFilter: { tags: ['财务'] },
        includeFaqs: false,
      }),
    });

    const res = await POST(req, { params: Promise.resolve({ id: 'kb_1' }) });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.success).toBe(true);
    expect(data.data.executionFact).toBeDefined();
    expect(data.data.executionFact.status).toBe('ok');
    expect(data.data.executionFact.overallStatus).toBe('ok');
    expect(mocks.hybridRetrieval).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        knowledgeBaseId: 'kb_1',
        query: '连败熔断',
        topK: 10,
        documentId: 'doc_1',
        documentVersion: 2,
        explicitFilter: { year: 2026 },
        inferredFilter: { tags: ['财务'] },
      })
    );
  });

  it('9. 默认 includeFaqs=true 触发 FAQ 查询且调试模式不递增 hitCount；仅正文失败而 FAQ 正常时返回 200 partial_failed', async () => {
    mocks.searchFaqsDense.mockResolvedValueOnce([
      {
        faqId: 'faq_hit_1',
        knowledgeBaseId: 'kb_1',
        userId: 'user_1',
        question: '报销流程？',
        answer: '线上提交',
        matchedQuestionText: '报销流程？',
        similarity: 0.96,
        enabled: true,
        reviewStatus: 'approved',
        reviewReason: null,
        isIndependent: true,
        sourceDocumentId: null,
        sourceDocumentVersion: null,
        sourceKnowledgeBaseId: null,
        sourceMetadataSnapshot: null,
        editRevision: 1,
        knowledgeBaseUpdatedAt: new Date(),
      },
    ]);
    mocks.hybridRetrieval.mockRejectedValueOnce(new Error('正文索引超时'));

    const res = await POST(
      new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/query', {
        method: 'POST',
        body: JSON.stringify({ query: '报销流程', topK: 10 }),
      }),
      { params: Promise.resolve({ id: 'kb_1' }) }
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(mocks.searchFaqsDense).toHaveBeenCalledTimes(1);
    expect(mocks.incrementFaqHitCount).not.toHaveBeenCalled();
    expect(json.data.executionFact.status).toBe('partial_failed');

    // 正文与 FAQ 均正常返回高分命中时，调试查询仍严禁递增 hitCount
    mocks.searchFaqsDense.mockResolvedValueOnce([
      {
        faqId: 'faq_hit_ok',
        knowledgeBaseId: 'kb_1',
        userId: 'user_1',
        question: '连败熔断？',
        answer: '3 次触发',
        matchedQuestionText: '连败熔断？',
        similarity: 0.98,
        enabled: true,
        reviewStatus: 'approved',
        reviewReason: null,
        isIndependent: true,
        sourceDocumentId: null,
        sourceDocumentVersion: null,
        sourceKnowledgeBaseId: null,
        sourceMetadataSnapshot: null,
        editRevision: 1,
        knowledgeBaseUpdatedAt: new Date(),
      },
    ]);
    const okRes = await POST(
      new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/query', {
        method: 'POST',
        body: JSON.stringify({ query: '连败熔断', topK: 10 }),
      }),
      { params: Promise.resolve({ id: 'kb_1' }) }
    );
    expect(okRes.status).toBe(200);
    expect(mocks.incrementFaqHitCount).not.toHaveBeenCalled();
  });
});
