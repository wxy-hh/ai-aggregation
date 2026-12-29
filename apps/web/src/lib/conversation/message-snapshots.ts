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
  parseHistorySourceProof,
  sanitizeCitationRecord,
  stripToolCallCitationSnapshots,
  type ChatStreamRetrievalResultEvent,
  type ToolCallRecord,
  type TurnRetrievalRetryRecord,
} from '@repo/shared';
import type { ArchivedMessage, Message, MessageProvenanceStatus } from '@/types/chat-message';

/** 清理检索结果事件中的引用原文副本（不可变） */
function sanitizeRetrievalResult(
  result: ChatStreamRetrievalResultEvent | undefined
): ChatStreamRetrievalResultEvent | undefined {
  if (!result || typeof result !== 'object') return undefined;
  const sanitizedCitations = sanitizeCitationRecord(result.citations);
  const next: ChatStreamRetrievalResultEvent = {
    ...result,
    ...(sanitizedCitations ? { citations: sanitizedCitations } : {}),
  };
  if (!sanitizedCitations) {
    delete next.citations;
  }
  if (Array.isArray(result.perKnowledgeBase)) {
    next.perKnowledgeBase = result.perKnowledgeBase.map((fact) => {
      const cleaned = { ...fact } as Record<string, unknown>;
      delete cleaned.snippet;
      delete cleaned.content;
      delete cleaned.rawText;
      delete cleaned.excerpt;
      return cleaned as unknown as ChatStreamRetrievalResultEvent['perKnowledgeBase'][number];
    });
  }
  return next;
}

/** 清理单列分库补查记录数组中的引用原文副本（不可变） */
function sanitizeRetrievalRetries(
  retries: TurnRetrievalRetryRecord[] | undefined
): TurnRetrievalRetryRecord[] | undefined {
  if (!Array.isArray(retries) || retries.length === 0) return undefined;
  const cleaned: TurnRetrievalRetryRecord[] = [];
  for (const item of retries) {
    if (!item || typeof item !== 'object') continue;
    const safeResult = sanitizeRetrievalResult(item.result);
    if (!safeResult) continue;
    cleaned.push({
      ...item,
      result: safeResult,
    });
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

/** 检查工具调用记录中是否存在 knowledge_search 查库痕迹 */
function hasKnowledgeSearchTrace(toolCalls: ToolCallRecord[] | undefined): boolean {
  if (!toolCalls || toolCalls.length === 0) return false;
  return toolCalls.some((call) => call.name === 'knowledge_search');
}

/** 归一化消息来源核验状态：旧归档含 knowledge_search 但缺 citations/sourceProof 时标为 unverifiable */
function resolveProvenanceStatus(params: {
  role: Message['role'];
  existingStatus?: MessageProvenanceStatus;
  sanitizedCitations?: Record<number, unknown>;
  sourceProof?: unknown;
  toolCalls?: ToolCallRecord[];
}): MessageProvenanceStatus | undefined {
  if (params.existingStatus === 'invalidated') return 'invalidated';
  if (
    params.role === 'assistant' &&
    hasKnowledgeSearchTrace(params.toolCalls) &&
    !params.sanitizedCitations &&
    !params.sourceProof
  ) {
    return 'unverifiable';
  }
  return params.existingStatus;
}

/** 运行时 → 本地快照：拷贝保留运行时字段，并剥离 citations 与 toolCalls 中的引用原文副本 */
export function toLocalSnapshot(messages: Message[]): Message[] {
  return messages.map((message) => {
    const sanitizedCitations = sanitizeCitationRecord(message.citations);
    const cleanedToolCalls = message.toolCalls
      ? stripToolCallCitationSnapshots(message.toolCalls)
      : undefined;
    const sourceProof =
      message.sourceProof !== undefined ? parseHistorySourceProof(message.sourceProof) ?? undefined : undefined;
    const retrievalResult = sanitizeRetrievalResult(message.retrievalResult);
    const retrievalRetries = sanitizeRetrievalRetries(message.retrievalRetries);
    const provenanceStatus = resolveProvenanceStatus({
      role: message.role,
      existingStatus: message.provenanceStatus,
      sanitizedCitations,
      sourceProof,
      toolCalls: cleanedToolCalls,
    });

    return {
      ...message,
      ...(message.toolCalls !== undefined ? { toolCalls: cleanedToolCalls } : {}),
      ...(sanitizedCitations ? { citations: sanitizedCitations } : {}),
      ...(message.citations !== undefined && !sanitizedCitations ? { citations: undefined } : {}),
      ...(sourceProof ? { sourceProof } : {}),
      ...(message.sourceProof !== undefined && !sourceProof ? { sourceProof: undefined } : {}),
      ...(retrievalResult ? { retrievalResult } : {}),
      ...(message.retrievalResult !== undefined && !retrievalResult ? { retrievalResult: undefined } : {}),
      ...(retrievalRetries ? { retrievalRetries } : {}),
      ...(message.retrievalRetries !== undefined && !retrievalRetries ? { retrievalRetries: undefined } : {}),
      ...(provenanceStatus ? { provenanceStatus } : {}),
    };
  });
}

/** 运行时 → 历史归档：保留最小引用定位映射与来源凭据，丢弃原文副本、用户上传附件原文、过程旁白、推理、用量与产物关联 */
export function toArchivedMessage(message: Message): ArchivedMessage {
  const toolAttachments = message.attachments?.filter((attachment) =>
    attachment.id.startsWith('tool-')
  );
  const sanitizedCitations = sanitizeCitationRecord(message.citations);
  const cleanedToolCalls = message.toolCalls?.length
    ? stripToolCallCitationSnapshots(message.toolCalls)
    : undefined;
  const sourceProof =
    message.sourceProof !== undefined ? parseHistorySourceProof(message.sourceProof) ?? undefined : undefined;
  const retrievalResult = sanitizeRetrievalResult(message.retrievalResult);
  const retrievalRetries = sanitizeRetrievalRetries(message.retrievalRetries);
  const provenanceStatus = resolveProvenanceStatus({
    role: message.role,
    existingStatus: message.provenanceStatus,
    sanitizedCitations,
    sourceProof,
    toolCalls: cleanedToolCalls,
  });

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
    ...(sourceProof ? { sourceProof } : {}),
    ...(retrievalResult ? { retrievalResult } : {}),
    ...(retrievalRetries ? { retrievalRetries } : {}),
    ...(provenanceStatus ? { provenanceStatus } : {}),
  };
}

export function toArchivedMessages(messages: Message[]): ArchivedMessage[] {
  return messages.map(toArchivedMessage);
}

/** 历史归档 → 运行时：补消息 id 并恢复最小引用定位与来源凭据；旧归档无 citations 时兼容不丢正文 */
export function fromArchivedMessage(message: ArchivedMessage, id: string): Message {
  const sanitizedCitations = sanitizeCitationRecord(message.citations);
  const cleanedToolCalls = message.toolCalls?.length
    ? stripToolCallCitationSnapshots(message.toolCalls)
    : undefined;
  const sourceProof =
    message.sourceProof !== undefined ? parseHistorySourceProof(message.sourceProof) ?? undefined : undefined;
  const retrievalResult = sanitizeRetrievalResult(message.retrievalResult);
  const retrievalRetries = sanitizeRetrievalRetries(message.retrievalRetries);
  const provenanceStatus = resolveProvenanceStatus({
    role: message.role,
    existingStatus: message.provenanceStatus,
    sanitizedCitations,
    sourceProof,
    toolCalls: cleanedToolCalls,
  });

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
    ...(sourceProof ? { sourceProof } : {}),
    ...(retrievalResult ? { retrievalResult } : {}),
    ...(retrievalRetries ? { retrievalRetries } : {}),
    ...(provenanceStatus ? { provenanceStatus } : {}),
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
