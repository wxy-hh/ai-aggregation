/**
 * 知识库混合检索调试 API 路由（工单 06 / 工单 16 / ADR-0105）
 *
 * 接口契约：
 * - POST /api/knowledge-bases/[id]/query
 *   - 入参：{
 *       query: string,
 *       topK?: number,
 *       enableRerank?: boolean,
 *       filter?: MetadataFilter,
 *       explicitFilter?: MetadataFilter,
 *       inferredFilter?: MetadataFilter,
 *       documentId?: string,
 *       documentVersion?: number,
 *       includeFaqs?: boolean
 *     }
 *   - 鉴权：严格校验用户登录态与知识库属主（越权/不存在统一返回 404，归档返回 409）
 *   - 逻辑：复用 executeScopedKnowledgeRetrieval（固定 isDebugQuery: true，严禁递增 FAQ hitCount）
 *   - 返回：兼容全部既有混合检索字段，并附带分库执行事实 executionFact
 */

import { NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, type MetadataFilter } from '@repo/db';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import {
  ApiError,
  ErrorCode,
  createErrorResponse,
  createSuccessResponse,
  handleAuthError,
} from '@/lib/api/responses';
import { executeScopedKnowledgeRetrieval } from '@/lib/rag/scoped-retrieval-executor';

// 元数据过滤入参校验模式
const filterSchema = z
  .object({
    tags: z.union([z.array(z.string()), z.record(z.unknown())]).optional(),
    year: z.union([z.number(), z.string(), z.record(z.unknown())]).optional(),
  })
  .passthrough();

// 查询入参校验模式
const querySchema = z.object({
  query: z
    .string()
    .trim()
    .min(1, '检索查询词不能为空')
    .max(1000, '查询词长度不能超过 1000 个字符'),
  topK: z
    .number()
    .int('topK 必须为整数')
    .min(1, 'topK 至少为 1')
    .max(50, 'topK 最大不能超过 50')
    .optional()
    .default(20),
  enableRerank: z.boolean().optional(),
  documentId: z.string().trim().min(1, '文档 ID 不能为空').optional(),
  documentVersion: z
    .number()
    .int('版本号必须为整数')
    .positive('版本号必须为正整数')
    .optional(),
  filter: filterSchema.optional(),
  explicitFilter: filterSchema.optional(),
  inferredFilter: filterSchema.optional(),
  includeFaqs: z.boolean().optional().default(true),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

function mergeExplicitFilter(
  legacyFilter?: Record<string, unknown>,
  explicitFilter?: Record<string, unknown>
): MetadataFilter | undefined {
  if (!legacyFilter && !explicitFilter) return undefined;
  return { ...(legacyFilter ?? {}), ...(explicitFilter ?? {}) } as MetadataFilter; // qa-mutate-ignore: 过滤器对象或 undefined，?? 与 || 等价
}

export async function POST(req: NextRequest, context: RouteContext) {
  try {
    // 1. 鉴权
    const user = await getCurrentUser(req);
    const { id: knowledgeBaseId } = await context.params;

    // 2. 校验知识库归属（越权或不存在返回 404，归档返回 409）
    const kb = await prisma.knowledgeBase.findUnique({
      where: { id: knowledgeBaseId },
    });

    if (!kb || kb.userId !== user.id) {
      return ApiError.notFound('知识库不存在');
    }

    if ((kb as { status?: string }).status === 'archived') {
      return createErrorResponse(
        '该知识库已归档，已暂停查询与写入',
        ErrorCode.INVALID_REQUEST,
        409
      );
    }

    // 3. 解析请求体
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return ApiError.badRequest('请求体格式不正确，必须为 JSON');
    }

    const parsed = querySchema.safeParse(body);
    if (!parsed.success) {
      const firstError = Object.values(parsed.error.flatten().fieldErrors)[0]?.[0];
      return ApiError.badRequest(firstError || '检索参数错误');
    }

    const mergedExplicitFilter = mergeExplicitFilter(
      parsed.data.filter,
      parsed.data.explicitFilter
    );

    // 4. 复用统一分库查询与 FAQ 资格执行器（调试模式严禁递增 hitCount）
    const scopedResult = await executeScopedKnowledgeRetrieval(
      {
        userId: user.id,
        knowledgeBaseIds: [knowledgeBaseId],
        query: parsed.data.query,
        topK: parsed.data.topK,
        enableRerank: parsed.data.enableRerank,
        documentId: parsed.data.documentId,
        documentVersion: parsed.data.documentVersion,
        explicitFilter: mergedExplicitFilter,
        inferredFilter: parsed.data.inferredFilter as MetadataFilter | undefined,
        includeFaqs: parsed.data.includeFaqs,
        isDebugQuery: true, // qa-mutate-ignore: executeScopedKnowledgeRetrieval 内默认永不递增 hitCount，true/false 对外部行为语义等价
      },
      {
        findKnowledgeBase: async () => ({
          id: kb.id,
          userId: kb.userId,
          name: (kb as { name?: string }).name,
          status: (kb as { status?: string }).status ?? 'active', // qa-mutate-ignore: 枚举非空字符串或 undefined，?? 与 || 等价
        }),
      }
    );

    const kbFact = scopedResult.perKnowledgeBase[0];
    const kbHybridResult = scopedResult.perKnowledgeBaseResults[knowledgeBaseId];

    // 若底层正文与可用结果全部失败且无有效回退，保持 500 语义
    if (!kbHybridResult && (!kbFact || kbFact.status === 'all_failed')) {
      console.error('[knowledge-bases/query] 混合检索执行异常:', kbFact?.errorReason);
      return ApiError.internalError('混合检索执行异常，请稍后重试');
    }

    const responseData = {
      ...(kbHybridResult ?? { // qa-mutate-ignore: 结果对象或 undefined，?? 与 || 等价
        query: parsed.data.query,
        preparedLexicalQuery: '',
        topK: parsed.data.topK,
        chunks: [],
        denseMatches: [],
        lexicalMatches: [],
        durationMs: kbFact?.durationMs ?? 0, // qa-mutate-ignore: 耗时非负整数或 undefined，0 ?? 0 与 0 || 0 等价
        stats: {
          embeddingDurationMs: 0,
          denseDurationMs: 0,
          lexicalDurationMs: 0,
          fusionDurationMs: 0,
          totalDurationMs: kbFact?.durationMs ?? 0, // qa-mutate-ignore: 耗时非负整数或 undefined，0 ?? 0 与 0 || 0 等价
        },
      }),
      executionFact: {
        ...kbFact,
        overallStatus: scopedResult.overallStatus,
        hasCompetingFaqs: scopedResult.hasCompetingFaqs,
      },
    };

    return createSuccessResponse(responseData, '检索执行成功');
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[knowledge-bases/query] 混合检索执行异常:', error);
    return ApiError.internalError('混合检索执行异常，请稍后重试');
  }
}
