/**
 * 确认入库意图存储层真实 PostgreSQL 集成测试（工单 23 / ADR-0107）
 */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../client';
import {
  acquireKnowledgeDepositExecution,
  completeKnowledgeDepositIntent,
  computeArtifactDepositContentHash,
  computeFaqDepositContentHash,
  failKnowledgeDepositIntent,
  findExistingDepositsForSource,
  revokeDepositIntent,
} from '../rag/deposit-intent-store';

describe('deposit-intent-store 真实 PostgreSQL 集成测试（工单 23）', () => {
  const prefix = `kdi_it_${randomUUID().slice(0, 8)}`;
  let userId = '';
  let otherUserId = '';
  let kbId = '';
  let archivedKbId = '';

  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL ?? '';
    if (!dbUrl.includes('ai_aggregation_wt_kb')) {
      throw new Error(
        `拒绝运行：deposit-intent-store.test.ts 必须连接隔离库 ai_aggregation_wt_kb，当前 DATABASE_URL=${dbUrl}`
      );
    }

    const user = await prisma.user.create({
      data: { username: `${prefix}_owner`, name: '入库意图测试用户' },
    });
    userId = user.id;

    const other = await prisma.user.create({
      data: { username: `${prefix}_other`, name: '其他测试用户' },
    });
    otherUserId = other.id;

    const kb = await prisma.knowledgeBase.create({
      data: { userId, name: `${prefix}_active_kb`, status: 'active' },
    });
    kbId = kb.id;

    const archivedKb = await prisma.knowledgeBase.create({
      data: { userId, name: `${prefix}_archived_kb`, status: 'archived' },
    });
    archivedKbId = archivedKb.id;
  });

  beforeEach(async () => {
    await prisma.knowledgeDepositIntent.deleteMany({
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
      await prisma.user.deleteMany({
        where: { id: { in: [userId, otherUserId].filter(Boolean) } },
      });
    }
    await prisma.$disconnect();
  });

  it('内容指纹对相似问/标签/来源键序保持确定性，对正文变化敏感', () => {
    const h1 = computeFaqDepositContentHash({
      question: ' 报销周期多久？ ',
      answer: '每月 15 日打款。',
      similarQuestions: ['B问法', 'A问法', 'A问法', ' 报销周期多久？ '],
      enabled: true,
      provenance: {
        sourceDocumentId: 'doc_1',
        sourceMetadataSnapshot: { b: 2, a: 1 },
      },
    });
    const h2 = computeFaqDepositContentHash({
      question: '报销周期多久？',
      answer: '每月 15 日打款。',
      similarQuestions: ['A问法', 'B问法'],
      enabled: true,
      provenance: {
        sourceDocumentId: 'doc_1',
        sourceMetadataSnapshot: { a: 1, b: 2 },
      },
    });
    const h3 = computeFaqDepositContentHash({
      question: '报销周期多久？',
      answer: '每月 20 日打款。',
      similarQuestions: ['A问法', 'B问法'],
      enabled: true,
    });
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);

    const a1 = computeArtifactDepositContentHash({
      title: ' 方案 ',
      type: 'markdown',
      content: '# 标题\n正文',
      tags: ['标签B', '标签A', '标签A'],
    });
    const a2 = computeArtifactDepositContentHash({
      title: '方案',
      type: 'markdown',
      content: '# 标题\n正文',
      tags: ['标签A', '标签B'],
    });
    const a3 = computeArtifactDepositContentHash({
      title: '方案',
      type: 'markdown',
      content: '# 标题\n不同正文',
      tags: ['标签A', '标签B'],
    });
    expect(a1).toBe(a2);
    expect(a1).not.toBe(a3);
  });

  it('校验目标库归属与活跃态，中断回答缺完整性确认被拒绝且不落记录', async () => {
    const contentHash = computeFaqDepositContentHash({
      question: '问题',
      answer: '答案',
    });

    const notFound = await acquireKnowledgeDepositExecution({
      userId: otherUserId,
      knowledgeBaseId: kbId,
      assetKind: 'faq',
      operationKey: 'op_not_found',
      contentHash,
    });
    expect(notFound.status).toBe('target_not_found');

    const unavailable = await acquireKnowledgeDepositExecution({
      userId,
      knowledgeBaseId: archivedKbId,
      assetKind: 'faq',
      operationKey: 'op_archived',
      contentHash,
    });
    expect(unavailable.status).toBe('target_unavailable');

    const needConfirm = await acquireKnowledgeDepositExecution({
      userId,
      knowledgeBaseId: kbId,
      assetKind: 'faq',
      operationKey: 'op_incomplete',
      sourceDeliveryState: 'incomplete',
      completenessConfirmed: false,
      contentHash,
    });
    expect(needConfirm.status).toBe('completeness_confirmation_required');

    const count = await prisma.knowledgeDepositIntent.count({
      where: { userId, operationKey: 'op_incomplete' },
    });
    expect(count).toBe(0);
  });

  it('完成态、处理中、内容冲突、失败接管与租约失配守卫正确工作', async () => {
    const hash1 = computeFaqDepositContentHash({ question: '问题1', answer: '答案1' });
    const hash2 = computeFaqDepositContentHash({ question: '问题1', answer: '改写后答案' });

    const first = await acquireKnowledgeDepositExecution({
      userId,
      knowledgeBaseId: kbId,
      assetKind: 'faq',
      operationKey: 'op_lifecycle',
      sourceSessionId: 'sess_1',
      sourceMessageId: 'msg_1',
      contentHash: hash1,
      leaseMs: 30_000,
    });
    expect(first.status).toBe('acquired');
    if (first.status !== 'acquired') return;
    expect(first.intent.status).toBe('processing');
    expect(first.intent.verificationStatus).toBe('pending_verification');

    // 租约未过期时重复请求返回 in_progress
    const busy = await acquireKnowledgeDepositExecution({
      userId,
      knowledgeBaseId: kbId,
      assetKind: 'faq',
      operationKey: 'op_lifecycle',
      sourceMessageId: 'msg_1',
      contentHash: hash1,
    });
    expect(busy.status).toBe('in_progress');

    // 同键内容变更直接返回 content_conflict
    const conflict = await acquireKnowledgeDepositExecution({
      userId,
      knowledgeBaseId: kbId,
      assetKind: 'faq',
      operationKey: 'op_lifecycle',
      contentHash: hash2,
    });
    expect(conflict.status).toBe('content_conflict');

    // 错误租约令牌不得完成或标失败
    const badComplete = await completeKnowledgeDepositIntent({
      intentId: first.intent.id,
      leaseToken: 'wrong_token',
      targetFaqId: 'faq_fake',
      initialVersion: 1,
      initialEditRevision: 1,
    });
    expect(badComplete.updated).toBe(false);

    // 失败后允许重试接管
    const failed = await failKnowledgeDepositIntent({
      intentId: first.intent.id,
      leaseToken: first.leaseToken,
      errorMessage: '向量化超时',
    });
    expect(failed.updated).toBe(true);

    const resumed = await acquireKnowledgeDepositExecution({
      userId,
      knowledgeBaseId: kbId,
      assetKind: 'faq',
      operationKey: 'op_lifecycle',
      contentHash: hash1,
    });
    expect(resumed.status).toBe('acquired');
    if (resumed.status !== 'acquired') return;
    expect(resumed.resumed).toBe(true);
    expect(resumed.leaseToken).not.toBe(first.leaseToken);

    // 创建真实 FAQ 后完成意图
    const faq = await prisma.knowledgeFaq.create({
      data: {
        userId,
        knowledgeBaseId: kbId,
        question: '问题1',
        answer: '答案1',
      },
    });
    const completed = await completeKnowledgeDepositIntent({
      intentId: resumed.intent.id,
      leaseToken: resumed.leaseToken,
      targetFaqId: faq.id,
      initialVersion: 1,
      initialEditRevision: faq.editRevision,
    });
    expect(completed.updated).toBe(true);
    expect(completed.intent?.status).toBe('saved');
    expect(completed.intent?.verificationStatus).toBe('pending_verification');

    // 完成后同键重放返回 already_saved 且不覆盖
    const replay = await acquireKnowledgeDepositExecution({
      userId,
      knowledgeBaseId: kbId,
      assetKind: 'faq',
      operationKey: 'op_lifecycle',
      contentHash: hash1,
    });
    expect(replay.status).toBe('already_saved');
    if (replay.status === 'already_saved') {
      expect(replay.intent.targetFaqId).toBe(faq.id);
    }
  });

  it('同来源已保存时默认返回 existing_found，明确 save_as_new 才允许新建', async () => {
    const hash = computeFaqDepositContentHash({ question: '重复问', answer: '重复答' });
    const faq = await prisma.knowledgeFaq.create({
      data: {
        userId,
        knowledgeBaseId: kbId,
        question: '重复问',
        answer: '重复答',
      },
    });

    const first = await acquireKnowledgeDepositExecution({
      userId,
      knowledgeBaseId: kbId,
      assetKind: 'faq',
      operationKey: 'op_src_1',
      sourceMessageId: 'msg_dup',
      contentHash: hash,
    });
    expect(first.status).toBe('acquired');
    if (first.status !== 'acquired') return;

    await completeKnowledgeDepositIntent({
      intentId: first.intent.id,
      leaseToken: first.leaseToken,
      targetFaqId: faq.id,
      initialVersion: 1,
      initialEditRevision: 1,
    });

    const existingList = await findExistingDepositsForSource({
      userId,
      knowledgeBaseId: kbId,
      assetKind: 'faq',
      sourceMessageId: 'msg_dup',
    });
    expect(existingList).toHaveLength(1);
    expect(existingList[0]?.targetFaqId).toBe(faq.id);
    expect(existingList[0]?.title).toBe('重复问');

    // 新操作键、未选 save_as_new -> existing_found
    const blocked = await acquireKnowledgeDepositExecution({
      userId,
      knowledgeBaseId: kbId,
      assetKind: 'faq',
      operationKey: 'op_src_2',
      sourceMessageId: 'msg_dup',
      saveMode: 'default',
      contentHash: hash,
    });
    expect(blocked.status).toBe('existing_found');
    if (blocked.status === 'existing_found') {
      expect(blocked.existingItems).toHaveLength(1);
      expect(blocked.existingItems[0]?.targetFaqId).toBe(faq.id);
    }

    // 明确另存为 save_as_new -> 允许新建执行权
    const saveAsNew = await acquireKnowledgeDepositExecution({
      userId,
      knowledgeBaseId: kbId,
      assetKind: 'faq',
      operationKey: 'op_src_3',
      sourceMessageId: 'msg_dup',
      saveMode: 'save_as_new',
      contentHash: hash,
    });
    expect(saveAsNew.status).toBe('acquired');
    if (saveAsNew.status === 'acquired') {
      expect(saveAsNew.intent.saveMode).toBe('save_as_new');
    }
  });

  it('撤销后重放返回 revoked 且绝不复活，硬删知识库后意图记录仍保留', async () => {
    const tempKb = await prisma.knowledgeBase.create({
      data: { userId, name: `${prefix}_temp_kb`, status: 'active' },
    });
    const hash = computeArtifactDepositContentHash({
      title: '可撤销产物',
      type: 'markdown',
      content: '# 内容',
    });
    const doc = await prisma.document.create({
      data: {
        userId,
        knowledgeBaseId: tempKb.id,
        name: '可撤销产物',
        storageKey: `docs/${userId}/${prefix}/v1/content.md`,
        status: 'ready',
        version: 1,
        servingVersion: 1,
      },
    });

    const acq = await acquireKnowledgeDepositExecution({
      userId,
      knowledgeBaseId: tempKb.id,
      assetKind: 'artifact',
      operationKey: 'op_revoke_1',
      sourceArtifactId: 'art_rev_1',
      sourceArtifactVersion: 1,
      contentHash: hash,
    });
    expect(acq.status).toBe('acquired');
    if (acq.status !== 'acquired') return;

    await completeKnowledgeDepositIntent({
      intentId: acq.intent.id,
      leaseToken: acq.leaseToken,
      targetDocumentId: doc.id,
      initialVersion: 1,
      initialEditRevision: 1,
    });

    const revoked = await revokeDepositIntent({
      intentId: acq.intent.id,
      userId,
    });
    expect(revoked.updated).toBe(true);
    expect(revoked.intent?.status).toBe('revoked');

    const replay = await acquireKnowledgeDepositExecution({
      userId,
      knowledgeBaseId: tempKb.id,
      assetKind: 'artifact',
      operationKey: 'op_revoke_1',
      sourceArtifactId: 'art_rev_1',
      sourceArtifactVersion: 1,
      contentHash: hash,
    });
    expect(replay.status).toBe('revoked');

    // 已撤销不计入同来源已有条目列表
    const existingAfterRevoke = await findExistingDepositsForSource({
      userId,
      knowledgeBaseId: tempKb.id,
      assetKind: 'artifact',
      sourceArtifactId: 'art_rev_1',
      sourceArtifactVersion: 1,
    });
    expect(existingAfterRevoke).toHaveLength(0);

    // 硬删临时知识库后意图记录仍保留（无级联外键）
    await prisma.knowledgeBase.delete({ where: { id: tempKb.id } });
    const retained = await prisma.knowledgeDepositIntent.findUnique({
      where: { id: acq.intent.id },
    });
    expect(retained).not.toBeNull();
    expect(retained?.status).toBe('revoked');
  });

  it('并发争写同 operationKey 仅产生一条记录且只有一个调用方拿到执行权', async () => {
    const hash = computeFaqDepositContentHash({ question: '并发问', answer: '并发答' });
    const [r1, r2] = await Promise.all([
      acquireKnowledgeDepositExecution({
        userId,
        knowledgeBaseId: kbId,
        assetKind: 'faq',
        operationKey: 'op_concurrent_kdi',
        sourceMessageId: 'msg_conc',
        contentHash: hash,
      }),
      acquireKnowledgeDepositExecution({
        userId,
        knowledgeBaseId: kbId,
        assetKind: 'faq',
        operationKey: 'op_concurrent_kdi',
        sourceMessageId: 'msg_conc',
        contentHash: hash,
      }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual(['acquired', 'in_progress']);

    const count = await prisma.knowledgeDepositIntent.count({
      where: { userId, knowledgeBaseId: kbId, operationKey: 'op_concurrent_kdi' },
    });
    expect(count).toBe(1);
  });
});
