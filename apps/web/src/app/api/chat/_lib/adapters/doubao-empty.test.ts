import { describe, it, expect, vi } from 'vitest';
import { ReadableStream } from 'stream/web';
import { TextEncoder } from 'util';
import { DoubaoAdapter } from './doubao';
import type { ChatStreamTerminalEvent } from '@repo/shared';
import type { StreamCompletionFact } from '../types';

/** 把 SSE 输出逐帧解码为事件对象（用于断言「恰好一个终态帧且是最后一帧」） */
function parseFrames(output: string): Array<Record<string, unknown>> {
  return output
    .split('\n\n')
    .map((block) => block.split('\n').find((line) => line.startsWith('data:')))
    .filter((line): line is string => Boolean(line))
    .map((line) => JSON.parse(line.slice(5).trim()));
}

function assertSingleTerminal(events: Array<Record<string, unknown>>) {
  const terminals = events.filter((e) => e.type === 'stream_end');
  expect(terminals).toHaveLength(1);
  expect(events.at(-1)?.type).toBe('stream_end');
}

// 模拟豆包 API 返回空的 SSE 流（只有 response.done，没有文本）
function createEmptyDoubaoStream() {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"type":"response.created","response":{"id":"resp_123"}}\n\n'));
      setTimeout(() => {
        controller.enqueue(encoder.encode('data: {"type":"response.done","response":{"id":"resp_123","usage":{"input_tokens":10,"output_tokens":0}}}\n\n'));
        controller.close();
      }, 50);
    }
  });
  return stream;
}

// 模拟有文本的豆包流
function createTextDoubaoStream() {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"type":"response.created","response":{"id":"resp_123"}}\n\n'));
      controller.enqueue(encoder.encode('data: {"type":"response.output_text.delta","delta":"你好"}\n\n'));
      setTimeout(() => {
        controller.enqueue(encoder.encode('data: {"type":"response.done","response":{"id":"resp_123","usage":{"input_tokens":10,"output_tokens":2}}}\n\n'));
        controller.close();
      }, 50);
    }
  });
  return stream;
}

// 模拟 onFinish 回调（adapter 只报告流结束物料，结算由 handler 侧 QuotaSession 处理）
function createMockOnFinish() {
  const calls: StreamCompletionFact[] = [];
  return {
    calls,
    async onFinish(finish: StreamCompletionFact) {
      calls.push(finish);
      // ADR-0074：完成回调返回唯一公共终止事件（与完成生命周期的投影同形）
      const terminal: ChatStreamTerminalEvent = {
        type: 'stream_end',
        outcome:
          finish.terminalOutcome ??
          (finish.outcome === 'failed' ? 'failed' : 'success'),
        ...(finish.displayUsage ? { usage: finish.displayUsage } : {}),
        ...(finish.errorMessage ? { error: finish.errorMessage } : {}),
      };
      return terminal;
    },
  };
}

describe('DoubaoAdapter - 空流处理', () => {
  it('收到 response.done 但无文本时应该发送失败终态事件（ADR-0074：唯一终止事件）', async () => {
    const finisher = createMockOnFinish();
    const adapter = new DoubaoAdapter('test-key', 'http://localhost:3999');

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      body: createEmptyDoubaoStream(),
    } as any);

    const ctx = {
      userId: 'test',
      provider: 'doubao' as const,
      model: 'doubao-seed-evolving',
      messages: [{ id: 'm1', role: 'user' as const, content: '测试', createdAt: new Date(), sessionId: 's1' }],
      outputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test',
      onFinish: finisher.onFinish,
    };

    const stream = await adapter.stream(ctx);
    const output = await new Response(stream).text();
    assertSingleTerminal(parseFrames(output));

    // 空流：只发送唯一失败终态事件（无产出不扣费）
    expect(output).toContain('"type":"stream_end"');
    expect(output).toContain('"outcome":"failed"');
    expect(output).not.toContain('"type":"stream_end","outcome":"success"');
    expect(output).not.toContain('"type":"error"');
    expect(finisher.calls[0].outcome).toBe('failed');
    expect(finisher.calls[0].reason).toBe('模型未返回任何内容');
  });

  it('收到 response.done 且有文本时应该发送唯一终止事件并报告 success', async () => {
    const finisher = createMockOnFinish();
    const adapter = new DoubaoAdapter('test-key', 'http://localhost:3999');

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      body: createTextDoubaoStream(),
    } as any);

    const ctx = {
      userId: 'test',
      provider: 'doubao' as const,
      model: 'doubao-seed-evolving',
      messages: [{ id: 'm1', role: 'user' as const, content: '测试', createdAt: new Date(), sessionId: 's1' }],
      outputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test',
      onFinish: finisher.onFinish,
    };

    const stream = await adapter.stream(ctx);
    const output = await new Response(stream).text();
    assertSingleTerminal(parseFrames(output));

    // 有文本：发送 text-delta + 唯一终止事件；完成态标记为 success 并携带累计文本，终态帧携带真实 usage
    expect(output).toContain('"type":"text-delta"');
    expect(output).toContain('"type":"stream_end","outcome":"success"');
    expect(output).not.toContain('"type":"done"');
    expect(output).not.toContain('"type":"error"');
    expect(output).toContain('"usage":{"inputTokens":10,"outputTokens":2,"totalTokens":12,"estimated":false}');
    expect(finisher.calls[0].outcome).toBe('success');
    expect(finisher.calls[0].outputText).toBe('你好');
  });

  it('收到 response.done 但无 usage 时应该在终止帧中携带估算 usage（estimated: true）', async () => {
    const finisher = createMockOnFinish();
    const adapter = new DoubaoAdapter('test-key', 'http://localhost:3999');

    const encoder = new TextEncoder();
    const streamWithoutUsage = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"type":"response.created","response":{"id":"resp_123"}}\n\n'));
        controller.enqueue(encoder.encode('data: {"type":"response.output_text.delta","delta":"你好世界"}\n\n'));
        setTimeout(() => {
          controller.enqueue(encoder.encode('data: {"type":"response.done","response":{"id":"resp_123"}}\n\n'));
          controller.close();
        }, 50);
      }
    });

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      body: streamWithoutUsage,
    } as any);

    const ctx = {
      userId: 'test',
      provider: 'doubao' as const,
      model: 'doubao-seed-evolving',
      messages: [{ id: 'm1', role: 'user' as const, content: '测试问题', createdAt: new Date(), sessionId: 's1' }],
      outputLimit: 2048,
      signal: new AbortController().signal,
      errorId: 'test',
      onFinish: finisher.onFinish,
    };

    const stream = await adapter.stream(ctx);
    const output = await new Response(stream).text();
    assertSingleTerminal(parseFrames(output));

    expect(output).toContain('"type":"stream_end"');
    expect(output).toContain('"estimated":true');
    expect(finisher.calls[0].outcome).toBe('success');
    expect(finisher.calls[0].outputText).toBe('你好世界');
  });
});