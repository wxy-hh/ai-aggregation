import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => {
  return {
    currentUser: { id: 'user_1', username: 'testuser' } as { id: string; username: string } | null,
    kbFindUnique: vi.fn(),
    docFindFirst: vi.fn(),
    docVersionFind: vi.fn(),
    download: vi.fn(),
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
    document: {
      findFirst: mocks.docFindFirst,
    },
  },
  findDocumentVersion: mocks.docVersionFind,
}));

vi.mock('@repo/storage', () => ({
  createStorageProvider: vi.fn(() => ({
    download: mocks.download,
    getUrl: vi.fn(),
  })),
}));

import { GET } from './route';

describe('GET /api/knowledge-bases/[id]/documents/[docId]/download (同源源资产下载)', () => {
  const routeContext = {
    params: Promise.resolve({ id: 'kb_1', docId: 'doc_1' }),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUser = { id: 'user_1', username: 'testuser' };
    mocks.kbFindUnique.mockResolvedValue({ id: 'kb_1', userId: 'user_1' });
    mocks.docFindFirst.mockResolvedValue({
      id: 'doc_1',
      knowledgeBaseId: 'kb_1',
      userId: 'user_1',
      name: '季度报告.docx',
      storageKey: 'docs/user_1/doc_1/v1/季度报告.docx',
      sourceType: 'file',
      deletedAt: null,
    });
  });

  it('TC08-7 未登录下载返回 401 且不读存储', async () => {
    mocks.currentUser = null;

    const req = new NextRequest(
      'http://localhost:3030/api/knowledge-bases/kb_1/documents/doc_1/download'
    );
    const res = await GET(req, routeContext);

    expect(res.status).toBe(401);
    expect(mocks.kbFindUnique).not.toHaveBeenCalled();
    expect(mocks.docFindFirst).not.toHaveBeenCalled();
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('TC08-8 合法下载返回原字节与 UTF-8 文件名', async () => {
    const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00]);
    mocks.download.mockResolvedValueOnce(bytes);

    const req = new NextRequest(
      'http://localhost:3030/api/knowledge-bases/kb_1/documents/doc_1/download'
    );
    const res = await GET(req, routeContext);

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );

    const disposition = res.headers.get('content-disposition') ?? '';
    expect(disposition).toContain('attachment;');
    expect(disposition).toContain("filename*=UTF-8''");
    expect(disposition).toContain(encodeURIComponent('季度报告.docx'));

    expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true);
    expect(mocks.download).toHaveBeenCalledWith('docs/user_1/doc_1/v1/季度报告.docx');
  });

  it('TC08-9 跨租户或不存在文档下载返回 404', async () => {
    mocks.kbFindUnique.mockResolvedValueOnce({ id: 'kb_1', userId: 'user_other' });

    const req = new NextRequest(
      'http://localhost:3030/api/knowledge-bases/kb_1/documents/doc_1/download'
    );
    const res = await GET(req, routeContext);

    expect(res.status).toBe(404);
    expect((await res.json()).error).toContain('知识库不存在');
    expect(mocks.download).not.toHaveBeenCalled();

    mocks.kbFindUnique.mockResolvedValueOnce({ id: 'kb_1', userId: 'user_1' });
    mocks.docFindFirst.mockResolvedValueOnce(null);

    const missingDocRes = await GET(req, routeContext);

    expect(missingDocRes.status).toBe(404);
    expect((await missingDocRes.json()).error).toContain('文档不存在');
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('未知扩展名下载使用 application/octet-stream', async () => {
    mocks.docFindFirst.mockResolvedValueOnce({
      id: 'doc_1',
      knowledgeBaseId: 'kb_1',
      userId: 'user_1',
      name: '未知归档.bin',
      storageKey: 'docs/user_1/doc_1/v1/未知归档.bin',
      sourceType: 'file',
      deletedAt: null,
    });
    mocks.download.mockResolvedValueOnce(Buffer.from([0x00, 0x01]));

    const req = new NextRequest(
      'http://localhost:3030/api/knowledge-bases/kb_1/documents/doc_1/download?path=/etc/passwd'
    );
    const res = await GET(req, routeContext);

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(mocks.download).toHaveBeenCalledWith('docs/user_1/doc_1/v1/未知归档.bin');
  });

  it('未指定 version 时优先下载 servingStorageKey 有效服务版原件', async () => {
    mocks.docFindFirst.mockResolvedValueOnce({
      id: 'doc_dual',
      knowledgeBaseId: 'kb_1',
      userId: 'user_1',
      name: '规范.md',
      storageKey: 'docs/user_1/doc_dual/v2/规范.md',
      servingVersion: 1,
      servingStorageKey: 'docs/user_1/doc_dual/v1/规范.md',
      sourceType: 'file',
      deletedAt: null,
    });
    mocks.download.mockResolvedValueOnce(Buffer.from('v1-content'));

    const req = new NextRequest(
      'http://localhost:3030/api/knowledge-bases/kb_1/documents/doc_dual/download'
    );
    const res = await GET(req, { params: Promise.resolve({ id: 'kb_1', docId: 'doc_dual' }) });
    expect(res.status).toBe(200);
    expect(mocks.download).toHaveBeenCalledWith('docs/user_1/doc_dual/v1/规范.md');
  });

  it('明确指定未就绪 ?version=2 下载返回 409 中文说明，绝不拿旧版原件冒充', async () => {
    mocks.docFindFirst.mockResolvedValueOnce({
      id: 'doc_dual',
      knowledgeBaseId: 'kb_1',
      userId: 'user_1',
      name: '规范.md',
      storageKey: 'docs/user_1/doc_dual/v2/规范.md',
      servingVersion: 1,
      servingStorageKey: 'docs/user_1/doc_dual/v1/规范.md',
      sourceType: 'file',
      deletedAt: null,
    });
    mocks.docVersionFind.mockResolvedValueOnce({
      id: 'docv_2',
      documentId: 'doc_dual',
      version: 2,
      storageKey: 'docs/user_1/doc_dual/v2/规范.md',
      status: 'processing',
      errorMessage: null,
    });

    const req = new NextRequest(
      'http://localhost:3030/api/knowledge-bases/kb_1/documents/doc_dual/download?version=2'
    );
    const res = await GET(req, { params: Promise.resolve({ id: 'kb_1', docId: 'doc_dual' }) });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain('v2');
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('归档知识库下的文档下载返回 409 中文提示，与软删除 404 区分', async () => {
    mocks.kbFindUnique.mockResolvedValueOnce({
      id: 'kb_arch',
      userId: 'user_1',
      status: 'archived',
    });

    const req = new NextRequest(
      'http://localhost:3030/api/knowledge-bases/kb_arch/documents/doc_1/download'
    );
    const res = await GET(req, { params: Promise.resolve({ id: 'kb_arch', docId: 'doc_1' }) });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain('归档');
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('软删除文档下载返回 404 且不读取对象存储', async () => {
    mocks.kbFindUnique.mockResolvedValueOnce({
      id: 'kb_1',
      userId: 'user_1',
      status: 'active',
    });
    mocks.docFindFirst.mockResolvedValueOnce(null);

    const req = new NextRequest(
      'http://localhost:3030/api/knowledge-bases/kb_1/documents/doc_deleted/download'
    );
    const res = await GET(req, {
      params: Promise.resolve({ id: 'kb_1', docId: 'doc_deleted' }),
    });
    expect(res.status).toBe(404);
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('?version=0 返回 400 而不读存储，?version=1 合法放行', async () => {
    const res0 = await GET(
      new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents/doc_1/download?version=0'),
      routeContext
    );
    expect(res0.status).toBe(400);
    expect(mocks.download).not.toHaveBeenCalled();

    mocks.docVersionFind.mockResolvedValueOnce({
      id: 'dv_1',
      documentId: 'doc_1',
      version: 1,
      storageKey: 'docs/user_1/doc_1/v1/季度报告.docx',
      status: 'ready',
      errorMessage: null,
    });
    mocks.download.mockResolvedValueOnce(Buffer.from('v1-ok'));
    const res1 = await GET(
      new NextRequest('http://localhost:3030/api/knowledge-bases/kb_1/documents/doc_1/download?version=1'),
      routeContext
    );
    expect(res1.status).toBe(200);
  });
});
