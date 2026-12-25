/**
 * SSE 流式文本消费模块（供命理顾问等内嵌流式问答使用）。
 * 线协议：`data: <json>\n\n`，支持 text-delta / reasoning-delta / warning / done / error 事件与 `[DONE]` 哨兵。
 */
import { parseChatStreamEvent, type ChatStreamUsage } from '@repo/shared';

export const STREAM_FIRST_BYTE_TIMEOUT_MS = 60_000;
export const STREAM_SILENCE_TIMEOUT_MS = 150_000;

export interface ConsumeChatResponseHandlers {
  /** 每次收到正文增量时回调一次，参数为本帧增量文本 */
  onChunk: (chunk: string) => void;
  /** 每次收到推理增量时回调一次，参数为本帧增量文本（可选） */
  onReasoning?: (chunk: string) => void;
  onWarning?: (warning: string) => void;
  onDone?: (usage?: ChatStreamUsage) => void;
}

export async function consumeChatResponse(
  response: Response,
  handlers: ConsumeChatResponseHandlers
): Promise<void> {
  const { onChunk, onReasoning, onWarning, onDone } = handlers;
  const contentType = response.headers.get('Content-Type') || '';

  if (!contentType.includes('text/event-stream')) {
    throw new Error('聊天接口必须返回标准 SSE 响应');
  }

  if (!response.body) {
    throw new Error('响应体为空');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let isDone = false;

  const processBlock = (block: string) => {
    const lines = block
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    if (lines.length === 0) {
      return;
    }

    const dataLines = lines.filter((line) => line.startsWith('data:'));
    if (dataLines.length === 0) {
      return;
    }

    const payload = dataLines.map((line) => line.slice(5).trimStart()).join('\n');
    if (!payload || payload === '[DONE]') {
      isDone = true;
      onDone?.();
      return;
    }

    try {
      const event = parseChatStreamEvent(JSON.parse(payload));
      if (!event) {
        // 未知事件类型 / 非标准帧：显式忽略（不回调、不终止）。
        // 只有 done/error/[DONE] 能终止流；EOF 仍未收到终止事件则按截断抛错。
        return;
      }

      switch (event.type) {
        case 'text-delta':
          onChunk(event.text);
          return;
        case 'reasoning-delta':
          // 推理增量：仅透传给订阅方；未传 onReasoning 的调用方显式忽略（行为与现状一致）
          onReasoning?.(event.text);
          return;
        case 'warning':
          onWarning?.(event.warning);
          return;
        case 'done':
          isDone = true;
          onDone?.(event.usage);
          return;
        case 'error':
          throw new Error(event.error || '流式响应失败');
      }
    } catch (error) {
      // JSON.parse 的 SyntaxError：非 JSON 帧视为协议外数据，显式忽略
      if (error instanceof Error && error.name === 'SyntaxError') {
        return;
      }
      throw error;
    }
  };

  try {
    while (!isDone) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() || '';

      for (const block of blocks) {
        processBlock(block);
        if (isDone) {
          break;
        }
      }
    }

    const rest = buffer + decoder.decode();
    if (!isDone && rest.trim()) {
      processBlock(rest);
    }

    // 流已关闭但仍未收到完成事件（done/[DONE]/error 都没有）：
    // 视为上游被截断（部署超时、网络中断、上游空流）。
    // 若此处静默返回，runModel 会把该请求标记为「已完成」且内容为空，
    // 表现为"调用成功但没有返回任何内容"。改为显式抛错，让上层能重试。
    if (!isDone) {
      throw new Error('回答流被中断，未能完整接收，请重试');
    }
  } finally {
    reader.releaseLock();
  }
}
