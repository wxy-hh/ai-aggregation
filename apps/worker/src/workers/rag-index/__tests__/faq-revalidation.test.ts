/**
 * Worker 换版发布后触发标准问答确定性核验测试（工单 07 / ADR-0106）
 */

import { describe, expect, it, vi } from 'vitest';
import { processRagIndexJob } from '../processor';

function createMockDb(overrides: Record<string, unknown> = {}) {
  return {
    document: {
      findUnique: vi.fn(async () => ({
        id: 'doc-reval-1',
        knowledgeBaseId: 'kb-1',
        userId: 'user-1',
        name: 'policy.md',
        sourceType: 'file',
        sourceUrl: null,
        storageKey: 'docs/user-1/kb-1/policy.md',
        version: 2,
        servingVersion: 1,
        tags: [],
        metadata: {},
        deletedAt: null,
        knowledgeBase: { status: 'active' },
      })),
      update: vi.fn(async () => ({})),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    knowledgeBase: {
      findUnique: vi.fn(async () => ({ status: 'active' })),
    },
    documentVersion: {
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    knowledgeFaq: {
      findMany: vi.fn(async () => []),
    },
    ...overrides,
  };
}

describe('processRagIndexJob 换版触发 FAQ 核验', () => {
  it('version > 1 发布成功后调用 revalidateFaqsFn，且核验抛错不影响发布成功', async () => {
    const revalidateFaqsFn = vi.fn(async () => {
      throw new Error('模拟换版核验临时故障');
    });
    const replaceChunksFn = vi.fn(async () => ({ chunkCount: 1 }));
    const storage = {
      download: vi.fn(async () => Buffer.from('# 政策\n\n差旅报销标准 500 元/天', 'utf8')),
      upload: vi.fn(async () => {}),
      delete: vi.fn(async () => {}),
      getSignedUrl: vi.fn(async () => ''),
      exists: vi.fn(async () => true),
    };
    const embedTextsFn = vi.fn(async (texts: string[]) =>
      texts.map(() => new Array(1024).fill(0.1))
    );

    const result = await processRagIndexJob(
      {
        documentId: 'doc-reval-1',
        knowledgeBaseId: 'kb-1',
        userId: 'user-1',
        version: 2,
        storageKey: 'docs/user-1/kb-1/policy.md',
        fileName: 'policy.md',
      },
      {
        prismaClient: createMockDb() as never,
        storage: storage as never,
        embedTextsFn: embedTextsFn as never,
        replaceChunksFn: replaceChunksFn as never,
        revalidateFaqsFn: revalidateFaqsFn as never,
      }
    );

    expect(result.success).toBe(true);
    expect(replaceChunksFn).toHaveBeenCalledTimes(1);
    expect(revalidateFaqsFn).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        documentId: 'doc-reval-1',
        targetServingVersion: 2,
      })
    );
  });

  it('version === 1 首次发布成功后不触发 revalidateFaqsFn', async () => {
    const revalidateFaqsFn = vi.fn(async () => ({
      scannedCount: 0,
      approvedCount: 0,
      keptPendingCount: 0,
      discardedStaleCount: 0,
    }));
    const replaceChunksFn = vi.fn(async () => ({ chunkCount: 1 }));
    const storage = {
      download: vi.fn(async () => Buffer.from('# 首版政策\n\n内容', 'utf8')),
      upload: vi.fn(async () => {}),
      delete: vi.fn(async () => {}),
      getSignedUrl: vi.fn(async () => ''),
      exists: vi.fn(async () => true),
    };
    const embedTextsFn = vi.fn(async (texts: string[]) =>
      texts.map(() => new Array(1024).fill(0.1))
    );

    const dbV1 = createMockDb({
      document: {
        findUnique: vi.fn(async () => ({
          id: 'doc-reval-1',
          knowledgeBaseId: 'kb-1',
          userId: 'user-1',
          name: 'policy.md',
          sourceType: 'file',
          sourceUrl: null,
          storageKey: 'docs/user-1/kb-1/policy.md',
          version: 1,
          servingVersion: null,
          tags: [],
          metadata: {},
          deletedAt: null,
          knowledgeBase: { status: 'active' },
        })),
        update: vi.fn(async () => ({})),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
    });

    const result = await processRagIndexJob(
      {
        documentId: 'doc-reval-1',
        knowledgeBaseId: 'kb-1',
        userId: 'user-1',
        version: 1,
        storageKey: 'docs/user-1/kb-1/policy.md',
        fileName: 'policy.md',
      },
      {
        prismaClient: dbV1 as never,
        storage: storage as never,
        embedTextsFn: embedTextsFn as never,
        replaceChunksFn: replaceChunksFn as never,
        revalidateFaqsFn: revalidateFaqsFn as never,
      }
    );

    expect(result.success).toBe(true);
    expect(revalidateFaqsFn).not.toHaveBeenCalled();
  });
});
