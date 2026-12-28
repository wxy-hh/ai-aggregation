import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  currentUser: { id: 'user_1', username: 'testuser' },
  kbFindUnique: vi.fn(),
  depositService: vi.fn(),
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
}));

vi.mock('@/lib/rag/artifact-deposit-service', () => {
  class ArtifactTargetNotFoundError extends Error {
    constructor(message = '目标知识库不存在') {
      super(message);
      this.name = 'ArtifactTargetNotFoundError';
    }
  }
  class ArtifactTargetUnavailableError extends Error {
    constructor(message = '目标知识库或文档已不可用') {
      super(message);
      this.name = 'ArtifactTargetUnavailableError';
    }
  }
  class ArtifactDepositConflictError extends Error {
    constructor(message = '产物版本内容冲突或正在并发写入') {
      super(message);
      this.name = 'ArtifactDepositConflictError';
    }
  }
  class ArtifactCapacityExceededError extends Error {
    constructor(message = '知识库容量已达上限') {
      super(message);
      this.name = 'ArtifactCapacityExceededError';
    }
  }
  return {
    depositArtifactToKnowledgeBase: mocks.depositService,
    ArtifactTargetNotFoundError,
    ArtifactTargetUnavailableError,
    ArtifactDepositConflictError,
    ArtifactCapacityExceededError,
  };
});

import {
  ArtifactCapacityExceededError,
  ArtifactDepositConflictError,
  ArtifactTargetNotFoundError,
  ArtifactTargetUnavailableError,
} from '@/lib/rag/artifact-deposit-service';
import { POST } from './route';

describe('POST /api/knowledge-bases/[id]/documents/artifact (TC05 / 工单 13)', () => {
  const routeContext = { params: Promise.resolve({ id: 'kb_1' }) };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUser = { id: 'user_1', username: 'testuser' };
    mocks.kbFindUnique.mockResolvedValue({
      id: 'kb_1',
      userId: 'user_1',
      name: '技术知识库',
      status: 'active',
    });
    mocks.depositService.mockResolvedValue({
      document: {
        id: 'doc_123',
        knowledgeBaseId: 'kb_1',
        userId: 'user_1',
        name: '竞品分析报告',
        status: 'ready',
        version: 1,
        servingVersion: 1,
        chunkCount: 3,
        sourceType: 'chat_artifact',
        tags: ['竞品', '调研'],
        metadata: {
          sourceType: 'chat_artifact',
          sourceSessionId: 'sess_1',
          sourceArtifactId: 'art_1',
        },
      },
      chunkCount: 3,
      deliveryStage: 'ready',
      searchable: true,
      deduplicated: false,
      inProgress: false,
      servingVersion: 1,
    });
  });

  it('断言 1: 未登录请求返回 HTTP 401', async () => {
    mocks.currentUser = null as any;
    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/artifact', {
      method: 'POST',
      body: JSON.stringify({
        artifactId: 'art_1',
        title: '研报',
        content: '# 测试内容',
        type: 'markdown',
      }),
    });
    const res = await POST(req, routeContext);
    expect(res.status).toBe(401);
  });

  it('断言 2: 越权访问他人的知识库返回 HTTP 404', async () => {
    mocks.kbFindUnique.mockResolvedValue({
      id: 'kb_1',
      userId: 'user_other',
      name: '他人知识库',
      status: 'active',
    });
    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/artifact', {
      method: 'POST',
      body: JSON.stringify({
        artifactId: 'art_1',
        title: '研报',
        content: '# 测试内容',
        type: 'markdown',
      }),
    });
    const res = await POST(req, routeContext);
    expect(res.status).toBe(404);
  });

  it('断言 2b: 已归档知识库拒绝保存产物并返回 HTTP 409', async () => {
    mocks.kbFindUnique.mockResolvedValue({
      id: 'kb_1',
      userId: 'user_1',
      name: '归档知识库',
      status: 'archived',
    });
    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/artifact', {
      method: 'POST',
      body: JSON.stringify({
        artifactId: 'art_1',
        title: '研报',
        content: '# 测试内容',
        type: 'markdown',
      }),
    });
    const res = await POST(req, routeContext);
    expect(res.status).toBe(409);
    expect(mocks.depositService).not.toHaveBeenCalled();
  });

  it('断言 3: 超出 30,000 字符硬限制返回 HTTP 400', async () => {
    const hugeContent = 'a'.repeat(30001);
    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/artifact', {
      method: 'POST',
      body: JSON.stringify({
        artifactId: 'art_1',
        title: '超长产物',
        content: hugeContent,
        type: 'markdown',
      }),
    });
    const res = await POST(req, routeContext);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error).toContain('30,000');
  });

  it('断言 4: 语义错误准确映射为 404 / 409 / 429', async () => {
    const reqBody = JSON.stringify({
      artifactId: 'art_1',
      title: '产物',
      content: '# 正常内容',
      type: 'markdown',
    });

    mocks.depositService.mockRejectedValueOnce(new ArtifactTargetNotFoundError('知识库不存在'));
    const r404 = await POST(
      new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/artifact', {
        method: 'POST',
        body: reqBody,
      }),
      routeContext
    );
    expect(r404.status).toBe(404);

    mocks.depositService.mockRejectedValueOnce(new ArtifactTargetUnavailableError('知识库已归档'));
    const rUnavail = await POST(
      new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/artifact', {
        method: 'POST',
        body: reqBody,
      }),
      routeContext
    );
    expect(rUnavail.status).toBe(409);

    mocks.depositService.mockRejectedValueOnce(new ArtifactDepositConflictError('内容发生变更冲突'));
    const rConflict = await POST(
      new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/artifact', {
        method: 'POST',
        body: reqBody,
      }),
      routeContext
    );
    expect(rConflict.status).toBe(409);

    mocks.depositService.mockRejectedValueOnce(new ArtifactCapacityExceededError('知识库文档数量已达上限'));
    const r429 = await POST(
      new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/artifact', {
        method: 'POST',
        body: reqBody,
      }),
      routeContext
    );
    expect(r429.status).toBe(429);
  });

  it('断言 5: 合法请求（含可选 artifactVersion 与 requestId）成功入库并返回 200 与 searchable: true', async () => {
    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/artifact', {
      method: 'POST',
      body: JSON.stringify({
        artifactId: 'art_1',
        artifactVersion: 2,
        requestId: 'req_art_2',
        title: '竞品分析报告',
        content: '# 竞品分析\n\n详细对比内容...',
        type: 'markdown',
        tags: ['竞品', '调研'],
        sourceSessionId: 'sess_1',
      }),
    });
    const res = await POST(req, routeContext);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.status).toBe('ready');
    expect(json.data.sourceType).toBe('chat_artifact');
    expect(json.data.servingVersion).toBe(1);
    expect(json.data.searchable).toBe(true);
    expect(json.data.deduplicated).toBe(false);
    expect(mocks.depositService).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        knowledgeBaseId: 'kb_1',
        input: expect.objectContaining({
          artifactId: 'art_1',
          artifactVersion: 2,
          requestId: 'req_art_2',
          title: '竞品分析报告',
          tags: ['竞品', '调研'],
        }),
      })
    );
  });

  it('断言 6: 服务返回进行中或未就绪态时返回 HTTP 202 并明确标注 searchable: false', async () => {
    mocks.depositService.mockResolvedValueOnce({
      document: {
        id: 'doc_123',
        knowledgeBaseId: 'kb_1',
        userId: 'user_1',
        name: '竞品分析报告',
        status: 'pending',
        version: 1,
        servingVersion: null,
        chunkCount: 0,
        sourceType: 'chat_artifact',
      },
      chunkCount: 0,
      deliveryStage: 'processing',
      searchable: false,
      deduplicated: true,
      inProgress: true,
      servingVersion: null,
    });

    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/artifact', {
      method: 'POST',
      body: JSON.stringify({
        artifactId: 'art_1',
        title: '竞品分析报告',
        content: '# 竞品分析',
        type: 'markdown',
      }),
    });
    const res = await POST(req, routeContext);
    expect(res.status).toBe(202);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.deliveryStage).toBe('processing');
    expect(json.data.searchable).toBe(false);
    expect(json.data.inProgress).toBe(true);
  });
});
