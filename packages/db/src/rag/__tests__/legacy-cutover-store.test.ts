/**
 * 存量资料只读核对、可证明幂等回填与安全隔离集成测试 (legacy-cutover-store.test.ts · 工单 14 / ADR-0108)
 *
 * 严格运行于隔离 PostgreSQL 数据库 ai_aggregation_wt_kb。
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  if (!process.env.DATABASE_URL) {
    process.env.DATABASE_URL = 'postgresql://weixiaoyu@localhost:5432/ai_aggregation_wt_kb';
  }
});

import { prisma } from '../../client';
import {
  auditLegacyDocumentIntegrity,
  backfillProvableLegacyDocuments,
  verifyUnownedObjectsNotScheduledForReclaim,
} from '../legacy-cutover-store';

function makeVectorStr(seed = 1): string {
  const vec = new Array(1024).fill(0);
  vec[0] = 1 - seed * 0.001;
  vec[1] = seed * 0.001;
  return `[${vec.join(',')}]`;
}

async function insertRawChunk(params: {
  id: string;
  documentId: string;
  knowledgeBaseId: string;
  userId: string;
  version: number;
  chunkIndex: number;
  content: string;
}) {
  await prisma.$executeRawUnsafe(
    `
    INSERT INTO "document_chunks" (
      "id", "document_id", "knowledge_base_id", "user_id",
      "document_version", "chunk_index", "content", "content_segmented",
      "token_count", "metadata", "embedding", "created_at"
    ) VALUES (
      $1, $2, $3, $4,
      $5, $6, $7, $8,
      $9, '{}'::jsonb, $10::vector, CURRENT_TIMESTAMP
    )
    `,
    params.id,
    params.documentId,
    params.knowledgeBaseId,
    params.userId,
    params.version,
    params.chunkIndex,
    params.content,
    params.content,
    10,
    makeVectorStr(params.chunkIndex + 1)
  );
}

describe('legacy-cutover-store 存量资料只读核对与幂等回填集成测试', () => {
  let userId: string;
  let kbId: string;
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  let verifiedDocId: string;
  let backfillableDocId: string;
  let noEffectiveDocId: string;
  let quarantineZeroChunkDocId: string;
  let quarantineMultiVerDocId: string;
  let quarantinePendingKeyDocId: string;
  let quarantineBadServingDocId: string;

  const unownedStorageKeys: string[] = [];

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: {
        username: `legacy_cutover_tester_${suffix}`,
        tokens: 10000,
      },
    });
    userId = user.id;

    const kb = await prisma.knowledgeBase.create({
      data: {
        userId,
        name: `存量核对测试库_${suffix}`,
      },
    });
    kbId = kb.id;

    // 1. 已验证对齐文档 (verified)
    const verifiedStorageKey = `docs/${userId}/verified_${suffix}/v1/a.md`;
    const verifiedDoc = await prisma.document.create({
      data: {
        knowledgeBaseId: kbId,
        userId,
        name: '已对齐文档.md',
        storageKey: verifiedStorageKey,
        status: 'ready',
        version: 1,
        servingVersion: 1,
        servingStorageKey: verifiedStorageKey,
        servingChunkCount: 2,
        chunkCount: 2,
        tags: ['已核验'],
        metadata: { author: '张三' },
      },
    });
    verifiedDocId = verifiedDoc.id;
    await prisma.documentVersion.create({
      data: {
        documentId: verifiedDocId,
        knowledgeBaseId: kbId,
        userId,
        version: 1,
        storageKey: verifiedStorageKey,
        status: 'ready',
        chunkCount: 2,
        publishedAt: new Date(),
      },
    });
    await insertRawChunk({
      id: `chk_v1_0_${suffix}`,
      documentId: verifiedDocId,
      knowledgeBaseId: kbId,
      userId,
      version: 1,
      chunkIndex: 0,
      content: '已对齐切片 0',
    });
    await insertRawChunk({
      id: `chk_v1_1_${suffix}`,
      documentId: verifiedDocId,
      knowledgeBaseId: kbId,
      userId,
      version: 1,
      chunkIndex: 1,
      content: '已对齐切片 1',
    });

    // 2. 可证明幂等回填文档 (backfillable)
    const backfillKey = `docs/${userId}/backfill_${suffix}/v2/b.md`;
    const backfillDoc = await prisma.document.create({
      data: {
        knowledgeBaseId: kbId,
        userId,
        name: '可回填存量文档.md',
        storageKey: backfillKey,
        status: 'ready',
        version: 2,
        servingVersion: null,
        servingStorageKey: null,
        servingChunkCount: 0,
        chunkCount: 2,
        tags: ['财务', '2026'],
        metadata: { owner: '李四', customNote: '保留人工备注' },
      },
    });
    backfillableDocId = backfillDoc.id;
    await insertRawChunk({
      id: `chk_bf_0_${suffix}`,
      documentId: backfillableDocId,
      knowledgeBaseId: kbId,
      userId,
      version: 2,
      chunkIndex: 0,
      content: '可回填切片 0',
    });
    await insertRawChunk({
      id: `chk_bf_1_${suffix}`,
      documentId: backfillableDocId,
      knowledgeBaseId: kbId,
      userId,
      version: 2,
      chunkIndex: 1,
      content: '可回填切片 1',
    });

    // 3. 首次构建未完成，明确无有效版本 (no_effective_version)
    const noEffDoc = await prisma.document.create({
      data: {
        knowledgeBaseId: kbId,
        userId,
        name: '首次构建中.md',
        storageKey: `docs/${userId}/noeff_${suffix}/v1/c.md`,
        status: 'pending',
        version: 1,
        servingVersion: null,
        servingStorageKey: null,
        servingChunkCount: 0,
        chunkCount: 0,
      },
    });
    noEffectiveDocId = noEffDoc.id;

    // 4a. 隔离场景：宣称 ready 但 0 切片
    const zeroKey = `docs/${userId}/zero_${suffix}/v1/d.md`;
    unownedStorageKeys.push(zeroKey);
    const zeroDoc = await prisma.document.create({
      data: {
        knowledgeBaseId: kbId,
        userId,
        name: '零切片异常.md',
        storageKey: zeroKey,
        status: 'ready',
        version: 1,
        servingVersion: null,
        servingStorageKey: null,
        servingChunkCount: 0,
        chunkCount: 0,
        tags: ['人工标签A'],
        metadata: { manualEdit: '王五编辑' },
      },
    });
    quarantineZeroChunkDocId = zeroDoc.id;

    // 4b. 隔离场景：多版本切片矛盾无主
    const multiKey = `docs/${userId}/multi_${suffix}/v2/e.md`;
    unownedStorageKeys.push(multiKey);
    const multiDoc = await prisma.document.create({
      data: {
        knowledgeBaseId: kbId,
        userId,
        name: '多版本矛盾.md',
        storageKey: multiKey,
        status: 'ready',
        version: 2,
        servingVersion: null,
        servingStorageKey: null,
        servingChunkCount: 0,
        chunkCount: 2,
        tags: ['人工标签B'],
        metadata: { dept: '法务' },
      },
    });
    quarantineMultiVerDocId = multiDoc.id;
    await insertRawChunk({
      id: `chk_mv1_${suffix}`,
      documentId: quarantineMultiVerDocId,
      knowledgeBaseId: kbId,
      userId,
      version: 1,
      chunkIndex: 0,
      content: '旧版孤立切片',
    });
    await insertRawChunk({
      id: `chk_mv2_${suffix}`,
      documentId: quarantineMultiVerDocId,
      knowledgeBaseId: kbId,
      userId,
      version: 2,
      chunkIndex: 0,
      content: '新版切片',
    });

    // 4c. 隔离场景：占位 storageKey='pending'
    const pendingKeyDoc = await prisma.document.create({
      data: {
        knowledgeBaseId: kbId,
        userId,
        name: '占位对象键.md',
        storageKey: 'pending',
        status: 'ready',
        version: 1,
        servingVersion: null,
        servingStorageKey: null,
        servingChunkCount: 0,
        chunkCount: 1,
        metadata: { manualNote: '保留字段' },
      },
    });
    quarantinePendingKeyDocId = pendingKeyDoc.id;
    await insertRawChunk({
      id: `chk_pk_${suffix}`,
      documentId: quarantinePendingKeyDocId,
      knowledgeBaseId: kbId,
      userId,
      version: 1,
      chunkIndex: 0,
      content: '占位键下的切片',
    });

    // 4d. 隔离场景：servingVersion 指向 0 切片版本
    const badServingKey = `docs/${userId}/badserv_${suffix}/v2/f.md`;
    unownedStorageKeys.push(badServingKey);
    const badServingDoc = await prisma.document.create({
      data: {
        knowledgeBaseId: kbId,
        userId,
        name: '服务版零切片.md',
        storageKey: badServingKey,
        status: 'ready',
        version: 2,
        servingVersion: 2,
        servingStorageKey: badServingKey,
        servingChunkCount: 1,
        chunkCount: 1,
        metadata: { editedBy: '赵六' },
      },
    });
    quarantineBadServingDocId = badServingDoc.id;
  });

  afterAll(async () => {
    if (userId) {
      await prisma.storageReclaimTask.deleteMany({ where: { userId } });
      await prisma.user.delete({ where: { id: userId } });
    }
    await prisma.$disconnect();
  });

  it('只读审计精确分类四类存量文档且零写库', async () => {
    const audit = await auditLegacyDocumentIntegrity({ userId, knowledgeBaseId: kbId });
    expect(audit.counts.total).toBe(7);
    expect(audit.counts.verified).toBe(1);
    expect(audit.counts.backfillable).toBe(1);
    expect(audit.counts.no_effective_version).toBe(1);
    expect(audit.counts.unprovable_quarantine).toBe(4);

    const byId = new Map(audit.items.map((item) => [item.documentId, item]));
    expect(byId.get(verifiedDocId)?.classification).toBe('verified');
    expect(byId.get(backfillableDocId)?.classification).toBe('backfillable');
    expect(byId.get(noEffectiveDocId)?.classification).toBe('no_effective_version');
    expect(byId.get(quarantineZeroChunkDocId)?.classification).toBe('unprovable_quarantine');
    expect(byId.get(quarantineMultiVerDocId)?.classification).toBe('unprovable_quarantine');
    expect(byId.get(quarantinePendingKeyDocId)?.classification).toBe('unprovable_quarantine');
    expect(byId.get(quarantineBadServingDocId)?.classification).toBe('unprovable_quarantine');

    // 确认审计零写库
    const bfAfterAudit = await prisma.document.findUniqueOrThrow({
      where: { id: backfillableDocId },
    });
    expect(bfAfterAudit.servingVersion).toBeNull();
    const badAfterAudit = await prisma.document.findUniqueOrThrow({
      where: { id: quarantineBadServingDocId },
    });
    expect(badAfterAudit.servingVersion).toBe(2);
  });

  it('dryRun 模式只返回计划统计且零写库', async () => {
    const plan = await backfillProvableLegacyDocuments({
      dryRun: true,
      userId,
      knowledgeBaseId: kbId,
    });
    expect(plan.dryRun).toBe(true);
    expect(plan.verifiedCount).toBe(1);
    expect(plan.backfilledCount).toBe(1);
    expect(plan.quarantinedCount).toBe(4);
    expect(plan.noEffectiveVersionCount).toBe(1);

    const bf = await prisma.document.findUniqueOrThrow({ where: { id: backfillableDocId } });
    expect(bf.servingVersion).toBeNull();
    const bad = await prisma.document.findUniqueOrThrow({ where: { id: quarantineBadServingDocId } });
    expect(bad.servingVersion).toBe(2);
  });

  it('正式回填仅补齐可证明文档、隔离异常文档并保留人工编辑与标签，且重复运行完全幂等', async () => {
    const first = await backfillProvableLegacyDocuments({
      dryRun: false,
      userId,
      knowledgeBaseId: kbId,
    });
    expect(first.dryRun).toBe(false);
    expect(first.backfilledCount).toBe(1);
    expect(first.quarantinedCount).toBe(4);

    // 核验可证明文档已补齐 serving* 与 DocumentVersion(ready)，保留 tags/metadata
    const bf = await prisma.document.findUniqueOrThrow({ where: { id: backfillableDocId } });
    expect(bf.servingVersion).toBe(2);
    expect(bf.servingStorageKey).toBe(bf.storageKey);
    expect(bf.servingChunkCount).toBe(2);
    expect(bf.tags).toEqual(['财务', '2026']);
    expect(bf.metadata).toEqual({ owner: '李四', customNote: '保留人工备注' });
    const bfVer = await prisma.documentVersion.findUniqueOrThrow({
      where: { documentId_version: { documentId: backfillableDocId, version: 2 } },
    });
    expect(bfVer.status).toBe('ready');
    expect(bfVer.chunkCount).toBe(2);

    // 核验异常文档已安全隔离，不丢 tags/metadata 与人工编辑
    for (const qId of [
      quarantineZeroChunkDocId,
      quarantineMultiVerDocId,
      quarantinePendingKeyDocId,
      quarantineBadServingDocId,
    ]) {
      const doc = await prisma.document.findUniqueOrThrow({ where: { id: qId } });
      expect(doc.servingVersion).toBeNull();
      expect(doc.servingStorageKey).toBeNull();
      expect(doc.servingChunkCount).toBe(0);
      const meta = doc.metadata as Record<string, unknown>;
      expect(meta.legacyIntegrityStatus).toBe('quarantined');
      expect(typeof meta.legacyRepairHint).toBe('string');
      expect(String(meta.legacyRepairHint).length).toBeGreaterThan(0);
    }

    const zeroDoc = await prisma.document.findUniqueOrThrow({
      where: { id: quarantineZeroChunkDocId },
    });
    expect(zeroDoc.tags).toEqual(['人工标签A']);
    expect((zeroDoc.metadata as Record<string, unknown>).manualEdit).toBe('王五编辑');

    const badDoc = await prisma.document.findUniqueOrThrow({
      where: { id: quarantineBadServingDocId },
    });
    expect((badDoc.metadata as Record<string, unknown>).editedBy).toBe('赵六');

    // 归属不明旧对象绝不被写入回收队列
    const safety = await verifyUnownedObjectsNotScheduledForReclaim(unownedStorageKeys);
    expect(safety.safe).toBe(true);
    expect(safety.scheduledKeys).toEqual([]);

    // 再次运行完全幂等
    const second = await backfillProvableLegacyDocuments({
      dryRun: false,
      userId,
      knowledgeBaseId: kbId,
    });
    expect(second.backfilledCount).toBe(0);
    expect(second.quarantinedCount).toBe(0);
    expect(second.verifiedCount).toBe(2);
    expect(second.noEffectiveVersionCount).toBe(1);
  });

  it('verifyUnownedObjectsNotScheduledForReclaim 能检测出误入回收队列的归属不明对象', async () => {
    const suspiciousKey = `docs/${userId}/suspicious_${suffix}/v1/s.md`;
    await prisma.storageReclaimTask.create({
      data: {
        userId,
        storageKey: suspiciousKey,
        reason: 'document_deleted',
        status: 'pending',
      },
    });
    const check = await verifyUnownedObjectsNotScheduledForReclaim([
      suspiciousKey,
      ...unownedStorageKeys,
    ]);
    expect(check.safe).toBe(false);
    expect(check.scheduledKeys).toEqual([suspiciousKey]);
  });
});
