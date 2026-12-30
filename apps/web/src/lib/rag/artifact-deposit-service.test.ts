import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma, claimDispatchExecution, revokeDepositIntent } from '@repo/db';
import {
  RAG_CAPACITY_LIMITS,
  buildChunkInheritedMetadata,
  estimateTokenCount,
} from '@repo/shared';
import type { StorageProvider } from '@repo/storage';
import { segmentForIndex } from '@repo/text';

// 仅替身对象存储（不替身数据库），并发、事务、幂等、容量与发布门控均走隔离真实 PostgreSQL
const storageMocks = vi.hoisted(() => ({
  uploaded: new Map<string, Buffer>(),
  deleted: [] as string[],
  upload: vi.fn(async (key: string, data: Buffer) => {
    storageMocks.uploaded.set(key, data);
    return key;
  }),
  delete: vi.fn(async (key: string) => {
    storageMocks.deleted.push(key);
    storageMocks.uploaded.delete(key);
  }),
}));

vi.mock('@repo/storage', () => ({
  createStorageProvider: (): StorageProvider => ({
    upload: storageMocks.upload,
    download: vi.fn(async (key: string) => {
      const buf = storageMocks.uploaded.get(key);
      if (!buf) throw new Error(`对象不存在: ${key}`);
      return buf;
    }),
    delete: storageMocks.delete,
    getUrl: vi.fn(async (key: string) => key),
  }),
}));

import {
  ArtifactCapacityExceededError,
  ArtifactDepositAlreadyExistsError,
  ArtifactDepositCompletenessRequiredError,
  ArtifactDepositConflictError,
  ArtifactTargetNotFoundError,
  ArtifactTargetUnavailableError,
  depositArtifactToKnowledgeBase,
  splitArtifactMarkdown,
} from './artifact-deposit-service';

function makeVector(seed = 0.1): number[] {
  return new Array(1024).fill(seed);
}

describe('depositArtifactToKnowledgeBase 真实 PostgreSQL 集成测试 (工单 13 / C1 / TC04)', () => {
  const testPrefix = `art_it_${randomUUID().slice(0, 8)}`;
  let userId = '';
  let otherUserId = '';
  let kbId = '';
  let archivedKbId = '';
  let capacityKbId = '';

  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL ?? '';
    if (!/ai_aggregation_wt_(kb|chat)\b/.test(dbUrl)) {
      throw new Error(
        `拒绝运行：artifact-deposit-service.test.ts 必须连接隔离库 ai_aggregation_wt_kb 或 ai_aggregation_wt_chat，当前 DATABASE_URL=${dbUrl}`
      );
    }

    const user = await prisma.user.create({
      data: {
        username: `${testPrefix}_owner`,
        name: '产物集成测试用户',
      },
    });
    userId = user.id;

    const other = await prisma.user.create({
      data: {
        username: `${testPrefix}_other`,
        name: '其他用户',
      },
    });
    otherUserId = other.id;

    const kb = await prisma.knowledgeBase.create({
      data: {
        userId,
        name: `${testPrefix}_active_kb`,
        status: 'active',
      },
    });
    kbId = kb.id;

    const archivedKb = await prisma.knowledgeBase.create({
      data: {
        userId,
        name: `${testPrefix}_archived_kb`,
        status: 'archived',
      },
    });
    archivedKbId = archivedKb.id;

    const capKb = await prisma.knowledgeBase.create({
      data: {
        userId,
        name: `${testPrefix}_capacity_kb`,
        status: 'active',
      },
    });
    capacityKbId = capKb.id;
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    storageMocks.uploaded.clear();
    storageMocks.deleted.length = 0;

    // 每个用例前清理业务数据，保持用例独立可重跑
    await prisma.knowledgeDepositIntent.deleteMany({
      where: { userId: { in: [userId, otherUserId] } },
    });
    await prisma.documentChunk.deleteMany({ where: { userId: { in: [userId, otherUserId] } } });
    await prisma.documentDispatchIntent.deleteMany({
      where: { userId: { in: [userId, otherUserId] } },
    });
    await prisma.documentVersion.deleteMany({ where: { userId: { in: [userId, otherUserId] } } });
    await prisma.document.deleteMany({ where: { userId: { in: [userId, otherUserId] } } });
  });

  afterAll(async () => {
    if (userId || otherUserId) {
      await prisma.knowledgeDepositIntent.deleteMany({
        where: { userId: { in: [userId, otherUserId].filter(Boolean) } },
      });
      await prisma.user.deleteMany({
        where: { id: { in: [userId, otherUserId].filter(Boolean) } },
      });
    }
    await prisma.$disconnect();
  });

  const makeBaseInput = (overrides: Record<string, unknown> = {}) => ({
    artifactId: `art_${randomUUID().slice(0, 8)}`,
    title: '竞品分析报告',
    content: '# 核心结论\n报销政策与差旅标准规定细则。',
    type: 'markdown' as const,
    tags: ['竞品', '调研'],
    sourceSessionId: 'sess_1',
    ...overrides,
  });

  it('TC07: 首次同步入库原子发布 v1，切片继承 B/C 层字段、tokenCount 与 contentSegmented 正确', async () => {
    const input = makeBaseInput();
    const vector = makeVector(0.321);
    const embedTextsFn = vi.fn(async (values: string[]) => values.map(() => vector));

    const result = await depositArtifactToKnowledgeBase({
      userId,
      knowledgeBaseId: kbId,
      input,
      embedTextsFn,
    });

    expect(result.deliveryStage).toBe('ready');
    expect(result.searchable).toBe(true);
    expect(result.deduplicated).toBe(false);
    expect(result.inProgress).toBe(false);
    expect(result.servingVersion).toBe(1);
    expect(result.document!.status).toBe('ready');
    expect(result.document!.version).toBe(1);
    expect(result.document!.servingVersion).toBe(1);
    expect(result.document!.servingStorageKey).toBe(result.document!.storageKey);
    expect(result.document!.servingChunkCount).toBe(result.chunkCount);
    expect(result.document!.storageKey).toMatch(
      new RegExp(`^docs/${userId}/artifact-.+/v1/content\\.md$`)
    );

    const versionRow = await prisma.documentVersion.findUnique({
      where: {
        documentId_version: {
          documentId: result.document!.id,
          version: 1,
        },
      },
    });
    expect(versionRow?.status).toBe('ready');
    expect(versionRow?.chunkCount).toBe(result.chunkCount);

    const intentRow = await prisma.documentDispatchIntent.findUnique({
      where: {
        documentId_documentVersion: {
          documentId: result.document!.id,
          documentVersion: 1,
        },
      },
    });
    expect(intentRow?.channel).toBe('web_artifact');
    expect(intentRow?.deliveryStage).toBe('ready');

    const storedChunks = await prisma.documentChunk.findMany({
      where: { documentId: result.document!.id, documentVersion: 1 },
      orderBy: { chunkIndex: 'asc' },
    });
    expect(storedChunks).toHaveLength(result.chunkCount);

    for (const chunk of storedChunks) {
      const meta = chunk.metadata as Record<string, unknown>;
      expect(meta.sourceType).toBe('chat_artifact');
      expect(meta.fileName).toBe('竞品分析报告');
      expect(meta.parsedContentKey).toBe(result.document!.storageKey);
      expect(meta).not.toHaveProperty('chunkIndex');
      expect(meta.sourceSessionId).toBe('sess_1');
      expect(meta.sourceArtifactId).toBe(input.artifactId);
      expect(meta.artifactType).toBe('markdown');
      expect(meta).toHaveProperty('depositedAt');
      expect(chunk.tokenCount).toBe(estimateTokenCount(chunk.content));
      expect(chunk.contentSegmented).toBe(segmentForIndex(chunk.content));
    }

    const composed = buildChunkInheritedMetadata({
      sourceType: 'chat_artifact',
      name: input.title,
      storageKey: result.document!.storageKey,
      tags: input.tags,
      metadata: result.document!.metadata as Record<string, unknown>,
    });
    expect(composed.sourceType).toBe('chat_artifact');
  });

  it('TC04: 70 切片产物一次批量向量化；分词或向量化失败均不置 ready 且不写入切片', async () => {
    const manySections = Array.from(
      { length: 70 },
      (_, index) => `## 小节${index}\n内容${index}`
    ).join('\n\n');
    expect(splitArtifactMarkdown(manySections)).toHaveLength(70);

    const embedTextsFn = vi.fn(async (values: string[]) => values.map(() => makeVector(0.1)));
    const okRes = await depositArtifactToKnowledgeBase({
      userId,
      knowledgeBaseId: kbId,
      input: makeBaseInput({ title: '多章节产物', content: manySections }),
      embedTextsFn,
    });
    expect(embedTextsFn).toHaveBeenCalledTimes(1);
    expect(embedTextsFn.mock.calls[0]?.[0]).toHaveLength(70);
    expect(okRes.chunkCount).toBe(70);

    const segFailInput = makeBaseInput({ title: '分词失败产物' });
    await expect(
      depositArtifactToKnowledgeBase({
        userId,
        knowledgeBaseId: kbId,
        input: segFailInput,
        embedTextsFn: async (values) => values.map(() => makeVector(0.1)),
        segmentFn: () => {
          throw new Error('segmentation unavailable');
        },
      })
    ).rejects.toThrow('segmentation unavailable');

    const segFailDoc = await prisma.document.findFirst({
      where: { knowledgeBaseId: kbId, name: '分词失败产物' },
    });
    expect(segFailDoc?.servingVersion).toBeNull();
    expect(segFailDoc?.status).not.toBe('ready');
    expect(
      await prisma.documentChunk.count({ where: { documentId: segFailDoc!.id } })
    ).toBe(0);
    // 未发布尝试上传的临时对象被回收
    expect(storageMocks.deleted.length).toBeGreaterThanOrEqual(1);
  });

  it('工单 13-1: 同一产物版本重复保存幂等返回已有文档；内容改变抛冲突不覆盖首次保存结果', async () => {
    const input = makeBaseInput({ artifactId: 'art_same_v1', artifactVersion: 1 });
    const embedTextsFn = vi.fn(async (values: string[]) => values.map(() => makeVector(0.2)));

    const first = await depositArtifactToKnowledgeBase({
      userId,
      knowledgeBaseId: kbId,
      input,
      embedTextsFn,
    });
    expect(embedTextsFn).toHaveBeenCalledTimes(1);

    const retry = await depositArtifactToKnowledgeBase({
      userId,
      knowledgeBaseId: kbId,
      input,
      embedTextsFn,
    });
    expect(retry.deduplicated).toBe(true);
    expect(retry.deliveryStage).toBe('ready');
    expect(retry.searchable).toBe(true);
    expect(retry.servingVersion).toBe(1);
    expect(retry.document!.id).toBe(first.document!.id);
    expect(embedTextsFn).toHaveBeenCalledTimes(1);

    expect(
      await prisma.document.count({
        where: { knowledgeBaseId: kbId, deletedAt: null },
      })
    ).toBe(1);

    // 同一产物版本内容变更必须拒绝，绝不覆盖首次保存内容
    await expect(
      depositArtifactToKnowledgeBase({
        userId,
        knowledgeBaseId: kbId,
        input: { ...input, content: '# 被篡改的新内容\n不应覆盖首次保存结果。' },
        embedTextsFn,
      })
    ).rejects.toBeInstanceOf(ArtifactDepositConflictError);

    const persisted = await prisma.document.findUnique({ where: { id: first.document!.id } });
    expect(persisted?.contentHash).toBe(first.document!.contentHash);
    expect(persisted?.servingVersion).toBe(1);
  });

  it('工单 13-2: 同步处理中断后可复用原文档继续发布；处理中租约未过期返回 processing 非就绪态', async () => {
    const input = makeBaseInput({
      artifactId: 'art_interrupt',
      artifactVersion: 1,
      requestId: 'req_interrupt_001',
    });

    // 首次向量化遇到临时故障中断
    await expect(
      depositArtifactToKnowledgeBase({
        userId,
        knowledgeBaseId: kbId,
        input,
        embedTextsFn: async () => {
          throw new Error('upstream timeout 503');
        },
      })
    ).rejects.toThrow('upstream timeout 503');

    const interruptedDoc = await prisma.document.findFirst({
      where: { knowledgeBaseId: kbId, name: input.title },
    });
    expect(interruptedDoc).not.toBeNull();
    expect(interruptedDoc?.servingVersion).toBeNull();
    expect(interruptedDoc?.status).not.toBe('ready');
    expect(storageMocks.deleted.length).toBeGreaterThanOrEqual(1);

    const interruptedIntent = await prisma.documentDispatchIntent.findUnique({
      where: {
        documentId_documentVersion: {
          documentId: interruptedDoc!.id,
          documentVersion: 1,
        },
      },
    });
    expect(interruptedIntent?.deliveryStage).toBe('queued');
    expect(interruptedIntent?.isFatal).toBe(false);

    // 模拟另一执行者正在处理且租约未过期 -> 返回 inProgress 非就绪态
    await prisma.documentDispatchIntent.update({
      where: { id: interruptedIntent!.id },
      data: {
        deliveryStage: 'processing',
        leaseToken: 'lease_active_other',
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
    });

    const busyRes = await depositArtifactToKnowledgeBase({
      userId,
      knowledgeBaseId: kbId,
      input,
      embedTextsFn: vi.fn(async () => {
        throw new Error('不应在他人持有效租约时重复向量化');
      }),
    });
    expect(busyRes.inProgress).toBe(true);
    expect(busyRes.searchable).toBe(false);
    expect(busyRes.deliveryStage).toBe('processing');
    expect(busyRes.document!.id).toBe(interruptedDoc!.id);

    // 模拟可重试 failed 状态（非致命且未耗尽）-> 重试复用原 documentId 与 v1 并成功发布
    await prisma.documentDispatchIntent.update({
      where: { id: interruptedIntent!.id },
      data: {
        deliveryStage: 'failed',
        isFatal: false,
        attemptCount: 1,
        maxAttempts: 3,
        leaseToken: null,
        leaseExpiresAt: null,
      },
    });

    const resumed = await depositArtifactToKnowledgeBase({
      userId,
      knowledgeBaseId: kbId,
      input,
      embedTextsFn: async (values) => values.map(() => makeVector(0.4)),
    });
    expect(resumed.document!.id).toBe(interruptedDoc!.id);
    expect(resumed.deliveryStage).toBe('ready');
    expect(resumed.searchable).toBe(true);
    expect(resumed.servingVersion).toBe(1);
    expect(resumed.inProgress).toBe(false);
  });

  it('工单 13-3: 租约过期可接管发布；失租发布拒绝并清理未发布孤儿对象', async () => {
    const expiredInput = makeBaseInput({ artifactId: 'art_expired_lease', artifactVersion: 1 });
    await expect(
      depositArtifactToKnowledgeBase({
        userId,
        knowledgeBaseId: kbId,
        input: expiredInput,
        embedTextsFn: async () => {
          throw new Error('network reset');
        },
      })
    ).rejects.toThrow('network reset');

    const doc = await prisma.document.findFirstOrThrow({
      where: { knowledgeBaseId: kbId, name: expiredInput.title },
    });
    await prisma.documentDispatchIntent.update({
      where: {
        documentId_documentVersion: {
          documentId: doc.id,
          documentVersion: 1,
        },
      },
      data: {
        deliveryStage: 'processing',
        leaseToken: 'lease_stale',
        leaseExpiresAt: new Date(Date.now() - 10_000),
      },
    });

    const takenOver = await depositArtifactToKnowledgeBase({
      userId,
      knowledgeBaseId: kbId,
      input: expiredInput,
      embedTextsFn: async (values) => values.map(() => makeVector(0.5)),
    });
    expect(takenOver.document!.id).toBe(doc.id);
    expect(takenOver.deliveryStage).toBe('ready');
    expect(takenOver.searchable).toBe(true);

    // 模拟发布前被其他执行者抢走租约 -> 抛 ArtifactDepositConflictError 并清理孤儿对象
    const raceInput = makeBaseInput({ artifactId: 'art_lease_lost', artifactVersion: 1 });
    await expect(
      depositArtifactToKnowledgeBase({
        userId,
        knowledgeBaseId: kbId,
        input: raceInput,
        embedTextsFn: async (values) => {
          const raceDoc = await prisma.document.findFirstOrThrow({
            where: { knowledgeBaseId: kbId, sourceType: 'chat_artifact', id: { not: doc.id } },
          });
          await prisma.documentDispatchIntent.update({
            where: {
              documentId_documentVersion: {
                documentId: raceDoc.id,
                documentVersion: 1,
              },
            },
            data: {
              leaseToken: 'lease_hijacked',
              leaseExpiresAt: new Date(Date.now() + 60_000),
            },
          });
          return values.map(() => makeVector(0.6));
        },
      })
    ).rejects.toBeInstanceOf(ArtifactDepositConflictError);

    expect(storageMocks.deleted.length).toBeGreaterThanOrEqual(1);
    const raceDoc = await prisma.document.findFirst({
      where: { knowledgeBaseId: kbId, id: { not: doc.id } },
    });
    expect(raceDoc?.servingVersion).toBeNull();
  });

  it('工单 13-4: 并发争写同一操作身份仅产生 1 份文档且无未就绪误报', async () => {
    const input = makeBaseInput({
      artifactId: 'art_concurrent',
      artifactVersion: 1,
      requestId: 'req_concurrent_001',
    });

    const slowEmbed = async (values: string[]) => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return values.map(() => makeVector(0.7));
    };

    const [resA, resB] = await Promise.all([
      depositArtifactToKnowledgeBase({
        userId,
        knowledgeBaseId: kbId,
        input,
        embedTextsFn: slowEmbed,
      }),
      depositArtifactToKnowledgeBase({
        userId,
        knowledgeBaseId: kbId,
        input,
        embedTextsFn: slowEmbed,
      }),
    ]);

    expect(resA.document!.id).toBe(resB.document!.id);
    expect(
      await prisma.document.count({ where: { knowledgeBaseId: kbId, deletedAt: null } })
    ).toBe(1);

    const stages = [resA, resB].map((r) => ({
      stage: r.deliveryStage,
      searchable: r.searchable,
      inProgress: r.inProgress,
    }));
    // 至少一方真正发布 ready；另一方若并发撞到执行中必须为 processing + searchable:false，否则为 deduplicated ready
    expect(stages.some((s) => s.stage === 'ready' && s.searchable)).toBe(true);
    for (const s of stages) {
      if (s.inProgress) {
        expect(s.searchable).toBe(false);
        expect(s.stage).toBe('processing');
      }
    }
  });

  it('工单 13-5: 目标失效（越权/归档/已删文档）与容量边界（未发布不挤占有效配额）', async () => {
    await expect(
      depositArtifactToKnowledgeBase({
        userId: otherUserId,
        knowledgeBaseId: kbId,
        input: makeBaseInput(),
        embedTextsFn: async (values) => values.map(() => makeVector(0.1)),
      })
    ).rejects.toBeInstanceOf(ArtifactTargetNotFoundError);

    await expect(
      depositArtifactToKnowledgeBase({
        userId,
        knowledgeBaseId: archivedKbId,
        input: makeBaseInput(),
        embedTextsFn: async (values) => values.map(() => makeVector(0.1)),
      })
    ).rejects.toBeInstanceOf(ArtifactTargetUnavailableError);

    // 已保存文档软删除后重试同一操作身份 -> 409 目标不可用
    const delInput = makeBaseInput({ artifactId: 'art_deleted_doc', artifactVersion: 1 });
    const created = await depositArtifactToKnowledgeBase({
      userId,
      knowledgeBaseId: kbId,
      input: delInput,
      embedTextsFn: async (values) => values.map(() => makeVector(0.1)),
    });
    await prisma.document.update({
      where: { id: created.document!.id },
      data: { deletedAt: new Date() },
    });
    await expect(
      depositArtifactToKnowledgeBase({
        userId,
        knowledgeBaseId: kbId,
        input: delInput,
        embedTextsFn: async (values) => values.map(() => makeVector(0.1)),
      })
    ).rejects.toBeInstanceOf(ArtifactTargetUnavailableError);

    // 容量验证：49 篇有效文档 + 5 篇未发布失败尝试 -> 未发布不挤占有效配额，允许保存第 50 篇有效文档
    await prisma.document.createMany({
      data: [
        ...Array.from({ length: RAG_CAPACITY_LIMITS.maxDocumentsPerKnowledgeBase - 1 }, (_, i) => ({
          knowledgeBaseId: capacityKbId,
          userId,
          name: `有效文档_${i}`,
          storageKey: `docs/${userId}/valid_${i}/v1/content.md`,
          status: 'ready',
          version: 1,
          servingVersion: 1,
          servingStorageKey: `docs/${userId}/valid_${i}/v1/content.md`,
          servingChunkCount: 1,
          chunkCount: 1,
        })),
        ...Array.from({ length: 5 }, (_, i) => ({
          knowledgeBaseId: capacityKbId,
          userId,
          name: `失败尝试_${i}`,
          storageKey: `docs/${userId}/failed_${i}/v1/content.md`,
          status: 'failed',
          version: 1,
          servingVersion: null,
          servingStorageKey: null,
          servingChunkCount: 0,
          chunkCount: 0,
        })),
      ],
    });

    const fiftieth = await depositArtifactToKnowledgeBase({
      userId,
      knowledgeBaseId: capacityKbId,
      input: makeBaseInput({ artifactId: 'art_50th', title: '第50篇有效产物' }),
      embedTextsFn: async (values) => values.map(() => makeVector(0.1)),
    });
    expect(fiftieth.searchable).toBe(true);
    expect(fiftieth.servingVersion).toBe(1);

    // 第 51 篇有效文档必须触发容量上限
    await expect(
      depositArtifactToKnowledgeBase({
        userId,
        knowledgeBaseId: capacityKbId,
        input: makeBaseInput({ artifactId: 'art_51st', title: '第51篇超限产物' }),
        embedTextsFn: async (values) => values.map(() => makeVector(0.1)),
      })
    ).rejects.toBeInstanceOf(ArtifactCapacityExceededError);

    // 验证 claimDispatchExecution 真实函数可用（保障直接依赖导入闭合）
    const claimCheck = await claimDispatchExecution({
      documentId: fiftieth.document!.id,
      documentVersion: 1,
    });
    expect(claimCheck.status).toBe('already_ready');
  });

  it('工单 23: 确认入库意图记录 pending_verification、中断完整性校验、同来源提示与 save_as_new 及已撤销不复活', async () => {
    const embedTextsFn = vi.fn(async (values: string[]) => values.map(() => makeVector(0.25)));

    // 中断状态缺完整性确认必须拒绝且零向量化
    await expect(
      depositArtifactToKnowledgeBase({
        userId,
        knowledgeBaseId: kbId,
        input: makeBaseInput({
          artifactId: 'art_kdi_stopped',
          operationKey: 'op_art_stopped_1',
          sourceDeliveryState: 'stopped',
          completenessConfirmed: false,
        }),
        embedTextsFn,
      })
    ).rejects.toBeInstanceOf(ArtifactDepositCompletenessRequiredError);
    expect(embedTextsFn).not.toHaveBeenCalled();

    // 首次保存携带 operationKey 与完整性确认 -> 生成 saved + pending_verification 意图
    const first = await depositArtifactToKnowledgeBase({
      userId,
      knowledgeBaseId: kbId,
      input: makeBaseInput({
        artifactId: 'art_kdi_v1',
        artifactVersion: 1,
        operationKey: 'op_art_save_1',
        sourceMessageId: 'msg_art_1',
        sourceDeliveryState: 'stopped',
        completenessConfirmed: true,
      }),
      embedTextsFn,
    });
    expect(first.deliveryStage).toBe('ready');
    expect(first.depositIntent.status).toBe('saved');
    expect(first.depositIntent.verificationStatus).toBe('pending_verification');
    expect(first.depositIntent.verificationLabel).toBe('已保存，等待验证');
    expect(first.depositIntent.initialVersion).toBe(1);
    expect(first.depositIntent.initialEditRevision).toBe(1);
    expect(first.depositIntent.targetDocumentId).toBe(first.document!.id);

    // 新操作键保存同来源且未选 save_as_new -> 抛 ArtifactDepositAlreadyExistsError 并携带已有条目
    await expect(
      depositArtifactToKnowledgeBase({
        userId,
        knowledgeBaseId: kbId,
        input: makeBaseInput({
          artifactId: 'art_kdi_v1',
          artifactVersion: 1,
          operationKey: 'op_art_save_2',
          sourceMessageId: 'msg_art_1',
          saveMode: 'default',
          sourceDeliveryState: 'stopped',
          completenessConfirmed: true,
        }),
        embedTextsFn,
      })
    ).rejects.toBeInstanceOf(ArtifactDepositAlreadyExistsError);

    // 明确 save_as_new -> 创建独立副本
    const copy = await depositArtifactToKnowledgeBase({
      userId,
      knowledgeBaseId: kbId,
      input: makeBaseInput({
        artifactId: 'art_kdi_v1',
        artifactVersion: 1,
        operationKey: 'op_art_save_3',
        sourceMessageId: 'msg_art_1',
        saveMode: 'save_as_new',
        sourceDeliveryState: 'stopped',
        completenessConfirmed: true,
      }),
      embedTextsFn,
    });
    expect(copy.document!.id).not.toBe(first.document!.id);
    expect(copy.depositIntent.verificationStatus).toBe('pending_verification');

    // 撤销首次记录并软删文档后重放 -> 返回 revoked 且绝不复活
    await revokeDepositIntent({ intentId: first.depositIntent.id, userId });
    await prisma.document.update({
      where: { id: first.document!.id },
      data: { deletedAt: new Date() },
    });
    const replayedRevoked = await depositArtifactToKnowledgeBase({
      userId,
      knowledgeBaseId: kbId,
      input: makeBaseInput({
        artifactId: 'art_kdi_v1',
        artifactVersion: 1,
        operationKey: 'op_art_save_1',
        sourceMessageId: 'msg_art_1',
        sourceDeliveryState: 'stopped',
        completenessConfirmed: true,
      }),
      embedTextsFn,
    });
    expect(replayedRevoked.revoked).toBe(true);
    expect(replayedRevoked.searchable).toBe(false);
    expect(replayedRevoked.depositIntent.status).toBe('revoked');
    expect(replayedRevoked.depositIntent.revoked).toBe(true);
    expect(replayedRevoked.depositIntent.verificationLabel).toBe('该入库记录已撤销');

    // 验证 verified / verification_failed 状态标签映射与空 sourceSessionId 归一化
    const verifiedArt = await depositArtifactToKnowledgeBase({
      userId,
      knowledgeBaseId: kbId,
      input: makeBaseInput({
        artifactId: 'art_label_check',
        artifactVersion: 1,
        operationKey: 'op_art_label_1',
        sourceSessionId: undefined,
        sourceMessageId: undefined,
      }),
      embedTextsFn,
    });
    expect((verifiedArt.document!.metadata as Record<string, unknown>).sourceSessionId).toBeNull();
    expect((verifiedArt.document!.metadata as Record<string, unknown>).sourceMessageId).toBeNull();

    await prisma.knowledgeDepositIntent.update({
      where: { id: verifiedArt.depositIntent.id },
      data: { verificationStatus: 'verified' },
    });
    const replayVerified = await depositArtifactToKnowledgeBase({
      userId,
      knowledgeBaseId: kbId,
      input: makeBaseInput({
        artifactId: 'art_label_check',
        artifactVersion: 1,
        operationKey: 'op_art_label_1',
      }),
      embedTextsFn,
    });
    expect(replayVerified.depositIntent.verificationLabel).toBe('已可检索');

    await prisma.knowledgeDepositIntent.update({
      where: { id: verifiedArt.depositIntent.id },
      data: { verificationStatus: 'verification_failed' },
    });
    const replayFailed = await depositArtifactToKnowledgeBase({
      userId,
      knowledgeBaseId: kbId,
      input: makeBaseInput({
        artifactId: 'art_label_check',
        artifactVersion: 1,
        operationKey: 'op_art_label_1',
      }),
      embedTextsFn,
    });
    expect(replayFailed.depositIntent.verificationLabel).toBe('核验失败');

    // 真实数据库预置同 requestId 的派发意图（无知识库入库意图）以触发事务内真实 P2002 唯一键冲突并验证胜者回查
    const collisionKey = 'op_art_real_p2002';
    const collisionInput = makeBaseInput({
      artifactId: 'art_real_p2002',
      artifactVersion: 1,
      operationKey: collisionKey,
    });
    const seedDoc = await depositArtifactToKnowledgeBase({
      userId,
      knowledgeBaseId: kbId,
      input: collisionInput,
      embedTextsFn,
    });
    await prisma.knowledgeDepositIntent.deleteMany({
      where: { userId, knowledgeBaseId: kbId, operationKey: collisionKey },
    });
    const replayWinner = await depositArtifactToKnowledgeBase({
      userId,
      knowledgeBaseId: kbId,
      input: collisionInput,
      embedTextsFn,
    });
    expect(replayWinner.deduplicated).toBe(true);
    expect(replayWinner.document!.id).toBe(seedDoc.document!.id);
  });

  it('校验 provenance 来源知识库存在性、所有权与活跃状态', async () => {
    const embedTextsFn = async (values: string[]) => values.map(() => makeVector(0.3));
    const otherKb = await prisma.knowledgeBase.create({
      data: {
        userId: otherUserId,
        name: `${testPrefix}_other_user_src_kb`,
        status: 'active',
      },
    });

    try {
      // 不存在的来源知识库 -> ArtifactTargetNotFoundError
      await expect(
        depositArtifactToKnowledgeBase({
          userId,
          knowledgeBaseId: kbId,
          input: makeBaseInput({
            artifactId: 'art_prov_missing_kb',
            provenance: { sourceKnowledgeBaseId: `kb_missing_${randomUUID().slice(0, 8)}` },
          }),
          embedTextsFn,
        })
      ).rejects.toBeInstanceOf(ArtifactTargetNotFoundError);

      // 他人拥有的来源知识库 -> ArtifactTargetNotFoundError
      await expect(
        depositArtifactToKnowledgeBase({
          userId,
          knowledgeBaseId: kbId,
          input: makeBaseInput({
            artifactId: 'art_prov_other_kb',
            provenance: { sourceKnowledgeBaseId: otherKb.id },
          }),
          embedTextsFn,
        })
      ).rejects.toBeInstanceOf(ArtifactTargetNotFoundError);

      // 本人已归档的来源知识库 -> ArtifactTargetUnavailableError
      await expect(
        depositArtifactToKnowledgeBase({
          userId,
          knowledgeBaseId: kbId,
          input: makeBaseInput({
            artifactId: 'art_prov_archived_kb',
            provenance: { sourceKnowledgeBaseId: archivedKbId },
          }),
          embedTextsFn,
        })
      ).rejects.toBeInstanceOf(ArtifactTargetUnavailableError);

      // 本人活跃来源知识库 -> 正常入库
      const ok = await depositArtifactToKnowledgeBase({
        userId,
        knowledgeBaseId: kbId,
        input: makeBaseInput({
          artifactId: 'art_prov_active_kb',
          provenance: { sourceKnowledgeBaseId: kbId },
        }),
        embedTextsFn,
      });
      expect(ok.deliveryStage).toBe('ready');
    } finally {
      await prisma.knowledgeBase.delete({ where: { id: otherKb.id } }).catch(() => undefined);
    }
  });
});
