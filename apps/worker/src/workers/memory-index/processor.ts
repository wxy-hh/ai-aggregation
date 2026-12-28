/**
 * 会话记忆增量索引核心处理器 (Memory Index Processor)
 *
 * 核心设计契约：
 * 1. 严格 Opt-in 门禁：先检查用户 memorySearchEnabled，若未开启或已关闭立即终止（隐私保障，QA-005/006）
 * 2. 消息增量水位线：结合已有切片的最大 chunkIndex 与已索引消息时间戳/ID，只处理未索引的新消息对
 * 3. 语义切块与分词：使用 RecursiveCharacterTextSplitter 切块，并通过统一应用层分词 module 写入分词列
 * 4. 向量化：通过统一批量向量化政策调用 BAAI/bge-m3 生成 1024 维向量，记录逐批用量日志（feature='memory-index'，不扣配额）
 * 5. 幂等入库：基于 (session_id, chunk_index) 递增写入 conversation_memory_chunks
 * 6. 依赖注入：支持注入 mock 数据库客户端与批量向量化入口，支持脱机确定性单测
 */

import { embedTexts, segmentForIndex } from '@repo/text';
import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import { logger } from '@repo/logger';
import { prisma, insertMemoryChunksIfEnabled, type InsertMemoryChunkInput } from '@repo/db';
import { estimateTokenCount } from '@repo/shared';
import type { MemoryIndexJobData } from '@repo/queue';

export interface ProcessMemoryIndexDependencies {
  prismaClient?: typeof prisma;
  embedTextsFn?: typeof embedTexts;
  insertChunksFn?: (chunks: InsertMemoryChunkInput[]) => Promise<number>;
}

export interface ProcessMemoryIndexResult {
  success: boolean;
  sessionId: string;
  chunkCount: number;
  skipped?: boolean;
  reason?: string;
  /** 插入后是否发现更高水位线的新消息，需要补派发一次追赶任务 */
  needsCatchup?: boolean;
}

/** 从切片元数据提取关联的消息 ID 列表 */
function extractChunkMessageIds(chunk: {
  messageId?: string | null;
  metadata?: unknown;
}): string[] {
  const ids = new Set<string>();
  if (chunk.messageId && typeof chunk.messageId === 'string') {
    ids.add(chunk.messageId);
  }
  const meta = chunk.metadata as Record<string, unknown> | null;
  if (meta && Array.isArray(meta.messageIds)) {
    for (const id of meta.messageIds) {
      if (typeof id === 'string' && id.trim()) {
        ids.add(id.trim());
      }
    }
  }
  return [...ids];
}

/** 查询命中 KnowledgeSourceDependency（含失效或私库依赖）的消费者消息 ID 集合 */
async function findDependentConsumerIds(
  db: typeof prisma,
  userId: string,
  consumerIds: string[]
): Promise<Set<string>> {
  const uniqueIds = Array.from(new Set(consumerIds.filter(Boolean)));
  if (uniqueIds.length === 0) return new Set();
  const findMany = (db as unknown as {
    knowledgeSourceDependency?: {
      findMany?: (args: unknown) => Promise<Array<{ consumerId: string }>>;
    };
  }).knowledgeSourceDependency?.findMany;
  if (typeof findMany !== 'function') return new Set();
  const rows = await findMany({
    where: {
      userId,
      consumerType: { in: ['chat_message', 'derived_message', 'memory_chunk'] },
      consumerId: { in: uniqueIds },
    },
    select: { consumerId: true },
  });
  return new Set(rows.map((r) => r.consumerId).filter(Boolean));
}

/**
 * 处理单次会话记忆增量索引任务的主管道函数
 */
export async function processMemoryIndexJob(
  jobData: MemoryIndexJobData,
  deps: ProcessMemoryIndexDependencies = {}
): Promise<ProcessMemoryIndexResult> {
  const { userId, sessionId } = jobData;
  const db = deps.prismaClient || prisma;
  const embedAll = deps.embedTextsFn || embedTexts;

  logger.info('开始处理会话记忆增量索引任务', { userId, sessionId });

  // 1. 严格 Opt-in 开关检查：用户未开启时绝不建立索引
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { memorySearchEnabled: true },
  });

  if (!user || !user.memorySearchEnabled) {
    logger.info('用户未开启或已关闭会话记忆检索，跳过记忆索引', { userId, sessionId });
    return {
      success: true,
      sessionId,
      chunkCount: 0,
      skipped: true,
      reason: '用户未开启会话记忆检索',
    };
  }

  // 2. 查询已有切片（水位线维护 + 混合污染切片检测与隔离删除 · 工单 06 / ADR-0106）
  const lastChunk = await db.conversationMemoryChunk.findFirst({
    where: { sessionId },
    orderBy: { chunkIndex: 'desc' },
    select: { chunkIndex: true, metadata: true },
  });
  let lastChunkIndex = lastChunk ? lastChunk.chunkIndex : -1;

  let existingChunks = await db.conversationMemoryChunk.findMany({
    where: { sessionId },
    select: { id: true, chunkIndex: true, messageId: true, metadata: true },
  });

  const existingRefIds: string[] = [];
  for (const c of existingChunks) {
    if (c.id) existingRefIds.push(c.id);
    existingRefIds.push(...extractChunkMessageIds(c));
  }
  const existingDependentIds = await findDependentConsumerIds(db, userId, existingRefIds);
  const contaminatedChunkIds = existingChunks
    .filter((c) => {
      if (c.id && existingDependentIds.has(c.id)) return true;
      return extractChunkMessageIds(c).some((mid) => existingDependentIds.has(mid));
    })
    .map((c) => c.id)
    .filter((id): id is string => Boolean(id));

  let rebuildFromScratch = false;
  if (contaminatedChunkIds.length > 0) {
    const deleteMany = (db.conversationMemoryChunk as unknown as {
      deleteMany?: (args: unknown) => Promise<{ count: number }>;
    }).deleteMany;
    if (typeof deleteMany === 'function') {
      await deleteMany({
        where: {
          sessionId,
          id: { in: contaminatedChunkIds },
        },
      });
    }
    logger.info('已隔离删除含私库或失效来源依赖的混合记忆切片', {
      sessionId,
      userId,
      removedCount: contaminatedChunkIds.length,
    });
    existingChunks = await db.conversationMemoryChunk.findMany({
      where: { sessionId },
      select: { id: true, chunkIndex: true, messageId: true, metadata: true },
    });
    lastChunkIndex = existingChunks.reduce(
      (max, c) => (typeof c.chunkIndex === 'number' && c.chunkIndex > max ? c.chunkIndex : max),
      -1
    );
    rebuildFromScratch = true;
  }

  const indexedMessageIds = new Set<string>();
  for (const c of existingChunks) {
    for (const mid of extractChunkMessageIds(c)) {
      indexedMessageIds.add(mid);
    }
  }

  let lastWatermarkTime: Date | null = null;
  if (!rebuildFromScratch) {
    for (const c of existingChunks) {
      const meta = c.metadata as Record<string, unknown> | null;
      if (meta?.lastIndexedMessageCreatedAt && typeof meta.lastIndexedMessageCreatedAt === 'string') {
        const t = new Date(meta.lastIndexedMessageCreatedAt);
        if (!lastWatermarkTime || t > lastWatermarkTime) {
          lastWatermarkTime = t;
        }
      }
    }
  }

  // 3. 查询高于水位线（或重建时全量）的新增对话消息（仅提取用户与助手真实发言）
  const whereClause: {
    sessionId: string;
    role: { in: string[] };
    createdAt?: { gt: Date };
  } = {
    sessionId,
    role: { in: ['user', 'assistant'] },
  };

  if (lastWatermarkTime) {
    whereClause.createdAt = { gt: lastWatermarkTime };
  }

  const candidateMessages = await db.message.findMany({
    where: whereClause,
    orderBy: { createdAt: 'asc' },
  });

  // 过滤掉已在 indexedMessageIds 中或命中 KnowledgeSourceDependency 的消息
  const candidateIds = candidateMessages.map((m) => m.id);
  const candidateDependentIds = await findDependentConsumerIds(db, userId, candidateIds);
  const newMessages = candidateMessages.filter(
    (m) => !indexedMessageIds.has(m.id) && !candidateDependentIds.has(m.id)
  );

  if (newMessages.length === 0) {
    logger.info('会话无未索引的新消息，跳过记忆索引', { sessionId, userId });
    return {
      success: true,
      sessionId,
      chunkCount: 0,
      reason: '无未索引的新消息',
    };
  }

  // 4. 将最新消息对格式化为上下文文本并进行语义切块
  const latestMessage = newMessages[newMessages.length - 1];
  const latestMessageTime = latestMessage.createdAt.toISOString();
  const messageIds = newMessages.map((m) => m.id);

  const conversationText = newMessages
    .map((m) => {
      const roleLabel = m.role === 'user' ? '用户' : '助手';
      return `${roleLabel}: ${m.content}`;
    })
    .join('\n\n');

  const splitter = new RecursiveCharacterTextSplitter({
    chunkSize: 500,
    chunkOverlap: 50,
  });

  const rawChunks = await splitter.splitText(conversationText);
  const textChunks = rawChunks.map((t) => t.trim()).filter(Boolean);

  if (textChunks.length === 0) {
    return {
      success: true,
      sessionId,
      chunkCount: 0,
      reason: '切块结果为空',
    };
  }

  // 5. 批量向量化（统一分批政策：64 条/批、顺序保持、逐批观测）
  const embeddings = await embedAll(textChunks, {
    feature: 'memory-index',
    context: { sessionId, userId },
  });

  logger.info('会话记忆索引向量化完成', {
    feature: 'memory-index',
    sessionId,
    userId,
    chunkCount: textChunks.length,
  });

  // 5.5 落盘前复查依赖状态：防止向量化期间新增依赖或失效导致迟到任务写回（工单 06 / ADR-0106）
  const lateDependentIds = await findDependentConsumerIds(db, userId, messageIds);
  if (lateDependentIds.size > 0) {
    logger.info('落盘前复查发现候选消息新增来源依赖，跳过迟到记忆写入', {
      sessionId,
      userId,
      blockedCount: lateDependentIds.size,
    });
    return {
      success: true,
      sessionId,
      chunkCount: 0,
      skipped: true,
      reason: '依赖状态已变更，跳过迟到写入',
      needsCatchup: false,
    };
  }

  // 6. 构造切片数据并存入数据库
  const chunksToInsert: InsertMemoryChunkInput[] = textChunks.map((text, idx) => ({
    userId,
    sessionId,
    messageId: latestMessage.id,
    chunkIndex: lastChunkIndex + 1 + idx,
    content: text,
    contentSegmented: segmentForIndex(text),
    tokenCount: estimateTokenCount(text),
    metadata: {
      lastIndexedMessageCreatedAt: latestMessageTime,
      messageIds,
    },
    embedding: embeddings[idx],
  }));

  const insertChunks = deps.insertChunksFn || insertMemoryChunksIfEnabled;
  const insertedCount = await insertChunks(chunksToInsert);

  // 事务级开关复核可能拒绝写入（关闭记忆与在途索引竞态，ADR-0058）
  if (insertedCount === 0) {
    logger.info('记忆切片未写入：用户已关闭会话记忆检索', { sessionId, userId });
    return {
      success: true,
      sessionId,
      chunkCount: 0,
      skipped: true,
      reason: '用户已关闭会话记忆检索',
      needsCatchup: false,
    };
  }

  logger.info('会话记忆增量索引成功落盘', {
    sessionId,
    userId,
    chunkCount: insertedCount,
    newMessagesCount: newMessages.length,
  });

  // 收尾补派发：插入期间若有更高水位线的新消息，交给 Worker 再入队一次追赶任务
  const findFirst = (db.message as any).findFirst;
  const newerMessage =
    typeof findFirst === 'function'
      ? await findFirst({
          where: { sessionId, createdAt: { gt: new Date(latestMessageTime) } },
          select: { id: true },
        })
      : null;

  return {
    success: true,
    sessionId,
    chunkCount: insertedCount,
    needsCatchup: Boolean(newerMessage),
  };
}
