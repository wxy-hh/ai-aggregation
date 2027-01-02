import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useChatStore } from './chat-store';
import { authFetch } from '@/lib/api/client';

vi.mock('@/lib/billing/balance-warning', () => ({ checkAndWarnLowBalance: vi.fn() }));

vi.mock('@/lib/api/client', () => ({
  authFetch: vi.fn(),
  fetchWithAuth: vi.fn(),
  authHeaders: vi.fn(),
}));

const mockedFetch = vi.mocked(authFetch);

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
}

function okStreamFrames(text = '回答'): string[] {
  return [
    `data: {"type":"text-delta","text":${JSON.stringify(text)}}\n\n`,
    'data: {"type":"stream_end","outcome":"success"}\n\n',
  ];
}

function scopeSkipStreamFrames(): string[] {
  return [
    `data: ${JSON.stringify({
      type: 'retrieval_result',
      turnDiagnosticsId: 'diag-skip-1',
      recordedAt: new Date().toISOString(),
      scopeMode: 'skipped',
      requestedKnowledgeBaseIds: [],
      actualKnowledgeBases: [],
      overallStatus: 'not_queried',
      statusLabel: '本轮未检索',
      perKnowledgeBase: [],
      retrievalUsage: { embeddingCalls: 0, rerankCalls: 0, queriedKnowledgeBaseCount: 0, durationMs: 0, generationBilled: true },
    })}\n\n`,
    ...okStreamFrames('按通用知识回答'),
  ];
}

const scopeA = { mode: 'explicit' as const, knowledgeBaseIds: ['kb-a'] };
const scopeB = { mode: 'explicit' as const, knowledgeBaseIds: ['kb-b', 'kb-c'] };

describe('重新生成沿用知识范围与本轮语义（US-1、US-2）', () => {
  beforeEach(() => {
    mockedFetch.mockReset();
    useChatStore.setState({
      messages: [],
      input: '',
      isLoading: false,
      error: null,
      activeConversationId: null,
      knowledgeScope: scopeA,
      skipKnowledgeThisTurn: false,
      pendingScopeConfirmation: null,
      confirmationInFlight: false,
      lastScopeStatusLabel: null,
      provider: 'xunfei',
      model: undefined,
      toolOverrides: {},
    });
  });

  it('首次选库 A 发送后改选为 B，重新生成携带当前范围 B 且复用原轮 turnId，不消费下一轮开关', async () => {
    mockedFetch.mockResolvedValueOnce(sseResponse(okStreamFrames('首次回答')));
    await useChatStore.getState().sendMessage('查一下报销', undefined, {});
    const firstTurnUser = useChatStore.getState().messages.find((m) => m.role === 'user')!;

    // 用户在两次操作之间改选了范围 B，并为下一次新提问打开了「本轮不查」（下一轮开关）
    useChatStore.setState({ knowledgeScope: scopeB, skipKnowledgeThisTurn: true });

    mockedFetch.mockResolvedValueOnce(sseResponse(okStreamFrames('重生成回答')));
    await useChatStore.getState().reload();

    expect(mockedFetch).toHaveBeenCalledTimes(2);
    const secondBody = JSON.parse(mockedFetch.mock.calls[1]![1]!.body as string);
    expect(secondBody.knowledgeScope).toEqual(scopeB);
    expect(secondBody.chatScene).toBe('single');
    expect(secondBody.turnId).toBe(firstTurnUser.id);
    // 原轮不是「本轮不查」，不继承下一轮开关的 skipKnowledgeThisTurn
    expect(secondBody.skipKnowledgeRetrieval).not.toBe(true);
    // 下一轮开关未被重新生成消费清空
    expect(useChatStore.getState().skipKnowledgeThisTurn).toBe(true);
  });

  it('原轮为「本轮不查」（retrievalResult.scopeMode=skipped）时，重新生成保持本轮不查', async () => {
    useChatStore.setState({
      activeConversationId: 'conv-skip',
      knowledgeScope: scopeA,
      skipKnowledgeThisTurn: false,
      messages: [
        { id: 'u-skip-1', role: 'user', content: '帮我改写这段话' },
        {
          id: 'a-skip-1',
          role: 'assistant',
          content: '按通用知识回答',
          isStreaming: false,
          deliveryState: 'complete',
          retrievalResult: {
            type: 'retrieval_result',
            scopeMode: 'skipped',
            requestedKnowledgeBaseIds: [],
            actualKnowledgeBases: [],
            overallStatus: 'not_queried',
            statusLabel: '本轮未检索',
            perKnowledgeBase: [],
          } as never,
        },
      ],
    });

    mockedFetch.mockResolvedValueOnce(sseResponse(okStreamFrames('改写完成')));
    await useChatStore.getState().reload();

    expect(mockedFetch).toHaveBeenCalledTimes(1);
    const secondBody = JSON.parse(mockedFetch.mock.calls[0]![1]!.body as string);
    expect(secondBody.skipKnowledgeRetrieval).toBe(true);
    expect(secondBody.knowledgeScope).toEqual(scopeA);
    expect(useChatStore.getState().skipKnowledgeThisTurn).toBe(false);
  });

  it('重新生成触发范围失效确认卡：确认续发沿用原轮 turnId，取消不发新请求', async () => {
    // 构造已带原轮回答的消息（含 user id 固定为 'u-orig-1'），模拟重新生成时服务端返回范围确认请求
    useChatStore.setState({
      messages: [
        { id: 'u-orig-1', role: 'user', content: '继续查' },
        { id: 'a-orig-1', role: 'assistant', content: '旧回答', isStreaming: false },
      ],
      activeConversationId: 'conv-1',
      knowledgeScope: scopeA,
    });

    const confirmationEvent = {
      type: 'scope_confirmation_required',
      confirmationId: 'conf-1',
      kind: 'replace_invalid_scope',
      title: '部分资料已失效',
      message: '所选知识库已删除，是否使用剩余资料继续？',
      decisionToken: 'tok-1',
      options: [
        { id: 'opt-confirm', action: 'confirm', label: '继续', updatesSessionScope: true },
        { id: 'opt-cancel', action: 'cancel', label: '取消' },
      ],
    };

    mockedFetch.mockResolvedValueOnce(
      sseResponse([
        `data: ${JSON.stringify(confirmationEvent)}\n\n`,
        'data: {"type":"stream_end","outcome":"stopped"}\n\n',
      ])
    );

    await useChatStore.getState().reload();

    // 确认卡已写入 store，空占位气泡被移除
    expect(useChatStore.getState().pendingScopeConfirmation?.confirmationId).toBe('conf-1');
    expect(mockedFetch).toHaveBeenCalledTimes(1);

    // 先测试取消：取消不发出新流
    await useChatStore.getState().respondScopeConfirmation('opt-cancel');
    expect(mockedFetch).toHaveBeenCalledTimes(1);

    // 再次触发 reload 使确认卡出现
    mockedFetch.mockResolvedValueOnce(
      sseResponse([
        `data: ${JSON.stringify(confirmationEvent)}\n\n`,
        'data: {"type":"stream_end","outcome":"stopped"}\n\n',
      ])
    );
    await useChatStore.getState().reload();
    expect(useChatStore.getState().pendingScopeConfirmation).not.toBeNull();

    // 点击确认：续发请求必须沿用原轮 turnId = 'u-orig-1'，且带 scopeConfirmation
    mockedFetch.mockResolvedValueOnce(sseResponse(okStreamFrames('续发回答')));
    await useChatStore.getState().respondScopeConfirmation('opt-confirm');

    expect(mockedFetch).toHaveBeenCalledTimes(3);
    const followBody = JSON.parse(mockedFetch.mock.calls[2]![1]!.body as string);
    expect(followBody.turnId).toBe('u-orig-1');
    expect(followBody.scopeConfirmation).toMatchObject({ confirmationId: 'conf-1', kind: 'replace_invalid_scope' });
  });
});

describe('边界补充：无会话范围时重生成与无待确认 turnId 时确认续发', () => {
  beforeEach(() => {
    useChatStore.setState({
      messages: [],
      isLoading: false,
      knowledgeScope: null,
      pendingScopeConfirmation: null,
      confirmationInFlight: false,
    });
    mockedFetch.mockReset();
  });
  it('会话知识范围 knowledgeScope 为 null 时重新生成请求体不携带 knowledgeScope 字段', async () => {
    useChatStore.setState({
      knowledgeScope: null,
      messages: [
        { id: 'u-nk', role: 'user', content: '问' },
        { id: 'a-nk', role: 'assistant', content: '答', isStreaming: false },
      ],
    });
    mockedFetch.mockResolvedValueOnce(sseResponse(okStreamFrames('新答')));
    await useChatStore.getState().reload();
    const body = JSON.parse(mockedFetch.mock.calls[0]![1]!.body as string);
    expect(body.knowledgeScope).toBeUndefined();
  });

  it('非 pendingScopeTurnId 路径（手动设置确认卡后确认）回退使用当前末条 user 消息 ID', async () => {
    // 通过 setState 直接放入确认卡（不经 send/reload 赋值 pendingScopeTurnId）验证回退分支
    useChatStore.setState({
      messages: [{ id: 'u-manual-9', role: 'user', content: '手动问题' }],
      pendingScopeConfirmation: {
        type: 'scope_confirmation_required',
        confirmationId: 'c-manual',
        kind: 'cross_scope_once',
        title: '跨范围确认',
        message: '是否查询其他资料',
        decisionToken: 'dt',
        options: [{ id: 'yes', action: 'confirm', label: '仅本次查询' }],
      },
    });
    mockedFetch.mockResolvedValueOnce(sseResponse(okStreamFrames('手动确认后回答')));
    await useChatStore.getState().respondScopeConfirmation('yes');
    const body = JSON.parse(mockedFetch.mock.calls[0]![1]!.body as string);
    expect(body.turnId).toBe('u-manual-9');
  });
  it('原轮 genericAdviceOnly=true 时重新生成请求体 genericAdviceMode 为 true；为 false 时不携带该字段', async () => {
    const baseMsg = (gen: boolean) => ([
      { id: 'u-ga', role: 'user' as const, content: '问通用建议' },
      {
        id: 'a-ga',
        role: 'assistant' as const,
        content: '答',
        isStreaming: false,
        retrievalResult: {
          scopeMode: 'explicit' as const,
          genericAdviceOnly: gen,
          overallStatus: 'success' as const,
          perKnowledgeBase: [],
          actualKnowledgeBases: [],
          requestedKnowledgeBaseIds: [],
          citations: [],
          durationMs: 10,
        } as never,
      },
    ]);

    useChatStore.setState({ messages: baseMsg(true), knowledgeScope: null });
    mockedFetch.mockResolvedValueOnce(sseResponse(okStreamFrames('新答1')));
    await useChatStore.getState().reload();
    const bodyTrue = JSON.parse(mockedFetch.mock.calls[0]![1]!.body as string);
    expect(bodyTrue.genericAdviceMode).toBe(true);

    useChatStore.setState({ messages: baseMsg(false), knowledgeScope: null, isLoading: false });
    mockedFetch.mockResolvedValueOnce(sseResponse(okStreamFrames('新答2')));
    await useChatStore.getState().reload();
    const bodyFalse = JSON.parse(mockedFetch.mock.calls[1]![1]!.body as string);
    expect('genericAdviceMode' in bodyFalse).toBe(false);
  });

  it('reload 触发范围确认卡时移除本次新生成的空 assistant 占位消息', async () => {
    useChatStore.setState({
      messages: [
        { id: 'u-ph', role: 'user', content: '问' },
        { id: 'a-ph', role: 'assistant', content: '旧回答', isStreaming: false },
      ],
    });
    mockedFetch.mockResolvedValueOnce(
      sseResponse([
        `data: ${JSON.stringify({
          type: 'scope_confirmation_required',
          confirmationId: 'conf-ph',
          kind: 'replace_invalid_scope',
          title: '范围失效',
          message: '原范围不可用',
          decisionToken: 'dt-ph',
          options: [{ id: 'opt-ok', action: 'confirm', label: '继续' }],
        })}\n\n`,
        'data: {"type":"stream_end","outcome":"stopped"}\n\n',
      ])
    );
    await useChatStore.getState().reload();
    const msgs = useChatStore.getState().messages;
    expect(msgs.map((m) => m.id)).toEqual(['u-ph']);
    expect(msgs.some((m) => m.role === 'assistant' && m.isStreaming && !m.content)).toBe(false);
  });
});

describe('F1：pendingScopeTurnId 在清空确认卡/切换会话/重置/发新消息时同步清理', () => {
  beforeEach(() => {
    mockedFetch.mockReset();
    useChatStore.getState().reset();
    useChatStore.setState({
      messages: [{ id: 'u-origin-reset', role: 'user', content: '原提问' }],
      knowledgeScope: null,
      pendingScopeConfirmation: null,
      confirmationInFlight: false,
    });
  });

  const primePendingTurnIdViaReload = async () => {
    useChatStore.setState({
      messages: [
        { id: 'u-origin-turn', role: 'user', content: '原轮问题' },
        { id: 'a-origin-turn', role: 'assistant', content: '旧答', isStreaming: false },
      ],
    });
    mockedFetch.mockResolvedValueOnce(
      sseResponse([
        `data: ${JSON.stringify({
          type: 'scope_confirmation_required',
          confirmationId: 'conf-f1',
          kind: 'replace_invalid_scope',
          title: '范围确认',
          message: '确认',
          decisionToken: 'dt-f1',
          options: [{ id: 'opt-ok', action: 'confirm', label: '继续', updatesSessionScope: true }],
        })}\n\n`,
        'data: {"type":"stream_end","outcome":"stopped"}\n\n',
      ])
    );
    await useChatStore.getState().reload();
    expect(useChatStore.getState().pendingScopeConfirmation?.confirmationId).toBe('conf-f1');
  };

  const confirmManualAfterSwitch = async (label: string) => {
    // 切换到新场景后手动塞入一个 pendingScopeConfirmation（不经 onScopeConfirmationRequired，不覆写 pendingScopeTurnId）
    useChatStore.setState({
      messages: [{ id: `u-new-${label}`, role: 'user', content: '新问题' }],
      pendingScopeConfirmation: {
        type: 'scope_confirmation_required',
        confirmationId: `c-${label}`,
        kind: 'cross_scope_once',
        title: '新确认',
        message: '新确认',
        decisionToken: 'dt-new',
        options: [{ id: 'yes', action: 'confirm', label: '确认' }],
      },
    });
    mockedFetch.mockResolvedValueOnce(sseResponse(okStreamFrames('确认后回答')));
    await useChatStore.getState().respondScopeConfirmation('yes');
    const calls = mockedFetch.mock.calls;
    return JSON.parse(calls[calls.length - 1]![1]!.body as string);
  };

  it('clearScopeConfirmation 清空确认卡后，后续手动确认不再沿用旧 pendingScopeTurnId', async () => {
    await primePendingTurnIdViaReload();
    useChatStore.getState().clearScopeConfirmation();
    const body = await confirmManualAfterSwitch('clear');
    expect(body.turnId).toBe('u-new-clear');
  });

  it('loadConversation 切换会话后，旧 pendingScopeTurnId 不残留', async () => {
    await primePendingTurnIdViaReload();
    useChatStore.getState().loadConversation('conv-next', [{ id: 'u-loaded', role: 'user', content: '加载的会话提问' }], 'deepseek', 'chat');
    const body = await confirmManualAfterSwitch('load');
    expect(body.turnId).toBe('u-new-load');
  });

  it('reset 重置会话后，旧 pendingScopeTurnId 不残留', async () => {
    await primePendingTurnIdViaReload();
    useChatStore.getState().reset();
    const body = await confirmManualAfterSwitch('reset');
    expect(body.turnId).toBe('u-new-reset');
  });

  it('用户在确认卡未点按钮直接发新消息时清空旧 pendingScopeTurnId', async () => {
    await primePendingTurnIdViaReload();
    // 用户直接发新消息
    mockedFetch.mockResolvedValueOnce(sseResponse(okStreamFrames('新提问的回答')));
    await useChatStore.getState().sendMessage('全新的提问');
    const callsBeforeManual = mockedFetch.mock.calls.length;
    useChatStore.setState({
      pendingScopeConfirmation: {
        type: 'scope_confirmation_required',
        confirmationId: 'c-after-send',
        kind: 'cross_scope_once',
        title: '新确认',
        message: '新确认',
        decisionToken: 'dt-after-send',
        options: [{ id: 'yes', action: 'confirm', label: '确认' }],
      },
    });
    mockedFetch.mockResolvedValueOnce(sseResponse(okStreamFrames('手动确认后回答')));
    await useChatStore.getState().respondScopeConfirmation('yes');
    const lastBody = JSON.parse(mockedFetch.mock.calls[callsBeforeManual]![1]!.body as string);
    expect(lastBody.turnId).not.toBe('u-origin-turn');
  });
});
