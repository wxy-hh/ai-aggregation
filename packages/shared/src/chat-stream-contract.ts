/**
 * 文本流式输出契约（精简版，供命理顾问与 destiny 模型客户端复用）：
 * 仅保留正文增量（text-delta）、推理增量（reasoning-delta）、告警（warning）、完成（done）与错误（error）。
 * 原 Agent 工具调用、Artifacts 产物与审批计划事件已随 ADR-0060 纯命理收敛下线。
 */

export type ChatStreamTextDeltaEvent = { type: 'text-delta'; text: string };
export type ChatStreamReasoningDeltaEvent = { type: 'reasoning-delta'; text: string };

export type ChatStreamUsage = {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  [key: string]: unknown;
};

export type ChatStreamDoneEvent = { type: 'done'; usage?: ChatStreamUsage };
export type ChatStreamWarningEvent = { type: 'warning'; warning: string };
export type ChatStreamErrorEvent = { type: 'error'; error: string };

export type ChatStreamEvent =
  | ChatStreamTextDeltaEvent
  | ChatStreamReasoningDeltaEvent
  | ChatStreamWarningEvent
  | ChatStreamDoneEvent
  | ChatStreamErrorEvent;


function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function parseChatStreamEvent(payload: unknown): ChatStreamEvent | null {
  if (!isRecord(payload) || typeof payload.type !== 'string') return null;
  switch (payload.type) {
    case 'text-delta':
    case 'reasoning-delta':
      return typeof payload.text === 'string' ? { type: payload.type, text: payload.text } : null;
    case 'warning':
      return typeof payload.warning === 'string' ? { type: 'warning', warning: payload.warning } : null;
    case 'error':
      return typeof payload.error === 'string' ? { type: 'error', error: payload.error } : null;
    case 'done':
      return isRecord(payload.usage) || payload.usage === undefined
        ? { type: 'done', ...(payload.usage ? { usage: payload.usage as ChatStreamUsage } : {}) }
        : null;
    default:
      return null;
  }
}

export function encodeChatStreamEvent(event: ChatStreamEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}
