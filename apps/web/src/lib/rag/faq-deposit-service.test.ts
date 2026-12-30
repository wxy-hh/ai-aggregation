/**
 * FAQ 确认入库服务真实 PostgreSQL 集成测试（工单 23 / ADR-0107）
 */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma, revokeDepositIntent } from '@repo/db';
import {
  FaqDepositAlreadyExistsError,
  FaqDepositCompletenessRequiredError,
  FaqDepositConflictError,
  FaqDepositTargetNotFoundError,
  FaqDepositTargetUnavailableError,
  depositFaqToKnowledgeBase,
} from './faq-deposit-service';

function makeVector(seed = 0.25): number[] {
  const vec = new Array(1024).fill(0);
  vec[0] = seed;
  return vec;
}

describe('depositFaqToKnowledgeBase 真实 PostgreSQL 集成测试（工单 23）', () => {
  const prefix = `faq_dep_${randomUUID().slice(0, 8)}`;
  let userId = '';
  let otherUserId = '';
  let targetKbId = '';
  let sourceKbId = '';
  let archivedKbId = '';
  let sourceDocId = '';

  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL ?? '';
    if (!dbUrl.includes('ai_aggregation_wt_kb')) {
      throw new Error(
        `拒绝运行：faq-deposit-service.test.ts 必须连接隔离库 ai_aggregation_wt_kb，当前 DATABASE_URL=${dbUrl}`
      );
    }

    const user = await prisma.user.create({
      data: { username: `${prefix}_owner`, name: 'FAQ入库测试用户' },
    });
    userId = user.id;

    const other = await prisma.user.create({
      data: { username: `${prefix}_other`, name: '其他用户' },
    });
    otherUserId = other.id;

    const targetKb = await prisma.knowledgeBase.create({
      data: { userId, name: `${prefix}_target_kb`, status: 'active' },
    });
    targetKbId = targetKb.id;

    const sourceKb = await prisma.knowledgeBase.create({
      data: { userId, name: `${prefix}_source_kb`, status: 'active' },
    });
    sourceKbId = sourceKb.id;

    const archivedKb = await prisma.knowledgeBase.create({
      data: { userId, name: `${prefix}_archived_kb`, status: 'archived' },
    });
    archivedKbId = archivedKb.id;

    const doc = await prisma.document.create({
      data: {
        userId,
        knowledgeBaseId: sourceKbId,
        name: '差旅制度.md',
        storageKey: `docs/${userId}/${prefix}/v1/policy.md`,
        status: 'ready',
        version: 1,
        servingVersion: 1,
        contentHash: 'hash_policy_v1',
        tags: ['差旅'],
        metadata: { dept: '行政' },
      },
    });
    sourceDocId = doc.id;
  });

  beforeEach(async () => {
    await prisma.knowledgeDepositIntent.deleteMany({
      where: { userId: { in: [userId, otherUserId] } },
    });
    await prisma.knowledgeSourceDependency.deleteMany({
      where: { userId: { in: [userId, otherUserId] } },
    });
    await prisma.knowledgeFaqQuestion.deleteMany({
      where: { userId: { in: [userId, otherUserId] } },
    });
    await prisma.knowledgeFaq.deleteMany({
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
      await prisma.user.deleteMany({
        where: { id: { in: [userId, otherUserId].filter(Boolean) } },
      });
    }
    await prisma.$disconnect();
  });

  it('首次确认入库保留来源绑定、写入 pending_verification 并登记依赖，重复请求幂等返回', async () => {
    const embedFn = vi.fn(async () => makeVector(0.5));
    const input = {
      question: '修订后的差旅报销标准？',
      answer: '一线城市 600 元/晚（用户人工润色）。',
      similarQuestions: ['酒店上限多少'],
      enabled: true,
      operationKey: 'op_faq_save_1',
      sourceSessionId: 'sess_1',
      sourceMessageId: 'msg_1',
      sourceDeliveryState: 'complete' as const,
      provenance: {
        sourceKnowledgeBaseId: sourceKbId,
        sourceDocumentId: sourceDocId,
        sourceDocumentVersion: 1,
      },
    };

    const first = await depositFaqToKnowledgeBase({
      userId,
      knowledgeBaseId: targetKbId,
      input,
      embedFn,
      tokenizeFn: (t) => t,
    });

    expect(first.outcome).toBe('saved');
    if (first.outcome !== 'saved') return;
    expect(first.deduplicated).toBe(false);
    expect(first.depositIntent.status).toBe('saved');
    expect(first.depositIntent.verificationStatus).toBe('pending_verification');
    expect(first.depositIntent.verificationLabel).toBe('已保存，等待验证');
    expect(first.faq.isIndependent).toBe(false);
    expect(first.faq.sourceDocumentId).toBe(sourceDocId);
    expect(first.faq.sourceKnowledgeBaseId).toBe(sourceKbId);
    expect(embedFn).toHaveBeenCalledTimes(2);

    const depCount = await prisma.knowledgeSourceDependency.count({
      where: {
        userId,
        consumerType: 'knowledge_faq',
        consumerId: first.faq.id,
        sourceDocumentId: sourceDocId,
      },
    });
    expect(depCount).toBe(1);

    // 同一 operationKey 重放不重复向量化、不新建条目
    const replay = await depositFaqToKnowledgeBase({
      userId,
      knowledgeBaseId: targetKbId,
      input,
      embedFn,
      tokenizeFn: (t) => t,
    });
    expect(replay.outcome).toBe('saved');
    if (replay.outcome !== 'saved') return;
    expect(replay.deduplicated).toBe(true);
    expect(replay.faq.id).toBe(first.faq.id);
    expect(embedFn).toHaveBeenCalledTimes(2);

    // 同键变更内容抛出冲突且不覆盖已保存答案
    await expect(
      depositFaqToKnowledgeBase({
        userId,
        knowledgeBaseId: targetKbId,
        input: { ...input, answer: '试图覆盖的答案' },
        embedFn,
      })
    ).rejects.toBeInstanceOf(FaqDepositConflictError);

    const persisted = await prisma.knowledgeFaq.findUnique({ where: { id: first.faq.id } });
    expect(persisted?.answer).toBe('一线城市 600 元/晚（用户人工润色）。');
  });

  it('中断回答缺少完整性确认时拒绝写入且零向量化；确认后可保存启用', async () => {
    const embedFn = vi.fn(async () => makeVector(0.3));

    await expect(
      depositFaqToKnowledgeBase({
        userId,
        knowledgeBaseId: targetKbId,
        input: {
          question: '中断回答问题',
          answer: '部分内容……',
          enabled: true,
          operationKey: 'op_faq_incomplete_1',
          sourceMessageId: 'msg_inc',
          sourceDeliveryState: 'incomplete',
          completenessConfirmed: false,
        },
        embedFn,
      })
    ).rejects.toBeInstanceOf(FaqDepositCompletenessRequiredError);
    expect(embedFn).not.toHaveBeenCalled();

    const saved = await depositFaqToKnowledgeBase({
      userId,
      knowledgeBaseId: targetKbId,
      input: {
        question: '中断回答问题',
        answer: '已人工补全完整答案。',
        enabled: true,
        operationKey: 'op_faq_incomplete_2',
        sourceMessageId: 'msg_inc',
        sourceDeliveryState: 'incomplete',
        completenessConfirmed: true,
      },
      embedFn,
      tokenizeFn: (t) => t,
    });
    expect(saved.outcome).toBe('saved');
    expect(embedFn).toHaveBeenCalledTimes(1);
  });

  it('同来源再次保存先报已存在，明确 save_as_new 才新建独立副本；已撤销重放绝不复活', async () => {
    const embedFn = vi.fn(async () => makeVector(0.4));
    const first = await depositFaqToKnowledgeBase({
      userId,
      knowledgeBaseId: targetKbId,
      input: {
        question: '年假怎么计算？',
        answer: '入职满一年享 5 天年假。',
        enabled: true,
        operationKey: 'op_dup_1',
        sourceMessageId: 'msg_annual_leave',
      },
      embedFn,
      tokenizeFn: (t) => t,
    });
    expect(first.outcome).toBe('saved');
    if (first.outcome !== 'saved') return;

    // 换了操作键但未选 save_as_new -> 抛 FaqDepositAlreadyExistsError
    await expect(
      depositFaqToKnowledgeBase({
        userId,
        knowledgeBaseId: targetKbId,
        input: {
          question: '年假怎么计算？',
          answer: '入职满一年享 5 天年假。',
          enabled: true,
          operationKey: 'op_dup_2',
          sourceMessageId: 'msg_annual_leave',
          saveMode: 'default',
        },
        embedFn,
      })
    ).rejects.toBeInstanceOf(FaqDepositAlreadyExistsError);

    // 明确另存 -> 新建第二条 FAQ
    const second = await depositFaqToKnowledgeBase({
      userId,
      knowledgeBaseId: targetKbId,
      input: {
        question: '年假计算规则（另存）',
        answer: '入职满一年享 5 天年假。',
        enabled: true,
        operationKey: 'op_dup_3',
        sourceMessageId: 'msg_annual_leave',
        saveMode: 'save_as_new',
      },
      embedFn,
      tokenizeFn: (t) => t,
    });
    expect(second.outcome).toBe('saved');
    if (second.outcome !== 'saved') return;
    expect(second.faq.id).not.toBe(first.faq.id);

    // 撤销第一条后重放 -> 返回 revoked，绝不复活
    await revokeDepositIntent({ intentId: first.depositIntent.id, userId });
    await prisma.knowledgeFaq.delete({ where: { id: first.faq.id } });

    const replayedRevoked = await depositFaqToKnowledgeBase({
      userId,
      knowledgeBaseId: targetKbId,
      input: {
        question: '年假怎么计算？',
        answer: '入职满一年享 5 天年假。',
        enabled: true,
        operationKey: 'op_dup_1',
        sourceMessageId: 'msg_annual_leave',
      },
      embedFn,
    });
    expect(replayedRevoked.outcome).toBe('revoked');
    expect(replayedRevoked.depositIntent.revoked).toBe(true);
    expect(replayedRevoked.depositIntent.verificationLabel).toBe('该入库记录已撤销');
    expect(await prisma.knowledgeFaq.findUnique({ where: { id: first.faq.id } })).toBeNull();
  });

  it('越权或已归档目标库/来源库均拒绝入库', async () => {
    const embedFn = vi.fn(async () => makeVector(0.1));

    await expect(
      depositFaqToKnowledgeBase({
        userId: otherUserId,
        knowledgeBaseId: targetKbId,
        input: {
          question: '越权测试',
          answer: '不应写入',
          enabled: true,
          operationKey: 'op_acl_1',
        },
        embedFn,
      })
    ).rejects.toBeInstanceOf(FaqDepositTargetNotFoundError);

    await expect(
      depositFaqToKnowledgeBase({
        userId,
        knowledgeBaseId: archivedKbId,
        input: {
          question: '归档目标测试',
          answer: '不应写入',
          enabled: true,
          operationKey: 'op_arch_1',
        },
        embedFn,
      })
    ).rejects.toBeInstanceOf(FaqDepositTargetUnavailableError);

    await expect(
      depositFaqToKnowledgeBase({
        userId,
        knowledgeBaseId: targetKbId,
        input: {
          question: '归档来源测试',
          answer: '不应写入',
          enabled: true,
          operationKey: 'op_arch_src_1',
          provenance: { sourceKnowledgeBaseId: archivedKbId },
        },
        embedFn,
      })
    ).rejects.toBeInstanceOf(FaqDepositTargetUnavailableError);
    expect(embedFn).not.toHaveBeenCalled();
  });

  it('覆盖 verified / verification_failed 状态标签与来源元数据快照规范化边界', async () => {
    const embedFn = vi.fn(async () => makeVector(0.6));
    const snapInput = {
      question: '快照保留测试问题？',
      answer: '测试答案内容。',
      enabled: true,
      operationKey: 'op_faq_snap_1',
      provenance: {
        sourceKnowledgeBaseId: sourceKbId,
        sourceDocumentId: sourceDocId,
        sourceMetadataSnapshot: {
          tags: ['自定义标签'],
          metadata: { owner: 'qa' },
        },
      },
    };
    const saved = await depositFaqToKnowledgeBase({
      userId,
      knowledgeBaseId: targetKbId,
      input: snapInput,
      embedFn,
      tokenizeFn: (t) => t,
    });
    expect(saved.outcome).toBe('saved');
    if (saved.outcome !== 'saved') return;

    const storedFaq = await prisma.knowledgeFaq.findUnique({ where: { id: saved.faq.id } });
    expect((storedFaq?.sourceMetadataSnapshot as { tags?: string[] })?.tags).toEqual(['自定义标签']);

    // 验证无效快照（metadata 为数组）时回落到来源文档快照
    const fallbackSaved = await depositFaqToKnowledgeBase({
      userId,
      knowledgeBaseId: targetKbId,
      input: {
        question: '无效快照回落测试？',
        answer: '回落答案。',
        enabled: true,
        operationKey: 'op_faq_snap_2',
        provenance: {
          sourceKnowledgeBaseId: sourceKbId,
          sourceDocumentId: sourceDocId,
          sourceMetadataSnapshot: {
            tags: ['应被忽略'],
            metadata: ['invalid-array'] as unknown as Record<string, unknown>,
          },
        },
      },
      embedFn,
      tokenizeFn: (t) => t,
    });
    expect(fallbackSaved.outcome).toBe('saved');
    if (fallbackSaved.outcome !== 'saved') return;
    const fallbackFaq = await prisma.knowledgeFaq.findUnique({ where: { id: fallbackSaved.faq.id } });
    expect((fallbackFaq?.sourceMetadataSnapshot as { tags?: string[] })?.tags).toEqual(['差旅']);

    // sourceMetadataSnapshot 为空对象或 undefined 时同样回落来源文档快照
    const emptySnapSaved = await depositFaqToKnowledgeBase({
      userId,
      knowledgeBaseId: targetKbId,
      input: {
        question: '空快照回落测试？',
        answer: '回落答案二。',
        enabled: true,
        operationKey: 'op_faq_snap_empty',
        provenance: {
          sourceKnowledgeBaseId: sourceKbId,
          sourceDocumentId: sourceDocId,
          sourceMetadataSnapshot: {},
        },
      },
      embedFn,
      tokenizeFn: (t) => t,
    });
    expect(emptySnapSaved.outcome).toBe('saved');
    if (emptySnapSaved.outcome !== 'saved') return;
    const emptySnapFaq = await prisma.knowledgeFaq.findUnique({ where: { id: emptySnapSaved.faq.id } });
    expect((emptySnapFaq?.sourceMetadataSnapshot as { tags?: string[] })?.tags).toEqual(['差旅']);

    // sourceMetadataSnapshot 为非对象字符串或 null 时安全回落且不抛异常
    const strSnapSaved = await depositFaqToKnowledgeBase({
      userId,
      knowledgeBaseId: targetKbId,
      input: {
        question: '字符串快照回落测试？',
        answer: '回落答案三。',
        enabled: true,
        operationKey: 'op_faq_snap_str',
        provenance: {
          sourceKnowledgeBaseId: sourceKbId,
          sourceDocumentId: sourceDocId,
          sourceMetadataSnapshot: 'invalid-str' as unknown as Record<string, unknown>,
        },
      },
      embedFn,
      tokenizeFn: (t) => t,
    });
    expect(strSnapSaved.outcome).toBe('saved');
    if (strSnapSaved.outcome !== 'saved') return;
    const strSnapFaq = await prisma.knowledgeFaq.findUnique({ where: { id: strSnapSaved.faq.id } });
    expect((strSnapFaq?.sourceMetadataSnapshot as { tags?: string[] })?.tags).toEqual(['差旅']);

    // sourceMetadataSnapshot 为 null 时同样安全回落而不抛出属性读取异常
    const nullSnapSaved = await depositFaqToKnowledgeBase({
      userId,
      knowledgeBaseId: targetKbId,
      input: {
        question: '空值快照回落测试？',
        answer: '回落答案四。',
        enabled: true,
        operationKey: 'op_faq_snap_null',
        provenance: {
          sourceKnowledgeBaseId: sourceKbId,
          sourceDocumentId: sourceDocId,
          sourceMetadataSnapshot: null as unknown as Record<string, unknown>,
        },
      },
      embedFn,
      tokenizeFn: (t) => t,
    });
    expect(nullSnapSaved.outcome).toBe('saved');
    if (nullSnapSaved.outcome !== 'saved') return;
    const nullSnapFaq = await prisma.knowledgeFaq.findUnique({ where: { id: nullSnapSaved.faq.id } });
    expect((nullSnapFaq?.sourceMetadataSnapshot as { tags?: string[] })?.tags).toEqual(['差旅']);

    // 验证 verified / verification_failed 文案分支
    await prisma.knowledgeDepositIntent.update({
      where: { id: saved.depositIntent.id },
      data: { verificationStatus: 'verified' },
    });
    const replayVerified = await depositFaqToKnowledgeBase({
      userId,
      knowledgeBaseId: targetKbId,
      input: snapInput,
      embedFn,
    });
    expect(replayVerified.depositIntent.verificationLabel).toBe('已可检索');

    await prisma.knowledgeDepositIntent.update({
      where: { id: saved.depositIntent.id },
      data: { verificationStatus: 'verification_failed' },
    });
    const replayFailed = await depositFaqToKnowledgeBase({
      userId,
      knowledgeBaseId: targetKbId,
      input: snapInput,
      embedFn,
    });
    expect(replayFailed.depositIntent.verificationLabel).toBe('核验失败');
  });
});
