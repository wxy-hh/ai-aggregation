import { describe, expect, it, vi } from 'vitest';
import { consumeChatResponse } from './chat-stream';

function sseResponse(chunks: string[], contentType = 'text/event-stream'): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
  return new Response(stream, { headers: { 'Content-Type': contentType } });
}

describe('consumeChatResponse 文本流消费（命理顾问接缝）', () => {
  it('逐帧解析 text-delta 并在 done 事件触发 onDone', async () => {
    const onChunk = vi.fn();
    const onDone = vi.fn();
    await consumeChatResponse(
      sseResponse([
        'data: {"type":"text-delta","text":"乾"}\n\n',
        'data: {"type":"text-delta","text":"卦"}\n\ndata: {"type":"done"}\n\n',
      ]),
      { onChunk, onDone }
    );
    expect(onChunk.mock.calls.map((c) => c[0])).toEqual(['乾', '卦']);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('收到 error 帧抛出错误文本，截断无终止事件抛出中断错误', async () => {
    await expect(
      consumeChatResponse(sseResponse(['data: {"type":"error","error":"上游繁忙"}\n\n']), { onChunk: vi.fn() })
    ).rejects.toThrow('上游繁忙');
    await expect(
      consumeChatResponse(sseResponse(['data: {"type":"text-delta","text":"半句"}\n\n']), { onChunk: vi.fn() })
    ).rejects.toThrow('回答流被中断');
  });

  it('非 SSE Content-Type 直接拒绝', async () => {
    await expect(
      consumeChatResponse(sseResponse(['hello'], 'application/json'), { onChunk: vi.fn() })
    ).rejects.toThrow('SSE');
  });
});
