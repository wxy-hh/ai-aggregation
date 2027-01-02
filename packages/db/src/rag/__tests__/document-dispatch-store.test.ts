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
  renewDispatchLease,
  recordDispatchFailure,
  completeDispatchIntent,
  listRecoverableDispatchIntents,
  markExhaustedDispatchIntentIfNeeded,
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

    // 新执行者发布成功（仍在接管租约有效期内）
    const okComplete = await completeDispatchIntent({
      documentId: doc.id,
      documentVersion: 1,
      leaseToken: takeover.leaseToken,
      now: new Date(now.getTime() + 16_000),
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
    const now = new Date();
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

  it('completeDispatchIntent 仅在租约有效期内完成，过期或租约到期时间为空时即使令牌匹配也拒绝', async () => {
    const { doc } = await createDocWithIntent();
    const baseTime = new Date('2026-12-28T15:30:00.000Z');
    const claim = await claimDispatchExecution({
      documentId: doc.id,
      documentVersion: 1,
      leaseMs: 10_000,
      now: baseTime,
    });
    expect(claim.status).toBe('claimed');
    if (claim.status !== 'claimed') return;

    // 有效期内成功完成
    const okRes = await completeDispatchIntent(
      {
        documentId: doc.id,
        documentVersion: 1,
        leaseToken: claim.leaseToken,
        now: new Date(baseTime.getTime() + 5_000),
      },
      prisma
    );
    expect(okRes.updated).toBe(true);

    // 第二条记录：租约过期但未被接管、令牌仍匹配时拒绝完成，且不隐式改写失败状态
    const expiredDoc = await createDocWithIntent();
    const cExpired = await claimDispatchExecution({
      documentId: expiredDoc.doc.id,
      documentVersion: 1,
      leaseMs: 10_000,
      now: baseTime,
    });
    expect(cExpired.status).toBe('claimed');
    if (cExpired.status !== 'claimed') return;

    const expiredComplete = await completeDispatchIntent({
      documentId: expiredDoc.doc.id,
      documentVersion: 1,
      leaseToken: cExpired.leaseToken,
      now: new Date(baseTime.getTime() + 10_001),
    });
    expect(expiredComplete.updated).toBe(false);

    const intentAfterExpired = await prisma.documentDispatchIntent.findUnique({
      where: { documentId_documentVersion: { documentId: expiredDoc.doc.id, documentVersion: 1 } },
    });
    expect(intentAfterExpired?.deliveryStage).toBe('processing');
    expect(intentAfterExpired?.leaseToken).toBe(cExpired.leaseToken);

    // leaseExpiresAt 为 null 时也不得匹配
    await prisma.documentDispatchIntent.update({
      where: { documentId_documentVersion: { documentId: expiredDoc.doc.id, documentVersion: 1 } },
      data: { leaseExpiresAt: null },
    });
    const nullLeaseComplete = await completeDispatchIntent({
      documentId: expiredDoc.doc.id,
      documentVersion: 1,
      leaseToken: cExpired.leaseToken,
      now: baseTime,
    });
    expect(nullLeaseComplete.updated).toBe(false);
  });

  it('renewDispatchLease 在有效期内顺延租约，过期后拒绝复活且错误令牌不可续期', async () => {
    const { doc } = await createDocWithIntent();
    const baseTime = new Date('2026-12-28T16:00:00.000Z');
    const claim = await claimDispatchExecution({
      documentId: doc.id,
      documentVersion: 1,
      leaseMs: 10_000,
      now: baseTime,
    });
    expect(claim.status).toBe('claimed');
    if (claim.status !== 'claimed') return;

    // 错误令牌不能续期
    const wrongTokenRes = await renewDispatchLease({
      documentId: doc.id,
      documentVersion: 1,
      leaseToken: 'lease_wrong_token',
      leaseMs: 30_000,
      now: new Date(baseTime.getTime() + 2_000),
    });
    expect(wrongTokenRes.renewed).toBe(false);

    // 有效期内顺延：now + 30s
    const renewAt = new Date(baseTime.getTime() + 5_000);
    const okRenew = await renewDispatchLease({
      documentId: doc.id,
      documentVersion: 1,
      leaseToken: claim.leaseToken,
      leaseMs: 30_000,
      now: renewAt,
    });
    expect(okRenew.renewed).toBe(true);
    expect(okRenew.leaseExpiresAt?.getTime()).toBe(renewAt.getTime() + 30_000);

    const afterRenew = await prisma.documentDispatchIntent.findUnique({
      where: { documentId_documentVersion: { documentId: doc.id, documentVersion: 1 } },
    });
    expect(afterRenew?.leaseExpiresAt?.getTime()).toBe(renewAt.getTime() + 30_000);

    // 过期后调用续期返回 renewed=false，且数据库期限保持不变（不可复活）
    const expiredAt = new Date(renewAt.getTime() + 31_000);
    const reviveRes = await renewDispatchLease({
      documentId: doc.id,
      documentVersion: 1,
      leaseToken: claim.leaseToken,
      leaseMs: 30_000,
      now: expiredAt,
    });
    expect(reviveRes.renewed).toBe(false);

    const afterReviveAttempt = await prisma.documentDispatchIntent.findUnique({
      where: { documentId_documentVersion: { documentId: doc.id, documentVersion: 1 } },
    });
    expect(afterReviveAttempt?.leaseExpiresAt?.getTime()).toBe(renewAt.getTime() + 30_000);
  });

  it('无人接管但租约已过期时，replaceDocumentChunksInTransaction 拒绝发布且保留原切片与服务状态', async () => {
    const { doc } = await createDocWithIntent();
    const pastClaimAt = new Date(Date.now() - 60_000);
    const claim = await claimDispatchExecution({
      documentId: doc.id,
      documentVersion: 1,
      leaseMs: 1_000,
      now: pastClaimAt,
    });
    expect(claim.status).toBe('claimed');
    if (claim.status !== 'claimed') return;

    await expect(
      replaceDocumentChunksInTransaction({
        documentId: doc.id,
        version: 1,
        chunks: [
          {
            documentId: doc.id,
            knowledgeBaseId: kbId,
            userId,
            documentVersion: 1,
            chunkIndex: 0,
            content: '过期执行者迟到正文',
            contentSegmented: '过期 执行者 迟到 正文',
            embedding: new Array(1024).fill(0.08),
          },
        ],
        leaseToken: claim.leaseToken,
      })
    ).rejects.toBeInstanceOf(DispatchLeaseLostError);

    const chunkCount = await prisma.documentChunk.count({ where: { documentId: doc.id } });
    expect(chunkCount).toBe(0);

    const intentAfter = await prisma.documentDispatchIntent.findUnique({
      where: { documentId_documentVersion: { documentId: doc.id, documentVersion: 1 } },
    });
    expect(intentAfter?.deliveryStage).toBe('processing');
    expect(intentAfter?.isFatal).toBe(false);

    const docAfter = await prisma.document.findUnique({ where: { id: doc.id } });
    expect(docAfter?.status).toBe('pending');
    expect(docAfter?.servingVersion).toBeNull();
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

  it('连续领取并租约过期达到 maxAttempts 后停止重投，落中文失败原因且不可再排队或领取', async () => {
    const { doc } = await createDocWithIntent({ maxAttempts: 3 });
    await prisma.documentVersion.create({
      data: {
        documentId: doc.id,
        knowledgeBaseId: kbId,
        userId,
        version: 1,
        storageKey: doc.storageKey,
        status: 'pending',
      },
    });
    const baseTime = new Date('2026-12-29T10:00:00.000Z');

    // 前 3 次领取成功，每次租约 10s 到期未发布也未主动报失败（模拟执行者崩溃/超时）
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const claimAt = new Date(baseTime.getTime() + (attempt - 1) * 20_000);
      const claim = await claimDispatchExecution({
        documentId: doc.id,
        documentVersion: 1,
        leaseMs: 10_000,
        now: claimAt,
      });
      expect(claim.status).toBe('claimed');
      if (claim.status !== 'claimed') return;
      expect(claim.intent.attemptCount).toBe(attempt);
    }

    // 第 3 次租约于 baseTime + 50s 过期：到期前扫描不选，过期后达到上限扫描也不选
    const expiredAt = new Date(baseTime.getTime() + 55_000);
    const recoverableBeforeClaim = await listRecoverableDispatchIntents({ now: expiredAt, limit: 200 });
    expect(recoverableBeforeClaim.some((item) => item.documentId === doc.id)).toBe(false);

    // 第 4 次领取：返回 exhausted_failed，不再递增 attemptCount，置 failed 并写入中文原因
    const fourthClaim = await claimDispatchExecution({
      documentId: doc.id,
      documentVersion: 1,
      leaseMs: 10_000,
      now: expiredAt,
    });
    expect(fourthClaim.status).toBe('exhausted_failed');
    if (fourthClaim.status !== 'exhausted_failed') return;
    expect(fourthClaim.intent.deliveryStage).toBe('failed');
    expect(fourthClaim.intent.attemptCount).toBe(3);
    expect(fourthClaim.intent.lastError).toBeTruthy();
    expect(fourthClaim.intent.lastError).toMatch(/[一-龥]/);
    expect(fourthClaim.intent.isFatal).toBe(false);
    expect(fourthClaim.intent.leaseToken).toBeNull();
    expect(fourthClaim.intent.nextRetryAt).toBeNull();

    const versionRow = await prisma.documentVersion.findUnique({
      where: { documentId_version: { documentId: doc.id, version: 1 } },
    });
    expect(versionRow?.status).toBe('failed');
    expect(versionRow?.errorMessage).toBe(fourthClaim.intent.lastError);

    // 首次构建无旧版可服务：主表同步 failed 与中文原因
    const docRow = await prisma.document.findUnique({ where: { id: doc.id } });
    expect(docRow?.status).toBe('failed');
    expect(docRow?.errorMessage).toBe(fourthClaim.intent.lastError);

    // 后续补投扫描与 markDispatchQueued 均不能把它改回 queued
    const recoverableAfter = await listRecoverableDispatchIntents({ now: expiredAt, limit: 200 });
    expect(recoverableAfter.some((item) => item.documentId === doc.id)).toBe(false);

    const queuedRes = await markDispatchQueued({
      documentId: doc.id,
      documentVersion: 1,
      now: expiredAt,
    });
    expect(queuedRes.updated).toBe(false);
    expect(queuedRes.intent?.deliveryStage).toBe('failed');

    const againClaim = await claimDispatchExecution({
      documentId: doc.id,
      documentVersion: 1,
      now: expiredAt,
    });
    expect(againClaim.status).toBe('exhausted_failed');
  });

  it('markDispatchQueued 不得把已达 maxAttempts 的 processing 过期意图直接改回 queued 绕过领取拦截', async () => {
    const { doc } = await createDocWithIntent({ maxAttempts: 3 });
    const baseTime = new Date('2026-12-29T11:00:00.000Z');
    // 第 3 次领取后租约过期
    for (let i = 0; i < 3; i += 1) {
      await claimDispatchExecution({
        documentId: doc.id,
        documentVersion: 1,
        leaseMs: 10_000,
        now: new Date(baseTime.getTime() + i * 20_000),
      });
    }
    const expiredAt = new Date(baseTime.getTime() + 55_000);

    const queueRes = await markDispatchQueued({
      documentId: doc.id,
      documentVersion: 1,
      now: expiredAt,
    });
    expect(queueRes.updated).toBe(false);
    expect(queueRes.intent?.deliveryStage).toBe('processing');

    // 手动伪造越界 queued 脏数据也不应出现在补投扫描中
    await prisma.documentDispatchIntent.update({
      where: { documentId_documentVersion: { documentId: doc.id, documentVersion: 1 } },
      data: {
        deliveryStage: 'queued',
        nextRetryAt: new Date(expiredAt.getTime() - 1000),
        attemptCount: 3,
      },
    });
    const recoverable = await listRecoverableDispatchIntents({ now: expiredAt, limit: 200 });
    expect(recoverable.some((item) => item.documentId === doc.id)).toBe(false);
  });

  it('未达 maxAttempts 的过期任务仍可被扫描补投并正常领取', async () => {
    const { doc } = await createDocWithIntent({ maxAttempts: 3 });
    const baseTime = new Date('2026-12-29T12:00:00.000Z');
    for (let i = 0; i < 2; i += 1) {
      await claimDispatchExecution({
        documentId: doc.id,
        documentVersion: 1,
        leaseMs: 10_000,
        now: new Date(baseTime.getTime() + i * 20_000),
      });
    }
    const expiredAt = new Date(baseTime.getTime() + 35_000);

    const recoverable = await listRecoverableDispatchIntents({ now: expiredAt, limit: 200 });
    expect(recoverable.some((item) => item.documentId === doc.id)).toBe(true);

    const claim = await claimDispatchExecution({
      documentId: doc.id,
      documentVersion: 1,
      leaseMs: 10_000,
      now: expiredAt,
    });
    expect(claim.status).toBe('claimed');
    if (claim.status !== 'claimed') return;
    expect(claim.intent.attemptCount).toBe(3);
  });

  it('已有 servingVersion 在服务时新版重投耗尽只标版本与意图失败，主表保持 ready；已 ready 意图不被耗尽收尾误改', async () => {
    const { doc } = await createDocWithIntent({ version: 2, maxAttempts: 2 });
    await prisma.document.update({
      where: { id: doc.id },
      data: { status: 'ready', version: 2, servingVersion: 1 },
    });
    await prisma.documentVersion.create({
      data: {
        documentId: doc.id,
        knowledgeBaseId: kbId,
        userId,
        version: 2,
        storageKey: doc.storageKey,
        status: 'processing',
      },
    });
    const baseTime = new Date('2026-12-29T13:00:00.000Z');
    for (let i = 0; i < 2; i += 1) {
      await claimDispatchExecution({
        documentId: doc.id,
        documentVersion: 2,
        leaseMs: 10_000,
        now: new Date(baseTime.getTime() + i * 20_000),
      });
    }
    const expiredAt = new Date(baseTime.getTime() + 35_000);

    const res = await markExhaustedDispatchIntentIfNeeded({
      documentId: doc.id,
      documentVersion: 2,
      now: expiredAt,
    });
    expect(res.markedFailed).toBe(true);
    expect(res.intent?.deliveryStage).toBe('failed');
    expect(res.intent?.lastError).toMatch(/[一-龥]/);

    const docRow = await prisma.document.findUnique({ where: { id: doc.id } });
    expect(docRow?.status).toBe('ready');
    expect(docRow?.servingVersion).toBe(1);

    const v2Row = await prisma.documentVersion.findUnique({
      where: { documentId_version: { documentId: doc.id, version: 2 } },
    });
    expect(v2Row?.status).toBe('failed');
    expect(v2Row?.errorMessage).toBe(res.intent?.lastError);

    // 重复调用幂等：deliveryStage 已为 failed，不做额外写入
    const second = await markExhaustedDispatchIntentIfNeeded({
      documentId: doc.id,
      documentVersion: 2,
      now: expiredAt,
    });
    expect(second.markedFailed).toBe(false);

    // 已 ready 的意图不受 markExhaustedDispatchIntentIfNeeded 影响
    const readyDoc = await createDocWithIntent();
    await claimDispatchExecution({
      documentId: readyDoc.doc.id,
      documentVersion: 1,
      leaseMs: 1_000,
      now: baseTime,
    });
    const intentBeforeReady = await prisma.documentDispatchIntent.findUnique({
      where: { documentId_documentVersion: { documentId: readyDoc.doc.id, documentVersion: 1 } },
    });
    await prisma.documentDispatchIntent.update({
      where: { id: intentBeforeReady!.id },
      data: { deliveryStage: 'ready', attemptCount: 5, leaseExpiresAt: new Date(baseTime.getTime() - 1) },
    });
    const readyRes = await markExhaustedDispatchIntentIfNeeded({
      documentId: readyDoc.doc.id,
      documentVersion: 1,
      now: expiredAt,
    });
    expect(readyRes.markedFailed).toBe(false);
    expect(readyRes.intent?.deliveryStage).toBe('ready');
  });
});

describe('审查修复回归（F1/F2）：崩溃遗留耗尽任务自动收尾与扫描饥饿防护', () => {
  let fUserId: string;
  let fKbId: string;
  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL || '';
    if (!dbUrl || dbUrl.endsWith('/ai_aggregation')) throw new Error('必须显式指定隔离测试库');
    const u = await prisma.user.create({ data: { username: `f12_tester_${Date.now()}`, tokens: 10 } });
    fUserId = u.id;
    const kb = await prisma.knowledgeBase.create({ data: { userId: u.id, name: 'F1F2 测试库' } });
    fKbId = kb.id;
  });
  afterAll(async () => {
    await prisma.document.deleteMany({ where: { userId: fUserId } }).catch(() => {});
    await prisma.knowledgeBase.delete({ where: { id: fKbId } }).catch(() => {});
    await prisma.user.delete({ where: { id: fUserId } }).catch(() => {});
  });

  async function seedDoc(key: string) {
    const d = await prisma.document.create({
      data: { userId: fUserId, knowledgeBaseId: fKbId, name: `${key}.md`, storageKey: `docs/${fUserId}/${key}.md`, version: 1, status: 'pending' },
    });
    await prisma.documentVersion.create({
      data: { documentId: d.id, knowledgeBaseId: fKbId, userId: fUserId, version: 1, storageKey: d.storageKey, status: 'pending' },
    });
    await createDispatchIntentInTransaction(prisma, {
      userId: fUserId, knowledgeBaseId: fKbId, documentId: d.id, documentVersion: 1, contentHash: 'h', maxAttempts: 3,
    });
    return d;
  }

  it('F1：最后一次执行期间进程崩溃（无后续领取），维护扫描自动把已达上限过期任务收尾为 failed 并保留中文原因', async () => {
    const doc = await seedDoc('f1-crash');
    const t0 = new Date(Date.now() - 1000);
    for (let i = 0; i < 3; i++) {
      const c = await claimDispatchExecution({ documentId: doc.id, documentVersion: 1, leaseMs: 60_000, now: new Date(t0.getTime() + i * 1_000) });
      expect(c.status).toBe('claimed');
      // 释放令牌以便下一轮换新执行者模拟到期接管
      await prisma.documentDispatchIntent.updateMany({
        where: { documentId: doc.id, documentVersion: 1 },
        data: { deliveryStage: 'processing', leaseExpiresAt: new Date(Date.now() - 10_000) },
      });
    }
    // 此时第 3 次执行的进程崩溃，不再有任何后续领取请求，且扫描即将发生
    await prisma.documentDispatchIntent.updateMany({
      where: { documentId: doc.id, documentVersion: 1 },
      data: { deliveryStage: 'processing', attemptCount: 3, leaseExpiresAt: new Date(Date.now() - 10_000) },
    });

    const list = await listRecoverableDispatchIntents({ now: new Date(), limit: 50 });
    expect(list.some((x) => x.documentId === doc.id)).toBe(false);

    const intent = await prisma.documentDispatchIntent.findUnique({ where: { documentId_documentVersion: { documentId: doc.id, documentVersion: 1 } } });
    expect(intent?.deliveryStage).toBe('failed');
    expect(intent?.lastError).toBeTruthy();
    expect(intent?.lastError?.length).toBeGreaterThan(4);
    const ver = await prisma.documentVersion.findUnique({ where: { documentId_version: { documentId: doc.id, version: 1 } } });
    expect(ver?.status).toBe('failed');
    expect(ver?.errorMessage).toBe(intent?.lastError);
  });

  it('F2：长期未到期的 processing 任务占满粗筛批次时，真正到期可恢复的 queued 任务仍能入选', async () => {
    const fresh = await seedDoc('f2-fresh-queued');
    // 制造 60 条长期续期中的 processing 记录（created_at 更早，租约在未来 1 小时）
    for (let i = 0; i < 300; i++) {
      const d = await seedDoc(`f2-lease-${i}`);
      await prisma.documentDispatchIntent.updateMany({
        where: { documentId: d.id, documentVersion: 1 },
        data: { deliveryStage: 'processing', attemptCount: 1, leaseExpiresAt: new Date(Date.now() + 3600_000), createdAt: new Date(Date.now() - 3600_000) },
      });
    }
    await prisma.documentDispatchIntent.updateMany({
      where: { documentId: fresh.id, documentVersion: 1 },
      data: { deliveryStage: 'queued', attemptCount: 1, nextRetryAt: new Date(Date.now() - 1000), leaseToken: null, leaseExpiresAt: null, createdAt: new Date() },
    });

    // 不篡改其他用例的投递意图：未到期任务已被过滤（且本函数不做候选 LIMIT 截断），到期任务必然在结果中
    const list = await listRecoverableDispatchIntents({ now: new Date(), limit: 500 });
    expect(list.some((x) => x.documentId === fresh.id)).toBe(true);
    expect(list.filter((x) => x.attemptCount >= x.maxAttempts)).toHaveLength(0);
  });
});
