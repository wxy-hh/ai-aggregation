/**
 * FAQ 精准短路的直出流构造 (ADR-0055)
 *
 * 只负责把命中的标准问答对编码为聊天流事件；匹配资格、选库、仲裁与计数
 * 均由 KnowledgeFaq 匹配政策 module 裁决（见 faq-match-policy.ts）。
 */

import { encodeSseEvent } from './sse';

/** 构造 FAQ 短路的极速直出流 */
export function createFaqShortCircuitStream(faq: { question: string; answer: string }): ReadableStream<Uint8Array> {
  const text = `💡 **官方标准口径答复**\n\n${faq.answer}`;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encodeSseEvent({ type: 'text-delta', text }));
      controller.enqueue(encodeSseEvent({ type: 'done' }));
      controller.close();
    },
  });
}
