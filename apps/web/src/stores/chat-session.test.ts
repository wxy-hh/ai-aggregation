import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import {
  runChatStreamSession,
  createStreamEventApplier,
  type ChatStreamSessionDeps,
  type Message,
} from './chat-store';
import type { StreamChatRequest } from '@/lib/utils/chat-stream';
import type { Artifact } from '@repo/shared';
import { authFetch } from '@/lib/api/client';
import { resetConversationPort, setConversationPort } from './conversation-port';

// 网络层 mock：runChatStreamSession 走真实 streamChatResponse / consumeChatResponse（评审 C6 三态单点可测）
vi.mock('@/lib/api/client', () => ({
  authFetch: vi.fn(),
  fetchWithAuth: vi.fn(),
  authHeaders: vi.fn(),
}));

const mockedAuthFetch = vi.mocked(authFetch);
const assistantId = 'assistant-1';

/** 构造 SSE 流式 Response */
function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

/** 构造中途抛出 AbortError 的 SSE 流式 Response：首帧正常返回增量文本，随后流中断 */
function abortedSseResponse(firstChunk: string): Response {
  const encoder = new TextEncoder();
  const abortError = new Error('canceled');
  abortError.name = 'AbortError';
  let readOnce = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!readOnce) {
        readOnce = true;
        controller.enqueue(encoder.encode(firstChunk));
      } else {
        controller.error(abortError);
      }
    },
  });
  return new Response(stream, {
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

/** 构造中途抛出普通错误的 SSE 流式 Response：首帧正常返回增量文本，随后流中断抛出普通错误 */
function failingSseResponse(firstChunk: string, error = new Error('upstream broken')): Response {
  const encoder = new TextEncoder();
  let readOnce = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!readOnce) {
        readOnce = true;
        controller.enqueue(encoder.encode(firstChunk));
      } else {
        controller.error(error);
      }
    },
  });
  return new Response(stream, {
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

function createDeps(messages: Message[]) {
  const deps: ChatStreamSessionDeps = {
    getMessages: () => [...messages],
    updateMessages: (updater) => {
      const next = updater(messages);
      messages.splice(0, messages.length, ...next);
      return messages;
    },
    setError: vi.fn(),
    activeConversationId: () => 'conv-1',
  };
  return deps as typeof deps & { setError: ReturnType<typeof vi.fn> };
}

function makeMessages(): Message[] {
  return [
    { id: 'user-1', role: 'user', content: '你好' },
    { id: assistantId, role: 'assistant', content: '', isStreaming: true },
  ];
}

function requestBody(): StreamChatRequest {
  return {
    body: { messages: [{ role: 'user', content: '你好' }], provider: 'xunfei', thinking: false },
    signal: new AbortController().signal,
  };
}

describe('runChatStreamSession（评审 C6：统一会话语义映射）', () => {
  let onUpdated: Mock<(payload: any) => void>;

  beforeEach(() => {
    mockedAuthFetch.mockReset();
    onUpdated = vi.fn((_payload: any) => undefined);
    // 通过假端口观察落盘请求，载荷形状与事件总线时期保持一致
    setConversationPort({
      saveMessages: (id, messages, artifacts) =>
        onUpdated(artifacts ? { id, messages, artifacts } : { id, messages }),
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });
  });

  afterEach(() => {
    resetConversationPort();
  });

  it('成功流：返回 sent，assistant 关闭 isStreaming，onDone 收到最终消息并同步会话', async () => {
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"text-delta","text":"你好"}\n\n',
        'data: {"type":"text-delta","text":"世界"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );
    const messages = makeMessages();
    const deps = createDeps(messages);
    const onDone = vi.fn();

    const result = await runChatStreamSession(deps, assistantId, requestBody(), onDone);

    expect(result).toBe('sent');
    const assistant = messages.find((m) => m.id === assistantId);
    expect(assistant?.content).toBe('你好世界');
    expect(assistant?.isStreaming).toBe(false);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onUpdated).toHaveBeenCalledWith({ id: 'conv-1', messages });
  });

  it('成功流携带 usage：返回 sent，assistant 消息写入 usage 并经会话端口落盘', async () => {
    const expectedUsage = {
      inputTokens: 120,
      outputTokens: 80,
      totalTokens: 200,
      estimated: false,
    };
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"text-delta","text":"智能回复"}\n\n',
        `data: {"type":"stream_end","outcome":"success","usage":${JSON.stringify(expectedUsage)}}\n\n`,
      ])
    );
    const messages = makeMessages();
    const deps = createDeps(messages);
    const onDone = vi.fn();

    const result = await runChatStreamSession(deps, assistantId, requestBody(), onDone);

    expect(result).toBe('sent');
    const assistant = messages.find((m) => m.id === assistantId);
    expect(assistant?.content).toBe('智能回复');
    expect(assistant?.isStreaming).toBe(false);
    expect(assistant?.usage).toEqual(expectedUsage);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onUpdated).toHaveBeenCalledWith({ id: 'conv-1', messages });
    const lastCall = onUpdated.mock.calls[onUpdated.mock.calls.length - 1];
    const emittedAssistant = (lastCall[0] as any).messages.find(
      (m: any) => m.id === assistantId
    );
    expect(emittedAssistant?.usage).toEqual(expectedUsage);
  });

  it('HTTP !ok：返回 failed，设置错误并移除空的 assistant 消息', async () => {
    mockedAuthFetch.mockResolvedValue(
      new Response(JSON.stringify({ error: '额度不足' }), { status: 500 })
    );
    const messages = makeMessages();
    const deps = createDeps(messages);

    const result = await runChatStreamSession(deps, assistantId, requestBody());

    expect(result).toBe('failed');
    expect(deps.setError).toHaveBeenCalledWith(expect.objectContaining({ message: '额度不足' }));
    expect(messages.find((m) => m.id === assistantId)).toBeUndefined();
    expect(onUpdated).toHaveBeenCalledWith({
      id: 'conv-1',
      messages: [expect.objectContaining({ id: 'user-1' })],
    });
  });

  it('AbortError 且内容为空：返回 aborted，assistant 空消息被移除，不设错误，同步会话列表', async () => {
    const abortError = new Error('canceled');
    abortError.name = 'AbortError';
    mockedAuthFetch.mockRejectedValue(abortError);
    const messages = makeMessages();
    const deps = createDeps(messages);

    const result = await runChatStreamSession(deps, assistantId, requestBody());

    expect(result).toBe('aborted');
    expect(deps.setError).not.toHaveBeenCalled();
    expect(messages.find((m) => m.id === assistantId)).toBeUndefined();
    expect(onUpdated).toHaveBeenCalledWith({
      id: 'conv-1',
      messages: [expect.objectContaining({ id: 'user-1' })],
    });
  });

  it('AbortError 且已有部分内容：返回 aborted，消息保留并标记 isStreaming:false + stopped:true，不设错误，同步会话列表', async () => {
    mockedAuthFetch.mockResolvedValue(
      abortedSseResponse('data: {"type":"text-delta","text":"部分回答"}\n\n')
    );
    const messages = makeMessages();
    const deps = createDeps(messages);

    const result = await runChatStreamSession(deps, assistantId, requestBody());

    expect(result).toBe('aborted');
    expect(deps.setError).not.toHaveBeenCalled();
    const assistant = messages.find((m) => m.id === assistantId);
    expect(assistant).toBeDefined();
    expect(assistant?.content).toBe('部分回答');
    expect(assistant?.isStreaming).toBe(false);
    expect(assistant?.stopped).toBe(true);
    expect(onUpdated).toHaveBeenCalledWith({ id: 'conv-1', messages });
  });

  it('AbortError 且已被同步收尾：返回 aborted，幂等不重复 emit', async () => {
    const abortError = new Error('canceled');
    abortError.name = 'AbortError';
    mockedAuthFetch.mockRejectedValue(abortError);
    const messages: Message[] = [
      { id: 'user-1', role: 'user', content: '你好' },
      { id: assistantId, role: 'assistant', content: '已收尾内容', isStreaming: false, stopped: true },
    ];
    const deps = createDeps(messages);

    const result = await runChatStreamSession(deps, assistantId, requestBody());

    expect(result).toBe('aborted');
    expect(deps.setError).not.toHaveBeenCalled();
    expect(onUpdated).not.toHaveBeenCalled();
  });

  it('流中途错误且已有部分内容：返回 failed，消息保留并标记 failed:true + isStreaming:false，设置错误，同步会话列表', async () => {
    mockedAuthFetch.mockResolvedValue(
      failingSseResponse('data: {"type":"text-delta","text":"部分回答"}\n\n')
    );
    const messages = makeMessages();
    const deps = createDeps(messages);

    const result = await runChatStreamSession(deps, assistantId, requestBody());

    expect(result).toBe('failed');
    expect(deps.setError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'upstream broken' })
    );
    const assistant = messages.find((m) => m.id === assistantId);
    expect(assistant).toBeDefined();
    expect(assistant?.content).toBe('部分回答');
    expect(assistant?.isStreaming).toBe(false);
    expect(assistant?.failed).toBe(true);
    expect(onUpdated).toHaveBeenCalledWith({ id: 'conv-1', messages });
  });

  it('流中节流落盘：chunk 间隔超过 1s 时同步会话列表', async () => {
    vi.useFakeTimers();
    try {
      const encoder = new TextEncoder();
      let step = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (step === 0) {
            step++;
            controller.enqueue(encoder.encode('data: {"type":"text-delta","text":"第一段"}\n\n'));
          } else if (step === 1) {
            step++;
            vi.setSystemTime(Date.now() + 2000);
            controller.enqueue(encoder.encode('data: {"type":"text-delta","text":"第二段"}\n\n'));
          } else if (step === 2) {
            step++;
            controller.enqueue(encoder.encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
            controller.close();
          }
        },
      });
      mockedAuthFetch.mockResolvedValue(
        new Response(stream, {
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      );
      const messages = makeMessages();
      const deps = createDeps(messages);
      let updateCallsBeforeDone = 0;
      const onDone = vi.fn(() => {
        updateCallsBeforeDone = (onUpdated as any).mock.calls.length;
      });

      const result = await runChatStreamSession(deps, assistantId, requestBody(), onDone);

      expect(result).toBe('sent');
      // 流式进行中（done 之前）已触发过同步
      expect(updateCallsBeforeDone).toBeGreaterThanOrEqual(1);
      // 整个会话过程中 onUpdated 调用次数 ≥ 2（流中节流落盘 + 最终完成）
      expect((onUpdated as any).mock.calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rAF 合帧：同帧多个 onChunk 不重复触发 set，调度器执行前 store 不更新，flush 后为最新', async () => {
    let scheduledCallback: (() => void) | null = null;
    const manualScheduler = (cb: () => void) => {
      scheduledCallback = cb;
      return () => {
        scheduledCallback = null;
      };
    };

    let sendChunk1: () => void;
    let sendChunk2: () => void;
    let closeStream: () => void;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        sendChunk1 = () => {
          controller.enqueue(encoder.encode('data: {"type":"text-delta","text":"第一段"}\n\n'));
        };
        sendChunk2 = () => {
          controller.enqueue(encoder.encode('data: {"type":"text-delta","text":"第二段"}\n\n'));
        };
        closeStream = () => {
          controller.enqueue(encoder.encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
          controller.close();
        };
      },
    });

    mockedAuthFetch.mockResolvedValue(
      new Response(stream, {
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      })
    );

    const messages = makeMessages();
    const deps = createDeps(messages);
    const updateSpy = vi.spyOn(deps, 'updateMessages');

    const sessionPromise = runChatStreamSession(
      deps,
      assistantId,
      requestBody(),
      undefined,
      { scheduleFlush: manualScheduler }
    );

    // 发送第一个 chunk
    sendChunk1!();
    await vi.waitFor(() => expect(scheduledCallback).not.toBeNull());

    // 同帧发送第二个 chunk
    sendChunk2!();
    // 等待微任务让 reader 消费第二个 chunk
    await new Promise((r) => setTimeout(r, 10));

    // 调度器回调执行前，store 消息未更新（updateMessages 尚未被调用）
    const assistant = messages.find((m) => m.id === assistantId);
    expect(assistant?.content).toBe('');
    expect(updateSpy).toHaveBeenCalledTimes(0);

    // 手动 flush 一次
    scheduledCallback!();

    // 手动 flush 后仅触发一次 updateMessages，内容为最新
    expect(updateSpy).toHaveBeenCalledTimes(1);
    const updatedAssistant = messages.find((m) => m.id === assistantId);
    expect(updatedAssistant?.content).toBe('第一段第二段');

    // 关闭流并完成
    closeStream!();
    const result = await sessionPromise;
    expect(result).toBe('sent');
  });

  it('完成时兜底 flush：最后一个 chunk 到达后未手动 flush 直接完成，最终 content 完整且 isStreaming:false', async () => {
    let scheduledCallback: (() => void) | null = null;
    const manualScheduler = (cb: () => void) => {
      scheduledCallback = cb;
      return () => {
        scheduledCallback = null;
      };
    };

    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"text-delta","text":"第一段"}\n\n',
        'data: {"type":"text-delta","text":"最后一帧未flush的内容"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );

    const messages = makeMessages();
    const deps = createDeps(messages);
    const onDone = vi.fn();

    // 这里完全不调用 scheduledCallback，模拟流结束时最后一帧仍在 rAF 队列中
    const result = await runChatStreamSession(
      deps,
      assistantId,
      requestBody(),
      onDone,
      { scheduleFlush: manualScheduler }
    );

    expect(result).toBe('sent');
    const assistant = messages.find((m) => m.id === assistantId);
    expect(assistant?.content).toBe('第一段最后一帧未flush的内容');
    expect(assistant?.isStreaming).toBe(false);
    expect(onDone).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          id: assistantId,
          content: '第一段最后一帧未flush的内容',
          isStreaming: false,
        }),
      ])
    );
    expect(onUpdated).toHaveBeenCalledWith({ id: 'conv-1', messages });
  });

  it('中止时兜底 flush：最后一个 chunk 未手动 flush 直接发生 AbortError，保留完整内容并标记 stopped:true', async () => {
    let scheduledCallback: (() => void) | null = null;
    const manualScheduler = (cb: () => void) => {
      scheduledCallback = cb;
      return () => {
        scheduledCallback = null;
      };
    };

    mockedAuthFetch.mockResolvedValue(
      abortedSseResponse('data: {"type":"text-delta","text":"尾部未flush的部分内容"}\n\n')
    );

    const messages = makeMessages();
    const deps = createDeps(messages);

    // 不调用 scheduledCallback，模拟中止前 rAF 尚未执行
    const result = await runChatStreamSession(
      deps,
      assistantId,
      requestBody(),
      undefined,
      { scheduleFlush: manualScheduler }
    );

    expect(result).toBe('aborted');
    expect(deps.setError).not.toHaveBeenCalled();
    const assistant = messages.find((m) => m.id === assistantId);
    expect(assistant).toBeDefined();
    expect(assistant?.content).toBe('尾部未flush的部分内容');
    expect(assistant?.isStreaming).toBe(false);
    expect(assistant?.stopped).toBe(true);
    expect(onUpdated).toHaveBeenCalledWith({ id: 'conv-1', messages });
  });

  it('渲染与落盘分离：后台停帧（调度器不执行）时，1s 节流落盘仍在 onChunk 同步路径生效且包含最新内容', async () => {
    vi.useFakeTimers();
    try {
      // 调度器完全不执行任何 flush，模拟标签页切到后台 rAF 挂起
      const noopScheduler = () => () => {};

      let sendFirstChunk: () => void;
      let sendSecondChunk: () => void;
      let completeStream: () => void;

      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          sendFirstChunk = () => {
            controller.enqueue(encoder.encode('data: {"type":"text-delta","text":"第一段"}\n\n'));
          };
          sendSecondChunk = () => {
            controller.enqueue(encoder.encode('data: {"type":"text-delta","text":"第二段最新"}\n\n'));
          };
          completeStream = () => {
            controller.enqueue(encoder.encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
            controller.close();
          };
        },
      });

      mockedAuthFetch.mockResolvedValue(
        new Response(stream, {
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      );

      const messages = makeMessages();
      const deps = createDeps(messages);

      const sessionPromise = runChatStreamSession(
        deps,
        assistantId,
        requestBody(),
        undefined,
        { scheduleFlush: noopScheduler }
      );

      // 发送第 1 个 chunk
      sendFirstChunk!();
      await vi.advanceTimersByTimeAsync(10);

      // 时间前进 2000ms（超过 1s 节流阈值）
      vi.setSystemTime(Date.now() + 2000);

      // 发送第 2 个 chunk
      sendSecondChunk!();
      await vi.advanceTimersByTimeAsync(10);

      // 验证：尽管调度器从未执行 flush，onUpdated 已经同步收到了第 2 个 chunk 的落盘同步
      const persistCalls = (onUpdated as any).mock.calls;
      expect(persistCalls.length).toBeGreaterThanOrEqual(1);
      const lastCallPayload = persistCalls[persistCalls.length - 1][0];
      expect(lastCallPayload.id).toBe('conv-1');
      const persistedAssistant = lastCallPayload.messages.find((m: Message) => m.id === assistantId);
      expect(persistedAssistant?.content).toBe('第一段第二段最新');

      completeStream!();
      await sessionPromise;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('runChatStreamSession（推理流：持久化 / 时长冻结 / 中断保留）', () => {
  let onUpdated: Mock<(payload: any) => void>;

  beforeEach(() => {
    mockedAuthFetch.mockReset();
    onUpdated = vi.fn((_payload: any) => undefined);
    // 通过假端口观察落盘请求，载荷形状与事件总线时期保持一致
    setConversationPort({
      saveMessages: (id, messages, artifacts) =>
        onUpdated(artifacts ? { id, messages, artifacts } : { id, messages }),
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });
  });

  afterEach(() => {
    resetConversationPort();
  });

  it('推理+正文流：reasoningContent 持久化到消息，时长在首个 text-delta 分界点冻结', async () => {
    // Date.now 注入（spy）：避免 ReadableStream pull 预取导致 setSystemTime 时序不可控
    let now = 1_000_000;
    const dateSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      // 合帧调度器挂起：flushCb 被赋值即证明对应增量帧已被消费（可观察信号）
      let flushCb: (() => void) | null = null;
      const manualScheduler = (cb: () => void) => {
        flushCb = cb;
        return () => {
          flushCb = null;
        };
      };

      const encoder = new TextEncoder();
      let sendReasoning: () => void;
      let sendText: () => void;
      let sendDone: () => void;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          sendReasoning = () => {
            controller.enqueue(
              encoder.encode('data: {"type":"reasoning-delta","text":"思考一下"}\n\n')
            );
          };
          sendText = () => {
            controller.enqueue(encoder.encode('data: {"type":"text-delta","text":"正文"}\n\n'));
          };
          sendDone = () => {
            controller.enqueue(encoder.encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
            controller.close();
          };
        },
      });
      mockedAuthFetch.mockResolvedValue(
        new Response(stream, {
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      );
      const messages = makeMessages();
      const deps = createDeps(messages);

      const sessionPromise = runChatStreamSession(
        deps,
        assistantId,
        requestBody(),
        undefined,
        { scheduleFlush: manualScheduler }
      );

      // 推理增量到达并被消费（首个推理增量记录开始时间戳，now = start）
      sendReasoning!();
      await vi.waitFor(() => expect(flushCb).not.toBeNull());

      // 推理持续 3s 后首个 text-delta 到达 → 分界点冻结
      now += 3000;
      sendText!();
      // text-delta 被消费的观察信号：onChunk 同步路径的节流落盘 emit（now - 0 >= 1000 必触发）
      await vi.waitFor(() => expect(onUpdated).toHaveBeenCalled());

      // done 更晚到达，已冻结的时长不得被覆盖
      now += 6000;
      sendDone!();
      const result = await sessionPromise;

      expect(result).toBe('sent');
      const assistant = messages.find((m) => m.id === assistantId);
      expect(assistant?.content).toBe('正文');
      expect(assistant?.reasoningContent).toBe('思考一下');
      expect(assistant?.reasoningDurationMs).toBe(3000);
      expect(assistant?.isStreaming).toBe(false);
    } finally {
      dateSpy.mockRestore();
    }
  });

  it('纯推理流（无 text-delta）正常 done：reasoningContent 持久化，时长在 done 分界点冻结', async () => {
    let now = 2_000_000;
    const dateSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      let flushCb: (() => void) | null = null;
      const manualScheduler = (cb: () => void) => {
        flushCb = cb;
        return () => {
          flushCb = null;
        };
      };

      const encoder = new TextEncoder();
      let sendReasoning1: () => void;
      let sendReasoning2: () => void;
      let sendDone: () => void;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          sendReasoning1 = () => {
            controller.enqueue(
              encoder.encode('data: {"type":"reasoning-delta","text":"只"}\n\n')
            );
          };
          sendReasoning2 = () => {
            controller.enqueue(
              encoder.encode('data: {"type":"reasoning-delta","text":"有推理"}\n\n')
            );
          };
          sendDone = () => {
            controller.enqueue(encoder.encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
            controller.close();
          };
        },
      });
      mockedAuthFetch.mockResolvedValue(
        new Response(stream, {
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      );
      const messages = makeMessages();
      const deps = createDeps(messages);

      const sessionPromise = runChatStreamSession(
        deps,
        assistantId,
        requestBody(),
        undefined,
        { scheduleFlush: manualScheduler }
      );

      // 首个推理增量（记录开始时间戳），消费后手动 flush 一次以便观察下一帧的重新调度
      sendReasoning1!();
      await vi.waitFor(() => expect(flushCb).not.toBeNull());
      flushCb!();

      now += 2000;
      sendReasoning2!();
      // 推理第二帧被消费后重新调度合帧（可观察信号）
      await vi.waitFor(() => expect(flushCb).not.toBeNull());

      // 无正文直接 done：分界点 = done（start + 5000）
      now += 3000;
      sendDone!();
      const result = await sessionPromise;

      expect(result).toBe('sent');
      const assistant = messages.find((m) => m.id === assistantId);
      expect(assistant?.content).toBe('');
      expect(assistant?.reasoningContent).toBe('只有推理');
      expect(assistant?.reasoningDurationMs).toBe(5000);
    } finally {
      dateSpy.mockRestore();
    }
  });

  it('仅推理非空时 AbortError：消息保留并标记 stopped，推理内容与已冻结时长一并写入', async () => {
    mockedAuthFetch.mockResolvedValue(
      abortedSseResponse('data: {"type":"reasoning-delta","text":"半截推理"}\n\n')
    );
    const messages = makeMessages();
    const deps = createDeps(messages);

    const result = await runChatStreamSession(deps, assistantId, requestBody());

    expect(result).toBe('aborted');
    expect(deps.setError).not.toHaveBeenCalled();
    const assistant = messages.find((m) => m.id === assistantId);
    expect(assistant).toBeDefined();
    expect(assistant?.content).toBe('');
    expect(assistant?.reasoningContent).toBe('半截推理');
    expect(assistant?.reasoningDurationMs).toEqual(expect.any(Number));
    expect(assistant?.isStreaming).toBe(false);
    expect(assistant?.stopped).toBe(true);
  });

  it('推理与正文同帧合帧：调度器执行前 store 不更新，一次 flush 同帧写入 content 与 reasoningContent', async () => {
    let scheduledCallback: (() => void) | null = null;
    const manualScheduler = (cb: () => void) => {
      scheduledCallback = cb;
      return () => {
        scheduledCallback = null;
      };
    };

    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"reasoning-delta","text":"推理一"}\n\n',
        'data: {"type":"reasoning-delta","text":"推理二"}\n\n',
        'data: {"type":"text-delta","text":"正文"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );

    const messages = makeMessages();
    const deps = createDeps(messages);
    const updateSpy = vi.spyOn(deps, 'updateMessages');

    const result = await runChatStreamSession(
      deps,
      assistantId,
      requestBody(),
      undefined,
      { scheduleFlush: manualScheduler }
    );

    expect(result).toBe('sent');
    // 全程不手动 flush：完成时兜底 flush 一次性写入最新正文与推理（每帧最多一次 setState）
    const assistant = messages.find((m) => m.id === assistantId);
    expect(assistant?.content).toBe('正文');
    expect(assistant?.reasoningContent).toBe('推理一推理二');
    // updateMessages 仅被调用一次（最终合并写入），流中途未触发 setState
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(scheduledCallback).toBeNull();
  });
});

// ==================== StreamEventApplier 共享编排器（Q1/Q2/Q5） ====================
// 冻结 qa-plan 的「共享编排器接缝」：沿用 ChatStreamSessionDeps 既有签名，
// 不新增只为 mock 存在的 seam；双来源同序列与收尾矩阵在此接缝验证。

function createApplierDeps() {
  let messages: Message[] = [
    { id: applierAssistantId, role: 'assistant', content: '', isStreaming: true },
  ];
  let artifacts: Artifact[] = [];
  const persist = vi.fn();
  const deps: ChatStreamSessionDeps = {
    getMessages: () => messages,
    updateMessages: (updater) => {
      messages = updater(messages);
      return messages;
    },
    setError: vi.fn(),
    activeConversationId: () => 'conv-applier',
    getArtifacts: () => artifacts,
    updateArtifacts: (updater) => {
      artifacts = updater(artifacts);
    },
  };
  return {
    deps,
    persist,
    getMessages: () => messages,
    getArtifacts: () => artifacts,
  };
}

const applierAssistantId = 'assistant-applier';

/** 构造一条含 running 工具、running 计划步骤与 streaming 产物的中间态消息 */
function seedApplierState(deps: ChatStreamSessionDeps) {
  deps.updateMessages((prev) =>
    prev.map((m) =>
      m.id === applierAssistantId
        ? {
            ...m,
            content: '半截正文',
            toolCalls: [
              {
                id: 'call-1',
                name: 'web_fetch',
                argsSummary: '',
                status: 'running' as const,
                resultSummary: '',
              },
            ],
            plan: {
              id: 'plan-applier',
              title: '任务',
              steps: [{ id: 's1', title: '步骤一', status: 'completed' as const }],
            },
          }
        : m
    )
  );
  deps.updateArtifacts?.(() => [
    {
      id: 'art-1',
      type: 'markdown' as const,
      title: '交付物',
      content: '草稿',
      status: 'streaming' as const,
    },
  ]);
}

describe('createStreamEventApplier（共享事件应用编排 / 统一收尾）', () => {
  it('done 收尾：running 工具归一为 failed、plan 保持 completed、usage 写入、streaming 产物收尾', () => {
    const env = createApplierDeps();
    const applier = createStreamEventApplier({
      deps: env.deps,
      assistantId: applierAssistantId,
      persist: env.persist,
      source: 'live',
    });
    seedApplierState(env.deps);

    applier.finalize({ kind: 'done', usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30, estimated: false } });

    const m = env.getMessages().find((x) => x.id === applierAssistantId)!;
    expect(m.isStreaming).toBe(false);
    expect(m.toolCalls?.[0]?.status).toBe('failed');
    expect(m.toolCalls?.[0]?.resultSummary).toBeTruthy();
    expect(m.plan?.steps[0]?.status).toBe('completed');
    expect(m.usage?.totalTokens).toBe(30);
    expect(env.getArtifacts()[0]?.status).not.toBe('streaming');
  });

  it('aborted 收尾：running 计划步骤收敛为 failed、工具归一、半截正文保留', () => {
    const env = createApplierDeps();
    const applier = createStreamEventApplier({
      deps: env.deps,
      assistantId: applierAssistantId,
      persist: env.persist,
      source: 'live',
    });
    seedApplierState(env.deps);
    // 模拟中止前未推到终态的步骤
    env.deps.updateMessages((prev) =>
      prev.map((m) =>
        m.id === applierAssistantId && m.plan
          ? { ...m, plan: { ...m.plan, steps: [{ id: 's1', title: '步骤一', status: 'running' as const }] } }
          : m
      )
    );

    applier.finalize({ kind: 'aborted' });

    const m = env.getMessages().find((x) => x.id === applierAssistantId)!;
    expect(m.content).toBe('半截正文');
    expect(m.isStreaming).toBe(false);
    expect(m.stopped).toBe(true);
    expect(m.toolCalls?.[0]?.status).toBe('failed');
    expect(m.plan?.steps[0]?.status).toBe('failed');
    expect(env.getArtifacts()[0]?.status).not.toBe('streaming');
  });

  /** 把同一事件序列喂给指定来源的编排器，返回收尾后的消息与产物池 */
  function driveSequence(source: 'live' | 'replay') {
    const env = createApplierDeps();
    const applier = createStreamEventApplier({
      deps: env.deps,
      assistantId: applierAssistantId,
      persist: env.persist,
      source,
      scheduleFlush: (cb) => {
        cb(); // 测试里立即执行合帧，模拟一帧内连续到达
        return () => {};
      },
    });
    const h = applier.handlers;
    h.onRunAttached?.('run-1', source === 'replay');
    h.onReasoning?.('思考一');
    h.onReasoning?.('思考一思考二');
    h.onChunk?.('正文');
    h.onChunk?.('正文续写');
    h.onToolCall?.({ id: 'c1', name: 'web_fetch', argsSummary: '抓取' });
    h.onToolResult?.({ type: 'tool_result', callId: 'c1', name: 'web_fetch', status: 'success', summary: '已抓取' });
    h.onPlanCreated?.({ id: 'p1', title: '任务', steps: [{ id: 's1', title: '步骤一', status: 'pending' }] });
    h.onPlanStepUpdate?.('s1', 'completed', '完成');
    h.onArtifactStart?.({ id: 'a1', type: 'markdown', title: '交付物' });
    h.onArtifactDelta?.('a1', '产物正文');
    h.onArtifactEnd?.('a1', 'complete');
    h.onDone?.({ inputTokens: 5, outputTokens: 7, totalTokens: 12, estimated: false });

    applier.finalize({ kind: 'done' });
    return {
      message: env.getMessages().find((x) => x.id === applierAssistantId)!,
      artifacts: env.getArtifacts(),
      persistCount: env.persist.mock.calls.length,
    };
  }

  it('双来源同序列：可比领域字段一致，白名单字段按来源区分（Q2 核心契约）', () => {
    const live = driveSequence('live');
    const replay = driveSequence('replay');

    // 可比领域字段逐项相等
    expect(replay.message.content).toBe(live.message.content);
    expect(replay.message.reasoningContent).toBe(live.message.reasoningContent);
    expect(JSON.stringify(replay.message.toolCalls)).toBe(JSON.stringify(live.message.toolCalls));
    expect(JSON.stringify(replay.message.plan)).toBe(JSON.stringify(live.message.plan));
    expect(JSON.stringify(replay.message.artifactIds)).toBe(JSON.stringify(live.message.artifactIds));
    expect(JSON.stringify(replay.message.usage)).toBe(JSON.stringify(live.message.usage));
    expect(replay.message.isStreaming).toBe(live.message.isStreaming);
    expect(JSON.stringify(replay.artifacts.map((a) => ({ id: a.id, content: a.content, status: a.status, versions: a.versions?.length })))).toBe(
      JSON.stringify(live.artifacts.map((a) => ({ id: a.id, content: a.content, status: a.status, versions: a.versions?.length })))
    );

    // 白名单 1：重放不伪造推理时长
    expect(replay.message.reasoningDurationMs).toBeUndefined();
    // 白名单 2：重放不产生连接层运行态标记（live 也不凭空新增）
    expect(replay.message.reconnectingAttempt).toBeUndefined();
    expect(live.message.reconnectingAttempt).toBeUndefined();
    // 白名单 3：重放静默快进，落盘次数少于实时逐帧节流
    expect(replay.persistCount).toBeLessThan(live.persistCount);
  });

  it('收尾矩阵：unavailable / stopped / failed / reconnect-failed / detached 的状态与留存差异（Q5）', () => {
    const cases: Array<{ fact: Parameters<ReturnType<typeof createStreamEventApplier>['finalize']>[0]; expect: (m: Message) => void; seedRunning?: boolean }> = [
      {
        fact: { kind: 'unavailable' },
        expect: (m) => {
          expect(m.content).toBe('半截正文');
          expect(m.stopped).toBe(true);
          expect(m.runUnavailable).toBe(true);
          expect(m.failed).not.toBe(true);
        },
      },
      {
        fact: { kind: 'stopped' },
        expect: (m) => {
          expect(m.stopped).toBe(true);
          expect(m.failed).not.toBe(true);
          expect(m.runPending).toBe(false);
        },
      },
      {
        fact: { kind: 'failed', retainContent: true },
        expect: (m) => {
          expect(m.failed).toBe(true);
          expect(m.content).toBe('半截正文');
          // 已完成的步骤不被 failed 改写（finalizePlanExecution 语义）
          expect(m.plan?.steps[0]?.status).toBe('completed');
          expect(m.toolCalls?.[0]?.status).toBe('failed');
        },
      },
      {
        fact: { kind: 'reconnect-failed' },
        seedRunning: true,
        expect: (m) => {
          expect(m.runPending).toBe(true);
          expect(m.runReconnectFailed).toBe(true);
          expect(m.failed).not.toBe(true);
          expect(m.toolCalls?.[0]?.status).toBe('failed');
          // 重连放弃后计划同步收敛为终态（agent-plan-dag-fix-1 / TC02）：
          // 消息层已结束而计划仍停在运行中构成用户可见矛盾；收敛口径与同分支
          // 「运行不可用」一致（本次挂载已放弃、待后续重建），而非执行失败。
          expect(m.plan?.steps[0]?.status).toBe('failed');
        },
      },
      {
        fact: { kind: 'detached' },
        seedRunning: true,
        expect: (m) => {
          expect(m.runPending).toBe(true);
          expect(m.failed).not.toBe(true);
          // 马上转 Attach，不收敛 plan（seed 为 running，断言可区分「未收敛」）
          expect(m.plan?.steps[0]?.status).toBe('running');
        },
      },
    ];
    for (const { fact, expect: check, seedRunning } of cases) {
      const env = createApplierDeps();
      const applier = createStreamEventApplier({
        deps: env.deps,
        assistantId: applierAssistantId,
        persist: env.persist,
        source: 'replay',
      });
      seedApplierState(env.deps);
      if (seedRunning) {
        env.deps.updateMessages((prev) =>
          prev.map((m) =>
            m.id === applierAssistantId && m.plan
              ? { ...m, plan: { ...m.plan, steps: [{ id: 's1', title: '步骤一', status: 'running' as const }] } }
              : m
          )
        );
      }
      applier.finalize(fact);
      check(env.getMessages().find((x) => x.id === applierAssistantId)!);
    }
  });

  // ===== 计划终态收敛修复（agent-plan-dag-fix-1 / TC02、TC03）=====

  /** 构造三阶段计划：运行中 / 未开始 / 已完成，供终态收敛断言区分改写与保持 */
  function seedThreePhasePlan(deps: ChatStreamSessionDeps) {
    deps.updateMessages((prev) =>
      prev.map((m) =>
        m.id === applierAssistantId
          ? {
              ...m,
              content: '半截正文',
              toolCalls: [
                {
                  id: 'call-1',
                  name: 'web_fetch',
                  argsSummary: '',
                  status: 'running' as const,
                  resultSummary: '',
                },
              ],
              plan: {
                id: 'plan-applier',
                title: '任务',
                steps: [
                  { id: 's1', title: '运行中的阶段', status: 'running' as const },
                  { id: 's2', title: '尚未开始的阶段', status: 'pending' as const },
                  { id: 's3', title: '已完成的阶段', status: 'completed' as const },
                ],
              },
            }
          : m
      )
    );
  }

  it('重连放弃后计划收敛为终态且消息层失败标记不被误置（TC02-1..5）', () => {
    const env = createApplierDeps();
    const applier = createStreamEventApplier({
      deps: env.deps,
      assistantId: applierAssistantId,
      persist: env.persist,
      source: 'replay',
    });
    seedThreePhasePlan(env.deps);

    applier.finalize({ kind: 'reconnect-failed' });

    const m = env.getMessages().find((x) => x.id === applierAssistantId)!;
    // TC02-1：运行中阶段收敛为失败（断言具体状态值）
    expect(m.plan?.steps[0]?.status).toBe('failed');
    // TC02-2：未开始阶段收敛为跳过
    expect(m.plan?.steps[1]?.status).toBe('skipped');
    // TC02-3：消息层失败标记不被误置（重连放弃不是执行失败）
    expect(m.failed).not.toBe(true);
    // TC02-4：待挂载标记与重连放弃标记保留（后续重连由全量重建接管）
    expect(m.runPending).toBe(true);
    expect(m.runReconnectFailed).toBe(true);
    // TC02-5：工具调用流水中的运行中中间态被归一为失败（该分支既有行为，防回归）
    expect(m.toolCalls?.[0]?.status).toBe('failed');
  });

  it('运行不可用路径的计划收敛回归保护：阶段收敛且已完成阶段保持（TC03-1..3）', () => {
    const env = createApplierDeps();
    const applier = createStreamEventApplier({
      deps: env.deps,
      assistantId: applierAssistantId,
      persist: env.persist,
      source: 'replay',
    });
    seedThreePhasePlan(env.deps);

    applier.finalize({ kind: 'unavailable' });

    const m = env.getMessages().find((x) => x.id === applierAssistantId)!;
    // TC03-1：运行中阶段收敛为失败
    expect(m.plan?.steps[0]?.status).toBe('failed');
    // TC03-2：运行不可用标记置位，且未被误显为执行失败
    expect(m.runUnavailable).toBe(true);
    expect(m.failed).not.toBe(true);
    // TC03-3：已完成阶段保持不变
    expect(m.plan?.steps[2]?.status).toBe('completed');
  });

  it('实时侧 failed 且零产出：空删有留，助手消息被移除（ADR-0061 §5 仅 Attach 永不空删）', () => {
    const env = createApplierDeps();
    const applier = createStreamEventApplier({
      deps: env.deps,
      assistantId: applierAssistantId,
      persist: env.persist,
      source: 'live',
    });
    // 不 seed 中间态：零产出
    applier.finalize({ kind: 'failed', retainContent: false });
    expect(env.getMessages().some((x) => x.id === applierAssistantId)).toBe(false);
  });

  it('快进节奏：重放历史帧窗口内不逐帧落盘，末尾 finalize 一次性落盘（Q3-A）', () => {
    const env = createApplierDeps();
    const applier = createStreamEventApplier({
      deps: env.deps,
      assistantId: applierAssistantId,
      persist: env.persist,
      source: 'replay',
      scheduleFlush: (cb) => {
        cb();
        return () => {};
      },
    });
    const before = env.persist.mock.calls.length;
    for (let i = 1; i <= 50; i++) {
      applier.handlers.onChunk?.(`正文${i}`);
    }
    const duringFastForward = env.persist.mock.calls.length - before;
    applier.finalize({ kind: 'done' });
    const afterFinalize = env.persist.mock.calls.length - before;
    expect(duringFastForward).toBe(0);
    expect(afterFinalize).toBe(1);
    expect(env.getMessages().find((x) => x.id === applierAssistantId)?.content).toBe('正文50');
  });

  it('failed 收尾把 running 计划步骤收敛为 failed、pending 收敛为 skipped（Q5 / ADR-0038）', () => {
    const env = createApplierDeps();
    const applier = createStreamEventApplier({
      deps: env.deps,
      assistantId: applierAssistantId,
      persist: env.persist,
      source: 'live',
    });
    seedApplierState(env.deps);
    env.deps.updateMessages((prev) =>
      prev.map((m) =>
        m.id === applierAssistantId && m.plan
          ? {
              ...m,
              plan: {
                ...m.plan,
                steps: [
                  { id: 's1', title: '进行中', status: 'running' as const },
                  { id: 's2', title: '未开始', status: 'pending' as const },
                ],
              },
            }
          : m
      )
    );
    applier.finalize({ kind: 'failed', retainContent: true });
    const m = env.getMessages().find((x) => x.id === applierAssistantId)!;
    expect(m.plan?.steps[0]?.status).toBe('failed');
    expect(m.plan?.steps[1]?.status).toBe('skipped');
    expect(m.failed).toBe(true);
  });

  it('埋点白名单：实时来源上报一次完成率，重放来源 0 次（Q2 / TC01-5）', () => {
    const liveMetric = vi.fn();
    const replayMetric = vi.fn();
    const drive = (source: 'live' | 'replay', onRunMetric: (p: { planId: string; durationMs: number; stepCount: number; completionRate: number }) => void) => {
      const env = createApplierDeps();
      const applier = createStreamEventApplier({
        deps: env.deps,
        assistantId: applierAssistantId,
        persist: env.persist,
        source,
        onRunMetric,
        trackMetrics: true,
        scheduleFlush: (cb) => {
          cb();
          return () => {};
        },
      });
      applier.handlers.onPlanCreated?.({
        id: 'p1',
        title: '任务',
        steps: [{ id: 's1', title: '步骤一', status: 'completed' }],
      });
      applier.finalize({ kind: 'done' });
    };
    drive('live', liveMetric);
    drive('replay', replayMetric);
    expect(liveMetric.mock.calls.length).toBe(1);
    expect(replayMetric.mock.calls.length).toBe(0);
  });

  it('审批暂停随 done 正常结束：审批卡片保持 pending，不被统一收尾改写（Q5 / ADR-0041）', () => {
    const env = createApplierDeps();
    const applier = createStreamEventApplier({
      deps: env.deps,
      assistantId: applierAssistantId,
      persist: env.persist,
      source: 'live',
    });
    seedApplierState(env.deps);
    env.deps.updateMessages((prev) =>
      prev.map((m) =>
        m.id === applierAssistantId
          ? {
              ...m,
              approval: {
                callId: 'c2',
                toolName: 'wh_notify',
                host: 'hooks.example.com',
                params: {},
                token: 'tok',
                expiresAt: 9999999999999,
                status: 'pending' as const,
              },
            }
          : m
      )
    );
    applier.finalize({ kind: 'done' });
    const m = env.getMessages().find((x) => x.id === applierAssistantId)!;
    expect(m.approval?.status).toBe('pending');
    expect(m.isStreaming).toBe(false);
  });

  it('三种重放非正常终态各产生 1 次落盘且消息保留（Q5 / TC04-3）', () => {
    const facts: Array<Parameters<ReturnType<typeof createStreamEventApplier>['finalize']>[0]> = [
      { kind: 'unavailable' },
      { kind: 'aborted' },
      { kind: 'reconnect-failed' },
    ];
    for (const fact of facts) {
      const env = createApplierDeps();
      const applier = createStreamEventApplier({
        deps: env.deps,
        assistantId: applierAssistantId,
        persist: env.persist,
        source: 'replay',
      });
      seedApplierState(env.deps);
      const before = env.persist.mock.calls.length;
      applier.finalize(fact);
      expect(env.persist.mock.calls.length - before).toBe(1);
      expect(env.getMessages().some((x) => x.id === applierAssistantId)).toBe(true);
    }
  });

  it('TC02-3：实时续接帧的相邻落盘间隔 ≥ 1000ms（applier 1s 节流）', () => {
    vi.useFakeTimers();
    try {
      const env = createApplierDeps();
      const times: number[] = [];
      const applier = createStreamEventApplier({
        deps: env.deps,
        assistantId: applierAssistantId,
        persist: (next) => {
          times.push(Date.now());
          env.persist(next);
        },
        // 冻结断言TC02前置：重放来源——历史帧快进灌入（onRunAttached 重建 + 序列正文），随后续接实时帧
        source: 'replay',
        scheduleFlush: (cb) => {
          cb();
          return () => {};
        },
      });
      // 历史帧一次性灌入（快进窗口内，不落盘）
      applier.handlers.onRunAttached?.('run-ff', true);
      applier.handlers.onChunk?.('历史帧正文');
      expect(times).toHaveLength(0); // 快进窗口静默
      // 续接实时帧：+300ms 仍在窗口内不落盘
      vi.setSystemTime(Date.now() + 300);
      applier.handlers.onChunk?.('历史帧正文+续写300');
      expect(times).toHaveLength(0); // 距基准 <1s，仍在快进窗口
      // 续接实时帧：+1100ms（累计距挂载基准 ≥1s）退出快进，首帧立即落盘
      vi.setSystemTime(Date.now() + 800);
      applier.handlers.onChunk?.('历史帧正文+续写1100');
      expect(times).toHaveLength(1); // 退出快进：首帧落盘
      // 退出后常规 1s 节流：+300ms 不落盘，+1100ms 落盘
      vi.setSystemTime(Date.now() + 300);
      applier.handlers.onChunk?.('历史帧正文+续写1400');
      expect(times).toHaveLength(1); // 距上次落盘 <1s，节流中
      vi.setSystemTime(Date.now() + 800);
      applier.handlers.onChunk?.('历史帧正文+续写2200');
      expect(times).toHaveLength(2); // 距上次落盘 ≥1s，落盘
      const minGap = times.length >= 2 ? Math.min(...times.slice(1).map((t, i) => t - times[i])) : 0;
      expect(minGap).toBeGreaterThanOrEqual(1000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('TC02-4：第二次重放重建后不含第一次序列的旧文本片段（rAF 跨重试清理）', () => {
    vi.useFakeTimers();
    try {
      const env = createApplierDeps();
      const applier = createStreamEventApplier({
        deps: env.deps,
        assistantId: applierAssistantId,
        persist: env.persist,
        source: 'replay',
        // 挂起 rAF 真实保留：第一批帧的刷新回调保持挂起（不立即执行），模拟跨重试残留
        scheduleFlush: (cb) => {
          pendingFlushes.push(cb);
          return () => {
            pendingFlushes = pendingFlushes.filter((x) => x !== cb);
          };
        },
      });
      let pendingFlushes: Array<() => void> = [];
      applier.handlers.onRunAttached?.('run-1', true);
      applier.handlers.onChunk?.('第一轮的旧文本');
      expect(pendingFlushes.length).toBeGreaterThan(0); // 前置：确实存在挂起 rAF
      // 第二次重放：同 runId 再次重建（resetFlush/onRunAttached 都必须取消挂起回调）
      applier.resetFlush();
      applier.handlers.onRunAttached?.('run-1', true);
      applier.handlers.onChunk?.('第二轮的新文本');
      applier.finalize({ kind: 'done' });
      // 若清理失效，残留回调会把第一轮旧文本覆写回重建消息
      const m = env.getMessages().find((x) => x.id === applierAssistantId)!;
      expect(m.content).toBe('第二轮的新文本');
      expect(m.content.includes('第一轮的旧文本')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('TC04-1：三种重放非正常终态各自消息条数为 1 且带对应标记', () => {
    const cases: Array<{ fact: Parameters<ReturnType<typeof createStreamEventApplier>['finalize']>[0]; flag: keyof Message }> = [
      { fact: { kind: 'unavailable' }, flag: 'runUnavailable' },
      { fact: { kind: 'aborted' }, flag: 'stopped' },
      { fact: { kind: 'reconnect-failed' }, flag: 'runReconnectFailed' },
    ];
    for (const { fact, flag } of cases) {
      const env = createApplierDeps();
      const applier = createStreamEventApplier({
        deps: env.deps,
        assistantId: applierAssistantId,
        persist: env.persist,
        source: 'replay',
      });
      seedApplierState(env.deps);
      applier.finalize(fact);
      const list = env.getMessages().filter((x) => x.id === applierAssistantId);
      expect(list).toHaveLength(1);
      expect(Boolean(list[0][flag])).toBe(true);
      expect(list[0].content).toBe('半截正文');
    }
  });

  it('TC05-1：契约事件样本不含 seq / 时间戳 / runId（run_attached 既有 runId 除外）', () => {
    const samples: Array<Record<string, unknown>> = [
      { type: 'text-delta', text: '正文' },
      { type: 'reasoning-delta', text: '思考' },
      { type: 'tool_call', call: { id: 'c1', name: 'web_fetch', argsSummary: '' } },
      { type: 'tool_result', callId: 'c1', name: 'web_fetch', status: 'success', summary: 'ok' },
      { type: 'plan_created', plan: { id: 'p1', title: '任务', steps: [] } },
      { type: 'stream_end', outcome: 'success', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimated: false } },
    ];
    for (const sample of samples) {
      expect(Object.keys(sample)).not.toContain('seq');
      expect(Object.keys(sample)).not.toContain('timestamp');
      expect(Object.keys(sample)).not.toContain('createdAt');
      expect(Object.keys(sample)).not.toContain('runId');
    }
    // run_attached 是本特性前既有的事件，其 runId 字段属契约本身，不算新增
    const attached = { type: 'run_attached', runId: 'r1', resumed: false };
    expect(Object.keys(attached).sort()).toEqual(['resumed', 'runId', 'type']);
  });

  it('TC05-5：普通对话实时路径终态不产生 runPending（不被 Attach 重连状态机波及）', async () => {
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"text-delta","text":"普通回复"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );
    const messages = makeMessages();
    const deps = createDeps(messages);
    const result = await runChatStreamSession(deps, assistantId, requestBody());
    expect(result).toBe('sent');
    const m = messages.find((x) => x.id === assistantId)!;
    expect(m.content).toBe('普通回复');
    expect(m.isStreaming).toBe(false);
    expect(m.runPending).not.toBe(true);
    expect(m.runReconnectFailed).not.toBe(true);
    expect(m.deliveryState).toBe('complete');
  });

  it('工单 02：stream_end(outcome: partial) 保留已收正文并标记 deliveryState=incomplete，不自动重发', async () => {
    mockedAuthFetch.mockClear();
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"text-delta","text":"部分交付正文"}\n\n',
        'data: {"type":"stream_end","outcome":"partial","usage":{"inputTokens":5,"outputTokens":10,"totalTokens":15,"estimated":false}}\n\n',
      ])
    );
    const messages = makeMessages();
    const deps = createDeps(messages);
    const result = await runChatStreamSession(deps, assistantId, requestBody());

    expect(result).toBe('sent');
    expect(mockedAuthFetch).toHaveBeenCalledTimes(1);
    const m = messages.find((x) => x.id === assistantId)!;
    expect(m.content).toBe('部分交付正文');
    expect(m.isStreaming).toBe(false);
    expect(m.deliveryState).toBe('incomplete');
    expect(m.usage?.totalTokens).toBe(15);
  });

  it('工单 02：EOF 缺 stream_end 截断保留已收正文并标记 deliveryState=incomplete，不自动重发', async () => {
    mockedAuthFetch.mockClear();
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"text-delta","text":"断流前已收文字"}\n\n',
      ])
    );
    const messages = makeMessages();
    const deps = createDeps(messages);
    const result = await runChatStreamSession(deps, assistantId, requestBody());

    expect(result).toBe('failed');
    expect(mockedAuthFetch).toHaveBeenCalledTimes(1);
    const m = messages.find((x) => x.id === assistantId)!;
    expect(m.content).toBe('断流前已收文字');
    expect(m.isStreaming).toBe(false);
    expect(m.deliveryState).toBe('incomplete');
  });

  it('工单 02：服务端显式 stream_end(outcome: stopped) 标记 deliveryState=stopped', async () => {
    mockedAuthFetch.mockClear();
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"text-delta","text":"已停正文"}\n\n',
        'data: {"type":"stream_end","outcome":"stopped","error":"已停止"}\n\n',
      ])
    );
    const messages = makeMessages();
    const deps = createDeps(messages);
    const result = await runChatStreamSession(deps, assistantId, requestBody());

    expect(result).toBe('aborted');
    const m = messages.find((x) => x.id === assistantId)!;
    expect(m.content).toBe('已停正文');
    expect(m.isStreaming).toBe(false);
    expect(m.stopped).toBe(true);
    expect(m.stopUnconfirmed).toBe(false);
    expect(m.deliveryState).toBe('stopped');
  });

  it('工单 02：本地 AbortError 收尾且未收到服务端确认时标记 deliveryState=stop_requested', async () => {
    mockedAuthFetch.mockClear();
    mockedAuthFetch.mockResolvedValue(
      abortedSseResponse('data: {"type":"text-delta","text":"本地停止前正文"}\n\n')
    );
    const messages = makeMessages();
    const deps = createDeps(messages);
    const result = await runChatStreamSession(deps, assistantId, requestBody());

    expect(result).toBe('aborted');
    const m = messages.find((x) => x.id === assistantId)!;
    expect(m.content).toBe('本地停止前正文');
    expect(m.isStreaming).toBe(false);
    expect(m.stopped).toBe(true);
    expect(m.deliveryState).toBe('stop_requested');
  });
});

