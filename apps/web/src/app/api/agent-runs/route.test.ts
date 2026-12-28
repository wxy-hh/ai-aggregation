import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => {
  return {
    currentUser: { id: 'u_test_1', username: 'testuser' },
    agentRunCount: vi.fn(),
    agentRunFindMany: vi.fn(),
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
    agentRun: {
      count: mocks.agentRunCount,
      findMany: mocks.agentRunFindMany,
    },
  },
}));

import { GET } from './route';

describe('GET /api/agent-runs (ADR-0015 / 工单 02)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUser = { id: 'u_test_1', username: 'testuser' };
  });

  it('未登录用户访问返回 401', async () => {
    mocks.currentUser = null as any;

    const req = new NextRequest('http://localhost:3030/api/agent-runs');
    const res = await GET(req);

    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toContain('未授权');
  });

  it('已登录用户正常分页查询返回 runs 与 total', async () => {
    mocks.agentRunCount.mockResolvedValueOnce(2);
    mocks.agentRunFindMany.mockResolvedValueOnce([
      {
        id: 'run_1',
        userId: 'u_test_1',
        goalText: '调研大模型',
        steps: 3,
        outcome: 'success',
        quotaCost: 1500,
        durationMs: 4200,
        createdAt: new Date(),
      },
    ]);

    const req = new NextRequest('http://localhost:3030/api/agent-runs?page=1&limit=10');
    const res = await GET(req);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.total).toBe(2);
    expect(body.data.page).toBe(1);
    expect(body.data.limit).toBe(10);
    expect(body.data.runs.length).toBe(1);
    expect(body.data.runs[0].goalText).toBe('调研大模型');
  });

  it('支持 outcome 状态过滤', async () => {
    mocks.agentRunCount.mockResolvedValueOnce(0);
    mocks.agentRunFindMany.mockResolvedValueOnce([]);

    const req = new NextRequest('http://localhost:3030/api/agent-runs?outcome=failed');
    const res = await GET(req);

    expect(res.status).toBe(200);
    expect(mocks.agentRunCount).toHaveBeenCalledWith({
      where: {
        userId: 'u_test_1',
        outcome: 'failed',
      },
    });
  });

  it('读取历史运行记录时剥离 toolCalls 中保存的引用原文副本（ADR-0106）', async () => {
    mocks.agentRunCount.mockResolvedValueOnce(1);
    mocks.agentRunFindMany.mockResolvedValueOnce([
      {
        id: 'run_legacy',
        userId: 'u_test_1',
        goalText: '查询报销标准',
        steps: 2,
        outcome: 'success',
        quotaCost: 800,
        durationMs: 2100,
        createdAt: new Date(),
        toolCalls: [
          {
            id: 'call_kb_1',
            name: 'knowledge_search',
            argsSummary: '{"query":"差旅"}',
            status: 'success',
            summary: '命中 1 条切片',
            citations: {
              1: {
                knowledgeBaseId: 'kb-1',
                documentId: 'doc-1',
                documentName: '差旅制度.md',
                documentVersion: 2,
                chunkIndex: 1,
                pageNumber: 3,
                headingPath: '住宿标准',
                snippet: '历史残留的引用原文片段',
                content: '历史残留的切片全文',
                fallbackSnippet: '历史残留的回退快照',
              },
            },
            chunks: [
              {
                chunkId: 'chk-1',
                documentId: 'doc-1',
                documentName: '差旅制度.md',
                documentVersion: 2,
                chunkIndex: 1,
                content: '历史残留的嵌套切片全文',
              },
            ],
          },
        ],
      },
    ]);

    const req = new NextRequest('http://localhost:3030/api/agent-runs?page=1&limit=10');
    const res = await GET(req);

    expect(res.status).toBe(200);
    const body = await res.json();
    const call = body.data.runs[0].toolCalls[0];
    expect(call.citations[1]).toEqual({
      knowledgeBaseId: 'kb-1',
      documentId: 'doc-1',
      documentName: '差旅制度.md',
      documentVersion: 2,
      chunkIndex: 1,
      pageNumber: 3,
      headingPath: '住宿标准',
      locatorStatus: 'verifiable',
    });
    expect(call.citations[1]).not.toHaveProperty('snippet');
    expect(call.citations[1]).not.toHaveProperty('content');
    expect(call.citations[1]).not.toHaveProperty('fallbackSnippet');
    expect(call.chunks[0]).not.toHaveProperty('content');
  });
});
