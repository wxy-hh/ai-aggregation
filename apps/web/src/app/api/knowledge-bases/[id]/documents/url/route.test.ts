import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { buildUrlStorageKey } from '@repo/shared';

const mocks = vi.hoisted(() => ({
  currentUser: { id: 'user_1', username: 'testuser' },
  kbFindUnique: vi.fn(),
  docCount: vi.fn(),
  docFindFirst: vi.fn(),
  docCreate: vi.fn(),
  dispatchFindByRequestKey: vi.fn(),
  dispatchFindLatestByDocIds: vi.fn(),
  dispatchCreateInTx: vi.fn(),
  dispatchMarkQueued: vi.fn(),
  queueAdd: vi.fn(),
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
    document: {
      count: mocks.docCount,
      findFirst: mocks.docFindFirst,
      create: mocks.docCreate,
    },
    $transaction: vi.fn(async (callback: any) => {
      if (typeof callback === 'function') {
        return callback({
          document: {
            create: mocks.docCreate,
          },
          documentDispatchIntent: {
            create: mocks.dispatchCreateInTx,
          },
        });
      }
      return Promise.all(callback);
    }),
  },
  createDispatchIntentInTransaction: mocks.dispatchCreateInTx,
  findDispatchIntentByRequestKey: mocks.dispatchFindByRequestKey,
  findLatestDispatchIntentsByDocumentIds: mocks.dispatchFindLatestByDocIds,
  markDispatchQueued: mocks.dispatchMarkQueued,
}));

vi.mock('@repo/queue', () => ({
  ragIndexQueue: {
    add: mocks.queueAdd,
  },
  JOB_NAMES: {
    RAG_INDEX: 'rag-index',
  },
}));

import { POST } from './route';

describe('POST /api/knowledge-bases/[id]/documents/url (TC04: 外链批量录入 API)', () => {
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
    mocks.docCount.mockResolvedValue(10);
    mocks.docFindFirst.mockResolvedValue(null);
    mocks.docCreate.mockImplementation(async ({ data }: any) => ({
      id: `doc_${Math.random().toString(36).slice(2, 8)}`,
      ...data,
      createdAt: new Date(),
      updatedAt: new Date(),
    }));
    mocks.dispatchFindByRequestKey.mockResolvedValue(null);
    mocks.dispatchFindLatestByDocIds.mockResolvedValue(new Map());
    mocks.dispatchCreateInTx.mockImplementation(async (_tx: any, input: any) => ({
      id: `intent_${input.documentId}`,
      ...input,
      deliveryStage: 'received',
      isFatal: false,
      attemptCount: 0,
      maxAttempts: 3,
      nextRetryAt: null,
      lastError: null,
    }));
    mocks.dispatchMarkQueued.mockImplementation(async (params: any) => ({
      updated: true,
      intent: {
        documentId: params.documentId,
        documentVersion: params.documentVersion,
        deliveryStage: 'queued',
        isFatal: false,
        attemptCount: 0,
        maxAttempts: 3,
        nextRetryAt: null,
        lastError: null,
      },
    }));
    mocks.queueAdd.mockResolvedValue({ id: 'job_ok' });
  });

  it('断言 1: 未登录返回 401，非本人知识库返回 404', async () => {
    // 1. 未登录
    mocks.currentUser = null as any;
    const req1 = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/url', {
      method: 'POST',
      body: JSON.stringify({ urls: ['https://example.com/1'] }),
    });
    const res1 = await POST(req1, routeContext);
    expect(res1.status).toBe(401);

    // 2. 知识库不存在或属于他人
    mocks.currentUser = { id: 'user_1', username: 'testuser' };
    mocks.kbFindUnique.mockResolvedValue(null);
    const req2 = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/url', {
      method: 'POST',
      body: JSON.stringify({ urls: ['https://example.com/1'] }),
    });
    const res2 = await POST(req2, routeContext);
    expect(res2.status).toBe(404);
  });

  it('断言 2: 提交空数组、超过 10 个 URL 或包含内网 IP 的 URL 时返回 400 校验错误', async () => {
    // 空数组
    const reqEmpty = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/url', {
      method: 'POST',
      body: JSON.stringify({ urls: [] }),
    });
    const resEmpty = await POST(reqEmpty, routeContext);
    expect(resEmpty.status).toBe(400);
    const jsonEmpty = await resEmpty.json();
    expect(jsonEmpty.error).toContain('至少提供一个');

    // 超过 10 个
    const urls11 = Array.from({ length: 11 }, (_, i) => `https://example.com/page-${i}`);
    const reqOver = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/url', {
      method: 'POST',
      body: JSON.stringify({ urls: urls11 }),
    });
    const resOver = await POST(reqOver, routeContext);
    expect(resOver.status).toBe(400);
    const jsonOver = await resOver.json();
    expect(jsonOver.error).toContain('最多允许导入 10 个');

    // 全部为内网 IP（0 条合法）时返回 400
    const reqSsrf = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/url', {
      method: 'POST',
      body: JSON.stringify({ urls: ['http://127.0.0.1:8080/admin'] }),
    });
    const resSsrf = await POST(reqSsrf, routeContext);
    expect(resSsrf.status).toBe(400);
    const jsonSsrf = await resSsrf.json();
    expect(jsonSsrf.error).toContain('内部私有网络');
  });

  it('断言 3: 当知识库已有文档数加上新增 URL 数量超过 50 篇时，返回 429 配额错误', async () => {
    mocks.docCount.mockResolvedValue(48); // 已有 48 篇
    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/url', {
      method: 'POST',
      body: JSON.stringify({
        urls: [
          'https://example.com/1',
          'https://example.com/2',
          'https://example.com/3', // 总计 48 + 3 = 51 > 50
        ],
      }),
    });
    const res = await POST(req, routeContext);
    expect(res.status).toBe(429);
    const json = await res.json();
    expect(json.error).toContain('上限');
  });

  it('断言 4: 提交合法的 1~10 个外网 URL 时返回 202 Accepted，DB 插入且入队', async () => {
    mocks.docCount.mockResolvedValue(10);
    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/url', {
      method: 'POST',
      body: JSON.stringify({
        urls: [
          'https://mp.weixin.qq.com/s/article_abc',
          'https://example.com/blog/arch',
        ],
      }),
    });
    const res = await POST(req, routeContext);
    expect(res.status).toBe(202);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.documents.length).toBe(2);

    // 数据库插入断言
    expect(mocks.docCreate).toHaveBeenCalledTimes(2);
    expect(mocks.docCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          knowledgeBaseId: 'kb_1',
          userId: 'user_1',
          sourceType: 'url',
          status: 'pending',
        }),
      })
    );

    // 队列投递断言
    expect(mocks.queueAdd).toHaveBeenCalledTimes(2);
    expect(mocks.queueAdd).toHaveBeenCalledWith(
      'rag-index',
      expect.objectContaining({
        knowledgeBaseId: 'kb_1',
        userId: 'user_1',
        sourceType: 'url',
      }),
      expect.any(Object)
    );
  });

  it('TC04-2 URL 导入使用共享 URL key 构造', async () => {
    // 固定调用方产生的时间与随机事实，让期望值来自共享构造器而非字符串模板
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1760000000000);
    const randomSpy = vi
      .spyOn(Math, 'random')
      .mockReturnValueOnce(0.123456789)
      .mockReturnValueOnce(0.987654321);
    // 主表创建回显传入事实，避免替身自身消耗随机序列
    mocks.docCreate.mockImplementation(async ({ data }: any) => ({ ...data }));

    try {
      const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/url', {
        method: 'POST',
        body: JSON.stringify({
          urls: ['https://example.com/arch', 'https://example.com/blog'],
        }),
      });
      const res = await POST(req, routeContext);
      expect(res.status).toBe(202);

      const expectedKeys = [
        buildUrlStorageKey({
          userId: 'user_1',
          timestamp: 1760000000000,
          randomToken: '4fzzzxjy',
        }),
        buildUrlStorageKey({
          userId: 'user_1',
          timestamp: 1760000000000,
          randomToken: 'zk00000y',
        }),
      ];

      // 主表持久化 key 与共享 URL 构造器输出完全一致
      const persistedKeys = mocks.docCreate.mock.calls.map(([arg]: any[]) => arg.data.storageKey);
      expect(persistedKeys).toEqual(expectedKeys);

      // 队列载荷沿用同一持久化 key，不另行拼装
      const queuedKeys = mocks.queueAdd.mock.calls.map(([, job]: any[]) => job.storageKey);
      expect(queuedKeys).toEqual(expectedKeys);
    } finally {
      nowSpy.mockRestore();
      randomSpy.mockRestore();
    }
  });

  it('工单 09-1: 已归档知识库拒绝导入链接并返回 409', async () => {
    mocks.kbFindUnique.mockResolvedValue({
      id: 'kb_1',
      userId: 'user_1',
      name: '已归档知识库',
      status: 'archived',
    });

    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/url', {
      method: 'POST',
      body: JSON.stringify({ urls: ['https://example.com/doc'] }),
    });
    const res = await POST(req, routeContext);
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toContain('归档');
    expect(mocks.docCreate).not.toHaveBeenCalled();
    expect(mocks.queueAdd).not.toHaveBeenCalled();
  });

  it('工单 09-2: 同批混合合法链接与非法/内网链接时返回 202，合法项正常受理入队，非法项返回 rejected 与下一步建议', async () => {
    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/url', {
      method: 'POST',
      body: JSON.stringify({
        urls: [
          'https://example.com/valid',
          'http://127.0.0.1:8080/admin',
          'ftp://example.com/file.txt',
          '   ',
        ],
      }),
    });
    const res = await POST(req, routeContext);
    expect(res.status).toBe(202);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.documents).toHaveLength(1);
    expect(json.data.summary).toEqual({
      total: 4,
      queued: 1,
      received: 0,
      reused: 0,
      rejected: 3,
      failed: 0,
    });

    expect(json.data.items).toHaveLength(4);
    expect(json.data.items[0]).toMatchObject({
      url: 'https://example.com/valid',
      status: 'queued',
      deliveryStage: 'queued',
      searchable: false,
    });
    expect(json.data.items[1]).toMatchObject({
      url: 'http://127.0.0.1:8080/admin',
      status: 'rejected',
      error: expect.stringContaining('内部私有网络'),
      nextAction: expect.stringContaining('HTTP/HTTPS'),
    });
    expect(json.data.items[2]).toMatchObject({
      url: 'ftp://example.com/file.txt',
      status: 'rejected',
      error: expect.stringContaining('http/https'),
      nextAction: expect.stringContaining('HTTP/HTTPS'),
    });
    expect(json.data.items[3]).toMatchObject({
      status: 'rejected',
      error: expect.stringContaining('空'),
      nextAction: expect.stringContaining('HTTP/HTTPS'),
    });

    // 仅合法项落库和入队，且创建独立投递意图（channel=web_url，非批次共享 requestId）
    expect(mocks.docCreate).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchCreateInTx).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchCreateInTx.mock.calls[0][1]).toMatchObject({
      userId: 'user_1',
      knowledgeBaseId: 'kb_1',
      channel: 'web_url',
      contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      requestId: expect.any(String),
    });
    expect(mocks.queueAdd).toHaveBeenCalledTimes(1);
  });

  it('工单 09-3: 同批单篇入队异常时仅该篇保留 received 并提供补投提示，不中断同批其余链接入队', async () => {
    mocks.docCreate.mockImplementation(async ({ data }: any) => ({
      id: data.sourceUrl.endsWith('/a') ? 'doc_a' : 'doc_b',
      ...data,
      createdAt: new Date(),
      updatedAt: new Date(),
    }));
    mocks.queueAdd
      .mockRejectedValueOnce(new Error('Redis 临时超时'))
      .mockResolvedValueOnce({ id: 'job_b' });

    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/url', {
      method: 'POST',
      body: JSON.stringify({
        batchRequestId: 'batch_001',
        urls: ['https://example.com/a', 'https://example.com/b'],
      }),
    });
    const res = await POST(req, routeContext);
    expect(res.status).toBe(202);
    const json = await res.json();
    expect(json.data.summary).toEqual({
      total: 2,
      queued: 1,
      received: 1,
      reused: 0,
      rejected: 0,
      failed: 0,
    });
    expect(json.data.items[0]).toMatchObject({
      url: 'https://example.com/a',
      status: 'received',
      deliveryStage: 'received',
      searchable: false,
      nextAction: expect.stringContaining('等待后台补投'),
    });
    expect(json.data.items[1]).toMatchObject({
      url: 'https://example.com/b',
      status: 'queued',
      deliveryStage: 'queued',
      searchable: false,
    });
    // 两篇使用彼此独立的 requestId（严禁共享 batchRequestId）
    const reqIdA = mocks.dispatchCreateInTx.mock.calls[0][1].requestId;
    const reqIdB = mocks.dispatchCreateInTx.mock.calls[1][1].requestId;
    expect(reqIdA).toBeTruthy();
    expect(reqIdB).toBeTruthy();
    expect(reqIdA).not.toBe(reqIdB);
    expect(reqIdA).not.toBe('batch_001');
    expect(reqIdB).not.toBe('batch_001');
    // 仅第 2 篇入队成功才调 markDispatchQueued
    expect(mocks.dispatchMarkQueued).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchMarkQueued).toHaveBeenCalledWith({
      documentId: 'doc_b',
      documentVersion: 1,
    });
  });

  it('工单 09-4: 重试整批时已就绪/排队项复用原记录不重复建档，received/failed 项对原记录补发入队不新建第二份文档', async () => {
    const readyDoc = {
      id: 'doc_ready',
      knowledgeBaseId: 'kb_1',
      userId: 'user_1',
      name: 'example.com/ready',
      storageKey: 'docs/user_1/url-ready/v1/content.md',
      status: 'ready',
      version: 1,
      sourceType: 'url',
      sourceUrl: 'https://example.com/ready',
    };
    const lostAckDoc = {
      id: 'doc_lost',
      knowledgeBaseId: 'kb_1',
      userId: 'user_1',
      name: 'example.com/lost',
      storageKey: 'docs/user_1/url-lost/v1/content.md',
      status: 'pending',
      version: 1,
      sourceType: 'url',
      sourceUrl: 'https://example.com/lost',
    };
    const failedDoc = {
      id: 'doc_failed',
      knowledgeBaseId: 'kb_1',
      userId: 'user_1',
      name: 'example.com/fail',
      storageKey: 'docs/user_1/url-fail/v1/content.md',
      status: 'failed',
      version: 1,
      sourceType: 'url',
      sourceUrl: 'https://example.com/fail',
    };

    mocks.dispatchFindByRequestKey.mockImplementation(async ({ requestId }: any) => {
      if (requestId === 'item_ready') {
        return {
          documentId: readyDoc.id,
          documentVersion: 1,
          deliveryStage: 'ready',
          isFatal: false,
          document: readyDoc,
        };
      }
      if (requestId === 'item_lost') {
        return {
          documentId: lostAckDoc.id,
          documentVersion: 1,
          deliveryStage: 'received',
          isFatal: false,
          document: lostAckDoc,
        };
      }
      if (requestId === 'item_failed') {
        return {
          documentId: failedDoc.id,
          documentVersion: 1,
          deliveryStage: 'failed',
          isFatal: false,
          document: failedDoc,
        };
      }
      return null;
    });

    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/url', {
      method: 'POST',
      body: JSON.stringify({
        batchRequestId: 'batch_retry',
        items: [
          { url: 'https://example.com/ready', itemRequestId: 'item_ready' },
          { url: 'https://example.com/lost', itemRequestId: 'item_lost' },
          { url: 'https://example.com/fail', itemRequestId: 'item_failed' },
        ],
      }),
    });

    const res = await POST(req, routeContext);
    expect(res.status).toBe(202);
    const json = await res.json();

    // 全程零新建文档，零新建投递意图
    expect(mocks.docCreate).not.toHaveBeenCalled();
    expect(mocks.dispatchCreateInTx).not.toHaveBeenCalled();

    // 仅对 received 与可重试 failed 项补发入队，ready 项不重复入队
    expect(mocks.queueAdd).toHaveBeenCalledTimes(2);
    const queuedDocIds = mocks.queueAdd.mock.calls.map(([, payload]: any[]) => payload.documentId);
    expect(queuedDocIds).toEqual(['doc_lost', 'doc_failed']);

    expect(json.data.summary).toEqual({
      total: 3,
      queued: 2,
      received: 0,
      reused: 1,
      rejected: 0,
      failed: 0,
    });
    expect(json.data.items[0]).toMatchObject({
      documentId: 'doc_ready',
      status: 'reused',
      deliveryStage: 'ready',
      searchable: true,
    });
    expect(json.data.items[1]).toMatchObject({
      documentId: 'doc_lost',
      status: 'queued',
      deliveryStage: 'queued',
      retried: true,
    });
    expect(json.data.items[2]).toMatchObject({
      documentId: 'doc_failed',
      status: 'queued',
      deliveryStage: 'queued',
      retried: true,
    });
  });

  it('工单 09-5: 混合批次部分超容量时，复用/可容纳新项继续处理，超额新项返回 rejected 与下一步建议', async () => {
    mocks.docCount.mockResolvedValue(49); // 仅剩 1 个新文档配额
    const existingDoc = {
      id: 'doc_exist',
      knowledgeBaseId: 'kb_1',
      userId: 'user_1',
      name: 'example.com/exist',
      storageKey: 'docs/user_1/url-exist/v1/content.md',
      status: 'ready',
      version: 1,
      sourceType: 'url',
      sourceUrl: 'https://example.com/exist',
    };
    mocks.docFindFirst.mockImplementation(async ({ where }: any) => {
      if (where.sourceUrl === 'https://example.com/exist') return existingDoc;
      return null;
    });
    mocks.dispatchFindLatestByDocIds.mockResolvedValue(
      new Map([['doc_exist', { documentId: 'doc_exist', documentVersion: 1, deliveryStage: 'ready', isFatal: false }]])
    );

    const req = new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/url', {
      method: 'POST',
      body: JSON.stringify({
        urls: [
          'https://example.com/exist',
          'https://example.com/new-1',
          'https://example.com/new-2',
        ],
      }),
    });
    const res = await POST(req, routeContext);
    expect(res.status).toBe(202);
    const json = await res.json();
    expect(json.data.summary).toEqual({
      total: 3,
      queued: 1,
      received: 0,
      reused: 1,
      rejected: 1,
      failed: 0,
    });
    expect(json.data.items[0]).toMatchObject({ status: 'reused', deliveryStage: 'ready', searchable: true });
    expect(json.data.items[1]).toMatchObject({ status: 'queued', deliveryStage: 'queued' });
    expect(json.data.items[2]).toMatchObject({
      status: 'rejected',
      error: expect.stringContaining('上限'),
      nextAction: expect.any(String),
    });
    expect(mocks.docCreate).toHaveBeenCalledTimes(1);
  });

  it('已存在文档的投递意图版本与当前文档版本不一致时忽略旧意图状态且 isFatal 缺省为 false', async () => {
    mocks.docCount.mockResolvedValue(5);
    const existingDoc = {
      id: 'doc_ver_mismatch',
      knowledgeBaseId: 'kb_1',
      userId: 'user_1',
      name: 'example.com/ver',
      storageKey: 'docs/user_1/url-ver/v2/content.md',
      status: 'ready',
      version: 2,
      sourceType: 'url',
      sourceUrl: 'https://example.com/ver',
    };
    mocks.docFindFirst.mockImplementation(async ({ where }: any) => {
      if (where.sourceUrl === 'https://example.com/ver') return existingDoc;
      return null;
    });
    mocks.dispatchFindLatestByDocIds.mockResolvedValue(
      new Map([
        ['doc_ver_mismatch', { documentId: 'doc_ver_mismatch', documentVersion: 1, deliveryStage: 'processing' }],
      ])
    );

    const res = await POST(
      new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/url', {
        method: 'POST',
        body: JSON.stringify({ urls: ['https://example.com/ver'] }),
      }),
      routeContext
    );
    expect(res.status).toBe(202);
    const json = await res.json();
    // 版本不匹配的旧意图在 enrichDocument 中被忽略，文档视图保持 ready/searchable/isFatal=false
    expect(json.data.items[0].status).toBe('reused');
    expect(json.data.documents[0]).toMatchObject({
      deliveryStage: 'ready',
      searchable: true,
      isFatal: false,
    });

    // intent.documentVersion 缺省（null/undefined）时仍应采纳该意图状态
    mocks.dispatchFindLatestByDocIds.mockResolvedValue(
      new Map([
        ['doc_ver_mismatch', { documentId: 'doc_ver_mismatch', documentVersion: null, deliveryStage: 'processing' }],
      ])
    );
    const nullVerRes = await POST(
      new NextRequest('http://localhost:3000/api/knowledge-bases/kb_1/documents/url', {
        method: 'POST',
        body: JSON.stringify({ urls: ['https://example.com/ver'] }),
      }),
      routeContext
    );
    expect(nullVerRes.status).toBe(202);
    const nullVerJson = await nullVerRes.json();
    expect(nullVerJson.data.documents[0].deliveryStage).toBe('processing');
  });
});
