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
    storageSupportsDelete: true,
    // 带真实字节内容的内存对象存储替身，便于断言胜出源文件未被误删且字节一致
    storageObjects: new Map<string, Buffer>(),
    enqueueStorageReclaimTasks: vi.fn(),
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
  enqueueStorageReclaimTasks: mocks.enqueueStorageReclaimTasks,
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
  createStorageProvider: vi.fn(() => {
    const provider: {
      upload: (key: string, data: Buffer, contentType?: string) => Promise<unknown>;
      delete?: (key: string) => Promise<unknown>;
      getUrl: (key: string) => Promise<string>;
    } = {
      upload: async (key: string, data: Buffer, contentType?: string) => {
        mocks.storageObjects.set(key, Buffer.from(data));
        return mocks.storageUpload(key, data, contentType);
      },
      getUrl: async (key: string) => `http://storage.local/${key}`,
    };
    if (mocks.storageSupportsDelete) {
      provider.delete = async (key: string) => {
        const result = await mocks.storageDelete(key);
        // mock 自身抛错代表删除失败，对象仍留在存储中；成功才从内存移除
        mocks.storageObjects.delete(key);
        return result;
      };
    }
    return provider;
  }),
}));

import { POST, GET, DELETE } from './route';

describe('POST & GET /api/knowledge-bases/[id]/documents (工单 04 / 文档上传与列表)', () => {
  const routeContext = { params: Promise.resolve({ id: 'kb_1' }) };

  function createMultipartRequest(
    fileContent: string,
    fileName: string,
    fileType: string,
    extraFields: Record<string, string> = {}
  ) {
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

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.storageObjects.clear();
    mocks.storageSupportsDelete = true;
    mocks.enqueueStorageReclaimTasks.mockResolvedValue([]);
    mocks.storageDelete.mockResolvedValue(undefined);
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

      // 验证 storage key 符合规范 docs/{userId}/{documentId}/v{version}/{attemptToken}/{filename}
      expect(mocks.storageUpload).toHaveBeenCalledWith(
        expect.stringMatching(/^docs\/user_1\/[^/]+\/v1\/[a-zA-Z0-9]+\/产品设计\.pdf$/),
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

    it('同名上传未带 documentId 时先返回 409 同名确认提示且对象存储与 DB 零写入；确认带 documentId+expectedVersion 后 version+1', async () => {
      // 知识库中已有同名文档版本 1
      const existingDoc = {
        id: 'doc_v1',
        knowledgeBaseId: 'kb_1',
        userId: 'user_1',
        name: 'readme.md',
        storageKey: 'docs/user_1/doc_v1/v1/readme.md',
        status: 'ready',
        version: 1,
        servingVersion: 1,
        deletedAt: null,
      };
      mocks.docFindFirst.mockResolvedValue(existingDoc);

      // 第一次：网页首次选择文件只带 file（与 requestId），未带 documentId → 409 同名确认
      const firstRes = await POST(
        createMultipartRequest('# Version 2', 'readme.md', 'text/markdown', {
          requestId: 'req-reupload-1',
        }),
        routeContext
      );
      expect(firstRes.status).toBe(409);
      const firstBody = await firstRes.json();
      expect(firstBody.success).toBe(false);
      expect(firstBody.error).toContain('readme.md');
      expect(firstBody.details.existingDocument).toEqual({
        id: 'doc_v1',
        name: 'readme.md',
        currentVersion: 1,
        servingVersion: 1,
      });
      // 在写对象存储和数据库事务之前拦截，零写入
      expect(mocks.storageUpload).not.toHaveBeenCalled();
      expect(mocks.storageObjects.size).toBe(0);
      expect(mocks.docCreate).not.toHaveBeenCalled();
      expect(mocks.submitReupload).not.toHaveBeenCalled();

      // 第二次：用户点「更新」确认后携带 documentId、expectedVersion 与同一 requestId 重传
      const updatedDoc = {
        ...existingDoc,
        version: 2,
        status: 'pending',
        storageKey: 'docs/user_1/doc_v1/v2/readme.md',
      };
      mocks.docUpdate.mockResolvedValueOnce(updatedDoc);

      const confirmRes = await POST(
        createMultipartRequest('# Version 2', 'readme.md', 'text/markdown', {
          documentId: 'doc_v1',
          expectedVersion: '1',
          requestId: 'req-reupload-1',
        }),
        routeContext
      );

      expect(confirmRes.status).toBe(202);
      const body = await confirmRes.json();
      expect(body.data.document.version).toBe(2);
      expect(body.data.document.status).toBe('pending');
      expect(mocks.submitReupload.mock.calls[0][1].expectedVersion).toBe(1);

      // 验证 storage key 中的版本为 v2 且带独立尝试目录段
      expect(mocks.storageUpload).toHaveBeenCalledWith(
        expect.stringMatching(/^docs\/user_1\/doc_v1\/v2\/[a-zA-Z0-9]+\/readme\.md$/),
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

    it('携带 documentId 但 expectedVersion 过期时返回普通版本冲突 409，不返回同名确认 existingDocument 结构', async () => {
      const { DocumentVersionConflictError } = await import('@repo/db');
      mocks.docFindFirst.mockResolvedValueOnce({
        id: 'doc_v1',
        knowledgeBaseId: 'kb_1',
        userId: 'user_1',
        name: 'readme.md',
        status: 'ready',
        version: 3,
        servingVersion: 1,
        deletedAt: null,
      });
      mocks.submitReupload.mockRejectedValueOnce(
        new DocumentVersionConflictError('doc_v1', 1, 3, 1)
      );

      const res = await POST(
        createMultipartRequest('# 过期版本重传', 'readme.md', 'text/markdown', {
          documentId: 'doc_v1',
          expectedVersion: '1',
        }),
        routeContext
      );

      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.details.existingDocument).toBeUndefined();
      expect(body.details).toMatchObject({ currentVersion: 3, servingVersion: 1 });
      expect(body.error).toContain('文档已被更新');
    });

    it('携带 documentId 但未提供 expectedVersion 时返回 400，绝不静默回退到 existingDoc.version', async () => {
      mocks.docFindFirst.mockResolvedValueOnce({
        id: 'doc_v1',
        knowledgeBaseId: 'kb_1',
        userId: 'user_1',
        name: 'readme.md',
        status: 'ready',
        version: 4,
        servingVersion: 1,
        deletedAt: null,
      });

      const res = await POST(
        createMultipartRequest('# 缺预期版本号', 'readme.md', 'text/markdown', {
          documentId: 'doc_v1',
        }),
        routeContext
      );

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toContain('expectedVersion');
      expect(mocks.storageUpload).not.toHaveBeenCalled();
      expect(mocks.submitReupload).not.toHaveBeenCalled();
      expect(mocks.docCreate).not.toHaveBeenCalled();
    });

    it('携带不存在或不属于该库的 documentId 时返回 404 且不静默转为新建', async () => {
      mocks.docFindFirst.mockResolvedValueOnce(null);

      const res = await POST(
        createMultipartRequest('# 无效目标', 'readme.md', 'text/markdown', {
          documentId: 'doc_missing',
          expectedVersion: '1',
        }),
        routeContext
      );

      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toContain('指定更新的文档不存在');
      expect(mocks.storageUpload).not.toHaveBeenCalled();
      expect(mocks.docCreate).not.toHaveBeenCalled();
    });

    it('同名场景下 requestId 幂等检查优先：命中已有相同 requestId 与内容时直接返回幂等 202 而非同名确认 409', async () => {
      const sameContent = '# 已受理的同名内容';
      const sameHash = createHash('sha256').update(sameContent).digest('hex');
      mocks.dispatchFindByKey.mockResolvedValueOnce({
        id: 'intent_same_name',
        userId: 'user_1',
        knowledgeBaseId: 'kb_1',
        channel: 'web_file',
        requestId: 'req-idem-same',
        contentHash: sameHash,
        deliveryStage: 'queued',
        document: {
          id: 'doc_v1',
          knowledgeBaseId: 'kb_1',
          userId: 'user_1',
          name: 'policy.md',
          status: 'pending',
          version: 2,
          servingVersion: 1,
        },
      });
      // 即便库中已有同名文档，也不应返回同名确认 409
      mocks.docFindFirst.mockResolvedValue({
        id: 'doc_v1',
        knowledgeBaseId: 'kb_1',
        userId: 'user_1',
        name: 'policy.md',
        version: 2,
      });

      const res = await POST(
        createMultipartRequest(sameContent, 'policy.md', 'text/markdown', {
          requestId: 'req-idem-same',
        }),
        routeContext
      );

      expect(res.status).toBe(202);
      const body = await res.json();
      expect(body.data.document.id).toBe('doc_v1');
      expect(body.data.document.version).toBe(2);
      expect(mocks.storageUpload).not.toHaveBeenCalled();
    });

    it('TC04-1 文件上传使用共享 file key 构造', async () => {
      // 让主表创建返回路由实际生成的事实（含 Document ID），以便用同一事实调用共享构造器
      mocks.docCreate.mockImplementationOnce(async ({ data }: any) => ({ ...data }));

      const req = createMultipartRequest('pdf-bytes', '产品设计.pdf', 'application/pdf');
      const res = await POST(req, routeContext);

      expect(res.status).toBe(202);

      const [uploadedKey] = mocks.storageUpload.mock.calls[0] as [string];
      const persisted = mocks.docCreate.mock.calls[0][0].data;
      const keyPrefix = `docs/user_1/${persisted.id}/v${persisted.version}/`;
      expect(uploadedKey.startsWith(keyPrefix)).toBe(true);
      const attemptToken = uploadedKey
        .slice(keyPrefix.length)
        .slice(0, -(persisted.name.length + 1));
      const expectedKey = buildFileStorageKey({
        userId: 'user_1',
        documentId: persisted.id,
        version: persisted.version,
        safeFileName: persisted.name,
        attemptToken,
      });

      // 上传对象与主表持久化使用同一带尝试目录的 key，且与共享 file 构造器输出完全一致
      expect(attemptToken).toMatch(/^[a-zA-Z0-9]+$/);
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
      formData.append('documentId', 'doc_v1');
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
      expect(mocks.storageDelete).toHaveBeenCalledWith(
        expect.stringMatching(/^docs\/user_1\/doc_v1\/v2\/[a-zA-Z0-9]+\/guide\.md$/)
      );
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

  describe('同名重传对象按尝试隔离与失败清理兜底 (ADR-0108 补充 · 工单 01)', () => {
    const baseDocV1 = {
      id: 'doc_iso',
      knowledgeBaseId: 'kb_1',
      userId: 'user_1',
      name: 'policy.md',
      storageKey: 'docs/user_1/doc_iso/v1/policy.md',
      status: 'ready',
      version: 1,
      servingVersion: 1,
      servingStorageKey: 'docs/user_1/doc_iso/v1/policy.md',
      servingChunkCount: 3,
      deletedAt: null,
    };

    /**
     * 构造两次并发同名重传：两次 upload 都完成后才放行事务仲裁；
     * 第 1 个进入事务的请求胜出，第 2 个抛 DocumentVersionConflictError。
     * loserDeleteDelayMs 控制失败方清理发生在胜出方返回之前（0）还是之后（60ms）。
     */
    async function runConcurrentSameNameReupload(loserDeleteDelayMs: number) {
      const { DocumentVersionConflictError } = await import('@repo/db');
      mocks.docFindFirst.mockResolvedValue(baseDocV1);
      mocks.storageObjects.set(baseDocV1.storageKey, Buffer.from('v1 原始内容'));

      const persistedDoc = { ...baseDocV1 };
      mocks.docUpdate.mockImplementation(async ({ data }: any) => {
        Object.assign(persistedDoc, data);
        return { ...persistedDoc };
      });

      let releaseUploads!: () => void;
      const uploadsBarrier = new Promise<void>((resolve) => {
        releaseUploads = resolve;
      });
      let arrivedUploads = 0;
      const originalStorageUpload = mocks.storageUpload.getMockImplementation();
      mocks.storageUpload.mockImplementation(async (key: string, data: Buffer, contentType: string) => {
        arrivedUploads += 1;
        if (arrivedUploads === 2) releaseUploads();
        await uploadsBarrier;
        return originalStorageUpload?.(key, data, contentType);
      });

      let submitOrder = 0;
      let resolveFirstCommitted!: () => void;
      const firstCommitted = new Promise<void>((resolve) => {
        resolveFirstCommitted = resolve;
      });
      mocks.submitReupload.mockImplementation(async (_tx: any, input: any) => {
        const order = ++submitOrder;
        if (order === 2) {
          await firstCommitted;
        }
        if (persistedDoc.version !== input.expectedVersion) {
          throw new DocumentVersionConflictError(
            input.documentId,
            input.expectedVersion,
            persistedDoc.version,
            persistedDoc.servingVersion
          );
        }
        const updated = await mocks.docUpdate({
          where: { id: input.documentId },
          data: {
            storageKey: input.storageKey,
            version: input.expectedVersion + 1,
            contentHash: input.contentHash,
          },
        });
        resolveFirstCommitted();
        return {
          document: updated,
          documentVersion: { id: 'docv_2', version: updated.version, status: 'pending' },
          dispatchIntent: {
            id: 'intent_2',
            deliveryStage: 'received',
            attemptCount: 0,
            maxAttempts: 3,
          },
        };
      });

      // 对失败方的删除操作人为延迟，覆盖「先清理」与「胜出返回后再清理」两种时序
      mocks.storageDelete.mockImplementation(async () => {
        if (loserDeleteDelayMs > 0) {
          await new Promise((r) => setTimeout(r, loserDeleteDelayMs));
        }
      });

      const contentA = '# 重传版本 A：完整字节内容甲';
      const contentB = '# 重传版本 B：完整字节内容乙';
      const [rA, rB] = await Promise.all([
        POST(
          createMultipartRequest(contentA, 'policy.md', 'text/markdown', {
            documentId: baseDocV1.id,
            expectedVersion: '1',
          }),
          routeContext
        ),
        POST(
          createMultipartRequest(contentB, 'policy.md', 'text/markdown', {
            documentId: baseDocV1.id,
            expectedVersion: '1',
          }),
          routeContext
        ),
      ]);

      const winnerRes = rA.status === 202 ? rA : rB;
      const loserRes = rA.status === 409 ? rA : rB;
      const winnerBody = await winnerRes.json();
      const loserBody = await loserRes.json();

      expect(winnerRes.status).toBe(202);
      expect(loserRes.status).toBe(409);
      expect(loserBody.error).toContain('文档已被更新');
      expect(winnerBody.data.document.version).toBe(2);
      expect(persistedDoc.storageKey).toBe(winnerBody.data.document.storageKey);

      const winnerKey = persistedDoc.storageKey as string;
      const winnerHash = winnerBody.data.document.contentHash as string;
      const winnerExpectedContent =
        winnerHash === createHash('sha256').update(contentA).digest('hex') ? contentA : contentB;
      expect(winnerHash === createHash('sha256').update(contentA).digest('hex') ||
        winnerHash === createHash('sha256').update(contentB).digest('hex')).toBe(true);

      const uploadedKeys = mocks.storageUpload.mock.calls.map((c) => c[0] as string);
      expect(new Set(uploadedKeys).size).toBe(2);
      expect(winnerKey.startsWith('docs/user_1/doc_iso/v2/')).toBe(true);

      // 胜出源对象字节完整等于胜出请求上传的内容；v1 原服务版源对象也未受影响
      expect(mocks.storageObjects.get(winnerKey)?.toString('utf8')).toBe(winnerExpectedContent);
      expect(mocks.storageObjects.get(baseDocV1.storageKey)?.toString('utf8')).toBe('v1 原始内容');
      expect(mocks.enqueueStorageReclaimTasks).not.toHaveBeenCalled();
      expect(mocks.queueAdd).toHaveBeenCalledTimes(1);
      return { winnerKey, winnerExpectedContent };
    }

    it('并发同名重传 1 个 202、1 个 409；冲突方先清理时胜出源文件字节完整', async () => {
      const { winnerKey, winnerExpectedContent } = await runConcurrentSameNameReupload(0);
      expect(mocks.storageObjects.get(winnerKey)?.toString('utf8')).toBe(winnerExpectedContent);
    });

    it('并发同名重传：冲突方在胜出方返回后才清理，依然只删自己的孤儿键', async () => {
      const { winnerKey, winnerExpectedContent } = await runConcurrentSameNameReupload(60);
      expect(mocks.storageObjects.get(winnerKey)?.toString('utf8')).toBe(winnerExpectedContent);
    });

    it('冲突方 storage.delete 抛错时登记 late_worker_orphan 回收兜底，仍返回 409；回收登记自身异常也不掩盖 409', async () => {
      const { DocumentVersionConflictError } = await import('@repo/db');
      mocks.docFindFirst.mockResolvedValue(baseDocV1);
      mocks.submitReupload.mockRejectedValueOnce(
        new DocumentVersionConflictError('doc_iso', 1, 2, 1)
      );
      mocks.storageDelete.mockRejectedValueOnce(new Error('S3 网络超时'));

      const res = await POST(
        createMultipartRequest('# 冲突版本', 'policy.md', 'text/markdown', {
          documentId: baseDocV1.id,
          expectedVersion: '1',
        }),
        routeContext
      );

      expect(res.status).toBe(409);
      expect(mocks.storageDelete).toHaveBeenCalledTimes(1);
      const attemptedKey = mocks.storageUpload.mock.calls[0][0] as string;
      expect(mocks.storageDelete).toHaveBeenCalledWith(attemptedKey);
      expect(mocks.enqueueStorageReclaimTasks).toHaveBeenCalledTimes(1);
      expect(mocks.enqueueStorageReclaimTasks).toHaveBeenCalledWith([
        expect.objectContaining({
          userId: 'user_1',
          knowledgeBaseId: 'kb_1',
          documentId: 'doc_iso',
          documentVersion: 2,
          storageKey: attemptedKey,
          reason: 'late_worker_orphan',
        }),
      ]);

      // 二次失败：回收登记本身抛错也绝不覆盖原始 409
      mocks.submitReupload.mockRejectedValueOnce(
        new DocumentVersionConflictError('doc_iso', 1, 2, 1)
      );
      mocks.storageDelete.mockRejectedValueOnce(new Error('S3 仍不可用'));
      mocks.enqueueStorageReclaimTasks.mockRejectedValueOnce(new Error('DB 连接闪断'));

      const res2 = await POST(
        createMultipartRequest('# 冲突版本 2', 'policy.md', 'text/markdown', {
          documentId: baseDocV1.id,
          expectedVersion: '1',
        }),
        routeContext
      );
      expect(res2.status).toBe(409);
    });

    it('storage.delete 接口不存在时同样登记 late_worker_orphan 回收兜底', async () => {
      const { DocumentVersionConflictError } = await import('@repo/db');
      mocks.docFindFirst.mockResolvedValue(baseDocV1);
      mocks.submitReupload.mockRejectedValueOnce(
        new DocumentVersionConflictError('doc_iso', 1, 2, 1)
      );
      mocks.storageSupportsDelete = false;

      const res = await POST(
        createMultipartRequest('# 冲突版本', 'policy.md', 'text/markdown', {
          documentId: baseDocV1.id,
          expectedVersion: '1',
        }),
        routeContext
      );

      expect(res.status).toBe(409);
      expect(mocks.enqueueStorageReclaimTasks).toHaveBeenCalledTimes(1);
      const attemptedKey = mocks.storageUpload.mock.calls[0][0] as string;
      expect(mocks.enqueueStorageReclaimTasks.mock.calls[0][0][0].storageKey).toBe(attemptedKey);
    });

    it('显式携带 documentId 与 expectedVersion 按乐观锁推进；未带 documentId 的同名重传一律先返回 409 确认提示', async () => {
      mocks.docFindFirst.mockResolvedValueOnce({ ...baseDocV1, version: 3 });
      mocks.docUpdate.mockImplementation(async ({ data }: any) => ({ ...baseDocV1, ...data }));

      const resExplicit = await POST(
        createMultipartRequest('# 版本 3 的重传', 'policy.md', 'text/markdown', {
          documentId: baseDocV1.id,
          expectedVersion: '3',
        }),
        routeContext
      );
      expect(resExplicit.status).toBe(202);
      expect(mocks.submitReupload.mock.calls[0][1].expectedVersion).toBe(3);

      mocks.docFindFirst.mockResolvedValueOnce({ ...baseDocV1, version: 5 });
      const storageUploadCallsBefore = mocks.storageUpload.mock.calls.length;
      const resImplicit = await POST(
        createMultipartRequest('# 未带 documentId 的同名重传', 'policy.md', 'text/markdown'),
        routeContext
      );
      expect(resImplicit.status).toBe(409);
      const bodyImplicit = await resImplicit.json();
      expect(bodyImplicit.details.existingDocument).toMatchObject({
        id: baseDocV1.id,
        name: 'policy.md',
        currentVersion: 5,
      });
      // 不再静默回退 existingDoc.version：不进入重传事务，也不写对象存储
      expect(mocks.submitReupload).toHaveBeenCalledTimes(1);
      expect(mocks.storageUpload.mock.calls.length).toBe(storageUploadCallsBefore);
    });

    it('已受理版本投递队列失败时保持 received 且不删除源对象，重试可继续读取源字节', async () => {
      mocks.docFindFirst.mockResolvedValueOnce(baseDocV1);
      mocks.docUpdate.mockImplementation(async ({ data }: any) => ({ ...baseDocV1, ...data }));
      mocks.queueAdd.mockRejectedValueOnce(new Error('Redis 连接超时'));

      const content = '# 已受理但队列暂不可用的正文';
      const res = await POST(
        createMultipartRequest(content, 'policy.md', 'text/markdown', {
          documentId: baseDocV1.id,
          expectedVersion: '1',
        }),
        routeContext
      );

      expect(res.status).toBe(202);
      const body = await res.json();
      expect(body.data.document.deliveryStage).toBe('received');
      const acceptedKey = body.data.document.storageKey as string;
      expect(mocks.storageDelete).not.toHaveBeenCalledWith(acceptedKey);
      expect(mocks.storageObjects.get(acceptedKey)?.toString('utf8')).toBe(content);
    });
  });

  describe('新建文档的 attemptToken 与目标版本', () => {
    it('新建文档即使表单误传 expectedVersion=5 也从 v1 开始且键含 12 位 token 目录', async () => {
      mocks.docFindFirst.mockResolvedValue(null);
      mocks.docCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
        ...data,
        id: 'doc_new_100',
        createdAt: new Date(),
        updatedAt: new Date(),
      }));
      mocks.versionCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...data }));
      mocks.dispatchCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
        ...data,
        id: 'intent_new_1',
        deliveryStage: 'received',
      }));
      const res = await POST(
        createMultipartRequest('# 新文档', 'brand-new-file.md', 'text/markdown', { expectedVersion: '5' }),
        routeContext
      );
      expect(res.status).toBe(202);
      const body = await res.json();
      expect(body.data.document.version).toBe(1);
      expect(body.data.document.storageKey).toMatch(/^docs\/user_1\/[^/]+\/v1\/[a-zA-Z0-9]{12}\/brand-new-file\.md$/);
    });
  });

  it('F3：用户切片配额已满时同名上传优先返回容量错误，不先弹同名确认框', async () => {
    mocks.docFindFirst.mockResolvedValueOnce({ id: 'doc-f3-existing', name: 'policy.md', version: 1, servingVersion: 1 }); // 同名文档存在
    mocks.countActiveServingChunks.mockResolvedValueOnce(20000);
    const res = await POST(
      createMultipartRequest('# 同名内容', 'policy.md', 'text/markdown'),
      routeContext
    );
    expect(res.status).toBe(429);
    expect(mocks.storageUpload).not.toHaveBeenCalled();
    expect(mocks.submitReupload).not.toHaveBeenCalled();
  });
});
