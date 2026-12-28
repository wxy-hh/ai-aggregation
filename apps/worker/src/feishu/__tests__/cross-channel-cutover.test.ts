/**
 * 跨渠道 Worker 发布门控与切换/回退演练测试 (cross-channel-cutover.test.ts · 工单 14 / ADR-0108)
 *
 * 同批验证文件、批量 URL、飞书 Markdown、短产物四个渠道在 enabled / paused / rollback 模式下
 * 遵守相同的发布门控、补投门控、删除保护与迟到旧版拦截。
 */
import { describe, expect, it, vi } from 'vitest';
import type { RagIndexJobData } from '@repo/queue';
import { processRagIndexJob } from '../../workers/rag-index/processor';
import { recoverPendingDocumentDispatches } from '../../workers/rag-index/dispatch-recovery';

interface ChannelCase {
  channel: 'web_file' | 'web_url' | 'feishu_markdown' | 'artifact';
  sourceType: 'file' | 'url';
  useStoredMarkdown: boolean;
  fileName: string;
}

const CHANNEL_CASES: ChannelCase[] = [
  { channel: 'web_file', sourceType: 'file', useStoredMarkdown: false, fileName: 'report.md' },
  { channel: 'web_url', sourceType: 'url', useStoredMarkdown: true, fileName: 'article.md' },
  {
    channel: 'feishu_markdown',
    sourceType: 'url',
    useStoredMarkdown: true,
    fileName: 'feishu-doc.md',
  },
  { channel: 'artifact', sourceType: 'file', useStoredMarkdown: false, fileName: 'artifact.md' },
];

const makeEmbedding = () => [new Array(1024).fill(0.02)];

function buildMockDbForChannel(c: ChannelCase, overrides?: { version?: number; servingVersion?: number | null; deletedAt?: Date | null }) {
  const version = overrides?.version ?? 2;
  const servingVersion = overrides?.servingVersion === undefined ? 1 : overrides.servingVersion;
  const deletedAt = overrides?.deletedAt ?? null;
  const intentUpdates: Array<Record<string, unknown>> = [];
  const docUpdates: Array<Record<string, unknown>> = [];

  const db = {
    document: {
      findUnique: vi.fn(async () => ({
        id: `doc_${c.channel}`,
        knowledgeBaseId: 'kb_cc_1',
        userId: 'user_cc_1',
        name: c.fileName,
        sourceType: c.sourceType,
        sourceUrl: c.sourceType === 'url' ? 'https://example.com/post' : null,
        storageKey: `docs/user_cc_1/doc_${c.channel}/v${version}/${c.fileName}`,
        status: servingVersion !== null ? 'ready' : 'pending',
        version,
        servingVersion,
        servingStorageKey:
          servingVersion !== null
            ? `docs/user_cc_1/doc_${c.channel}/v${servingVersion}/${c.fileName}`
            : null,
        servingChunkCount: servingVersion !== null ? 1 : 0,
        deletedAt,
        metadata: { manualEdit: '保留人工修改' },
        tags: ['跨渠道'],
        knowledgeBase: { status: 'active' },
      })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        docUpdates.push(data);
        return data;
      }),
    },
    documentDispatchIntent: {
      updateMany: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        intentUpdates.push(data);
        return { count: 1 };
      }),
    },
  } as any;

  return { db, intentUpdates, docUpdates };
}

describe('跨渠道 Worker 切换/回退演练', () => {
  it('paused 与 rollback 模式下，四个渠道均不覆盖现有服务版本且保留待恢复意图', async () => {
    for (const mode of ['paused', 'rollback'] as const) {
      for (const c of CHANNEL_CASES) {
        const { db, intentUpdates, docUpdates } = buildMockDbForChannel(c);
        const replaceChunks = vi.fn(async () => ({ chunkCount: 1 }));
        const jobData: RagIndexJobData = {
          documentId: `doc_${c.channel}`,
          knowledgeBaseId: 'kb_cc_1',
          userId: 'user_cc_1',
          version: 2,
          storageKey: `docs/user_cc_1/doc_${c.channel}/v2/${c.fileName}`,
          fileName: c.fileName,
          sourceType: c.sourceType,
          ...(c.sourceType === 'url' ? { sourceUrl: 'https://example.com/post' } : {}),
        };

        const res = await processRagIndexJob(jobData, {
          prismaClient: db,
          storage: {
            download: vi.fn(async () => Buffer.from(`# ${c.channel}\n\n新版正文`, 'utf8')),
            upload: vi.fn(),
            delete: vi.fn(),
          } as any,
          embedTextsFn: vi.fn(async () => makeEmbedding()),
          replaceChunksFn: replaceChunks,
          useStoredMarkdown: c.useStoredMarkdown,
          claimDispatchFn: vi.fn(async () => ({
            status: 'claimed' as const,
            leaseToken: `lease_${c.channel}_${mode}`,
            leaseExpiresAt: new Date(Date.now() + 60_000),
            intent: {} as any,
          })),
          recordDispatchFailureFn: vi.fn(),
          env: { RAG_DUAL_VERSION_CUTOVER_MODE: mode },
        });

        expect(res.success).toBe(false);
        expect(res.paused).toBe(true);
        expect(replaceChunks).not.toHaveBeenCalled();
        expect(docUpdates).toHaveLength(0);
        expect(intentUpdates).toHaveLength(1);
        expect(intentUpdates[0].deliveryStage).toBe('queued');
        expect(intentUpdates[0].leaseToken).toBeNull();
        expect(intentUpdates[0].nextRetryAt).toBeInstanceOf(Date);
      }

      // 同批补发扫描在 paused/rollback 下同样暂停并保留全部待处理意图
      const listFn = vi.fn();
      const queueAddFn = vi.fn();
      const recovery = await recoverPendingDocumentDispatches({
        listRecoverableFn: listFn,
        queueAddFn,
        env: { RAG_DUAL_VERSION_CUTOVER_MODE: mode },
      });
      expect(recovery.paused).toBe(true);
      expect(listFn).not.toHaveBeenCalled();
      expect(queueAddFn).not.toHaveBeenCalled();
    }
  });

  it('恢复 enabled 后四个渠道均正常发布新版本，且删除与迟到旧版拦截始终有效', async () => {
    for (const c of CHANNEL_CASES) {
      const { db } = buildMockDbForChannel(c);
      const replaceChunks = vi.fn(async () => ({ chunkCount: 1 }));
      const jobData: RagIndexJobData = {
        documentId: `doc_${c.channel}`,
        knowledgeBaseId: 'kb_cc_1',
        userId: 'user_cc_1',
        version: 2,
        storageKey: `docs/user_cc_1/doc_${c.channel}/v2/${c.fileName}`,
        fileName: c.fileName,
        sourceType: c.sourceType,
        ...(c.sourceType === 'url' ? { sourceUrl: 'https://example.com/post' } : {}),
      };

      const okRes = await processRagIndexJob(jobData, {
        prismaClient: db,
        storage: {
          download: vi.fn(async () => Buffer.from(`# ${c.channel}\n\n新版正文`, 'utf8')),
          upload: vi.fn(),
          delete: vi.fn(),
        } as any,
        embedTextsFn: vi.fn(async () => makeEmbedding()),
        replaceChunksFn: replaceChunks,
        useStoredMarkdown: c.useStoredMarkdown,
        claimDispatchFn: vi.fn(async () => ({
          status: 'claimed' as const,
          leaseToken: `lease_ok_${c.channel}`,
          leaseExpiresAt: new Date(Date.now() + 60_000),
          intent: {} as any,
        })),
        revalidateFaqsFn: vi.fn(async () => ({
          scannedCount: 0,
          approvedCount: 0,
          keptPendingCount: 0,
          discardedStaleCount: 0,
        })),
        env: { RAG_DUAL_VERSION_CUTOVER_MODE: 'enabled' },
      });
      expect(okRes.success).toBe(true);
      expect(replaceChunks).toHaveBeenCalledTimes(1);

      // 迟到旧版本拦截
      const stale = buildMockDbForChannel(c, { version: 3, servingVersion: 1 });
      const staleReplace = vi.fn();
      const staleRes = await processRagIndexJob(jobData, {
        prismaClient: stale.db,
        storage: { download: vi.fn(), upload: vi.fn(), delete: vi.fn() } as any,
        embedTextsFn: vi.fn(),
        replaceChunksFn: staleReplace,
        useStoredMarkdown: c.useStoredMarkdown,
        env: { RAG_DUAL_VERSION_CUTOVER_MODE: 'enabled' },
      });
      expect(staleRes.success).toBe(false);
      expect(staleRes.errorMessage).toContain('已过期');
      expect(staleReplace).not.toHaveBeenCalled();

      // 已删除文档拦截
      const del = buildMockDbForChannel(c, { deletedAt: new Date() });
      const delReplace = vi.fn();
      const delRes = await processRagIndexJob(jobData, {
        prismaClient: del.db,
        storage: { download: vi.fn(), upload: vi.fn(), delete: vi.fn() } as any,
        embedTextsFn: vi.fn(),
        replaceChunksFn: delReplace,
        useStoredMarkdown: c.useStoredMarkdown,
        env: { RAG_DUAL_VERSION_CUTOVER_MODE: 'enabled' },
      });
      expect(delRes.success).toBe(false);
      expect(delRes.errorMessage).toContain('已删除');
      expect(delReplace).not.toHaveBeenCalled();
    }
  });
});
