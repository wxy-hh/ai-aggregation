/**
 * 单个知识库详情、更新与删除路由（工单 04 / 知识检索 RAG）
 *
 * 接口契约：
 * - GET    /api/knowledge-bases/[id]：获取知识库详情与文档统计（越权/不存在 404）
 * - PATCH  /api/knowledge-bases/[id]：重命名、修改描述或归档 (status="archived")（越权/不存在 404）
 * - DELETE /api/knowledge-bases/[id]：删除指定知识库（越权/不存在 404）
 */

import { NextRequest } from 'next/server';
import { z } from 'zod';
import {
  prisma,
  deleteKnowledgeBaseWithInvalidationInTransaction,
} from '@repo/db';
import { collectDocumentStorageKeys } from '@repo/shared';
import { createStorageProvider, type StorageProvider } from '@repo/storage';
import { drainPendingReclaimTasksSafe } from '@/lib/rag/storage-reclaim';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, createSuccessResponse, handleAuthError } from '@/lib/api/responses';

interface RouteContext {
  params: Promise<{ id: string }>;
}

// 更新知识库入参模式
const updateKnowledgeBaseSchema = z.object({
  name: z.string().trim().min(1, '知识库名称不能为空').max(100, '知识库名称不能超过 100 个字符').optional(),
  description: z.string().trim().max(500, '知识库描述不能超过 500 个字符').nullable().optional(),
  status: z.enum(['active', 'archived'], {
    errorMap: () => ({ message: '状态只能为 active 或 archived' }),
  }).optional(),
});

/**
 * 获取单个知识库详情
 */
export async function GET(req: NextRequest, context: RouteContext) {
  try {
    const user = await getCurrentUser(req);
    const { id } = await context.params;

    const kb = await prisma.knowledgeBase.findUnique({
      where: { id },
      include: {
        _count: {
          select: {
            documents: {
              where: { deletedAt: null },
            },
          },
        },
      },
    });

    if (!kb || kb.userId !== user.id) {
      return ApiError.notFound('知识库不存在');
    }

    // 删除影响面明细（ADR-0090 决策 3）：
    // 切片数口径为「活跃」——与文档列表、左栏概览卡一致，排除已软删文档；
    // 标准问答对数为该库全部问答对。
    const [chunkDocs, faqCount] = await Promise.all([
      prisma.document.findMany({
        where: {
          knowledgeBaseId: id,
          userId: user.id,
          deletedAt: null,
        },
        select: { chunkCount: true },
      }),
      prisma.knowledgeFaq.count({
        where: {
          knowledgeBaseId: id,
          userId: user.id,
        },
      }),
    ]);

    const chunkCount = chunkDocs.reduce((sum, doc) => sum + doc.chunkCount, 0);

    return createSuccessResponse({
      knowledgeBase: {
        id: kb.id,
        name: kb.name,
        description: kb.description,
        status: kb.status,
        createdAt: kb.createdAt,
        updatedAt: kb.updatedAt,
        documentCount: kb._count.documents,
        chunkCount,
        faqCount,
      },
    });
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[knowledge-bases/[id]] 获取知识库失败:', error);
    return ApiError.internalError('获取知识库失败，请稍后重试');
  }
}

/**
 * 更新知识库（重命名、修改描述、归档）
 */
export async function PATCH(req: NextRequest, context: RouteContext) {
  try {
    const user = await getCurrentUser(req);
    const { id } = await context.params;

    const existing = await prisma.knowledgeBase.findUnique({
      where: { id },
    });

    if (!existing || existing.userId !== user.id) {
      return ApiError.notFound('知识库不存在');
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return ApiError.badRequest('请求体格式不正确');
    }

    const parsed = updateKnowledgeBaseSchema.safeParse(body);
    if (!parsed.success) {
      const firstError = Object.values(parsed.error.flatten().fieldErrors)[0]?.[0];
      return ApiError.badRequest(firstError || '请求参数错误');
    }

    const updateData: {
      name?: string;
      description?: string | null;
      status?: string;
    } = {};

    if (parsed.data.name !== undefined) {
      updateData.name = parsed.data.name;
    }
    if (parsed.data.description !== undefined) {
      updateData.description = parsed.data.description;
    }
    if (parsed.data.status !== undefined) {
      updateData.status = parsed.data.status;
    }

    const updated = await prisma.knowledgeBase.update({
      where: { id },
      data: updateData,
    });

    return createSuccessResponse(
      { knowledgeBase: updated },
      '知识库更新成功'
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[knowledge-bases/[id]] 更新知识库失败:', error);
    return ApiError.internalError('更新知识库失败，请稍后重试');
  }
}

/**
 * 收集知识库全部文档（含已软删）在对象存储中的待回收键
 *
 * 复用 @repo/shared 的 collectDocumentStorageKeys 统一汇总源资产、衍生正文与转存配图资产。
 */
function collectStorageKeysToReclaim(
  userId: string,
  documents: Array<{ sourceType: string; storageKey: string; metadata?: unknown }>
): string[] {
  const keys = new Set<string>();
  for (const doc of documents) {
    for (const key of collectDocumentStorageKeys({ ...doc, userId })) {
      keys.add(key);
    }
  }
  return [...keys];
}

/**
 * 删除指定知识库
 *
 * 在同一数据库事务内使用行锁（SELECT ... FOR UPDATE）并发互斥锁定目标知识库、
 * 查询全部文档算出待回收键集并执行级联删库，避免并发上传漏算键或并发重复删除报错；
 * 并发重复删除触发 Prisma P2025 时映射为 404，仅在删库事务提交成功后回收对象存储资产。
 */
export async function DELETE(req: NextRequest, context: RouteContext) {
  try {
    const user = await getCurrentUser(req);
    const { id } = await context.params;

    // 1. 同一事务内加锁核验归属、登记独立回收清单与墓碑、失效外库依赖并执行级联删库
    const txResult = await prisma.$transaction(async (tx) => {
      const hasInvalidationSupport =
        typeof (tx as { storageReclaimTask?: unknown }).storageReclaimTask !== 'undefined' &&
        typeof deleteKnowledgeBaseWithInvalidationInTransaction === 'function';

      if (hasInvalidationSupport) {
        const deleted = await deleteKnowledgeBaseWithInvalidationInTransaction(tx, {
          userId: user.id,
          knowledgeBaseId: id,
        });
        if (!deleted) return null;
        return {
          mode: 'invalidation' as const,
          reclaimTaskIds: deleted.reclaimTaskIds,
          reclaimTaskCount: deleted.reclaimTaskCount,
        };
      }

      const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "knowledge_bases" WHERE "id" = ${id} AND "user_id" = ${user.id} FOR UPDATE
      `;
      if (lockedRows.length === 0) {
        return null;
      }

      const documents = await tx.document.findMany({
        where: {
          knowledgeBaseId: id,
          userId: user.id,
        },
        select: {
          sourceType: true,
          storageKey: true,
          metadata: true,
        },
      });

      const keys = collectStorageKeysToReclaim(user.id, documents);

      await tx.knowledgeBase.delete({
        where: { id },
      });

      return {
        mode: 'legacy' as const,
        keys,
        reclaimTaskCount: keys.length,
      };
    });

    if (!txResult) {
      return ApiError.notFound('知识库不存在');
    }

    // 2. 回收存储资产：优先通过持久化回收队列安全回收（防误删活跃引用、失败可退避重试），不阻断库删除结果返回
    let reclaimedObjects = 0;
    let residualObjects = 0;
    if (txResult.mode === 'invalidation') {
      if (txResult.reclaimTaskIds.length > 0) {
        const drainRes = await drainPendingReclaimTasksSafe({
          userId: user.id,
          taskIds: txResult.reclaimTaskIds,
          logTag: 'knowledge-bases/[id]',
        });
        reclaimedObjects = drainRes.reclaimedObjects;
        residualObjects = drainRes.residualObjects;
      }
    } else {
      const { keys } = txResult;
      if (keys.length > 0) {
        // 存储客户端初始化本身也可能失败（S3 缺凭据、本地目录不可写），
        // 此时全部对象记为残留，库删除结果仍须正常返回。
        let storage: StorageProvider | null = null;
        try {
          storage = createStorageProvider();
        } catch (storageInitError) {
          console.error(
            '[knowledge-bases/[id]] 存储客户端初始化失败，存储资产无法回收:',
            storageInitError
          );
        }

        if (storage) {
          const results = await Promise.allSettled(keys.map((key) => storage.delete(key)));
          reclaimedObjects = results.filter((r) => r.status === 'fulfilled').length;
          residualObjects = results.length - reclaimedObjects;
          if (residualObjects > 0) {
            console.error(
              `[knowledge-bases/[id]] 删除知识库 ${id} 时有 ${residualObjects} 个存储对象未能回收:`,
              results
                .map((r, idx) => (r.status === 'rejected' ? { key: keys[idx], error: r.reason } : null))
                .filter(Boolean)
            );
          }
        } else {
          residualObjects = keys.length;
        }
      }
    }

    return createSuccessResponse(
      {
        knowledgeBaseId: id,
        reclaimedObjects,
        residualObjects,
        reclaimTaskCount: txResult.reclaimTaskCount,
      },
      '知识库删除成功'
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    // P2025：并发重复删除时库行已被清除，统一映射为 404
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'P2025'
    ) {
      return ApiError.notFound('知识库不存在');
    }
    console.error('[knowledge-bases/[id]] 删除知识库失败:', error);
    return ApiError.internalError('删除知识库失败，请稍后重试');
  }
}
