/**
 * 双快照转换 —— 本地快照与历史归档之间的唯一转换入口。
 *
 * 三个方向各有唯一函数（ADR-0046 / ADR-0106）：
 * - 运行时 → 本地快照：保留运行时字段，同时剥离 citations 与 toolCalls 中的引用原文副本；
 * - 运行时 → 历史归档：保留正文、最小定位 citations、剥离原文后的工具记录、计划、审批与工具产出附件；
 * - 历史归档 → 运行时：恢复最小引用定位（位置不明标为 unverifiable，绝不按同名文档补造），不补造产物关联。
 *
 * 页面与 store 不得内联重复映射，避免两处裁剪规则漂移。
 */

import {
  sanitizeCitationRecord,
  stripToolCallCitationSnapshots,
} from '@repo/shared';
import type { ArchivedMessage, Message } from '@/types/chat-message';

/** 运行时 → 本地快照：拷贝保留运行时字段，并剥离 citations 与 toolCalls 中的引用原文副本 */
export function toLocalSnapshot(messages: Message[]): Message[] {
  return messages.map((message) => {
    const sanitizedCitations = sanitizeCitationRecord(message.citations);
    const cleanedToolCalls = message.toolCalls
      ? stripToolCallCitationSnapshots(message.toolCalls)
      : undefined;

    return {
      ...message,
      ...(message.toolCalls !== undefined ? { toolCalls: cleanedToolCalls } : {}),
      ...(sanitizedCitations ? { citations: sanitizedCitations } : {}),
      ...(message.citations !== undefined && !sanitizedCitations ? { citations: undefined } : {}),
    };
  });
}

/** 运行时 → 历史归档：保留最小引用定位映射，丢弃原文副本、用户上传附件原文、过程旁白、推理、用量与产物关联 */
export function toArchivedMessage(message: Message): ArchivedMessage {
  const toolAttachments = message.attachments?.filter((attachment) =>
    attachment.id.startsWith('tool-')
  );
  const sanitizedCitations = sanitizeCitationRecord(message.citations);
  const cleanedToolCalls = message.toolCalls?.length
    ? stripToolCallCitationSnapshots(message.toolCalls)
    : undefined;

  return {
    role: message.role,
    content: message.content,
    ...(message.provider ? { provider: message.provider } : {}),
    ...(message.model ? { model: message.model } : {}),
    ...(cleanedToolCalls?.length ? { toolCalls: cleanedToolCalls } : {}),
    ...(sanitizedCitations ? { citations: sanitizedCitations } : {}),
    ...(message.plan ? { plan: message.plan } : {}),
    ...(message.approval ? { approval: message.approval } : {}),
    ...(toolAttachments?.length ? { attachments: toolAttachments } : {}),
  };
}

export function toArchivedMessages(messages: Message[]): ArchivedMessage[] {
  return messages.map(toArchivedMessage);
}

/** 历史归档 → 运行时：补消息 id 并恢复最小引用定位；旧归档无 citations 时兼容不丢正文 */
export function fromArchivedMessage(message: ArchivedMessage, id: string): Message {
  const sanitizedCitations = sanitizeCitationRecord(message.citations);
  const cleanedToolCalls = message.toolCalls?.length
    ? stripToolCallCitationSnapshots(message.toolCalls)
    : undefined;

  return {
    id,
    role: message.role,
    content: message.content,
    ...(message.provider ? { provider: message.provider } : {}),
    ...(message.model ? { model: message.model } : {}),
    ...(cleanedToolCalls?.length ? { toolCalls: cleanedToolCalls } : {}),
    ...(sanitizedCitations ? { citations: sanitizedCitations } : {}),
    ...(message.plan ? { plan: message.plan } : {}),
    ...(message.approval ? { approval: message.approval } : {}),
    ...(message.attachments?.length ? { attachments: message.attachments } : {}),
  };
}

export function fromArchivedMessages(
  messages: ArchivedMessage[],
  conversationId: string
): Message[] {
  return messages.map((message, index) =>
    fromArchivedMessage(message, `${conversationId}-msg-${index}`)
  );
}
