/**
 * Web 同名并发重传对象按尝试隔离集成测试（真实隔离 PostgreSQL + 内存字节对象存储）
 *
 * 严格运行于隔离数据库 ai_aggregation_wt_kb，验证工单 01 与工单 03：
 * 1. 两次显式携带相同 documentId 与 expectedVersion 的并发重传只有一个被受理（202），另一个收到版本冲突（409）；
 *    未带 documentId 的同名首次上传一律先返回 409 同名确认且 DB/对象存储零写入；
 * 2. 冲突方无论先清理还是后清理、甚至 delete 抛错进入回收队列，胜出源对象字节均完整可读；
 * 3. 后台 drainStorageReclaimTasks 因活跃引用复核跳过已被版本/文档引用的键（skipped_referenced），
 *    而对真正未绑定的孤儿键正常回收（reclaimed）；
 * 4. v1 当前检索版本在 v2 发布前保持 servingVersion=1 与原 storageKey 不变。
 */

import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.hoisted(() => {
  process.env.DATABASE_URL = 'postgresql://weixiaoyu@localhost:5432/ai_aggregation_wt_kb';
});

const routeState = vi.hoisted(() => ({
  currentUser: { id: '', username: 'isolation_tester' },
  storage: null as unknown as {
    upload: (key: string, data: Buffer, contentType?: string) => Promise<string>;
    download: (key: string) => Promise<Buffer>;
    delete: (key: string) => Promise<void>;
  },
  failNextDelete: false,
}));

vi.mock('@/lib/auth/get-current-user', () => ({
  getCurrentUser: vi.fn(async () => routeState.currentUser),
}));

vi.mock('@repo/queue', () => ({
  ragIndexQueue: {
    add: vi.fn(async () => ({ id: 'job_mock' })),
  },
}));

vi.mock('@repo/storage', () => ({
  createStorageProvider: vi.fn(() => ({
    upload: routeState.storage?.upload,
    download: routeState.storage?.download,
    delete: routeState.storage?.delete,
    getUrl: vi.fn(async (key: string) => `http://storage.local/${key}`),
  })),
}));

import { prisma, drainStorageReclaimTasks } from '@repo/db';
import { buildFileStorageKey } from '@repo/shared';
import { POST } from './route';

describe('Web 同名并发重传对象隔离与安全回收（真实隔离 PostgreSQL）', () => {
  const objects = new Map<string, Buffer>();
  const originalDeleteKeys: string[] = [];
  let kbId = '';
  const routeContext = { params: Promise.resolve({ id: '' }) };

  beforeAll(async () => {
    routeState.storage = {
      upload: async (key, data) => {
        objects.set(key, Buffer.from(data));
        return `http://storage.local/${key}`;
      },
      download: async (key) => {
        const found = objects.get(key);
        if (!found) throw new Error(`对象不存在: ${key}`);
        return Buffer.from(found);
      },
      delete: async (key) => {
        if (routeState.failNextDelete) {
          routeState.failNextDelete = false;
          throw new Error('模拟对象存储删除失败');
        }
        originalDeleteKeys.push(key);
        objects.delete(key);
      },
    };

    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const user = await prisma.user.create({
      data: { username: `web_iso_${suffix}`, tokens: 10000 },
    });
    routeState.currentUser = { id: user.id, username: user.username };

    const kb = await prisma.knowledgeBase.create({
      data: { userId: user.id, name: '重传隔离测试库' },
    });
    kbId = kb.id;
    routeContext.params = Promise.resolve({ id: kbId });
  });

  afterAll(async () => {
    if (routeState.currentUser.id) {
      await prisma.storageReclaimTask.deleteMany({ where: { userId: routeState.currentUser.id } });
      await prisma.user.delete({ where: { id: routeState.currentUser.id } });
    }
    await prisma.$disconnect();
  });

  function makeUploadRequest(
    content: string,
    fileName: string,
    expectedVersion?: string,
    documentId?: string,
    requestId?: string
  ) {
    const formData = new FormData();
    formData.append('file', new File([content], fileName, { type: 'text/markdown' }));
    if (expectedVersion) {
      formData.append('expectedVersion', expectedVersion);
    }
    if (documentId) {
      formData.append('documentId', documentId);
    }
    if (requestId) {
      formData.append('requestId', requestId);
    }
    return new NextRequest(`http://localhost:3030/api/knowledge-bases/${kbId}/documents`, {
      method: 'POST',
      body: formData,
    });
  }

  async function seedReadyV1Document(name: string, v1Content: string) {
    const doc = await prisma.document.create({
      data: {
        knowledgeBaseId: kbId,
        userId: routeState.currentUser.id,
        name,
        storageKey: '',
        status: 'ready',
        version: 1,
        servingVersion: 1,
        servingChunkCount: 2,
        chunkCount: 2,
      },
    });
    const v1Key = buildFileStorageKey({
      userId: routeState.currentUser.id,
      documentId: doc.id,
      version: 1,
      safeFileName: name,
    });
    await prisma.document.update({
      where: { id: doc.id },
      data: { storageKey: v1Key, servingStorageKey: v1Key },
    });
    await prisma.documentVersion.create({
      data: {
        documentId: doc.id,
        knowledgeBaseId: kbId,
        userId: routeState.currentUser.id,
        version: 1,
        storageKey: v1Key,
        status: 'ready',
      },
    });
    objects.set(v1Key, Buffer.from(v1Content));
    return { doc, v1Key };
  }

  it('两次携带相同 documentId 与 expectedVersion 的同名并发重传：一次 202 一次普通版本冲突 409，胜出的 v2 字节一致，冲突方对象被清理，v1 源文件不受影响', async () => {
    const contentA = '# 并发重传 A：独立的 Alpha 版本内容';
    const contentB = '# 并发重传 B：独立的 Beta 版本内容';
    const { doc, v1Key } = await seedReadyV1Document('并发同名.md', '旧版 v1 正文');

    const [resA, resB] = await Promise.all([
      POST(makeUploadRequest(contentA, '并发同名.md', '1', doc.id), routeContext),
      POST(makeUploadRequest(contentB, '并发同名.md', '1', doc.id), routeContext),
    ]);
    const statuses = [resA.status, resB.status].sort();
    expect(statuses).toEqual([202, 409]);

    const winnerRes = resA.status === 202 ? resA : resB;
    const winnerBody = await winnerRes.json();
    const winnerDoc = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
    const winnerVersion = await prisma.documentVersion.findFirstOrThrow({
      where: { documentId: doc.id, version: 2 },
    });

    const winnerKey = winnerDoc.storageKey;
    expect(winnerKey).toBe(winnerVersion.storageKey);
    expect(winnerBody.data.document.storageKey).toBe(winnerKey);
    expect(winnerKey).not.toBe(v1Key);

    const winnerBytes = await routeState.storage.download(winnerKey);
    const winnerHash = createHash('sha256').update(winnerBytes).digest('hex');
    const expectedContent =
      winnerHash === createHash('sha256').update(contentA).digest('hex') ? contentA : contentB;
    expect(winnerBytes.toString('utf8')).toBe(expectedContent);

    // 版本冲突响应只带 currentVersion/servingVersion，绝不带同名确认结构 existingDocument，避免前端死循环
    const loserRes = resA.status === 409 ? resA : resB;
    const loserBody = await loserRes.json();
    expect(loserBody.details?.existingDocument).toBeUndefined();
    expect(loserBody.details).toMatchObject({ currentVersion: 2 });

    // 冲突方清理只删自己的键，主表与 DocumentVersion 引用的胜出键不在删除记录中
    expect(originalDeleteKeys).not.toContain(winnerKey);
    expect(originalDeleteKeys).not.toContain(v1Key);
    expect(objects.get(v1Key)?.toString('utf8')).toBe('旧版 v1 正文');

    // 在 v2 发布前，当前检索版本仍是 v1
    expect(winnerDoc.servingVersion).toBe(1);
    expect(winnerDoc.servingStorageKey).toBe(v1Key);
  });

  it('删除失败登记 StorageReclaimTask 后：后台回收不误删已被引用的胜出键（skipped_referenced），只回收无引用孤儿键（reclaimed）', async () => {
    const { doc, v1Key } = await seedReadyV1Document('回收兜底.md', '回收测试旧版正文');

    // 两次都携带 expectedVersion=1 并发重传：只有胜者的事务提交，失败方必然走清理分支。
    // 开启 failNextDelete 后，存储中只有失败方的清理 delete 会被执行并抛错。
    routeState.failNextDelete = true;
    const [resA, resB] = await Promise.all([
      POST(makeUploadRequest('# 兜底并发 A', '回收兜底.md', '1', doc.id), routeContext),
      POST(makeUploadRequest('# 兜底并发 B', '回收兜底.md', '1', doc.id), routeContext),
    ]);
    expect([resA.status, resB.status].sort()).toEqual([202, 409]);

    const reclaimTasks = await prisma.storageReclaimTask.findMany({
      where: { userId: routeState.currentUser.id, documentId: doc.id, reason: 'late_worker_orphan' },
    });
    expect(reclaimTasks).toHaveLength(1);
    const orphanTask = reclaimTasks[0];
    expect(orphanTask.status).toBe('pending');
    expect(orphanTask.documentVersion).toBe(2);
    // delete 失败导致孤儿对象仍留在对象存储中
    expect(objects.has(orphanTask.storageKey)).toBe(true);

    // 胜出键已绑定 DocumentVersion 与 Document；构造「孤儿键被误判登记回收但后续被活跃版本引用」的验证对象：
    // 直接把胜出键也登记一条 late_worker_orphan 回收任务，验证 drain 的活跃引用复核保护胜出键不被删
    const winnerDoc = await prisma.document.findUniqueOrThrow({ where: { id: doc.id } });
    const winnerKey = winnerDoc.storageKey;
    const protectTask = await prisma.storageReclaimTask.create({
      data: {
        userId: routeState.currentUser.id,
        knowledgeBaseId: kbId,
        documentId: doc.id,
        documentVersion: 2,
        storageKey: winnerKey,
        reason: 'late_worker_orphan',
      },
    });
    // 再追加一个从未被任何记录引用的纯孤儿键，验证它会被正常回收
    const neverReferencedOrphanKey = `docs/${routeState.currentUser.id}/${doc.id}/v9/neverbound/orphan.md`;
    objects.set(neverReferencedOrphanKey, Buffer.from('纯孤儿'));
    const extraTask = await prisma.storageReclaimTask.create({
      data: {
        userId: routeState.currentUser.id,
        knowledgeBaseId: kbId,
        documentId: doc.id,
        storageKey: neverReferencedOrphanKey,
        reason: 'late_worker_orphan',
      },
    });

    const drainRes1 = await drainStorageReclaimTasks({
      storage: { delete: routeState.storage.delete },
      taskIds: [protectTask.id, orphanTask.id, extraTask.id],
    });
    expect(drainRes1.skippedReferenced).toBe(1);
    expect(drainRes1.reclaimed).toBe(2);

    // 胜出键与 v1 源文件仍完整可读，纯孤儿键被回收
    const winnerBytes = await routeState.storage.download(winnerKey);
    expect([ '# 兜底并发 A', '# 兜底并发 B' ]).toContain(winnerBytes.toString('utf8'));
    expect((await routeState.storage.download(v1Key)).toString('utf8')).toBe('回收测试旧版正文');
    expect(objects.has(neverReferencedOrphanKey)).toBe(false);

    const protectRow = await prisma.storageReclaimTask.findUniqueOrThrow({
      where: { id: protectTask.id },
    });
    expect(protectRow.status).toBe('skipped_referenced');

    // 后台再次执行回收（按 userId 扫描全部 pending 任务）：不会误删任何已绑定或未删除版本的源对象
    await drainStorageReclaimTasks({
      storage: { delete: routeState.storage.delete },
      userId: routeState.currentUser.id,
    });
    expect((await routeState.storage.download(winnerKey)).length).toBe(winnerBytes.length);
    expect((await routeState.storage.download(v1Key)).toString('utf8')).toBe('回收测试旧版正文');
  });

  it('同名首次上传未带 documentId 返回 409 附 existingDocument 且 DB/Storage 零写入；确认带 documentId+expectedVersion 后 202，requestId 幂等优先', async () => {
    const { doc, v1Key } = await seedReadyV1Document('网页确认.md', '第一版正文');
    const objectsSizeBefore = objects.size;
    const docCountBefore = await prisma.document.count({
      where: { knowledgeBaseId: kbId, userId: routeState.currentUser.id },
    });
    const versionCountBefore = await prisma.documentVersion.count({
      where: { documentId: doc.id },
    });

    // 1. 首次同名上传（只带 file 与 requestId）→ 409 同名确认
    const firstRes = await POST(
      makeUploadRequest('第二版正文', '网页确认.md', undefined, undefined, 'req-confirm-it-1'),
      routeContext
    );
    expect(firstRes.status).toBe(409);
    const firstBody = await firstRes.json();
    expect(firstBody.details?.existingDocument).toEqual({
      id: doc.id,
      name: '网页确认.md',
      currentVersion: 1,
      servingVersion: 1,
    });

    // 对象存储与 Document / DocumentVersion 行数均无任何新增
    expect(objects.size).toBe(objectsSizeBefore);
    expect(objects.get(v1Key)?.toString('utf8')).toBe('第一版正文');
    expect(
      await prisma.document.count({
        where: { knowledgeBaseId: kbId, userId: routeState.currentUser.id },
      })
    ).toBe(docCountBefore);
    expect(await prisma.documentVersion.count({ where: { documentId: doc.id } })).toBe(
      versionCountBefore
    );

    // 2. 确认后带 documentId + expectedVersion=1 + 复用同一 requestId 重传 → 202 version=2
    const confirmRes = await POST(
      makeUploadRequest('第二版正文', '网页确认.md', '1', doc.id, 'req-confirm-it-1'),
      routeContext
    );
    expect(confirmRes.status).toBe(202);
    const confirmBody = await confirmRes.json();
    expect(confirmBody.data.document.version).toBe(2);
    expect(await prisma.documentVersion.count({ where: { documentId: doc.id } })).toBe(
      versionCountBefore + 1
    );

    // 3. 同一 requestId + 相同内容重复提交：幂等优先，直接返回 202 已有 v2，不再弹同名确认 409，也不产生 v3
    const retryRes = await POST(
      makeUploadRequest('第二版正文', '网页确认.md', undefined, undefined, 'req-confirm-it-1'),
      routeContext
    );
    expect(retryRes.status).toBe(202);
    const retryBody = await retryRes.json();
    expect(retryBody.data.document.id).toBe(doc.id);
    expect(retryBody.data.document.version).toBe(2);
    expect(await prisma.documentVersion.count({ where: { documentId: doc.id } })).toBe(
      versionCountBefore + 1
    );

    // 4. 带 documentId 但缺 expectedVersion → 400；带不存在 documentId → 404
    const missingVersionRes = await POST(
      makeUploadRequest('第三版', '网页确认.md', undefined, doc.id),
      routeContext
    );
    expect(missingVersionRes.status).toBe(400);
    expect((await missingVersionRes.json()).details?.existingDocument).toBeUndefined();

    const missingDocRes = await POST(
      makeUploadRequest('第三版', '网页确认.md', '1', 'doc_does_not_exist_404'),
      routeContext
    );
    expect(missingDocRes.status).toBe(404);
  });
});
