/**
 * 文档投递意图存储层集成测试（真实隔离 PostgreSQL：ai_aggregation_wt_kb）
 *
 * 验证同事务创建、幂等与内容指纹冲突、确认入队保护、并发租约抢占、
 * 过期接管、致命错误与指数退避分级、旧执行者发布拦截及补投扫描。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../../client';
import {
  computeDispatchRetryDelayMs,
  createDispatchIntentInTransaction,
  findDispatchIntentByRequestKey,
  findLatestDispatchIntentsByDocumentIds,
  markDispatchQueued,
  claimDispatchExecution,
  recordDispatchFailure,
  completeDispatchIntent,
  listRecoverableDispatchIntents,
  DispatchLeaseLostError,
} from '../document-dispatch-store';
import { replaceDocumentChunksInTransaction } from '../chunk-store';

describe('document-dispatch-store 真实 Postgres 集成测试 (ADR-0108)', () => {
  let userId: string;
  let kbId: string;
  const createdDocIds: string[] = [];

  beforeAll(async () => {
    // 严格防止误触共享开发库 ai_aggregation
    const dbUrl = process.env.DATABASE_URL || '';
    if (!dbUrl || dbUrl.endsWith('/ai_aggregation')) {
      throw new Error('必须显式指定隔离测试库 DATABASE_URL，严禁连接共享库 ai_aggregation');
    }

    const user = await prisma.user.create({
      data: {
        username: `dispatch_tester_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        tokens: 10000,
      },
    });
    userId = user.id;

    const kb = await prisma.knowledgeBase.create({
      data: {
        userId,
        name: '投递意图测试库',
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

  async function createDocWithIntent(opts?: {
    version?: number;
    requestId?: string | null;
    contentHash?: string;
    channel?: string;
    maxAttempts?: number;
    name?: string;
    deletedAt?: Date | null;
  }) {
    const version = opts?.version ?? 1;
    const contentHash = opts?.contentHash ?? `hash_${Math.random().toString(36).slice(2)}`;
    const name = opts?.name ?? `doc_${Math.random().toString(36).slice(2)}.md`;

    const result = await prisma.$transaction(async (tx) => {
      const doc = await tx.document.create({
        data: {
          knowledgeBaseId: kbId,
          userId,
          name,
          storageKey: `docs/${userId}/${Date.now()}/v${version}/${name}`,
          status: 'pending',
          version,
          contentHash,
          deletedAt: opts?.deletedAt ?? null,
        },
      });
      const intent = await createDispatchIntentInTransaction(tx, {
        userId,
        knowledgeBaseId: kbId,
        documentId: doc.id,
        documentVersion: version,
        channel: opts?.channel ?? 'web_file',
        requestId: opts?.requestId ?? null,
        contentHash,
        maxAttempts: opts?.maxAttempts ?? 3,
      });
      return { doc, intent };
    });

    createdDocIds.push(result.doc.id);
    return result;
  }

  it('同事务创建默认处于 received 阶段，并支持按 requestKey 与 documentIds 批量查询', async () => {
    const reqId = `req_${Date.now()}_1`;
    const { doc, intent } = await createDocWithIntent({
      requestId: reqId,
      contentHash: 'sha256_abc123',
    });

    expect(intent.deliveryStage).toBe('received');
    expect(intent.attemptCount).toBe(0);
    expect(intent.maxAttempts).toBe(3);
    expect(intent.isFatal).toBe(false);
    expect(intent.leaseToken).toBeNull();

    const byKey = await findDispatchIntentByRequestKey({
      userId,
      knowledgeBaseId: kbId,
      channel: 'web_file',
      requestId: reqId,
    });
    expect(byKey?.id).toBe(intent.id);
    expect(byKey?.contentHash).toBe('sha256_abc123');
    expect(byKey?.document.id).toBe(doc.id);

    const latestMap = await findLatestDispatchIntentsByDocumentIds([doc.id]);
    expect(latestMap.get(doc.id)?.deliveryStage).toBe('received');
  });

  it('同一 (documentId, documentVersion) 禁止重复创建意图', async () => {
    const { doc } = await createDocWithIntent({ version: 1 });

    await expect(
      prisma.$transaction((tx) =>
        createDispatchIntentInTransaction(tx, {
          userId,
          knowledgeBaseId: kbId,
          documentId: doc.id,
          documentVersion: 1,
          channel: 'web_file',
          requestId: null,
          contentHash: 'sha256_dup',
        })
      )
    ).rejects.toThrow();
  });

  it('markDispatchQueued 仅在待投递或到期重试状态生效，不回退已就绪或活跃处理中记录', async () => {
    const { doc, intent } = await createDocWithIntent();
    expect(intent.deliveryStage).toBe('received');

    const queuedRes = await markDispatchQueued({
      documentId: doc.id,
      documentVersion: 1,
    });
    expect(queuedRes.updated).toBe(true);
    expect(queuedRes.intent?.deliveryStage).toBe('queued');
    expect(queuedRes.intent?.dispatchedAt).not.toBeNull();

    // 领取执行权进入 processing 后，迟到的入队确认不得将其回退为 queued
    const claim = await claimDispatchExecution({
      documentId: doc.id,
      documentVersion: 1,
      leaseMs: 30_000,
    });
    expect(claim.status).toBe('claimed');

    const staleQueueRes = await markDispatchQueued({
      documentId: doc.id,
      documentVersion: 1,
    });
    expect(staleQueueRes.updated).toBe(false);

    // 完成后再调用也不得回退
    if (claim.status === 'claimed') {
      await completeDispatchIntent({
        documentId: doc.id,
        documentVersion: 1,
        leaseToken: claim.leaseToken,
      });
    }
    const afterReadyRes = await markDispatchQueued({
      documentId: doc.id,
      documentVersion: 1,
    });
    expect(afterReadyRes.updated).toBe(false);
  });

  it('并发领取执行权仅一个胜者；租约过期后允许新执行者接管且旧执行者无法发布', async () => {
    const { doc } = await createDocWithIntent();
    await markDispatchQueued({ documentId: doc.id, documentVersion: 1 });

    const now = new Date('2026-12-28T12:00:00.000Z');
    const [r1, r2] = await Promise.all([
      claimDispatchExecution({
        documentId: doc.id,
        documentVersion: 1,
        leaseMs: 10_000,
        now,
      }),
      claimDispatchExecution({
        documentId: doc.id,
        documentVersion: 1,
        leaseMs: 10_000,
        now,
      }),
    ]);

    const claimed = [r1, r2].filter((r) => r.status === 'claimed');
    const busy = [r1, r2].filter((r) => r.status === 'busy');
    expect(claimed).toHaveLength(1);
    expect(busy).toHaveLength(1);

    const oldToken = claimed[0].status === 'claimed' ? claimed[0].leaseToken : '';

    // 租约未过期前再次领取被拒绝
    const stillBusy = await claimDispatchExecution({
      documentId: doc.id,
      documentVersion: 1,
      leaseMs: 10_000,
      now: new Date(now.getTime() + 5_000),
    });
    expect(stillBusy.status).toBe('busy');

    // 租约过期后允许接管，生成新 leaseToken
    const takeover = await claimDispatchExecution({
      documentId: doc.id,
      documentVersion: 1,
      leaseMs: 10_000,
      now: new Date(now.getTime() + 15_000),
    });
    expect(takeover.status).toBe('claimed');
    if (takeover.status !== 'claimed') return;
    expect(takeover.leaseToken).not.toBe(oldToken);

    // 旧执行者尝试记录失败或发布成功均被拒绝
    const staleFail = await recordDispatchFailure({
      documentId: doc.id,
      documentVersion: 1,
      leaseToken: oldToken,
      errorMessage: '迟到的旧错误',
      isFatal: true,
    });
    expect(staleFail.updated).toBe(false);

    const staleComplete = await completeDispatchIntent({
      documentId: doc.id,
      documentVersion: 1,
      leaseToken: oldToken,
    });
    expect(staleComplete.updated).toBe(false);

    // 新执行者发布成功
    const okComplete = await completeDispatchIntent({
      documentId: doc.id,
      documentVersion: 1,
      leaseToken: takeover.leaseToken,
    });
    expect(okComplete.updated).toBe(true);

    // 已发布后再次领取直接返回 already_ready
    const afterReady = await claimDispatchExecution({
      documentId: doc.id,
      documentVersion: 1,
    });
    expect(afterReady.status).toBe('already_ready');
  });

  it('暂时故障按指数退避保持 queued 可重试状态，耗尽 maxAttempts 后才置 failed', async () => {
    expect(computeDispatchRetryDelayMs(1)).toBe(2000);
    expect(computeDispatchRetryDelayMs(2)).toBe(4000);
    expect(computeDispatchRetryDelayMs(10)).toBe(60000);

    const { doc } = await createDocWithIntent({ maxAttempts: 2 });
    const baseTime = new Date('2026-12-28T13:00:00.000Z');

    // 第 1 次尝试：暂时故障 -> 保持可重试，不置 failed
    const c1 = await claimDispatchExecution({
      documentId: doc.id,
      documentVersion: 1,
      now: baseTime,
    });
    expect(c1.status).toBe('claimed');
    if (c1.status !== 'claimed') return;

    const f1 = await recordDispatchFailure({
      documentId: doc.id,
      documentVersion: 1,
      leaseToken: c1.leaseToken,
      errorMessage: '向量化接口 503 暂时不可用',
      isFatal: false,
      now: baseTime,
    });
    expect(f1.updated).toBe(true);
    expect(f1.exhausted).toBe(false);
    expect(f1.intent?.deliveryStage).toBe('queued');
    expect(f1.intent?.nextRetryAt?.getTime()).toBe(baseTime.getTime() + 2000);

    const docAfterFirstFail = await prisma.document.findUnique({ where: { id: doc.id } });
    expect(docAfterFirstFail?.status).toBe('pending');

    // 第 2 次尝试：再次暂时故障 -> 耗尽 maxAttempts，置 failed
    const c2 = await claimDispatchExecution({
      documentId: doc.id,
      documentVersion: 1,
      now: new Date(baseTime.getTime() + 3000),
    });
    expect(c2.status).toBe('claimed');
    if (c2.status !== 'claimed') return;

    const f2 = await recordDispatchFailure({
      documentId: doc.id,
      documentVersion: 1,
      leaseToken: c2.leaseToken,
      errorMessage: '向量化接口持续超时',
      isFatal: false,
      now: new Date(baseTime.getTime() + 3000),
    });
    expect(f2.updated).toBe(true);
    expect(f2.exhausted).toBe(true);
    expect(f2.intent?.deliveryStage).toBe('failed');
    expect(f2.intent?.isFatal).toBe(false);
    expect(f2.intent?.nextRetryAt).toBeNull();

    const docAfterExhaust = await prisma.document.findUnique({ where: { id: doc.id } });
    expect(docAfterExhaust?.status).toBe('failed');
  });

  it('致命文件错误立即标 isFatal=true 与 failed，且不再进入重试扫描', async () => {
    const { doc } = await createDocWithIntent({ maxAttempts: 3 });
    const claim = await claimDispatchExecution({ documentId: doc.id, documentVersion: 1 });
    expect(claim.status).toBe('claimed');
    if (claim.status !== 'claimed') return;

    const fail = await recordDispatchFailure({
      documentId: doc.id,
      documentVersion: 1,
      leaseToken: claim.leaseToken,
      errorMessage: 'PDF 文件损坏，请重新导出后上传',
      isFatal: true,
    });
    expect(fail.updated).toBe(true);
    expect(fail.intent?.isFatal).toBe(true);
    expect(fail.intent?.deliveryStage).toBe('failed');

    const retryClaim = await claimDispatchExecution({ documentId: doc.id, documentVersion: 1 });
    expect(retryClaim.status).toBe('fatal_failed');
  });

  it('listRecoverableDispatchIntents 扫描 received、到期重试与过期租约，跳过未到期、已发布与已软删文档', async () => {
    const now = new Date('2026-12-28T14:00:00.000Z');

    const receivedDoc = await createDocWithIntent();
    const dueRetryDoc = await createDocWithIntent();
    const futureRetryDoc = await createDocWithIntent();
    const expiredLeaseDoc = await createDocWithIntent();
    const softDeletedDoc = await createDocWithIntent({ deletedAt: new Date() });

    await prisma.documentDispatchIntent.update({
      where: {
        documentId_documentVersion: { documentId: dueRetryDoc.doc.id, documentVersion: 1 },
      },
      data: {
        deliveryStage: 'queued',
        nextRetryAt: new Date(now.getTime() - 1000),
      },
    });
    await prisma.documentDispatchIntent.update({
      where: {
        documentId_documentVersion: { documentId: futureRetryDoc.doc.id, documentVersion: 1 },
      },
      data: {
        deliveryStage: 'queued',
        nextRetryAt: new Date(now.getTime() + 60_000),
      },
    });
    await prisma.documentDispatchIntent.update({
      where: {
        documentId_documentVersion: { documentId: expiredLeaseDoc.doc.id, documentVersion: 1 },
      },
      data: {
        deliveryStage: 'processing',
        leaseToken: 'expired-token',
        leaseExpiresAt: new Date(now.getTime() - 5000),
      },
    });

    const items = await listRecoverableDispatchIntents({ now, limit: 50 });
    const ids = new Set(items.map((item) => item.documentId));

    expect(ids.has(receivedDoc.doc.id)).toBe(true);
    expect(ids.has(dueRetryDoc.doc.id)).toBe(true);
    expect(ids.has(expiredLeaseDoc.doc.id)).toBe(true);
    expect(ids.has(futureRetryDoc.doc.id)).toBe(false);
    expect(ids.has(softDeletedDoc.doc.id)).toBe(false);
  });

  it('replaceDocumentChunksInTransaction 携带过期 leaseToken 时拒绝覆盖切片与文档状态，持有有效令牌时原子发布', async () => {
    const { doc } = await createDocWithIntent();
    const now = new Date('2026-12-28T15:00:00.000Z');
    const c1 = await claimDispatchExecution({
      documentId: doc.id,
      documentVersion: 1,
      leaseMs: 1000,
      now,
    });
    expect(c1.status).toBe('claimed');
    if (c1.status !== 'claimed') return;

    const c2 = await claimDispatchExecution({
      documentId: doc.id,
      documentVersion: 1,
      leaseMs: 30_000,
      now: new Date(now.getTime() + 5000),
    });
    expect(c2.status).toBe('claimed');
    if (c2.status !== 'claimed') return;

    const sampleChunk = {
      documentId: doc.id,
      knowledgeBaseId: kbId,
      userId,
      documentVersion: 1,
      chunkIndex: 0,
      content: '测试正文内容',
      contentSegmented: '测试 正文 内容',
      embedding: new Array(1024).fill(0.05),
    };

    // 旧执行者发布被拦截，且不会写入切片
    await expect(
      replaceDocumentChunksInTransaction({
        documentId: doc.id,
        version: 1,
        chunks: [sampleChunk],
        leaseToken: c1.leaseToken,
      })
    ).rejects.toBeInstanceOf(DispatchLeaseLostError);

    const chunksAfterRejected = await prisma.documentChunk.count({
      where: { documentId: doc.id },
    });
    expect(chunksAfterRejected).toBe(0);

    // 新执行者发布成功，切片与投递意图同步进入 ready
    await replaceDocumentChunksInTransaction({
      documentId: doc.id,
      version: 1,
      chunks: [sampleChunk],
      leaseToken: c2.leaseToken,
    });

    const chunksAfterPublished = await prisma.documentChunk.count({
      where: { documentId: doc.id },
    });
    expect(chunksAfterPublished).toBe(1);

    const intentAfter = await prisma.documentDispatchIntent.findUnique({
      where: { documentId_documentVersion: { documentId: doc.id, documentVersion: 1 } },
    });
    expect(intentAfter?.deliveryStage).toBe('ready');
    expect(intentAfter?.leaseToken).toBeNull();
  });

  it('listRecoverableDispatchIntents 应排除已归档知识库下的待补投文档', async () => {
    const archivedKb = await prisma.knowledgeBase.create({
      data: {
        userId,
        name: '归档待补投测试库',
        status: 'archived',
      },
    });
    const archivedDoc = await prisma.document.create({
      data: {
        knowledgeBaseId: archivedKb.id,
        userId,
        name: 'archived-pending.md',
        storageKey: `docs/${userId}/${archivedKb.id}/v1/archived-pending.md`,
        status: 'pending',
        version: 1,
        sourceType: 'file',
      },
    });
    await prisma.documentDispatchIntent.create({
      data: {
        userId,
        knowledgeBaseId: archivedKb.id,
        documentId: archivedDoc.id,
        documentVersion: 1,
        channel: 'web_file',
        contentHash: `hash_arch_${archivedDoc.id}`,
        deliveryStage: 'received',
      },
    });

    const recoverable = await listRecoverableDispatchIntents({ limit: 100 });
    expect(recoverable.some((i) => i.documentId === archivedDoc.id)).toBe(false);

    await prisma.knowledgeBase.delete({ where: { id: archivedKb.id } });
  });
});
