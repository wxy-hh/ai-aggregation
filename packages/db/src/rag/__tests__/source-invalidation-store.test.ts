/**
 * 删除失效标记、来源依赖与安全存储回收集成测试 (工单 05 / ADR-0106 / ADR-0108)
 *
 * 严格运行于隔离 PostgreSQL 数据库 ai_aggregation_wt_kb：
 * 1. registerKnowledgeSourceDependencies 幂等登记直接与派生链路依赖；
 * 2. 单篇/批量删除文档原子撤销服务状态、清空切片、作废在途投递意图、写入全版本回收任务、写入墓碑并递归失效下游依赖；
 * 3. 整库硬删除后回收任务、墓碑及外库依赖失效标记完整留存，库内依赖随库移除；
 * 4. evaluateKnowledgeSourceAvailability 严格区分 available / archived / deleted / version_superseded / version_not_ready / unauthorized_or_missing；
 * 5. evaluateConsumerSourceDependencies 支持派生父链检测与归档恢复自动生效；
 * 6. drainStorageReclaimTasks 安全防误删（引用中跳过 skipped_referenced）、失败退避可幂等重试且绝不恢复可见性；
 * 7. softDeleteUserDocument 在完整 Prisma 客户端下复用失效删除原语。
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  if (!process.env.DATABASE_URL) {
    process.env.DATABASE_URL = 'postgresql://weixiaoyu@localhost:5432/ai_aggregation_wt_kb';
  }
});

import { prisma } from '../../client';
import { replaceDocumentChunksInTransaction } from '../chunk-store';
import { countActiveServingChunksByUser } from '../document-version-store';
import { softDeleteUserDocument } from '../../channels/document-ops';
import {
  registerKnowledgeSourceDependencies,
  deleteDocumentWithInvalidationInTransaction,
  batchDeleteDocumentsWithInvalidationInTransaction,
  deleteKnowledgeBaseWithInvalidationInTransaction,
  evaluateKnowledgeSourceAvailability,
  evaluateConsumerSourceDependencies,
  isStorageKeyReferencedByLiveAsset,
  enqueueStorageReclaimTasks,
  drainStorageReclaimTasks,
} from '../source-invalidation-store';

function makeVector(seed: number): number[] {
  const vec = new Array(1024).fill(0);
  vec[0] = 1 - seed * 0.01;
  vec[1] = seed * 0.01;
  return vec;
}

describe('SourceInvalidationStore 集成测试（真实 PostgreSQL）', () => {
  let ownerId: string;
  let otherUserId: string;
  const createdKbIds: string[] = [];

  beforeAll(async () => {
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const owner = await prisma.user.create({
      data: { username: `src_inv_owner_${suffix}`, tokens: 10000 },
    });
    const other = await prisma.user.create({
      data: { username: `src_inv_other_${suffix}`, tokens: 10000 },
    });
    ownerId = owner.id;
    otherUserId = other.id;
  });

  afterAll(async () => {
    await prisma.storageReclaimTask.deleteMany({
      where: { userId: { in: [ownerId, otherUserId] } },
    });
    await prisma.knowledgeSourceTombstone.deleteMany({
      where: { userId: { in: [ownerId, otherUserId] } },
    });
    await prisma.knowledgeSourceDependency.deleteMany({
      where: { userId: { in: [ownerId, otherUserId] } },
    });
    if (ownerId) {
      await prisma.user.delete({ where: { id: ownerId } }).catch(() => {});
    }
    if (otherUserId) {
      await prisma.user.delete({ where: { id: otherUserId } }).catch(() => {});
    }
    await prisma.$disconnect();
  });

  async function createKb(name: string, status: 'active' | 'archived' = 'active') {
    const kb = await prisma.knowledgeBase.create({
      data: { userId: ownerId, name, status },
    });
    createdKbIds.push(kb.id);
    return kb;
  }

  async function createReadyDocWithVersions(kbId: string, name: string) {
    const v1Key = `docs/${ownerId}/${kbId}/${name}_v1.docx`;
    const v1Derived = `docs/${ownerId}/${kbId}/${name}_v1.content.md`;
    const v2Key = `docs/${ownerId}/${kbId}/${name}_v2.docx`;
    const v2Derived = `docs/${ownerId}/${kbId}/${name}_v2.content.md`;
    const assetKey = `docs/${ownerId}/${kbId}/assets/${name}_img.png`;

    const doc = await prisma.document.create({
      data: {
        knowledgeBaseId: kbId,
        userId: ownerId,
        name,
        storageKey: v1Key,
        status: 'pending',
        version: 1,
        sourceType: 'file',
        metadata: { storedAssetKeys: [assetKey] },
      },
    });

    await prisma.documentVersion.create({
      data: {
        documentId: doc.id,
        knowledgeBaseId: kbId,
        userId: ownerId,
        version: 1,
        storageKey: v1Key,
        derivedContentKey: v1Derived,
        status: 'pending',
      },
    });

    await replaceDocumentChunksInTransaction({
      documentId: doc.id,
      version: 1,
      storageKey: v1Key,
      derivedContentKey: v1Derived,
      chunks: [
        {
          documentId: doc.id,
          knowledgeBaseId: kbId,
          userId: ownerId,
          documentVersion: 1,
          chunkIndex: 0,
          content: `${name} 第一版内容`,
          contentSegmented: `${name} 第一版 内容`,
          tokenCount: 10,
          embedding: makeVector(1),
        },
      ],
    });

    // 模拟受理 v2 且正在构建中（非终态）
    await prisma.document.update({
      where: { id: doc.id },
      data: { version: 2, storageKey: v2Key },
    });
    await prisma.documentVersion.create({
      data: {
        documentId: doc.id,
        knowledgeBaseId: kbId,
        userId: ownerId,
        version: 2,
        storageKey: v2Key,
        derivedContentKey: v2Derived,
        status: 'processing',
      },
    });
    await prisma.documentDispatchIntent.create({
      data: {
        userId: ownerId,
        knowledgeBaseId: kbId,
        documentId: doc.id,
        documentVersion: 2,
        channel: 'web_file',
        contentHash: `hash_${doc.id}_v2`,
        deliveryStage: 'processing',
        leaseToken: `lease_${doc.id}`,
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
    });

    return { doc, v1Key, v1Derived, v2Key, v2Derived, assetKey };
  }

  it('单篇删除文档应原子清空切片、作废在途投递、登记全版本回收清单、写墓碑并递归失效派生依赖', async () => {
    const kb = await createKb('单删测试库');
    const otherKb = await createKb('外库引用库');
    const { doc, v1Key, v1Derived, v2Key, v2Derived, assetKey } =
      await createReadyDocWithVersions(kb.id, 'policy.docx');

    // 幂等登记直接依赖与二跳派生依赖
    const deps = [
      {
        userId: ownerId,
        consumerType: 'chat_message' as const,
        consumerId: 'msg_1',
        sourceKnowledgeBaseId: kb.id,
        sourceDocumentId: doc.id,
        sourceDocumentVersion: 1,
      },
      {
        userId: ownerId,
        consumerType: 'knowledge_faq' as const,
        consumerId: 'faq_ext_1',
        consumerKnowledgeBaseId: otherKb.id,
        sourceKnowledgeBaseId: kb.id,
        sourceDocumentId: doc.id,
        sourceDocumentVersion: 1,
      },
      {
        userId: ownerId,
        consumerType: 'derived_message' as const,
        consumerId: 'msg_derived_2',
        parentConsumerType: 'chat_message' as const,
        parentConsumerId: 'msg_1',
      },
      {
        userId: ownerId,
        consumerType: 'memory_chunk' as const,
        consumerId: 'mem_3',
        parentConsumerType: 'derived_message' as const,
        parentConsumerId: 'msg_derived_2',
      },
    ];
    const firstReg = await registerKnowledgeSourceDependencies(deps);
    const secondReg = await registerKnowledgeSourceDependencies(deps);
    expect(firstReg.createdCount).toBe(4);
    expect(secondReg.createdCount).toBe(0);

    const beforeChunks = await countActiveServingChunksByUser(ownerId);
    expect(beforeChunks).toBeGreaterThanOrEqual(1);

    const res = await prisma.$transaction((tx) =>
      deleteDocumentWithInvalidationInTransaction(tx, {
        userId: ownerId,
        knowledgeBaseId: kb.id,
        documentId: doc.id,
      })
    );
    expect(res).not.toBeNull();
    expect(res?.reclaimTaskCount).toBeGreaterThanOrEqual(5);

    // 验证主表与切片状态
    const deletedDoc = await prisma.document.findUnique({ where: { id: doc.id } });
    expect(deletedDoc?.deletedAt).not.toBeNull();
    expect(deletedDoc?.servingVersion).toBeNull();
    expect(deletedDoc?.servingStorageKey).toBeNull();
    expect(deletedDoc?.servingChunkCount).toBe(0);
    expect(deletedDoc?.chunkCount).toBe(0);

    const remainingChunks = await prisma.documentChunk.count({
      where: { documentId: doc.id },
    });
    expect(remainingChunks).toBe(0);

    // 验证非终态版本标记为 deleted，终态 v1 保持 ready 或 superseded/deleted
    const v2Row = await prisma.documentVersion.findUnique({
      where: { documentId_version: { documentId: doc.id, version: 2 } },
    });
    expect(v2Row?.status).toBe('deleted');

    // 验证未完成投递意图已作废
    const intent = await prisma.documentDispatchIntent.findUnique({
      where: { documentId_documentVersion: { documentId: doc.id, documentVersion: 2 } },
    });
    expect(intent?.deliveryStage).toBe('failed');
    expect(intent?.isFatal).toBe(true);
    expect(intent?.leaseToken).toBeNull();
    expect(intent?.leaseExpiresAt).toBeNull();
    expect(intent?.nextRetryAt).toBeNull();

    // 验证回收任务涵盖所有版本资产、衍生正文和配图键
    const tasks = await prisma.storageReclaimTask.findMany({
      where: { userId: ownerId, documentId: doc.id },
    });
    const taskKeys = new Set(tasks.map((t) => t.storageKey));
    expect(taskKeys.has(v1Key)).toBe(true);
    expect(taskKeys.has(v1Derived)).toBe(true);
    expect(taskKeys.has(v2Key)).toBe(true);
    expect(taskKeys.has(v2Derived)).toBe(true);
    expect(taskKeys.has(assetKey)).toBe(true);

    // 验证墓碑与递归依赖失效
    const tombstone = await prisma.knowledgeSourceTombstone.findUnique({
      where: {
        userId_sourceType_sourceId: {
          userId: ownerId,
          sourceType: 'document',
          sourceId: doc.id,
        },
      },
    });
    expect(tombstone?.reason).toBe('deleted');
    expect(tombstone?.lastServingVersion).toBe(1);

    const depCheckDirect = await evaluateConsumerSourceDependencies({
      userId: ownerId,
      consumerType: 'chat_message',
      consumerId: 'msg_1',
    });
    expect(depCheckDirect.hasDeletedSource).toBe(true);

    const depCheckDerived = await evaluateConsumerSourceDependencies({
      userId: ownerId,
      consumerType: 'memory_chunk',
      consumerId: 'mem_3',
    });
    expect(depCheckDerived.hasDeletedSource).toBe(true);

    // 验证来源可用性判定
    expect(
      await evaluateKnowledgeSourceAvailability({
        userId: ownerId,
        documentId: doc.id,
        documentVersion: 1,
      })
    ).toBe('deleted');

    // 跨用户查询墓碑必须返回 unauthorized_or_missing
    expect(
      await evaluateKnowledgeSourceAvailability({
        userId: otherUserId,
        documentId: doc.id,
      })
    ).toBe('unauthorized_or_missing');
  });

  it('批量删除文档应逐篇清理并登记回收任务与墓碑', async () => {
    const kb = await createKb('批删测试库');
    const a = await createReadyDocWithVersions(kb.id, 'batch_a.docx');
    const b = await createReadyDocWithVersions(kb.id, 'batch_b.docx');

    const res = await prisma.$transaction((tx) =>
      batchDeleteDocumentsWithInvalidationInTransaction(tx, {
        userId: ownerId,
        knowledgeBaseId: kb.id,
        documentIds: [a.doc.id, b.doc.id, 'non_existent_doc'],
      })
    );

    expect(res.deletedCount).toBe(2);
    expect(res.reclaimTaskCount).toBeGreaterThanOrEqual(10);

    const chunkCount = await prisma.documentChunk.count({
      where: { documentId: { in: [a.doc.id, b.doc.id] } },
    });
    expect(chunkCount).toBe(0);
  });

  it('整库硬删除后回收清单、墓碑与外库依赖失效标记应完整留存，库内依赖随库删除', async () => {
    const kbToDelete = await createKb('待硬删库');
    const extKb = await createKb('保留外库');
    const { doc, v1Key, v2Key, assetKey } = await createReadyDocWithVersions(
      kbToDelete.id,
      'kb_doc.docx'
    );
    const faq = await prisma.knowledgeFaq.create({
      data: {
        knowledgeBaseId: kbToDelete.id,
        userId: ownerId,
        question: '库内问题',
        answer: '库内答案',
      },
    });
    const extFaq = await prisma.knowledgeFaq.create({
      data: {
        knowledgeBaseId: extKb.id,
        userId: ownerId,
        question: '外库依赖问题',
        answer: '外库答案',
      },
    });

    await registerKnowledgeSourceDependencies([
      {
        userId: ownerId,
        consumerType: 'knowledge_faq',
        consumerId: faq.id,
        consumerKnowledgeBaseId: kbToDelete.id,
        sourceKnowledgeBaseId: kbToDelete.id,
        sourceDocumentId: doc.id,
      },
      {
        userId: ownerId,
        consumerType: 'knowledge_faq',
        consumerId: extFaq.id,
        consumerKnowledgeBaseId: extKb.id,
        sourceKnowledgeBaseId: kbToDelete.id,
        sourceDocumentId: doc.id,
      },
      {
        userId: ownerId,
        consumerType: 'chat_message',
        consumerId: 'msg_kb_ref',
        sourceKnowledgeBaseId: kbToDelete.id,
        sourceFaqId: faq.id,
      },
    ]);

    const res = await prisma.$transaction((tx) =>
      deleteKnowledgeBaseWithInvalidationInTransaction(tx, {
        userId: ownerId,
        knowledgeBaseId: kbToDelete.id,
      })
    );
    expect(res).not.toBeNull();
    expect(res?.reclaimTaskCount).toBeGreaterThanOrEqual(3);

    // 验证 KB 已被硬删
    expect(await prisma.knowledgeBase.findUnique({ where: { id: kbToDelete.id } })).toBeNull();

    // 验证独立回收任务未被级联删除
    const tasks = await prisma.storageReclaimTask.findMany({
      where: { userId: ownerId, knowledgeBaseId: kbToDelete.id, reason: 'kb_deleted' },
    });
    const taskKeys = new Set(tasks.map((t) => t.storageKey));
    expect(taskKeys.has(v1Key)).toBe(true);
    expect(taskKeys.has(v2Key)).toBe(true);
    expect(taskKeys.has(assetKey)).toBe(true);

    // 验证 KB / Document / FAQ 三类墓碑完整留存
    const kbTomb = await prisma.knowledgeSourceTombstone.findUnique({
      where: {
        userId_sourceType_sourceId: {
          userId: ownerId,
          sourceType: 'knowledge_base',
          sourceId: kbToDelete.id,
        },
      },
    });
    const docTomb = await prisma.knowledgeSourceTombstone.findUnique({
      where: {
        userId_sourceType_sourceId: {
          userId: ownerId,
          sourceType: 'document',
          sourceId: doc.id,
        },
      },
    });
    const faqTomb = await prisma.knowledgeSourceTombstone.findUnique({
      where: {
        userId_sourceType_sourceId: {
          userId: ownerId,
          sourceType: 'faq',
          sourceId: faq.id,
        },
      },
    });
    expect(kbTomb?.reason).toBe('kb_deleted');
    expect(docTomb?.reason).toBe('kb_deleted');
    expect(faqTomb?.reason).toBe('kb_deleted');

    // 库内依赖应已随库移除
    const inKbDeps = await prisma.knowledgeSourceDependency.count({
      where: { userId: ownerId, consumerKnowledgeBaseId: kbToDelete.id },
    });
    expect(inKbDeps).toBe(0);

    // 外库 FAQ 与对话消息依赖应被标为 invalidated_deleted
    const extCheck = await evaluateConsumerSourceDependencies({
      userId: ownerId,
      consumerType: 'knowledge_faq',
      consumerId: extFaq.id,
    });
    expect(extCheck.hasDeletedSource).toBe(true);

    const msgCheck = await evaluateConsumerSourceDependencies({
      userId: ownerId,
      consumerType: 'chat_message',
      consumerId: 'msg_kb_ref',
    });
    expect(msgCheck.hasDeletedSource).toBe(true);

    expect(
      await evaluateKnowledgeSourceAvailability({
        userId: ownerId,
        knowledgeBaseId: kbToDelete.id,
      })
    ).toBe('deleted');
    expect(
      await evaluateKnowledgeSourceAvailability({
        userId: ownerId,
        faqId: faq.id,
      })
    ).toBe('deleted');
  });

  it('归档库必须返回 archived 且绝不误报为 deleted，恢复活跃后自动恢复 available', async () => {
    const kb = await createKb('归档状态测试库', 'active');
    const { doc } = await createReadyDocWithVersions(kb.id, 'archived_doc.docx');
    await prisma.knowledgeBase.update({
      where: { id: kb.id },
      data: { status: 'archived' },
    });
    await registerKnowledgeSourceDependencies([
      {
        userId: ownerId,
        consumerType: 'chat_message',
        consumerId: 'msg_arch_1',
        sourceKnowledgeBaseId: kb.id,
        sourceDocumentId: doc.id,
        sourceDocumentVersion: 1,
      },
    ]);

    expect(
      await evaluateKnowledgeSourceAvailability({
        userId: ownerId,
        knowledgeBaseId: kb.id,
        documentId: doc.id,
        documentVersion: 1,
      })
    ).toBe('archived');

    // 请求未就绪的 v2 在归档状态下仍优先识别 archived（或恢复后识别 version_not_ready）
    const depArchived = await evaluateConsumerSourceDependencies({
      userId: ownerId,
      consumerType: 'chat_message',
      consumerId: 'msg_arch_1',
    });
    expect(depArchived.hasArchivedSource).toBe(true);
    expect(depArchived.hasDeletedSource).toBe(false);

    // 恢复活跃
    await prisma.knowledgeBase.update({
      where: { id: kb.id },
      data: { status: 'active' },
    });

    expect(
      await evaluateKnowledgeSourceAvailability({
        userId: ownerId,
        knowledgeBaseId: kb.id,
        documentId: doc.id,
        documentVersion: 1,
      })
    ).toBe('available');
    expect(
      await evaluateKnowledgeSourceAvailability({
        userId: ownerId,
        knowledgeBaseId: kb.id,
        documentId: doc.id,
        documentVersion: 2,
      })
    ).toBe('version_not_ready');

    const depRestored = await evaluateConsumerSourceDependencies({
      userId: ownerId,
      consumerType: 'chat_message',
      consumerId: 'msg_arch_1',
    });
    expect(depRestored.hasArchivedSource).toBe(false);
    expect(depRestored.hasDeletedSource).toBe(false);
  });

  it('drainStorageReclaimTasks 应跳过被活跃资产引用的键，并在删除失败退避后支持幂等重试', async () => {
    const kb = await createKb('安全回收测试库');
    const sharedKey = `docs/${ownerId}/${kb.id}/shared_copy.md`;
    const orphanKey = `docs/${ownerId}/${kb.id}/orphan_retry.md`;

    await prisma.document.create({
      data: {
        knowledgeBaseId: kb.id,
        userId: ownerId,
        name: '活跃独立副本.md',
        storageKey: sharedKey,
        servingStorageKey: sharedKey,
        servingVersion: 1,
        status: 'ready',
      },
    });

    expect(await isStorageKeyReferencedByLiveAsset(sharedKey)).toBe(true);
    expect(await isStorageKeyReferencedByLiveAsset(orphanKey)).toBe(false);

    const enqueued = await enqueueStorageReclaimTasks([
      { userId: ownerId, knowledgeBaseId: kb.id, storageKey: sharedKey, reason: 'document_deleted' },
      { userId: ownerId, knowledgeBaseId: kb.id, storageKey: orphanKey, reason: 'document_deleted' },
    ]);
    expect(enqueued.length).toBe(2);

    const deletedKeys: string[] = [];
    let shouldFail = true;
    const mockStorage = {
      delete: vi.fn(async (key: string) => {
        if (shouldFail) {
          throw new Error('对象存储暂时不可用');
        }
        deletedKeys.push(key);
      }),
    };

    const baseNow = new Date('2026-12-28T12:00:00.000Z');
    const firstDrain = await drainStorageReclaimTasks({
      storage: mockStorage,
      userId: ownerId,
      taskIds: enqueued.map((t) => t.id),
      now: baseNow,
    });
    expect(firstDrain.skippedReferenced).toBe(1);
    expect(firstDrain.failed).toBe(1);
    expect(deletedKeys).toEqual([]);

    const sharedTask = await prisma.storageReclaimTask.findUnique({ where: { id: enqueued[0].id } });
    const orphanTask = await prisma.storageReclaimTask.findUnique({ where: { id: enqueued[1].id } });
    expect(sharedTask?.status).toBe('skipped_referenced');
    expect(orphanTask?.status).toBe('pending');
    expect(orphanTask?.attemptCount).toBe(1);
    expect(orphanTask?.nextRetryAt).not.toBeNull();

    // 退避到期后再次执行回收成功
    shouldFail = false;
    const retryDrain = await drainStorageReclaimTasks({
      storage: mockStorage,
      userId: ownerId,
      taskIds: enqueued.map((t) => t.id),
      now: new Date(orphanTask!.nextRetryAt!.getTime() + 1000),
    });
    expect(retryDrain.reclaimed).toBe(1);
    expect(deletedKeys).toEqual([orphanKey]);

    const doneTask = await prisma.storageReclaimTask.findUnique({ where: { id: enqueued[1].id } });
    expect(doneTask?.status).toBe('reclaimed');
    expect(doneTask?.reclaimedAt).not.toBeNull();
  });

  it('softDeleteUserDocument 在完整 Prisma 客户端下应复用失效删除原语', async () => {
    const kb = await createKb('渠道撤回测试库');
    const { doc } = await createReadyDocWithVersions(kb.id, 'channel_doc.md');

    const res = await softDeleteUserDocument({ userId: ownerId, documentId: doc.id });
    expect(res.ok).toBe(true);

    const tombstone = await prisma.knowledgeSourceTombstone.findUnique({
      where: {
        userId_sourceType_sourceId: {
          userId: ownerId,
          sourceType: 'document',
          sourceId: doc.id,
        },
      },
    });
    expect(tombstone?.reason).toBe('deleted');

    const chunks = await prisma.documentChunk.count({ where: { documentId: doc.id } });
    expect(chunks).toBe(0);
  });
});
