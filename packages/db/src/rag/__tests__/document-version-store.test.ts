/**
 * 文档双版本存储与并发原子切换集成测试 (ADR-0108 · 工单 03)
 *
 * 严格运行于隔离 PostgreSQL 数据库 ai_aggregation_wt_kb：
 * 1. 乐观锁并发重传：同预期版本并发覆盖仅一方成功，另一方抛出冲突且不改写原 servingVersion；
 * 2. 有效切片容量统计：仅统计未删除文档的当前有效检索版本，构建中版本不挤占容量；
 * 3. 发布事务原子门控：v1 服务中、v3 已受理时迟到 v2 抛 StaleDocumentVersionError，不改变状态；
 * 4. 串行化与标签不丢：构建期间修改标签和属性，发布时重读合并，仅合并解析负责字段 outline；
 * 5. 原子切换与回滚：失败时整体回滚保留 v1 可查；
 * 6. 检索严格按版本核对：默认只查 servingVersion，显式指定未就绪版本返回空不拿旧版代答；
 * 7. 新版构建失败或迟到任务失败保护：保留 v1 服务状态与可检索性。
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  if (!process.env.DATABASE_URL) {
    process.env.DATABASE_URL = 'postgresql://weixiaoyu@localhost:5432/ai_aggregation_wt_kb';
  }
});

import { prisma } from '../../client';
import {
  replaceDocumentChunksInTransaction,
  searchDocumentChunksDense,
  searchDocumentChunksLexical,
  getSequentialChapterChunks,
  updateDocumentMetadataInPlace,
} from '../chunk-store';
import {
  createDispatchIntentInTransaction,
  claimDispatchExecution,
  recordDispatchFailure,
} from '../document-dispatch-store';
import {
  DocumentVersionConflictError,
  DocumentCapacityExceededError,
  StaleDocumentVersionError,
  DocumentUnavailableError,
  countActiveServingChunksByUser,
  findDocumentVersion,
  submitDocumentReuploadVersionInTransaction,
  markDocumentVersionProcessing,
} from '../document-version-store';

function makeVector(seed: number): number[] {
  const vec = new Array(1024).fill(0);
  vec[0] = 1 - seed * 0.01;
  vec[1] = seed * 0.01;
  return vec;
}

describe('DocumentVersionStore 与双版本原子发布集成测试', () => {
  let userId: string;
  let kbId: string;

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: {
        username: `doc_ver_tester_${Date.now()}`,
        tokens: 10000,
      },
    });
    userId = user.id;

    const kb = await prisma.knowledgeBase.create({
      data: {
        userId,
        name: '双版本测试知识库',
      },
    });
    kbId = kb.id;
  });

  afterAll(async () => {
    if (userId) {
      await prisma.user.delete({ where: { id: userId } });
    }
    await prisma.$disconnect();
  });

  async function seedReadyV1Doc(name: string, content = '第一版正式内容：Alpha 规则说明') {
    const doc = await prisma.document.create({
      data: {
        knowledgeBaseId: kbId,
        userId,
        name,
        storageKey: `docs/${userId}/placeholder/v1/${name}`,
        status: 'pending',
        version: 1,
        contentHash: 'hash-v1',
        tags: ['初始标签'],
        metadata: { dept: '研发部', year: '2026' },
      },
    });
    const v1Key = `docs/${userId}/${doc.id}/v1/${name}`;
    await prisma.document.update({
      where: { id: doc.id },
      data: { storageKey: v1Key },
    });

    await prisma.$transaction(async (tx) => {
      await tx.documentVersion.create({
        data: {
          documentId: doc.id,
          knowledgeBaseId: kbId,
          userId,
          version: 1,
          storageKey: v1Key,
          contentHash: 'hash-v1',
          status: 'pending',
        },
      });
      await createDispatchIntentInTransaction(tx, {
        userId,
        knowledgeBaseId: kbId,
        documentId: doc.id,
        documentVersion: 1,
        channel: 'web_file',
        contentHash: 'hash-v1',
      });
    });

    const claim = await claimDispatchExecution({ documentId: doc.id, documentVersion: 1 });
    if (claim.status !== 'claimed') {
      throw new Error(`领取 v1 租约失败: ${claim.status}`);
    }

    await replaceDocumentChunksInTransaction({
      documentId: doc.id,
      version: 1,
      storageKey: v1Key,
      leaseToken: claim.leaseToken,
      chunks: [
        {
          documentId: doc.id,
          knowledgeBaseId: kbId,
          userId,
          documentVersion: 1,
          chunkIndex: 0,
          content,
          contentSegmented: content.replace(/[：，。]/g, ' '),
          headingPath: '第一章',
          tokenCount: 15,
          embedding: makeVector(1),
        },
      ],
      metadata: {
        outline: { nodes: [{ id: 'n1', title: 'v1大纲', level: 1, headingPath: '第一章' }] },
      },
      inheritance: {
        sourceType: 'file',
        name,
        storageKey: v1Key,
        tags: ['初始标签'],
        metadata: { dept: '研发部', year: '2026' },
      },
    });

    return { docId: doc.id, v1Key };
  }

  it('1. 重传 v2 并发乐观锁争写：仅一方成功，另一方抛出冲突且原 servingVersion 不变', async () => {
    const { docId, v1Key } = await seedReadyV1Doc('concurrent-reupload.md');

    const runAttempt = (suffix: string) =>
      prisma.$transaction((tx) =>
        submitDocumentReuploadVersionInTransaction(tx, {
          documentId: docId,
          knowledgeBaseId: kbId,
          userId,
          name: 'concurrent-reupload.md',
          expectedVersion: 1,
          storageKey: `docs/${userId}/${docId}/v2/${suffix}.md`,
          contentHash: `hash-${suffix}`,
          channel: 'web_file',
        })
      );

    const results = await Promise.allSettled([runAttempt('a'), runAttempt('b')]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const conflictErr = (rejected[0] as PromiseRejectedResult).reason;
    expect(conflictErr).toBeInstanceOf(DocumentVersionConflictError);
    expect(conflictErr.currentVersion).toBe(2);
    expect(conflictErr.servingVersion).toBe(1);

    const docAfter = await prisma.document.findUniqueOrThrow({ where: { id: docId } });
    expect(docAfter.version).toBe(2);
    expect(docAfter.servingVersion).toBe(1);
    expect(docAfter.servingStorageKey).toBe(v1Key);
    expect(docAfter.servingChunkCount).toBe(1);

    const v2 = await findDocumentVersion({ documentId: docId, version: 2 });
    expect(v2?.status).toBe('pending');
  });

  it('2. 有效切片容量仅统计未删除文档的当前有效检索版本，构建中不挤占容量', async () => {
    const capUser = await prisma.user.create({
      data: { username: `cap_user_${Date.now()}`, tokens: 10000 },
    });
    const capKb = await prisma.knowledgeBase.create({
      data: { userId: capUser.id, name: '容量测试库' },
    });

    try {
      const doc = await prisma.document.create({
        data: {
          knowledgeBaseId: capKb.id,
          userId: capUser.id,
          name: 'cap.md',
          storageKey: `docs/${capUser.id}/cap/v1/cap.md`,
          status: 'ready',
          version: 2,
          servingVersion: 1,
          servingStorageKey: `docs/${capUser.id}/cap/v1/cap.md`,
          servingChunkCount: 1,
          chunkCount: 1,
        },
      });

      // 插入 v1（服务中，1 片）和 v2（构建中，2 片）
      await prisma.$executeRaw`
        INSERT INTO "document_chunks" (
          "id", "document_id", "knowledge_base_id", "user_id",
          "document_version", "chunk_index", "content", "content_segmented",
          "token_count", "metadata", "embedding", "created_at"
        ) VALUES
          (${`cap_v1_${Date.now()}`}, ${doc.id}, ${capKb.id}, ${capUser.id}, 1, 0, 'v1', 'v1', 1, '{}'::jsonb, ${'[' + makeVector(1).join(',') + ']'}::vector, CURRENT_TIMESTAMP),
          (${`cap_v2_0_${Date.now()}`}, ${doc.id}, ${capKb.id}, ${capUser.id}, 2, 0, 'v2a', 'v2a', 1, '{}'::jsonb, ${'[' + makeVector(2).join(',') + ']'}::vector, CURRENT_TIMESTAMP),
          (${`cap_v2_1_${Date.now()}`}, ${doc.id}, ${capKb.id}, ${capUser.id}, 2, 1, 'v2b', 'v2b', 1, '{}'::jsonb, ${'[' + makeVector(3).join(',') + ']'}::vector, CURRENT_TIMESTAMP);
      `;

      // 有效切片数只应计入 servingVersion = 1 的那 1 片
      const activeCount = await countActiveServingChunksByUser(capUser.id);
      expect(activeCount).toBe(1);

      // 容量上限设为 1 时，重传应被拒绝且保留原可用版本 v1
      await expect(
        prisma.$transaction((tx) =>
          submitDocumentReuploadVersionInTransaction(tx, {
            documentId: doc.id,
            knowledgeBaseId: capKb.id,
            userId: capUser.id,
            name: 'cap.md',
            expectedVersion: 2,
            storageKey: `docs/${capUser.id}/cap/v3/cap.md`,
            contentHash: 'hash-v3',
            maxChunksPerUser: 1,
          })
        )
      ).rejects.toBeInstanceOf(DocumentCapacityExceededError);

      const unchanged = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
      expect(unchanged.version).toBe(2);
      expect(unchanged.servingVersion).toBe(1);
    } finally {
      await prisma.user.delete({ where: { id: capUser.id } });
    }
  });

  it('3. v1 服务中、v3 已受理时，迟到的 v2 发布与进度/失败均被拒绝且不改写当前状态', async () => {
    const { docId, v1Key } = await seedReadyV1Doc('late-v2.md');

    // 先提交 v2
    await prisma.$transaction((tx) =>
      submitDocumentReuploadVersionInTransaction(tx, {
        documentId: docId,
        knowledgeBaseId: kbId,
        userId,
        name: 'late-v2.md',
        expectedVersion: 1,
        storageKey: `docs/${userId}/${docId}/v2/late-v2.md`,
        contentHash: 'hash-v2',
      })
    );
    const v2Claim = await claimDispatchExecution({ documentId: docId, documentVersion: 2 });
    if (v2Claim.status !== 'claimed') throw new Error('v2 领取租约失败');

    // 再提交 v3（此时最新提交版本推进至 3，当前服务版本仍为 1）
    await prisma.$transaction((tx) =>
      submitDocumentReuploadVersionInTransaction(tx, {
        documentId: docId,
        knowledgeBaseId: kbId,
        userId,
        name: 'late-v2.md',
        expectedVersion: 2,
        storageKey: `docs/${userId}/${docId}/v3/late-v2.md`,
        contentHash: 'hash-v3',
      })
    );

    // 迟到的 v2 尝试标记 processing：不改变主表 status='ready' / version=3 / servingVersion=1
    await markDocumentVersionProcessing({ documentId: docId, version: 2 });
    const afterMark = await prisma.document.findUniqueOrThrow({ where: { id: docId } });
    expect(afterMark.status).toBe('ready');
    expect(afterMark.version).toBe(3);
    expect(afterMark.servingVersion).toBe(1);

    // 迟到的 v2 尝试发布切片：必须抛出 StaleDocumentVersionError
    await expect(
      replaceDocumentChunksInTransaction({
        documentId: docId,
        version: 2,
        storageKey: `docs/${userId}/${docId}/v2/late-v2.md`,
        leaseToken: v2Claim.leaseToken,
        chunks: [
          {
            documentId: docId,
            knowledgeBaseId: kbId,
            userId,
            documentVersion: 2,
            chunkIndex: 0,
            content: '迟到第二版内容',
            contentSegmented: '迟到 第二版 内容',
            tokenCount: 6,
            embedding: makeVector(2),
          },
        ],
      })
    ).rejects.toBeInstanceOf(StaleDocumentVersionError);

    // 迟到的 v2 记录致命失败：仅标记 v2 失败，绝不修改主表 status/servingVersion
    await recordDispatchFailure({
      documentId: docId,
      documentVersion: 2,
      leaseToken: v2Claim.leaseToken,
      errorMessage: '旧版 v2 迟到失败',
      isFatal: true,
    });

    const docFinal = await prisma.document.findUniqueOrThrow({ where: { id: docId } });
    expect(docFinal.version).toBe(3);
    expect(docFinal.servingVersion).toBe(1);
    expect(docFinal.servingStorageKey).toBe(v1Key);
    expect(docFinal.status).toBe('ready');
    expect(docFinal.errorMessage).toBeNull();

    const v2Row = await findDocumentVersion({ documentId: docId, version: 2 });
    expect(v2Row?.status).toBe('failed');
  });

  it('4. 构建期间编辑标签和属性，发布新版时重读合并绝不丢失用户编辑', async () => {
    const { docId } = await seedReadyV1Doc('metadata-merge.md');

    await prisma.$transaction((tx) =>
      submitDocumentReuploadVersionInTransaction(tx, {
        documentId: docId,
        knowledgeBaseId: kbId,
        userId,
        name: 'metadata-merge.md',
        expectedVersion: 1,
        storageKey: `docs/${userId}/${docId}/v2/metadata-merge.md`,
        contentHash: 'hash-meta-v2',
      })
    );

    // 用户在 v2 构建期间编辑了标签与自定义属性
    await updateDocumentMetadataInPlace({
      documentId: docId,
      userId,
      tags: ['用户新标签', '核心制度'],
      metadata: { dept: '法务部', year: '2027', owner: '张三' },
    });

    // v2 解析完成时传入的是构建前读到的旧 tags/metadata，以及本次解析产生的 outline
    await replaceDocumentChunksInTransaction({
      documentId: docId,
      version: 2,
      storageKey: `docs/${userId}/${docId}/v2/metadata-merge.md`,
      chunks: [
        {
          documentId: docId,
          knowledgeBaseId: kbId,
          userId,
          documentVersion: 2,
          chunkIndex: 0,
          content: '第二版正文：Beta 新规发布',
          contentSegmented: '第二版 正文 Beta 新规 发布',
          headingPath: '新规',
          tokenCount: 10,
          embedding: makeVector(2),
        },
      ],
      metadata: {
        dept: '研发部', // 旧值，不应覆盖用户编辑的“法务部”
        outline: { nodes: [{ id: 'n2', title: 'v2大纲', level: 1, headingPath: '新规' }] },
      },
      inheritance: {
        sourceType: 'file',
        name: 'metadata-merge.md',
        storageKey: `docs/${userId}/${docId}/v2/metadata-merge.md`,
        tags: ['初始标签'], // 旧标签，不应覆盖用户新标签
        metadata: { dept: '研发部' },
      },
    });

    const docAfter = await prisma.document.findUniqueOrThrow({ where: { id: docId } });
    expect(docAfter.servingVersion).toBe(2);
    expect(docAfter.tags).toEqual(['用户新标签', '核心制度']);
    expect(docAfter.metadata).toMatchObject({
      dept: '法务部',
      year: '2027',
      owner: '张三',
      outline: { nodes: [{ id: 'n2', title: 'v2大纲', level: 1, headingPath: '新规' }] },
    });

    // 校验新版本切片继承的元数据同样是最新标签与合并属性
    const v2Chunks = await searchDocumentChunksDense({
      userId,
      knowledgeBaseId: kbId,
      queryVector: makeVector(2),
      documentId: docId,
      topK: 5,
    });
    expect(v2Chunks).toHaveLength(1);
    expect(v2Chunks[0].documentVersion).toBe(2);
    expect(v2Chunks[0].metadata.tags).toEqual(['用户新标签', '核心制度']);
    expect(v2Chunks[0].metadata.dept).toBe('法务部');
    expect(v2Chunks[0].metadata.owner).toBe('张三');

    // v1 应被标为 superseded，v2 为 ready
    const v1Row = await findDocumentVersion({ documentId: docId, version: 1 });
    const v2Row = await findDocumentVersion({ documentId: docId, version: 2 });
    expect(v1Row?.status).toBe('superseded');
    expect(v2Row?.status).toBe('ready');
    expect(v2Row?.chunkCount).toBe(1);
    expect(v2Row?.publishedAt).not.toBeNull();
  });

  it('5. 新版失败但旧版仍在服务时，保留 v1 可检索；显式指定未就绪 v2 返回空', async () => {
    const { docId } = await seedReadyV1Doc(
      'v2-fail-keep-v1.md',
      '第一版保留规则：Gamma 唯一密钥 777'
    );

    await prisma.$transaction((tx) =>
      submitDocumentReuploadVersionInTransaction(tx, {
        documentId: docId,
        knowledgeBaseId: kbId,
        userId,
        name: 'v2-fail-keep-v1.md',
        expectedVersion: 1,
        storageKey: `docs/${userId}/${docId}/v2/v2-fail-keep-v1.md`,
        contentHash: 'hash-v2-fail',
      })
    );

    const v2Claim = await claimDispatchExecution({ documentId: docId, documentVersion: 2 });
    if (v2Claim.status !== 'claimed') throw new Error('v2 领取租约失败');

    // v2 致命失败
    await recordDispatchFailure({
      documentId: docId,
      documentVersion: 2,
      leaseToken: v2Claim.leaseToken,
      errorMessage: '第二版 PDF 文件损坏',
      isFatal: true,
    });

    const docAfter = await prisma.document.findUniqueOrThrow({ where: { id: docId } });
    expect(docAfter.servingVersion).toBe(1);
    expect(docAfter.servingChunkCount).toBe(1);
    expect(docAfter.status).toBe('ready');

    const v2Row = await findDocumentVersion({ documentId: docId, version: 2 });
    expect(v2Row?.status).toBe('failed');
    expect(v2Row?.errorMessage).toContain('PDF 文件损坏');

    // 未指定版本检索：依然能查到 v1
    const denseDefault = await searchDocumentChunksDense({
      userId,
      knowledgeBaseId: kbId,
      queryVector: makeVector(1),
      documentId: docId,
    });
    expect(denseDefault).toHaveLength(1);
    expect(denseDefault[0].documentVersion).toBe(1);

    const lexicalDefault = await searchDocumentChunksLexical({
      userId,
      knowledgeBaseId: kbId,
      query: 'Gamma',
      documentId: docId,
    });
    expect(lexicalDefault).toHaveLength(1);
    expect(lexicalDefault[0].documentVersion).toBe(1);

    const seqDefault = await getSequentialChapterChunks({
      userId,
      knowledgeBaseId: kbId,
      documentId: docId,
    });
    expect(seqDefault).toHaveLength(1);
    expect(seqDefault[0].documentVersion).toBe(1);

    // 显式指定未就绪的 v2：三路检索均返回空，绝不拿 v1 代答
    const denseV2 = await searchDocumentChunksDense({
      userId,
      knowledgeBaseId: kbId,
      queryVector: makeVector(1),
      documentId: docId,
      documentVersion: 2,
    });
    expect(denseV2).toHaveLength(0);

    const lexicalV2 = await searchDocumentChunksLexical({
      userId,
      knowledgeBaseId: kbId,
      query: 'Gamma',
      documentId: docId,
      documentVersion: 2,
    });
    expect(lexicalV2).toHaveLength(0);

    const seqV2 = await getSequentialChapterChunks({
      userId,
      knowledgeBaseId: kbId,
      documentId: docId,
      documentVersion: 2,
    });
    expect(seqV2).toHaveLength(0);
  });

  it('6. 归档知识库或已删除文档发布时抛出 DocumentUnavailableError', async () => {
    const archivedKb = await prisma.knowledgeBase.create({
      data: { userId, name: '归档库', status: 'archived' },
    });
    const doc = await prisma.document.create({
      data: {
        knowledgeBaseId: archivedKb.id,
        userId,
        name: 'archived.md',
        storageKey: `docs/${userId}/${archivedKb.id}/v1/archived.md`,
        status: 'pending',
        version: 1,
      },
    });

    await expect(
      replaceDocumentChunksInTransaction({
        documentId: doc.id,
        version: 1,
        chunks: [],
      })
    ).rejects.toBeInstanceOf(DocumentUnavailableError);
  });
});
