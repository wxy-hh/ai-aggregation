import { describe, it, expect, vi } from 'vitest';
import { cases, documents, matches, percentile } from '../kb-audit/cases';
import { sanitizeTraceData } from '../runner';

// 只替换 I/O，执行真实 POST 的校验、事务编排和队列异常分支。
const io = vi.hoisted(() => ({
  upload: vi.fn(),
  delete: vi.fn(),
  add: vi.fn(),
  update: vi.fn(),
  createTask: vi.fn(),
  findDispatchIntentByRequestKey: vi.fn(),
  markDispatchQueued: vi.fn(),
  submitDocumentReuploadVersionInTransaction: vi.fn(),
  createDocumentVersionInTransaction: vi.fn(),
  createDispatchIntentInTransaction: vi.fn(),
  countActiveServingChunksByUser: vi.fn(),
}));
vi.mock('@/lib/auth/get-current-user', () => ({ getCurrentUser: async () => ({ id: 'bench' }) }));
vi.mock('@/lib/auth/errors', () => ({ AuthError: class extends Error {} }));
vi.mock('@/lib/api/responses', () => ({
  ErrorCode: { INVALID_REQUEST: 'INVALID_REQUEST' },
  createSuccessResponse: (data: unknown, message: string, status: number) =>
    Response.json({ success: true, data, message }, { status }),
  createErrorResponse: (error: string, code: string, status: number, details?: unknown) =>
    Response.json({ success: false, error, code, details }, { status }),
  ApiError: {
    badRequest: (error: string) => Response.json({ success: false, error }, { status: 400 }),
    notFound: (error: string) => Response.json({ success: false, error }, { status: 404 }),
    tooManyRequests: (error: string) => Response.json({ success: false, error }, { status: 429 }),
    internalError: () => Response.json({ success: false }, { status: 500 }),
  },
  handleAuthError: vi.fn(),
}));
vi.mock('@/lib/rag/storage-reclaim', () => ({
  reclaimDocumentStorageAssets: vi.fn(),
  drainPendingReclaimTasksSafe: vi.fn(),
}));
vi.mock('../../../packages/storage/src/index', () => ({
  createStorageProvider: () => ({ upload: io.upload, delete: io.delete }),
}));
vi.mock('../../../packages/queue/src/index', () => ({ ragIndexQueue: { add: io.add } }));
vi.mock('../../../packages/db/src/index', () => {
  class DocumentVersionConflictError extends Error {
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
  }
  class DocumentCapacityExceededError extends Error {}
  class DocumentUnavailableError extends Error {}
  return {
    DocumentVersionConflictError,
    DocumentCapacityExceededError,
    DocumentUnavailableError,
    findDispatchIntentByRequestKey: io.findDispatchIntentByRequestKey,
    findLatestDispatchIntentsByDocumentIds: vi.fn(async () => []),
    markDispatchQueued: io.markDispatchQueued,
    createDocumentVersionInTransaction: io.createDocumentVersionInTransaction,
    findLatestDocumentVersionsByDocumentIds: vi.fn(async () => []),
    submitDocumentReuploadVersionInTransaction: io.submitDocumentReuploadVersionInTransaction,
    createDispatchIntentInTransaction: io.createDispatchIntentInTransaction,
    countActiveServingChunksByUser: io.countActiveServingChunksByUser,
    batchDeleteDocumentsWithInvalidationInTransaction: vi.fn(),
    prisma: {
      knowledgeBase: { findUnique: async () => ({ id: 'kb', userId: 'bench', status: 'active' }) },
      document: { findFirst: async () => ({ id: 'sample', version: 1, servingVersion: 1 }) },
      documentChunk: { count: async () => 1 },
      task: { findUnique: async () => null },
      $transaction: async (work: Function) =>
        work({ document: { update: io.update }, task: { create: io.createTask } }),
    },
  };
});

async function upload(id: string, expectedVersion = 1) {
  const { POST } =
    await import('../../../apps/web/src/app/api/knowledge-bases/[id]/documents/route');
  const data = new FormData();
  data.append('file', new Blob([id]), 'sample.md');
  data.append('requestId', id);
  data.append('expectedVersion', String(expectedVersion));
  const request = new Request('http://localhost/upload', { method: 'POST', body: data });
  return POST(request as Parameters<typeof POST>[0], { params: Promise.resolve({ id: 'kb' }) });
}

describe('对话与知识库基线', () => {
  it('五类各五题，综合题必须有两个独立文档，金标能追到源文件', () => {
    expect(cases).toHaveLength(25);
    for (const group of ['结构', '查证', '综合', '冲突', '拒答'])
      expect(cases.filter((c) => c.group === group)).toHaveLength(5);
    for (const item of cases) {
      expect(new Set(item.facts.map((f) => f[0])).size).toBe(
        item.group === '综合' ? 2 : item.group === '拒答' ? 0 : 1
      );
      for (const [name, marker] of item.facts)
        expect(documents.find((d) => d.name === name)?.text).toContain(marker);
    }
  });
  it('同名旧文档不能得分，P95 取最近秩，空样本不当零', () => {
    const fact = cases[15].facts[0];
    expect(matches(fact, { documentName: fact[0], documentVersion: 1, content: fact[1] })).toBe(
      false
    );
    expect(percentile(Array.from({ length: 25 }, (_, i) => i + 1))).toBe(24);
    expect(percentile([])).toBeNull();
    expect(sanitizeTraceData({ query: '班次', answer: '资料不足' })).toEqual({
      query: '班次',
      answer: '资料不足',
    });
  });
  it('并发重传同一文档仅一个胜者推进 v2，冲突方返回 409 并清理孤儿对象', async () => {
    vi.clearAllMocks();
    io.findDispatchIntentByRequestKey.mockResolvedValue(null);
    io.countActiveServingChunksByUser.mockResolvedValue(1);
    io.delete.mockResolvedValue(undefined);
    io.add.mockResolvedValue(undefined);
    io.markDispatchQueued.mockResolvedValue({
      intent: { documentVersion: 2, deliveryStage: 'queued' },
    });
    const dbMod = await import('../../../packages/db/src/index');
    let claimed = false;
    io.submitDocumentReuploadVersionInTransaction.mockImplementation(async () => {
      if (claimed) {
        throw new dbMod.DocumentVersionConflictError('sample', 1, 2, 1, '版本冲突，请刷新后重试');
      }
      claimed = true;
      return {
        document: {
          id: 'sample',
          version: 2,
          servingVersion: 1,
          servingChunkCount: 1,
          chunkCount: 1,
          status: 'ready',
        },
        documentVersion: { version: 2, status: 'pending' },
        dispatchIntent: { documentVersion: 2, deliveryStage: 'received' },
      };
    });
    const responses = await Promise.all([upload('first', 1), upload('second', 1)]);
    expect(responses.map((r) => r.status).sort()).toEqual([202, 409]);
    expect(io.upload).toHaveBeenCalledTimes(2);
    expect(io.delete).toHaveBeenCalledTimes(1);
    expect(io.add).toHaveBeenCalledTimes(1);
    expect(io.markDispatchQueued).toHaveBeenCalledTimes(1);
  });
  it('入队故障保护：保持 received 并返回 202「文档已接收，等待投递」，绝不虚报已加入排队', async () => {
    vi.clearAllMocks();
    io.findDispatchIntentByRequestKey.mockResolvedValue(null);
    io.countActiveServingChunksByUser.mockResolvedValue(1);
    io.submitDocumentReuploadVersionInTransaction.mockResolvedValue({
      document: {
        id: 'sample',
        version: 2,
        servingVersion: 1,
        servingChunkCount: 1,
        chunkCount: 1,
        status: 'ready',
      },
      documentVersion: { version: 2, status: 'pending' },
      dispatchIntent: { documentVersion: 2, deliveryStage: 'received' },
    });
    io.add.mockRejectedValueOnce(new Error('注入入队失败'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await upload('fail', 1);
      expect(response.status).toBe(202);
      const json = await response.json();
      expect(json.message).toBe('文档已接收，等待投递');
      expect(json.message).not.toContain('已加入排队队列');
      expect(json.data.document.deliveryStage).toBe('received');
      expect(io.markDispatchQueued).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});
