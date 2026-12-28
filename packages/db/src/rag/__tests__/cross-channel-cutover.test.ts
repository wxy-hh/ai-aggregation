/**
 * 跨渠道统一发布/失效规则与切换演练集成测试 (cross-channel-cutover.test.ts · 工单 14 / ADR-0108)
 *
 * 严格运行于隔离 PostgreSQL 数据库 ai_aggregation_wt_kb：
 * 同批验证文件 (web_file)、批量链接 (web_url)、飞书 (feishu_markdown)、短产物 (artifact)
 * 四个渠道遵守相同的预期版本争写保护、迟到旧版拦截、无重复发布、删除失效判定，
 * 以及人工编辑保护与归属不明旧对象不被误删。
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  if (!process.env.DATABASE_URL) {
    process.env.DATABASE_URL = 'postgresql://weixiaoyu@localhost:5432/ai_aggregation_wt_kb';
  }
});

import { prisma } from '../../client';
import { replaceDocumentChunksInTransaction } from '../chunk-store';
import {
  claimDispatchExecution,
  createDispatchIntentInTransaction,
} from '../document-dispatch-store';
import {
  DocumentUnavailableError,
  DocumentVersionConflictError,
  StaleDocumentVersionError,
  submitDocumentReuploadVersionInTransaction,
} from '../document-version-store';
import {
  backfillProvableLegacyDocuments,
  verifyUnownedObjectsNotScheduledForReclaim,
} from '../legacy-cutover-store';
import {
  deleteDocumentWithInvalidationInTransaction,
  evaluateKnowledgeSourceAvailability,
} from '../source-invalidation-store';

function makeVec(seed: number): number[] {
  const vec = new Array(1024).fill(0);
  vec[0] = 1 - seed * 0.005;
  vec[1] = seed * 0.005;
  return vec;
}

const CHANNELS = [
  { channel: 'web_file', sourceType: 'file', label: '文件' },
  { channel: 'web_url', sourceType: 'url', label: '批量链接' },
  { channel: 'feishu_markdown', sourceType: 'url', label: '飞书' },
  { channel: 'artifact', sourceType: 'file', label: '短产物' },
] as const;

describe('跨渠道统一规则与切换/回退演练 (真实 PostgreSQL)', () => {
  let userId: string;
  let kbId: string;
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: {
        username: `cross_channel_tester_${suffix}`,
        tokens: 10000,
      },
    });
    userId = user.id;

    const kb = await prisma.knowledgeBase.create({
      data: {
        userId,
        name: `跨渠道切换演练库_${suffix}`,
      },
    });
    kbId = kb.id;
  });

  afterAll(async () => {
    if (userId) {
      await prisma.storageReclaimTask.deleteMany({ where: { userId } });
      await prisma.knowledgeSourceTombstone.deleteMany({ where: { userId } });
      await prisma.user.delete({ where: { id: userId } });
    }
    await prisma.$disconnect();
  });

  async function seedChannelDocV1(channel: string, sourceType: string, tag: string) {
    const storageKey = `docs/${userId}/${channel}_${tag}/v1/doc.md`;
    const doc = await prisma.$transaction(async (tx) => {
      const created = await tx.document.create({
        data: {
          knowledgeBaseId: kbId,
          userId,
          name: `${channel}_${tag}.md`,
          storageKey,
          sourceType,
          status: 'pending',
          version: 1,
          servingVersion: null,
          contentHash: `hash_${channel}_${tag}_v1`,
          tags: ['人工标签'],
          metadata: { manualAuthor: `编辑者_${channel}` },
        },
      });
      await tx.documentVersion.create({
        data: {
          documentId: created.id,
          knowledgeBaseId: kbId,
          userId,
          version: 1,
          storageKey,
          contentHash: `hash_${channel}_${tag}_v1`,
          status: 'pending',
        },
      });
      await createDispatchIntentInTransaction(tx, {
        userId,
        knowledgeBaseId: kbId,
        documentId: created.id,
        documentVersion: 1,
        channel,
        requestId: `req_${channel}_${tag}_v1`,
        contentHash: `hash_${channel}_${tag}_v1`,
      });
      return created;
    });

    const claim = await claimDispatchExecution({
      documentId: doc.id,
      documentVersion: 1,
    });
    expect(claim.status).toBe('claimed');
    if (claim.status !== 'claimed') throw new Error('预期领取租约成功');

    await replaceDocumentChunksInTransaction({
      documentId: doc.id,
      version: 1,
      storageKey,
      leaseToken: claim.leaseToken,
      chunks: [
        {
          documentId: doc.id,
          knowledgeBaseId: kbId,
          userId,
          documentVersion: 1,
          chunkIndex: 0,
          content: `${channel} v1 正文`,
          contentSegmented: `${channel} v1 正文`,
          tokenCount: 8,
          embedding: makeVec(1),
        },
      ],
    });

    return { docId: doc.id, v1StorageKey: storageKey };
  }

  it('四个渠道统一遵守预期版本争写保护、迟到旧版拦截与无重复发布', async () => {
    for (const item of CHANNELS) {
      const { docId, v1StorageKey } = await seedChannelDocV1(
        item.channel,
        item.sourceType,
        'race'
      );

      // 1. 同一版本禁止重复发布
      await expect(
        replaceDocumentChunksInTransaction({
          documentId: docId,
          version: 1,
          storageKey: v1StorageKey,
          chunks: [],
        })
      ).rejects.toBeInstanceOf(StaleDocumentVersionError);

      // 2. 并发覆盖同一 expectedVersion=1，只能一方成功，另一方抛出冲突
      const results = await Promise.allSettled([
        prisma.$transaction((tx) =>
          submitDocumentReuploadVersionInTransaction(tx, {
            documentId: docId,
            knowledgeBaseId: kbId,
            userId,
            name: `${item.channel}_race_a.md`,
            expectedVersion: 1,
            storageKey: `docs/${userId}/${item.channel}_race/v2a/doc.md`,
            contentHash: `hash_${item.channel}_v2a`,
            channel: item.channel,
            requestId: `req_${item.channel}_v2a`,
          })
        ),
        prisma.$transaction((tx) =>
          submitDocumentReuploadVersionInTransaction(tx, {
            documentId: docId,
            knowledgeBaseId: kbId,
            userId,
            name: `${item.channel}_race_b.md`,
            expectedVersion: 1,
            storageKey: `docs/${userId}/${item.channel}_race/v2b/doc.md`,
            contentHash: `hash_${item.channel}_v2b`,
            channel: item.channel,
            requestId: `req_${item.channel}_v2b`,
          })
        ),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
        DocumentVersionConflictError
      );

      // 3. v2 尚未发布前再次推进到 v3，模拟迟到 v2 尝试发布必须被拒绝
      await prisma.$transaction((tx) =>
        submitDocumentReuploadVersionInTransaction(tx, {
          documentId: docId,
          knowledgeBaseId: kbId,
          userId,
          name: `${item.channel}_race_v3.md`,
          expectedVersion: 2,
          storageKey: `docs/${userId}/${item.channel}_race/v3/doc.md`,
          contentHash: `hash_${item.channel}_v3`,
          channel: item.channel,
          requestId: `req_${item.channel}_v3`,
        })
      );

      await expect(
        replaceDocumentChunksInTransaction({
          documentId: docId,
          version: 2,
          storageKey: `docs/${userId}/${item.channel}_race/v2/doc.md`,
          chunks: [],
        })
      ).rejects.toBeInstanceOf(StaleDocumentVersionError);

      // 原有效版本 v1 与人工编辑均保持完整
      const docAfter = await prisma.document.findUniqueOrThrow({ where: { id: docId } });
      expect(docAfter.servingVersion).toBe(1);
      expect(docAfter.servingStorageKey).toBe(v1StorageKey);
      expect(docAfter.version).toBe(3);
      expect(docAfter.tags).toEqual(['人工标签']);
      expect((docAfter.metadata as Record<string, unknown>).manualAuthor).toBe(
        `编辑者_${item.channel}`
      );
    }
  });

  it('四个渠道删除后立即失效、晚到发布无法复活且归属不明旧对象不被误删', async () => {
    const unownedKey = `docs/${userId}/unowned_legacy_${suffix}/v1/unknown.md`;
    const orphanDoc = await prisma.document.create({
      data: {
        knowledgeBaseId: kbId,
        userId,
        name: '归属不明存量文档.md',
        storageKey: unownedKey,
        status: 'ready',
        version: 1,
        servingVersion: null,
        chunkCount: 0,
        tags: ['人工保留标签'],
        metadata: { editor: '人工编辑者' },
      },
    });

    for (const item of CHANNELS) {
      const { docId } = await seedChannelDocV1(item.channel, item.sourceType, 'del');

      // 删除前 v1 可用
      expect(
        await evaluateKnowledgeSourceAvailability({
          userId,
          knowledgeBaseId: kbId,
          documentId: docId,
          documentVersion: 1,
        })
      ).toBe('available');

      // 原子删除并登记回收任务
      const deleted = await prisma.$transaction((tx) =>
        deleteDocumentWithInvalidationInTransaction(tx, {
          userId,
          knowledgeBaseId: kbId,
          documentId: docId,
        })
      );
      expect(deleted).not.toBeNull();
      expect(deleted!.reclaimTaskCount).toBeGreaterThan(0);

      // 删除后立即返回 deleted
      expect(
        await evaluateKnowledgeSourceAvailability({
          userId,
          knowledgeBaseId: kbId,
          documentId: docId,
          documentVersion: 1,
        })
      ).toBe('deleted');

      // 晚到发布绝无法复活可见性
      await expect(
        replaceDocumentChunksInTransaction({
          documentId: docId,
          version: 1,
          storageKey: `docs/${userId}/${item.channel}_del/v1/doc.md`,
          chunks: [],
        })
      ).rejects.toBeInstanceOf(DocumentUnavailableError);
    }

    // 执行存量隔离核对后，归属不明对象被安全隔离且绝不写入回收队列
    await backfillProvableLegacyDocuments({ userId, knowledgeBaseId: kbId });
    const quarantined = await prisma.document.findUniqueOrThrow({ where: { id: orphanDoc.id } });
    expect(quarantined.servingVersion).toBeNull();
    expect(quarantined.tags).toEqual(['人工保留标签']);
    expect((quarantined.metadata as Record<string, unknown>).editor).toBe('人工编辑者');
    expect((quarantined.metadata as Record<string, unknown>).legacyIntegrityStatus).toBe(
      'quarantined'
    );

    const reclaimCheck = await verifyUnownedObjectsNotScheduledForReclaim([unownedKey]);
    expect(reclaimCheck.safe).toBe(true);
    expect(reclaimCheck.scheduledKeys).toEqual([]);
  });
});
