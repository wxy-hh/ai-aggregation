import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useChatStore, type Message } from './chat-store';
import { useSettingsStore } from './settings-store';
import { resetConversationPort, setConversationPort } from './conversation-port';
import { authFetch } from '@/lib/api/client';
import type { AgentPlan, Artifact } from '@repo/shared';

vi.mock('@/lib/api/client', () => ({
  authFetch: vi.fn(),
  fetchWithAuth: vi.fn(),
  authHeaders: vi.fn(),
}));
vi.mock('@/lib/billing/balance-warning', () => ({
  checkAndWarnLowBalance: vi.fn(),
}));
vi.mock('@/lib/events/tracker', () => ({ trackEvent: vi.fn() }));

const mockedAuthFetch = vi.mocked(authFetch);

function sseResponse(events: unknown[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

function requestBody(n = 0): Record<string, unknown> {
  const init = mockedAuthFetch.mock.calls[n][1] as { body: string };
  return JSON.parse(init.body) as Record<string, unknown>;
}

function makeGapMessage(id = 'asst-gap'): Message {
  const plan: AgentPlan = {
    id: 'plan-gap',
    title: '行业深度调研',
    steps: [
      { id: 'step-1', title: '行业背景检索', status: 'completed', summary: '已完成检索' },
      { id: 'step-2', title: '竞品价格交叉验证', status: 'skipped', summary: '信息已充分，本阶段未执行检索' },
      { id: 'step-3', title: '整合信息，撰写报告', status: 'completed', summary: '任务交付完成' },
    ],
  };
  return {
    id,
    role: 'assistant',
    content: '已完成部分调研，报告在工作台。',
    artifactIds: ['industry-report-2026'],
    plan,
  };
}

const originalReport: Artifact = {
  id: 'industry-report-2026',
  type: 'markdown',
  title: '2026 行业深度研报',
  content: '# 2026 行业深度研报\n\n## 背景\n\n背景原文保留。\n\n## 交叉验证\n\n旧验证结论。\n',
  status: 'complete',
  createdAt: 1000,
};

describe('chat-store 增量补查（startResearchFollowUp，ADR-0104）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useChatStore.getState().reset();
    useSettingsStore.getState().setAgentMode(true);
    // 故意制造「用户当前状态已漂移」：能力包切到 visual-report、工具面板停用 web_search、工作台未展开且焦点在无关产物
    useChatStore.getState().setCapabilityPackKey('visual-report');
    useChatStore.setState({
      toolOverrides: { web_search: false, web_fetch: false },
      notifyFeishuOnComplete: true,
      isWorkspaceOpen: false,
      activeArtifactId: null,
    });
    setConversationPort({
      saveMessages: vi.fn(),
      appendHistory: vi.fn(),
      updateHistoryTitle: vi.fn(),
    } as unknown as Parameters<typeof setConversationPort>[0]);
  });

  afterEach(() => {
    resetConversationPort();
  });

  it('末条缺口报告发起补查：发送自然语言 user 消息，强制 agent=true 并剥离能力包/停用键/完成推送漂移，精准注入原报告 focus（不要求打开工作台）', async () => {
    const source = makeGapMessage();
    const unrelatedLater: Artifact = {
      ...originalReport,
      id: 'later-doc',
      title: '后来写的宣传文案',
      content: '# 宣传文案\n\n无关内容',
    };
    useChatStore.setState({
      messages: [{ id: 'u1', role: 'user', content: '调研一下行业' }, source],
      artifacts: [originalReport, unrelatedLater],
      activeArtifactId: 'later-doc',
      isWorkspaceOpen: false,
    });

    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        { type: 'agent_note', text: '补查检索完成，正在撰写更新后的报告' },
        { type: 'artifact_start', artifact: { id: 'art-new', identifier: 'new', type: 'markdown', title: '新版' } },
        { type: 'artifact_delta', id: 'art-new', delta: '新版内容' },
        { type: 'artifact_end', id: 'art-new', status: 'complete' },
        { type: 'stream_end', outcome: 'success' },
      ])
    );

    const outcome = await useChatStore.getState().startResearchFollowUp(source.id);
    expect(outcome).toBe('sent');
    expect(mockedAuthFetch).toHaveBeenCalledTimes(1);

    const body = requestBody(0);
    expect(body.agent).toBe(true);
    expect(body.researchFollowUp).toBe(true);
    expect(body).not.toHaveProperty('capabilityPack');
    expect(body).not.toHaveProperty('disabledToolKeys');
    expect(body).not.toHaveProperty('notifyFeishuOnComplete');

    const wireMessages = body.messages as Array<{ role: string; content: string }>;
    const lastUser = wireMessages[wireMessages.length - 1];
    expect(lastUser.role).toBe('user');
    expect(lastUser.content).toContain('竞品价格交叉验证');
    expect(lastUser.content).not.toContain('请根据已调整的计划继续执行');

    // 精准传原报告 A 而非后来写的文案 B，且 workspaceOpen=true 后台注入（用户屏幕上的工作台仍未打开）
    const ctx = body.artifactContext as {
      workspaceOpen: boolean;
      focus: { id: string; identifier?: string; content: string };
    };
    expect(ctx.workspaceOpen).toBe(true);
    expect(ctx.focus.id).toBe('industry-report-2026');
    expect(ctx.focus.content).toContain('背景原文保留');

    // 会话末尾新增了干净的 user 消息与完成的 assistant 补查气泡
    const msgs = useChatStore.getState().messages;
    expect(msgs.length).toBe(4);
    expect(msgs[2].role).toBe('user');
    expect(msgs[3].role).toBe('assistant');
    expect(msgs[3].isStreaming).toBe(false);
  });

  it('守卫：非最后一条、非缺口全绿报告、生成中发起补查均返回 skipped 且不发出请求', async () => {
    const allGreen: Message = {
      ...makeGapMessage('green'),
      plan: {
        id: 'p-green',
        title: 't',
        steps: [
          { id: 's1', title: '检索', status: 'completed' },
          { id: 's2', title: '输出', status: 'completed' },
        ],
      },
    };
    useChatStore.setState({ messages: [allGreen] });
    expect(await useChatStore.getState().startResearchFollowUp('green')).toBe('skipped');

    // 中间轮消息：后面还有新 assistant
    const gap = makeGapMessage('mid-gap');
    useChatStore.setState({
      messages: [gap, { id: 'u2', role: 'user', content: '接着聊' }, { id: 'a2', role: 'assistant', content: '新回答' }],
    });
    expect(await useChatStore.getState().startResearchFollowUp('mid-gap')).toBe('skipped');
    expect(mockedAuthFetch).not.toHaveBeenCalled();
  });

  it('原产物补丁未应用时（section 标题找不到），在补查气泡正文末尾如实追加中文提示；全部应用时不追加', async () => {
    const source = makeGapMessage();
    useChatStore.setState({
      messages: [{ id: 'u1', role: 'user', content: '调研' }, source],
      artifacts: [originalReport],
      activeArtifactId: null,
      isWorkspaceOpen: false,
    });

    // 第一次补查：section 编造了不存在的标题 → not-found 失败
    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        {
          type: 'artifact_start',
          artifact: {
            id: 'industry-report-2026',
            type: 'markdown',
            title: '2026 行业深度研报',
            section: '## 根本不存在的标题',
          },
        },
        {
          type: 'artifact_delta',
          id: 'industry-report-2026',
          delta: '## 根本不存在的标题\n\n补充内容',
        },
        { type: 'artifact_end', id: 'industry-report-2026', status: 'complete' },
        { type: 'stream_end', outcome: 'success' },
      ])
    );

    expect(await useChatStore.getState().startResearchFollowUp(source.id)).toBe('sent');
    const failedMsg = useChatStore.getState().messages.at(-1)!;
    expect(failedMsg.content).toContain('部分章节更新未能应用');
    // 原报告正文未被失败补丁破坏
    expect(useChatStore.getState().artifacts[0].content).toBe(originalReport.content);

    // 第二次补查（对刚生成的新末条消息手工构造缺口或直接追加一条缺口消息）：section 正确 → 已应用，不追加失败提示
    const source2 = makeGapMessage('asst-gap-2');
    useChatStore.setState((s) => ({ messages: [...s.messages, source2] }));
    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        {
          type: 'artifact_start',
          artifact: {
            id: 'industry-report-2026',
            type: 'markdown',
            title: '2026 行业深度研报',
            section: '## 交叉验证',
          },
        },
        {
          type: 'artifact_delta',
          id: 'industry-report-2026',
          delta: '## 交叉验证\n\n新交叉验证结论（已核实多信源）。',
        },
        { type: 'artifact_end', id: 'industry-report-2026', status: 'complete' },
        { type: 'stream_end', outcome: 'success' },
      ])
    );

    expect(await useChatStore.getState().startResearchFollowUp(source2.id)).toBe('sent');
    const okMsg = useChatStore.getState().messages.at(-1)!;
    expect(okMsg.content).not.toContain('部分章节更新未能应用');
    const updatedReport = useChatStore.getState().artifacts.find((a) => a.id === 'industry-report-2026')!;
    expect(updatedReport.content).toContain('背景原文保留');
    expect(updatedReport.content).toContain('新交叉验证结论（已核实多信源）');
    expect(updatedReport.versions!.length).toBeGreaterThanOrEqual(2);
  });
});

describe('createStreamEventApplier 单条补丁结果回调（防长度边界漏报）', () => {
  it('恰好只有 1 条补丁结果时同样触发 onPatchResultsSettled（击杀 > 变 >= 的边界变异）', async () => {
    const { runChatStreamSession } = await import('./chat-store');
    let messages: Message[] = [
      { id: 'u1', role: 'user', content: 'hi' },
      { id: 'a1', role: 'assistant', content: '', isStreaming: true },
    ];
    let artifacts: Artifact[] = [originalReport];
    const seen: string[] = [];
    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        {
          type: 'artifact_start',
          artifact: {
            id: 'industry-report-2026',
            type: 'markdown',
            title: '2026 行业深度研报',
            section: '## 交叉验证',
          },
        },
        {
          type: 'artifact_delta',
          id: 'industry-report-2026',
          delta: '## 交叉验证\n\n仅一个补丁章节。',
        },
        { type: 'artifact_end', id: 'industry-report-2026', status: 'complete' },
        { type: 'stream_end', outcome: 'success' },
      ])
    );
    await runChatStreamSession(
      {
        getMessages: () => messages,
        updateMessages: (up) => (messages = up(messages)),
        setError: () => {},
        activeConversationId: () => null,
        getArtifacts: () => artifacts,
        updateArtifacts: (up) => {
          artifacts = up(artifacts);
        },
      },
      'a1',
      { body: { messages: [] } as never, signal: new AbortController().signal },
      undefined,
      {
        onPatchResultsSettled: (results) => {
          seen.push(...results.map((r) => r.status));
        },
      }
    );
    expect(seen).toEqual(['applied']);
  });
});

describe('createStreamEventApplier 补丁结果回调边界（重复 end 与无 getArtifacts 防御）', () => {
  it('同一 artifact 重复收到 artifact_end（patchReport 无新增）时只回调一次 onPatchResultsSettled；无 getArtifacts 时不抛错', async () => {
    const { createStreamEventApplier } = await import('./chat-store');
    const settledResults: string[][] = [];
    const mkMessages: Message[] = [
      { id: 'u1', role: 'user', content: 'hi' },
      { id: 'a1', role: 'assistant', content: '' },
    ];
    const deps = {
      getMessages: () => mkMessages,
      updateMessages: (up: (m: Message[]) => Message[]) => up(mkMessages),
      setError: () => {},
      activeConversationId: () => null,
    };
    const applier = createStreamEventApplier({
      deps,
      assistantId: 'a1',
      persist: () => {},
      source: 'live',
      trackMetrics: false,
      onPatchResultsSettled: (rs) => settledResults.push(rs.map((r) => r.status)),
    });
    // 没有注入 getArtifacts：settled 为 undefined，不应抛错也不应误触发回调
    expect(() => applier.handlers.onArtifactEnd?.('art-x', 'complete')).not.toThrow();
    expect(settledResults).toEqual([]);

    // 正常场景：先产生 1 个补丁，随后重复触发同一 artifact 的 end（patchReport 长度未增）
    let arts: Artifact[] = [originalReport];
    const deps2 = {
      ...deps,
      getArtifacts: () => arts,
      updateArtifacts: (up: (a: Artifact[]) => Artifact[]) => {
        arts = up(arts);
      },
    };
    const calls: string[][] = [];
    const applier2 = createStreamEventApplier({
      deps: deps2,
      assistantId: 'a1',
      persist: () => {},
      source: 'live',
      trackMetrics: false,
      onPatchResultsSettled: (rs) => calls.push(rs.map((r) => r.status)),
    });
    applier2.handlers.onArtifactStart?.({
      id: 'industry-report-2026',
      type: 'markdown',
      title: '2026 行业深度研报',
      section: '## 交叉验证',
    });
    applier2.handlers.onArtifactDelta?.('industry-report-2026', '## 交叉验证\n\n新内容');
    applier2.handlers.onArtifactEnd?.('industry-report-2026', 'complete');
    applier2.handlers.onArtifactEnd?.('industry-report-2026', 'complete');
    expect(calls).toEqual([['applied']]);
  });

  it('sendMessage 不传 options（undefined）时解构默认对象生效，不抛错', async () => {
    mockedAuthFetch.mockClear();
    useChatStore.setState({
      messages: [],
      input: '普通提问',
      isLoading: false,
    });
    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        { type: 'text-delta', text: '你好' },
        { type: 'stream_end', outcome: 'success' },
      ])
    );
    const res = await useChatStore.getState().sendMessage(undefined);
    expect(res).toBe('sent');
    expect(mockedAuthFetch).toHaveBeenCalledTimes(1);
  });
});

describe('审查修复回归：F1 精确归因与目标气泡绑定、F2 草稿截断丢弃感知（ADR-0104 US-8）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useChatStore.getState().reset();
    useSettingsStore.getState().setAgentMode(true);
    setConversationPort({
      saveMessages: vi.fn(),
      appendHistory: vi.fn(),
      updateHistoryTitle: vi.fn(),
    } as unknown as Parameters<typeof setConversationPort>[0]);
  });

  afterEach(() => {
    resetConversationPort();
  });

  it('F1：补丁因标题重复（duplicate）失败时，提示不硬编码「未匹配到原章节标题」，而是准确描述未应用结果', async () => {
    const dupReport: Artifact = {
      ...originalReport,
      id: 'dup-report',
      content: '# 报告\n\n## 重复标题\n\nA\n\n## 重复标题\n\nB\n',
    };
    const source: Message = {
      ...makeGapMessage('asst-dup'),
      artifactIds: ['dup-report'],
    };
    useChatStore.setState({
      activeConversationId: 'conv-dup',
      messages: [{ id: 'u1', role: 'user', content: '调研' }, source],
      artifacts: [dupReport],
    });

    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        {
          type: 'artifact_start',
          artifact: { id: 'dup-report', type: 'markdown', title: '报告', section: '## 重复标题' },
        },
        { type: 'artifact_delta', id: 'dup-report', delta: '## 重复标题\n\n新内容' },
        { type: 'artifact_end', id: 'dup-report', status: 'complete' },
        { type: 'stream_end', outcome: 'success' },
      ])
    );

    expect(await useChatStore.getState().startResearchFollowUp(source.id)).toBe('sent');
    const lastMsg = useChatStore.getState().messages.at(-1)!;
    expect(lastMsg.content).toContain('部分章节更新未能应用');
    expect(lastMsg.content).not.toContain('（未匹配到原章节标题）');
  });

  it('F2：第 1 个补丁 applied、第 2 个补丁未闭合被截断丢弃（artifact_end error → draft-discarded）时仍如实提示，不误报全部成功', async () => {
    const source = makeGapMessage('asst-f2');
    useChatStore.setState({
      activeConversationId: 'conv-f2',
      messages: [{ id: 'u1', role: 'user', content: '调研' }, source],
      artifacts: [originalReport],
    });

    mockedAuthFetch.mockResolvedValueOnce(
      sseResponse([
        {
          type: 'artifact_start',
          artifact: {
            id: 'industry-report-2026',
            type: 'markdown',
            title: '2026 行业深度研报',
            section: '## 交叉验证',
          },
        },
        {
          type: 'artifact_delta',
          id: 'industry-report-2026',
          delta: '## 交叉验证\n\n第一个补丁成功写入的新结论。',
        },
        { type: 'artifact_end', id: 'industry-report-2026', status: 'complete' },
        // 第二个补丁未闭合（例如输出上限截断），抽取器 flush 发 error 结束帧 → discardDraft
        {
          type: 'artifact_start',
          artifact: {
            id: 'industry-report-2026',
            type: 'markdown',
            title: '2026 行业深度研报',
            section: '## 背景',
          },
        },
        {
          type: 'artifact_delta',
          id: 'industry-report-2026',
          delta: '## 背景\n\n第二个补丁写到一半被截断了…',
        },
        { type: 'artifact_end', id: 'industry-report-2026', status: 'error' },
        { type: 'stream_end', outcome: 'success' },
      ])
    );

    expect(await useChatStore.getState().startResearchFollowUp(source.id)).toBe('sent');
    const lastMsg = useChatStore.getState().messages.at(-1)!;
    // 第一个补丁已生效，内容保留；但第二个被丢弃必须出现提示
    const updated = useChatStore.getState().artifacts[0].content;
    expect(updated).toContain('第一个补丁成功写入的新结论');
    expect(lastMsg.content).toMatch(/部分章节更新未能应用|未完全应用|被丢弃|未能全部应用/);
  });

  it('F1：补查进行中若发生会话切换（activeConversationId 变化、messages 变为新会话），绝不把提示写入新会话或覆盖其正文', async () => {
    const source = makeGapMessage('asst-f3');
    useChatStore.setState({
      activeConversationId: 'conv-A',
      messages: [{ id: 'u-A', role: 'user', content: 'A会话' }, source],
      artifacts: [originalReport],
    });
    const port = { saveMessages: vi.fn(), appendHistory: vi.fn(), updateHistoryTitle: vi.fn() };
    setConversationPort(port as unknown as Parameters<typeof setConversationPort>[0]);

    // 自定义一个 SSE 流：先吐出一个失败补丁，随后异步模拟用户在收尾阶段切换到 conv-B
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (e: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
        send({
          type: 'artifact_start',
          artifact: {
            id: 'industry-report-2026',
            type: 'markdown',
            title: '2026 行业深度研报',
            section: '## 不存在的章节',
          },
        });
        send({
          type: 'artifact_delta',
          id: 'industry-report-2026',
          delta: '## 不存在的章节\n\n内容',
        });
        send({ type: 'artifact_end', id: 'industry-report-2026', status: 'complete' });
        // 等流消费与失败补丁落地后再异步切换会话
        await new Promise((r) => setTimeout(r, 60));
        useChatStore.setState({
          activeConversationId: 'conv-B',
          messages: [
            { id: 'u-B', role: 'user', content: '另一个会话的问题' },
            { id: 'asst-B-original', role: 'assistant', content: '另一个会话的干净回答' },
          ],
        });
        await new Promise((r) => setTimeout(r, 60));
        send({ type: 'stream_end', outcome: 'success' });
        controller.close();
      },
    });
    mockedAuthFetch.mockResolvedValueOnce(
      new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
    );

    const outcome = await useChatStore.getState().startResearchFollowUp(source.id);
    expect(outcome).toBe('sent');
    // 当前 conv-B 最后一条消息正文不得被追加补查提示
    const currentMsgs = useChatStore.getState().messages;
    expect(currentMsgs.every((m) => !m.content.includes('部分章节更新未能应用'))).toBe(true);
    // saveMessages 不得以 conv-B 的身份写入含补查提示的消息
    for (const call of port.saveMessages.mock.calls) {
      if (call[0] === 'conv-B') {
        const msgs = call[1] as Message[];
        expect(msgs.every((m) => !m.content.includes('部分章节更新未能应用'))).toBe(true);
      }
    }
  });
});

describe('onPatchDraftDiscarded 两侧条件独立击杀变异', () => {
  it('全新产物首次生成即截断 error（无上一版，status=error 且无 draft-discarded 标记）也触发草稿丢弃回调', async () => {
    const { createStreamEventApplier } = await import('./chat-store');
    const discarded: string[] = [];
    const msgs: Message[] = [{ id: 'a1', role: 'assistant', content: '' }];
    let arts: Artifact[] = [];
    const applier = createStreamEventApplier({
      deps: {
        getMessages: () => msgs,
        updateMessages: (u) => u(msgs),
        setError: () => {},
        activeConversationId: () => null,
        getArtifacts: () => arts,
        updateArtifacts: (u) => {
          arts = u(arts);
        },
      },
      assistantId: 'a1',
      persist: () => {},
      source: 'live',
      onPatchDraftDiscarded: (id) => discarded.push(id),
    });
    applier.handlers.onArtifactStart?.({ id: 'brand-new', type: 'markdown', title: '全新' });
    applier.handlers.onArtifactDelta?.('brand-new', '# 半成品\n\n写到一半');
    applier.handlers.onArtifactEnd?.('brand-new', 'error');
    expect(discarded).toEqual(['brand-new']);
    // 再次 end 不重复回调（Set 去重）
    applier.handlers.onArtifactEnd?.('brand-new', 'error');
    expect(discarded).toEqual(['brand-new']);
  });
});
