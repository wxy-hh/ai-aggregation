import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { buildFileStorageKey } from '@repo/shared';

const mocks = vi.hoisted(() => {
  return {
    currentUser: { id: 'user_1', username: 'testuser' },
    kbFindUnique: vi.fn(),
    docCount: vi.fn(),
    chunkCount: vi.fn(),
    docFindUnique: vi.fn(),
    docFindFirst: vi.fn(),
    docFindMany: vi.fn(),
    docCreate: vi.fn(),
    docUpdate: vi.fn(),
    docUpdateMany: vi.fn(),
    taskFindUnique: vi.fn(),
    taskCreate: vi.fn(),
    dispatchCreate: vi.fn(),
    dispatchFindByKey: vi.fn(),
    dispatchFindLatestMap: vi.fn(),
    dispatchMarkQueued: vi.fn(),
    versionCreate: vi.fn(),
    versionFindLatestMap: vi.fn(),
    submitReupload: vi.fn(),
    countActiveServingChunks: vi.fn(),
    queueAdd: vi.fn(),
    storageUpload: vi.fn(),
    storageDelete: vi.fn(),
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

vi.mock('@repo/queue', () => ({
  ragIndexQueue: {
    add: mocks.queueAdd,
  },
}));

vi.mock('@repo/db', () => ({
  prisma: {
    knowledgeBase: {
      findUnique: mocks.kbFindUnique,
    },
    document: {
      count: mocks.docCount,
      findUnique: mocks.docFindUnique,
      findFirst: mocks.docFindFirst,
      findMany: mocks.docFindMany,
      create: mocks.docCreate,
      update: mocks.docUpdate,
      updateMany: mocks.docUpdateMany,
    },
    documentChunk: {
      count: mocks.chunkCount,
    },
    task: {
      findUnique: mocks.taskFindUnique,
      create: mocks.taskCreate,
    },
    $transaction: vi.fn(async (callback: any) => {
      if (typeof callback === 'function') {
        return callback({
          document: {
            create: mocks.docCreate,
            update: mocks.docUpdate,
          },
          task: {
            create: mocks.taskCreate,
          },
          documentDispatchIntent: {
            create: mocks.dispatchCreate,
          },
        });
      }
      return Promise.all(callback);
    }),
  },
  createDispatchIntentInTransaction: mocks.dispatchCreate,
  findDispatchIntentByRequestKey: mocks.dispatchFindByKey,
  findLatestDispatchIntentsByDocumentIds: mocks.dispatchFindLatestMap,
  markDispatchQueued: mocks.dispatchMarkQueued,
  createDocumentVersionInTransaction: mocks.versionCreate,
  findLatestDocumentVersionsByDocumentIds: mocks.versionFindLatestMap,
  submitDocumentReuploadVersionInTransaction: mocks.submitReupload,
  countActiveServingChunksByUser: mocks.countActiveServingChunks,
  DocumentVersionConflictError: class DocumentVersionConflictError extends Error {
    constructor(
      public readonly documentId: string,
      public readonly expectedVersion: number,
      public readonly currentVersion: number,
      public readonly servingVersion: number | null,
      message = `文档已被更新（当前最新提交版本 v${currentVersion}），请刷新后重试`
    ) {
      super(message);
      this.name = 'DocumentVersionConflictError';
    }
  },
  DocumentCapacityExceededError: class DocumentCapacityExceededError extends Error {
    constructor(
      public readonly activeChunkCount: number,
      public readonly maxChunksPerUser: number,
      message = '知识库切片数量已达到上限，请先清理部分文档后重试'
    ) {
      super(message);
      this.name = 'DocumentCapacityExceededError';
    }
  },
  DocumentUnavailableError: class DocumentUnavailableError extends Error {
    constructor(
      public readonly documentId: string,
      message = '文档不存在、已删除或所属知识库不可用'
    ) {
      super(message);
      this.name = 'DocumentUnavailableError';
    }
  },
}));

vi.mock('@repo/storage', () => ({
  createStorageProvider: vi.fn(() => ({
    upload: mocks.storageUpload,
    delete: mocks.storageDelete,
    getUrl: vi.fn(async (key: string) => `http://storage.local/${key}`),
  })),
}));

import { POST, GET, DELETE } from './route';

describe('POST & GET /api/knowledge-bases/[id]/documents (工单 04 / 文档上传与列表)', () => {
  const routeContext = { params: Promise.resolve({ id: 'kb_1' }) };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUser = { id: 'user_1', username: 'testuser' };
    mocks.kbFindUnique.mockResolvedValue({
      id: 'kb_1',
      userId: 'user_1',
      name: '测试知识库',
      status: 'active',
    });
    mocks.docCount.mockResolvedValue(0);
    mocks.chunkCount.mockResolvedValue(0);
    mocks.countActiveServingChunks.mockResolvedValue(0);
    mocks.versionCreate.mockImplementation(async (_tx: any, input: any) => ({
      id: `docv_${input.documentId}_v${input.version}`,
      ...input,
      status: 'pending',
    }));
    mocks.versionFindLatestMap.mockResolvedValue(new Map());
    mocks.submitReupload.mockImplementation(async (_tx: any, input: any) => {
      const updated = await mocks.docUpdate({
        where: { id: input.documentId },
        data: {
          name: input.name,
          storageKey: input.storageKey,
          version: input.expectedVersion + 1,
          contentHash: input.contentHash,
          status: 'pending',
          errorMessage: null,
        },
      });
      const intent = await mocks.dispatchCreate(_tx, {
        userId: input.userId,
        knowledgeBaseId: input.knowledgeBaseId,
        documentId: input.documentId,
        documentVersion: updated.version,
        channel: input.channel ?? 'web_file',
        requestId: input.requestId ?? null,
        contentHash: input.contentHash,
      });
      return {
        document: updated,
        documentVersion: {
          id: `docv_${input.documentId}_v${updated.version}`,
          version: updated.version,
          status: 'pending',
          errorMessage: null,
        },
        dispatchIntent: intent,
      };
    });
    mocks.docFindFirst.mockResolvedValue(null);
    mocks.docFindUnique.mockResolvedValue(null);
    mocks.taskFindUnique.mockResolvedValue(null);
    mocks.dispatchFindByKey.mockResolvedValue(null);
    mocks.dispatchFindLatestMap.mockResolvedValue(new Map());
    mocks.dispatchCreate.mockResolvedValue({
      id: 'intent_1',
      deliveryStage: 'received',
      attemptCount: 0,
      maxAttempts: 3,
      isFatal: false,
      nextRetryAt: null,
    });
    mocks.dispatchMarkQueued.mockResolvedValue({
      updated: true,
      intent: {
        id: 'intent_1',
        deliveryStage: 'queued',
        attemptCount: 0,
        maxAttempts: 3,
        isFatal: false,
        nextRetryAt: null,
      },
    });
    mocks.queueAdd.mockResolvedValue({ id: 'job_1' });
    mocks.storageUpload.mockResolvedValue('http://storage.local/uploaded');
  });

  describe('GET /api/knowledge-bases/[id]/documents', () => {
    it('未登录访问返回 401', async () => {
      mocks.currentUser = null as any;

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents');
      const res = await GET(req, routeContext);

      expect(res.status).toBe(401);
    });

    it('跨用户知识库返回 404', async () => {
      mocks.kbFindUnique.mockResolvedValueOnce({
        id: 'kb_1',
        userId: 'user_other',
      });

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents');
      const res = await GET(req, routeContext);

      expect(res.status).toBe(404);
    });

    it('返回该知识库下未软删除的文档列表', async () => {
      const mockDocs = [
        {
          id: 'doc_1',
          name: '架构设计.md',
          status: 'ready',
          version: 1,
          chunkCount: 12,
          deletedAt: null,
          createdAt: new Date(),
        },
      ];
      mocks.docFindMany.mockResolvedValueOnce(mockDocs);

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents');
      const res = await GET(req, routeContext);

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
      expect(body.data.documents).toHaveLength(1);
      expect(mocks.docFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            knowledgeBaseId: 'kb_1',
            userId: 'user_1',
            deletedAt: null,
          },
        })
      );
    });
  });

  describe('POST /api/knowledge-bases/[id]/documents (上传与版本化)', () => {
    function createMultipartRequest(fileContent: string, fileName: string, fileType: string, extraFields: Record<string, string> = {}) {
      const formData = new FormData();
      const file = new File([fileContent], fileName, { type: fileType });
      formData.append('file', file);

      for (const [key, value] of Object.entries(extraFields)) {
        formData.append(key, value);
      }

      return new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents', {
        method: 'POST',
        body: formData,
      });
    }

    it('未登录用户上传返回 401', async () => {
      mocks.currentUser = null as any;

      const req = createMultipartRequest('hello', 'test.txt', 'text/plain');
      const res = await POST(req, routeContext);

      expect(res.status).toBe(401);
    });

    it('跨用户知识库上传返回 404', async () => {
      mocks.kbFindUnique.mockResolvedValueOnce({
        id: 'kb_1',
        userId: 'user_other',
      });

      const req = createMultipartRequest('hello', 'test.txt', 'text/plain');
      const res = await POST(req, routeContext);

      expect(res.status).toBe(404);
      expect(mocks.docCreate).not.toHaveBeenCalled();
      expect(mocks.storageUpload).not.toHaveBeenCalled();
    });

    it('非法文件类型被中文拒绝且 DB/Storage 无残留 (QA-015)', async () => {
      const req = createMultipartRequest('binary-data', 'evil.exe', 'application/x-msdownload');
      const res = await POST(req, routeContext);

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toContain('仅支持 PDF、Markdown、TXT');
      expect(mocks.docCreate).not.toHaveBeenCalled();
      expect(mocks.storageUpload).not.toHaveBeenCalled();
    });

    it('超限文件（超过 20MB）被拒绝且 DB 无残留 (QA-015)', async () => {
      const largeFile = new File([new Uint8Array(21 * 1024 * 1024)], 'large.pdf', { type: 'application/pdf' });
      const formData = new FormData();
      formData.append('file', largeFile);

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents', {
        method: 'POST',
        body: formData,
      });
      const res = await POST(req, routeContext);

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toContain('文件大小超过限制');
      expect(mocks.docCreate).not.toHaveBeenCalled();
      expect(mocks.storageUpload).not.toHaveBeenCalled();
    });

    it('单知识库文档数量超过 50 个配额时返回 429 与中文文案 (QA-009)', async () => {
      mocks.docCount.mockResolvedValueOnce(50);

      const req = createMultipartRequest('hello world', 'doc-51.md', 'text/markdown');
      const res = await POST(req, routeContext);

      expect(res.status).toBe(429);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toContain('知识库文档数量已达上限（最多 50 个）');
      expect(mocks.docCreate).not.toHaveBeenCalled();
    });

    it('用户总切片数量超过 20000 配额时返回 429 与中文文案', async () => {
      mocks.countActiveServingChunks.mockResolvedValueOnce(20000);

      const req = createMultipartRequest('hello world', 'doc.txt', 'text/plain');
      const res = await POST(req, routeContext);

      expect(res.status).toBe(429);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toContain('切片总数已达上限（最多 20000 个）');
      expect(mocks.docCreate).not.toHaveBeenCalled();
    });

    it('合法文档上传成功入库 status=pending 并返回 202，storageKey 包含版本规约', async () => {
      const createdDoc = {
        id: 'doc_100',
        knowledgeBaseId: 'kb_1',
        userId: 'user_1',
        name: '产品设计.pdf',
        storageKey: 'docs/user_1/doc_100/v1/产品设计.pdf',
        status: 'pending',
        version: 1,
        chunkCount: 0,
        errorMessage: null,
      };
      mocks.docCreate.mockResolvedValueOnce(createdDoc);

      const req = createMultipartRequest('pdf-bytes', '产品设计.pdf', 'application/pdf');
      const res = await POST(req, routeContext);

      expect(res.status).toBe(202);
      const body = await res.json();
      expect(body.success).toBe(true);
      expect(body.data.document.status).toBe('pending');
      expect(body.data.document.version).toBe(1);

      // 验证 storage key 符合规范 docs/{userId}/{documentId}/v{version}/{filename}
      expect(mocks.storageUpload).toHaveBeenCalledWith(
        expect.stringMatching(/^docs\/user_1\/[^/]+\/v1\/产品设计\.pdf$/),
        expect.any(Buffer),
        'application/pdf'
      );
      expect(mocks.docCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            knowledgeBaseId: 'kb_1',
            userId: 'user_1',
            name: '产品设计.pdf',
            status: 'pending',
            version: 1,
          }),
        })
      );
    });

    it('相同 requestId 重传不产生第二行文档 (幂等保护)', async () => {
      const existingDoc = {
        id: 'doc_existing',
        knowledgeBaseId: 'kb_1',
        userId: 'user_1',
        name: 'manual.txt',
        storageKey: 'docs/user_1/doc_existing/v1/manual.txt',
        status: 'pending',
        version: 1,
      };
      // 模拟已有针对该 requestId 的 Task
      mocks.taskFindUnique.mockResolvedValueOnce({
        id: 'task_1',
        userId: 'user_1',
        requestId: 'req-dup-1',
        output: { documentId: 'doc_existing' },
      });
      mocks.docFindUnique.mockResolvedValueOnce(existingDoc);

      const req = createMultipartRequest('content', 'manual.txt', 'text/plain', {
        requestId: 'req-dup-1',
      });
      const res = await POST(req, routeContext);

      // 返回 202 或 200，并返回已有文档
      expect([200, 202]).toContain(res.status);
      const body = await res.json();
      expect(body.success).toBe(true);
      expect(body.data.document.id).toBe('doc_existing');
      // 绝对不调用 docCreate 或 storageUpload
      expect(mocks.docCreate).not.toHaveBeenCalled();
      expect(mocks.storageUpload).not.toHaveBeenCalled();
    });

    it('重新上传同名文档时 version+1 并更新为 pending', async () => {
      // 知识库中已有同名文档版本 1
      const existingDoc = {
        id: 'doc_v1',
        knowledgeBaseId: 'kb_1',
        userId: 'user_1',
        name: 'readme.md',
        storageKey: 'docs/user_1/doc_v1/v1/readme.md',
        status: 'ready',
        version: 1,
        deletedAt: null,
      };
      mocks.docFindFirst.mockResolvedValueOnce(existingDoc);

      const updatedDoc = {
        ...existingDoc,
        version: 2,
        status: 'pending',
        storageKey: 'docs/user_1/doc_v1/v2/readme.md',
      };
      mocks.docUpdate.mockResolvedValueOnce(updatedDoc);

      const req = createMultipartRequest('# Version 2', 'readme.md', 'text/markdown');
      const res = await POST(req, routeContext);

      expect(res.status).toBe(202);
      const body = await res.json();
      expect(body.data.document.version).toBe(2);
      expect(body.data.document.status).toBe('pending');

      // 验证 storage key 中的版本为 v2
      expect(mocks.storageUpload).toHaveBeenCalledWith(
        'docs/user_1/doc_v1/v2/readme.md',
        expect.any(Buffer),
        'text/markdown'
      );
      // 验证更新了已有记录而非新增记录
      expect(mocks.docUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'doc_v1' },
          data: expect.objectContaining({
            version: 2,
            status: 'pending',
          }),
        })
      );
      expect(mocks.docCreate).not.toHaveBeenCalled();
    });

    it('TC04-1 文件上传使用共享 file key 构造', async () => {
      // 让主表创建返回路由实际生成的事实（含 Document ID），以便用同一事实调用共享构造器
      mocks.docCreate.mockImplementationOnce(async ({ data }: any) => ({ ...data }));

      const req = createMultipartRequest('pdf-bytes', '产品设计.pdf', 'application/pdf');
      const res = await POST(req, routeContext);

      expect(res.status).toBe(202);

      const [uploadedKey] = mocks.storageUpload.mock.calls[0];
      const persisted = mocks.docCreate.mock.calls[0][0].data;
      const expectedKey = buildFileStorageKey({
        userId: 'user_1',
        documentId: persisted.id,
        version: persisted.version,
        safeFileName: persisted.name,
      });

      // 上传对象与主表持久化使用同一 key，且与共享 file 构造器输出完全一致
      expect(uploadedKey).toBe(expectedKey);
      expect(persisted.storageKey).toBe(expectedKey);
    });

    it('归档知识库拒绝上传，返回 409 中文提示', async () => {
      mocks.kbFindUnique.mockResolvedValueOnce({
        id: 'kb_1',
        userId: 'user_1',
        name: '已归档知识库',
        status: 'archived',
      });

      const req = createMultipartRequest('hello', 'doc.md', 'text/markdown');
      const res = await POST(req, routeContext);

      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toContain('归档');
      expect(mocks.storageUpload).not.toHaveBeenCalled();
      expect(mocks.docCreate).not.toHaveBeenCalled();
    });

    it('队列不可用时保持 deliveryStage=received 并返回 202「文档已接收，等待投递」', async () => {
      mocks.docCreate.mockImplementationOnce(async ({ data }: any) => ({ ...data }));
      mocks.queueAdd.mockRejectedValueOnce(new Error('Redis 暂不可用'));

      const req = createMultipartRequest('content', 'wait.md', 'text/markdown');
      const res = await POST(req, routeContext);

      expect(res.status).toBe(202);
      const body = await res.json();
      expect(body.message).toContain('已接收，等待投递');
      expect(body.data.document.deliveryStage).toBe('received');
      expect(mocks.dispatchMarkQueued).not.toHaveBeenCalled();
    });

    it('队列确认入队后推进为 queued 并返回「文档已上传并加入排队」', async () => {
      mocks.docCreate.mockImplementationOnce(async ({ data }: any) => ({ ...data }));

      const req = createMultipartRequest('content', 'queued.md', 'text/markdown');
      const res = await POST(req, routeContext);

      expect(res.status).toBe(202);
      const body = await res.json();
      expect(body.message).toBe('文档已上传并加入排队');
      expect(body.data.document.deliveryStage).toBe('queued');
      expect(mocks.dispatchCreate).toHaveBeenCalledTimes(1);
      expect(mocks.dispatchMarkQueued).toHaveBeenCalledTimes(1);
    });

    it('requestId 幂等核对：contentHash 一致返回已有文档真实阶段；不一致返回 409', async () => {
      const sameContent = 'same-content-bytes';
      const sameHash = createHash('sha256').update(sameContent).digest('hex');

      mocks.dispatchFindByKey.mockResolvedValueOnce({
        id: 'intent_existing',
        userId: 'user_1',
        knowledgeBaseId: 'kb_1',
        channel: 'web_file',
        requestId: 'req-hash-1',
        contentHash: sameHash,
        deliveryStage: 'received',
        attemptCount: 0,
        maxAttempts: 3,
        isFatal: false,
        nextRetryAt: null,
        document: {
          id: 'doc_hash_1',
          knowledgeBaseId: 'kb_1',
          userId: 'user_1',
          name: 'same.md',
          status: 'pending',
          version: 1,
          chunkCount: 0,
          contentHash: sameHash,
        },
      });

      const resSame = await POST(
        createMultipartRequest(sameContent, 'same.md', 'text/markdown', {
          requestId: 'req-hash-1',
        }),
        routeContext
      );
      expect(resSame.status).toBe(202);
      const bodySame = await resSame.json();
      expect(bodySame.data.document.id).toBe('doc_hash_1');
      expect(bodySame.data.document.deliveryStage).toBe('received');
      expect(mocks.storageUpload).not.toHaveBeenCalled();
      expect(mocks.queueAdd).not.toHaveBeenCalled();

      mocks.dispatchFindByKey.mockResolvedValueOnce({
        id: 'intent_existing',
        userId: 'user_1',
        knowledgeBaseId: 'kb_1',
        channel: 'web_file',
        requestId: 'req-hash-1',
        contentHash: sameHash,
        deliveryStage: 'queued',
        document: {
          id: 'doc_hash_1',
          contentHash: sameHash,
        },
      });

      const resConflict = await POST(
        createMultipartRequest('different-content', 'same.md', 'text/markdown', {
          requestId: 'req-hash-1',
        }),
        routeContext
      );
      expect(resConflict.status).toBe(409);
      const bodyConflict = await resConflict.json();
      expect(bodyConflict.success).toBe(false);
      expect(bodyConflict.error).toContain('冲突');
      expect(mocks.storageUpload).not.toHaveBeenCalled();
    });

    it('GET 返回投递阶段、重试时间、致命标识与尝试次数', async () => {
      const retryTime = new Date('2026-12-28T12:30:00.000Z');
      mocks.docFindMany.mockResolvedValueOnce([
        {
          id: 'doc_p1',
          name: '重试中.md',
          status: 'pending',
          version: 1,
          chunkCount: 0,
          deletedAt: null,
          createdAt: new Date(),
        },
      ]);
      mocks.dispatchFindLatestMap.mockResolvedValueOnce(
        new Map([
          [
            'doc_p1',
            {
              id: 'intent_p1',
              documentId: 'doc_p1',
              documentVersion: 1,
              deliveryStage: 'queued',
              nextRetryAt: retryTime,
              isFatal: false,
              attemptCount: 1,
              maxAttempts: 3,
            },
          ],
        ])
      );

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents');
      const res = await GET(req, routeContext);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.documents[0]).toMatchObject({
        id: 'doc_p1',
        deliveryStage: 'queued',
        nextRetryAt: retryTime.toISOString(),
        isFatal: false,
        attemptCount: 1,
        maxAttempts: 3,
        searchable: false,
      });
    });
  });

  describe('DELETE /api/knowledge-bases/[id]/documents (批量软删除)', () => {
    function createDeleteRequest(body: unknown) {
      return new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    }

    it('未登录访问返回 401', async () => {
      mocks.currentUser = null as any;

      const res = await DELETE(createDeleteRequest({ documentIds: ['doc_1'] }), routeContext);
      expect(res.status).toBe(401);
    });

    it('跨用户知识库返回 404 且不执行更新', async () => {
      mocks.kbFindUnique.mockResolvedValueOnce({
        id: 'kb_1',
        userId: 'user_other',
      });

      const res = await DELETE(createDeleteRequest({ documentIds: ['doc_1'] }), routeContext);
      expect(res.status).toBe(404);
      expect(mocks.docUpdateMany).not.toHaveBeenCalled();
    });

    it('空列表或非法参数返回 400', async () => {
      const resEmpty = await DELETE(createDeleteRequest({ documentIds: [] }), routeContext);
      expect(resEmpty.status).toBe(400);

      const resInvalid = await DELETE(createDeleteRequest({ documentIds: 'doc_1' }), routeContext);
      expect(resInvalid.status).toBe(400);
      expect(mocks.docUpdateMany).not.toHaveBeenCalled();
    });

    it('超过单次 100 篇上限返回 400', async () => {
      const tooManyIds = Array.from({ length: 101 }, (_, i) => `doc_${i}`);
      const res = await DELETE(createDeleteRequest({ documentIds: tooManyIds }), routeContext);

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toContain('100');
      expect(mocks.docUpdateMany).not.toHaveBeenCalled();
    });

    it('原子批量软删除去重后的文档 ID 并返回 deletedCount', async () => {
      mocks.docUpdateMany.mockResolvedValueOnce({ count: 2 });

      const res = await DELETE(
        createDeleteRequest({ documentIds: ['doc_1', 'doc_2', 'doc_1', '  '] }),
        routeContext
      );

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
      expect(body.data.deletedCount).toBe(2);
      expect(mocks.docUpdateMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['doc_1', 'doc_2'] },
          knowledgeBaseId: 'kb_1',
          userId: 'user_1',
          deletedAt: null,
        },
        data: {
          deletedAt: expect.any(Date),
        },
      });
    });

    it('批量软删除时同步释放命中文档的原件与转存配图资源', async () => {
      mocks.docFindMany.mockResolvedValueOnce([
        {
          sourceType: 'url',
          storageKey: 'docs/user_1/url-1/v1/content.md',
          metadata: { storedAssetKeys: ['docs/user_1/url-1/v1/assets/img-1-a.png'] },
        },
      ]);
      mocks.docUpdateMany.mockResolvedValueOnce({ count: 1 });

      const res = await DELETE(
        createDeleteRequest({ documentIds: ['doc_1'] }),
        routeContext
      );

      expect(res.status).toBe(200);
      expect(mocks.storageDelete).toHaveBeenCalledWith('docs/user_1/url-1/v1/content.md');
      expect(mocks.storageDelete).toHaveBeenCalledWith('docs/user_1/url-1/v1/assets/img-1-a.png');
    });
  });

  describe('双版本与重传并发乐观锁 (ADR-0108 · 工单 03)', () => {
    it('重传携带 expectedVersion 并发冲突返回 409 并清理孤儿存储对象，绝不改写原 servingVersion', async () => {
      const { DocumentVersionConflictError } = await import('@repo/db');
      mocks.docFindFirst.mockResolvedValueOnce({
        id: 'doc_v1',
        knowledgeBaseId: 'kb_1',
        userId: 'user_1',
        name: 'guide.md',
        storageKey: 'docs/user_1/doc_v1/v1/guide.md',
        status: 'ready',
        version: 1,
        servingVersion: 1,
        servingStorageKey: 'docs/user_1/doc_v1/v1/guide.md',
        servingChunkCount: 4,
        deletedAt: null,
      });
      mocks.submitReupload.mockRejectedValueOnce(
        new DocumentVersionConflictError('doc_v1', 1, 2, 1)
      );

      const formData = new FormData();
      formData.append('file', new File(['# 新版本'], 'guide.md', { type: 'text/markdown' }));
      formData.append('expectedVersion', '1');
      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents', {
        method: 'POST',
        body: formData,
      });

      const res = await POST(req, routeContext);
      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.details).toMatchObject({
        currentVersion: 2,
        servingVersion: 1,
      });
      expect(mocks.storageDelete).toHaveBeenCalledWith('docs/user_1/doc_v1/v2/guide.md');
      expect(mocks.queueAdd).not.toHaveBeenCalled();
    });

    it('重传非法 expectedVersion 返回 400 中文错误且不写入存储', async () => {
      const formData = new FormData();
      formData.append('file', new File(['# 新版本'], 'guide.md', { type: 'text/markdown' }));
      formData.append('expectedVersion', 'abc');
      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents', {
        method: 'POST',
        body: formData,
      });

      const res = await POST(req, routeContext);
      expect(res.status).toBe(400);
      expect(mocks.storageUpload).not.toHaveBeenCalled();
    });

    it('GET 文档列表返回 latestVersion、servingVersion、servingChunkCount 与中文版本摘要', async () => {
      mocks.docFindMany.mockResolvedValueOnce([
        {
          id: 'doc_dual',
          name: 'dual.md',
          status: 'ready',
          version: 2,
          servingVersion: 1,
          servingChunkCount: 3,
          chunkCount: 3,
          errorMessage: null,
          deletedAt: null,
          createdAt: new Date(),
        },
      ]);
      mocks.dispatchFindLatestMap.mockResolvedValueOnce(
        new Map([
          [
            'doc_dual',
            {
              id: 'intent_dual',
              documentId: 'doc_dual',
              documentVersion: 2,
              deliveryStage: 'failed',
              nextRetryAt: null,
              isFatal: false,
              attemptCount: 3,
              maxAttempts: 3,
              lastError: '第二版向量化超时',
            },
          ],
        ])
      );
      mocks.versionFindLatestMap.mockResolvedValueOnce(
        new Map([
          [
            'doc_dual',
            {
              id: 'ver_dual_2',
              documentId: 'doc_dual',
              version: 2,
              status: 'failed',
              errorMessage: '第二版向量化超时',
            },
          ],
        ])
      );

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents');
      const res = await GET(req, routeContext);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.documents[0]).toMatchObject({
        id: 'doc_dual',
        latestVersion: 2,
        servingVersion: 1,
        servingChunkCount: 3,
        latestVersionStatus: 'failed',
        latestVersionError: '第二版向量化超时',
        deliveryStage: 'failed',
        versionSummary: '当前检索 v1 · 最新提交 v2（处理失败）',
      });
    });

    it('versionRecord 版本号与最新文档版本不一致时不采信旧版本状态', async () => {
      mocks.docFindMany.mockResolvedValueOnce([
        {
          id: 'doc_ver_old',
          knowledgeBaseId: 'kb_1',
          userId: 'user_1',
          name: '政策.md',
          status: 'ready',
          version: 2,
          servingVersion: 2,
          servingChunkCount: 3,
          chunkCount: 3,
          sourceType: 'file',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
      mocks.dispatchFindLatestMap.mockResolvedValueOnce(new Map());
      mocks.versionFindLatestMap.mockResolvedValueOnce(
        new Map([
          [
            'doc_ver_old',
            {
              id: 'ver_old_1',
              documentId: 'doc_ver_old',
              version: 1,
              status: 'failed',
              errorMessage: '旧版失败不应污染 v2',
            },
          ],
        ])
      );

      const res = await GET(
        new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents'),
        routeContext
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.documents[0].latestVersionStatus).toBeNull();
      expect(body.data.documents[0].latestVersionError).toBeNull();
    });
  });
});
