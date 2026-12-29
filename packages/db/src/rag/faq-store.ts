/**
 * 知识库 FAQ 标准问答对存储与检索访问模块 (FAQStore / ADR-0027)
 *
 * 核心机制：
 * 1. 实体分层：主实体 KnowledgeFaq 管理问答生命周期与启停；子表 KnowledgeFaqQuestion
 *    扁平化独立存储标准原问与每个相似问（Sentence-to-Sentence），最大化向量锐度。
 * 2. 严格的 SQL 前置 ACL 隔离：所有检索与写入强制绑定 userId，跨用户越权绝对无法查阅。
 * 3. 极速同步向量化：单条 FAQ 增改在事务内同步计算 1024 维向量与分词，即改即生效。
 */

import { prisma } from '../client';
import { Prisma } from '@prisma/client';
import { RAG_FAQ_CONFIG } from '@repo/shared';
import type { FaqProvenanceInput, FaqReviewStatus } from './faq-provenance-store';

export interface InsertFaqParams {
  userId: string;
  knowledgeBaseId: string;
  question: string;
  answer: string;
  similarQuestions?: string[];
  enabled?: boolean;
  /** 可选来源归属信息：传入时设 isIndependent = false 并同事务登记来源依赖 */
  provenance?: FaqProvenanceInput;
  embedFn: (text: string) => Promise<number[]>;
  tokenizeFn?: (text: string) => string;
}

export interface UpdateFaqParams {
  userId: string;
  faqId: string;
  question?: string;
  answer?: string;
  similarQuestions?: string[];
  enabled?: boolean;
  embedFn?: (text: string) => Promise<number[]>;
  tokenizeFn?: (text: string) => string;
}

export interface FaqDenseMatch {
  faqId: string;
  knowledgeBaseId: string;
  userId: string;
  question: string;
  answer: string;
  matchedQuestionText: string;
  similarity: number;
  enabled: boolean;
  reviewStatus: FaqReviewStatus;
  reviewReason: string | null;
  isIndependent: boolean;
  sourceDocumentId: string | null;
  sourceDocumentVersion: number | null;
  sourceKnowledgeBaseId: string | null;
  sourceMetadataSnapshot: Record<string, unknown> | null;
  editRevision: number;
  knowledgeBaseUpdatedAt: Date;
}

export interface FaqWithQuestionsResult {
  id: string;
  knowledgeBaseId: string;
  userId: string;
  question: string;
  answer: string;
  enabled: boolean;
  hitCount: number;
  reviewStatus: FaqReviewStatus;
  reviewReason: string | null;
  isIndependent: boolean;
  sourceDocumentId: string | null;
  sourceDocumentVersion: number | null;
  sourceKnowledgeBaseId: string | null;
  editRevision: number;
  similarQuestions: string[];
  createdAt: Date;
  updatedAt: Date;
}

/**
 * 格式化向量数组为 PostgreSQL vector 文本格式
 */
function formatVector(embedding: number[]): string {
  return `[${embedding.join(',')}]`;
}

/**
 * 默认分词降级（若未注入分词器）
 */
function defaultTokenize(text: string): string {
  const tokens = text.match(/[一-龥]+|[a-zA-Z0-9_\-.]+/g);
  return tokens ? tokens.join(' ') : text.trim();
}

/**
 * 插入问答对及其扁平化问法向量索引
 */
export async function insertFaqWithQuestions(
  params: InsertFaqParams,
  client: Prisma.TransactionClient | typeof prisma = prisma
): Promise<FaqWithQuestionsResult> {
  const {
    userId,
    knowledgeBaseId,
    question,
    answer,
    similarQuestions = [],
    enabled = true,
    provenance,
    embedFn,
    tokenizeFn = defaultTokenize,
  } = params;

  const hasProvenance = Boolean(
    provenance && (provenance.sourceDocumentId || provenance.sourceKnowledgeBaseId)
  );

  // 1. 整理去重所有问法（主标准问 + 相似问）
  const cleanQuestion = question.trim();
  const cleanSimilar = Array.from(
    new Set(
      similarQuestions
        .map((q) => q.trim())
        .filter((q) => q.length > 0 && q !== cleanQuestion)
    )
  ).slice(0, RAG_FAQ_CONFIG.maxSimilarQuestionsPerFaq);

  const allQuestionsToEmbed: Array<{ text: string; isPrimary: boolean }> = [
    { text: cleanQuestion, isPrimary: true },
    ...cleanSimilar.map((text) => ({ text, isPrimary: false })),
  ];

  // 2. 并发计算各问法的向量与分词
  const embeddedQuestions = await Promise.all(
    allQuestionsToEmbed.map(async (item) => {
      const vector = await embedFn(item.text);
      const segmented = tokenizeFn(item.text);
      return {
        ...item,
        vector,
        segmented,
      };
    })
  );

  // 3. 在事务中写入主表与问法表
  return await prisma.$transaction(async (tx) => {
    // 写入主表
    const faq = await tx.knowledgeFaq.create({
      data: {
        userId,
        knowledgeBaseId,
        question: cleanQuestion,
        answer: answer.trim(),
        enabled,
        reviewStatus: 'approved',
        reviewReason: null,
        isIndependent: !hasProvenance,
        sourceKnowledgeBaseId: hasProvenance ? (provenance?.sourceKnowledgeBaseId ?? null) : null,
        sourceDocumentId: hasProvenance ? (provenance?.sourceDocumentId ?? null) : null,
        sourceDocumentVersion: hasProvenance ? (provenance?.sourceDocumentVersion ?? null) : null,
        sourceContentHash: hasProvenance ? (provenance?.sourceContentHash ?? null) : null,
        sourceMetadataSnapshot:
          hasProvenance && provenance?.sourceMetadataSnapshot
            ? (provenance.sourceMetadataSnapshot as unknown as Prisma.InputJsonValue)
            : Prisma.DbNull,
      },
    });

    // 若绑定来源归属，同事务写入来源依赖关系
    if (hasProvenance) {
      await tx.knowledgeSourceDependency.create({
        data: {
          userId,
          consumerType: 'knowledge_faq',
          consumerId: faq.id,
          consumerKnowledgeBaseId: knowledgeBaseId,
          sourceKnowledgeBaseId: provenance?.sourceKnowledgeBaseId ?? null,
          sourceDocumentId: provenance?.sourceDocumentId ?? null,
          sourceDocumentVersion: provenance?.sourceDocumentVersion ?? null,
          status: 'active',
        },
      });
    }

    // 批量写入子表向量
    for (const q of embeddedQuestions) {
      const vectorStr = formatVector(q.vector);
      await tx.$executeRawUnsafe(
        `
        INSERT INTO "knowledge_faq_questions" (
          "id", "faq_id", "knowledge_base_id", "user_id",
          "question_text", "question_segmented", "is_primary",
          "embedding", "created_at"
        ) VALUES (
          gen_random_uuid(), $1, $2, $3,
          $4, $5, $6,
          $7::vector, CURRENT_TIMESTAMP
        );
        `,
        faq.id,
        knowledgeBaseId,
        userId,
        q.text,
        q.segmented,
        q.isPrimary,
        vectorStr
      );
    }

    return {
      id: faq.id,
      knowledgeBaseId: faq.knowledgeBaseId,
      userId: faq.userId,
      question: faq.question,
      answer: faq.answer,
      enabled: faq.enabled,
      hitCount: faq.hitCount,
      reviewStatus: faq.reviewStatus as FaqReviewStatus,
      reviewReason: faq.reviewReason,
      isIndependent: faq.isIndependent,
      sourceDocumentId: faq.sourceDocumentId,
      sourceDocumentVersion: faq.sourceDocumentVersion,
      sourceKnowledgeBaseId: faq.sourceKnowledgeBaseId,
      editRevision: faq.editRevision,
      similarQuestions: cleanSimilar,
      createdAt: faq.createdAt,
      updatedAt: faq.updatedAt,
    };
  });
}

/**
 * 更新问答对并重新计算问法索引
 */
export async function updateFaqWithQuestions(
  params: UpdateFaqParams
): Promise<FaqWithQuestionsResult | null> {
  const { userId, faqId, question, answer, similarQuestions, enabled, embedFn, tokenizeFn = defaultTokenize } = params;

  // 1. 事务外读取原实体并鉴权（避免持锁期间执行外部向量化调用）
  const existing = await prisma.knowledgeFaq.findUnique({
    where: { id: faqId },
    include: { questions: true },
  });

  if (!existing || existing.userId !== userId) {
    return null;
  }

  const candidateQuestion = question !== undefined ? question.trim() : existing.question;

  // 检查是否需要重新向量化
  const needReindex = question !== undefined || similarQuestions !== undefined;

  let cleanSimilar: string[] = [];
  if (similarQuestions !== undefined) {
    cleanSimilar = Array.from(
      new Set(
        similarQuestions
          .map((q) => q.trim())
          .filter((q) => q.length > 0 && q !== candidateQuestion)
      )
    ).slice(0, RAG_FAQ_CONFIG.maxSimilarQuestionsPerFaq);
  } else {
    cleanSimilar = existing.questions
      .filter((q) => !q.isPrimary)
      .map((q) => q.questionText);
  }

  // 2. 若需重建索引且注入了向量化函数，必须在事务外完成外部计算
  let embeddedQuestions: Array<{
    text: string;
    isPrimary: boolean;
    vector: number[];
    segmented: string;
  }> = [];

  if (needReindex && embedFn) {
    const allQuestionsToEmbed: Array<{ text: string; isPrimary: boolean }> = [
      { text: candidateQuestion, isPrimary: true },
      ...cleanSimilar.map((text) => ({ text, isPrimary: false })),
    ];

    embeddedQuestions = await Promise.all(
      allQuestionsToEmbed.map(async (item) => {
        const vector = await embedFn(item.text);
        const segmented = tokenizeFn(item.text);
        return {
          ...item,
          vector,
          segmented,
        };
      })
    );
  }

  // 3. 事务内锁定 FAQ 主行，与撤销/删除/启停严格串行化，防止复活或丢失修改
  return await prisma.$transaction(async (tx) => {
    const lockedRows = await tx.$queryRaw<
      Array<{
        id: string;
        knowledge_base_id: string;
        user_id: string;
        question: string;
        answer: string;
        enabled: boolean;
      }>
    >`
      SELECT "id", "knowledge_base_id", "user_id", "question", "answer", "enabled"
      FROM "knowledge_faqs"
      WHERE "id" = ${faqId}
        AND "user_id" = ${userId}
      FOR UPDATE;
    `;

    const locked = lockedRows[0];
    if (!locked) {
      return null;
    }

    const finalQuestion = question !== undefined ? question.trim() : locked.question;
    const finalAnswer = answer !== undefined ? answer.trim() : locked.answer;
    const finalEnabled = enabled !== undefined ? enabled : locked.enabled;

    // 更新主表（人工编辑递增 editRevision，用于区分人工修订与自动核验/命中计数）
    const updated = await tx.knowledgeFaq.update({
      where: { id: faqId },
      data: {
        question: finalQuestion,
        answer: finalAnswer,
        enabled: finalEnabled,
        editRevision: { increment: 1 },
      },
    });

    if (needReindex && embedFn) {
      // 若调用方未传主问且并发编辑先修改了主问，仅重建相似问，避免覆盖已提交的主问向量
      const primaryChangedConcurrently =
        question === undefined && locked.question !== existing.question;

      if (primaryChangedConcurrently) {
        await tx.knowledgeFaqQuestion.deleteMany({
          where: { faqId, isPrimary: false },
        });
      } else {
        await tx.knowledgeFaqQuestion.deleteMany({
          where: { faqId },
        });
      }

      const rowsToInsert = primaryChangedConcurrently
        ? embeddedQuestions.filter((q) => !q.isPrimary && q.text !== locked.question)
        : embeddedQuestions;

      for (const q of rowsToInsert) {
        const vectorStr = formatVector(q.vector);
        await tx.$executeRawUnsafe(
          `
          INSERT INTO "knowledge_faq_questions" (
            "id", "faq_id", "knowledge_base_id", "user_id",
            "question_text", "question_segmented", "is_primary",
            "embedding", "created_at"
          ) VALUES (
            gen_random_uuid(), $1, $2, $3,
            $4, $5, $6,
            $7::vector, CURRENT_TIMESTAMP
          );
          `,
          faqId,
          locked.knowledge_base_id,
          userId,
          q.text,
          q.segmented,
          q.isPrimary,
          vectorStr
        );
      }

      cleanSimilar = rowsToInsert.filter((q) => !q.isPrimary).map((q) => q.text);
    }

    return {
      id: updated.id,
      knowledgeBaseId: updated.knowledgeBaseId,
      userId: updated.userId,
      question: updated.question,
      answer: updated.answer,
      enabled: updated.enabled,
      hitCount: updated.hitCount,
      reviewStatus: updated.reviewStatus as FaqReviewStatus,
      reviewReason: updated.reviewReason,
      isIndependent: updated.isIndependent,
      sourceDocumentId: updated.sourceDocumentId,
      sourceDocumentVersion: updated.sourceDocumentVersion,
      sourceKnowledgeBaseId: updated.sourceKnowledgeBaseId,
      editRevision: updated.editRevision,
      similarQuestions: cleanSimilar,
      createdAt: updated.createdAt,
      updatedAt: updated.updatedAt,
    };
  });
}

/**
 * 切换 FAQ 启用停用状态（事务内加 FOR UPDATE 行锁，防并发撤销时抛错或复活）
 */
export async function toggleFaqStatus(
  userId: string,
  faqId: string,
  enabled?: boolean
): Promise<boolean> {
  return await prisma.$transaction(async (tx) => {
    const lockedRows = await tx.$queryRaw<Array<{ id: string; enabled: boolean }>>`
      SELECT "id", "enabled"
      FROM "knowledge_faqs"
      WHERE "id" = ${faqId}
        AND "user_id" = ${userId}
      FOR UPDATE;
    `;

    const locked = lockedRows[0];
    if (!locked) {
      return false;
    }

    const nextStatus = enabled !== undefined ? enabled : !locked.enabled;
    await tx.knowledgeFaq.update({
      where: { id: faqId },
      data: {
        enabled: nextStatus,
        editRevision: { increment: 1 },
      },
    });
    return true;
  });
}

/**
 * 删除指定 FAQ 及其关联问法
 */
export async function deleteFaq(userId: string, faqId: string): Promise<boolean> {
  const existing = await prisma.knowledgeFaq.findUnique({
    where: { id: faqId },
    select: { userId: true },
  });

  if (!existing || existing.userId !== userId) {
    return false;
  }

  await prisma.knowledgeFaq.delete({
    where: { id: faqId },
  });
  return true;
}

/**
 * 增加 FAQ 命中计数
 */
export async function incrementFaqHitCount(faqId: string): Promise<void> {
  try {
    await prisma.knowledgeFaq.update({
      where: { id: faqId },
      data: { hitCount: { increment: 1 } },
    });
  } catch {
    // 忽略审计计数递增异常
  }
}

/**
 * 稠密向量检索匹配的 FAQ（SQL 层前置 ACL 隔离与启用状态过滤）
 */
export async function searchFaqsDense(params: {
  userId: string;
  knowledgeBaseIds: string[];
  queryVector: number[];
  topK?: number;
}): Promise<FaqDenseMatch[]> {
  const { userId, knowledgeBaseIds, queryVector, topK = 5 } = params;

  if (knowledgeBaseIds.length === 0) {
    return [];
  }

  const vectorStr = formatVector(queryVector);

  interface RawFaqMatch {
    faq_id: string;
    knowledge_base_id: string;
    user_id: string;
    question: string;
    answer: string;
    matched_question_text: string;
    similarity: number;
    enabled: boolean;
    review_status: string;
    review_reason: string | null;
    is_independent: boolean;
    source_document_id: string | null;
    source_document_version: number | null;
    source_knowledge_base_id: string | null;
    source_metadata_snapshot: Record<string, unknown> | null;
    edit_revision: number;
    knowledge_base_updated_at: Date;
  }

  const rows = await prisma.$queryRawUnsafe<RawFaqMatch[]>(
    `
    SELECT
      f."id" AS "faq_id",
      f."knowledge_base_id",
      f."user_id",
      f."question",
      f."answer",
      q."question_text" AS "matched_question_text",
      f."enabled",
      f."review_status",
      f."review_reason",
      f."is_independent",
      f."source_document_id",
      f."source_document_version",
      f."source_knowledge_base_id",
      f."source_metadata_snapshot",
      f."edit_revision",
      kb."updated_at" AS "knowledge_base_updated_at",
      (1 - (q."embedding" <=> $1::vector)) AS "similarity"
    FROM "knowledge_faq_questions" q
    INNER JOIN "knowledge_faqs" f ON q."faq_id" = f."id"
    INNER JOIN "knowledge_bases" kb ON kb."id" = f."knowledge_base_id"
    WHERE q."user_id" = $2
      AND q."knowledge_base_id" = ANY($3::text[])
      AND kb."status" = 'active'
      AND f."enabled" = true
      AND f."review_status" = 'approved'
      AND q."embedding" IS NOT NULL
    ORDER BY q."embedding" <=> $1::vector ASC
    LIMIT $4;
    `,
    vectorStr,
    userId,
    knowledgeBaseIds,
    topK
  );

  return rows.map((row) => ({
    faqId: row.faq_id,
    knowledgeBaseId: row.knowledge_base_id,
    userId: row.user_id,
    question: row.question,
    answer: row.answer,
    matchedQuestionText: row.matched_question_text,
    similarity: Number(row.similarity),
    enabled: row.enabled,
    reviewStatus: row.review_status as FaqReviewStatus,
    reviewReason: row.review_reason,
    isIndependent: row.is_independent,
    sourceDocumentId: row.source_document_id,
    sourceDocumentVersion: row.source_document_version,
    sourceKnowledgeBaseId: row.source_knowledge_base_id,
    sourceMetadataSnapshot:
      row.source_metadata_snapshot &&
      typeof row.source_metadata_snapshot === 'object' &&
      !Array.isArray(row.source_metadata_snapshot)
        ? row.source_metadata_snapshot
        : null,
    editRevision: row.edit_revision,
    knowledgeBaseUpdatedAt: new Date(row.knowledge_base_updated_at),
  }));
}

export interface FaqKnowledgeBaseFact {
  id: string;
  name?: string;
  updatedAt: Date;
  status: string;
}

/**
 * 列出用户可用于 FAQ 匹配的活跃知识库（最近更新优先）
 */
export async function listActiveKnowledgeBasesForFaq(
  userId: string,
  limit = 3
): Promise<FaqKnowledgeBaseFact[]> {
  return prisma.knowledgeBase.findMany({
    where: { userId, status: 'active' },
    select: { id: true, name: true, updatedAt: true, status: true },
    orderBy: { updatedAt: 'desc' },
    take: limit,
  });
}

/**
 * 校验显式指定的知识库属于当前用户且处于活跃状态
 */
export async function validateKnowledgeBaseForFaq(
  userId: string,
  knowledgeBaseId: string
): Promise<boolean> {
  const kb = await prisma.knowledgeBase.findUnique({
    where: { id: knowledgeBaseId },
    select: { userId: true, status: true },
  });
  return Boolean(kb && kb.userId === userId && kb.status === 'active');
}

/**
 * 查询指定知识库下的所有 FAQ（管理端列表使用）
 */
export async function getFaqsByKnowledgeBase(
  userId: string,
  knowledgeBaseId: string,
  options: {
    search?: string;
    enabled?: boolean;
    page?: number;
    pageSize?: number;
  } = {}
): Promise<FaqWithQuestionsResult[]> {
  const { search, enabled, page = 1, pageSize = 50 } = options;

  const where: Prisma.KnowledgeFaqWhereInput = {
    userId,
    knowledgeBaseId,
    ...(enabled !== undefined ? { enabled } : {}),
    ...(search
      ? {
          OR: [
            { question: { contains: search, mode: 'insensitive' } },
            { answer: { contains: search, mode: 'insensitive' } },
            {
              questions: {
                some: { questionText: { contains: search, mode: 'insensitive' } },
              },
            },
          ],
        }
      : {}),
  };

  const faqs = await prisma.knowledgeFaq.findMany({
    where,
    include: {
      questions: {
        where: { isPrimary: false },
        select: { questionText: true },
      },
    },
    orderBy: { createdAt: 'desc' },
    skip: (page - 1) * pageSize,
    take: pageSize,
  });

  return faqs.map((f) => ({
    id: f.id,
    knowledgeBaseId: f.knowledgeBaseId,
    userId: f.userId,
    question: f.question,
    answer: f.answer,
    enabled: f.enabled,
    hitCount: f.hitCount,
    reviewStatus: f.reviewStatus as FaqReviewStatus,
    reviewReason: f.reviewReason,
    isIndependent: f.isIndependent,
    sourceDocumentId: f.sourceDocumentId,
    sourceDocumentVersion: f.sourceDocumentVersion,
    sourceKnowledgeBaseId: f.sourceKnowledgeBaseId,
    editRevision: f.editRevision,
    similarQuestions: f.questions.map((q) => q.questionText),
    createdAt: f.createdAt,
    updatedAt: f.updatedAt,
  }));
}
