import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useChatStore, type Message } from './chat-store';
import type { Artifact } from '@repo/shared';
import { resetConversationPort, setConversationPort } from './conversation-port';
import { authFetch } from '@/lib/api/client';
import { checkAndWarnLowBalance } from '@/lib/billing/balance-warning';

// 网络层 mock：sendMessage 的编排（authFetch → !ok → SSE 消费）使用真实
// consumeChatResponse/streamChatResponse 执行，锁定三种返回语义与消息状态
// （评审 C4：此前 store 无测试）。
vi.mock('@/lib/api/client', () => ({
  authFetch: vi.fn(),
  fetchWithAuth: vi.fn(),
  authHeaders: vi.fn(),
}));

vi.mock('@/lib/billing/balance-warning', () => ({
  checkAndWarnLowBalance: vi.fn(),
}));

const mockedAuthFetch = vi.mocked(authFetch);
const mockedCheckAndWarnLowBalance = vi.mocked(checkAndWarnLowBalance);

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

/** 重置 store 到可发送状态（无激活对话，避免依赖事件总线） */
function resetState() {
  useChatStore.setState({
    messages: [],
    input: '你好',
    isLoading: false,
    error: null,
    provider: 'xunfei',
    model: undefined,
    activeConversationId: null,
    attachment: null,
  });
}

describe('useChatStore.sendMessage（评审 C4：编排语义）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
    mockedCheckAndWarnLowBalance.mockReset();
    resetState();
  });

  it('成功：返回 sent，assistant 消息含累计内容且 isStreaming 关闭', async () => {
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"text-delta","text":"你好"}\n\n',
        'data: {"type":"text-delta","text":"世界"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );

    const result = await useChatStore.getState().sendMessage();

    expect(result).toBe('sent');
    const { messages, isLoading, error } = useChatStore.getState();
    expect(messages).toHaveLength(2);
    expect(messages[1]).toMatchObject({
      role: 'assistant',
      content: '你好世界',
      isStreaming: false,
    });
    expect(isLoading).toBe(false);
    expect(error).toBeNull();
    expect(mockedCheckAndWarnLowBalance).toHaveBeenCalledTimes(1);
    expect(mockedCheckAndWarnLowBalance).toHaveBeenCalledWith(null);
  });

  it('成功携带 usage：assistant 消息中包含 usage 字段', async () => {
    const expectedUsage = {
      inputTokens: 10,
      outputTokens: 20,
      totalTokens: 30,
      estimated: false,
    };
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"text-delta","text":"回复"}\n\n',
        `data: {"type":"stream_end","outcome":"success","usage":${JSON.stringify(expectedUsage)}}\n\n`,
      ])
    );
    useChatStore.setState({ activeConversationId: 'conv-test-123' });

    const result = await useChatStore.getState().sendMessage();

    expect(result).toBe('sent');
    const { messages } = useChatStore.getState();
    expect(messages[1].usage).toEqual(expectedUsage);
    expect(mockedCheckAndWarnLowBalance).toHaveBeenCalledWith('conv-test-123');
  });

  it('实时路径收到服务端 stream_end(stopped) 且本端未点停止：按已停止收尾，不收敛为生成失败（ADR-0074）', async () => {
    // 响应注入：服务端明确停止终态（他端停止 / 本端 abort 标记丢失）
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"text-delta","text":"已生成部分"}\n\n',
        'data: {"type":"stream_end","outcome":"stopped","error":"已停止"}\n\n',
      ])
    );

    const result = await useChatStore.getState().sendMessage();

    expect(result).toBe('aborted');
    const { messages, error } = useChatStore.getState();
    const assistant = messages.find((m) => m.role === 'assistant');
    expect(assistant?.stopped).toBe(true);
    expect(assistant?.failed).not.toBe(true);
    expect(assistant?.isStreaming).toBe(false);
    expect(error).toBeNull();
  });

  it('实时路径收到服务端 stream_end(failed) 时仍按生成失败收尾（ADR-0074 反例）', async () => {
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"text-delta","text":"半截内容"}\n\n',
        'data: {"type":"stream_end","outcome":"failed","error":"上游异常"}\n\n',
      ])
    );

    const result = await useChatStore.getState().sendMessage();

    expect(result).toBe('failed');
    const { messages } = useChatStore.getState();
    const assistant = messages.find((m) => m.role === 'assistant');
    expect(assistant?.failed).toBe(true);
    expect(assistant?.stopped).not.toBe(true);
  });

  it('HTTP !ok：返回 failed，设置 error 并移除空的 assistant 消息，不触发预警', async () => {
    mockedAuthFetch.mockResolvedValue(
      new Response(JSON.stringify({ error: '额度不足' }), { status: 500 })
    );

    const result = await useChatStore.getState().sendMessage();

    expect(result).toBe('failed');
    const { messages, error, isLoading } = useChatStore.getState();
    expect(error?.message).toBe('额度不足');
    expect(messages).toHaveLength(1); // assistant 被移除，user 保留
    expect(messages[0].role).toBe('user');
    expect(isLoading).toBe(false);
    expect(mockedCheckAndWarnLowBalance).not.toHaveBeenCalled();
  });

  it('AbortError：返回 aborted，不设置 error，空内容的 assistant 消息被移除（空删有留），不触发预警', async () => {
    const abortError = new Error('canceled');
    abortError.name = 'AbortError';
    mockedAuthFetch.mockRejectedValue(abortError);

    const result = await useChatStore.getState().sendMessage();

    expect(result).toBe('aborted');
    const { messages, error, isLoading } = useChatStore.getState();
    expect(error).toBeNull();
    // 空内容中止：assistant 消息删除，仅保留用户消息
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe('user');
    expect(isLoading).toBe(false);
    expect(mockedCheckAndWarnLowBalance).not.toHaveBeenCalled();
  });
});

describe('useChatStore.sendMessage（推理流）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
    mockedCheckAndWarnLowBalance.mockReset();
    resetState();
  });

  it('成功携带推理流：assistant 消息持久化 reasoningContent 与 reasoningDurationMs', async () => {
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"reasoning-delta","text":"推理片段"}\n\n',
        'data: {"type":"text-delta","text":"正文"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );

    const result = await useChatStore.getState().sendMessage();

    expect(result).toBe('sent');
    const { messages } = useChatStore.getState();
    expect(messages).toHaveLength(2);
    expect(messages[1]).toMatchObject({
      role: 'assistant',
      content: '正文',
      reasoningContent: '推理片段',
      isStreaming: false,
    });
    expect(messages[1].reasoningDurationMs).toEqual(expect.any(Number));
  });

  it('推理中调用 stop()：仅推理非空也保留消息并标记 stopped，推理内容与时长定格写入', async () => {
    const encoder = new TextEncoder();
    mockedAuthFetch.mockImplementation(async (_url, init) => {
      const signal = (init as RequestInit).signal;
      // 流先吐出一帧推理增量后挂起，直到 signal abort 才以 AbortError 结束
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode('data: {"type":"reasoning-delta","text":"思考中"}\n\n')
          );
          signal?.addEventListener('abort', () => {
            const abortError = new Error('canceled');
            abortError.name = 'AbortError';
            controller.error(abortError);
          });
        },
      });
      return new Response(stream, {
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      });
    });

    const sendPromise = useChatStore.getState().sendMessage();
    // 等推理增量被消费并经合帧写入消息（rAF 不存在时回退 setTimeout 0）
    await vi.waitFor(() => {
      expect(useChatStore.getState().messages[1]?.reasoningContent).toBe('思考中');
    });

    useChatStore.getState().stop();
    const result = await sendPromise;

    expect(result).toBe('aborted');
    const { messages, error } = useChatStore.getState();
    expect(error).toBeNull();
    // 有留空删扩展：content 为空但 reasoningContent 非空 → 保留并标记 stopped
    const assistant = messages.find((m) => m.role === 'assistant');
    expect(assistant).toBeDefined();
    expect(assistant).toMatchObject({
      content: '',
      reasoningContent: '思考中',
      isStreaming: false,
      stopped: true,
    });
    expect(assistant?.reasoningDurationMs).toEqual(expect.any(Number));
    expect(mockedCheckAndWarnLowBalance).not.toHaveBeenCalled();
  });
});

describe('useChatStore.reload（重新生成守卫与行为）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
    mockedCheckAndWarnLowBalance.mockReset();
    resetState();
  });

  it('对非最后一轮的 user 消息调用 reload(msgId) → 状态不变、不发请求、console.warn 一次', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const initialMessages = [
      { id: 'user-1', role: 'user' as const, content: '第 1 轮提问' },
      { id: 'assistant-1', role: 'assistant' as const, content: '第 1 轮回答' },
      { id: 'user-2', role: 'user' as const, content: '第 2 轮提问' },
      { id: 'assistant-2', role: 'assistant' as const, content: '第 2 轮回答' },
    ];
    useChatStore.setState({
      activeConversationId: 'conv-multi-round',
      messages: initialMessages,
    });

    await useChatStore.getState().reload('user-1');

    expect(mockedAuthFetch).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      '[chat] 仅支持重新生成最后一轮回答，已忽略对历史轮次的请求'
    );
    const { messages, isLoading, error } = useChatStore.getState();
    expect(messages).toEqual(initialMessages);
    expect(isLoading).toBe(false);
    expect(error).toBeNull();
    warnSpy.mockRestore();
  });

  it('对最后一轮 user 消息 reload(msgId) → 正常截掉旧回答重新请求', async () => {
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"text-delta","text":"新第 2 轮回答"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );
    useChatStore.setState({
      activeConversationId: 'conv-multi-round',
      messages: [
        { id: 'user-1', role: 'user', content: '第 1 轮提问' },
        { id: 'assistant-1', role: 'assistant', content: '第 1 轮回答' },
        { id: 'user-2', role: 'user', content: '第 2 轮提问' },
        { id: 'assistant-2', role: 'assistant', content: '第 2 轮旧回答' },
      ],
    });

    await useChatStore.getState().reload('user-2');

    expect(mockedAuthFetch).toHaveBeenCalledTimes(1);
    const reloadBody = JSON.parse(mockedAuthFetch.mock.calls[0][1]?.body as string);
    expect(reloadBody.turnId).toBe('user-2');
    const { messages, isLoading, error } = useChatStore.getState();
    expect(messages).toHaveLength(4);
    expect(messages[0]).toMatchObject({ id: 'user-1', content: '第 1 轮提问' });
    expect(messages[1]).toMatchObject({ id: 'assistant-1', content: '第 1 轮回答' });
    expect(messages[2].role).toBe('user');
    expect(messages[2].content).toBe('第 2 轮提问');
    expect(messages[3]).toMatchObject({
      role: 'assistant',
      content: '新第 2 轮回答',
      isStreaming: false,
    });
    expect(isLoading).toBe(false);
    expect(error).toBeNull();
  });

  it('无参 reload() → 正常重新生成最后一轮并触发预警检查', async () => {
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"text-delta","text":"重新生成成功"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );
    useChatStore.setState({
      activeConversationId: 'conv-reload',
      messages: [
        { id: 'user-1', role: 'user', content: '原始问题' },
        { id: 'assistant-1', role: 'assistant', content: '旧回答' },
      ],
    });

    await useChatStore.getState().reload();

    expect(mockedAuthFetch).toHaveBeenCalledTimes(1);
    expect(mockedCheckAndWarnLowBalance).toHaveBeenCalledWith('conv-reload');
    const { messages } = useChatStore.getState();
    expect(messages).toHaveLength(2);
    expect(messages[1]).toMatchObject({
      role: 'assistant',
      content: '重新生成成功',
      isStreaming: false,
    });
  });

  it('无效调用：不存在的 msgId 或非 user 消息不触发请求且状态保持不变', async () => {
    const initialMessages = [
      { id: 'user-1', role: 'user' as const, content: '问题' },
      { id: 'assistant-1', role: 'assistant' as const, content: '回答' },
    ];
    useChatStore.setState({ messages: initialMessages });

    await useChatStore.getState().reload('non-existent');
    await useChatStore.getState().reload('assistant-1');

    expect(mockedAuthFetch).not.toHaveBeenCalled();
    expect(useChatStore.getState().messages).toEqual(initialMessages);
  });
});

describe('useChatStore.loadConversation（toolCalls 恢复清洗，B-9）', () => {
  beforeEach(() => {
    resetState();
  });

  it('残留的 running 中间态归一为 failed，终态记录原样保留', () => {
    useChatStore.getState().loadConversation(
      'conv-1',
      [
        { id: 'u1', role: 'user', content: '画一张猫' },
        {
          id: 'a1',
          role: 'assistant',
          content: '已生成',
          toolCalls: [
            // 刷新前来不及收到 tool_result 的进行中残留
            { id: 'c1', name: 'image_generate', argsSummary: '{}', status: 'running', resultSummary: '' },
            // 已有终态的记录不受影响
            { id: 'c2', name: 'web_fetch', argsSummary: '{}', status: 'success', resultSummary: '已抓取' },
          ],
        },
      ],
      'doubao',
      'doubao-seed-evolving'
    );

    const calls = useChatStore.getState().messages[1].toolCalls;
    expect(calls?.[0]).toMatchObject({ id: 'c1', status: 'failed', resultSummary: '执行未完成' });
    expect(calls?.[1]).toMatchObject({ id: 'c2', status: 'success', resultSummary: '已抓取' });
  });

  it('形状非法的 toolCalls 记录被 schema 过滤（持久化数据可被手工篡改）', () => {
    useChatStore.getState().loadConversation(
      'conv-2',
      [
        {
          id: 'a1',
          role: 'assistant',
          content: '回答',
          // 刻意构造非法形状（缺 name / 空 id / 枚举外 status）：模拟被篡改的持久化数据，
          // 静态类型此时恰是要绕过的对象（as never[] = 明知不匹配）
          toolCalls: [
            { id: 'c1', argsSummary: '{}', status: 'success', resultSummary: 'x' },
            { id: '', name: 'web_fetch', argsSummary: '{}', status: 'success', resultSummary: 'x' },
            { id: 'c3', name: 'web_fetch', argsSummary: '{}', status: 'hacked', resultSummary: 'x' },
            // 唯一合法记录保留
            { id: 'c4', name: 'web_fetch', argsSummary: '{}', status: 'failed', resultSummary: '失败' },
          ] as never[],
        },
      ],
      'doubao',
      'doubao-seed-evolving'
    );

    const calls = useChatStore.getState().messages[0].toolCalls;
    expect(calls).toHaveLength(1);
    expect(calls?.[0]).toMatchObject({ id: 'c4', status: 'failed' });
  });

  it('过程旁白（agentNotes）还原时被剥离，工具记录原样保留（spec D-二期-6：旁白属过程性内容）', () => {
    // 流式期间的会话落盘快照会带着旁白；刷新还原时剥离，
    // 但工具调用记录沿用一期 B-10 结构继续恢复
    useChatStore.getState().loadConversation(
      'conv-3',
      [
        {
          id: 'a1',
          role: 'assistant',
          content: '对比结果',
          toolCalls: [
            {
              id: 'c1',
              name: 'web_fetch',
              argsSummary: '{}',
              status: 'success',
              resultSummary: '已抓取',
            },
          ],
          agentNotes: [{ beforeCallIndex: 0, text: '先查 A' }],
        },
      ],
      'doubao',
      'doubao-seed-evolving'
    );

    const m = useChatStore.getState().messages[0];
    expect(m.agentNotes).toBeUndefined();
    expect(m.toolCalls).toHaveLength(1);
    expect(m.content).toBe('对比结果');
  });
});

describe('useChatStore.sendMessage（agent 过程旁白，二期）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
    mockedCheckAndWarnLowBalance.mockReset();
    resetState();
  });

  it('agent_note 进 agentNotes 并按到达时工具数锚定；正文只含收尾文本；旁白不入历史', async () => {
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"agent_note","text":"先查 A"}\n\n',
        'data: {"type":"tool_call","call":{"id":"c1","name":"web_fetch","argsSummary":"https://a.example.com"}}\n\n',
        'data: {"type":"tool_result","callId":"c1","name":"web_fetch","status":"success","summary":"已抓取 A"}\n\n',
        'data: {"type":"agent_note","text":"再查 B"}\n\n',
        'data: {"type":"tool_call","call":{"id":"c2","name":"web_fetch","argsSummary":"https://b.example.com"}}\n\n',
        'data: {"type":"tool_result","callId":"c2","name":"web_fetch","status":"success","summary":"已抓取 B"}\n\n',
        'data: {"type":"text-delta","text":"A 与 B 的对比结果"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );
    useChatStore.setState({ activeConversationId: 'conv-agent-notes' });
    // 通过假端口观察历史保存，锁定「旁白不写入历史持久化」（工单 04 验收口径）
    const savedItems: Array<{ messages: Array<Record<string, unknown>> }> = [];
    setConversationPort({
      saveMessages: () => {},
      saveToolOverrides: () => {},
      appendHistory: (item) =>
        savedItems.push(item as unknown as { messages: Array<Record<string, unknown>> }),
    });

    try {
      const result = await useChatStore.getState().sendMessage();

      expect(result).toBe('sent');
      const assistant = useChatStore.getState().messages[1];
      // 旁白进 agentNotes：第 1 条锚定在第 0 个工具前，第 2 条锚定在第 1 个工具前
      // （onAgentNote 回调为累计值口径，store 按已消费长度切出每轮增量）
      expect(assistant.agentNotes).toEqual([
        { beforeCallIndex: 0, text: '先查 A' },
        { beforeCallIndex: 1, text: '再查 B' },
      ]);
      // 正文只含收尾步文本，旁白不进正文
      expect(assistant.content).toBe('A 与 B 的对比结果');
      // 工具记录照常落终态（一期 B-10 不回归）
      expect(assistant.toolCalls).toHaveLength(2);
      expect(assistant.toolCalls?.[0]).toMatchObject({ id: 'c1', status: 'success' });
      expect(assistant.toolCalls?.[1]).toMatchObject({ id: 'c2', status: 'success' });

      // 历史拍平：保留工具记录、不携带旁白
      expect(savedItems).toHaveLength(1);
      const savedAssistant = savedItems[0].messages[1];
      expect(savedAssistant.toolCalls).toHaveLength(2);
      expect(savedAssistant).not.toHaveProperty('agentNotes');
      expect(savedAssistant.content).toBe('A 与 B 的对比结果');
    } finally {
      resetConversationPort();
    }
  });
});

describe('useChatStore.sendMessage（tool_result durationMs 耗时合并，工单 P0a-01）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
    mockedCheckAndWarnLowBalance.mockReset();
    resetState();
  });

  it('tool_result 带 durationMs 时记录获得该字段；不带时记录无该字段', async () => {
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"tool_call","call":{"id":"c1","name":"web_fetch","argsSummary":"url1"}}\n\n',
        'data: {"type":"tool_result","callId":"c1","name":"web_fetch","status":"success","summary":"抓取1完成","durationMs":240}\n\n',
        'data: {"type":"tool_call","call":{"id":"c2","name":"web_fetch","argsSummary":"url2"}}\n\n',
        'data: {"type":"tool_result","callId":"c2","name":"web_fetch","status":"success","summary":"抓取2完成"}\n\n',
        'data: {"type":"text-delta","text":"完成回答"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );

    const result = await useChatStore.getState().sendMessage();
    expect(result).toBe('sent');

    const assistant = useChatStore.getState().messages[1];
    expect(assistant.toolCalls).toHaveLength(2);

    const firstCall = assistant.toolCalls?.[0];
    const secondCall = assistant.toolCalls?.[1];

    expect(firstCall?.id).toBe('c1');
    expect(firstCall?.durationMs).toBe(240);

    expect(secondCall?.id).toBe('c2');
    expect(secondCall?.durationMs).toBeUndefined();
    expect('durationMs' in (secondCall ?? {})).toBe(false);
  });
});

describe('useChatStore 会话级工具临时启停覆盖 (toolOverrides · ADR-0014 / 工单 02)', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
    mockedCheckAndWarnLowBalance.mockReset();
    resetState();
  });

  it('setToolOverride 正确更新临时启停字典', () => {
    expect(useChatStore.getState().toolOverrides).toEqual({});

    useChatStore.getState().setToolOverride('image_generate', false);
    expect(useChatStore.getState().toolOverrides).toEqual({ image_generate: false });

    useChatStore.getState().setToolOverride('image_generate', true);
    expect(useChatStore.getState().toolOverrides).toEqual({ image_generate: true });
  });

  it('setToolOverride 变更一次：工具覆盖经会话端口落盘恰好一次', () => {
    // 通过假端口观察落盘调用，断言单次开关只产生一次持久化请求
    const savedOverrides: Array<{ id: string; overrides?: Record<string, boolean> }> = [];
    setConversationPort({
      saveMessages: () => {},
      saveToolOverrides: (id, overrides) => savedOverrides.push({ id, overrides }),
      appendHistory: () => {},
    });

    try {
      useChatStore.setState({ activeConversationId: 'conv-tools', toolOverrides: {} });
      useChatStore.getState().setToolOverride('web_search', false);

      expect(savedOverrides).toHaveLength(1);
      expect(savedOverrides[0]).toEqual({
        id: 'conv-tools',
        overrides: { web_search: false },
      });
    } finally {
      resetConversationPort();
    }
  });

  it('loadConversation 正确恢复消息列表、产物池、能力包及工具覆盖字典', () => {
    const mockMessages: Message[] = [
      { id: 'u1', role: 'user', content: '分析这份代码' },
      { id: 'a1', role: 'assistant', content: '这是分析结果' },
    ];
    const mockArtifacts: Artifact[] = [
      { id: 'art-1', type: 'code', title: '分析脚本', content: 'console.log(1)', status: 'complete' },
    ];

    useChatStore.getState().loadConversation(
      'conv-override-1',
      mockMessages,
      'doubao',
      'doubao-seed-evolving',
      'deep-research',
      { web_fetch: false, weather: true },
      mockArtifacts
    );

    const state = useChatStore.getState();
    expect(state.activeConversationId).toBe('conv-override-1');
    expect(state.messages).toEqual(mockMessages);
    expect(state.artifacts).toEqual(mockArtifacts);
    expect(state.activeArtifactId).toBe('art-1');
    expect(state.activeCapabilityPackKey).toBe('deep-research');
    expect(state.toolOverrides).toEqual({ web_fetch: false, weather: true });

    useChatStore.getState().reset();
    expect(useChatStore.getState().activeConversationId).toBeNull();
    expect(useChatStore.getState().messages).toEqual([]);
    expect(useChatStore.getState().artifacts).toEqual([]);
    expect(useChatStore.getState().activeCapabilityPackKey).toBeNull();
    expect(useChatStore.getState().toolOverrides).toEqual({});
  });

  it('sendMessage 请求体携带当前用户消息的 turnId', async () => {
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"text-delta","text":"收到"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );
    useChatStore.setState({ activeConversationId: 'conv-turn-send', input: '记住暗号' });

    await useChatStore.getState().sendMessage();

    const sentUserMessage = useChatStore.getState().messages[0];
    const body = JSON.parse(mockedAuthFetch.mock.calls[0][1]?.body as string);
    expect(body.turnId).toBe(sentUserMessage.id);
  });

  it('agent 模式下 sendMessage 计算并携带 disabledToolKeys（差异减项传参）', async () => {
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"text-delta","text":"已排除画图工具回答"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );

    // 启用 agent 模式并设置画图被临时禁用
    useChatStore.setState({
      input: '写一份报告',
      toolOverrides: { image_generate: false, web_search: true },
    });

    // 引入 settingsStore 并开启 agentMode
    const { useSettingsStore } = await import('@/stores/settings-store');
    useSettingsStore.setState({ agentModeEnabled: true });

    const result = await useChatStore.getState().sendMessage();
    expect(result).toBe('sent');
    expect(mockedAuthFetch).toHaveBeenCalledTimes(1);

    const callArgs = mockedAuthFetch.mock.calls[0];
    const body = JSON.parse(callArgs[1]?.body as string);

    expect(body.agent).toBe(true);
    // 仅携带启停为 false 的工具项（差异减项传输）
    expect(body.disabledToolKeys).toEqual(['image_generate']);
  });

  it('所有工具全开（无 false 覆盖）时，sendMessage 请求体不带 disabledToolKeys', async () => {
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"text-delta","text":"全开回答"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );

    useChatStore.setState({
      input: '写一份报告',
      toolOverrides: { image_generate: true, web_search: true },
    });

    const { useSettingsStore } = await import('@/stores/settings-store');
    useSettingsStore.setState({ agentModeEnabled: true });

    const result = await useChatStore.getState().sendMessage();
    expect(result).toBe('sent');

    const callArgs = mockedAuthFetch.mock.calls[0];
    const body = JSON.parse(callArgs[1]?.body as string);

    expect(body.agent).toBe(true);
    expect(body.disabledToolKeys).toBeUndefined();
  });

  it('sendMessage 携带 options.mentionedToolNames 时仅在 agent 模式下透传至请求体', async () => {
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"text-delta","text":"已处理"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );

    useChatStore.setState({ input: '帮我推送到飞书' });
    const { useSettingsStore } = await import('@/stores/settings-store');
    useSettingsStore.setState({ agentModeEnabled: true });

    const result = await useChatStore.getState().sendMessage(undefined, undefined, {
      mentionedToolNames: ['wh_feishu_bot'],
    });
    expect(result).toBe('sent');
    const body = JSON.parse(mockedAuthFetch.mock.calls[0][1]?.body as string);
    expect(body.mentionedToolNames).toEqual(['wh_feishu_bot']);
  });
  describe('产物上下文请求字段（ADR-0037 §4 / TC13）', () => {
    const doneSse = () =>
      sseResponse(['data: {"type":"text-delta","text":"好"}\n\n', 'data: {"type":"stream_end","outcome":"success"}\n\n']);
    const artifact = (id: string, content: string) => ({
      id,
      type: 'markdown' as const,
      title: `标题-${id}`,
      content,
      status: 'complete' as const,
    });
    const sendAndGetBody = async () => {
      const { useSettingsStore } = await import('@/stores/settings-store');
      useSettingsStore.setState({ agentModeEnabled: true });
      expect(await useChatStore.getState().sendMessage()).toBe('sent');
      return JSON.parse(mockedAuthFetch.mock.calls[0][1]?.body as string);
    };

    it('agent 模式 + 工作台展开 + 有聚焦产物 → 请求体携带聚焦产物全文与目录', async () => {
      mockedAuthFetch.mockResolvedValue(doneSse());
      useChatStore.setState({
        input: '把第二章改短',
        artifacts: [artifact('a', '# A\n\n## 一\n甲'), artifact('b', '# B\n\n## 二\n乙')],
        activeArtifactId: 'b',
        isWorkspaceOpen: true,
      });
      const body = await sendAndGetBody();
      expect(body.artifactContext.workspaceOpen).toBe(true);
      expect(body.artifactContext.focus).toMatchObject({ id: 'b', content: '# B\n\n## 二\n乙' });
      expect(body.artifactContext.directory.map((d: { id: string }) => d.id)).toEqual(['a', 'b']);
    });

    it('工作台关闭 → 只携带目录，不携带任何产物正文', async () => {
      mockedAuthFetch.mockResolvedValue(doneSse());
      useChatStore.setState({
        input: '继续',
        artifacts: [artifact('a', '# A\n\n## 一\n绝密正文')],
        activeArtifactId: 'a',
        isWorkspaceOpen: false,
      });
      const body = await sendAndGetBody();
      expect(body.artifactContext.workspaceOpen).toBe(false);
      expect(body.artifactContext.focus).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain('绝密正文');
    });

    it('没有产物时请求体不带 artifactContext（与改造前一致）', async () => {
      mockedAuthFetch.mockResolvedValue(doneSse());
      useChatStore.setState({ input: '你好', artifacts: [] });
      const body = await sendAndGetBody();
      expect('artifactContext' in body).toBe(false);
    });

    it('未开启 agent 模式 → 即使有产物也不携带 artifactContext', async () => {
      mockedAuthFetch.mockResolvedValue(doneSse());
      const { useSettingsStore } = await import('@/stores/settings-store');
      useSettingsStore.setState({ agentModeEnabled: false });
      useChatStore.setState({
        input: '你好',
        artifacts: [artifact('a', '# A\n\n## 一\n甲')],
        activeArtifactId: 'a',
        isWorkspaceOpen: true,
      });
      expect(await useChatStore.getState().sendMessage()).toBe('sent');
      const body = JSON.parse(mockedAuthFetch.mock.calls[0][1]?.body as string);
      expect('artifactContext' in body).toBe(false);
    });
  });
});

describe('run_attached 持久化（ADR-0061 / 工单 01）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
    resetState();
  });

  it('收到 run_attached 后把 runId 写入助手消息并随快照落盘', async () => {
    const saved: Message[][] = [];
    setConversationPort({
      saveMessages: (_id, messages) => saved.push(messages),
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });
    useChatStore.setState({ activeConversationId: 'conv-run-attached' });
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"run_attached","runId":"run-xyz","resumed":false}\n\n',
        'data: {"type":"text-delta","text":"回答"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );

    try {
      expect(await useChatStore.getState().sendMessage()).toBe('sent');
      const assistant = useChatStore.getState().messages[1];
      expect(assistant.runId).toBe('run-xyz');
      expect(saved.at(-1)?.[1]?.runId).toBe('run-xyz');
    } finally {
      resetConversationPort();
    }
  });
});

describe('断点挂载与消息重建（ADR-0061 / 工单 03）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
    resetState();
  });

  it('加载含 runId 的流式消息时自动挂载并清空重建', async () => {
    mockedAuthFetch.mockResolvedValue(
      sseResponse([
        'data: {"type":"run_attached","runId":"run-r","resumed":true}\n\n',
        'data: {"type":"text-delta","text":"完整回答"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );

    useChatStore.getState().loadConversation(
      'conv-attach',
      [
        { id: 'u1', role: 'user', content: '问题' },
        { id: 'a1', role: 'assistant', content: '半截内容', isStreaming: true, runId: 'run-r' },
      ],
      'xunfei',
      'lite'
    );

    await vi.waitFor(() => {
      expect(mockedAuthFetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/chat/agent/resume?runId=run-r'),
        expect.anything()
      );
    });

    await vi.waitFor(() => {
      const assistant = useChatStore.getState().messages.find((m) => m.id === 'a1');
      expect(assistant?.content).toBe('完整回答');
      expect(assistant?.isStreaming).toBe(false);
      expect(assistant?.runPending).toBe(false);
      expect(assistant?.runUnavailable).toBe(false);
    });
  });

  it('挂载返回 410 时保留半截内容并标记任务不可用', async () => {
    mockedAuthFetch.mockResolvedValue(
      new Response(JSON.stringify({ error: '任务已不可用，可重新执行', code: 'RUN_UNAVAILABLE' }), {
        status: 410,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    useChatStore.getState().loadConversation(
      'conv-gone',
      [
        { id: 'u1', role: 'user', content: '问题' },
        { id: 'a1', role: 'assistant', content: '半截内容', isStreaming: true, runId: 'run-gone' },
      ],
      'xunfei',
      'lite'
    );

    await vi.waitFor(() => {
      const assistant = useChatStore.getState().messages.find((m) => m.id === 'a1');
      expect(assistant?.runUnavailable).toBe(true);
      expect(assistant?.runPending).toBe(false);
      expect(assistant?.content).toBe('半截内容');
    });
  });
});

describe('停止真实生效（ADR-0061 / 工单 05）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
    resetState();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('请求服务端中止，5s 未收到终态时本地提示已请求停止', async () => {
    setConversationPort({
      saveMessages: () => {},
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });
    useChatStore.setState({
      activeConversationId: 'conv-stop',
      isLoading: true,
      messages: [
        { id: 'u1', role: 'user', content: '问题' },
        { id: 'a1', role: 'assistant', content: '半截内容', isStreaming: true, runId: 'run-stop' },
      ],
    });
    mockedAuthFetch.mockResolvedValue(
      new Response(JSON.stringify({ success: true, status: 'aborting' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    try {
      useChatStore.getState().stop();
      expect(mockedAuthFetch).toHaveBeenCalledWith(
        '/api/chat/agent/abort',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ runId: 'run-stop' }),
        })
      );

      await vi.advanceTimersByTimeAsync(5000);
      const assistant = useChatStore.getState().messages.find((m) => m.id === 'a1');
      expect(assistant?.stopped).toBe(true);
      expect(assistant?.stopUnconfirmed).toBe(true);
      expect(assistant?.isStreaming).toBe(false);
      expect(assistant?.content).toBe('半截内容');
    } finally {
      resetConversationPort();
    }
  });
});

describe('并发保护（ADR-0061 / 工单 06）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
    resetState();
  });

  it('409 时移除本轮占位、恢复草稿并挂载现有任务', async () => {
    setConversationPort({
      saveMessages: () => {},
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });
    mockedAuthFetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: '当前任务仍在执行，请先停止或等待完成',
            code: 'RUN_IN_PROGRESS',
            runId: 'run-active',
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        sseResponse([
          'data: {"type":"run_attached","runId":"run-active","resumed":true}\n\n',
          'data: {"type":"text-delta","text":"已有任务继续"}\n\n',
          'data: {"type":"stream_end","outcome":"success"}\n\n',
        ])
      );

    useChatStore.setState({ input: '新问题', activeConversationId: 'conv-409' });

    try {
      const result = await useChatStore.getState().sendMessage();
      expect(result).toBe('failed');
      expect(useChatStore.getState().input).toBe('新问题');

      await vi.waitFor(() => {
        const messages = useChatStore.getState().messages;
        expect(
          messages.some(
            (message) => message.runId === 'run-active' && message.content === '已有任务继续'
          )
        ).toBe(true);
      });
      expect(mockedAuthFetch).toHaveBeenLastCalledWith(
        expect.stringContaining('/api/chat/agent/resume?runId=run-active'),
        expect.anything()
      );
    } finally {
      resetConversationPort();
    }
  });
});

describe('传输中断自动转入挂载重连（ADR-0061 / 工单 04 回归）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
    resetState();
  });

  it('流被截断时保留待挂载并重连取回完整结果，不标记失败', async () => {
    const saved: Message[][] = [];
    setConversationPort({
      saveMessages: (_id, messages) => saved.push(messages),
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });
    mockedAuthFetch
      .mockResolvedValueOnce(
        sseResponse([
          'data: {"type":"run_attached","runId":"run-drop","resumed":false}\n\n',
          'data: {"type":"text-delta","text":"半截内容"}\n\n',
        ])
      )
      .mockResolvedValueOnce(
        sseResponse([
          'data: {"type":"run_attached","runId":"run-drop","resumed":true}\n\n',
          'data: {"type":"tool_result","callId":"c1","name":"web_fetch","status":"success","summary":"已抓取"}\n\n',
          'data: {"type":"artifact_start","artifact":{"id":"a1","type":"markdown","title":"交付物"}}\n\n',
          'data: {"type":"tool_approval_request","approval":{"callId":"c2","toolName":"wh_notify","host":"hooks.example.com","params":{"message":"hi"},"token":"tok-123","expiresAt":9999999999999}}\n\n',
          'data: {"type":"text-delta","text":"完整回答"}\n\n',
          'data: {"type":"stream_end","outcome":"success"}\n\n',
        ])
      );

    useChatStore.setState({ input: '问题', activeConversationId: 'conv-drop' });

    try {
      await useChatStore.getState().sendMessage();
      await vi.waitFor(() => {
        const assistant = useChatStore.getState().messages.find((m) => m.role === 'assistant');
        expect(assistant?.content).toBe('完整回答');
        expect(assistant?.runPending).toBe(false);
        expect(assistant?.failed).not.toBe(true);
        expect(assistant?.toolCalls).toHaveLength(1);
        expect(assistant?.artifactIds).toContain('a1');
        expect(assistant?.approval?.toolName).toBe('wh_notify');
        expect(assistant?.approval?.token).toBe('tok-123');
      });
      expect(saved.at(-1)?.filter((message) => message.role === 'assistant')).toHaveLength(1);
      expect(mockedAuthFetch).toHaveBeenLastCalledWith(
        expect.stringContaining('/api/chat/agent/resume?runId=run-drop'),
        expect.anything()
      );
    } finally {
      resetConversationPort();
    }
  });
});

describe('重连状态（ADR-0061 / 工单 04）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
    resetState();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('重连期间 isStreaming 保持 true 并记录尝试次数', async () => {
    setConversationPort({
      saveMessages: () => {},
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });
    mockedAuthFetch
      .mockRejectedValueOnce(new TypeError('network down'))
      .mockResolvedValueOnce(
        sseResponse([
          'data: {"type":"run_attached","runId":"run-reconnect","resumed":true}\n\n',
          'data: {"type":"tool_result","callId":"c1","name":"web_fetch","status":"success","summary":"已抓取"}\n\n',
          'data: {"type":"artifact_start","artifact":{"id":"a1","type":"markdown","title":"交付物"}}\n\n',
          'data: {"type":"tool_approval_request","approval":{"callId":"c2","toolName":"wh_notify","host":"hooks.example.com","params":{"message":"hi"},"token":"tok-123","expiresAt":9999999999999}}\n\n',
          'data: {"type":"text-delta","text":"完整回答"}\n\n',
          'data: {"type":"stream_end","outcome":"success"}\n\n',
        ])
      );
    useChatStore.setState({
      activeConversationId: 'conv-reconnect',
      messages: [
        {
          id: 'a1',
          role: 'assistant',
          content: '半截',
          isStreaming: false,
          runPending: true,
          runId: 'run-reconnect',
        },
      ],
    });

    try {
      const attach = useChatStore.getState().attachAgentRun('run-reconnect', 'a1');
      await vi.advanceTimersByTimeAsync(0);
      const mid = useChatStore.getState().messages.find((m) => m.id === 'a1');
      expect(mid?.isStreaming).toBe(true);
      expect(mid?.reconnectingAttempt).toBe(1);

      await vi.advanceTimersByTimeAsync(1000);
      await attach;
      const done = useChatStore.getState().messages.find((m) => m.id === 'a1');
      expect(done?.content).toBe('完整回答');
      expect(done?.runPending).toBe(false);
    } finally {
      resetConversationPort();
    }
  });
});

describe('Attach 统一收尾（StreamEventApplier / Q5）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
    resetState();
  });

  it('重放 done 后：running 工具归一、running 计划收敛、streaming 产物收尾、usage 落盘', async () => {
    setConversationPort({
      saveMessages: () => {},
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });
    // 响应注入：构造「工具已开始但无结果、计划步骤 running、产物 streaming 无 end」的重放前置
    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        'data: {"type":"run_attached","runId":"run-finalize","resumed":true}\n\n',
        'data: {"type":"tool_call","call":{"id":"c1","name":"web_fetch","argsSummary":"抓取"}}\n\n',
        'data: {"type":"plan_created","plan":{"id":"p1","title":"任务","steps":[{"id":"s1","title":"步骤一","status":"pending"}]}}\n\n',
        'data: {"type":"plan_step_update","stepId":"s1","status":"completed"}\n\n',
        'data: {"type":"artifact_start","artifact":{"id":"a1","type":"markdown","title":"交付物"}}\n\n',
        'data: {"type":"text-delta","text":"完整回答"}\n\n',
        'data: {"type":"stream_end","outcome":"success","usage":{"inputTokens":5,"outputTokens":7,"totalTokens":12,"estimated":false}}\n\n',
      ])
    );
    useChatStore.setState({
      activeConversationId: 'conv-finalize',
      messages: [
        { id: 'a1', role: 'assistant', content: '半截', isStreaming: false, runPending: true, runId: 'run-finalize' },
      ],
    });

    try {
      await useChatStore.getState().attachAgentRun('run-finalize', 'a1');
      const m = useChatStore.getState().messages.find((x) => x.id === 'a1')!;
      expect(m.content).toBe('完整回答');
      expect(m.isStreaming).toBe(false);
      expect(m.toolCalls?.[0]?.status).toBe('failed');
      expect(m.plan?.steps[0]?.status).toBe('completed');
      expect(m.usage?.totalTokens).toBe(12);
      expect(useChatStore.getState().artifacts.find((a) => a.id === 'a1')?.status).not.toBe('streaming');
    } finally {
      resetConversationPort();
    }
  });

  it('重放 stream_end(outcome=stopped) 时按已停止收尾，不收敛为生成失败（ADR-0074 / C1）', async () => {
    setConversationPort({
      saveMessages: () => {},
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });
    // 响应注入：他端挂载重放到服务端明确停止终态
    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        'data: {"type":"run_attached","runId":"run-stopped","resumed":true}\n\n',
        'data: {"type":"text-delta","text":"已生成部分"}\n\n',
        'data: {"type":"stream_end","outcome":"stopped","error":"已停止"}\n\n',
      ])
    );
    useChatStore.setState({
      activeConversationId: 'conv-stopped',
      messages: [
        { id: 'a1', role: 'assistant', content: '', isStreaming: true, runPending: true, runId: 'run-stopped' },
      ],
    });

    try {
      await useChatStore.getState().attachAgentRun('run-stopped', 'a1');
      const m = useChatStore.getState().messages.find((x) => x.id === 'a1')!;
      expect(m.stopped).toBe(true);
      expect(m.failed).not.toBe(true);
      expect(m.isStreaming).toBe(false);
      expect(m.runPending).toBe(false);
    } finally {
      resetConversationPort();
    }
  });

  it('重放 stream_end(outcome=failed) 时仍按生成失败收尾（ADR-0074 / C1 反例）', async () => {
    setConversationPort({
      saveMessages: () => {},
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });
    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        'data: {"type":"run_attached","runId":"run-failed","resumed":true}\n\n',
        'data: {"type":"stream_end","outcome":"failed","error":"上游异常"}\n\n',
      ])
    );
    useChatStore.setState({
      activeConversationId: 'conv-failed',
      messages: [
        { id: 'a1', role: 'assistant', content: '', isStreaming: true, runPending: true, runId: 'run-failed' },
      ],
    });

    try {
      await useChatStore.getState().attachAgentRun('run-failed', 'a1');
      const m = useChatStore.getState().messages.find((x) => x.id === 'a1')!;
      expect(m.failed).toBe(true);
      expect(m.stopped).not.toBe(true);
    } finally {
      resetConversationPort();
    }
  });

  it('410 不可用时保留半截消息并标记 runUnavailable，绝不空删（ADR-0061 §5 / Q5）', async () => {
    setConversationPort({
      saveMessages: () => {},
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });
    mockedAuthFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: '任务已不可用，可重新执行', code: 'RUN_UNAVAILABLE' }), {
        status: 410,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    useChatStore.setState({
      activeConversationId: 'conv-410',
      messages: [
        { id: 'a1', role: 'assistant', content: '半截内容', isStreaming: false, runPending: true, runId: 'run-410' },
      ],
    });

    try {
      await useChatStore.getState().attachAgentRun('run-410', 'a1');
      const list = useChatStore.getState().messages.filter((m) => m.id === 'a1');
      expect(list).toHaveLength(1);
      expect(list[0].content).toBe('半截内容');
      expect(list[0].runUnavailable).toBe(true);
      expect(list[0].stopped).toBe(true);
      expect(list[0].failed).not.toBe(true);
      expect(list[0].isStreaming).toBe(false);
    } finally {
      resetConversationPort();
    }
  });
});

describe('双来源真实入口一致性（P-W1 / Q2）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
    mockedCheckAndWarnLowBalance.mockReset();
    resetState();
  });

  const sequence = (resumed: boolean) => [
    `data: {"type":"run_attached","runId":"run-dual","resumed":${resumed}}\n\n`,
    'data: {"type":"reasoning-delta","text":"思考片段"}\n\n',
    'data: {"type":"text-delta","text":"正文"}\n\n',
    'data: {"type":"text-delta","text":"正文续写"}\n\n',
    'data: {"type":"tool_call","call":{"id":"c1","name":"web_fetch","argsSummary":"抓取"}}\n\n',
    'data: {"type":"tool_result","callId":"c1","name":"web_fetch","status":"success","summary":"已抓取"}\n\n',
    'data: {"type":"plan_created","plan":{"id":"p1","title":"任务","steps":[{"id":"s1","title":"步骤一","status":"pending"}]}}\n\n',
    'data: {"type":"plan_step_update","stepId":"s1","status":"completed"}\n\n',
    'data: {"type":"artifact_start","artifact":{"id":"a1","type":"markdown","title":"交付物"}}\n\n',
    'data: {"type":"artifact_delta","id":"a1","delta":"产物正文"}\n\n',
    'data: {"type":"artifact_end","id":"a1","status":"complete"}\n\n',
    'data: {"type":"stream_end","outcome":"success","usage":{"inputTokens":5,"outputTokens":7,"totalTokens":12,"estimated":false}}\n\n',
  ];

  /** 取最终 assistant 消息的可比领域字段（排除连接层运行态与真实推理时长白名单） */
  const comparable = () => {
    const m = useChatStore.getState().messages.find((x) => x.role === 'assistant')!;
    return {
      content: m.content,
      toolCalls: m.toolCalls,
      plan: m.plan,
      artifactIds: m.artifactIds,
      usage: m.usage,
      isStreaming: m.isStreaming ?? false,
      failed: m.failed ?? false,
      stopped: m.stopped ?? false,
      reasoningContent: m.reasoningContent,
      citations: m.citations,
      artifacts: useChatStore.getState().artifacts.map((a) => ({
        id: a.id,
        type: a.type,
        content: a.content,
        status: a.status,
        versions: a.versions?.length ?? 0,
      })),
    };
  };

  it('同一事件序列经实时 sendMessage 与重放 attachAgentRun 后，可比字段一致、白名单区分', async () => {
    setConversationPort({
      saveMessages: () => {},
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });

    // 实时入口：真实 sendMessage → streamChatResponse → 共享编排器(live)。
    // TC01-3 半边（实时 reasoningDurationMs > 0）：对 reasoningTiming 的纯函数时钟做 spy，
    // 仅在本用例内把 Date.now 推进——首个 reasoning-delta 记 startedAt、
    // 首个 text-delta 冻结时长，两者之间的时钟差即为推理时长（不污染其他用例）
    const realNow = Date.now();
    let clock = realNow;
    const clockSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    mockedAuthFetch.mockImplementationOnce(async () => {
      const frames = sequence(false);
      const encoder = new TextEncoder();
      let index = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (index >= frames.length) {
            controller.close();
            return;
          }
          // 每帧推进 50ms，模拟帧间真实间隔（推理时长因此为 50 而非 0）
          clock += 50;
          controller.enqueue(encoder.encode(frames[index]));
          index += 1;
        },
      });
      return new Response(stream, {
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      });
    });
    useChatStore.setState({ input: '问题', activeConversationId: 'conv-dual' });
    const liveOutcome = await useChatStore.getState().sendMessage();
    // 流结束即恢复真实时钟，重放侧与后续断言不受 spy 影响
    clockSpy.mockRestore();
    const live = comparable();
    const liveMsg = useChatStore.getState().messages.find((x) => x.role === 'assistant')!;
    // TC01-3 半边：实时来源推理真实发生，时长为大于 0 的数值
    expect(liveMsg.reasoningDurationMs).toBeGreaterThan(0);
    // TC01-4 半边：实时来源不因共享编排器凭空新增 Attach 专有连接字段（字段本身不得出现，false 也不算）。
    // stopUnconfirmed 除外——它是实时 stop 流程自己的字段（5s 兜底写 true、终态确认时清 false），不属于 Attach 专有集
    for (const field of ['runPending', 'runUnavailable', 'runReconnectFailed', 'reconnectingAttempt'] as const) {
      expect(field in liveMsg).toBe(false);
    }

    // 重放入口：真实 attachAgentRun → resumeAgentRun → 共享编排器(replay)
    resetState();
    mockedAuthFetch.mockResolvedValueOnce(sseResponse(sequence(true)));
    useChatStore.setState({
      activeConversationId: 'conv-dual',
      // Q4 已知缺陷拆出：重放前显式清空产物池，使两来源从同一干净基线起步
      artifacts: [],
      messages: [
        { id: 'a-dual', role: 'assistant', content: '半截', isStreaming: false, runPending: true, runId: 'run-dual' },
      ],
    });
    await useChatStore.getState().attachAgentRun('run-dual', 'a-dual');
    const replay = comparable();

    expect(liveOutcome).toBe('sent');
    expect(JSON.stringify(replay)).toBe(JSON.stringify(live));
    // 白名单：重放不伪造推理时长、不产生连接层运行态标记
    const replayMsg = useChatStore.getState().messages.find((x) => x.role === 'assistant')!;
    expect(replayMsg.reasoningDurationMs).toBeUndefined();
    // TC01-4 另半边：重放收尾后五个连接字段全部清空复位（Attach 生命周期合法持有，终态须归位）
    expect(replayMsg.reconnectingAttempt).toBeUndefined();
    expect(replayMsg.runPending).toBe(false);
    expect(replayMsg.runUnavailable).toBe(false);
    expect(replayMsg.runReconnectFailed).toBe(false);
    expect(replayMsg.stopUnconfirmed).toBe(false);

    resetConversationPort();
  });
});

describe('助手消息模型记录与归档对齐（fix-1）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
    mockedCheckAndWarnLowBalance.mockReset();
    resetState();
  });

  it('Agent 模式下即使会话仍停留在 xunfei，sendMessage 产出的助手消息与历史归档均记录 DeepSeek Flash', async () => {
    const savedHistory: any[] = [];
    setConversationPort({
      saveMessages: () => {},
      saveToolOverrides: () => {},
      appendHistory: (item) => savedHistory.push(item),
    });
    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        'data: {"type":"text-delta","text":"Agent 报告"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );

    const { useSettingsStore } = await import('@/stores/settings-store');
    useSettingsStore.setState({ agentModeEnabled: true });
    useChatStore.setState({
      input: '写一份分析报告',
      provider: 'xunfei',
      model: 'lite',
      activeConversationId: 'conv-agent-brand',
    });

    const outcome = await useChatStore.getState().sendMessage();
    expect(outcome).toBe('sent');

    const assistantMsg = useChatStore.getState().messages.find((m) => m.role === 'assistant');
    expect(assistantMsg?.provider).toBe('deepseek');
    expect(assistantMsg?.model).toBe('deepseek-flash');
    expect(savedHistory[0]?.provider).toBe('deepseek');
    expect(savedHistory[0]?.model).toBe('deepseek-flash');
    expect(savedHistory[0]?.messages[1]?.provider).toBe('deepseek');
    expect(savedHistory[0]?.messages[1]?.model).toBe('deepseek-flash');

    resetConversationPort();
  });

  it('单聊模式下 sendMessage 与 reload 按当前所选模型记录助手消息 provider 与 model', async () => {
    setConversationPort({
      saveMessages: () => {},
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });
    mockedAuthFetch
      .mockResolvedValueOnce(
        sseResponse([
          'data: {"type":"text-delta","text":"首次回答"}\n\n',
          'data: {"type":"stream_end","outcome":"success"}\n\n',
        ])
      )
      .mockResolvedValueOnce(
        sseResponse([
          'data: {"type":"text-delta","text":"重新生成回答"}\n\n',
          'data: {"type":"stream_end","outcome":"success"}\n\n',
        ])
      );

    const { useSettingsStore } = await import('@/stores/settings-store');
    useSettingsStore.setState({ agentModeEnabled: false });
    useChatStore.setState({
      input: '测试单聊',
      provider: 'doubao',
      model: 'doubao-seed-evolving',
      activeConversationId: 'conv-single-brand',
    });

    await useChatStore.getState().sendMessage();
    const firstAsst = useChatStore.getState().messages.find((m) => m.role === 'assistant');
    expect(firstAsst?.provider).toBe('doubao');
    expect(firstAsst?.model).toBe('doubao-seed-evolving');

    // 切模型后 reload 应记录新模型
    useChatStore.setState({ provider: 'xunfei', model: 'generalv3.5' });
    await useChatStore.getState().reload();
    const reloadedAsst = useChatStore.getState().messages.find((m) => m.role === 'assistant');
    expect(reloadedAsst?.provider).toBe('xunfei');
    expect(reloadedAsst?.model).toBe('generalv3.5');

    resetConversationPort();
  });
});

describe('Agent 多对话并行与切会话隔离（Agent Parallel Sessions）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
    mockedCheckAndWarnLowBalance.mockReset();
    resetState();
  });

  it('P0-1：Agent 已有部分内容运行时切去新会话，不中止服务端、保留 runPending 并可立即在新会话并行发送', async () => {
    const savedByConv = new Map<string, Message[]>();
    setConversationPort({
      saveMessages: (id, messages) => savedByConv.set(id, messages),
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });

    // 会话 A 处于进行中的 Agent 运行态
    useChatStore.setState({
      activeConversationId: 'conv-a',
      isLoading: true,
      messages: [
        { id: 'u-a', role: 'user', content: '分析架构' },
        {
          id: 'a-a',
          role: 'assistant',
          content: '已产出第一段',
          isStreaming: true,
          runId: 'run-a',
          plan: {
            id: 'plan-a',
            title: '分析架构计划',
            steps: [{ id: 's1', title: '步骤一', status: 'running' }],
          },
        },
      ],
    });

    // 切换到新会话 B（不发 abort 请求）
    useChatStore.getState().loadConversation('conv-b', [], 'xunfei', 'lite');

    expect(mockedAuthFetch).not.toHaveBeenCalled();
    const savedA = savedByConv.get('conv-a');
    const aMsg = savedA?.find((m) => m.id === 'a-a');
    expect(aMsg?.runPending).toBe(true);
    expect(aMsg?.isStreaming).toBe(false);
    expect(aMsg?.stopped).toBe(false);
    expect(aMsg?.content).toBe('已产出第一段');
    expect(aMsg?.plan?.steps[0]?.status).toBe('running');

    // 新会话 B 立即就绪可并发发起第二个请求
    expect(useChatStore.getState().activeConversationId).toBe('conv-b');
    expect(useChatStore.getState().isLoading).toBe(false);

    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        'data: {"type":"run_attached","runId":"run-b","resumed":false}\n\n',
        'data: {"type":"text-delta","text":"会话 B 独立回答"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );
    const { useSettingsStore } = await import('@/stores/settings-store');
    useSettingsStore.setState({ agentModeEnabled: true });
    useChatStore.setState({ input: '会话 B 提问' });
    const outcome = await useChatStore.getState().sendMessage();
    expect(outcome).toBe('sent');
    expect(useChatStore.getState().messages.find((m) => m.role === 'assistant')?.content).toBe(
      '会话 B 独立回答'
    );

    resetConversationPort();
  });

  it('P0-1/P0-2：Agent 刚获 runId 零产出即切走时保留占位与 runPending，切回后自动 resume 并归档历史', async () => {
    const savedByConv = new Map<string, Message[]>();
    const savedHistory: Array<{ id: string; preview: string }> = [];
    setConversationPort({
      saveMessages: (id, messages) => savedByConv.set(id, messages),
      saveToolOverrides: () => {},
      appendHistory: (item) => savedHistory.push(item),
    });

    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const encoder = new TextEncoder();
    const hangStream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
        controller.enqueue(
          encoder.encode('data: {"type":"run_attached","runId":"run-zero","resumed":false}\n\n')
        );
      },
    });
    mockedAuthFetch.mockImplementationOnce(async (_url, init) => {
      init?.signal?.addEventListener('abort', () => {
        try {
          streamController.error(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        } catch {
          // 忽略重复关闭
        }
      });
      return new Response(hangStream, {
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      });
    });

    const { useSettingsStore } = await import('@/stores/settings-store');
    useSettingsStore.setState({ agentModeEnabled: true });
    useChatStore.setState({ activeConversationId: 'conv-zero', input: '长任务提问' });

    const sendPromise = useChatStore.getState().sendMessage();
    await vi.waitFor(() => {
      const asst = useChatStore.getState().messages.find((m) => m.role === 'assistant');
      expect(asst?.runId).toBe('run-zero');
    });

    // 零产出阶段立即切去新会话
    useChatStore.getState().loadConversation('conv-next', [], 'xunfei', 'lite');
    await sendPromise;

    const savedZero = savedByConv.get('conv-zero') ?? [];
    const zeroAssistant = savedZero.find((m) => m.role === 'assistant');
    expect(zeroAssistant?.runId).toBe('run-zero');
    expect(zeroAssistant?.runPending).toBe(true);
    expect(zeroAssistant?.isStreaming).toBe(false);
    expect(zeroAssistant?.stopped).toBe(false);

    // 切回 conv-zero：自动 resume 恢复完整内容并补写历史归档
    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        'data: {"type":"run_attached","runId":"run-zero","resumed":true}\n\n',
        'data: {"type":"text-delta","text":"后台跑完的完整回答"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );
    useChatStore.getState().loadConversation('conv-zero', savedZero, 'xunfei', 'lite');

    await vi.waitFor(() => {
      const resumedAsst = useChatStore.getState().messages.find((m) => m.role === 'assistant');
      expect(resumedAsst?.content).toBe('后台跑完的完整回答');
      expect(resumedAsst?.runPending).toBe(false);
      expect(resumedAsst?.isStreaming).toBe(false);
    });
    expect(savedHistory.some((item) => item.id === 'conv-zero')).toBe(true);

    resetConversationPort();
  });

  it('P0-1：普通对话（无 runId）运行中切走仍维持「有留空删」与 stopped 语义', () => {
    const savedByConv = new Map<string, Message[]>();
    setConversationPort({
      saveMessages: (id, messages) => savedByConv.set(id, messages),
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });

    useChatStore.setState({
      activeConversationId: 'conv-plain',
      isLoading: true,
      messages: [
        { id: 'u-p', role: 'user', content: '普通提问' },
        { id: 'a-p', role: 'assistant', content: '部分普通内容', isStreaming: true },
      ],
    });

    useChatStore.getState().loadConversation('conv-other', [], 'xunfei', 'lite');

    const plainSaved = savedByConv.get('conv-plain');
    const aMsg = plainSaved?.find((m) => m.id === 'a-p');
    expect(aMsg?.stopped).toBe(true);
    expect(aMsg?.runPending).toBeUndefined();

    resetConversationPort();
  });

  it('P0-1/P0-2：用户主动 stop() 后立即切走会话，旧会话不置 runPending 且 5s 兜底不污染新会话', async () => {
    vi.useFakeTimers();
    const savedByConv = new Map<string, Message[]>();
    setConversationPort({
      saveMessages: (id, messages) => savedByConv.set(id, messages),
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });
    mockedAuthFetch.mockResolvedValue(new Response('{}', { status: 200 }));

    try {
      useChatStore.setState({
        activeConversationId: 'conv-stop-leave',
        isLoading: true,
        messages: [
          { id: 'u-s', role: 'user', content: '提问' },
          { id: 'a-s', role: 'assistant', content: '部分内容', isStreaming: true, runId: 'run-s' },
        ],
      });

      useChatStore.getState().stop();
      useChatStore.getState().loadConversation('conv-fresh', [], 'xunfei', 'lite');
      useChatStore.setState({
        isLoading: true,
        messages: [{ id: 'u-f', role: 'user', content: '新会话正在运行' }],
      });

      await vi.advanceTimersByTimeAsync(5000);

      // 新会话的 isLoading 与 messages 完全不受旧 stop 定时器污染
      expect(useChatStore.getState().activeConversationId).toBe('conv-fresh');
      expect(useChatStore.getState().isLoading).toBe(true);
      expect(useChatStore.getState().messages).toHaveLength(1);
      // 旧会话收尾为 stopped，不标记 runPending
      const oldSaved = savedByConv.get('conv-stop-leave')?.find((m) => m.id === 'a-s');
      expect(oldSaved?.stopped).toBe(true);
      expect(oldSaved?.runPending).not.toBe(true);
    } finally {
      vi.useRealTimers();
      resetConversationPort();
    }
  });

  it('P0-2：attachAgentRun 进行中同 tick 切走再切回，不被旧锁吞掉且旧 Abort 不覆盖新挂载', async () => {
    setConversationPort({
      saveMessages: () => {},
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });

    mockedAuthFetch
      .mockImplementationOnce((_url, init) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          });
        });
      })
      .mockResolvedValueOnce(
        sseResponse([
          'data: {"type":"run_attached","runId":"run-rapid","resumed":true}\n\n',
          'data: {"type":"text-delta","text":"同tick切回成功"}\n\n',
          'data: {"type":"stream_end","outcome":"success"}\n\n',
        ])
      );

    const rapidMessages: Message[] = [
      { id: 'u-r', role: 'user', content: '问题' },
      { id: 'a-r', role: 'assistant', content: '旧内容', isStreaming: false, runPending: true, runId: 'run-rapid' },
    ];

    useChatStore.getState().loadConversation('conv-rapid', rapidMessages, 'xunfei', 'lite');
    // 同 tick 切去 B，再立即切回 A
    useChatStore.getState().loadConversation('conv-b', [], 'xunfei', 'lite');
    useChatStore.getState().loadConversation('conv-rapid', rapidMessages, 'xunfei', 'lite');

    await vi.waitFor(() => {
      const msg = useChatStore.getState().messages.find((m) => m.id === 'a-r');
      expect(msg?.content).toBe('同tick切回成功');
      expect(msg?.runPending).toBe(false);
      expect(useChatStore.getState().isLoading).toBe(false);
    });
    expect(mockedAuthFetch).toHaveBeenCalledTimes(2);

    resetConversationPort();
  });

  it('P0-2：旧会话 sendMessage 被切走后异步抛出 AbortError，其 catch 与 finally 绝不覆写新会话状态', async () => {
    setConversationPort({
      saveMessages: () => {},
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });

    let rejectFirstFetch!: (err: Error) => void;
    let resolveSecondFetch!: (res: Response) => void;
    mockedAuthFetch
      .mockImplementationOnce(
        () =>
          new Promise<Response>((_resolve, reject) => {
            rejectFirstFetch = reject;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveSecondFetch = resolve;
          })
      );

    const { useSettingsStore } = await import('@/stores/settings-store');
    useSettingsStore.setState({ agentModeEnabled: true });

    // 在会话 A 发起第一条请求
    useChatStore.setState({ activeConversationId: 'conv-old', input: '第一条' });
    const firstSend = useChatStore.getState().sendMessage();

    // 切到会话 B 并立即发起第二条请求
    useChatStore.getState().loadConversation('conv-new', [], 'xunfei', 'lite');
    useChatStore.setState({ input: '第二条' });
    const secondSend = useChatStore.getState().sendMessage();
    expect(useChatStore.getState().isLoading).toBe(true);

    // 此时旧请求才异步以 AbortError 结束
    rejectFirstFetch(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    await firstSend;

    // 会话 B 仍必须保持 isLoading: true 和两条消息（user + streaming assistant）
    expect(useChatStore.getState().activeConversationId).toBe('conv-new');
    expect(useChatStore.getState().isLoading).toBe(true);
    expect(useChatStore.getState().messages).toHaveLength(2);

    // 收尾第二个请求
    resolveSecondFetch(
      sseResponse([
        'data: {"type":"run_attached","runId":"run-new","resumed":false}\n\n',
        'data: {"type":"text-delta","text":"新会话完成"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );
    await secondSend;
    expect(useChatStore.getState().isLoading).toBe(false);
    expect(useChatStore.getState().messages.find((m) => m.role === 'assistant')?.content).toBe(
      '新会话完成'
    );

    resetConversationPort();
  });

  it('归档守卫：无会话 ID 或消息不足两轮时不调用 appendHistory', async () => {
    const appendHistory = vi.fn();
    setConversationPort({
      saveMessages: () => {},
      saveToolOverrides: () => {},
      appendHistory,
    });

    const { useSettingsStore } = await import('@/stores/settings-store');
    useSettingsStore.setState({ agentModeEnabled: false });
    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        'data: {"type":"text-delta","text":"无会话归档跳过"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );

    useChatStore.setState({ activeConversationId: null, input: '无 ID 提问' });
    await useChatStore.getState().sendMessage();
    expect(appendHistory).not.toHaveBeenCalled();

    // attachAgentRun 仅单条助手消息（length < 2）时不写入历史归档
    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        'data: {"type":"run_attached","runId":"run-short","resumed":true}\n\n',
        'data: {"type":"text-delta","text":"单条结果"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );
    useChatStore.setState({
      activeConversationId: 'conv-short',
      messages: [{ id: 'a-short', role: 'assistant', content: '', isStreaming: false, runPending: true, runId: 'run-short' }],
    });
    await useChatStore.getState().attachAgentRun('run-short', 'a-short');
    expect(appendHistory).not.toHaveBeenCalled();

    resetConversationPort();
  });

  it('409 复用已有占位与新建占位：保持 isStreaming 为 true 且不误复用无关助手消息', async () => {
    setConversationPort({
      saveMessages: () => {},
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });

    // 情况 1：会话中已有上一轮无关助手消息，409 必须新建带 isStreaming: true 的占位而非复用旧消息
    let resolveResume1!: (res: Response) => void;
    mockedAuthFetch
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 'RUN_IN_PROGRESS', runId: 'run-409-new' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveResume1 = resolve;
          })
      );

    useChatStore.setState({
      activeConversationId: 'conv-409-prev',
      input: '新提问',
      messages: [
        { id: 'u-prev', role: 'user', content: '上一轮' },
        { id: 'a-prev', role: 'assistant', content: '上一轮回答' },
      ],
    });
    await useChatStore.getState().sendMessage();
    const newPlaceholder = useChatStore
      .getState()
      .messages.find((m) => m.runId === 'run-409-new');
    expect(newPlaceholder?.isStreaming).toBe(true);
    expect(newPlaceholder?.runPending).toBe(true);
    expect(newPlaceholder?.id).not.toBe('a-prev');

    resolveResume1(
      sseResponse([
        'data: {"type":"run_attached","runId":"run-409-new","resumed":true}\n\n',
        'data: {"type":"text-delta","text":"完成"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );
    await vi.waitFor(() => {
      expect(useChatStore.getState().isLoading).toBe(false);
    });

    // 情况 2：已存在同 runId 的助手消息时，409 复用既有条目而非重复创建
    mockedAuthFetch
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 'RUN_IN_PROGRESS', runId: 'run-409-reuse' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(
        sseResponse([
          'data: {"type":"run_attached","runId":"run-409-reuse","resumed":true}\n\n',
          'data: {"type":"text-delta","text":"复用完成"}\n\n',
          'data: {"type":"stream_end","outcome":"success"}\n\n',
        ])
      );
    useChatStore.setState({
      activeConversationId: 'conv-409-reuse',
      input: '再问',
      messages: [
        { id: 'u-r', role: 'user', content: '问题' },
        { id: 'a-existing', role: 'assistant', content: '半截', runId: 'run-409-reuse' },
      ],
    });
    await useChatStore.getState().sendMessage();
    await vi.waitFor(() => {
      const reused = useChatStore.getState().messages.filter((m) => m.runId === 'run-409-reuse');
      expect(reused).toHaveLength(1);
      expect(reused[0]?.id).toBe('a-existing');
      expect(reused[0]?.content).toBe('复用完成');
    });

    resetConversationPort();
  });

  it('F1：loadConversation 加载含 isStreaming 零产出 pendingRun 时保留消息并置非 stopped，供 attachAgentRun 重放恢复', async () => {
    const savedByConv = new Map<string, Message[]>();
    setConversationPort({
      saveMessages: (id, messages) => savedByConv.set(id, messages),
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });

    let resolveResume!: (res: Response) => void;
    mockedAuthFetch.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveResume = resolve;
        })
    );

    const rawMessages: Message[] = [
      { id: 'u-f1', role: 'user', content: '未吐出正文前重入' },
      { id: 'a-zero-live', role: 'assistant', content: '', isStreaming: true, runId: 'run-f1' },
      // 无 runId 的空流式草稿仍应被过滤
      { id: 'a-orphan-empty', role: 'assistant', content: '', isStreaming: true },
    ];

    useChatStore.getState().loadConversation('conv-f1', rawMessages, 'deepseek', 'deepseek-flash');

    // 同步断言：pendingRun 零产出消息未被过滤且未标 stopped，同时孤立空流式草稿被清理
    const midMessages = useChatStore.getState().messages;
    expect(midMessages).toHaveLength(2);
    const pendingMsg = midMessages.find((m) => m.id === 'a-zero-live');
    expect(pendingMsg?.runId).toBe('run-f1');
    expect(pendingMsg?.isStreaming).toBe(false);
    expect(pendingMsg?.stopped).toBe(false);
    expect(pendingMsg?.runPending).toBe(true);
    expect(savedByConv.get('conv-f1')?.some((m) => m.id === 'a-zero-live')).toBe(true);

    // 放行 /resume 后应能精准命中该消息并恢复完整正文
    resolveResume(
      sseResponse([
        'data: {"type":"run_attached","runId":"run-f1","resumed":true}\n\n',
        'data: {"type":"text-delta","text":"重放完整正文"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );

    await vi.waitFor(() => {
      const doneMsg = useChatStore.getState().messages.find((m) => m.id === 'a-zero-live');
      expect(doneMsg?.content).toBe('重放完整正文');
      expect(doneMsg?.isStreaming).toBe(false);
      expect(doneMsg?.runPending).toBe(false);
    });

    resetConversationPort();
  });
});

describe('单聊后台并行输出与活流重挂（Route 1）', () => {
  /** 构造可控延迟推送与响应中止信号的 SSE 流 */
  function createPausableSse() {
    let controllerRef!: ReadableStreamDefaultController<Uint8Array>;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controllerRef = controller;
      },
    });
    const abort = () => {
      try {
        controllerRef.error(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      } catch {
        // 忽略重复关闭
      }
    };
    return {
      response(signal?: AbortSignal | null) {
        if (signal?.aborted) {
          abort();
        } else {
          signal?.addEventListener('abort', abort, { once: true });
        }
        return new Response(stream, {
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        });
      },
      push(chunk: string) {
        controllerRef.enqueue(encoder.encode(chunk));
      },
      finish() {
        controllerRef.enqueue(encoder.encode('data: {"type":"stream_end","outcome":"success"}\n\n'));
        controllerRef.close();
      },
    };
  }

  beforeEach(async () => {
    mockedAuthFetch.mockReset();
    mockedCheckAndWarnLowBalance.mockReset();
    const { useSettingsStore } = await import('@/stores/settings-store');
    useSettingsStore.setState({ agentModeEnabled: false, thinkingModeEnabled: false });
    useChatStore.getState().reset();
  });

  afterEach(() => {
    useChatStore.getState().reset();
    resetConversationPort();
  });

  it('单聊 A 运行中切去会话 B 并行发送：A 后台持续推进与落盘、归档历史且 B 不受影响', async () => {
    const savedByConv = new Map<string, Message[]>();
    const savedHistoryIds: string[] = [];
    setConversationPort({
      saveMessages: (id, messages) => savedByConv.set(id, messages),
      saveToolOverrides: () => {},
      appendHistory: (item) => savedHistoryIds.push(item.id),
    });

    const streamA = createPausableSse();
    const streamB = createPausableSse();
    mockedAuthFetch
      .mockImplementationOnce(async (_url, init) => streamA.response(init?.signal))
      .mockImplementationOnce(async (_url, init) => streamB.response(init?.signal));

    useChatStore.setState({ activeConversationId: 'single-a', input: '单聊问题A' });
    const promiseA = useChatStore.getState().sendMessage();

    await vi.waitFor(() => {
      expect(useChatStore.getState().runningSingleConversationIds).toContain('single-a');
    });

    streamA.push('data: {"type":"text-delta","text":"A首段"}\n\n');
    await new Promise((r) => setTimeout(r, 25));

    // 切去新建单聊 B：A 平稳转入后台，B 可以独立发送并行流
    useChatStore.getState().loadConversation('single-b', [], 'xunfei', 'lite');
    expect(useChatStore.getState().isLoading).toBe(false);
    expect(useChatStore.getState().runningSingleConversationIds).toContain('single-a');

    useChatStore.setState({ input: '单聊问题B' });
    const promiseB = useChatStore.getState().sendMessage();
    await vi.waitFor(() => {
      expect(useChatStore.getState().runningSingleConversationIds).toEqual(
        expect.arrayContaining(['single-a', 'single-b'])
      );
    });

    // 在 B 前台期间推 A 后续文本与结束帧：应落入 A 的后台持久化与历史归档，不污染 B
    streamA.push('data: {"type":"text-delta","text":"-A尾段"}\n\n');
    streamA.finish();
    const outcomeA = await promiseA;
    expect(outcomeA).toBe('sent');
    expect(useChatStore.getState().runningSingleConversationIds).toEqual(['single-b']);

    const savedA = savedByConv.get('single-a') ?? [];
    const asstA = savedA.find((m) => m.role === 'assistant');
    expect(asstA?.content).toBe('A首段-A尾段');
    expect(asstA?.isStreaming).toBe(false);
    expect(asstA?.stopped).not.toBe(true);
    expect(savedHistoryIds).toContain('single-a');

    // 前台 B 仍保持自己的消息流直至完成
    streamB.push('data: {"type":"text-delta","text":"B回答"}\n\n');
    streamB.finish();
    const outcomeB = await promiseB;
    expect(outcomeB).toBe('sent');
    expect(useChatStore.getState().runningSingleConversationIds).toEqual([]);
    expect(useChatStore.getState().messages.find((m) => m.role === 'assistant')?.content).toBe('B回答');
  });

  it('单聊 A 后台运行中切回 A：跳过中断清洗、保留最新片段并恢复实时前台流', async () => {
    const savedByConv = new Map<string, Message[]>();
    setConversationPort({
      saveMessages: (id, messages) => savedByConv.set(id, messages),
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });

    const streamA = createPausableSse();
    mockedAuthFetch.mockImplementationOnce(async (_url, init) => streamA.response(init?.signal));

    useChatStore.setState({ activeConversationId: 'single-reattach', input: '重挂问题' });
    const promiseA = useChatStore.getState().sendMessage();

    await vi.waitFor(() => {
      expect(useChatStore.getState().runningSingleConversationIds).toContain('single-reattach');
    });

    streamA.push('data: {"type":"text-delta","text":"切走前"}\n\n');
    await new Promise((r) => setTimeout(r, 25));

    // 切去空闲会话 B
    useChatStore.getState().loadConversation('single-idle', [], 'xunfei', 'lite');
    streamA.push('data: {"type":"text-delta","text":"-后台增量"}\n\n');
    await new Promise((r) => setTimeout(r, 25));

    // 即使传入带 isStreaming 的旧快照切回，也会命中活流池而跳过 stopped 清洗
    const staleSaved = savedByConv.get('single-reattach') ?? [];
    useChatStore.getState().loadConversation('single-reattach', staleSaved, 'xunfei', 'lite');
    expect(useChatStore.getState().isLoading).toBe(true);
    const liveAsst = useChatStore.getState().messages.find((m) => m.role === 'assistant');
    expect(liveAsst?.content).toBe('切走前-后台增量');
    expect(liveAsst?.isStreaming).toBe(true);
    expect(liveAsst?.stopped).not.toBe(true);

    streamA.push('data: {"type":"text-delta","text":"-切回续写"}\n\n');
    streamA.finish();
    await promiseA;

    const doneAsst = useChatStore.getState().messages.find((m) => m.role === 'assistant');
    expect(doneAsst?.content).toBe('切走前-后台增量-切回续写');
    expect(doneAsst?.isStreaming).toBe(false);
    expect(useChatStore.getState().isLoading).toBe(false);
  });

  it('stop() 仅停止当前激活单聊，abortConversationStream(id) 精准中止后台单聊而不误伤他人', async () => {
    const savedByConv = new Map<string, Message[]>();
    setConversationPort({
      saveMessages: (id, messages) => savedByConv.set(id, messages),
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });

    const streamA = createPausableSse();
    const streamB = createPausableSse();
    mockedAuthFetch
      .mockImplementationOnce(async (_url, init) => streamA.response(init?.signal))
      .mockImplementationOnce(async (_url, init) => streamB.response(init?.signal));

    useChatStore.setState({ activeConversationId: 's-bg', input: '后台流' });
    const pA = useChatStore.getState().sendMessage();
    await vi.waitFor(() => {
      expect(useChatStore.getState().runningSingleConversationIds).toContain('s-bg');
    });
    streamA.push('data: {"type":"text-delta","text":"后台半截"}\n\n');
    await new Promise((r) => setTimeout(r, 25));

    // 切去 s-fg 并发起 B，再调用 stop() 只停 s-fg
    useChatStore.getState().loadConversation('s-fg', [], 'xunfei', 'lite');
    useChatStore.setState({ input: '前台流' });
    const pB = useChatStore.getState().sendMessage();
    await vi.waitFor(() => {
      expect(useChatStore.getState().runningSingleConversationIds).toHaveLength(2);
    });
    streamB.push('data: {"type":"text-delta","text":"前台半截"}\n\n');
    await new Promise((r) => setTimeout(r, 25));

    useChatStore.getState().stop();
    await pB;

    expect(useChatStore.getState().isLoading).toBe(false);
    expect(useChatStore.getState().messages.find((m) => m.role === 'assistant')?.stopped).toBe(true);
    // 后台 s-bg 仍在运行中
    expect(useChatStore.getState().runningSingleConversationIds).toEqual(['s-bg']);

    // 精准中止 s-bg（模拟删除后台单聊场景）
    useChatStore.getState().abortConversationStream('s-bg');
    await pA;
    expect(useChatStore.getState().runningSingleConversationIds).toEqual([]);
    const stoppedBg = (savedByConv.get('s-bg') ?? []).find((m) => m.role === 'assistant');
    expect(stoppedBg?.stopped).toBe(true);
    expect(stoppedBg?.content).toBe('后台半截');
  });

  it('suspendForSwitch() 保留深度思考单聊后台继续输出，并在最终完成时正确冻结推理时长', async () => {
    const savedByConv = new Map<string, Message[]>();
    setConversationPort({
      saveMessages: (id, messages) => savedByConv.set(id, messages),
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });

    const streamThink = createPausableSse();
    mockedAuthFetch.mockImplementationOnce(async (_url, init) =>
      streamThink.response(init?.signal)
    );

    let clock = 1000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    useChatStore.setState({ activeConversationId: 's-think', input: '思考题' });
    const promiseThink = useChatStore.getState().sendMessage();

    await vi.waitFor(() => {
      expect(useChatStore.getState().runningSingleConversationIds).toContain('s-think');
    });

    streamThink.push('data: {"type":"reasoning-delta","text":"先推理一下"}\n\n');
    await new Promise((r) => setTimeout(r, 25));
    clock = 1400;

    // 跨模式切走：单聊保留在后台池，且未提前冻结推理耗时
    useChatStore.getState().suspendForSwitch();
    expect(useChatStore.getState().isLoading).toBe(false);
    expect(useChatStore.getState().runningSingleConversationIds).toEqual(['s-think']);
    const midSaved = (savedByConv.get('s-think') ?? []).find((m) => m.role === 'assistant');
    expect(midSaved?.isStreaming).toBe(true);
    expect(midSaved?.reasoningDurationMs).toBeUndefined();

    clock = 1850;
    streamThink.push('data: {"type":"text-delta","text":"最终答案"}\n\n');
    streamThink.finish();
    await promiseThink;
    nowSpy.mockRestore();

    const finalSaved = (savedByConv.get('s-think') ?? []).find((m) => m.role === 'assistant');
    expect(finalSaved?.content).toBe('最终答案');
    expect(finalSaved?.reasoningDurationMs).toBe(850);
    expect(useChatStore.getState().runningSingleConversationIds).toEqual([]);
  });

  it('reload() 发起的单聊流同样支持切走后在后台完成收尾并持久化', async () => {
    const savedByConv = new Map<string, Message[]>();
    setConversationPort({
      saveMessages: (id, messages) => savedByConv.set(id, messages),
      saveToolOverrides: () => {},
      appendHistory: () => {},
    });

    const streamReload = createPausableSse();
    mockedAuthFetch.mockImplementationOnce(async (_url, init) =>
      streamReload.response(init?.signal)
    );

    useChatStore.setState({
      activeConversationId: 's-reload',
      messages: [
        { id: 'u-r', role: 'user', content: '原问题' },
        { id: 'a-r', role: 'assistant', content: '旧回答' },
      ],
    });
    const reloadPromise = useChatStore.getState().reload('u-r');

    await vi.waitFor(() => {
      expect(useChatStore.getState().runningSingleConversationIds).toContain('s-reload');
    });

    useChatStore.getState().loadConversation('s-other', [], 'xunfei', 'lite');
    streamReload.push('data: {"type":"text-delta","text":"重生成新回答"}\n\n');
    streamReload.finish();
    await reloadPromise;

    const finalAsst = (savedByConv.get('s-reload') ?? []).find((m) => m.role === 'assistant');
    expect(finalAsst?.content).toBe('重生成新回答');
    expect(finalAsst?.isStreaming).toBe(false);
    expect(useChatStore.getState().runningSingleConversationIds).toEqual([]);
  });

  it('notifyFeishuOnComplete 默认关闭，支持显式切换并在 reset() 时复位', async () => {
    vi.resetModules();
    const freshMod = await import('./chat-store');
    expect(freshMod.useChatStore.getState().notifyFeishuOnComplete).toBe(false);

    useChatStore.getState().reset();
    expect(useChatStore.getState().notifyFeishuOnComplete).toBe(false);

    useChatStore.getState().setNotifyFeishuOnComplete(true);
    expect(useChatStore.getState().notifyFeishuOnComplete).toBe(true);

    useChatStore.getState().reset();
    expect(useChatStore.getState().notifyFeishuOnComplete).toBe(false);
  });
});

describe('Agent 原运行重挂与双限制终态（工单 12）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
    resetState();
    useChatStore.setState({
      activeConversationId: 'conv-reattach',
      messages: [
        { id: 'u-1', role: 'user', content: '查规范' },
        {
          id: 'a-1',
          role: 'assistant',
          content: '旧前缀正文',
          isStreaming: false,
          runId: 'run-reattach-1',
          runPending: true,
          citations: {
            99: {
              knowledgeBaseId: 'kb-old',
              documentId: 'doc-stale',
              documentName: '旧引用',
              documentVersion: 1,
              chunkIndex: 0,
              pageNumber: 1,
              headingPath: null,
            },
          },
        },
      ],
    });
  });

  it('重挂收到 run_attached(resumed=true) 时重置累加状态并重建原消息，绝不重复追加正文', async () => {
    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        'data: {"type":"run_attached","runId":"run-reattach-1","resumed":true}\n\n',
        'data: {"type":"text-delta","text":"完整重放"}\n\n',
        'data: {"type":"text-delta","text":"内容。"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );

    await useChatStore.getState().attachAgentRun('run-reattach-1', 'a-1');
    const msg = useChatStore.getState().messages.find((m) => m.id === 'a-1')!;
    expect(msg.content).toBe('完整重放内容。');
    expect(msg.content).not.toContain('旧前缀正文');
    expect(msg.citations).toBeUndefined();
    expect(msg.deliveryState).toBe('complete');
    expect(msg.runPending).toBe(false);
  });

  it('重挂返回 410 时保留已接收正文、标明未完成与不可恢复，并保留已有 evidenceGap', async () => {
    useChatStore.setState({
      messages: [
        { id: 'u-1', role: 'user', content: '查规范' },
        {
          id: 'a-1',
          role: 'assistant',
          content: '已收到的半截正文',
          isStreaming: false,
          runId: 'run-410',
          runPending: true,
          evidenceGap: { partial: true, missingSummary: '缺少附件 B' },
        },
      ],
    });

    mockedAuthFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: 'RUN_UNRECOVERABLE',
          error: '原任务不可恢复，已保留已接收内容，请重新生成',
        }),
        { status: 410, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await useChatStore.getState().attachAgentRun('run-410', 'a-1');
    const msg = useChatStore.getState().messages.find((m) => m.id === 'a-1')!;
    expect(msg.content).toBe('已收到的半截正文');
    expect(msg.runUnavailable).toBe(true);
    expect(msg.deliveryState).toBe('incomplete');
    expect(msg.evidenceGap).toEqual({ partial: true, missingSummary: '缺少附件 B' });
    expect(mockedAuthFetch).toHaveBeenCalledTimes(1);
  });

  it('outcome=success 且携带 evidenceGap 时保持 complete 终态，绝不误标未完成', async () => {
    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        'data: {"type":"run_attached","runId":"run-reattach-1","resumed":true}\n\n',
        'data: {"type":"text-delta","text":"基于现有证据回答。"}\n\n',
        'data: {"type":"stream_end","outcome":"success","evidenceGap":{"partial":true,"missingSummary":"未检索到 2025 补充协议"}}\n\n',
      ])
    );

    await useChatStore.getState().attachAgentRun('run-reattach-1', 'a-1');
    const msg = useChatStore.getState().messages.find((m) => m.id === 'a-1')!;
    expect(msg.deliveryState).toBe('complete');
    expect(msg.evidenceGap).toEqual({
      partial: true,
      missingSummary: '未检索到 2025 补充协议',
    });
  });

  it('outcome=partial 且携带 evidenceGap 时同时保留 incomplete 与缺证限制', async () => {
    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        'data: {"type":"run_attached","runId":"run-reattach-1","resumed":true}\n\n',
        'data: {"type":"text-delta","text":"部分回答"}\n\n',
        'data: {"type":"stream_end","outcome":"partial","evidenceGap":{"partial":true,"missingSummary":"库 B 暂缺明细"}}\n\n',
      ])
    );

    await useChatStore.getState().attachAgentRun('run-reattach-1', 'a-1');
    const msg = useChatStore.getState().messages.find((m) => m.id === 'a-1')!;
    expect(msg.deliveryState).toBe('incomplete');
    expect(msg.evidenceGap).toEqual({ partial: true, missingSummary: '库 B 暂缺明细' });
  });
});

describe('工单 15：chat-store 会话知识范围、本轮不查与确认防重', () => {
  beforeEach(() => {
    useChatStore.getState().reset();
    mockedAuthFetch.mockReset();
  });

  it('skipKnowledgeThisTurn 在发出后自动复位为 false，且请求携带 skipKnowledgeRetrieval=true', async () => {
    useChatStore.setState({
      activeConversationId: 'conv-scope-1',
      knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
      skipKnowledgeThisTurn: true,
    });
    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        'data: {"type":"scope_status","skipped":true,"label":"本轮未检索"}\n\n',
        'data: {"type":"text-delta","text":"已跳过检索"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );

    await useChatStore.getState().sendMessage('只改写上一句');
    const body = JSON.parse(String(mockedAuthFetch.mock.calls[0]?.[1]?.body));
    expect(body.skipKnowledgeRetrieval).toBe(true);
    expect(body.knowledgeScope).toEqual({ mode: 'explicit', knowledgeBaseIds: ['kb-1'] });
    expect(useChatStore.getState().skipKnowledgeThisTurn).toBe(false);
    expect(useChatStore.getState().lastScopeStatusLabel).toBe('本轮未检索');
    expect(useChatStore.getState().knowledgeScope).toEqual({
      mode: 'explicit',
      knowledgeBaseIds: ['kb-1'],
    });
  });

  it('收到 scope_status.updatedSessionScope 时更新并持久化会话范围；cross_scope_once 不覆盖', async () => {
    const saveKnowledgeScope = vi.fn();
    setConversationPort({
      saveMessages: vi.fn(),
      saveToolOverrides: vi.fn(),
      saveKnowledgeScope,
      appendHistory: vi.fn(),
    });

    useChatStore.setState({
      activeConversationId: 'conv-scope-2',
      knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1', 'kb-2'] },
    });

    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        'data: {"type":"scope_confirmation_required","confirmationId":"conf-r","kind":"replace_invalid_scope","title":"部分失效","message":"有 1 个库失效","decisionToken":"tok-r","invalidCount":1,"remainingScope":{"mode":"explicit","knowledgeBaseIds":["kb-2"]},"options":[{"id":"use_remaining","label":"使用剩余 1 个库并更新会话范围","action":"confirm","updatesSessionScope":true},{"id":"cancel","label":"取消","action":"cancel"}]}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );

    await useChatStore.getState().sendMessage('查一下报销标准');
    expect(useChatStore.getState().pendingScopeConfirmation?.confirmationId).toBe('conf-r');

    // 确认替换并验证并发双击仅发出 1 次请求
    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        'data: {"type":"scope_status","label":"已更新会话范围（剩余 1 个知识库）","updatedSessionScope":{"mode":"explicit","knowledgeBaseIds":["kb-2"]}}\n\n',
        'data: {"type":"text-delta","text":"已按剩余库作答"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );

    const p1 = useChatStore.getState().respondScopeConfirmation('use_remaining');
    const p2 = useChatStore.getState().respondScopeConfirmation('use_remaining');
    await Promise.all([p1, p2]);

    expect(mockedAuthFetch).toHaveBeenCalledTimes(2);
    expect(useChatStore.getState().knowledgeScope).toEqual({
      mode: 'explicit',
      knowledgeBaseIds: ['kb-2'],
    });
    expect(saveKnowledgeScope).toHaveBeenCalledWith('conv-scope-2', {
      mode: 'explicit',
      knowledgeBaseIds: ['kb-2'],
    });
    expect(useChatStore.getState().pendingScopeConfirmation).toBeNull();
  });

  it('cross_scope_once 确认后仅本轮生效且绝不覆盖会话范围', async () => {
    const saveKnowledgeScope = vi.fn();
    setConversationPort({
      saveMessages: vi.fn(),
      saveToolOverrides: vi.fn(),
      saveKnowledgeScope,
      appendHistory: vi.fn(),
    });

    useChatStore.setState({
      activeConversationId: 'conv-scope-3',
      knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
      messages: [{ id: 'u-1', role: 'user', content: '参考《最新政策库》' }],
      pendingScopeConfirmation: {
        type: 'scope_confirmation_required',
        confirmationId: 'conf-once',
        kind: 'cross_scope_once',
        title: '确认临时跨范围查询',
        message: '超出当前会话范围',
        decisionToken: 'tok-once',
        options: [
          { id: 'once', label: '仅本次查询', action: 'confirm', updatesSessionScope: false },
          { id: 'cancel', label: '取消', action: 'cancel', updatesSessionScope: false },
        ],
      },
    });

    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        'data: {"type":"scope_status","label":"仅本次跨范围查询已授权（不改变会话范围）"}\n\n',
        'data: {"type":"text-delta","text":"已临时查阅"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );

    await useChatStore.getState().respondScopeConfirmation('once');
    expect(useChatStore.getState().knowledgeScope).toEqual({
      mode: 'explicit',
      knowledgeBaseIds: ['kb-1'],
    });
    expect(saveKnowledgeScope).not.toHaveBeenCalled();
  });
});

describe('useChatStore 分库补查、确认后补充生成与主动通用建议（工单 18/19）', () => {
  beforeEach(() => {
    mockedAuthFetch.mockReset();
    mockedCheckAndWarnLowBalance.mockReset();
    resetState();
  });

  it('retryMessageRetrieval 仅提取失败库与原 citations 调用独立补查接口，单列落盘且原回答不变', async () => {
    const saveMessages = vi.fn();
    setConversationPort({
      saveMessages,
      saveToolOverrides: vi.fn(),
      appendHistory: vi.fn(),
    });

    try {
      const originalUsage = { inputTokens: 12, outputTokens: 24, totalTokens: 36, estimated: false };
      useChatStore.setState({
        activeConversationId: 'conv-retry',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-ok', 'kb-failed'] },
        messages: [
          { id: 'u-1', role: 'user', content: '差旅报销标准是多少？' },
          {
            id: 'a-1',
            role: 'assistant',
            content: '原回答正文',
            isStreaming: false,
            deliveryState: 'complete',
            usage: originalUsage,
            citations: {
              1: {
                knowledgeBaseId: 'kb-ok',
                documentId: 'doc-ok',
                documentName: '财务规范.md',
                documentVersion: 2,
                chunkIndex: 0,
                pageNumber: 1,
                headingPath: null,
              },
            },
            retrievalResult: {
              type: 'retrieval_result',
              scopeMode: 'explicit',
              requestedKnowledgeBaseIds: ['kb-ok', 'kb-failed'],
              actualKnowledgeBases: [
                { id: 'kb-ok', name: '财务库', source: 'explicit' },
                { id: 'kb-failed', name: '人事库', source: 'explicit' },
              ],
              overallStatus: 'partial_failed',
              statusLabel: '部分知识库检索失败',
              perKnowledgeBase: [
                {
                  knowledgeBaseId: 'kb-ok',
                  status: 'ok',
                  degradationReasons: [],
                  relaxedInferredFilter: false,
                  denseCandidateCount: 3,
                  lexicalCandidateCount: 1,
                  returnedChunkCount: 1,
                  eligibleFaqs: [],
                  skippedFaqs: [],
                  durationMs: 20,
                },
                {
                  knowledgeBaseId: 'kb-failed',
                  status: 'all_failed',
                  errorReason: '超时',
                  degradationReasons: [],
                  relaxedInferredFilter: false,
                  denseCandidateCount: 0,
                  lexicalCandidateCount: 0,
                  returnedChunkCount: 0,
                  eligibleFaqs: [],
                  skippedFaqs: [],
                  durationMs: 50,
                },
              ],
            },
          },
        ],
      });

      const retryPayload = {
        retryId: 'retry-100',
        createdAt: '2026-12-29T01:20:00.000Z',
        retriedKnowledgeBaseIds: ['kb-failed'],
        retryMode: 'failed_kbs',
        priorEvidenceStatus: 'valid',
        autoRegenerated: false,
        result: {
          type: 'retrieval_result',
          turnDiagnosticsId: 'retry-100',
          recordedAt: '2026-12-29T01:20:00.000Z',
          scopeMode: 'explicit',
          requestedKnowledgeBaseIds: ['kb-failed'],
          actualKnowledgeBases: [{ id: 'kb-failed', name: '人事库', source: 'explicit' }],
          overallStatus: 'ok',
          statusLabel: '已完成检索',
          perKnowledgeBase: [],
          citations: {
            1: {
              knowledgeBaseId: 'kb-failed',
              documentId: 'doc-hr',
              documentName: '人事新规.md',
              documentVersion: 1,
              chunkIndex: 0,
              pageNumber: 1,
              headingPath: null,
            },
          },
          retrievalUsage: {
            embeddingCalls: 1,
            rerankCalls: 0,
            queriedKnowledgeBaseCount: 1,
            durationMs: 30,
            generationBilled: false,
          },
        },
      };

      mockedAuthFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, retry: retryPayload }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );

      const res = await useChatStore.getState().retryMessageRetrieval('a-1');
      expect(res).toEqual(retryPayload);
      expect(mockedAuthFetch).toHaveBeenCalledTimes(1);
      expect(mockedAuthFetch.mock.calls[0][0]).toBe('/api/chat/retrieval-retry');
      const sentBody = JSON.parse(mockedAuthFetch.mock.calls[0][1]?.body as string);
      expect(sentBody.failedKnowledgeBaseIds).toEqual(['kb-failed']);
      expect(sentBody.priorCitations).toEqual([
        { knowledgeBaseId: 'kb-ok', documentId: 'doc-ok', documentVersion: 2 },
      ]);
      expect(sentBody.retryMode).toBe('failed_kbs');

      const msg = useChatStore.getState().messages[1]!;
      expect(msg.content).toBe('原回答正文');
      expect(msg.usage).toEqual(originalUsage);
      expect(msg.deliveryState).toBe('complete');
      expect(msg.retrievalResult?.overallStatus).toBe('partial_failed');
      expect(msg.retrievalRetries).toHaveLength(1);
      expect(msg.retrievalRetries?.[0]?.retryId).toBe('retry-100');
      expect(saveMessages).toHaveBeenCalledTimes(1);
    } finally {
      resetConversationPort();
    }
  });

  it('supplementAnswerFromRetry 发起全新请求产出新补充消息，原回答与原用量不变', async () => {
    const originalUsage = { inputTokens: 10, outputTokens: 20, totalTokens: 30, estimated: false };
    useChatStore.setState({
      activeConversationId: 'conv-supp',
      knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1', 'kb-2'] },
      messages: [
        { id: 'u-1', role: 'user', content: '报销标准？' },
        {
          id: 'a-1',
          role: 'assistant',
          content: '原回答正文不变',
          isStreaming: false,
          usage: originalUsage,
          retrievalRetries: [
            {
              retryId: 'retry-1',
              createdAt: '2026-12-29T01:20:00.000Z',
              retriedKnowledgeBaseIds: ['kb-2'],
              retryMode: 'failed_kbs',
              priorEvidenceStatus: 'valid',
              autoRegenerated: false,
              result: {
                type: 'retrieval_result',
                scopeMode: 'explicit',
                requestedKnowledgeBaseIds: ['kb-2'],
                actualKnowledgeBases: [{ id: 'kb-2', name: '人事库', source: 'explicit' }],
                overallStatus: 'ok',
                statusLabel: '已完成检索',
                perKnowledgeBase: [],
                citations: {
                  1: {
                    knowledgeBaseId: 'kb-2',
                    documentId: 'doc-new',
                    documentName: '人事新规.md',
                    documentVersion: 2,
                    chunkIndex: 0,
                    pageNumber: 1,
                    headingPath: null,
                  },
                },
              },
            },
          ],
        },
      ],
    });

    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        'data: {"type":"text-delta","text":"补充后的新回答"}\n\n',
        'data: {"type":"stream_end","outcome":"success","usage":{"inputTokens":5,"outputTokens":10,"totalTokens":15,"estimated":false}}\n\n',
      ])
    );

    const outcome = await useChatStore.getState().supplementAnswerFromRetry('a-1', 'retry-1');
    expect(outcome).toBe('sent');

    const msgs = useChatStore.getState().messages;
    expect(msgs).toHaveLength(4);
    expect(msgs[1]?.content).toBe('原回答正文不变');
    expect(msgs[1]?.usage).toEqual(originalUsage);
    expect(msgs[3]?.content).toBe('补充后的新回答');
  });

  it('requestGenericAdvice 发送 genericAdviceMode: true 且绝不修改会话 knowledgeScope', async () => {
    const scope = { mode: 'explicit' as const, knowledgeBaseIds: ['kb-1'] };
    useChatStore.setState({
      activeConversationId: 'conv-gen',
      knowledgeScope: scope,
      messages: [
        { id: 'u-1', role: 'user', content: '2026 年出差补贴怎么计算？' },
        { id: 'a-1', role: 'assistant', content: '知识库未命中', isStreaming: false },
      ],
    });

    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        'data: {"type":"text-delta","text":"通用参考建议"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ])
    );

    const outcome = await useChatStore.getState().requestGenericAdvice('a-1');
    expect(outcome).toBe('sent');

    const body = JSON.parse(mockedAuthFetch.mock.calls[0][1]?.body as string);
    expect(body.genericAdviceMode).toBe(true);
    expect(useChatStore.getState().knowledgeScope).toEqual(scope);
    expect(useChatStore.getState().messages).toHaveLength(4);
    expect(useChatStore.getState().messages[3]?.content).toBe('通用参考建议');
  });
});

describe('retryMessageRetrieval 通道选择与沿用原轮实际过滤条件（US-3、US-4）', () => {
  it('某库标准问答正常但正文超时时，默认以 chunks_only 只重试正文并携带原轮实际过滤条件', async () => {
    const saveMessages = vi.fn();
    mockedAuthFetch.mockReset();
    setConversationPort({ saveMessages, saveToolOverrides: vi.fn(), appendHistory: vi.fn() });
    try {
      useChatStore.setState({
        activeConversationId: 'conv-chunk-only',
        knowledgeScope: { mode: 'explicit', knowledgeBaseIds: ['kb-1'] },
        messages: [
          { id: 'u-c', role: 'user', content: '只查 2026 年的报销标准' },
          {
            id: 'a-c',
            role: 'assistant',
            content: '标准问答原回答',
            isStreaming: false,
            deliveryState: 'complete',
            retrievalResult: {
              type: 'retrieval_result',
              scopeMode: 'explicit',
              requestedKnowledgeBaseIds: ['kb-1'],
              actualKnowledgeBases: [{ id: 'kb-1', name: '制度库', source: 'explicit' }],
              overallStatus: 'partial_failed',
              statusLabel: '部分失败',
              perKnowledgeBase: [
                {
                  knowledgeBaseId: 'kb-1',
                  status: 'partial_failed',
                  chunkErrorReason: '正文检索超时',
                  degradationReasons: [],
                  explicitFilterApplied: { dept: '财务' },
                  relaxedInferredFilter: false,
                  denseCandidateCount: 0,
                  lexicalCandidateCount: 0,
                  returnedChunkCount: 0,
                  eligibleFaqs: [],
                  skippedFaqs: [],
                  durationMs: 40,
                },
              ],
            } as never,
          },
        ],
      });

      const retryPayload = {
        retryId: 'r-chunk-1',
        createdAt: new Date().toISOString(),
        retriedKnowledgeBaseIds: ['kb-1'],
        retryMode: 'chunks_only',
        priorEvidenceStatus: 'valid',
        autoRegenerated: false,
        result: {
          type: 'retrieval_result',
          scopeMode: 'explicit',
          requestedKnowledgeBaseIds: ['kb-1'],
          actualKnowledgeBases: [{ id: 'kb-1', source: 'explicit' }],
          overallStatus: 'empty',
          statusLabel: '未命中',
          perKnowledgeBase: [],
        },
      };
      mockedAuthFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, retry: retryPayload }), { status: 200 })
      );

      await useChatStore.getState().retryMessageRetrieval('a-c');

      const body = JSON.parse(mockedAuthFetch.mock.calls[0]?.[1]?.body as string);
      expect(body.retryMode).toBe('chunks_only');
      expect(body.failedKnowledgeBaseIds).toEqual(['kb-1']);
      expect(body.appliedExplicitFilter).toEqual({ dept: '财务' });
      expect(body.appliedInferredFilter).toEqual({});
    } finally {
      resetConversationPort();
    }
  });

  it('原轮已放宽年份（explicitFilterApplied 为空对象/缺省）时也显式传空对象，防服务端从 query 重提年份', async () => {
    mockedAuthFetch.mockReset();
    setConversationPort({ saveMessages: vi.fn(), saveToolOverrides: vi.fn(), appendHistory: vi.fn() });
    try {
      useChatStore.setState({
        activeConversationId: 'conv-relax',
        messages: [
          { id: 'u-r', role: 'user', content: '只查 2026 年的政策' },
          {
            id: 'a-r',
            role: 'assistant',
            content: '原回答',
            isStreaming: false,
            retrievalResult: {
              type: 'retrieval_result',
              scopeMode: 'explicit',
              requestedKnowledgeBaseIds: ['kb-1'],
              actualKnowledgeBases: [{ id: 'kb-1', source: 'explicit' }],
              overallStatus: 'partial_failed',
              statusLabel: '部分失败',
              perKnowledgeBase: [
                {
                  knowledgeBaseId: 'kb-1',
                  status: 'partial_failed',
                  chunkErrorReason: '超时',
                  degradationReasons: [],
                  relaxedInferredFilter: false,
                  denseCandidateCount: 0,
                  lexicalCandidateCount: 0,
                  returnedChunkCount: 0,
                  eligibleFaqs: [],
                  skippedFaqs: [],
                  durationMs: 40,
                },
              ],
            } as never,
          },
        ],
      });
      mockedAuthFetch.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            retry: {
              retryId: 'r-1',
              createdAt: new Date().toISOString(),
              retriedKnowledgeBaseIds: ['kb-1'],
              retryMode: 'chunks_only',
              priorEvidenceStatus: 'valid',
              autoRegenerated: false,
              result: { type: 'retrieval_result' },
            },
          }),
          { status: 200 }
        )
      );
      await useChatStore.getState().retryMessageRetrieval('a-r');
      const body = JSON.parse(mockedAuthFetch.mock.calls[0]?.[1]?.body as string);
      expect(body).toHaveProperty('appliedExplicitFilter', {});
      expect(body).toHaveProperty('appliedInferredFilter', {});
    } finally {
      resetConversationPort();
    }
  });
describe('补查过滤条件跨库一致性保护（F3）', () => {
  const mockRetryOk = () => {
    mockedAuthFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          retry: {
            retryId: 'r-f3',
            createdAt: new Date().toISOString(),
            retriedKnowledgeBaseIds: ['kb-a', 'kb-b'],
            retryMode: 'failed_kbs',
            priorEvidenceStatus: 'valid',
            autoRegenerated: false,
            result: { type: 'retrieval_result' },
          },
        }),
        { status: 200 }
      )
    );
  };
  const setMultiKbFailure = (facts: Array<Record<string, unknown>>) => {
    useChatStore.setState({
      activeConversationId: 'conv-f3',
      messages: [
        { id: 'u-f3', role: 'user', content: '2026 年的报销政策' },
        {
          id: 'a-f3',
          role: 'assistant',
          content: '原回答',
          isStreaming: false,
          retrievalResult: {
            type: 'retrieval_result',
            scopeMode: 'explicit',
            requestedKnowledgeBaseIds: ['kb-a', 'kb-b'],
            actualKnowledgeBases: [
              { id: 'kb-a', source: 'explicit' },
              { id: 'kb-b', source: 'explicit' },
            ],
            overallStatus: 'partial_failed',
            statusLabel: '部分失败',
            perKnowledgeBase: facts,
          } as never,
        },
      ],
    });
  };
  const baseFact = (kbId: string, extra: Record<string, unknown>) => ({
    knowledgeBaseId: kbId,
    status: 'partial_failed',
    chunkErrorReason: '超时',
    degradationReasons: [],
    relaxedInferredFilter: false,
    denseCandidateCount: 0,
    lexicalCandidateCount: 0,
    returnedChunkCount: 0,
    durationMs: 40,
    ...extra,
  });

  beforeEach(() => {
    mockedAuthFetch.mockReset();
    setConversationPort({ saveMessages: vi.fn(), saveToolOverrides: vi.fn(), appendHistory: vi.fn() });
  });
  afterEach(() => resetConversationPort());

  it('库 A 保留推断条件、库 B 已放宽推断条件时：补查 appliedInferredFilter 传 {} 不强加给 B，appliedExplicitFilter 仅在两库一致时下发', async () => {
    setMultiKbFailure([
      baseFact('kb-a', { inferredFilterApplied: { year: 2025 }, explicitFilterApplied: { dept: '财务' } }),
      baseFact('kb-b', { relaxedInferredFilter: true, inferredFilterApplied: undefined, explicitFilterApplied: { dept: '财务' } }),
    ]);
    mockRetryOk();
    await useChatStore.getState().retryMessageRetrieval('a-f3');
    const body = JSON.parse(mockedAuthFetch.mock.calls[0]?.[1]?.body as string);
    expect(body.failedKnowledgeBaseIds).toEqual(expect.arrayContaining(['kb-a', 'kb-b']));
    expect(body.appliedInferredFilter).toEqual({});
    expect(body.appliedExplicitFilter).toEqual({ dept: '财务' });
  });

  it('两库均保留同一推断条件（键序不同）时正常下发推断条件', async () => {
    setMultiKbFailure([
      baseFact('kb-a', { inferredFilterApplied: { year: 2026, region: '华东' } }),
      baseFact('kb-b', { inferredFilterApplied: { region: '华东', year: 2026 } }),
    ]);
    mockRetryOk();
    await useChatStore.getState().retryMessageRetrieval('a-f3');
    const body = JSON.parse(mockedAuthFetch.mock.calls[0]?.[1]?.body as string);
    expect(body.appliedInferredFilter).toEqual({ year: 2026, region: '华东' });
  });

  it('两库推断条件互不相同（或一库有一库空）时均传 {} 不强加单一库条件', async () => {
    setMultiKbFailure([
      baseFact('kb-a', { inferredFilterApplied: { year: 2025 } }),
      baseFact('kb-b', { inferredFilterApplied: { year: 2026 } }),
    ]);
    mockRetryOk();
    await useChatStore.getState().retryMessageRetrieval('a-f3');
    const body1 = JSON.parse(mockedAuthFetch.mock.calls[0]?.[1]?.body as string);
    expect(body1.appliedInferredFilter).toEqual({});

    // 再验证同库多条事实时非空 filter 合并与空事实不污染一致性
    setMultiKbFailure([
      baseFact('kb-a', { inferredFilterApplied: { year: 2026 } }),
      baseFact('kb-a', { inferredFilterApplied: { year: 2026 } }),
      baseFact('kb-b', { inferredFilterApplied: { year: 2026 } }),
    ]);
    mockRetryOk();
    await useChatStore.getState().retryMessageRetrieval('a-f3');
    const body2 = JSON.parse(mockedAuthFetch.mock.calls[1]?.[1]?.body as string);
    expect(body2.appliedInferredFilter).toEqual({ year: 2026 });
  });
});
});
