import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@repo/db';
import {
  DepositVerificationConflictError,
  DepositVerificationNotFoundError,
  verifyKnowledgeDepositIntent,
} from './deposit-verification-service';
import type { ScopedKnowledgeRetrievalOutput } from '@/lib/rag/scoped-retrieval-executor';

const TEST_RUN_ID = `dv_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const TEST_USER_ID = `${TEST_RUN_ID}_user`;
const OTHER_USER_ID = `${TEST_RUN_ID}_other`;
const TEST_KB_ID = `${TEST_RUN_ID}_kb`;

function makeEmptyRetrieval(overrides: Partial<ScopedKnowledgeRetrievalOutput> = {}): ScopedKnowledgeRetrievalOutput {
  return {
    overallStatus: 'empty',
    perKnowledgeBase: [],
    perKnowledgeBaseResults: {},
    embeddingCalls: 1,
    chunks: [],
    eligibleFaqs: [],
    skippedFaqs: [],
    hasCompetingFaqs: false,
    ...overrides,
  };
}

describe('verifyKnowledgeDepositIntent 隔离库集成测试（工单 25 / ADR-0107）', () => {
  beforeAll(async () => {
    await prisma.user.createMany({
      data: [
        {
          id: TEST_USER_ID,
          username: TEST_USER_ID,
          email: `${TEST_USER_ID}@example.test`,
          passwordHash: 'hash_test',
          name: '核验测试用户',
        },
        {
          id: OTHER_USER_ID,
          username: OTHER_USER_ID,
          email: `${OTHER_USER_ID}@example.test`,
          passwordHash: 'hash_test',
          name: '越权测试用户',
        },
      ],
    });
    await prisma.knowledgeBase.create({
      data: {
        id: TEST_KB_ID,
        userId: TEST_USER_ID,
        name: '核验测试知识库',
        status: 'active',
      },
    });
  });

  afterAll(async () => {
    await prisma.knowledgeDepositIntent.deleteMany({
      where: { userId: { in: [TEST_USER_ID, OTHER_USER_ID] } },
    });
    await prisma.documentChunk.deleteMany({ where: { userId: TEST_USER_ID } });
    await prisma.document.deleteMany({ where: { userId: TEST_USER_ID } });
    await prisma.knowledgeFaq.deleteMany({ where: { userId: TEST_USER_ID } });
    await prisma.knowledgeBase.deleteMany({ where: { userId: { in: [TEST_USER_ID, OTHER_USER_ID] } } });
    await prisma.user.deleteMany({ where: { id: { in: [TEST_USER_ID, OTHER_USER_ID] } } });
  });

  beforeEach(async () => {
    await prisma.knowledgeDepositIntent.deleteMany({ where: { userId: TEST_USER_ID } });
    await prisma.documentChunk.deleteMany({ where: { userId: TEST_USER_ID } });
    await prisma.document.deleteMany({ where: { userId: TEST_USER_ID } });
    await prisma.knowledgeFaq.deleteMany({ where: { userId: TEST_USER_ID } });
  });

  it('越权或不存在返 404；非 saved 状态返 409；已 revoked 直接返回已撤销不覆盖', async () => {
    await expect(
      verifyKnowledgeDepositIntent({
        userId: TEST_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        intentId: 'missing_intent',
      })
    ).rejects.toBeInstanceOf(DepositVerificationNotFoundError);

    const processingIntent = await prisma.knowledgeDepositIntent.create({
      data: {
        userId: TEST_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        assetKind: 'faq',
        operationKey: `op_proc_${Date.now()}`,
        contentHash: 'h_proc',
        status: 'processing',
      },
    });

    await expect(
      verifyKnowledgeDepositIntent({
        userId: OTHER_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        intentId: processingIntent.id,
      })
    ).rejects.toBeInstanceOf(DepositVerificationNotFoundError);

    await expect(
      verifyKnowledgeDepositIntent({
        userId: TEST_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        intentId: processingIntent.id,
      })
    ).rejects.toBeInstanceOf(DepositVerificationConflictError);

    const revokedIntent = await prisma.knowledgeDepositIntent.create({
      data: {
        userId: TEST_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        assetKind: 'faq',
        operationKey: `op_rev_${Date.now()}`,
        contentHash: 'h_rev',
        status: 'revoked',
        verificationStatus: 'verification_failed',
        verificationReason: '已撤销旧记录',
      },
    });

    const retrieveSpy = vi.fn();
    const res = await verifyKnowledgeDepositIntent(
      {
        userId: TEST_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        intentId: revokedIntent.id,
      },
      { executeScopedRetrievalFn: retrieveSpy }
    );
    expect(res.revoked).toBe(true);
    expect(res.status).toBe('revoked');
    expect(retrieveSpy).not.toHaveBeenCalled();
  });

  it('不预锁新资产；旧条目排前时核验失败并保留已保存条目；核验与重试后所有 FAQ hitCount===0 且不重复创建资产', async () => {
    const oldFaq = await prisma.knowledgeFaq.create({
      data: {
        userId: TEST_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        question: '退款期限是多少天？',
        answer: '7 天内可退款。',
        enabled: true,
        hitCount: 0,
      },
    });
    const newFaq = await prisma.knowledgeFaq.create({
      data: {
        userId: TEST_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        question: '退款期限是多少天？',
        answer: '7 天内可退款。',
        enabled: true,
        hitCount: 0,
      },
    });
    const intent = await prisma.knowledgeDepositIntent.create({
      data: {
        userId: TEST_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        assetKind: 'faq',
        operationKey: `op_faq_${Date.now()}`,
        contentHash: 'h_faq',
        status: 'saved',
        targetFaqId: newFaq.id,
        initialEditRevision: 1,
        initialVersion: 1,
      },
    });

    const retrieveMock = vi.fn(async (input) => {
      // 硬性校验：绝不预先限定 documentId/documentVersion，且固定 isDebugQuery: true
      expect(input.documentId).toBeUndefined();
      expect(input.documentVersion).toBeUndefined();
      expect(input.isDebugQuery).toBe(true);
      expect(input.includeFaqs).toBe(true);
      expect(input.knowledgeBaseIds).toEqual([TEST_KB_ID]);
      expect(input.topK).toBe(8);
      return makeEmptyRetrieval({
        overallStatus: 'ok',
        eligibleFaqs: [
          {
            faqId: oldFaq.id,
            knowledgeBaseId: TEST_KB_ID,
            question: oldFaq.question,
            answer: oldFaq.answer,
            matchedQuestionText: oldFaq.question,
            similarity: 0.96,
            isIndependent: true,
          },
          {
            faqId: newFaq.id,
            knowledgeBaseId: TEST_KB_ID,
            question: newFaq.question,
            answer: newFaq.answer,
            matchedQuestionText: newFaq.question,
            similarity: 0.91,
            isIndependent: true,
          },
        ],
      });
    });

    const first = await verifyKnowledgeDepositIntent(
      {
        userId: TEST_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        intentId: intent.id,
        conversationId: 'conv_99',
      },
      { executeScopedRetrievalFn: retrieveMock }
    );
    expect(first.verificationStatus).toBe('verification_failed');
    expect(first.verificationLabel).toBe('核验失败');
    expect(first.reasonCode).toBe('hit_stale_or_other');
    expect(first.discardedStale).toBe(false);
    expect(first.targetUrl).toBe(
      `/knowledge?kbId=${TEST_KB_ID}&tab=faqs&faqId=${newFaq.id}&fromChat=1&conversationId=conv_99`
    );

    // 补充问题重试核验（不重复创建资产、不递增任何 FAQ hitCount）
    const retry = await verifyKnowledgeDepositIntent(
      {
        userId: TEST_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        intentId: intent.id,
        customQuery: '商品购买多久内能申请退款？',
      },
      { executeScopedRetrievalFn: retrieveMock }
    );
    expect(retry.verificationStatus).toBe('verification_failed');

    const [faqsAfter, intentAfter] = await Promise.all([
      prisma.knowledgeFaq.findMany({ where: { id: { in: [oldFaq.id, newFaq.id] } } }),
      prisma.knowledgeDepositIntent.findUnique({ where: { id: intent.id } }),
    ]);
    expect(faqsAfter).toHaveLength(2);
    expect(faqsAfter.every((f) => f.hitCount === 0)).toBe(true);
    expect(intentAfter?.verificationStatus).toBe('verification_failed');
    expect(intentAfter?.verificationEpoch).toBe(2);
    expect(await prisma.knowledgeFaq.count({ where: { userId: TEST_USER_ID } })).toBe(2);
  });

  it('CAS 防过期写回：核验途中编辑、停用、撤销或文档换版后丢弃迟到结果不覆盖现状', async () => {
    // 场景 A：FAQ 在核验途中被编辑
    const faqA = await prisma.knowledgeFaq.create({
      data: {
        userId: TEST_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        question: '年假有几天？',
        answer: '入职满一年享有 5 天年假。',
        enabled: true,
        editRevision: 1,
      },
    });
    const intentA = await prisma.knowledgeDepositIntent.create({
      data: {
        userId: TEST_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        assetKind: 'faq',
        operationKey: `op_cas_edit_${Date.now()}`,
        contentHash: 'h_a',
        status: 'saved',
        targetFaqId: faqA.id,
      },
    });

    const editDuringVerify = await verifyKnowledgeDepositIntent(
      { userId: TEST_USER_ID, knowledgeBaseId: TEST_KB_ID, intentId: intentA.id },
      {
        executeScopedRetrievalFn: async () => {
          await prisma.knowledgeFaq.update({
            where: { id: faqA.id },
            data: { answer: '入职满一年享有 10 天年假。', editRevision: 2 },
          });
          return makeEmptyRetrieval({
            overallStatus: 'ok',
            eligibleFaqs: [
              {
                faqId: faqA.id,
                knowledgeBaseId: TEST_KB_ID,
                question: faqA.question,
                answer: faqA.answer,
                matchedQuestionText: faqA.question,
                similarity: 0.99,
                isIndependent: true,
              },
            ],
          });
        },
      }
    );
    expect(editDuringVerify.discardedStale).toBe(true);
    const savedIntentA = await prisma.knowledgeDepositIntent.findUnique({ where: { id: intentA.id } });
    expect(savedIntentA?.verificationStatus).toBe('pending_verification');

    // 场景 B：FAQ 在核验途中被停用
    const faqB = await prisma.knowledgeFaq.create({
      data: {
        userId: TEST_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        question: '餐补标准是多少？',
        answer: '每个工作日 30 元。',
        enabled: true,
      },
    });
    const intentB = await prisma.knowledgeDepositIntent.create({
      data: {
        userId: TEST_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        assetKind: 'faq',
        operationKey: `op_cas_disable_${Date.now()}`,
        contentHash: 'h_b',
        status: 'saved',
        targetFaqId: faqB.id,
      },
    });
    const disableDuringVerify = await verifyKnowledgeDepositIntent(
      { userId: TEST_USER_ID, knowledgeBaseId: TEST_KB_ID, intentId: intentB.id },
      {
        executeScopedRetrievalFn: async () => {
          await prisma.knowledgeFaq.update({ where: { id: faqB.id }, data: { enabled: false } });
          return makeEmptyRetrieval({
            overallStatus: 'ok',
            eligibleFaqs: [
              {
                faqId: faqB.id,
                knowledgeBaseId: TEST_KB_ID,
                question: faqB.question,
                answer: faqB.answer,
                matchedQuestionText: faqB.question,
                similarity: 0.99,
                isIndependent: true,
              },
            ],
          });
        },
      }
    );
    expect(disableDuringVerify.discardedStale).toBe(true);

    // 场景 C：意图在核验途中被撤销
    const intentC = await prisma.knowledgeDepositIntent.create({
      data: {
        userId: TEST_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        assetKind: 'faq',
        operationKey: `op_cas_revoke_${Date.now()}`,
        contentHash: 'h_c',
        status: 'saved',
        targetFaqId: faqA.id,
      },
    });
    const revokeDuringVerify = await verifyKnowledgeDepositIntent(
      { userId: TEST_USER_ID, knowledgeBaseId: TEST_KB_ID, intentId: intentC.id },
      {
        executeScopedRetrievalFn: async () => {
          await prisma.knowledgeDepositIntent.update({
            where: { id: intentC.id },
            data: { status: 'revoked', revokedAt: new Date() },
          });
          return makeEmptyRetrieval({ overallStatus: 'empty' });
        },
      }
    );
    expect(revokeDuringVerify.discardedStale).toBe(true);
    const savedIntentC = await prisma.knowledgeDepositIntent.findUnique({ where: { id: intentC.id } });
    expect(savedIntentC?.status).toBe('revoked');

    // 场景 D：产物文档在核验途中换版
    const doc = await prisma.document.create({
      data: {
        userId: TEST_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        name: '报销规范',
        storageKey: `test/${TEST_RUN_ID}/doc.md`,
        status: 'ready',
        version: 1,
        servingVersion: 1,
        servingChunkCount: 1,
        chunkCount: 1,
        editRevision: 1,
      },
    });
    await prisma.documentChunk.create({
      data: {
        documentId: doc.id,
        knowledgeBaseId: TEST_KB_ID,
        userId: TEST_USER_ID,
        documentVersion: 1,
        chunkIndex: 0,
        content: '| 城市 | 住宿上限 |\n| --- | --- |\n| 一线城市 | 500 元 |',
        contentSegmented: '城市 住宿上限 一线城市 500 元',
      },
    });
    const intentD = await prisma.knowledgeDepositIntent.create({
      data: {
        userId: TEST_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        assetKind: 'artifact',
        operationKey: `op_cas_doc_${Date.now()}`,
        contentHash: 'h_d',
        status: 'saved',
        targetDocumentId: doc.id,
        initialVersion: 1,
        initialEditRevision: 1,
      },
    });
    const versionBumpDuringVerify = await verifyKnowledgeDepositIntent(
      { userId: TEST_USER_ID, knowledgeBaseId: TEST_KB_ID, intentId: intentD.id },
      {
        executeScopedRetrievalFn: async () => {
          await prisma.document.update({
            where: { id: doc.id },
            data: { version: 2, servingVersion: 2 },
          });
          return makeEmptyRetrieval({
            overallStatus: 'ok',
            chunks: [
              {
                chunkId: 'chunk_d_1',
                documentId: doc.id,
                documentName: doc.name,
                documentVersion: 1,
                content: '| 城市 | 住宿上限 |\n| --- | --- |\n| 一线城市 | 500 元 |',
                contentSegmented: '城市 住宿上限 一线城市 500 元',
                score: 0.95,
                denseRank: 1,
                lexicalRank: 1,
                citationAnchor: {
                  knowledgeBaseId: TEST_KB_ID,
                  documentId: doc.id,
                  documentName: doc.name,
                  documentVersion: 1,
                  chunkIndex: 0,
                  pageNumber: 1,
                  headingPath: null,
                },
              },
            ],
          });
        },
      }
    );
    expect(versionBumpDuringVerify.discardedStale).toBe(true);
    const savedIntentD = await prisma.knowledgeDepositIntent.findUnique({ where: { id: intentD.id } });
    expect(savedIntentD?.verificationStatus).toBe('pending_verification');

    // 场景 E：核验途中出现更高 verificationEpoch（新核验请求抢占）
    await prisma.documentChunk.create({
      data: {
        documentId: doc.id,
        knowledgeBaseId: TEST_KB_ID,
        userId: TEST_USER_ID,
        documentVersion: 2,
        chunkIndex: 0,
        content: '| 城市 | 住宿上限 |\n| --- | --- |\n| 一线城市 | 600 元 |',
        contentSegmented: '城市 住宿上限 一线城市 600 元',
      },
    });
    const intentE = await prisma.knowledgeDepositIntent.create({
      data: {
        userId: TEST_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        assetKind: 'artifact',
        operationKey: `op_cas_epoch_${Date.now()}`,
        contentHash: 'h_e',
        status: 'saved',
        targetDocumentId: doc.id,
        initialVersion: 2,
        initialEditRevision: 1,
      },
    });
    const epochBumpDuringVerify = await verifyKnowledgeDepositIntent(
      { userId: TEST_USER_ID, knowledgeBaseId: TEST_KB_ID, intentId: intentE.id },
      {
        executeScopedRetrievalFn: async () => {
          await prisma.knowledgeDepositIntent.update({
            where: { id: intentE.id },
            data: { verificationEpoch: { increment: 1 } },
          });
          return makeEmptyRetrieval({ overallStatus: 'empty' });
        },
      }
    );
    expect(epochBumpDuringVerify.discardedStale).toBe(true);
    const savedIntentE = await prisma.knowledgeDepositIntent.findUnique({ where: { id: intentE.id } });
    expect(savedIntentE?.verificationStatus).toBe('pending_verification');

    // 场景 F：核验途中意图被硬删除，CAS 返回 discardedStale: true 且状态为 revoked
    const intentF = await prisma.knowledgeDepositIntent.create({
      data: {
        userId: TEST_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        assetKind: 'artifact',
        operationKey: `op_art_del_${Date.now()}`,
        contentHash: 'h_art_del',
        status: 'saved',
        targetDocumentId: doc.id,
        initialVersion: 2,
        initialEditRevision: 1,
      },
    });
    const deletedDuringVerify = await verifyKnowledgeDepositIntent(
      { userId: TEST_USER_ID, knowledgeBaseId: TEST_KB_ID, intentId: intentF.id },
      {
        executeScopedRetrievalFn: async () => {
          await prisma.knowledgeDepositIntent.delete({ where: { id: intentF.id } });
          return makeEmptyRetrieval({ overallStatus: 'empty' });
        },
      }
    );
    expect(deletedDuringVerify.discardedStale).toBe(true);
    expect(deletedDuringVerify.status).toBe('revoked');
  });

  it('产物核验通过时写回 verified 并返回文档深链与独立耗时', async () => {
    const doc = await prisma.document.create({
      data: {
        userId: TEST_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        name: 'SLA 承诺表',
        storageKey: `test/${TEST_RUN_ID}/sla.md`,
        status: 'ready',
        version: 1,
        servingVersion: 1,
        servingChunkCount: 1,
        chunkCount: 1,
        editRevision: 1,
      },
    });
    await prisma.documentChunk.create({
      data: {
        documentId: doc.id,
        knowledgeBaseId: TEST_KB_ID,
        userId: TEST_USER_ID,
        documentVersion: 1,
        chunkIndex: 0,
        content: '| 等级 | 响应时间 |\n| --- | --- |\n| P1 故障 | 15 分钟 |',
        contentSegmented: '等级 响应时间 P1 故障 15 分钟',
      },
    });
    const intent = await prisma.knowledgeDepositIntent.create({
      data: {
        userId: TEST_USER_ID,
        knowledgeBaseId: TEST_KB_ID,
        assetKind: 'artifact',
        operationKey: `op_art_ok_${Date.now()}`,
        contentHash: 'h_art_ok',
        status: 'saved',
        targetDocumentId: doc.id,
        initialVersion: 1,
        initialEditRevision: 1,
      },
    });

    const res = await verifyKnowledgeDepositIntent(
      { userId: TEST_USER_ID, knowledgeBaseId: TEST_KB_ID, intentId: intent.id },
      {
        executeScopedRetrievalFn: async (input) => {
          expect(input.query).toContain('P1 故障');
          expect(input.query).not.toContain('15');
          expect(input.documentId).toBeUndefined();
          expect(input.isDebugQuery).toBe(true);
          return makeEmptyRetrieval({
            overallStatus: 'ok',
            chunks: [
              {
                chunkId: 'chunk_sla_1',
                documentId: doc.id,
                documentName: doc.name,
                documentVersion: 1,
                content: '| 等级 | 响应时间 |\n| --- | --- |\n| P1 故障 | 15 分钟 |',
                contentSegmented: '等级 响应时间 P1 故障 15 分钟',
                score: 0.96,
                denseRank: 1,
                lexicalRank: 1,
                citationAnchor: {
                  knowledgeBaseId: TEST_KB_ID,
                  documentId: doc.id,
                  documentName: doc.name,
                  documentVersion: 1,
                  chunkIndex: 0,
                  pageNumber: 1,
                  headingPath: null,
                },
              },
            ],
          });
        },
      }
    );

    expect(res.verificationStatus).toBe('verified');
    expect(res.verificationLabel).toBe('已可检索');
    expect(res.reasonCode).toBe('verified');
    expect(res.discardedStale).toBe(false);
    expect(res.verificationDurationMs).toBeGreaterThanOrEqual(0);
    expect(res.targetUrl).toBe(`/knowledge?kbId=${TEST_KB_ID}&docId=${doc.id}&fromChat=1`);
    const dbIntent = await prisma.knowledgeDepositIntent.findUnique({ where: { id: intent.id } });
    expect(dbIntent?.verificationStatus).toBe('verified');
  });
});
