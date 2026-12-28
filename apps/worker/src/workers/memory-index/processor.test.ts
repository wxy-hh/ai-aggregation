/**
 * memory-index 处理器来源依赖隔离测试（工单 06 / ADR-0106）
 *
 * 覆盖：
 * 1. 索引前过滤命中 KnowledgeSourceDependency 的候选消息；
 * 2. 扫描既有混合旧切片（metadata.messageIds 含失效/私库依赖消息），先隔离删除并仅用允许的普通消息重建；
 * 3. 落盘前复查依赖状态，防止迟到任务写回失效或私库依赖内容。
 */

import { describe, expect, it, vi } from 'vitest';
import { processMemoryIndexJob } from './processor';

function createBaseDb(overrides: Record<string, unknown> = {}) {
  return {
    user: {
      findUnique: vi.fn().mockResolvedValue({ memorySearchEnabled: true }),
    },
    conversationMemoryChunk: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    message: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    knowledgeSourceDependency: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    ...overrides,
  } as any;
}

describe('processMemoryIndexJob 来源依赖隔离与迟到任务防护', () => {
  const dummyEmbedding = new Array(1024).fill(0.1);

  it('索引前过滤命中 KnowledgeSourceDependency 的私库候选消息，仅索引普通消息', async () => {
    const msgs = [
      { id: 'm-kb', role: 'assistant', content: '私库秘密内容', createdAt: new Date('2026-12-01T10:00:00Z') },
      { id: 'm-plain', role: 'user', content: '我喜欢蓝色', createdAt: new Date('2026-12-01T10:01:00Z') },
    ];
    const db = createBaseDb({
      message: {
        findMany: vi.fn().mockResolvedValue(msgs),
        findFirst: vi.fn().mockResolvedValue(null),
      },
      knowledgeSourceDependency: {
        findMany: vi.fn().mockImplementation(async (args: { where?: { consumerId?: { in?: string[] } } }) => {
          const ids = args?.where?.consumerId?.in ?? [];
          return ids.includes('m-kb') ? [{ consumerId: 'm-kb' }] : [];
        }),
      },
    });
    const insertChunksFn = vi.fn().mockImplementation(async (chunks: unknown[]) => chunks.length);

    const res = await processMemoryIndexJob(
      { userId: 'u-1', sessionId: 's-1' },
      {
        prismaClient: db,
        embedTextsFn: vi.fn().mockImplementation(async (texts: string[]) =>
          texts.map(() => dummyEmbedding)
        ),
        insertChunksFn,
      }
    );

    expect(res.success).toBe(true);
    expect(res.chunkCount).toBe(1);
    const inserted = insertChunksFn.mock.calls[0]?.[0] as Array<{ content: string; metadata: { messageIds: string[] } }>;
    expect(inserted[0].content).toContain('我喜欢蓝色');
    expect(inserted[0].content).not.toContain('私库秘密内容');
    expect(inserted[0].metadata.messageIds).toEqual(['m-plain']);
  });

  it('发现既有混合旧切片时先隔离删除，并仅用允许的普通消息重建', async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const allMsgs = [
      { id: 'm-plain', role: 'user', content: '普通偏好：咖啡不加糖', createdAt: new Date('2026-12-01T10:00:00Z') },
      { id: 'm-kb', role: 'assistant', content: '已删资料 A 的结论', createdAt: new Date('2026-12-01T10:01:00Z') },
    ];
    const existingMixedChunks = [
      {
        id: 'chunk-mixed-1',
        chunkIndex: 0,
        messageId: 'm-kb',
        metadata: {
          lastIndexedMessageCreatedAt: '2026-12-01T10:01:00.000Z',
          messageIds: ['m-plain', 'm-kb'],
        },
      },
    ];
    const db = createBaseDb({
      conversationMemoryChunk: {
        findFirst: vi.fn().mockResolvedValue({ chunkIndex: 0, metadata: existingMixedChunks[0].metadata }),
        findMany: vi
          .fn()
          .mockResolvedValueOnce(existingMixedChunks)
          .mockResolvedValueOnce([]),
        deleteMany,
      },
      message: {
        findMany: vi.fn().mockResolvedValue(allMsgs),
        findFirst: vi.fn().mockResolvedValue(null),
      },
      knowledgeSourceDependency: {
        findMany: vi.fn().mockImplementation(async (args: { where?: { consumerId?: { in?: string[] } } }) => {
          const ids = args?.where?.consumerId?.in ?? [];
          return ids.includes('m-kb') ? [{ consumerId: 'm-kb' }] : [];
        }),
      },
    });
    const insertChunksFn = vi.fn().mockImplementation(async (chunks: unknown[]) => chunks.length);

    const res = await processMemoryIndexJob(
      { userId: 'u-1', sessionId: 's-1' },
      {
        prismaClient: db,
        embedTextsFn: vi.fn().mockImplementation(async (texts: string[]) =>
          texts.map(() => dummyEmbedding)
        ),
        insertChunksFn,
      }
    );

    expect(deleteMany).toHaveBeenCalledWith({
      where: {
        sessionId: 's-1',
        id: { in: ['chunk-mixed-1'] },
      },
    });
    expect(res.success).toBe(true);
    expect(res.chunkCount).toBe(1);
    const inserted = insertChunksFn.mock.calls[0]?.[0] as Array<{ content: string; metadata: { messageIds: string[] } }>;
    expect(inserted[0].content).toContain('普通偏好：咖啡不加糖');
    expect(inserted[0].content).not.toContain('已删资料 A 的结论');
    expect(inserted[0].metadata.messageIds).toEqual(['m-plain']);
  });

  it('向量化期间新增依赖时落盘前复查拦截迟到写入', async () => {
    const depFindMany = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ consumerId: 'm-race' }]);
    const db = createBaseDb({
      message: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'm-race', role: 'assistant', content: '迟到竞态消息', createdAt: new Date('2026-12-01T10:00:00Z') },
        ]),
        findFirst: vi.fn().mockResolvedValue(null),
      },
      knowledgeSourceDependency: {
        findMany: depFindMany,
      },
    });
    const insertChunksFn = vi.fn().mockResolvedValue(1);

    const res = await processMemoryIndexJob(
      { userId: 'u-1', sessionId: 's-1' },
      {
        prismaClient: db,
        embedTextsFn: vi.fn().mockResolvedValue([dummyEmbedding]),
        insertChunksFn,
      }
    );

    expect(insertChunksFn).not.toHaveBeenCalled();
    expect(res.skipped).toBe(true);
    expect(res.chunkCount).toBe(0);
  });
});
