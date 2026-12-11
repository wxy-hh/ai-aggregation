/**
 * hydration-recovery.test.ts —— 刷新恢复统一入口测试
 *
 * 锁定的外部行为（ADR-0046 / 工单 05）：
 * 1. 初始化一次恢复上次打开的单聊会话运行时；
 * 2. 初始化一次恢复上次打开的对比会话与轮次；
 * 3. 残留流式消息标记为已停止、无内容草稿被过滤；
 * 4. 水合回调只设置加载完成标记，不直接调用运行时。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { authFetch } from '@/lib/api/client';
import { conversationOrchestrator } from './conversation-orchestrator';
import { useConversationsStore } from './conversations-store';
import { useChatStore } from './chat-store';
import { useComparisonStore } from './comparison-store';

// 挂载回放链路（resumeAgentRun → authFetch → SSE 消费）使用真实解析器，
// 仅替换网络取数层，使服务端事件真实抵达共享编排器。
vi.mock('@/lib/api/client', () => ({
  authFetch: vi.fn(),
  fetchWithAuth: vi.fn(),
  authHeaders: vi.fn(),
}));

const mockedAuthFetch = vi.mocked(authFetch);

const ORIGINAL_LOAD_CONVERSATION = useChatStore.getState().loadConversation;

const resetStores = () => {
  useChatStore.setState({ loadConversation: ORIGINAL_LOAD_CONVERSATION });
  useChatStore.getState().reset();
  useComparisonStore.getState().reset();
  useConversationsStore.setState({
    conversations: [],
    currentConversationId: null,
    mode: 'single',
    lastActiveSingleId: null,
    lastActiveCompareId: null,
    isLoaded: false,
  });
};

describe('水合恢复统一入口', () => {
  beforeEach(() => {
    resetStores();
  });

  it('初始化一次恢复上次打开的单聊会话运行时', () => {
    const id = useConversationsStore.getState().createConversation('xunfei', 'lite');
    useConversationsStore.getState().updateMessages(id, [
      { id: 'm1', role: 'user', content: '上次的问题' },
      { id: 'm2', role: 'assistant', content: '上次的回答' },
    ]);
    useConversationsStore.setState({ isLoaded: true });

    conversationOrchestrator.initialize();

    expect(useChatStore.getState().activeConversationId).toBe(id);
    expect(useChatStore.getState().messages.map((m) => m.content)).toEqual([
      '上次的问题',
      '上次的回答',
    ]);
  });

  it('初始化一次恢复上次打开的对比会话与轮次', () => {
    const compareId = useConversationsStore
      .getState()
      .createComparisonConversation(
        [
          {
            provider: 'xunfei',
            model: 'lite',
            providerLabel: '讯飞星火',
            label: '讯飞星火 · Spark Lite',
          },
        ],
        '上次的对比'
      );
    useConversationsStore.getState().updateComparisonTurns(compareId, [
      {
        prompt: '对比问题',
        runs: {},
      } as never,
    ]);
    useConversationsStore.setState({ mode: 'compare', isLoaded: true });

    conversationOrchestrator.initialize();

    expect(useComparisonStore.getState().activeComparisonId).toBe(compareId);
    expect(useComparisonStore.getState().turns).toHaveLength(1);
  });

  it('残留流式消息被标记为已停止，无内容草稿被过滤', () => {
    const id = useConversationsStore.getState().createConversation('xunfei', 'lite');
    useConversationsStore.getState().updateMessages(id, [
      { id: 'm1', role: 'user', content: '问题' },
      { id: 'm2', role: 'assistant', content: '', isStreaming: true },
      { id: 'm3', role: 'assistant', content: '已流出的部分', isStreaming: true },
    ]);
    useConversationsStore.setState({ isLoaded: true });

    conversationOrchestrator.initialize();

    const messages = useChatStore.getState().messages;
    expect(messages.some((m) => m.id === 'm2')).toBe(false);
    const streamed = messages.find((m) => m.id === 'm3');
    expect(streamed?.isStreaming).toBe(false);
    expect(streamed?.stopped).toBe(true);
    expect(streamed?.content).toBe('已流出的部分');
  });

  it('水合回调只设置加载完成标记，不直接调用运行时', () => {
    const source = readFileSync(
      path.resolve(process.cwd(), 'src/stores/conversations-store.ts'),
      'utf8'
    );
    const start = source.indexOf('onRehydrateStorage');
    const end = source.indexOf('\n            },', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const hydrationCallback = source.slice(start, end);

    expect(hydrationCallback).toContain('setState({ isLoaded: true })');
    expect(hydrationCallback).not.toContain('loadConversation');
    expect(hydrationCallback).not.toContain('loadComparison');

    // 动态触发持久化水合回调，确认仅置位 isLoaded 且不直接拉起聊天/对比运行时
    const loadChatSpy = vi.spyOn(useChatStore.getState(), 'loadConversation');
    const loadCompareSpy = vi.spyOn(useComparisonStore.getState(), 'loadComparison');
    try {
      useConversationsStore.setState({ isLoaded: false });
      const finishRehydrate = useConversationsStore.persist
        .getOptions()
        .onRehydrateStorage?.(useConversationsStore.getState());
      finishRehydrate?.(useConversationsStore.getState(), undefined);

      expect(useConversationsStore.getState().isLoaded).toBe(true);
      expect(loadChatSpy).not.toHaveBeenCalled();
      expect(loadCompareSpy).not.toHaveBeenCalled();
    } finally {
      loadChatSpy.mockRestore();
      loadCompareSpy.mockRestore();
    }
  });

  // ===== 计划终态收敛修复（agent-plan-dag-fix-1 / TC01）=====

  it('刷新恢复后残留流式消息的计划收敛为终态：运行中阶段失败、未开始阶段跳过、已完成阶段保持（TC01-1..4）', () => {
    const id = useConversationsStore.getState().createConversation('xunfei', 'lite');
    useConversationsStore.getState().updateMessages(id, [
      { id: 'm1', role: 'user', content: '问题' },
      {
        id: 'm2',
        role: 'assistant',
        content: '已流出的部分',
        isStreaming: true,
        plan: {
          id: 'plan-tc01',
          title: '刷新前进行中的计划',
          steps: [
            { id: 's1', title: '运行中的阶段', status: 'running' },
            { id: 's2', title: '尚未开始的阶段', status: 'pending' },
            { id: 's3', title: '已完成的阶段', status: 'completed' },
          ],
        },
      },
    ]);
    useConversationsStore.setState({ isLoaded: true });

    conversationOrchestrator.initialize();

    const restored = useChatStore.getState().messages.find((m) => m.id === 'm2');
    // TC01-1：运行中阶段收敛为失败（断言具体状态值，不断言「不再是 running」——
    // finalizePlanExecution 对 completed 原样返回，只断言「非 running」会被 completed 假绿满足）
    expect(restored?.plan?.steps[0]?.status).toBe('failed');
    // TC01-2：未开始阶段收敛为跳过
    expect(restored?.plan?.steps[1]?.status).toBe('skipped');
    // TC01-3：已完成阶段保持不变（证明收敛不是无差别改写全部阶段）
    expect(restored?.plan?.steps[2]?.status).toBe('completed');
    // TC01-4：消息本身收尾为已停止
    expect(restored?.isStreaming).toBe(false);
    expect(restored?.stopped).toBe(true);
  });

  it('刷新恢复后持久化副本不残留仍在流式的消息（TC01-5）', () => {
    const id = useConversationsStore.getState().createConversation('xunfei', 'lite');
    useConversationsStore.getState().updateMessages(id, [
      { id: 'm1', role: 'user', content: '问题' },
      {
        id: 'm2',
        role: 'assistant',
        content: '已流出的部分',
        isStreaming: true,
        plan: {
          id: 'plan-tc01-persist',
          title: '刷新前进行中的计划',
          steps: [{ id: 's1', title: '运行中的阶段', status: 'running' }],
        },
      },
    ]);
    useConversationsStore.setState({ isLoaded: true });

    conversationOrchestrator.initialize();

    // 持久化副本（conversations store）不得残留 isStreaming===true
    const persisted = useConversationsStore
      .getState()
      .conversations.find((c) => c.id === id);
    expect(persisted?.messages.some((m) => m.isStreaming === true)).toBe(false);
    // 且副本里的计划同样已收敛
    const persistedPlan = persisted?.messages.find((m) => m.id === 'm2')?.plan;
    expect(persistedPlan?.steps[0]?.status).toBe('failed');
  });

  // ===== 后台运行不被本地收敛误伤（agent-plan-dag-fix-1 / TC04）=====

  it('刷新恢复时带运行标识的残留流式消息保留待挂载标记并交给挂载流程接管（TC04-1..4）', () => {
    const attachSpy = vi
      .spyOn(useChatStore.getState(), 'attachAgentRun')
      .mockResolvedValue(undefined);
    const id = useConversationsStore.getState().createConversation('xunfei', 'lite');
    useConversationsStore.getState().updateMessages(id, [
      { id: 'm1', role: 'user', content: '问题' },
      {
        id: 'm2',
        role: 'assistant',
        content: '已流出的部分',
        isStreaming: true,
        runId: 'run-tc04',
        plan: {
          id: 'plan-tc04',
          title: '刷新前进行中的计划',
          steps: [{ id: 's1', title: '运行中的阶段', status: 'running' }],
        },
      },
    ]);
    useConversationsStore.setState({ isLoaded: true });

    conversationOrchestrator.initialize();

    // TC04-1：带运行标识的消息保留在会话消息中且待挂载标记置位
    const restored = useChatStore.getState().messages.find((m) => m.id === 'm2');
    expect(restored).toBeDefined();
    expect(restored?.runPending).toBe(true);
    // TC04-2：交给挂载流程接管（后台运行不被本地收敛终结）
    expect(attachSpy).toHaveBeenCalledWith('run-tc04', 'm2');
    // TC04-3：刷新恢复后不残留流式标记
    expect(restored?.isStreaming).toBe(false);
    // TC04-4：带运行标识的消息其运行中阶段同样收敛为失败
    // （刷新瞬间取本地收敛值；随后由挂载回放的服务端事件整体替换为真实状态，
    //   故「本地收敛」与「后台运行接管」两者不冲突）
    expect(restored?.plan?.steps[0]?.status).toBe('failed');

    attachSpy.mockRestore();
  });

  // ===== 挂载回放覆盖本地收敛值（agent-plan-dag-fix-1 / V1 修复 · TC06）=====

  it('刷新后仍在后台运行的会话：挂载回放的服务端计划事件整体替换本地收敛值（TC06-1..5）', async () => {
    // 不 mock attachAgentRun：本用例真实走挂载回放链路（resumeAgentRun → SSE → 共享编排器），
    // 以证明「本地收敛值不会误伤后台运行接管」可被证伪——
    // 若挂载时不先清空本地收敛过的计划，服务端的计划事件就无法整体替换它。
    //
    // SSE 分两批放行：第一批只送 run_attached（挂载全量重建发生在此刻），
    // 据此观察本地收敛过的 plan 是否已被清空；第二批再送 plan_created，
    // 观察服务端计划是否整体替换上去。合并成一批则无法在两者之间取样。
    // 释放器经对象持有：直接用 let 变量会被 TypeScript 按「赋值发生在同步块内」收窄为 null，
    // 在闭包外调用时报 TS2339（该收窄对 Promise 构造器里的同步赋值不成立）
    const secondBatchGateHolder: { release: (() => void) | null } = { release: null };
    const secondBatchGate = new Promise<void>((resolve) => {
      secondBatchGateHolder.release = resolve;
    });
    mockedAuthFetch.mockImplementation(async () => {
      const encoder = new TextEncoder();
      const firstBatch = [
        'data: {"type":"run_attached","runId":"run-tc06","resumed":true}\n\n',
      ];
      const secondBatch = [
        'data: {"type":"plan_created","plan":{"id":"plan-server","title":"服务端计划","steps":[{"id":"s1","title":"服务端阶段","status":"completed"}]}}\n\n',
        'data: {"type":"text-delta","text":"已完成"}\n\n',
        'data: {"type":"stream_end","outcome":"success"}\n\n',
      ];
      return new Response(
        new ReadableStream<Uint8Array>({
          async start(controller) {
            for (const chunk of firstBatch) controller.enqueue(encoder.encode(chunk));
            // 等第一批被消费（挂载全量重建已发生）后再放行第二批
            await secondBatchGate;
            for (const chunk of secondBatch) controller.enqueue(encoder.encode(chunk));
            controller.close();
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } }
      );
    });

    const id = useConversationsStore.getState().createConversation('xunfei', 'lite');
    useConversationsStore.getState().updateMessages(id, [
      { id: 'm1', role: 'user', content: '问题' },
      {
        id: 'm2',
        role: 'assistant',
        content: '已流出的部分',
        isStreaming: true,
        runId: 'run-tc06',
        plan: {
          id: 'plan-local',
          title: '刷新前进行中的计划',
          steps: [{ id: 's1', title: '运行中的阶段', status: 'running' }],
        },
      },
    ]);
    useConversationsStore.setState({ isLoaded: true });

    conversationOrchestrator.initialize();

    // 刷新恢复阶段：本地收敛把运行中阶段收敛为失败
    const afterRestore = useChatStore.getState().messages.find((m) => m.id === 'm2');
    expect(afterRestore?.plan?.steps[0]?.status).toBe('failed');

    // 等挂载全量重建发生（run_attached 已消费、plan_created 尚未到达）
    await vi.waitFor(() => {
      expect(mockedAuthFetch).toHaveBeenCalled();
    });
    await vi.waitFor(() => {
      const m = useChatStore.getState().messages.find((x) => x.id === 'm2');
      // TC06-1：挂载全量重建把本地收敛过的计划清空 —— 服务端事实得以整体替换的前提
      expect(m?.plan).toBeUndefined();
    });

    // 放行服务端计划事件
    secondBatchGateHolder.release?.();

    await vi.waitFor(() => {
      const m = useChatStore.getState().messages.find((x) => x.id === 'm2');
      expect(m?.plan?.id).toBe('plan-server');
    });

    const afterReplay = useChatStore.getState().messages.find((m) => m.id === 'm2');
    // TC06-2：计划整体替换为服务端计划（本地收敛值不再残留）
    expect(afterReplay?.plan?.id).toBe('plan-server');
    // TC06-3：服务端阶段的真实状态（completed）覆盖本地收敛值（failed）
    expect(afterReplay?.plan?.steps[0]?.status).toBe('completed');
    // TC06-4：挂载回放确实发生过（真实取到了 SSE 帧）
    expect(mockedAuthFetch).toHaveBeenCalled();
    // TC06-5：本地收敛值未被服务端事实继承——两者是「先后」关系，不是「并存」
    expect(afterReplay?.plan?.steps[0]?.status).not.toBe('failed');

    mockedAuthFetch.mockReset();
  });

  it('初始化不会重复加载同一会话：水合完成后只执行一次恢复', () => {
    const id = useConversationsStore.getState().createConversation('xunfei', 'lite');
    useConversationsStore.setState({ isLoaded: true });
    const loadSpy = vi.spyOn(useChatStore.getState(), 'loadConversation');

    conversationOrchestrator.initializeOnce();

    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(useChatStore.getState().activeConversationId).toBe(id);
  });
});
