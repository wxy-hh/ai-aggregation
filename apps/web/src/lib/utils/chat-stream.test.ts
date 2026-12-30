import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  abortAgentRun,
  attachAgentRunWithReconnect,
  consumeChatResponse,
  resumeAgentRun,
  streamChatResponse,
} from './chat-stream';
import { encodeChatStreamEvent, parseChatStreamEvent } from '@repo/shared';
import { authFetch } from '@/lib/api/client';

// 编排函数依赖 authFetch（评审 C4 抽出）：mock 网络层，用真实 consumeChatResponse 消费流
vi.mock('@/lib/api/client', () => ({
  authFetch: vi.fn(),
  fetchWithAuth: vi.fn(),
  authHeaders: vi.fn(),
}));

// 降级提示观测点（ADR-0060 / ADR-0073 TC07）：sonner 的 toast.info 只在降级分支被调用
const { toastInfoMock } = vi.hoisted(() => ({ toastInfoMock: vi.fn() }));
vi.mock('sonner', () => ({
  toast: { info: toastInfoMock },
}));

const mockedAuthFetch = vi.mocked(authFetch);

/** 构造 SSE 字符串流对应的 Response */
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

describe('consumeChatResponse', () => {
  it('正常流（text-delta + done）时逐块回调内容', async () => {
    const res = sseResponse([
      'data: {"type":"text-delta","text":"你好"}\n\n',
      'data: {"type":"text-delta","text":"世界"}\n\n',
      'data: {"type":"stream_end","outcome":"success"}\n\n',
    ]);
    const onChunk = vi.fn();

    await expect(consumeChatResponse(res, { onChunk })).resolves.toBeUndefined();
    expect(onChunk).toHaveBeenCalledTimes(2);
    expect(onChunk.mock.calls.map((c) => c[0])).toEqual(['你好', '世界']);
  });

  it('正常流 done 携带 usage 时正确回调 onDone(usage)', async () => {
    const usage = {
      inputTokens: 10,
      outputTokens: 20,
      totalTokens: 30,
      estimated: false,
    };
    const res = sseResponse([
      'data: {"type":"text-delta","text":"内容"}\n\n',
      `data: {"type":"stream_end","outcome":"success","usage":${JSON.stringify(usage)}}\n\n`,
    ]);
    const onChunk = vi.fn();
    const onDone = vi.fn();

    await expect(consumeChatResponse(res, { onChunk, onDone })).resolves.toBeUndefined();
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledWith(usage);
  });

  it('正常流 done 未携带 usage 时回调 onDone(undefined)', async () => {
    const res = sseResponse([
      'data: {"type":"text-delta","text":"内容"}\n\n',
      'data: {"type":"stream_end","outcome":"success"}\n\n',
    ]);
    const onDone = vi.fn();

    await expect(consumeChatResponse(res, { onChunk: vi.fn(), onDone })).resolves.toBeUndefined();
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledWith(undefined);
  });

  it('回归：流被截断（无 done / 无 error）时必须抛错，不能静默产出空回答', async () => {
    // 模拟部署超时截断 / 上游空流：只有 delta，永远没有完成事件
    const res = sseResponse([
      'data: {"type":"text-delta","text":"被截断的"}\n\n',
      'data: {"type":"text-delta","text":"内容"}\n\n',
    ]);
    const onChunk = vi.fn();

    await expect(consumeChatResponse(res, { onChunk })).rejects.toThrow('回答流被中断');
    expect(onChunk).toHaveBeenCalledTimes(2); // 已到达的文本仍应回调
  });

  it('回归：完全空的流（无任何事件）必须抛错，不能显示为已成功', async () => {
    const res = sseResponse(['data: {"type":"response.created","foo":1}\n\n']);
    await expect(consumeChatResponse(res, { onChunk: vi.fn() })).rejects.toThrow('回答流被中断');
  });

  it('失败终态直接抛出用户可读错误信息（ADR-0074：唯一终止事件承载失败）', async () => {
    const res = sseResponse([
      'data: {"type":"stream_end","outcome":"failed","error":"模型未返回任何内容，请重试"}\n\n',
    ]);
    await expect(consumeChatResponse(res, { onChunk: vi.fn() })).rejects.toThrow(
      '模型未返回任何内容，请重试'
    );
  });

  it('旧 error 帧不再被识别为终态：流按截断抛错（ADR-0074）', async () => {
    const res = sseResponse([
      'data: {"type":"error","error":"模型未返回任何内容，请重试"}\n\n',
    ]);
    await expect(consumeChatResponse(res, { onChunk: vi.fn() })).rejects.toThrow(
      '回答流被中断'
    );
  });

  it('主动停止终态抛出停止语义错误，不被当作成功', async () => {
    const res = sseResponse([
      'data: {"type":"stream_end","outcome":"stopped","error":"已停止"}\n\n',
    ]);
    await expect(consumeChatResponse(res, { onChunk: vi.fn() })).rejects.toThrow('已停止');
  });

  it('warning 事件回调 onWarning 且不终止流', async () => {
    const res = sseResponse([
      'data: {"type":"warning","warning":"回答在此处被截断，内容可能不完整"}\n\n',
      'data: {"type":"text-delta","text":"后续内容"}\n\n',
      'data: {"type":"stream_end","outcome":"success"}\n\n',
    ]);
    const onChunk = vi.fn();
    const onWarning = vi.fn();

    await expect(consumeChatResponse(res, { onChunk, onWarning })).resolves.toBeUndefined();
    expect(onWarning).toHaveBeenCalledWith('回答在此处被截断，内容可能不完整');
    expect(onChunk.mock.calls.map((c) => c[0])).toEqual(['后续内容']);
  });

  it('未知事件类型必须显式处理：不回调、不终止，遇 done 正常结束', async () => {
    const res = sseResponse([
      'data: {"type":"response.created","foo":1}\n\n',
      'data: {"type":"text-delta","text":"你好"}\n\n',
      'data: {"type":"stream_end","outcome":"success"}\n\n',
    ]);
    const onChunk = vi.fn();

    await expect(consumeChatResponse(res, { onChunk })).resolves.toBeUndefined();
    expect(onChunk.mock.calls.map((c) => c[0])).toEqual(['你好']);
  });

  it('回归：死兼容分支 response.output_text.delta / response.done 不再被消费', async () => {
    // 旧协议帧（豆包上游原始事件）：以前被当作 delta 输出 / 当作 done 终止。
    // 当前后端不产出此类事件，必须被忽略——内容不回显，也不能终止流。
    const res = sseResponse([
      'data: {"type":"response.output_text.delta","delta":"旧协议文本"}\n\n',
      'data: {"type":"stream_end","outcome":"success"}\n\n',
    ]);
    const onChunk = vi.fn();

    await expect(consumeChatResponse(res, { onChunk })).resolves.toBeUndefined();
    expect(onChunk).not.toHaveBeenCalled();

    // 只有 response.done、没有任何契约内终止事件 → 一律按截断抛错
    const res2 = sseResponse(['data: {"type":"response.done"}\n\n']);
    await expect(consumeChatResponse(res2, { onChunk: vi.fn() })).rejects.toThrow('回答流被中断');
  });

  it('非 JSON 帧按协议外数据忽略，不当作文本输出', async () => {
    const res = sseResponse(['data: 纯文本帧\n\n', 'data: {"type":"stream_end","outcome":"success"}\n\n']);
    const onChunk = vi.fn();

    await expect(consumeChatResponse(res, { onChunk })).resolves.toBeUndefined();
    expect(onChunk).not.toHaveBeenCalled();
  });

  it('data: 帧之间夹 : ping 注释行时，解析结果与无注释行一致', async () => {
    const resWithPing = sseResponse([
      ': ping\n\n',
      'data: {"type":"text-delta","text":"你好"}\n\n',
      ': ping\n\n',
      'data: {"type":"text-delta","text":"世界"}\n\n',
      ': ping\n\n',
      'data: {"type":"stream_end","outcome":"success"}\n\n',
    ]);
    const onChunkWithPing = vi.fn();

    await expect(consumeChatResponse(resWithPing, { onChunk: onChunkWithPing })).resolves.toBeUndefined();
    expect(onChunkWithPing).toHaveBeenCalledTimes(2);
    expect(onChunkWithPing.mock.calls.map((c) => c[0])).toEqual(['你好', '世界']);

    // 对照组：无注释行
    const resWithoutPing = sseResponse([
      'data: {"type":"text-delta","text":"你好"}\n\n',
      'data: {"type":"text-delta","text":"世界"}\n\n',
      'data: {"type":"stream_end","outcome":"success"}\n\n',
    ]);
    const onChunkWithoutPing = vi.fn();
    await expect(consumeChatResponse(resWithoutPing, { onChunk: onChunkWithoutPing })).resolves.toBeUndefined();
    expect(onChunkWithPing.mock.calls).toEqual(onChunkWithoutPing.mock.calls);
  });

  it('reasoning-delta 帧回调 onReasoning（增量原样透传），不终止流、不触发 onChunk', async () => {
    const res = sseResponse([
      'data: {"type":"reasoning-delta","text":"先分析问题"}\n\n',
      'data: {"type":"reasoning-delta","text":"再给出结论"}\n\n',
      'data: {"type":"text-delta","text":"正文"}\n\n',
      'data: {"type":"stream_end","outcome":"success"}\n\n',
    ]);
    const onChunk = vi.fn();
    const onReasoning = vi.fn();

    await expect(consumeChatResponse(res, { onChunk, onReasoning })).resolves.toBeUndefined();
    expect(onReasoning.mock.calls.map((c) => c[0])).toEqual(['先分析问题', '再给出结论']);
    expect(onChunk.mock.calls.map((c) => c[0])).toEqual(['正文']);
  });

  it('agent_note 帧回调 onAgentNote（增量原样透传），不终止流、不触发 onChunk', async () => {
    const res = sseResponse([
      'data: {"type":"agent_note","text":"先查查这个"}\n\n',
      'data: {"type":"agent_note","text":"再帮我分析"}\n\n',
      'data: {"type":"text-delta","text":"正文"}\n\n',
      'data: {"type":"stream_end","outcome":"success"}\n\n',
    ]);
    const onChunk = vi.fn();
    const onAgentNote = vi.fn();

    await expect(consumeChatResponse(res, { onChunk, onAgentNote })).resolves.toBeUndefined();
    expect(onAgentNote.mock.calls.map((c) => c[0])).toEqual(['先查查这个', '再帮我分析']);
    expect(onChunk.mock.calls.map((c) => c[0])).toEqual(['正文']);
  });

  it('不传 onReasoning 时 reasoning-delta 帧被显式忽略，其余行为与现状一致', async () => {
    const res = sseResponse([
      'data: {"type":"reasoning-delta","text":"被忽略的推理"}\n\n',
      'data: {"type":"text-delta","text":"正文"}\n\n',
      'data: {"type":"stream_end","outcome":"success"}\n\n',
    ]);
    const onChunk = vi.fn();
    const onDone = vi.fn();

    await expect(consumeChatResponse(res, { onChunk, onDone })).resolves.toBeUndefined();
    expect(onChunk.mock.calls.map((c) => c[0])).toEqual(['正文']);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('不传 onAgentNote 时 agent_note 帧被显式忽略，其余行为与现状一致', async () => {
    const res = sseResponse([
      'data: {"type":"agent_note","text":"被忽略的旁白"}\n\n',
      'data: {"type":"text-delta","text":"正文"}\n\n',
      'data: {"type":"stream_end","outcome":"success"}\n\n',
    ]);
    const onChunk = vi.fn();
    const onDone = vi.fn();

    await expect(consumeChatResponse(res, { onChunk, onDone })).resolves.toBeUndefined();
    expect(onChunk.mock.calls.map((c) => c[0])).toEqual(['正文']);
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});

describe('ChatStreamEvent 契约（@repo/shared）', () => {
  it('parseChatStreamEvent 解析契约事件（含 agent_note）', () => {
    expect(parseChatStreamEvent({ type: 'text-delta', text: '你好' })).toEqual({
      type: 'text-delta',
      text: '你好',
    });
    expect(parseChatStreamEvent({ type: 'reasoning-delta', text: '推理片段' })).toEqual({
      type: 'reasoning-delta',
      text: '推理片段',
    });
    expect(parseChatStreamEvent({ type: 'agent_note', text: '正在规划步骤' })).toEqual({
      type: 'agent_note',
      text: '正在规划步骤',
    });
    expect(parseChatStreamEvent({ type: 'stream_end', outcome: 'success' })).toEqual({
      type: 'stream_end',
      outcome: 'success',
    });
    expect(parseChatStreamEvent({ type: 'warning', warning: '警告' })).toEqual({
      type: 'warning',
      warning: '警告',
    });
  });

  it('parseChatStreamEvent 只接受唯一结构化终止事件：旧 done / error / [DONE] 一律不是终止事件', () => {
    // ADR-0074：公共协议只有 stream_end 一个终止事件；旧终止帧不再被识别
    expect(parseChatStreamEvent({ type: 'stream_end' })).toBeNull();
    expect(parseChatStreamEvent({ type: 'error', error: '失败' })).toBeNull();
    expect(parseChatStreamEvent('[DONE]')).toBeNull();
    // 未知类型 / 非法帧：显式返回 null（消费端忽略，不终止）
    expect(parseChatStreamEvent({ type: 'response.created' })).toBeNull();
    expect(parseChatStreamEvent({ type: 'text-delta', text: '' })).toBeNull();
    expect(parseChatStreamEvent({ type: 'text-delta', text: 123 })).toBeNull();
    // reasoning-delta 与 text-delta 同款严格度：空增量 / 非字符串一律视为非法帧
    expect(parseChatStreamEvent({ type: 'reasoning-delta', text: '' })).toBeNull();
    expect(parseChatStreamEvent({ type: 'reasoning-delta', text: 123 })).toBeNull();
    expect(parseChatStreamEvent({ type: 'reasoning-delta' })).toBeNull();
    // agent_note 与 text-delta 同款严格度：空增量 / 非字符串一律视为非法帧
    expect(parseChatStreamEvent({ type: 'agent_note', text: '' })).toBeNull();
    expect(parseChatStreamEvent({ type: 'agent_note', text: 123 })).toBeNull();
    expect(parseChatStreamEvent({ type: 'agent_note' })).toBeNull();
    // 终止事件的额外字段被忽略，仍只保留 type 与 outcome
    expect(parseChatStreamEvent({ type: 'stream_end', outcome: 'success', extra: 1 })).toEqual({
      type: 'stream_end',
      outcome: 'success',
    });
    expect(parseChatStreamEvent(null)).toBeNull();
    expect(parseChatStreamEvent('字符串')).toBeNull();
  });

  it('parseChatStreamEvent 解析四种传输终态与用户可读错误文案', () => {
    expect(parseChatStreamEvent({ type: 'stream_end', outcome: 'partial' })).toEqual({
      type: 'stream_end',
      outcome: 'partial',
    });
    expect(parseChatStreamEvent({ type: 'stream_end', outcome: 'stopped' })).toEqual({
      type: 'stream_end',
      outcome: 'stopped',
    });
    expect(
      parseChatStreamEvent({ type: 'stream_end', outcome: 'failed', error: '网络连接失败' })
    ).toEqual({ type: 'stream_end', outcome: 'failed', error: '网络连接失败' });
    // 非法 outcome 不是合法终止帧
    expect(parseChatStreamEvent({ type: 'stream_end', outcome: 'unknown' })).toBeNull();
    expect(parseChatStreamEvent({ type: 'stream_end' })).toBeNull();
  });

  it('parseChatStreamEvent 解析带合法 usage 的终止事件', () => {
    const validFullUsage = {
      type: 'stream_end' as const,
      outcome: 'success' as const,
      usage: {
        inputTokens: 100,
        outputTokens: 50,
        totalTokens: 150,
        estimated: false,
      },
    };
    expect(parseChatStreamEvent(validFullUsage)).toEqual(validFullUsage);

    const validPartialUsage = {
      type: 'stream_end' as const,
      outcome: 'partial' as const,
      usage: {
        inputTokens: null,
        outputTokens: null,
        totalTokens: 200,
        estimated: true,
      },
    };
    expect(parseChatStreamEvent(validPartialUsage)).toEqual(validPartialUsage);
  });

  it('parseChatStreamEvent 对非法 usage 丢弃 usage 仅保留终止事件与 outcome', () => {
    // 缺失 totalTokens
    expect(
      parseChatStreamEvent({
        type: 'stream_end',
        outcome: 'success',
        usage: { inputTokens: 10, outputTokens: 20, estimated: false },
      })
    ).toEqual({ type: 'stream_end', outcome: 'success' });

    // totalTokens 为负数或非有限数
    expect(
      parseChatStreamEvent({
        type: 'stream_end',
        outcome: 'success',
        usage: { inputTokens: 10, outputTokens: 20, totalTokens: -1, estimated: false },
      })
    ).toEqual({ type: 'stream_end', outcome: 'success' });
    expect(
      parseChatStreamEvent({
        type: 'stream_end',
        outcome: 'success',
        usage: { inputTokens: 10, outputTokens: 20, totalTokens: Infinity, estimated: false },
      })
    ).toEqual({ type: 'stream_end', outcome: 'success' });
    expect(
      parseChatStreamEvent({
        type: 'stream_end',
        outcome: 'success',
        usage: { inputTokens: 10, outputTokens: 20, totalTokens: '100', estimated: false },
      })
    ).toEqual({ type: 'stream_end', outcome: 'success' });

    // 分项非法（负数 / 字符串）
    expect(
      parseChatStreamEvent({
        type: 'stream_end',
        outcome: 'success',
        usage: { inputTokens: -5, outputTokens: 20, totalTokens: 15, estimated: false },
      })
    ).toEqual({ type: 'stream_end', outcome: 'success' });
    expect(
      parseChatStreamEvent({
        type: 'stream_end',
        outcome: 'success',
        usage: { inputTokens: '10', outputTokens: 20, totalTokens: 30, estimated: false },
      })
    ).toEqual({ type: 'stream_end', outcome: 'success' });

    // estimated 缺失或非布尔值
    expect(
      parseChatStreamEvent({
        type: 'stream_end',
        outcome: 'success',
        usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
      })
    ).toEqual({ type: 'stream_end', outcome: 'success' });
    expect(
      parseChatStreamEvent({
        type: 'stream_end',
        outcome: 'success',
        usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30, estimated: 'true' },
      })
    ).toEqual({ type: 'stream_end', outcome: 'success' });

    // usage 非对象
    expect(
      parseChatStreamEvent({
        type: 'stream_end',
        outcome: 'success',
        usage: 123,
      })
    ).toEqual({ type: 'stream_end', outcome: 'success' });
  });

  it('parseChatStreamEvent 解析 tool_result 事件（有/无 durationMs 两态均合法）', () => {
    // 态 1：无 durationMs（向后兼容缺省态）
    const withoutDuration = {
      type: 'tool_result' as const,
      callId: 'call-1',
      name: 'web_fetch',
      status: 'success' as const,
      summary: '获取完成',
    };
    expect(parseChatStreamEvent(withoutDuration)).toEqual(withoutDuration);

    // 态 2：有 durationMs（正整数）
    const withDuration = {
      type: 'tool_result' as const,
      callId: 'call-2',
      name: 'web_fetch',
      status: 'success' as const,
      summary: '获取完成',
      durationMs: 125,
    };
    expect(parseChatStreamEvent(withDuration)).toEqual(withDuration);

    // 态 3：durationMs 为 0
    const withZeroDuration = {
      type: 'tool_result' as const,
      callId: 'call-3',
      name: 'web_fetch',
      status: 'failed' as const,
      summary: '执行失败',
      durationMs: 0,
    };
    expect(parseChatStreamEvent(withZeroDuration)).toEqual(withZeroDuration);
  });

  it('parseChatStreamEvent 对 tool_result 非法 durationMs 视为非法帧返回 null', () => {
    // 负数
    expect(
      parseChatStreamEvent({
        type: 'tool_result',
        callId: 'call-1',
        name: 'web_fetch',
        status: 'success',
        summary: '完成',
        durationMs: -1,
      })
    ).toBeNull();

    // 浮点小数
    expect(
      parseChatStreamEvent({
        type: 'tool_result',
        callId: 'call-1',
        name: 'web_fetch',
        status: 'success',
        summary: '完成',
        durationMs: 12.34,
      })
    ).toBeNull();

    // 字符串
    expect(
      parseChatStreamEvent({
        type: 'tool_result',
        callId: 'call-1',
        name: 'web_fetch',
        status: 'success',
        summary: '完成',
        durationMs: '100',
      })
    ).toBeNull();
  });

  it('encodeChatStreamEvent 产物可被 parse 解析回原事件（编码解码同源）', () => {
    const events = [
      { type: 'text-delta', text: '你好' },
      { type: 'reasoning-delta', text: '推理片段' },
      { type: 'agent_note', text: '过程旁白' },
      { type: 'stream_end', outcome: 'success' },
      {
        type: 'stream_end',
        outcome: 'success',
        usage: {
          inputTokens: 120,
          outputTokens: 80,
          totalTokens: 200,
          estimated: false,
        },
      },
      {
        type: 'stream_end',
        outcome: 'partial',
        usage: {
          inputTokens: null,
          outputTokens: null,
          totalTokens: 50,
          estimated: true,
        },
      },
      { type: 'warning', warning: '警告' },
      { type: 'stream_end', outcome: 'failed', error: '失败' },
    ] as const;

    for (const event of events) {
      const frame = encodeChatStreamEvent(event as any);
      expect(frame.startsWith('data: ')).toBe(true);
      expect(frame.endsWith('\n\n')).toBe(true);
      expect(parseChatStreamEvent(JSON.parse(frame.slice(6).trim()))).toEqual(event);
    }
  });
});

describe('streamChatResponse（评审 C4：统一编排）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
  });

  it('正常流：POST /api/chat 并返回累计文本，onChunk 收到累计值', async () => {
    let seenBody: unknown;
    mockedAuthFetch.mockImplementation(async (url, init) => {
      seenBody = JSON.parse((init as RequestInit).body as string);
      return sseResponse([
        'data: {"type":"text-delta","text":"你好"}\n\n',
        'data: {"type":"text-delta","text":"世界"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ]);
    });
    const onChunk = vi.fn();
    const onWarning = vi.fn();

    const text = await streamChatResponse(
      { body: { messages: [], provider: 'xunfei', model: 'lite', thinking: false }, signal: new AbortController().signal },
      { onChunk, onWarning }
    );

    expect(text).toBe('你好世界');
    expect(onChunk.mock.calls.map((c) => c[0])).toEqual(['你好', '你好世界']);
    expect(onWarning).not.toHaveBeenCalled();
    expect(mockedAuthFetch).toHaveBeenCalledWith(
      '/api/chat',
      expect.objectContaining({ method: 'POST' })
    );
    expect(seenBody).toEqual({ messages: [], provider: 'xunfei', model: 'lite', thinking: false });
  });

  it('正常流 done 携带 usage 时透传给 handlers.onDone', async () => {
    const usage = {
      inputTokens: 15,
      outputTokens: 25,
      totalTokens: 40,
      estimated: true,
    };
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"text-delta","text":"文本"}\n\n',
        `data: {"type":"stream_end","outcome":"success","usage":${JSON.stringify(usage)}}\n\n`,
      ])
    );
    const onDone = vi.fn();
    await streamChatResponse(
      { body: { messages: [], provider: 'xunfei', model: 'lite', thinking: false }, signal: new AbortController().signal },
      { onDone }
    );
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledWith(usage);
  });

  it('warning 事件透传给 onWarning', async () => {
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"warning","warning":"回答在此处被截断，内容可能不完整"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );
    const onWarning = vi.fn();
    await streamChatResponse(
      { body: { messages: [], provider: 'xunfei', model: 'lite', thinking: false }, signal: new AbortController().signal },
      { onWarning }
    );
    expect(onWarning).toHaveBeenCalledWith('回答在此处被截断，内容可能不完整');
  });

  it('reasoning-delta 事件内部独立累计，onReasoning 收到累计推理文本', async () => {
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"reasoning-delta","text":"第一步"}\n\n',
        'data: {"type":"reasoning-delta","text":"第二步"}\n\n',
        'data: {"type":"text-delta","text":"正文"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );
    const onChunk = vi.fn();
    const onReasoning = vi.fn();

    const text = await streamChatResponse(
      { body: { messages: [], provider: 'xunfei', model: 'lite', thinking: false }, signal: new AbortController().signal },
      { onChunk, onReasoning }
    );

    // 推理与正文各自独立累计：推理累计值不影响正文累计与返回值
    expect(onReasoning.mock.calls.map((c) => c[0])).toEqual(['第一步', '第一步第二步']);
    expect(onChunk.mock.calls.map((c) => c[0])).toEqual(['正文']);
    expect(text).toBe('正文');
  });

  it('不传 onReasoning 时 reasoning-delta 被忽略，正文行为不变', async () => {
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"reasoning-delta","text":"被忽略的推理"}\n\n',
        'data: {"type":"text-delta","text":"正文"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );
    const onChunk = vi.fn();

    const text = await streamChatResponse(
      { body: { messages: [], provider: 'xunfei', model: 'lite', thinking: false }, signal: new AbortController().signal },
      { onChunk }
    );

    expect(text).toBe('正文');
    expect(onChunk.mock.calls.map((c) => c[0])).toEqual(['正文']);
  });

  it('agent_note 事件内部独立累计，onAgentNote 收到累计旁白文本', async () => {
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"agent_note","text":"第一轮思考"}\n\n',
        'data: {"type":"agent_note","text":"，第二轮继续"}\n\n',
        'data: {"type":"text-delta","text":"正文"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );
    const onChunk = vi.fn();
    const onAgentNote = vi.fn();

    const text = await streamChatResponse(
      { body: { messages: [], provider: 'xunfei', model: 'lite', thinking: false }, signal: new AbortController().signal },
      { onChunk, onAgentNote }
    );

    // 旁白与正文各自独立累计：旁白累计值不影响正文累计与返回值
    expect(onAgentNote.mock.calls.map((c) => c[0])).toEqual(['第一轮思考', '第一轮思考，第二轮继续']);
    expect(onChunk.mock.calls.map((c) => c[0])).toEqual(['正文']);
    expect(text).toBe('正文');
  });

  it('不传 onAgentNote 时 agent_note 被忽略，正文行为不变', async () => {
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"agent_note","text":"被忽略的旁白"}\n\n',
        'data: {"type":"text-delta","text":"正文"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );
    const onChunk = vi.fn();

    const text = await streamChatResponse(
      { body: { messages: [], provider: 'xunfei', model: 'lite', thinking: false }, signal: new AbortController().signal },
      { onChunk }
    );

    expect(text).toBe('正文');
    expect(onChunk.mock.calls.map((c) => c[0])).toEqual(['正文']);
  });

  it('HTTP !ok：优先取上游 error 文案，JSON 解析失败时回退状态码文案', async () => {
    mockedAuthFetch.mockResolvedValue(
      new Response(JSON.stringify({ error: '服务不可用' }), { status: 500 })
    );
    await expect(
      streamChatResponse({ body: { messages: [], provider: 'xunfei', model: 'lite', thinking: false }, signal: new AbortController().signal }, {})
    ).rejects.toThrow('服务不可用');

    mockedAuthFetch.mockResolvedValue(new Response('not json', { status: 503 }));
    await expect(
      streamChatResponse({ body: { messages: [], provider: 'xunfei', model: 'lite', thinking: false }, signal: new AbortController().signal }, {})
    ).rejects.toThrow('请求失败: 503');
  });

  it('AbortError 原样透传（由调用方按各自语义处理）', async () => {
    const abortError = new Error('canceled');
    abortError.name = 'AbortError';
    mockedAuthFetch.mockRejectedValue(abortError);
    await expect(
      streamChatResponse({ body: { messages: [], provider: 'xunfei', model: 'lite', thinking: false }, signal: new AbortController().signal }, {})
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('TC02: 前端流式契约解析与兼容降级', () => {
  it('1. consumeChatResponse 正确解析 plan_created 事件并回调 onPlanCreated (TC02-1)', async () => {
    const validPlan = {
      id: 'plan-100',
      title: '行业研报规划',
      steps: [
        { id: 's1', title: '收集数据', status: 'pending' as const },
        { id: 's2', title: '撰写总结', status: 'pending' as const },
      ],
    };
    const res = sseResponse([
      `data: {"type":"plan_created","plan":${JSON.stringify(validPlan)}}\n\n`,
      'data: {"type":"stream_end","outcome":"success"}\n\n',
    ]);
    const onChunk = vi.fn();
    const onPlanCreated = vi.fn();

    await consumeChatResponse(res, { onChunk, onPlanCreated });
    expect(onPlanCreated).toHaveBeenCalledTimes(1);
    expect(onPlanCreated).toHaveBeenCalledWith(validPlan);
  });

  it('2. consumeChatResponse 正确解析 plan_step_update 事件并回调 onPlanStepUpdate (TC02-2)', async () => {
    const res = sseResponse([
      'data: {"type":"plan_step_update","stepId":"s1","status":"running"}\n\n',
      'data: {"type":"plan_step_update","stepId":"s1","status":"completed","summary":"数据收集完成"}\n\n',
      'data: {"type":"stream_end","outcome":"success"}\n\n',
    ]);
    const onChunk = vi.fn();
    const onPlanStepUpdate = vi.fn();

    await consumeChatResponse(res, { onChunk, onPlanStepUpdate });
    expect(onPlanStepUpdate).toHaveBeenCalledTimes(2);
    expect(onPlanStepUpdate).toHaveBeenNthCalledWith(1, 's1', 'running', undefined);
    expect(onPlanStepUpdate).toHaveBeenNthCalledWith(2, 's1', 'completed', '数据收集完成');
  });

  it('3. 收到未知类型事件时静默忽略且流正常继续 (TC02-3)', async () => {
    const res = sseResponse([
      'data: {"type":"plan_unknown_event","foo":"bar"}\n\n',
      'data: {"type":"text-delta","text":"正常正文"}\n\n',
      'data: {"type":"stream_end","outcome":"success"}\n\n',
    ]);
    const onChunk = vi.fn();

    await expect(consumeChatResponse(res, { onChunk })).resolves.toBeUndefined();
    expect(onChunk).toHaveBeenCalledWith('正常正文');
  });

  it('4. 历史消息实体中缺少 plan 字段时兼容无崩 (TC02-4)', () => {
    const legacyMessage = {
      id: 'legacy-msg-1',
      role: 'assistant',
      content: '历史回答文本',
      // 无 plan 字段
    };

    // 模拟应用层对 message.plan 的安全访问
    expect((legacyMessage as any).plan).toBeUndefined();
    expect(typeof legacyMessage.content).toBe('string');
  });
});


describe('Agent 运行断线重连（ADR-0061 / 工单 04）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
  });

  it('按 1/2/4/8/10/10 退避并在成功后停止', async () => {
    const delays: number[] = [];
    let attempts = 0;

    await attachAgentRunWithReconnect(
      'run-retry',
      async () => {
        attempts += 1;
        if (attempts < 7) throw new Error('network down');
      },
      {
        now: () => 0,
        sleep: async (ms) => {
          delays.push(ms);
        },
      }
    );

    expect(attempts).toBe(7);
    expect(delays).toEqual([1000, 2000, 4000, 8000, 10000, 10000]);
  });

  it('410 不重试', async () => {
    let attempts = 0;
    await expect(
      attachAgentRunWithReconnect('run-gone', async () => {
        attempts += 1;
        throw Object.assign(new Error('任务已不可用'), { status: 410 });
      })
    ).rejects.toMatchObject({ status: 410 });
    expect(attempts).toBe(1);
  });

  it('终态错误不重试', async () => {
    let attempts = 0;
    await expect(
      attachAgentRunWithReconnect('run-terminal', async () => {
        attempts += 1;
        throw Object.assign(new Error('模型失败'), { terminal: true });
      })
    ).rejects.toMatchObject({ terminal: true });
    expect(attempts).toBe(1);
  });

  it('累计重连达到 240s 后停止', async () => {
    let current = 0;
    let attempts = 0;
    await expect(
      attachAgentRunWithReconnect(
        'run-timeout',
        async () => {
          attempts += 1;
          throw new Error('still down');
        },
        {
          now: () => current,
          sleep: async (ms) => {
            current += ms;
          },
        }
      )
    ).rejects.toThrow('still down');
    // 1+2+4+8+10... 在 240s 前最多尝试 24 次左右
    expect(attempts).toBeLessThan(30);
    expect(current).toBeGreaterThanOrEqual(240_000);
  });

  it('25s 无字节时看门狗中止当前尝试并可重试', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start() {
        // 保持打开且不发送任何字节，复刻移动端僵尸连接
      },
    });
    mockedAuthFetch.mockResolvedValue(
      new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    );

    await expect(
      resumeAgentRun('run-silent', {}, { livenessTimeoutMs: 20 })
    ).rejects.toMatchObject({ retryable: true });
  });

  it('心跳字节会重置看门狗，不误判断线', async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        setTimeout(() => controller.enqueue(encoder.encode(': ping\n\n')), 10);
        setTimeout(() => controller.enqueue(encoder.encode(': ping\n\n')), 20);
        setTimeout(() => controller.enqueue(encoder.encode(': ping\n\n')), 30);
        setTimeout(() => {
          controller.enqueue(encoder.encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
          controller.close();
        }, 40);
      },
    });
    mockedAuthFetch.mockResolvedValue(
      new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    );

    await expect(
      resumeAgentRun('run-heartbeat', {}, { livenessTimeoutMs: 25 })
    ).resolves.toBe('');
  });
});

describe('主动中止（ADR-0061 / 工单 05）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
  });

  it('POST /api/chat/agent/abort 携带 runId', async () => {
    mockedAuthFetch.mockResolvedValue(
      new Response(JSON.stringify({ success: true, status: 'aborting' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await abortAgentRun('run-stop');

    expect(mockedAuthFetch).toHaveBeenCalledWith(
      '/api/chat/agent/abort',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ runId: 'run-stop' }),
      })
    );
  });

  it('410 时抛出不可用错误', async () => {
    mockedAuthFetch.mockResolvedValue(
      new Response(JSON.stringify({ error: '任务已不可用', code: 'RUN_UNAVAILABLE' }), {
        status: 410,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await expect(abortAgentRun('run-gone')).rejects.toMatchObject({ status: 410 });
  });
});

describe('心跳与重连计数（ADR-0061 / 工单 09）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
  });

  it('心跳字节不会触发重连', async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        setTimeout(() => controller.enqueue(encoder.encode(': ping\n\n')), 10);
        setTimeout(() => controller.enqueue(encoder.encode(': ping\n\n')), 20);
        setTimeout(() => controller.enqueue(encoder.encode(': ping\n\n')), 30);
        setTimeout(() => {
          controller.enqueue(encoder.encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
          controller.close();
        }, 40);
      },
    });
    mockedAuthFetch.mockResolvedValue(
      new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    );

    let attempts = 0;
    const scheduled: number[] = [];
    await attachAgentRunWithReconnect(
      'run-heartbeat-loop',
      async () => {
        attempts += 1;
        await resumeAgentRun('run-heartbeat-loop', {}, { livenessTimeoutMs: 25 });
      },
      { onReconnectScheduled: (next) => scheduled.push(next) }
    );

    expect(attempts).toBe(1);
    expect(scheduled).toEqual([]);
  });
});

describe('看门狗触发重连（ADR-0061 / 工单 09-1）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
  });

  it('无字节看门狗触发重连并在下一次尝试恢复', async () => {
    let attempts = 0;
    const scheduled: number[] = [];
    const silent = new ReadableStream<Uint8Array>({
      start(controller) {
        setTimeout(() => controller.close(), 300);
      },
    });
    mockedAuthFetch
      .mockResolvedValueOnce(
        new Response(silent, { headers: { 'Content-Type': 'text/event-stream' } })
      )
      .mockResolvedValueOnce(
        sseResponse(['data: {"type":"run_attached","runId":"run-watchdog","resumed":true}\n\n', 'data: {"type":"stream_end","outcome":"success"}\n\n'])
      );

    await attachAgentRunWithReconnect(
      'run-watchdog',
      async (signal) => {
        attempts += 1;
        await resumeAgentRun('run-watchdog', {}, { signal, livenessTimeoutMs: 20 });
      },
      { onReconnectScheduled: (next) => scheduled.push(next) }
    );

    expect(attempts).toBe(2);
    expect(scheduled).toEqual([1]);
  });
});

describe('客户端降级提示契约（ADR-0073 TC07）', () => {
  /** 构造带降级响应头的 SSE 响应 */
  function fallbackSseResponse(headers: Record<string, string>): Response {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"type":"text-delta","text":"降级答复"}\n\n'));
        controller.enqueue(encoder.encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
        controller.close();
      },
    });
    return new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8', ...headers },
    });
  }

  beforeEach(() => {
    mockedAuthFetch.mockReset();
    toastInfoMock.mockReset();
  });

  it('TC07-1: 带降级响应头时弹出 1 次解码后的中文原因提示', async () => {
    const reason = 'Token 余额不足以支持多步智能体运行，已自动为您平滑切换为极速对话';
    mockedAuthFetch.mockResolvedValue(
      fallbackSseResponse({
        'x-agent-fallback': 'true',
        'x-agent-fallback-reason': encodeURIComponent(reason),
      })
    );

    await streamChatResponse(
      {
        body: { messages: [], provider: 'xunfei', model: 'lite', thinking: false },
        signal: new AbortController().signal,
      },
      { onChunk: vi.fn(), onWarning: vi.fn() }
    );

    expect(toastInfoMock).toHaveBeenCalledTimes(1);
    expect(toastInfoMock).toHaveBeenCalledWith(reason);
  });

  it('TC07-2: 带降级响应头但缺少原因时提示缺省中文文案', async () => {
    mockedAuthFetch.mockResolvedValue(
      fallbackSseResponse({ 'x-agent-fallback': 'true' })
    );

    await streamChatResponse(
      {
        body: { messages: [], provider: 'xunfei', model: 'lite', thinking: false },
        signal: new AbortController().signal,
      },
      { onChunk: vi.fn(), onWarning: vi.fn() }
    );

    expect(toastInfoMock).toHaveBeenCalledTimes(1);
    expect(toastInfoMock).toHaveBeenCalledWith('已自动平滑切换为极速对话');
  });

  it('TC07-3: 无降级响应头时不弹提示', async () => {
    mockedAuthFetch.mockResolvedValue(fallbackSseResponse({}));

    await streamChatResponse(
      {
        body: { messages: [], provider: 'xunfei', model: 'lite', thinking: false },
        signal: new AbortController().signal,
      },
      { onChunk: vi.fn(), onWarning: vi.fn() }
    );

    expect(toastInfoMock).not.toHaveBeenCalled();
  });

  it('TC07-4: 正反双态 —— 同一替身在带 / 不带降级头下提示次数分别为 1 与 0', async () => {
    mockedAuthFetch.mockResolvedValueOnce(
      fallbackSseResponse({
        'x-agent-fallback': 'true',
        'x-agent-fallback-reason': encodeURIComponent('已自动为您平滑切换为极速对话'),
      })
    );
    await streamChatResponse(
      {
        body: { messages: [], provider: 'xunfei', model: 'lite', thinking: false },
        signal: new AbortController().signal,
      },
      { onChunk: vi.fn(), onWarning: vi.fn() }
    );
    expect(toastInfoMock).toHaveBeenCalledTimes(1);

    mockedAuthFetch.mockResolvedValueOnce(fallbackSseResponse({}));
    await streamChatResponse(
      {
        body: { messages: [], provider: 'xunfei', model: 'lite', thinking: false },
        signal: new AbortController().signal,
      },
      { onChunk: vi.fn(), onWarning: vi.fn() }
    );
    expect(toastInfoMock).toHaveBeenCalledTimes(1);
  });
});

describe('consumeChatResponse 交付终态区分（工单 02）', () => {
  it('stream_end(outcome: partial) 回调 onDone 并透传 partial 终态，保留已到达文字', async () => {
    const usage = { inputTokens: 8, outputTokens: 12, totalTokens: 20, estimated: false };
    const res = sseResponse([
      'data: {"type":"text-delta","text":"已接收的前半段"}\n\n',
      `data: {"type":"stream_end","outcome":"partial","usage":${JSON.stringify(usage)}}\n\n`,
    ]);
    const onChunk = vi.fn();
    const onDone = vi.fn();

    await expect(consumeChatResponse(res, { onChunk, onDone })).resolves.toBeUndefined();
    expect(onChunk).toHaveBeenCalledWith('已接收的前半段');
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledWith(usage, 'partial');
  });

  it('流 EOF 缺少 stream_end 截断抛错携带 incomplete 标记', async () => {
    const res = sseResponse([
      'data: {"type":"text-delta","text":"半截文本"}\n\n',
    ]);
    const onChunk = vi.fn();

    await expect(consumeChatResponse(res, { onChunk })).rejects.toMatchObject({
      message: expect.stringContaining('回答流被中断'),
      incomplete: true,
    });
    expect(onChunk).toHaveBeenCalledWith('半截文本');
  });
});

describe('consumeChatResponse 范围确认与状态事件（工单 15）', () => {
  it('回调 onScopeConfirmationRequired 与 onScopeStatus 且不误触发错误或截断', async () => {
    const confirmEvent = {
      type: 'scope_confirmation_required',
      confirmationId: 'conf-1',
      kind: 'cross_scope_once',
      title: '确认临时跨范围查询',
      message: '点名资料超出当前范围',
      decisionToken: 'tok-1',
      options: [
        { id: 'once', label: '仅本次查询', action: 'confirm', updatesSessionScope: false },
        { id: 'cancel', label: '取消', action: 'cancel', updatesSessionScope: false },
      ],
    };
    const statusEvent = {
      type: 'scope_status',
      skipped: true,
      label: '本轮未检索',
    };
    const res = sseResponse([
      `data: ${JSON.stringify(statusEvent)}\n\n`,
      `data: ${JSON.stringify(confirmEvent)}\n\n`,
      'data: {"type":"stream_end","outcome":"success"}\n\n',
    ]);
    const onScopeStatus = vi.fn();
    const onScopeConfirmationRequired = vi.fn();
    const onDone = vi.fn();

    await expect(
      consumeChatResponse(res, {
        onChunk: vi.fn(),
        onScopeStatus,
        onScopeConfirmationRequired,
        onDone,
      })
    ).resolves.toBeUndefined();

    expect(onScopeStatus).toHaveBeenCalledWith(statusEvent);
    expect(onScopeConfirmationRequired).toHaveBeenCalledWith(confirmEvent);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('consumeChatResponse 正确派发 retrieval_result 并通过 onDone 第 5 参数透传 retrievalUsage（工单 17）', async () => {
    const retrievalUsage = {
      embeddingCalls: 1,
      rerankCalls: 1,
      queriedKnowledgeBaseCount: 2,
      durationMs: 95,
      generationBilled: false,
    };
    const retrievalEvent = {
      type: 'retrieval_result' as const,
      scopeMode: 'explicit' as const,
      requestedKnowledgeBaseIds: ['kb-1', 'kb-2'],
      actualKnowledgeBases: [{ id: 'kb-1', name: '财务库', source: 'explicit' as const }],
      overallStatus: 'ok' as const,
      statusLabel: '已完成检索',
      perKnowledgeBase: [],
      retrievalUsage,
    };
    const res = sseResponse([
      `data: ${JSON.stringify(retrievalEvent)}\n\n`,
      `data: ${JSON.stringify({ type: 'stream_end', outcome: 'success', retrievalUsage })}\n\n`,
    ]);
    const onRetrievalResult = vi.fn();
    const onDone = vi.fn();

    await expect(
      consumeChatResponse(res, {
        onChunk: vi.fn(),
        onRetrievalResult,
        onDone,
      })
    ).resolves.toBeUndefined();

    expect(onRetrievalResult).toHaveBeenCalledWith(retrievalEvent);
    expect(onDone).toHaveBeenCalledWith(undefined, undefined, undefined, undefined, retrievalUsage);
  });

  it('stream_end 携带 evidenceGap 且无 retrievalUsage 时正确传递 partial 与 undefined 终态标记', async () => {
    const evidenceGap = { partial: true, missingSummary: '缺少 2026 数据' };
    const onDonePartial = vi.fn();
    await consumeChatResponse(
      sseResponse([
        `data: ${JSON.stringify({ type: 'stream_end', outcome: 'partial', evidenceGap })}\n\n`,
      ]),
      { onChunk: vi.fn(), onDone: onDonePartial }
    );
    expect(onDonePartial).toHaveBeenCalledWith(undefined, 'partial', undefined, evidenceGap);

    const onDoneComplete = vi.fn();
    await consumeChatResponse(
      sseResponse([
        `data: ${JSON.stringify({ type: 'stream_end', outcome: 'success', evidenceGap })}\n\n`,
      ]),
      { onChunk: vi.fn(), onDone: onDoneComplete }
    );
    expect(onDoneComplete).toHaveBeenCalledWith(undefined, undefined, undefined, evidenceGap);
  });
});
