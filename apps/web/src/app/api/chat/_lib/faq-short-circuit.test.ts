import { describe, expect, it } from 'vitest';

import { createFaqShortCircuitStream } from './faq-short-circuit';

/** 逐帧解码 SSE 流，返回事件数组 */
async function readFrames(stream: ReadableStream<Uint8Array>): Promise<Array<Record<string, unknown>>> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let raw = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    raw += decoder.decode(value, { stream: true });
  }
  return raw
    .split('\n\n')
    .map((block) => block.split('\n').filter((line) => line.startsWith('data:')).join(''))
    .filter(Boolean)
    .map((payload) => JSON.parse(payload.slice(5).trimStart()) as Record<string, unknown>);
}

describe('TC04 FAQ 直出流的传输契约 (ADR-0055)', () => {
  it('TC04-1: 直出流依次产出一条 text-delta 与一条 done 帧，共 2 帧', async () => {
    const frames = await readFrames(
      createFaqShortCircuitStream({ question: '如何申请退款？', answer: '在订单中心申请退款即可。' })
    );

    expect(frames).toHaveLength(2);
    expect(frames[0]?.type).toBe('text-delta');
    expect(frames[1]?.type).toBe('done');
  });

  it('TC04-2: text-delta 文本包含官方标准口径标识与权威答案全文', async () => {
    const frames = await readFrames(
      createFaqShortCircuitStream({ question: '如何申请退款？', answer: '在订单中心申请退款即可。' })
    );

    const text = String(frames[0]?.text ?? '');
    expect(text).toContain('官方标准口径答复');
    expect(text).toContain('在订单中心申请退款即可。');
  });

  it('TC04-3: done 帧不带 usage（短路不产生用量，ADR-0055 §108）', async () => {
    const frames = await readFrames(
      createFaqShortCircuitStream({ question: '如何申请退款？', answer: '在订单中心申请退款即可。' })
    );

    expect(frames[1]).not.toHaveProperty('usage');
  });
});
