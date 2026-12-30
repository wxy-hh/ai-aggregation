import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => {
  return {
    currentUser: { id: 'user_1', username: 'testuser' },
    kbFindUnique: vi.fn(),
    kbUpdate: vi.fn(),
    kbDelete: vi.fn(),
    queryRaw: vi.fn(),
    transaction: vi.fn(),
    docAggregate: vi.fn(),
    docFindMany: vi.fn(),
    faqCount: vi.fn(),
    storageDelete: vi.fn(),
    storageFactoryThrows: false,
    storageFactoryCalls: 0,
    deleteKbInvalidation: vi.fn(),
    drainReclaimTasks: vi.fn(),
    enableInvalidationTx: false,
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
    $transaction: vi.fn(async (fn: any) => {
      mocks.transaction();
      return fn({
        $queryRaw: mocks.queryRaw,
        knowledgeBase: {
          delete: mocks.kbDelete,
        },
        document: {
          findMany: mocks.docFindMany,
        },
        ...(mocks.enableInvalidationTx ? { storageReclaimTask: {} } : {}),
      });
    }),
    knowledgeBase: {
      findUnique: mocks.kbFindUnique,
      update: mocks.kbUpdate,
      delete: mocks.kbDelete,
    },
    document: {
      aggregate: mocks.docAggregate,
      findMany: mocks.docFindMany,
    },
    knowledgeFaq: {
      count: mocks.faqCount,
    },
  },
  deleteKnowledgeBaseWithInvalidationInTransaction: mocks.deleteKbInvalidation,
  drainStorageReclaimTasks: mocks.drainReclaimTasks,
}));

// 对象存储替身：用于断言知识库删除时的存储资产回收
vi.mock('@repo/storage', () => ({
  createStorageProvider: () => {
    mocks.storageFactoryCalls += 1;
    if (mocks.storageFactoryThrows) {
      throw new Error('缺少存储配置');
    }
    return {
      upload: vi.fn(),
      download: vi.fn(),
      delete: mocks.storageDelete,
      getUrl: vi.fn(),
    };
  },
}));

import { GET, PATCH, DELETE } from './route';

describe('GET, PATCH & DELETE /api/knowledge-bases/[id] (知识库详情、重命名与归档)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUser = { id: 'user_1', username: 'testuser' };
    mocks.storageFactoryThrows = false;
    mocks.storageFactoryCalls = 0;
    mocks.enableInvalidationTx = false;
  });

  describe('GET /api/knowledge-bases/[id]', () => {
    it('未登录用户返回 401', async () => {
      mocks.currentUser = null as any;

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1');
      const res = await GET(req, { params: Promise.resolve({ id: 'kb_1' }) });

      expect(res.status).toBe(401);
    });

    it('知识库不存在返回 404', async () => {
      mocks.kbFindUnique.mockResolvedValueOnce(null);

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_not_exist');
      const res = await GET(req, { params: Promise.resolve({ id: 'kb_not_exist' }) });

      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toContain('不存在');
    });

    it('跨用户访问他人知识库返回 404 越权保护', async () => {
      mocks.kbFindUnique.mockResolvedValueOnce({
        id: 'kb_other',
        userId: 'user_other',
        name: '他人私有库',
      });

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_other');
      const res = await GET(req, { params: Promise.resolve({ id: 'kb_other' }) });

      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toContain('不存在');
    });

    it('正常获取知识库详情与文档计数', async () => {
      mocks.kbFindUnique.mockResolvedValueOnce({
        id: 'kb_1',
        userId: 'user_1',
        name: '我的知识库',
        description: '测试描述',
        status: 'active',
        createdAt: new Date('2026-10-20'),
        updatedAt: new Date('2026-10-20'),
        _count: { documents: 2 },
      });
      mocks.docFindMany.mockResolvedValueOnce([{ chunkCount: 0 }]);
      mocks.faqCount.mockResolvedValueOnce(0);

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1');
      const res = await GET(req, { params: Promise.resolve({ id: 'kb_1' }) });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
      expect(body.data.knowledgeBase.name).toBe('我的知识库');
      expect(body.data.knowledgeBase.documentCount).toBe(2);
    });

    it('返回删除影响面明细：活跃切片数与标准问答对数', async () => {
      mocks.kbFindUnique.mockResolvedValueOnce({
        id: 'kb_1',
        userId: 'user_1',
        name: '我的知识库',
        description: null,
        status: 'active',
        createdAt: new Date('2026-10-20'),
        updatedAt: new Date('2026-10-20'),
        _count: { documents: 3 },
      });
      mocks.docFindMany.mockResolvedValueOnce([{ chunkCount: 12 }, { chunkCount: 116 }]);
      mocks.faqCount.mockResolvedValueOnce(7);

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1');
      const res = await GET(req, { params: Promise.resolve({ id: 'kb_1' }) });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.knowledgeBase.documentCount).toBe(3);
      expect(body.data.knowledgeBase.chunkCount).toBe(128);
      expect(body.data.knowledgeBase.faqCount).toBe(7);
    });

    it('影响面口径排除已软删文档（活跃切片与列表口径一致）', async () => {
      mocks.kbFindUnique.mockResolvedValueOnce({
        id: 'kb_1',
        userId: 'user_1',
        name: '我的知识库',
        description: null,
        status: 'active',
        createdAt: new Date('2026-10-20'),
        updatedAt: new Date('2026-10-20'),
        _count: { documents: 2 },
      });
      mocks.docFindMany.mockResolvedValueOnce([{ chunkCount: 30 }]);
      mocks.faqCount.mockResolvedValueOnce(1);

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1');
      await GET(req, { params: Promise.resolve({ id: 'kb_1' }) });

      expect(mocks.docFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            knowledgeBaseId: 'kb_1',
            deletedAt: null,
          }),
          select: { chunkCount: true },
        })
      );
      expect(mocks.faqCount).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ knowledgeBaseId: 'kb_1' }),
        })
      );
    });
  });

  describe('PATCH /api/knowledge-bases/[id]', () => {
    it('跨用户更新他人知识库返回 404', async () => {
      mocks.kbFindUnique.mockResolvedValueOnce({
        id: 'kb_other',
        userId: 'user_other',
      });

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_other', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '改名' }),
      });
      const res = await PATCH(req, { params: Promise.resolve({ id: 'kb_other' }) });

      expect(res.status).toBe(404);
      expect(mocks.kbUpdate).not.toHaveBeenCalled();
    });

    it('支持重命名与更新描述', async () => {
      mocks.kbFindUnique.mockResolvedValueOnce({
        id: 'kb_1',
        userId: 'user_1',
        name: '原名称',
      });
      mocks.kbUpdate.mockResolvedValueOnce({
        id: 'kb_1',
        userId: 'user_1',
        name: '新名称',
        description: '新描述',
        status: 'active',
      });

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '新名称', description: '新描述' }),
      });
      const res = await PATCH(req, { params: Promise.resolve({ id: 'kb_1' }) });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.knowledgeBase.name).toBe('新名称');
      expect(mocks.kbUpdate).toHaveBeenCalledWith({
        where: { id: 'kb_1' },
        data: { name: '新名称', description: '新描述' },
      });
    });

    it('支持将知识库归档 (status=archived)', async () => {
      mocks.kbFindUnique.mockResolvedValueOnce({
        id: 'kb_1',
        userId: 'user_1',
        status: 'active',
      });
      mocks.kbUpdate.mockResolvedValueOnce({
        id: 'kb_1',
        userId: 'user_1',
        status: 'archived',
      });

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'archived' }),
      });
      const res = await PATCH(req, { params: Promise.resolve({ id: 'kb_1' }) });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.knowledgeBase.status).toBe('archived');
      expect(mocks.kbUpdate).toHaveBeenCalledWith({
        where: { id: 'kb_1' },
        data: { status: 'archived' },
      });
    });
  });

  describe('DELETE /api/knowledge-bases/[id]', () => {
    it('跨用户删除他人知识库返回 404', async () => {
      mocks.queryRaw.mockResolvedValueOnce([]);

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_other', {
        method: 'DELETE',
      });
      const res = await DELETE(req, { params: Promise.resolve({ id: 'kb_other' }) });

      expect(res.status).toBe(404);
      expect(mocks.kbDelete).not.toHaveBeenCalled();
    });

    it('正常删除属于自己的知识库', async () => {
      mocks.queryRaw.mockResolvedValueOnce([{ id: 'kb_1' }]);
      mocks.docFindMany.mockResolvedValueOnce([]);
      mocks.kbDelete.mockResolvedValueOnce({ id: 'kb_1' });

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1', {
        method: 'DELETE',
      });
      const res = await DELETE(req, { params: Promise.resolve({ id: 'kb_1' }) });

      expect(res.status).toBe(200);
      expect(mocks.kbDelete).toHaveBeenCalledWith({
        where: { id: 'kb_1' },
      });
    });

    it('删除时回收该库文档的存储资产：源资产与衍生正文都被清除', async () => {
      mocks.queryRaw.mockResolvedValueOnce([{ id: 'kb_1' }]);
      mocks.docFindMany.mockResolvedValueOnce([
        {
          id: 'doc_docx',
          sourceType: 'file',
          storageKey: 'docs/user_1/doc_docx/v1/manual.docx',
        },
      ]);
      mocks.kbDelete.mockResolvedValueOnce({ id: 'kb_1' });

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1', {
        method: 'DELETE',
      });
      const res = await DELETE(req, { params: Promise.resolve({ id: 'kb_1' }) });

      expect(res.status).toBe(200);
      expect(mocks.storageDelete).toHaveBeenCalledWith('docs/user_1/doc_docx/v1/manual.docx');
      expect(mocks.storageDelete).toHaveBeenCalledWith('docs/user_1/doc_docx/v1/content.md');
      expect(mocks.storageDelete).toHaveBeenCalledTimes(2);
    });

    it('事务内行锁并查文档算键、再删库行、提交后再回收存储资产', async () => {
      mocks.queryRaw.mockResolvedValueOnce([{ id: 'kb_1' }]);
      mocks.docFindMany.mockResolvedValueOnce([
        {
          id: 'doc_md',
          sourceType: 'file',
          storageKey: 'docs/user_1/doc_md/v1/notes.md',
        },
      ]);
      mocks.kbDelete.mockResolvedValueOnce({ id: 'kb_1' });

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1', {
        method: 'DELETE',
      });
      await DELETE(req, { params: Promise.resolve({ id: 'kb_1' }) });

      expect(mocks.transaction).toHaveBeenCalledTimes(1);
      const [sqlStrings, ...sqlParams] = mocks.queryRaw.mock.calls[0];
      expect(sqlStrings.join(' ')).toContain('knowledge_bases');
      expect(sqlStrings.join(' ')).toContain('FOR UPDATE');
      expect(sqlParams).toEqual(['kb_1', 'user_1']);
      expect(mocks.queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.docFindMany.mock.invocationCallOrder[0]
      );
      expect(mocks.docFindMany.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.kbDelete.mock.invocationCallOrder[0]
      );
      expect(mocks.kbDelete.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.storageDelete.mock.invocationCallOrder[0]
      );
    });

    it('数据库删除知识库失败时返回 500 且不销毁任何对象存储原件', async () => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      mocks.queryRaw.mockResolvedValueOnce([{ id: 'kb_1' }]);
      mocks.docFindMany.mockResolvedValueOnce([
        {
          id: 'doc_docx',
          sourceType: 'file',
          storageKey: 'docs/user_1/doc_docx/v1/manual.docx',
        },
      ]);
      mocks.kbDelete.mockRejectedValueOnce(new Error('数据库连接超时'));

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1', {
        method: 'DELETE',
      });
      const res = await DELETE(req, { params: Promise.resolve({ id: 'kb_1' }) });

      expect(res.status).toBe(500);
      expect(mocks.storageDelete).not.toHaveBeenCalled();
      expect(mocks.storageFactoryCalls).toBe(0);
      consoleErrorSpy.mockRestore();
    });

    it('并发重复删除触发 Prisma P2025 时返回 404 且不销毁对象存储', async () => {
      mocks.queryRaw.mockResolvedValueOnce([{ id: 'kb_1' }]);
      mocks.docFindMany.mockResolvedValueOnce([
        {
          id: 'doc_1',
          sourceType: 'file',
          storageKey: 'docs/user_1/doc_1/v1/a.pdf',
        },
      ]);
      mocks.kbDelete.mockRejectedValueOnce(
        Object.assign(new Error('Record to delete does not exist.'), { code: 'P2025' })
      );

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1', {
        method: 'DELETE',
      });
      const res = await DELETE(req, { params: Promise.resolve({ id: 'kb_1' }) });

      expect(res.status).toBe(404);
      expect(mocks.storageDelete).not.toHaveBeenCalled();
      expect(mocks.storageFactoryCalls).toBe(0);
    });

    it('Markdown 文档不产生衍生正文键（只回收源资产）', async () => {
      mocks.queryRaw.mockResolvedValueOnce([{ id: 'kb_1' }]);
      mocks.docFindMany.mockResolvedValueOnce([
        {
          id: 'doc_md',
          sourceType: 'file',
          storageKey: 'docs/user_1/doc_md/v1/notes.md',
        },
      ]);
      mocks.kbDelete.mockResolvedValueOnce({ id: 'kb_1' });

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1', {
        method: 'DELETE',
      });
      await DELETE(req, { params: Promise.resolve({ id: 'kb_1' }) });

      expect(mocks.storageDelete).toHaveBeenCalledTimes(1);
      expect(mocks.storageDelete).toHaveBeenCalledWith('docs/user_1/doc_md/v1/notes.md');
    });

    it('已软删文档的存储原件同样被回收（回收范围含软删文档）', async () => {
      mocks.queryRaw.mockResolvedValueOnce([{ id: 'kb_1' }]);
      mocks.docFindMany.mockResolvedValueOnce([
        {
          id: 'doc_deleted',
          sourceType: 'file',
          storageKey: 'docs/user_1/doc_deleted/v1/old.pdf',
          deletedAt: new Date(),
        },
      ]);
      mocks.kbDelete.mockResolvedValueOnce({ id: 'kb_1' });

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1', {
        method: 'DELETE',
      });
      await DELETE(req, { params: Promise.resolve({ id: 'kb_1' }) });

      expect(mocks.storageDelete).toHaveBeenCalledWith('docs/user_1/doc_deleted/v1/old.pdf');
      // where 精确匹配：一旦加上 deletedAt 过滤（漏回收软删文档原件），此断言必须失败
      expect(mocks.docFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { knowledgeBaseId: 'kb_1', userId: 'user_1' },
          select: { sourceType: true, storageKey: true, metadata: true },
        })
      );
    });
    it('全部回收成功时不产生残留告警日志', async () => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      mocks.queryRaw.mockResolvedValueOnce([{ id: 'kb_1' }]);
      mocks.docFindMany.mockResolvedValueOnce([
        {
          id: 'doc_ok',
          sourceType: 'file',
          storageKey: 'docs/user_1/doc_ok/v1/a.pdf',
        },
      ]);
      mocks.kbDelete.mockResolvedValueOnce({ id: 'kb_1' });

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1', {
        method: 'DELETE',
      });
      const res = await DELETE(req, { params: Promise.resolve({ id: 'kb_1' }) });

      expect(res.status).toBe(200);
      expect(consoleErrorSpy).not.toHaveBeenCalled();
      consoleErrorSpy.mockRestore();
    });

    it('删除无文档的知识库不依赖存储可用性（空库无需初始化存储客户端）', async () => {
      mocks.queryRaw.mockResolvedValueOnce([{ id: 'kb_empty' }]);
      mocks.docFindMany.mockResolvedValueOnce([]);
      mocks.kbDelete.mockResolvedValueOnce({ id: 'kb_empty' });
      // 存储客户端初始化会抛错（配置缺失场景）
      mocks.storageFactoryThrows = true;

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_empty', {
        method: 'DELETE',
      });
      const res = await DELETE(req, { params: Promise.resolve({ id: 'kb_empty' }) });

      expect(res.status).toBe(200);
      expect(mocks.kbDelete).toHaveBeenCalledWith({ where: { id: 'kb_empty' } });
      expect(mocks.storageDelete).not.toHaveBeenCalled();
      // 空库没有任何待回收对象，存储客户端根本不应被初始化
      expect(mocks.storageFactoryCalls).toBe(0);
    });

    it('存储客户端初始化失败不阻断删除，全部对象记为残留', async () => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      mocks.queryRaw.mockResolvedValueOnce([{ id: 'kb_1' }]);
      mocks.docFindMany.mockResolvedValueOnce([
        {
          id: 'doc_1',
          sourceType: 'file',
          storageKey: 'docs/user_1/doc_1/v1/a.pdf',
        },
        {
          id: 'doc_2',
          sourceType: 'file',
          storageKey: 'docs/user_1/doc_2/v1/b.docx',
        },
      ]);
      mocks.kbDelete.mockResolvedValueOnce({ id: 'kb_1' });
      // 存储客户端初始化抛错（S3 缺凭据 / 本地目录不可写）
      mocks.storageFactoryThrows = true;

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1', {
        method: 'DELETE',
      });
      const res = await DELETE(req, { params: Promise.resolve({ id: 'kb_1' }) });

      // 库必须被删除（外部依赖故障不得让用户删不掉自己的库）
      expect(res.status).toBe(200);
      expect(mocks.kbDelete).toHaveBeenCalledWith({ where: { id: 'kb_1' } });
      const body = await res.json();
      // 两个待回收对象（doc_2 为 docx，另含衍生正文键）全部记为残留
      expect(body.data.reclaimedObjects).toBe(0);
      expect(body.data.residualObjects).toBe(3);
      expect(mocks.storageDelete).not.toHaveBeenCalled();
      expect(mocks.storageFactoryCalls).toBe(1);
      consoleErrorSpy.mockRestore();
    });

    it('存储回收失败不阻断删除，并回报残留数量与失败对象', async () => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      mocks.queryRaw.mockResolvedValueOnce([{ id: 'kb_1' }]);
      mocks.docFindMany.mockResolvedValueOnce([
        {
          id: 'doc_ok_1',
          sourceType: 'file',
          storageKey: 'docs/user_1/doc_ok_1/v1/a.pdf',
        },
        {
          id: 'doc_ok_2',
          sourceType: 'file',
          storageKey: 'docs/user_1/doc_ok_2/v1/b.pdf',
        },
        {
          id: 'doc_fail',
          sourceType: 'file',
          storageKey: 'docs/user_1/doc_fail/v1/c.pdf',
        },
      ]);
      mocks.storageDelete
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('存储服务不可用'));
      mocks.kbDelete.mockResolvedValueOnce({ id: 'kb_1' });

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1', {
        method: 'DELETE',
      });
      const res = await DELETE(req, { params: Promise.resolve({ id: 'kb_1' }) });

      expect(res.status).toBe(200);
      expect(mocks.kbDelete).toHaveBeenCalledWith({ where: { id: 'kb_1' } });
      const body = await res.json();
      expect(body.data.reclaimedObjects).toBe(2);
      expect(body.data.residualObjects).toBe(1);
      // 残留记录必须点名未回收的对象，便于运维定位
      expect(consoleErrorSpy).toHaveBeenCalled();
      const logged = consoleErrorSpy.mock.calls.flat().map((arg) =>
        typeof arg === 'string' ? arg : JSON.stringify(arg)
      ).join(' ');
      expect(logged).toContain('docs/user_1/doc_fail/v1/c.pdf');
      consoleErrorSpy.mockRestore();
    });

    it('删除知识库时一并回收文档 metadata.storedAssetKeys 中的持久化配图', async () => {
      mocks.queryRaw.mockResolvedValueOnce([{ id: 'kb_1' }]);
      mocks.docFindMany.mockResolvedValueOnce([
        {
          id: 'doc_wx',
          sourceType: 'url',
          storageKey: 'docs/user_1/url-wx/v1/content.md',
          metadata: {
            storedAssetKeys: ['docs/user_1/url-wx/v1/assets/img-1-12345678.png'],
          },
        },
      ]);
      mocks.storageDelete.mockResolvedValue(undefined);
      mocks.kbDelete.mockResolvedValueOnce({ id: 'kb_1' });

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1', {
        method: 'DELETE',
      });
      const res = await DELETE(req, { params: Promise.resolve({ id: 'kb_1' }) });

      expect(res.status).toBe(200);
      expect(mocks.storageDelete).toHaveBeenCalledWith('docs/user_1/url-wx/v1/content.md');
      expect(mocks.storageDelete).toHaveBeenCalledWith(
        'docs/user_1/url-wx/v1/assets/img-1-12345678.png'
      );
    });

    it('完整 Prisma 客户端下走失效删库原语并执行持久化回收队列返回 reclaimTaskCount', async () => {
      mocks.enableInvalidationTx = true;
      mocks.deleteKbInvalidation.mockResolvedValueOnce({
        knowledgeBaseId: 'kb_1',
        deletedDocumentCount: 1,
        deletedFaqCount: 1,
        reclaimTaskCount: 2,
        reclaimTaskIds: ['task_1', 'task_2'],
        removedInKbDependencyCount: 1,
        invalidatedDependencyCount: 2,
      });
      mocks.drainReclaimTasks.mockResolvedValueOnce({
        scanned: 2,
        reclaimed: 2,
        skippedReferenced: 0,
        failed: 0,
        exhausted: 0,
      });

      const req = new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1', {
        method: 'DELETE',
      });
      const res = await DELETE(req, { params: Promise.resolve({ id: 'kb_1' }) });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data).toMatchObject({
        knowledgeBaseId: 'kb_1',
        reclaimedObjects: 2,
        residualObjects: 0,
        reclaimTaskCount: 2,
      });
      expect(mocks.deleteKbInvalidation).toHaveBeenCalledTimes(1);
      expect(mocks.drainReclaimTasks).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user_1',
          taskIds: ['task_1', 'task_2'],
        })
      );
    });

    it('失效删库原语返回空 reclaimTaskIds 时不调用 drainStorageReclaimTasks', async () => {
      mocks.enableInvalidationTx = true;
      mocks.deleteKbInvalidation.mockResolvedValueOnce({
        knowledgeBaseId: 'kb_1',
        deletedDocumentCount: 0,
        deletedFaqCount: 0,
        reclaimTaskCount: 0,
        reclaimTaskIds: [],
        removedInKbDependencyCount: 0,
        invalidatedDependencyCount: 0,
      });

      const res = await DELETE(
        new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1', { method: 'DELETE' }),
        { params: Promise.resolve({ id: 'kb_1' }) }
      );
      expect(res.status).toBe(200);
      expect(mocks.drainReclaimTasks).not.toHaveBeenCalled();
    });
  });
});
