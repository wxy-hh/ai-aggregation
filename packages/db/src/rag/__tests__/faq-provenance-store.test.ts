/**
 * 标准问答删除与换版复核集成测试（工单 07 / ADR-0106）
 *
 * 严格运行于隔离 PostgreSQL 数据库 ai_aggregation_wt_kb：
 * 1. 删除文档/整库瞬间，依赖来源且 isIndependent=false 的外库 FAQ 保留原答案并转为 pending_review，
 *    绝不修改 enabled 与 editRevision；独立条目不受影响；本库 FAQ 随库级联删除；
 * 2. 新版构建中/失败时旧版继续服务，依赖旧版的 FAQ 维持 approved 且可检索；
 * 3. 正式切换 servingVersion 瞬间，依赖旧版的 FAQ 立即转 pending_review 并停止检索，
 *    旧版依赖置为 invalidated_version_changed；
 * 4. revalidateFaqsForDocumentVersion 确定性等价核验：哈希与规范化适用元数据全相等且全部依赖可用才恢复，
 *    任何内容/数值/标签/适用条件变更、缺哈希/缺快照或其他依赖失效均维持 pending_review；
 * 5. CAS 过期核验结果防覆盖守卫：切换 v3、人工编辑、确认独立或来源被删时丢弃过期结果；
 * 6. confirmFaqIndependentUse 不覆盖 enabled=false、递增 editRevision、清空绑定并解绑依赖；
 * 7. updateFaqWithQuestions 与 toggleFaqStatus 递增 editRevision，incrementFaqHitCount 绝不递增。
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
  insertFaqWithQuestions,
  updateFaqWithQuestions,
  toggleFaqStatus,
  incrementFaqHitCount,
  searchFaqsDense,
} from '../faq-store';
import {
  deleteDocumentWithInvalidationInTransaction,
  deleteKnowledgeBaseWithInvalidationInTransaction,
  registerKnowledgeSourceDependencies,
} from '../source-invalidation-store';
import {
  buildFaqSourceMetadataSnapshot,
  revalidateFaqsForDocumentVersion,
  confirmFaqIndependentUse,
} from '../faq-provenance-store';

function makeVector(primaryIndex = 0): number[] {
  const vec = new Array(1024).fill(0);
  vec[primaryIndex] = 1;
  return vec;
}

const mockEmbed = async (text: string): Promise<number[]> => {
  if (text.includes('报销') || text.includes('差旅')) return makeVector(0);
  if (text.includes('独立')) return makeVector(1);
  return makeVector(2);
};

const mockTokenize = (text: string): string => text.split('').join(' ');

describe('FaqProvenanceStore 与生命周期复核（真实 PostgreSQL）', () => {
  let ownerId: string;
  let otherUserId: string;

  beforeAll(async () => {
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const owner = await prisma.user.create({
      data: { username: `faq_prov_owner_${suffix}`, tokens: 10000 },
    });
    const other = await prisma.user.create({
      data: { username: `faq_prov_other_${suffix}`, tokens: 10000 },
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

  async function createKb(name: string) {
    return prisma.knowledgeBase.create({
      data: { userId: ownerId, name, status: 'active' },
    });
  }

  async function createReadyDoc(params: {
    kbId: string;
    name: string;
    version?: number;
    contentHash: string | null;
    tags?: string[];
    metadata?: Record<string, unknown>;
  }) {
    const version = params.version ?? 1;
    const storageKey = `docs/${ownerId}/${params.kbId}/${params.name}_v${version}.md`;
    const doc = await prisma.document.create({
      data: {
        knowledgeBaseId: params.kbId,
        userId: ownerId,
        name: params.name,
        storageKey,
        contentHash: params.contentHash,
        status: 'pending',
        version,
        sourceType: 'file',
        tags: params.tags ?? ['2026', '财务'],
        metadata: (params.metadata ?? { dept: 'finance', effectiveFrom: '2026-01-01' }) as object,
      },
    });

    await prisma.documentVersion.create({
      data: {
        documentId: doc.id,
        knowledgeBaseId: params.kbId,
        userId: ownerId,
        version,
        storageKey,
        contentHash: params.contentHash,
        status: 'pending',
      },
    });

    await replaceDocumentChunksInTransaction({
      documentId: doc.id,
      version,
      storageKey,
      metadata: params.metadata ?? { dept: 'finance', effectiveFrom: '2026-01-01' },
      chunks: [
        {
          documentId: doc.id,
          knowledgeBaseId: params.kbId,
          userId: ownerId,
          documentVersion: version,
          chunkIndex: 0,
          content: `${params.name} 差旅报销标准 500 元/天`,
          contentSegmented: `${params.name} 差旅 报销 标准 500 元 天`,
          tokenCount: 12,
          embedding: makeVector(0),
        },
      ],
    });

    return { doc, storageKey };
  }

  async function publishNewVersion(params: {
    documentId: string;
    kbId: string;
    name: string;
    version: number;
    contentHash: string | null;
    tags?: string[];
    metadata?: Record<string, unknown>;
  }) {
    const storageKey = `docs/${ownerId}/${params.kbId}/${params.name}_v${params.version}.md`;
    await prisma.document.update({
      where: { id: params.documentId },
      data: {
        version: params.version,
        storageKey,
        contentHash: params.contentHash,
        ...(params.tags !== undefined ? { tags: params.tags } : {}),
        ...(params.metadata !== undefined ? { metadata: params.metadata as object } : {}),
      },
    });
    await prisma.documentVersion.create({
      data: {
        documentId: params.documentId,
        knowledgeBaseId: params.kbId,
        userId: ownerId,
        version: params.version,
        storageKey,
        contentHash: params.contentHash,
        status: 'processing',
      },
    });
    await replaceDocumentChunksInTransaction({
      documentId: params.documentId,
      version: params.version,
      storageKey,
      metadata: params.metadata,
      chunks: [
        {
          documentId: params.documentId,
          knowledgeBaseId: params.kbId,
          userId: ownerId,
          documentVersion: params.version,
          chunkIndex: 0,
          content: `${params.name} v${params.version} 差旅报销标准`,
          contentSegmented: `${params.name} 差旅 报销 标准`,
          tokenCount: 12,
          embedding: makeVector(0),
        },
      ],
    });
  }

  it('删除文档时，依赖该文档的外库 FAQ（含仅经依赖表关联）保留答案转待复核，不改 enabled 与 editRevision，独立条目不受影响', async () => {
    const srcKb = await createKb('源文档库-单删');
    const extKb = await createKb('外库FAQ库-单删');
    const { doc } = await createReadyDoc({
      kbId: srcKb.id,
      name: 'reimburse.md',
      contentHash: 'hash_v1_del',
    });

    const snapshot = buildFaqSourceMetadataSnapshot(doc.tags, doc.metadata);
    const boundFaq = await insertFaqWithQuestions({
      userId: ownerId,
      knowledgeBaseId: extKb.id,
      question: '差旅报销限额是多少？',
      answer: '每天不超过 500 元。',
      enabled: false,
      provenance: {
        sourceKnowledgeBaseId: srcKb.id,
        sourceDocumentId: doc.id,
        sourceDocumentVersion: 1,
        sourceContentHash: 'hash_v1_del',
        sourceMetadataSnapshot: snapshot,
      },
      embedFn: mockEmbed,
      tokenizeFn: mockTokenize,
    });

    // 仅通过依赖表关联（sourceDocumentId 字段为空）的旧格式非独立 FAQ
    const depOnlyFaq = await prisma.knowledgeFaq.create({
      data: {
        userId: ownerId,
        knowledgeBaseId: extKb.id,
        question: '依赖表关联报销问题？',
        answer: '原答案保留。',
        enabled: true,
        isIndependent: false,
        editRevision: 3,
      },
    });
    await registerKnowledgeSourceDependencies([
      {
        userId: ownerId,
        consumerType: 'knowledge_faq',
        consumerId: depOnlyFaq.id,
        consumerKnowledgeBaseId: extKb.id,
        sourceKnowledgeBaseId: srcKb.id,
        sourceDocumentId: doc.id,
        sourceDocumentVersion: 1,
      },
    ]);

    const independentFaq = await insertFaqWithQuestions({
      userId: ownerId,
      knowledgeBaseId: extKb.id,
      question: '独立维护问题是什么？',
      answer: '不依赖任何文档。',
      enabled: true,
      embedFn: mockEmbed,
      tokenizeFn: mockTokenize,
    });

    expect(boundFaq.isIndependent).toBe(false);
    expect(independentFaq.isIndependent).toBe(true);

    // 验证 insertFaqWithQuestions 自动写入了 KnowledgeSourceDependency
    const autoDep = await prisma.knowledgeSourceDependency.findFirst({
      where: {
        userId: ownerId,
        consumerType: 'knowledge_faq',
        consumerId: boundFaq.id,
        sourceDocumentId: doc.id,
      },
    });
    expect(autoDep).not.toBeNull();
    expect(autoDep?.status).toBe('active');

    // 删除源文档
    await prisma.$transaction((tx) =>
      deleteDocumentWithInvalidationInTransaction(tx, {
        userId: ownerId,
        knowledgeBaseId: srcKb.id,
        documentId: doc.id,
      })
    );

    const afterBound = await prisma.knowledgeFaq.findUniqueOrThrow({ where: { id: boundFaq.id } });
    expect(afterBound.reviewStatus).toBe('pending_review');
    expect(afterBound.reviewReason).toBe('来源文档已删除，请复核后确认可独立使用或删除该条目');
    expect(afterBound.answer).toBe('每天不超过 500 元。');
    expect(afterBound.enabled).toBe(false);
    expect(afterBound.editRevision).toBe(boundFaq.editRevision);

    const afterDepOnly = await prisma.knowledgeFaq.findUniqueOrThrow({ where: { id: depOnlyFaq.id } });
    expect(afterDepOnly.reviewStatus).toBe('pending_review');
    expect(afterDepOnly.reviewReason).toBe('来源文档已删除，请复核后确认可独立使用或删除该条目');
    expect(afterDepOnly.answer).toBe('原答案保留。');
    expect(afterDepOnly.enabled).toBe(true);
    expect(afterDepOnly.editRevision).toBe(3);

    const afterInd = await prisma.knowledgeFaq.findUniqueOrThrow({ where: { id: independentFaq.id } });
    expect(afterInd.reviewStatus).toBe('approved');
    expect(afterInd.reviewReason).toBeNull();
  });

  it('删除来源知识库时，外库依赖 FAQ 转待复核并保留原答案，本库 FAQ 随库级联删除', async () => {
    const srcKb = await createKb('源知识库-删库');
    const extKb = await createKb('外库FAQ库-删库');
    const { doc } = await createReadyDoc({
      kbId: srcKb.id,
      name: 'kb_policy.md',
      contentHash: 'hash_kb_del',
    });

    const localFaq = await insertFaqWithQuestions({
      userId: ownerId,
      knowledgeBaseId: srcKb.id,
      question: '本库报销问答',
      answer: '随库删除',
      embedFn: mockEmbed,
      tokenizeFn: mockTokenize,
    });

    const extFaq = await insertFaqWithQuestions({
      userId: ownerId,
      knowledgeBaseId: extKb.id,
      question: '外库引用整库报销问答',
      answer: '保留人工修订答案',
      enabled: true,
      provenance: {
        sourceKnowledgeBaseId: srcKb.id,
        sourceDocumentId: doc.id,
        sourceDocumentVersion: 1,
        sourceContentHash: 'hash_kb_del',
        sourceMetadataSnapshot: buildFaqSourceMetadataSnapshot(doc.tags, doc.metadata),
      },
      embedFn: mockEmbed,
      tokenizeFn: mockTokenize,
    });

    await prisma.$transaction((tx) =>
      deleteKnowledgeBaseWithInvalidationInTransaction(tx, {
        userId: ownerId,
        knowledgeBaseId: srcKb.id,
      })
    );

    expect(await prisma.knowledgeFaq.findUnique({ where: { id: localFaq.id } })).toBeNull();

    const afterExt = await prisma.knowledgeFaq.findUniqueOrThrow({ where: { id: extFaq.id } });
    expect(afterExt.reviewStatus).toBe('pending_review');
    expect(afterExt.reviewReason).toBe('来源知识库已删除，请复核后确认可独立使用或删除该条目');
    expect(afterExt.answer).toBe('保留人工修订答案');
    expect(afterExt.enabled).toBe(true);
    expect(afterExt.editRevision).toBe(extFaq.editRevision);
  });

  it('新版构建中不影响旧版 FAQ 资格；正式切换瞬间暂停旧依据并从检索排除；确定性核验通过后恢复且不改 enabled/editRevision', async () => {
    const srcKb = await createKb('换版源库');
    const faqKb = await createKb('换版FAQ库');
    const { doc } = await createReadyDoc({
      kbId: srcKb.id,
      name: 'travel.md',
      contentHash: 'hash_same_body',
      tags: ['财务', '2026'],
      metadata: { dept: 'finance', effectiveFrom: '2026-01-01', outline: [{ title: '旧大纲' }] },
    });

    const faqEnabled = await insertFaqWithQuestions({
      userId: ownerId,
      knowledgeBaseId: faqKb.id,
      question: '差旅报销标准是多少？',
      answer: '500元/天',
      enabled: true,
      provenance: {
        sourceKnowledgeBaseId: srcKb.id,
        sourceDocumentId: doc.id,
        sourceDocumentVersion: 1,
        sourceContentHash: 'hash_same_body',
        sourceMetadataSnapshot: buildFaqSourceMetadataSnapshot(doc.tags, doc.metadata),
      },
      embedFn: mockEmbed,
      tokenizeFn: mockTokenize,
    });

    // 停用但仍绑定同一来源的 FAQ：核验通过后不得被重新启用
    const faqDisabled = await insertFaqWithQuestions({
      userId: ownerId,
      knowledgeBaseId: faqKb.id,
      question: '差旅报销审批人是谁？',
      answer: '部门负责人',
      enabled: false,
      provenance: {
        sourceKnowledgeBaseId: srcKb.id,
        sourceDocumentId: doc.id,
        sourceDocumentVersion: 1,
        sourceContentHash: 'hash_same_body',
        sourceMetadataSnapshot: buildFaqSourceMetadataSnapshot(doc.tags, doc.metadata),
      },
      embedFn: mockEmbed,
      tokenizeFn: mockTokenize,
    });

    // 1. 模拟 v2 构建中（仅更新 version/documentVersion，不切换 servingVersion）
    await prisma.document.update({
      where: { id: doc.id },
      data: { version: 2 },
    });
    await prisma.documentVersion.create({
      data: {
        documentId: doc.id,
        knowledgeBaseId: srcKb.id,
        userId: ownerId,
        version: 2,
        storageKey: `docs/${ownerId}/${srcKb.id}/travel_v2.md`,
        contentHash: 'hash_same_body',
        status: 'processing',
      },
    });

    const duringBuild = await searchFaqsDense({
      userId: ownerId,
      knowledgeBaseIds: [faqKb.id],
      queryVector: makeVector(0),
      topK: 5,
    });
    expect(duringBuild.some((m) => m.faqId === faqEnabled.id)).toBe(true);
    expect(duringBuild[0]?.reviewStatus).toBe('approved');

    // 2. 正式切换 v2（正文哈希未变，tags 顺序变化，outline 与 storedAssetKeys 变化）
    await replaceDocumentChunksInTransaction({
      documentId: doc.id,
      version: 2,
      storageKey: `docs/${ownerId}/${srcKb.id}/travel_v2.md`,
      metadata: {
        dept: 'finance',
        effectiveFrom: '2026-01-01',
        outline: [{ title: '新大纲' }],
        storedAssetKeys: ['assets/new.png'],
      },
      chunks: [
        {
          documentId: doc.id,
          knowledgeBaseId: srcKb.id,
          userId: ownerId,
          documentVersion: 2,
          chunkIndex: 0,
          content: '差旅报销标准 500 元/天',
          contentSegmented: '差旅 报销 标准 500 元 天',
          tokenCount: 10,
          embedding: makeVector(0),
        },
      ],
    });

    // 切换瞬间必须已转待复核并退出检索，旧依赖标为 invalidated_version_changed
    const paused = await prisma.knowledgeFaq.findUniqueOrThrow({ where: { id: faqEnabled.id } });
    expect(paused.reviewStatus).toBe('pending_review');
    expect(paused.reviewReason).toBe('来源文档已切换至 v2，等待换版核验');
    expect(paused.enabled).toBe(true);
    expect(paused.editRevision).toBe(faqEnabled.editRevision);

    const pausedMatches = await searchFaqsDense({
      userId: ownerId,
      knowledgeBaseIds: [faqKb.id],
      queryVector: makeVector(0),
      topK: 5,
    });
    expect(pausedMatches).toHaveLength(0);

    const depAfterSwitch = await prisma.knowledgeSourceDependency.findFirst({
      where: {
        userId: ownerId,
        consumerType: 'knowledge_faq',
        consumerId: faqEnabled.id,
        sourceDocumentId: doc.id,
      },
    });
    expect(depAfterSwitch?.status).toBe('invalidated_version_changed');

    // 3. 触发确定性换版核验
    const revalRes = await revalidateFaqsForDocumentVersion({
      userId: ownerId,
      documentId: doc.id,
      targetServingVersion: 2,
    });
    expect(revalRes.approvedCount).toBe(2);
    expect(revalRes.keptPendingCount).toBe(0);

    const restoredEnabled = await prisma.knowledgeFaq.findUniqueOrThrow({ where: { id: faqEnabled.id } });
    expect(restoredEnabled.reviewStatus).toBe('approved');
    expect(restoredEnabled.reviewReason).toBeNull();
    expect(restoredEnabled.sourceDocumentVersion).toBe(2);
    expect(restoredEnabled.enabled).toBe(true);
    expect(restoredEnabled.editRevision).toBe(faqEnabled.editRevision);

    const restoredDisabled = await prisma.knowledgeFaq.findUniqueOrThrow({ where: { id: faqDisabled.id } });
    expect(restoredDisabled.reviewStatus).toBe('approved');
    expect(restoredDisabled.sourceDocumentVersion).toBe(2);
    expect(restoredDisabled.enabled).toBe(false);
    expect(restoredDisabled.editRevision).toBe(faqDisabled.editRevision);

    const depAfterApprove = await prisma.knowledgeSourceDependency.findFirst({
      where: {
        userId: ownerId,
        consumerType: 'knowledge_faq',
        consumerId: faqEnabled.id,
        sourceDocumentId: doc.id,
      },
    });
    expect(depAfterApprove?.status).toBe('active');
    expect(depAfterApprove?.sourceDocumentVersion).toBe(2);

    const restoredMatches = await searchFaqsDense({
      userId: ownerId,
      knowledgeBaseIds: [faqKb.id],
      queryVector: makeVector(0),
      topK: 5,
    });
    expect(restoredMatches.map((m) => m.faqId)).toEqual([faqEnabled.id]);
  });

  it('确定性换版核验：哈希变化、元数据变化、缺失哈希/快照或其他依赖失效均不得自动通过', async () => {
    const srcKb = await createKb('反例核验源库');
    const faqKb = await createKb('反例核验FAQ库');
    const extraKb = await createKb('额外依赖库');
    const { doc: extraDoc } = await createReadyDoc({
      kbId: extraKb.id,
      name: 'extra.md',
      contentHash: 'hash_extra',
    });

    // 场景 A：内容哈希变更（例如数值 500 -> 600）
    const { doc: docHash } = await createReadyDoc({
      kbId: srcKb.id,
      name: 'hash_change.md',
      contentHash: 'hash_v1_500',
    });
    const faqHash = await insertFaqWithQuestions({
      userId: ownerId,
      knowledgeBaseId: faqKb.id,
      question: '差旅报销数值变更',
      answer: '500元',
      provenance: {
        sourceKnowledgeBaseId: srcKb.id,
        sourceDocumentId: docHash.id,
        sourceDocumentVersion: 1,
        sourceContentHash: 'hash_v1_500',
        sourceMetadataSnapshot: buildFaqSourceMetadataSnapshot(docHash.tags, docHash.metadata),
      },
      embedFn: mockEmbed,
      tokenizeFn: mockTokenize,
    });
    await publishNewVersion({
      documentId: docHash.id,
      kbId: srcKb.id,
      name: 'hash_change.md',
      version: 2,
      contentHash: 'hash_v2_600',
    });
    await revalidateFaqsForDocumentVersion({
      userId: ownerId,
      documentId: docHash.id,
      targetServingVersion: 2,
    });
    const afterHash = await prisma.knowledgeFaq.findUniqueOrThrow({ where: { id: faqHash.id } });
    expect(afterHash.reviewStatus).toBe('pending_review');
    expect(afterHash.reviewReason).toContain('内容');

    // 场景 B：适用条件/标签变更
    const { doc: docMeta } = await createReadyDoc({
      kbId: srcKb.id,
      name: 'meta_change.md',
      contentHash: 'hash_meta_same',
      tags: ['2026', '财务'],
      metadata: { effectiveFrom: '2026-01-01' },
    });
    const faqMeta = await insertFaqWithQuestions({
      userId: ownerId,
      knowledgeBaseId: faqKb.id,
      question: '差旅报销条件变更',
      answer: '500元',
      provenance: {
        sourceKnowledgeBaseId: srcKb.id,
        sourceDocumentId: docMeta.id,
        sourceDocumentVersion: 1,
        sourceContentHash: 'hash_meta_same',
        sourceMetadataSnapshot: buildFaqSourceMetadataSnapshot(docMeta.tags, docMeta.metadata),
      },
      embedFn: mockEmbed,
      tokenizeFn: mockTokenize,
    });
    await publishNewVersion({
      documentId: docMeta.id,
      kbId: srcKb.id,
      name: 'meta_change.md',
      version: 2,
      contentHash: 'hash_meta_same',
      tags: ['2027', '财务'],
      metadata: { effectiveFrom: '2026-01-01' },
    });
    await revalidateFaqsForDocumentVersion({
      userId: ownerId,
      documentId: docMeta.id,
      targetServingVersion: 2,
    });
    const afterMeta = await prisma.knowledgeFaq.findUniqueOrThrow({ where: { id: faqMeta.id } });
    expect(afterMeta.reviewStatus).toBe('pending_review');
    expect(afterMeta.reviewReason).toContain('适用条件');

    // 场景 C：缺少可验证哈希
    const { doc: docNoHash } = await createReadyDoc({
      kbId: srcKb.id,
      name: 'no_hash.md',
      contentHash: null,
    });
    const faqNoHash = await insertFaqWithQuestions({
      userId: ownerId,
      knowledgeBaseId: faqKb.id,
      question: '差旅报销缺哈希',
      answer: '500元',
      provenance: {
        sourceKnowledgeBaseId: srcKb.id,
        sourceDocumentId: docNoHash.id,
        sourceDocumentVersion: 1,
        sourceContentHash: null,
        sourceMetadataSnapshot: buildFaqSourceMetadataSnapshot(docNoHash.tags, docNoHash.metadata),
      },
      embedFn: mockEmbed,
      tokenizeFn: mockTokenize,
    });
    await publishNewVersion({
      documentId: docNoHash.id,
      kbId: srcKb.id,
      name: 'no_hash.md',
      version: 2,
      contentHash: null,
    });
    await revalidateFaqsForDocumentVersion({
      userId: ownerId,
      documentId: docNoHash.id,
      targetServingVersion: 2,
    });
    const afterNoHash = await prisma.knowledgeFaq.findUniqueOrThrow({ where: { id: faqNoHash.id } });
    expect(afterNoHash.reviewStatus).toBe('pending_review');
    expect(afterNoHash.reviewReason).toContain('缺乏可验证');

    // 场景 D：其他关联依赖已被删除
    const { doc: docOtherDep } = await createReadyDoc({
      kbId: srcKb.id,
      name: 'other_dep.md',
      contentHash: 'hash_other_dep',
    });
    const faqOtherDep = await insertFaqWithQuestions({
      userId: ownerId,
      knowledgeBaseId: faqKb.id,
      question: '差旅报销双依赖',
      answer: '500元',
      provenance: {
        sourceKnowledgeBaseId: srcKb.id,
        sourceDocumentId: docOtherDep.id,
        sourceDocumentVersion: 1,
        sourceContentHash: 'hash_other_dep',
        sourceMetadataSnapshot: buildFaqSourceMetadataSnapshot(
          docOtherDep.tags,
          docOtherDep.metadata
        ),
      },
      embedFn: mockEmbed,
      tokenizeFn: mockTokenize,
    });
    await registerKnowledgeSourceDependencies([
      {
        userId: ownerId,
        consumerType: 'knowledge_faq',
        consumerId: faqOtherDep.id,
        consumerKnowledgeBaseId: faqKb.id,
        sourceKnowledgeBaseId: extraKb.id,
        sourceDocumentId: extraDoc.id,
        sourceDocumentVersion: 1,
      },
    ]);
    await prisma.$transaction((tx) =>
      deleteDocumentWithInvalidationInTransaction(tx, {
        userId: ownerId,
        knowledgeBaseId: extraKb.id,
        documentId: extraDoc.id,
      })
    );
    await publishNewVersion({
      documentId: docOtherDep.id,
      kbId: srcKb.id,
      name: 'other_dep.md',
      version: 2,
      contentHash: 'hash_other_dep',
    });
    await revalidateFaqsForDocumentVersion({
      userId: ownerId,
      documentId: docOtherDep.id,
      targetServingVersion: 2,
    });
    const afterOtherDep = await prisma.knowledgeFaq.findUniqueOrThrow({ where: { id: faqOtherDep.id } });
    expect(afterOtherDep.reviewStatus).toBe('pending_review');
    expect(afterOtherDep.reviewReason).toContain('关联来源');
  });

  it('CAS 防覆盖守卫：核验期间切换 v3、人工编辑或来源删除时直接丢弃过期核验结果', async () => {
    const srcKb = await createKb('CAS源库');
    const faqKb = await createKb('CASFAQ库');
    const { doc } = await createReadyDoc({
      kbId: srcKb.id,
      name: 'cas.md',
      contentHash: 'hash_cas_same',
    });

    const faqForV3 = await insertFaqWithQuestions({
      userId: ownerId,
      knowledgeBaseId: faqKb.id,
      question: '差旅报销CAS-v3',
      answer: '500元',
      provenance: {
        sourceKnowledgeBaseId: srcKb.id,
        sourceDocumentId: doc.id,
        sourceDocumentVersion: 1,
        sourceContentHash: 'hash_cas_same',
        sourceMetadataSnapshot: buildFaqSourceMetadataSnapshot(doc.tags, doc.metadata),
      },
      embedFn: mockEmbed,
      tokenizeFn: mockTokenize,
    });

    const faqForEdit = await insertFaqWithQuestions({
      userId: ownerId,
      knowledgeBaseId: faqKb.id,
      question: '差旅报销CAS-edit',
      answer: '500元',
      provenance: {
        sourceKnowledgeBaseId: srcKb.id,
        sourceDocumentId: doc.id,
        sourceDocumentVersion: 1,
        sourceContentHash: 'hash_cas_same',
        sourceMetadataSnapshot: buildFaqSourceMetadataSnapshot(doc.tags, doc.metadata),
      },
      embedFn: mockEmbed,
      tokenizeFn: mockTokenize,
    });

    await publishNewVersion({
      documentId: doc.id,
      kbId: srcKb.id,
      name: 'cas.md',
      version: 2,
      contentHash: 'hash_cas_same',
    });

    // 在核验写回前模拟：人工编辑了 faqForEdit，且文档切换到了 v3
    const res = await revalidateFaqsForDocumentVersion({
      userId: ownerId,
      documentId: doc.id,
      targetServingVersion: 2,
      beforeWriteBack: async () => {
        await updateFaqWithQuestions({
          userId: ownerId,
          faqId: faqForEdit.id,
          answer: '人工改后的新答案',
        });
        await publishNewVersion({
          documentId: doc.id,
          kbId: srcKb.id,
          name: 'cas.md',
          version: 3,
          contentHash: 'hash_cas_v3',
        });
      },
    });

    expect(res.discardedStaleCount).toBeGreaterThanOrEqual(2);
    expect(res.approvedCount).toBe(0);

    const afterV3 = await prisma.knowledgeFaq.findUniqueOrThrow({ where: { id: faqForV3.id } });
    expect(afterV3.reviewStatus).toBe('pending_review');
    expect(afterV3.reviewReason).toContain('v3');

    const afterEdit = await prisma.knowledgeFaq.findUniqueOrThrow({ where: { id: faqForEdit.id } });
    expect(afterEdit.reviewStatus).toBe('pending_review');
    expect(afterEdit.answer).toBe('人工改后的新答案');
    expect(afterEdit.editRevision).toBe(faqForEdit.editRevision + 1);
  });

  it('confirmFaqIndependentUse 解除待复核、不覆盖 enabled=false、递增 editRevision 并清理绑定；hitCount 不递增 editRevision', async () => {
    const srcKb = await createKb('独立确认源库');
    const faqKb = await createKb('独立确认FAQ库');
    const { doc } = await createReadyDoc({
      kbId: srcKb.id,
      name: 'indep.md',
      contentHash: 'hash_indep',
    });

    const faq = await insertFaqWithQuestions({
      userId: ownerId,
      knowledgeBaseId: faqKb.id,
      question: '差旅报销确认独立',
      answer: '每天500元',
      enabled: false,
      provenance: {
        sourceKnowledgeBaseId: srcKb.id,
        sourceDocumentId: doc.id,
        sourceDocumentVersion: 1,
        sourceContentHash: 'hash_indep',
        sourceMetadataSnapshot: buildFaqSourceMetadataSnapshot(doc.tags, doc.metadata),
      },
      embedFn: mockEmbed,
      tokenizeFn: mockTokenize,
    });

    // hitCount 不得递增 editRevision
    const revBeforeHit = faq.editRevision;
    await incrementFaqHitCount(faq.id);
    const afterHit = await prisma.knowledgeFaq.findUniqueOrThrow({ where: { id: faq.id } });
    expect(afterHit.hitCount).toBe(1);
    expect(afterHit.editRevision).toBe(revBeforeHit);

    // 删文档使其进入 pending_review
    await prisma.$transaction((tx) =>
      deleteDocumentWithInvalidationInTransaction(tx, {
        userId: ownerId,
        knowledgeBaseId: srcKb.id,
        documentId: doc.id,
      })
    );

    // 错误 expectedEditRevision 返回 conflict
    const conflictRes = await confirmFaqIndependentUse({
      userId: ownerId,
      faqId: faq.id,
      expectedEditRevision: 999,
    });
    expect(conflictRes.status).toBe('conflict');

    // 正确确认独立使用
    const okRes = await confirmFaqIndependentUse({
      userId: ownerId,
      faqId: faq.id,
      expectedEditRevision: revBeforeHit,
    });
    expect(okRes.status).toBe('updated');
    if (okRes.status === 'updated') {
      expect(okRes.faq.reviewStatus).toBe('approved');
      expect(okRes.faq.reviewReason).toBeNull();
      expect(okRes.faq.isIndependent).toBe(true);
      expect(okRes.faq.enabled).toBe(false);
      expect(okRes.faq.sourceDocumentId).toBeNull();
      expect(okRes.faq.sourceDocumentVersion).toBeNull();
      expect(okRes.faq.sourceKnowledgeBaseId).toBeNull();
      expect(okRes.faq.editRevision).toBe(revBeforeHit + 1);
    }

    const dbRow = await prisma.knowledgeFaq.findUniqueOrThrow({ where: { id: faq.id } });
    expect(dbRow.sourceContentHash).toBeNull();
    expect(dbRow.sourceMetadataSnapshot).toBeNull();

    const remainingDeps = await prisma.knowledgeSourceDependency.count({
      where: {
        userId: ownerId,
        consumerType: 'knowledge_faq',
        consumerId: faq.id,
      },
    });
    expect(remainingDeps).toBe(0);

    // toggleFaqStatus 必须递增 editRevision
    await toggleFaqStatus(ownerId, faq.id, true);
    const afterToggle = await prisma.knowledgeFaq.findUniqueOrThrow({ where: { id: faq.id } });
    expect(afterToggle.enabled).toBe(true);
    expect(afterToggle.editRevision).toBe(revBeforeHit + 2);
  });
});
