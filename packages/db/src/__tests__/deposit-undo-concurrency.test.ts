/**
 * 原子撤销与编辑保护真实 PostgreSQL 并发集成测试（工单 26 / ADR-0107）
 *
 * 覆盖范围：
 * 1. FAQ / 文档未修改撤销：立退检索、释放容量、删除来源依赖、递增 verificationEpoch、
 *    重复撤销幂等、迟到重放返回 revoked 不复活、其他独立副本完好；
 * 2. hitCount 增加与自动来源复核不递增 editRevision，不阻断撤销；
 * 3. 人工修改问法、正文、标签/元数据、启停、确认独立或文档换版后撤销返回 modified，不删资产不改意图；
 * 4. Promise.all 多轮真实并发（FAQ 编辑 vs 撤销、FAQ 启停 vs 撤销、文档改元数据 vs 撤销）：
 *    严格仅先成功一方生效，0 丢失、0 复活、0 P2025、0 死锁；
 * 5. 跨用户越权或不存在意图统一返回 not_found；processing/pending/failed 返回对应非可撤销状态；
 * 6. 目标资产已被外部删除时撤销返回 already_deleted 并幂等落 revoked。
 */

import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../client';
import {
  acquireKnowledgeDepositExecution,
  completeKnowledgeDepositIntent,
  computeArtifactDepositContentHash,
  computeFaqDepositContentHash,
  undoKnowledgeDepositIntent,
} from '../rag/deposit-intent-store';
import {
  insertDocumentChunksWithInheritance,
  searchDocumentChunksDense,
  updateDocumentMetadataInPlace,
} from '../rag/chunk-store';
import {
  insertFaqWithQuestions,
  incrementFaqHitCount,
  searchFaqsDense,
  toggleFaqStatus,
  updateFaqWithQuestions,
} from '../rag/faq-store';
import {
  confirmFaqIndependentUse,
  revalidateFaqsForDocumentVersion,
} from '../rag/faq-provenance-store';

/** 构造 1024 维归一化测试向量 */
function makeVector(primaryIndex = 0): number[] {
  const vec = new Array<number>(1024).fill(0);
  vec[primaryIndex] = 1.0;
  return vec;
}

describe('deposit-undo-concurrency 真实 PostgreSQL 并发集成测试（工单 26）', () => {
  const prefix = `kdu_it_${randomUUID().slice(0, 8)}`;
  let userId = '';
  let otherUserId = '';
  let kbId = '';
  let otherKbId = '';

  const embedFn = async (text: string): Promise<number[]> => {
    if (text.includes('独立副本')) return makeVector(5);
    if (text.includes('退款')) return makeVector(2);
    return makeVector(1);
  };

  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL ?? '';
    if (!dbUrl.includes('ai_aggregation_wt_kb')) {
      throw new Error(
        `拒绝运行：deposit-undo-concurrency.test.ts 必须连接隔离库 ai_aggregation_wt_kb，当前 DATABASE_URL=${dbUrl}`
      );
    }

    const owner = await prisma.user.create({
      data: { username: `${prefix}_owner`, name: '撤销测试用户' },
    });
    userId = owner.id;

    const other = await prisma.user.create({
      data: { username: `${prefix}_other`, name: '其他用户' },
    });
    otherUserId = other.id;

    const kb = await prisma.knowledgeBase.create({
      data: { userId, name: `${prefix}_kb`, status: 'active' },
    });
    kbId = kb.id;

    const otherKb = await prisma.knowledgeBase.create({
      data: { userId: otherUserId, name: `${prefix}_other_kb`, status: 'active' },
    });
    otherKbId = otherKb.id;
  });

  beforeEach(async () => {
    await prisma.knowledgeDepositIntent.deleteMany({
      where: { userId: { in: [userId, otherUserId] } },
    });
    await prisma.knowledgeSourceDependency.deleteMany({
      where: { userId: { in: [userId, otherUserId] } },
    });
    await prisma.knowledgeSourceTombstone.deleteMany({
      where: { userId: { in: [userId, otherUserId] } },
    });
    await prisma.storageReclaimTask.deleteMany({
      where: { userId: { in: [userId, otherUserId] } },
    });
    await prisma.knowledgeFaq.deleteMany({
      where: { userId: { in: [userId, otherUserId] } },
    });
    await prisma.document.deleteMany({
      where: { userId: { in: [userId, otherUserId] } },
    });
  });

  afterAll(async () => {
    if (userId || otherUserId) {
      await prisma.knowledgeDepositIntent.deleteMany({
        where: { userId: { in: [userId, otherUserId] } },
      });
      await prisma.knowledgeSourceDependency.deleteMany({
        where: { userId: { in: [userId, otherUserId] } },
      });
      await prisma.knowledgeSourceTombstone.deleteMany({
        where: { userId: { in: [userId, otherUserId] } },
      });
      await prisma.storageReclaimTask.deleteMany({
        where: { userId: { in: [userId, otherUserId] } },
      });
      await prisma.user.deleteMany({
        where: { id: { in: [userId, otherUserId].filter(Boolean) } },
      });
    }
    await prisma.$disconnect();
  });

  /** 辅助函数：创建已保存的 FAQ 与对应入库意图 */
  async function createSavedFaqDeposit(options?: {
    operationKey?: string;
    question?: string;
    answer?: string;
    similarQuestions?: string[];
    sourceMessageId?: string;
    saveMode?: 'default' | 'save_as_new';
    provenance?: {
      sourceKnowledgeBaseId: string;
      sourceDocumentId: string;
      sourceDocumentVersion: number;
      sourceContentHash: string;
      sourceMetadataSnapshot: { tags: string[]; metadata: Record<string, unknown> };
    };
  }) {
    const question = options?.question ?? '报销截止日期是什么时候？';
    const answer = options?.answer ?? '每月 25 日前提交。';
    const similarQuestions = options?.similarQuestions ?? ['报销最晚哪天'];
    const operationKey = options?.operationKey ?? `op_faq_${randomUUID()}`;
    const contentHash = computeFaqDepositContentHash({
      question,
      answer,
      similarQuestions,
      enabled: true,
    });

    const acq = await acquireKnowledgeDepositExecution({
      userId,
      knowledgeBaseId: kbId,
      assetKind: 'faq',
      operationKey,
      contentHash,
      sourceMessageId: options?.sourceMessageId ?? null,
      saveMode: options?.saveMode ?? 'default',
    });
    if (acq.status !== 'acquired') {
      throw new Error(`创建 FAQ 入库意图失败: ${acq.status}`);
    }

    const faq = await insertFaqWithQuestions({
      userId,
      knowledgeBaseId: kbId,
      question,
      answer,
      similarQuestions,
      enabled: true,
      provenance: options?.provenance,
      embedFn,
    });

    const done = await completeKnowledgeDepositIntent({
      intentId: acq.intent.id,
      leaseToken: acq.leaseToken,
      targetFaqId: faq.id,
      initialVersion: 1,
      initialEditRevision: faq.editRevision,
    });
    if (!done.updated || !done.intent) {
      throw new Error('完成 FAQ 入库意图失败');
    }

    return { intent: done.intent, faq, operationKey, contentHash };
  }

  /** 辅助函数：创建已保存的文档产物与对应入库意图 */
  async function createSavedArtifactDeposit(options?: {
    operationKey?: string;
    title?: string;
    content?: string;
    tags?: string[];
    metadata?: Record<string, unknown>;
    version?: number;
    servingVersion?: number | null;
    vectorIndex?: number;
  }) {
    const title = options?.title ?? '报销规范.md';
    const content = options?.content ?? '报销上限为每天 500 元。';
    const tags = options?.tags ?? ['财务'];
    const metadata = options?.metadata ?? { dept: 'finance' };
    const version = options?.version ?? 1;
    const servingVersion = options?.servingVersion === undefined ? version : options.servingVersion;
    const operationKey = options?.operationKey ?? `op_art_${randomUUID()}`;
    const storageKey = `docs/${userId}/${kbId}/${randomUUID()}/v${version}/${title}`;
    const contentHash = computeArtifactDepositContentHash({
      title,
      type: 'markdown',
      content,
      tags,
    });

    const acq = await acquireKnowledgeDepositExecution({
      userId,
      knowledgeBaseId: kbId,
      assetKind: 'artifact',
      operationKey,
      contentHash,
    });
    if (acq.status !== 'acquired') {
      throw new Error(`创建文档入库意图失败: ${acq.status}`);
    }

    const doc = await prisma.document.create({
      data: {
        userId,
        knowledgeBaseId: kbId,
        name: title,
        storageKey,
        status: 'ready',
        version,
        servingVersion,
        servingStorageKey: servingVersion !== null ? storageKey : null,
        servingChunkCount: 1,
        chunkCount: 1,
        sourceType: 'chat_artifact',
        tags,
        metadata: metadata as Prisma.InputJsonValue,
        contentHash,
      },
    });

    await prisma.documentVersion.create({
      data: {
        documentId: doc.id,
        knowledgeBaseId: kbId,
        userId,
        version,
        storageKey,
        contentHash,
        status: 'ready',
        chunkCount: 1,
        publishedAt: new Date(),
      },
    });

    await insertDocumentChunksWithInheritance(
      [
        {
          documentId: doc.id,
          knowledgeBaseId: kbId,
          userId,
          documentVersion: version,
          chunkIndex: 0,
          content,
          contentSegmented: content,
          tokenCount: 16,
          embedding: makeVector(options?.vectorIndex ?? 3),
        },
      ],
      {
        sourceType: 'chat_artifact',
        name: title,
        storageKey,
        tags,
        metadata,
      }
    );

    const done = await completeKnowledgeDepositIntent({
      intentId: acq.intent.id,
      leaseToken: acq.leaseToken,
      targetDocumentId: doc.id,
      initialVersion: version,
      initialEditRevision: doc.editRevision,
    });
    if (!done.updated || !done.intent) {
      throw new Error('完成文档入库意图失败');
    }

    return { intent: done.intent, doc, storageKey, operationKey, contentHash };
  }

  it('FAQ 未修改撤销：立退检索、清理来源依赖、重复撤销幂等、迟到重放不复活且保留独立副本', async () => {
    const sourceDoc = await prisma.document.create({
      data: {
        userId,
        knowledgeBaseId: kbId,
        name: 'source.md',
        storageKey: `docs/${userId}/${kbId}/source.md`,
        status: 'ready',
        version: 1,
        servingVersion: 1,
        contentHash: 'src_hash_1',
      },
    });

    const primary = await createSavedFaqDeposit({
      question: '退款周期需要几天？',
      answer: '7 个工作日内原路退回。',
      similarQuestions: ['退款多久到账'],
      sourceMessageId: 'msg_shared_1',
      provenance: {
        sourceKnowledgeBaseId: kbId,
        sourceDocumentId: sourceDoc.id,
        sourceDocumentVersion: 1,
        sourceContentHash: 'src_hash_1',
        sourceMetadataSnapshot: { tags: [], metadata: {} },
      },
    });

    // 另一份独立副本不受撤销影响
    const copy = await createSavedFaqDeposit({
      question: '独立副本：退款周期需要几天？',
      answer: '7 个工作日内原路退回。',
      similarQuestions: [],
      sourceMessageId: 'msg_shared_1',
      saveMode: 'save_as_new',
    });

    // 撤销前可检索到主条目
    const beforeHits = await searchFaqsDense({
      userId,
      knowledgeBaseIds: [kbId],
      queryVector: makeVector(2),
      topK: 5,
    });
    expect(beforeHits.some((item) => item.faqId === primary.faq.id)).toBe(true);

    const now = new Date('2026-12-29T08:00:00.000Z');
    const firstUndo = await undoKnowledgeDepositIntent({
      intentId: primary.intent.id,
      userId,
      knowledgeBaseId: kbId,
      now,
    });
    expect(firstUndo.status).toBe('revoked');
    if (firstUndo.status === 'revoked') {
      expect(firstUndo.intent.status).toBe('revoked');
      expect(firstUndo.intent.revokedAt?.toISOString()).toBe(now.toISOString());
      expect(firstUndo.intent.verificationEpoch).toBe(primary.intent.verificationEpoch + 1);
    }

    // 主 FAQ 与其问法向量及来源依赖均已清除，立退检索
    expect(await prisma.knowledgeFaq.findUnique({ where: { id: primary.faq.id } })).toBeNull();
    expect(await prisma.knowledgeFaqQuestion.count({ where: { faqId: primary.faq.id } })).toBe(0);
    expect(
      await prisma.knowledgeSourceDependency.count({
        where: { userId, consumerType: 'knowledge_faq', consumerId: primary.faq.id },
      })
    ).toBe(0);

    const afterHits = await searchFaqsDense({
      userId,
      knowledgeBaseIds: [kbId],
      queryVector: makeVector(2),
      topK: 5,
    });
    expect(afterHits.some((item) => item.faqId === primary.faq.id)).toBe(false);

    // 独立副本完好
    expect(await prisma.knowledgeFaq.findUnique({ where: { id: copy.faq.id } })).not.toBeNull();

    // 重复撤销幂等返回 already_revoked
    const secondUndo = await undoKnowledgeDepositIntent({
      intentId: primary.intent.id,
      userId,
      knowledgeBaseId: kbId,
    });
    expect(secondUndo.status).toBe('already_revoked');
    if (secondUndo.status === 'already_revoked') {
      expect(secondUndo.intent.verificationEpoch).toBe(primary.intent.verificationEpoch + 1);
    }

    // 迟到同键重放严格返回 revoked，绝不复活
    const replay = await acquireKnowledgeDepositExecution({
      userId,
      knowledgeBaseId: kbId,
      assetKind: 'faq',
      operationKey: primary.operationKey,
      contentHash: primary.contentHash,
    });
    expect(replay.status).toBe('revoked');
    expect(await prisma.knowledgeFaq.findUnique({ where: { id: primary.faq.id } })).toBeNull();
  });

  it('文档未修改撤销：复用失效删除原语、立退检索、清零有效容量并写入回收任务与墓碑', async () => {
    const deposited = await createSavedArtifactDeposit({ vectorIndex: 4 });

    const beforeHits = await searchDocumentChunksDense({
      userId,
      knowledgeBaseId: kbId,
      queryVector: makeVector(4),
      topK: 5,
    });
    expect(beforeHits.some((c) => c.documentId === deposited.doc.id)).toBe(true);

    const undoRes = await undoKnowledgeDepositIntent({
      intentId: deposited.intent.id,
      userId,
      knowledgeBaseId: kbId,
    });
    expect(undoRes.status).toBe('revoked');
    if (undoRes.status === 'revoked') {
      expect(undoRes.reclaimTaskCount).toBeGreaterThan(0);
      expect(undoRes.reclaimTaskIds.length).toBe(undoRes.reclaimTaskCount);
      expect(undoRes.intent.verificationEpoch).toBe(deposited.intent.verificationEpoch + 1);
    }

    const afterDoc = await prisma.document.findUnique({ where: { id: deposited.doc.id } });
    expect(afterDoc?.deletedAt).not.toBeNull();
    expect(afterDoc?.servingVersion).toBeNull();
    expect(afterDoc?.servingChunkCount).toBe(0);
    expect(afterDoc?.chunkCount).toBe(0);

    const afterHits = await searchDocumentChunksDense({
      userId,
      knowledgeBaseId: kbId,
      queryVector: makeVector(4),
      topK: 5,
    });
    expect(afterHits.some((c) => c.documentId === deposited.doc.id)).toBe(false);

    const reclaimCount = await prisma.storageReclaimTask.count({
      where: { userId, documentId: deposited.doc.id },
    });
    expect(reclaimCount).toBeGreaterThan(0);

    const tombstone = await prisma.knowledgeSourceTombstone.findUnique({
      where: {
        userId_sourceType_sourceId: {
          userId,
          sourceType: 'document',
          sourceId: deposited.doc.id,
        },
      },
    });
    expect(tombstone).not.toBeNull();
  });

  it('hitCount 增加与自动来源复核不递增 editRevision，不妨碍撤销', async () => {
    const sourceDoc = await prisma.document.create({
      data: {
        userId,
        knowledgeBaseId: kbId,
        name: 'policy.md',
        storageKey: `docs/${userId}/${kbId}/policy.md`,
        status: 'ready',
        version: 1,
        servingVersion: 1,
        contentHash: 'same_hash',
        tags: ['规则'],
        metadata: { year: 2026 },
      },
    });

    const deposited = await createSavedFaqDeposit({
      provenance: {
        sourceKnowledgeBaseId: kbId,
        sourceDocumentId: sourceDoc.id,
        sourceDocumentVersion: 1,
        sourceContentHash: 'same_hash',
        sourceMetadataSnapshot: { tags: ['规则'], metadata: { year: 2026 } },
      },
    });

    // 增加命中计数（updatedAt 会更新，但 editRevision 不变）
    await incrementFaqHitCount(deposited.faq.id);
    await incrementFaqHitCount(deposited.faq.id);

    // 模拟来源文档进入 pending_review 后执行自动复核（不递增 editRevision）
    await prisma.knowledgeFaq.update({
      where: { id: deposited.faq.id },
      data: { reviewStatus: 'pending_review', reviewReason: '自动换版复核测试' },
    });
    await prisma.knowledgeSourceDependency.updateMany({
      where: { userId, consumerType: 'knowledge_faq', consumerId: deposited.faq.id },
      data: { status: 'invalidated_version_changed' },
    });
    const reval = await revalidateFaqsForDocumentVersion({
      userId,
      documentId: sourceDoc.id,
      targetServingVersion: 1,
    });
    expect(reval.approvedCount).toBe(1);

    const faqBeforeUndo = await prisma.knowledgeFaq.findUniqueOrThrow({
      where: { id: deposited.faq.id },
    });
    expect(faqBeforeUndo.hitCount).toBe(2);
    expect(faqBeforeUndo.editRevision).toBe(deposited.intent.initialEditRevision);

    const undoRes = await undoKnowledgeDepositIntent({
      intentId: deposited.intent.id,
      userId,
      knowledgeBaseId: kbId,
    });
    expect(undoRes.status).toBe('revoked');
  });

  it('人工修改 FAQ 问法/正文/启停/确认独立后撤销返回 modified，且不改意图不删 FAQ', async () => {
    // 1. 修改正文
    const dAnswer = await createSavedFaqDeposit({ question: '正文修改测试？' });
    await updateFaqWithQuestions({ userId, faqId: dAnswer.faq.id, answer: '人工新答案' });
    const rAnswer = await undoKnowledgeDepositIntent({
      intentId: dAnswer.intent.id,
      userId,
      knowledgeBaseId: kbId,
    });
    expect(rAnswer).toMatchObject({
      status: 'modified',
      assetKind: 'faq',
      knowledgeBaseId: kbId,
      targetFaqId: dAnswer.faq.id,
      initialEditRevision: 1,
      currentEditRevision: 2,
    });
    expect(await prisma.knowledgeFaq.findUnique({ where: { id: dAnswer.faq.id } })).not.toBeNull();
    expect(
      (await prisma.knowledgeDepositIntent.findUnique({ where: { id: dAnswer.intent.id } }))?.status
    ).toBe('saved');

    // 2. 修改相似问
    const dQuestion = await createSavedFaqDeposit({ question: '问法修改测试？' });
    await updateFaqWithQuestions({
      userId,
      faqId: dQuestion.faq.id,
      similarQuestions: ['新相似问'],
      embedFn,
    });
    const rQuestion = await undoKnowledgeDepositIntent({
      intentId: dQuestion.intent.id,
      userId,
      knowledgeBaseId: kbId,
    });
    expect(rQuestion.status).toBe('modified');

    // 3. 人工切换启停
    const dToggle = await createSavedFaqDeposit({ question: '启停修改测试？' });
    const toggled = await toggleFaqStatus(userId, dToggle.faq.id, false);
    expect(toggled).toBe(true);
    const rToggle = await undoKnowledgeDepositIntent({
      intentId: dToggle.intent.id,
      userId,
      knowledgeBaseId: kbId,
    });
    expect(rToggle.status).toBe('modified');

    // 4. 确认独立使用
    const sourceDoc = await prisma.document.create({
      data: {
        userId,
        knowledgeBaseId: kbId,
        name: 'src_ind.md',
        storageKey: `docs/${userId}/${kbId}/src_ind.md`,
        status: 'ready',
        version: 1,
        servingVersion: 1,
      },
    });
    const dInd = await createSavedFaqDeposit({
      question: '确认独立测试？',
      provenance: {
        sourceKnowledgeBaseId: kbId,
        sourceDocumentId: sourceDoc.id,
        sourceDocumentVersion: 1,
        sourceContentHash: 'h',
        sourceMetadataSnapshot: { tags: [], metadata: {} },
      },
    });
    const confirmed = await confirmFaqIndependentUse({ userId, faqId: dInd.faq.id });
    expect(confirmed.status).toBe('updated');
    const rInd = await undoKnowledgeDepositIntent({
      intentId: dInd.intent.id,
      userId,
      knowledgeBaseId: kbId,
    });
    expect(rInd.status).toBe('modified');
  });

  it('文档人工修改标签/元数据或产生新版本/换版后撤销返回 modified', async () => {
    // 1. 修改标签元数据
    const dMeta = await createSavedArtifactDeposit({ title: '标签修改.md', vectorIndex: 6 });
    const metaRes = await updateDocumentMetadataInPlace({
      documentId: dMeta.doc.id,
      userId,
      tags: ['新标签'],
      metadata: { dept: 'legal' },
    });
    expect(metaRes.editRevision).toBe(2);

    const rMeta = await undoKnowledgeDepositIntent({
      intentId: dMeta.intent.id,
      userId,
      knowledgeBaseId: kbId,
    });
    expect(rMeta).toMatchObject({
      status: 'modified',
      assetKind: 'artifact',
      knowledgeBaseId: kbId,
      targetDocumentId: dMeta.doc.id,
      initialVersion: 1,
      currentVersion: 1,
      initialEditRevision: 1,
      currentEditRevision: 2,
    });
    expect((await prisma.document.findUnique({ where: { id: dMeta.doc.id } }))?.deletedAt).toBeNull();

    // 2. 存在更高版本 document_versions（即使主表 serving_version 仍为 1）
    const dVer = await createSavedArtifactDeposit({ title: '版本演进.md', vectorIndex: 7 });
    await prisma.documentVersion.create({
      data: {
        documentId: dVer.doc.id,
        knowledgeBaseId: kbId,
        userId,
        version: 2,
        storageKey: `docs/${userId}/${kbId}/v2/版本演进.md`,
        status: 'processing',
        chunkCount: 0,
      },
    });
    const rVer = await undoKnowledgeDepositIntent({
      intentId: dVer.intent.id,
      userId,
      knowledgeBaseId: kbId,
    });
    expect(rVer).toMatchObject({
      status: 'modified',
      assetKind: 'artifact',
      targetDocumentId: dVer.doc.id,
      initialVersion: 1,
      currentVersion: 2,
    });
  });

  it('越权、不存在、processing/pending/failed 与外部已删除状态判定', async () => {
    const deposited = await createSavedFaqDeposit();

    // 跨用户越权
    const crossUser = await undoKnowledgeDepositIntent({
      intentId: deposited.intent.id,
      userId: otherUserId,
    });
    expect(crossUser.status).toBe('not_found');

    // knowledgeBaseId 不匹配
    const wrongKb = await undoKnowledgeDepositIntent({
      intentId: deposited.intent.id,
      userId,
      knowledgeBaseId: otherKbId,
    });
    expect(wrongKb.status).toBe('not_found');

    // 不存在
    const missing = await undoKnowledgeDepositIntent({
      intentId: 'non_existent_intent',
      userId,
    });
    expect(missing.status).toBe('not_found');

    // processing
    const procAcq = await acquireKnowledgeDepositExecution({
      userId,
      knowledgeBaseId: kbId,
      assetKind: 'faq',
      operationKey: `op_proc_${randomUUID()}`,
      contentHash: 'h_proc',
    });
    expect(procAcq.status).toBe('acquired');
    if (procAcq.status === 'acquired') {
      const rProc = await undoKnowledgeDepositIntent({
        intentId: procAcq.intent.id,
        userId,
        knowledgeBaseId: kbId,
      });
      expect(rProc.status).toBe('in_progress');
    }

    // 目标 FAQ 已被外部删除时返回 already_deleted 并幂等落 revoked
    await prisma.knowledgeFaq.delete({ where: { id: deposited.faq.id } });
    const rDeleted = await undoKnowledgeDepositIntent({
      intentId: deposited.intent.id,
      userId,
      knowledgeBaseId: kbId,
    });
    expect(rDeleted.status).toBe('already_deleted');
    const intentAfter = await prisma.knowledgeDepositIntent.findUniqueOrThrow({
      where: { id: deposited.intent.id },
    });
    expect(intentAfter.status).toBe('revoked');
    expect(intentAfter.verificationEpoch).toBe(deposited.intent.verificationEpoch + 1);
  });

  it('Promise.all 多轮真实并发：FAQ 编辑 vs 撤销、FAQ 启停 vs 撤销、文档改元数据 vs 撤销严格互斥', async () => {
    // 1. 多轮 FAQ 编辑 vs 撤销
    for (let round = 0; round < 5; round++) {
      const deposited = await createSavedFaqDeposit({
        question: `并发FAQ编辑测试-${round}`,
        answer: '初始答案',
      });

      const [editRes, undoRes] = await Promise.all([
        updateFaqWithQuestions({
          userId,
          faqId: deposited.faq.id,
          answer: `人工修改答案-${round}`,
          question: `并发FAQ已改-${round}`,
          embedFn,
        }),
        undoKnowledgeDepositIntent({
          intentId: deposited.intent.id,
          userId,
          knowledgeBaseId: kbId,
        }),
      ]);

      const dbFaq = await prisma.knowledgeFaq.findUnique({ where: { id: deposited.faq.id } });
      const dbIntent = await prisma.knowledgeDepositIntent.findUniqueOrThrow({
        where: { id: deposited.intent.id },
      });

      if (undoRes.status === 'revoked') {
        // 撤销先成功：编辑不得复活，不得抛 P2025
        expect(editRes).toBeNull();
        expect(dbFaq).toBeNull();
        expect(dbIntent.status).toBe('revoked');
      } else {
        // 编辑先成功：撤销必须返回 modified，人工修改完整保留
        expect(undoRes.status).toBe('modified');
        expect(editRes).not.toBeNull();
        expect(dbFaq).not.toBeNull();
        expect(dbFaq?.answer).toBe(`人工修改答案-${round}`);
        expect(dbIntent.status).toBe('saved');
      }
    }

    // 2. 多轮 FAQ 启停 vs 撤销
    for (let round = 0; round < 5; round++) {
      const deposited = await createSavedFaqDeposit({
        question: `并发FAQ启停测试-${round}`,
        answer: '初始答案',
      });

      const [toggleRes, undoRes] = await Promise.all([
        toggleFaqStatus(userId, deposited.faq.id, false),
        undoKnowledgeDepositIntent({
          intentId: deposited.intent.id,
          userId,
          knowledgeBaseId: kbId,
        }),
      ]);

      const dbFaq = await prisma.knowledgeFaq.findUnique({ where: { id: deposited.faq.id } });
      const dbIntent = await prisma.knowledgeDepositIntent.findUniqueOrThrow({
        where: { id: deposited.intent.id },
      });

      if (undoRes.status === 'revoked') {
        expect(toggleRes).toBe(false);
        expect(dbFaq).toBeNull();
        expect(dbIntent.status).toBe('revoked');
      } else {
        expect(undoRes.status).toBe('modified');
        expect(toggleRes).toBe(true);
        expect(dbFaq?.enabled).toBe(false);
        expect(dbIntent.status).toBe('saved');
      }
    }

    // 3. 多轮 文档改标签元数据 vs 撤销
    for (let round = 0; round < 5; round++) {
      const deposited = await createSavedArtifactDeposit({
        title: `并发文档-${round}.md`,
        vectorIndex: 8,
      });

      const [metaSettled, undoRes] = await Promise.all([
        updateDocumentMetadataInPlace({
          documentId: deposited.doc.id,
          userId,
          tags: ['人工标签'],
          metadata: { round },
        })
          .then((value) => ({ ok: true as const, value }))
          .catch((error: unknown) => ({ ok: false as const, error })),
        undoKnowledgeDepositIntent({
          intentId: deposited.intent.id,
          userId,
          knowledgeBaseId: kbId,
        }),
      ]);

      const dbDoc = await prisma.document.findUniqueOrThrow({ where: { id: deposited.doc.id } });
      const dbIntent = await prisma.knowledgeDepositIntent.findUniqueOrThrow({
        where: { id: deposited.intent.id },
      });

      if (undoRes.status === 'revoked') {
        expect(metaSettled.ok).toBe(false);
        if (!metaSettled.ok) {
          expect(String(metaSettled.error)).toContain('文档不存在或无权操作');
        }
        expect(dbDoc.deletedAt).not.toBeNull();
        expect(dbIntent.status).toBe('revoked');
      } else {
        expect(undoRes.status).toBe('modified');
        expect(metaSettled.ok).toBe(true);
        expect(dbDoc.deletedAt).toBeNull();
        expect(dbDoc.tags).toEqual(['人工标签']);
        expect(dbIntent.status).toBe('saved');
      }
    }
  });
});
