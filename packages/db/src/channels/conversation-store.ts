/**
 * 渠道独立会话（ChannelConversation / ChannelMessage）与卡片锚点（ChannelSessionAnchor）仓储
 * (PRD-06 / ADR-0093)
 */

import { randomUUID } from 'node:crypto';
import type {
  ChannelConversation,
  ChannelMessage,
  ChannelSessionAnchor,
  Prisma,
} from '@prisma/client';
import type { ChannelType } from '@repo/shared';
import { prisma } from '../client';
import type { ChannelDbClient } from './binding-store';

export type ChannelConversationWithMessages = ChannelConversation & {
  messages: ChannelMessage[];
};

export interface AppendChannelTurnInput {
  userId: string;
  channelType: ChannelType;
  conversationId?: string | null;
  externalChatId?: string | null;
  chatType?: 'p2p' | 'group' | 'web';
  title?: string;
  userContent?: string;
  userAttachments?: Prisma.InputJsonValue;
  assistantContent: string;
  assistantAttachments?: Prisma.InputJsonValue;
  assistantArtifacts?: Prisma.InputJsonValue;
  assistantCitations?: Prisma.InputJsonValue;
}

export interface AppendChannelTurnResult {
  conversation: ChannelConversation;
  assistantMessage: ChannelMessage;
  versionNumber: number;
}

export interface UpsertChannelSessionAnchorInput {
  userId: string;
  channelType: ChannelType;
  externalMessageId: string;
  externalChatId: string;
  anchorType:
    | 'ingest_pending'
    | 'ingest_success'
    | 'ingest_failed'
    | 'ingest_dedup'
    | 'ingest_undone'
    | 'chat_result'
    | 'chat_partial'
    | 'chat_failed'
    | 'approval_pending'
    | 'approval_executing'
    | 'approval_executed'
    | 'approval_rejected'
    | 'approval_expired'
    | 'briefing_delivered'
    | 'briefing_feedback_done';
  conversationId?: string | null;
  channelMessageId?: string | null;
  kbId?: string | null;
  docId?: string | null;
  sourceUrl?: string | null;
  payloadMeta?: Prisma.InputJsonValue;
}

/** 生成与 Web 本地 conversationsStore 兼容的 conv-* 会话 ID */
function createChannelConversationId(): string {
  return `conv-${randomUUID()}`;
}

/** 按 userId + id 列表批量物理删除渠道会话（级联删消息、锚点置空，跨用户 ACL 隔离） */
export async function deleteUserChannelConversations(
  userId: string,
  conversationIds: string[],
  db: ChannelDbClient = prisma
): Promise<number> {
  const uniqueIds = [...new Set(conversationIds.map((id) => id.trim()).filter(Boolean))];
  if (uniqueIds.length === 0) return 0;

  const result = await db.channelConversation.deleteMany({
    where: {
      id: { in: uniqueIds },
      userId,
    },
  });
  return result.count;
}

/** 查询用户最近更新的渠道会话摘要列表（用于 Web 端侧边栏静默同步） */
export async function listUserChannelConversations(
  userId: string,
  limit = 20,
  db: ChannelDbClient = prisma
): Promise<ChannelConversation[]> {
  const safeTake = Math.min(Math.max(1, Math.floor(limit)), 50);
  return db.channelConversation.findMany({
    where: { userId },
    orderBy: { updatedAt: 'desc' },
    take: safeTake,
  });
}

/** 按 userId + id 查询渠道会话及其完整消息序列（跨用户越权返回 null） */
export async function getUserChannelConversationWithMessages(
  userId: string,
  conversationId: string,
  db: ChannelDbClient = prisma
): Promise<ChannelConversationWithMessages | null> {
  return db.channelConversation.findFirst({
    where: { id: conversationId, userId },
    include: {
      messages: {
        orderBy: { createdAt: 'asc' },
      },
    },
  });
}

/** 查询用户最近一次完成的私聊会话（用于 10 分钟微调短窗判定） */
export async function findLatestCompletedP2pConversation(
  userId: string,
  channelType: ChannelType,
  externalChatId: string,
  db: ChannelDbClient = prisma
): Promise<ChannelConversation | null> {
  return db.channelConversation.findFirst({
    where: {
      userId,
      channelType,
      externalChatId,
      chatType: 'p2p',
      lastCompletedAt: { not: null },
    },
    orderBy: { lastCompletedAt: 'desc' },
  });
}

/**
 * 写入一轮渠道对话结果（新建或续接会话，递增会话 version 与消息 versionNumber）
 */
export async function appendChannelConversationTurn(
  input: AppendChannelTurnInput,
  db: ChannelDbClient = prisma
): Promise<AppendChannelTurnResult> {
  return db.$transaction(async (tx) => {
    const now = new Date();
    let existing: ChannelConversation | null = null;
    if (input.conversationId) {
      existing = await tx.channelConversation.findFirst({
        where: { id: input.conversationId, userId: input.userId },
      });
    }

    let conversation: ChannelConversation;
    let nextVersionNumber = 1;

    if (existing) {
      const assistantCount = await tx.channelMessage.count({
        where: { conversationId: existing.id, role: 'assistant' },
      });
      nextVersionNumber = assistantCount + 1;
      conversation = await tx.channelConversation.update({
        where: { id: existing.id },
        data: {
          version: existing.version + 1,
          lastCompletedAt: now,
          ...(input.externalChatId ? { externalChatId: input.externalChatId } : {}),
        },
      });
    } else {
      const newId = input.conversationId?.startsWith('conv-')
        ? input.conversationId
        : createChannelConversationId();
      const safeTitle =
        (input.title || input.userContent || '新对话').replace(/\s+/g, ' ').trim().slice(0, 40) ||
        '新对话';
      conversation = await tx.channelConversation.create({
        data: {
          id: newId,
          userId: input.userId,
          channelType: input.channelType,
          externalChatId: input.externalChatId ?? null,
          chatType: input.chatType ?? 'p2p',
          title: safeTitle,
          version: 1,
          lastCompletedAt: now,
        },
      });
    }

    if (input.userContent !== undefined && input.userContent.trim().length > 0) {
      await tx.channelMessage.create({
        data: {
          conversationId: conversation.id,
          role: 'user',
          content: input.userContent,
          attachments: input.userAttachments ?? [],
          artifacts: [],
          citations: [],
        },
      });
    }

    const assistantMessage = await tx.channelMessage.create({
      data: {
        conversationId: conversation.id,
        role: 'assistant',
        content: input.assistantContent,
        versionNumber: nextVersionNumber,
        attachments: input.assistantAttachments ?? [],
        artifacts: input.assistantArtifacts ?? [],
        citations: input.assistantCitations ?? [],
      },
    });

    return {
      conversation,
      assistantMessage,
      versionNumber: nextVersionNumber,
    };
  });
}

/** 创建或覆盖渠道卡片寻址锚点 */
export async function upsertChannelSessionAnchor(
  input: UpsertChannelSessionAnchorInput,
  db: ChannelDbClient = prisma
): Promise<ChannelSessionAnchor> {
  return db.channelSessionAnchor.upsert({
    where: {
      channelType_externalMessageId: {
        channelType: input.channelType,
        externalMessageId: input.externalMessageId,
      },
    },
    create: {
      userId: input.userId,
      channelType: input.channelType,
      externalMessageId: input.externalMessageId,
      externalChatId: input.externalChatId,
      anchorType: input.anchorType,
      conversationId: input.conversationId ?? null,
      channelMessageId: input.channelMessageId ?? null,
      kbId: input.kbId ?? null,
      docId: input.docId ?? null,
      sourceUrl: input.sourceUrl ?? null,
      payloadMeta: input.payloadMeta ?? {},
    },
    update: {
      anchorType: input.anchorType,
      ...(input.conversationId !== undefined ? { conversationId: input.conversationId } : {}),
      ...(input.channelMessageId !== undefined ? { channelMessageId: input.channelMessageId } : {}),
      ...(input.kbId !== undefined ? { kbId: input.kbId } : {}),
      ...(input.docId !== undefined ? { docId: input.docId } : {}),
      ...(input.sourceUrl !== undefined ? { sourceUrl: input.sourceUrl } : {}),
      ...(input.payloadMeta !== undefined ? { payloadMeta: input.payloadMeta } : {}),
    },
  });
}

/** 按用户与外部消息 ID 查询锚点（跨用户 ACL 隔离） */
export async function getUserChannelSessionAnchor(
  userId: string,
  channelType: ChannelType,
  externalMessageId: string,
  db: ChannelDbClient = prisma
): Promise<ChannelSessionAnchor | null> {
  return db.channelSessionAnchor.findFirst({
    where: {
      userId,
      channelType,
      externalMessageId,
    },
  });
}

/** 更新已存在锚点的状态与元数据（校验 userId 归属） */
export async function updateUserChannelSessionAnchor(
  userId: string,
  anchorId: string,
  patch: {
    anchorType?: UpsertChannelSessionAnchorInput['anchorType'];
    kbId?: string | null;
    docId?: string | null;
    payloadMeta?: Prisma.InputJsonValue;
  },
  db: ChannelDbClient = prisma
): Promise<ChannelSessionAnchor | null> {
  const existing = await db.channelSessionAnchor.findFirst({
    where: { id: anchorId, userId },
  });
  if (!existing) return null;

  return db.channelSessionAnchor.update({
    where: { id: existing.id },
    data: {
      ...(patch.anchorType !== undefined ? { anchorType: patch.anchorType } : {}),
      ...(patch.kbId !== undefined ? { kbId: patch.kbId } : {}),
      ...(patch.docId !== undefined ? { docId: patch.docId } : {}),
      ...(patch.payloadMeta !== undefined ? { payloadMeta: patch.payloadMeta } : {}),
    },
  });
}

/** 更新渠道消息的附件列表（用于局部补画回写） */
export async function updateUserChannelMessageAttachments(
  userId: string,
  channelMessageId: string,
  attachments: Prisma.InputJsonValue,
  db: ChannelDbClient = prisma
): Promise<boolean> {
  const msg = await db.channelMessage.findFirst({
    where: {
      id: channelMessageId,
      conversation: { userId },
    },
    select: { id: true },
  });
  if (!msg) return false;

  await db.channelMessage.update({
    where: { id: msg.id },
    data: { attachments },
  });
  return true;
}

export interface RecordPendingUserTurnInput {
  userId: string;
  channelType: ChannelType;
  conversationId?: string | null;
  externalChatId?: string | null;
  chatType?: 'p2p' | 'group' | 'web';
  title?: string;
  userContent?: string;
  userAttachments?: Prisma.InputJsonValue;
}

export interface RecordPendingUserTurnResult {
  conversation: ChannelConversation;
  userMessage: ChannelMessage | null;
}

/**
 * 在工具触发审批暂停时仅落库会话与用户消息，避免提前写入假助手占位污染后续恢复上下文
 */
export async function recordChannelPendingUserTurn(
  input: RecordPendingUserTurnInput,
  db: ChannelDbClient = prisma
): Promise<RecordPendingUserTurnResult> {
  return db.$transaction(async (tx) => {
    let existing: ChannelConversation | null = null;
    if (input.conversationId) {
      existing = await tx.channelConversation.findFirst({
        where: { id: input.conversationId, userId: input.userId },
      });
    }

    let conversation: ChannelConversation;
    if (existing) {
      conversation = await tx.channelConversation.update({
        where: { id: existing.id },
        data: {
          ...(input.externalChatId ? { externalChatId: input.externalChatId } : {}),
        },
      });
    } else {
      const newId = input.conversationId?.startsWith('conv-')
        ? input.conversationId
        : createChannelConversationId();
      const safeTitle =
        (input.title || input.userContent || '新对话').replace(/\s+/g, ' ').trim().slice(0, 40) ||
        '新对话';
      conversation = await tx.channelConversation.create({
        data: {
          id: newId,
          userId: input.userId,
          channelType: input.channelType,
          externalChatId: input.externalChatId ?? null,
          chatType: input.chatType ?? 'p2p',
          title: safeTitle,
          version: 1,
        },
      });
    }

    let userMessage: ChannelMessage | null = null;
    if (input.userContent !== undefined && input.userContent.trim().length > 0) {
      userMessage = await tx.channelMessage.create({
        data: {
          conversationId: conversation.id,
          role: 'user',
          content: input.userContent,
          attachments: input.userAttachments ?? [],
          artifacts: [],
          citations: [],
        },
      });
    }

    return { conversation, userMessage };
  });
}

export interface TransitionUserChannelAnchorInput {
  userId: string;
  channelType: ChannelType;
  externalMessageId: string;
  expectedAnchorTypes: Array<UpsertChannelSessionAnchorInput['anchorType']>;
  nextAnchorType: UpsertChannelSessionAnchorInput['anchorType'];
  payloadMeta?: Prisma.InputJsonValue;
}

/**
 * 原子条件迁移渠道锚点状态（CAS），用于飞书审批防重与并发抢占控制
 */
export async function transitionUserChannelSessionAnchor(
  input: TransitionUserChannelAnchorInput,
  db: ChannelDbClient = prisma
): Promise<{ updated: boolean; count: number }> {
  const result = await db.channelSessionAnchor.updateMany({
    where: {
      userId: input.userId,
      channelType: input.channelType,
      externalMessageId: input.externalMessageId,
      anchorType: { in: input.expectedAnchorTypes },
    },
    data: {
      anchorType: input.nextAnchorType,
      ...(input.payloadMeta !== undefined ? { payloadMeta: input.payloadMeta } : {}),
    },
  });

  return {
    updated: result.count > 0,
    count: result.count,
  };
}
