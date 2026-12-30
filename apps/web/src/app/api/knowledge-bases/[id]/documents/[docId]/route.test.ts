import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => {
  return {
    currentUser: { id: 'user_1', username: 'testuser' },
    docFindFirst: vi.fn(),
    docUpdate: vi.fn(),
    updateMetaInPlace: vi.fn(),
    segmentForIndex: vi.fn(),
    embedTexts: vi.fn(),
    storageDelete: vi.fn(),
    deleteDocInvalidation: vi.fn(),
    drainReclaimTasks: vi.fn(),
    transaction: vi.fn(),
    enableInvalidationTx: false,
  };
});

vi.mock('@repo/storage', () => ({
  createStorageProvider: vi.fn(() => ({
    delete: mocks.storageDelete,
  })),
}));

vi.mock('@repo/text', () => ({
  segmentForIndex: mocks.segmentForIndex,
  segmentForQuery: vi.fn(),
  embedText: vi.fn(),
  embedTexts: mocks.embedTexts,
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
    get $transaction() {
      return mocks.enableInvalidationTx ? mocks.transaction : undefined;
    },
    get storageReclaimTask() {
      return mocks.enableInvalidationTx ? {} : undefined;
    },
    document: {
      findFirst: mocks.docFindFirst,
      update: mocks.docUpdate,
    },
  },
  updateDocumentMetadataInPlace: mocks.updateMetaInPlace,
  deleteDocumentWithInvalidationInTransaction: mocks.deleteDocInvalidation,
  drainStorageReclaimTasks: mocks.drainReclaimTasks,
}));

import { GET, DELETE, PATCH } from './route';

describe('GET & DELETE /api/knowledge-bases/[id]/documents/[docId] (单文档状态轮询与软删除)', () => {
  const routeContext = {
    params: Promise.resolve({ id: 'kb_1', docId: 'doc_1' }),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUser = { id: 'user_1', username: 'testuser' };
    mocks.enableInvalidationTx = false;
    mocks.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn({}));
  });

  describe('GET /api/knowledge-bases/[id]/documents/[docId]', () => {
    it('未登录访问返回 401', async () => {
      mocks.currentUser = null as any;

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents/doc_1');
      const res = await GET(req, routeContext);

      expect(res.status).toBe(401);
    });

    it('跨用户或不存在文档返回 404', async () => {
      mocks.docFindFirst.mockResolvedValueOnce(null);

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents/doc_other');
      const res = await GET(req, {
        params: Promise.resolve({ id: 'kb_1', docId: 'doc_other' }),
      });

      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toContain('文档不存在');
    });

    it('正常轮询获取文档状态 (pending/processing/ready/failed)', async () => {
      const mockDoc = {
        id: 'doc_1',
        knowledgeBaseId: 'kb_1',
        userId: 'user_1',
        name: '产品规划.pdf',
        storageKey: 'docs/user_1/doc_1/v1/产品规划.pdf',
        status: 'pending',
        version: 1,
        chunkCount: 0,
        errorMessage: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      mocks.docFindFirst.mockResolvedValueOnce(mockDoc);

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents/doc_1');
      const res = await GET(req, routeContext);

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
      expect(body.data.document.status).toBe('pending');
      expect(body.data.document.version).toBe(1);
      expect(mocks.docFindFirst).toHaveBeenCalledWith({
        where: {
          id: 'doc_1',
          knowledgeBaseId: 'kb_1',
          userId: 'user_1',
          deletedAt: null,
        },
      });
    });
  });

  describe('DELETE /api/knowledge-bases/[id]/documents/[docId]', () => {
    it('未登录用户删除返回 401', async () => {
      mocks.currentUser = null as any;

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents/doc_1', {
        method: 'DELETE',
      });
      const res = await DELETE(req, routeContext);

      expect(res.status).toBe(401);
    });

    it('跨用户删除他人文档返回 404', async () => {
      mocks.docFindFirst.mockResolvedValueOnce(null);

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents/doc_other', {
        method: 'DELETE',
      });
      const res = await DELETE(req, {
        params: Promise.resolve({ id: 'kb_1', docId: 'doc_other' }),
      });

      expect(res.status).toBe(404);
      expect(mocks.docUpdate).not.toHaveBeenCalled();
    });

    it('正常软删除文档（标记 deletedAt 而非物理删除）', async () => {
      mocks.docFindFirst.mockResolvedValueOnce({
        id: 'doc_1',
        knowledgeBaseId: 'kb_1',
        userId: 'user_1',
        deletedAt: null,
      });
      mocks.docUpdate.mockResolvedValueOnce({
        id: 'doc_1',
        deletedAt: new Date(),
      });

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents/doc_1', {
        method: 'DELETE',
      });
      const res = await DELETE(req, routeContext);

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
      expect(mocks.docUpdate).toHaveBeenCalledWith({
        where: { id: 'doc_1' },
        data: {
          deletedAt: expect.any(Date),
        },
      });
    });

    it('删除含存储资产与转存配图的文档时同步释放 @repo/storage 资源', async () => {
      mocks.docFindFirst.mockResolvedValueOnce({
        id: 'doc_wechat',
        knowledgeBaseId: 'kb_1',
        userId: 'user_1',
        deletedAt: null,
        sourceType: 'url',
        storageKey: 'docs/user_1/url-100-abc/v1/content.md',
        metadata: {
          storedAssetKeys: [
            'docs/user_1/url-100-abc/v1/assets/img-1-aaaa1111.png',
            'docs/user_1/url-100-abc/v1/assets/img-2-bbbb2222.jpg',
          ],
        },
      });
      mocks.docUpdate.mockResolvedValueOnce({ id: 'doc_wechat', deletedAt: new Date() });

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents/doc_wechat', {
        method: 'DELETE',
      });
      const res = await DELETE(req, {
        params: Promise.resolve({ id: 'kb_1', docId: 'doc_wechat' }),
      });

      expect(res.status).toBe(200);
      expect(mocks.storageDelete).toHaveBeenCalledTimes(3);
      expect(mocks.storageDelete).toHaveBeenCalledWith('docs/user_1/url-100-abc/v1/content.md');
      expect(mocks.storageDelete).toHaveBeenCalledWith(
        'docs/user_1/url-100-abc/v1/assets/img-1-aaaa1111.png'
      );
      expect(mocks.storageDelete).toHaveBeenCalledWith(
        'docs/user_1/url-100-abc/v1/assets/img-2-bbbb2222.jpg'
      );
    });

    it('完整 Prisma 客户端下走失效删除原语并安全执行回收任务', async () => {
      mocks.enableInvalidationTx = true;
      mocks.deleteDocInvalidation.mockResolvedValueOnce({
        documentId: 'doc_inv',
        documentName: '全版本文档.docx',
        knowledgeBaseId: 'kb_1',
        sourceType: 'file',
        storageKey: 'docs/user_1/doc_inv/v2/file.docx',
        metadata: {},
        reclaimTaskCount: 3,
        reclaimTaskIds: ['rt_1', 'rt_2', 'rt_3'],
        invalidatedDependencyCount: 1,
      });
      mocks.drainReclaimTasks.mockResolvedValueOnce({
        scanned: 3,
        reclaimed: 2,
        skippedReferenced: 1,
        failed: 0,
        exhausted: 0,
      });

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents/doc_inv', {
        method: 'DELETE',
      });
      const res = await DELETE(req, {
        params: Promise.resolve({ id: 'kb_1', docId: 'doc_inv' }),
      });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data).toMatchObject({
        documentId: 'doc_inv',
        reclaimedObjects: 2,
        residualObjects: 0,
        reclaimTaskCount: 3,
      });
      expect(mocks.deleteDocInvalidation).toHaveBeenCalledTimes(1);
    });
  });

  describe('PATCH /api/knowledge-bases/[id]/documents/[docId] (C1 系统保护键守门)', () => {
    const patchUrl = 'http://localhost:3030/api/knowledge-bases/kb_1/documents/doc_1';

    beforeEach(() => {
      mocks.updateMetaInPlace.mockReset();
    });

    const existingDoc = {
      id: 'doc_1',
      tags: ['旧标签'],
      metadata: { department: 'rd' },
    };

    it('TC03-1 断言1: metadata 含系统派生键 storageKey 返回 400 与中文文案', async () => {
      mocks.docFindFirst.mockResolvedValueOnce(existingDoc);

      const req = new NextRequest(patchUrl, {
        method: 'PATCH',
        body: JSON.stringify({ metadata: { storageKey: 'hacked/key' } }),
      });
      const res = await PATCH(req, routeContext);

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toContain('系统保护字段');
      expect(mocks.updateMetaInPlace).not.toHaveBeenCalled();
    });

    it('TC03-2 断言2: metadata 含溯源键 sourceSessionId 返回 400', async () => {
      mocks.docFindFirst.mockResolvedValueOnce(existingDoc);

      const req = new NextRequest(patchUrl, {
        method: 'PATCH',
        body: JSON.stringify({ metadata: { sourceSessionId: 'sess_hack' } }),
      });
      const res = await PATCH(req, routeContext);

      expect(res.status).toBe(400);
      expect(mocks.updateMetaInPlace).not.toHaveBeenCalled();
    });

    it('TC03-3 断言3: 仅传合法自定义键与标签时 200 且切片同步并返回 editRevision', async () => {
      mocks.docFindFirst.mockResolvedValueOnce(existingDoc);
      mocks.updateMetaInPlace.mockResolvedValueOnce({
        documentId: 'doc_1',
        updatedChunkCount: 2,
        editRevision: 3,
      });

      const req = new NextRequest(patchUrl, {
        method: 'PATCH',
        body: JSON.stringify({ tags: ['新标签'], metadata: { year: 2026 } }),
      });
      const res = await PATCH(req, routeContext);

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
      expect(body.data.tags).toEqual(['新标签']);
      expect(body.data.editRevision).toBe(3);
      // 主表既有 metadata 浅层合并保留
      expect(body.data.metadata.department).toBe('rd');
      expect(body.data.metadata.year).toBe(2026);
      expect(mocks.updateMetaInPlace).toHaveBeenCalledWith({
        documentId: 'doc_1',
        userId: 'user_1',
        tags: ['新标签'],
        metadata: { department: 'rd', year: 2026 },
      });
    });

    it('工单 26: PATCH 遇到并发撤销/删除抛「文档不存在或无权操作」时返回 404 而非 500', async () => {
      mocks.docFindFirst.mockResolvedValueOnce(existingDoc);
      mocks.updateMetaInPlace.mockRejectedValueOnce(new Error('文档不存在或无权操作'));

      const req = new NextRequest(patchUrl, {
        method: 'PATCH',
        body: JSON.stringify({ tags: ['并发标签'] }),
      });
      const res = await PATCH(req, routeContext);

      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toContain('文档不存在');
    });

    it('TC07-1/2 更新标签不触发分词与向量化', async () => {
      mocks.docFindFirst.mockResolvedValueOnce(existingDoc);
      mocks.updateMetaInPlace.mockResolvedValueOnce({ documentId: 'doc_1', updatedChunkCount: 2 });

      const req = new NextRequest(patchUrl, {
        method: 'PATCH',
        body: JSON.stringify({ tags: ['新标签'] }),
      });
      const res = await PATCH(req, routeContext);

      expect(res.status).toBe(200);
      expect(mocks.segmentForIndex).toHaveBeenCalledTimes(0);
      expect(mocks.embedTexts).toHaveBeenCalledTimes(0);
    });

    it('失效删除原语返回空 reclaimTaskIds 时不调用 drainStorageReclaimTasks', async () => {
      mocks.enableInvalidationTx = true;
      mocks.deleteDocInvalidation.mockResolvedValueOnce({
        documentId: 'doc_empty_reclaim',
        documentName: '空回收文档.md',
        knowledgeBaseId: 'kb_1',
        sourceType: 'file',
        storageKey: 'docs/user_1/doc_empty_reclaim/v1/a.md',
        metadata: {},
        reclaimTaskCount: 0,
        reclaimTaskIds: [],
        invalidatedDependencyCount: 0,
      });

      const res = await DELETE(
        new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents/doc_empty_reclaim', {
          method: 'DELETE',
        }),
        { params: Promise.resolve({ id: 'kb_1', docId: 'doc_empty_reclaim' }) }
      );
      expect(res.status).toBe(200);
      expect(mocks.drainReclaimTasks).not.toHaveBeenCalled();
    });

    it('PATCH 遇到普通 Error 或非 Error 异常均返回 500 而不误判为 404', async () => {
      mocks.docFindFirst.mockResolvedValueOnce(existingDoc);
      mocks.updateMetaInPlace.mockRejectedValueOnce(new Error('数据库连接断开'));
      const errRes = await PATCH(
        new NextRequest(patchUrl, { method: 'PATCH', body: JSON.stringify({ tags: ['t1'] }) }),
        routeContext
      );
      expect(errRes.status).toBe(500);

      mocks.docFindFirst.mockResolvedValueOnce(existingDoc);
      mocks.updateMetaInPlace.mockRejectedValueOnce('non-error-string');
      const strRes = await PATCH(
        new NextRequest(patchUrl, { method: 'PATCH', body: JSON.stringify({ tags: ['t2'] }) }),
        routeContext
      );
      expect(strRes.status).toBe(500);
    });
  });
});
