/**
 * conversation-orchestrator.history-recovery.test.ts —— 历史回填（一次性迁移）
 *
 * 锁定的外部行为：
 * 1. 首次启动把 history-store 中的 chat 归档补进会话库，id 与会话 id 对齐；
 * 2. 已存在目标 id 的会话不被覆盖；
 * 3. 非 chat 类型历史不进入会话库；
 * 4. 写入回填标记后不再扫描；
 * 5. 会话库读取失败时不写标记（允许下次启动重试）。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatHistoryItem, HistoryItem } from '@/types/history';

const storageMock = vi.hoisted(() => {
  const meta = new Map<string, unknown>();
  const readFail = { value: false };
  const listeners = new Set<() => void>();
  return {
    meta,
    readFail,
    listeners,
    conversationStorage: {
      getItem: vi.fn(async () => null),
      setItem: vi.fn(async () => {}),
      removeItem: vi.fn(async () => {}),
      subscribe: vi.fn((listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }),
      didReadFail: vi.fn(() => readFail.value),
      getMeta: vi.fn(async <T,>(key: string): Promise<T | null> => {
        return (meta.get(key) as T | undefined) ?? null;
      }),
      setMeta: vi.fn(async (key: string, value: unknown) => {
        meta.set(key, value);
      }),
      flushPending: vi.fn(async () => {}),
    },
  };
});

vi.mock('@/lib/storage/conversation-storage', () => ({
  CONVERSATIONS_STORAGE_KEY: 'ai-chat-conversations',
  conversationStorage: storageMock.conversationStorage,
}));

vi.mock('sonner', () => ({
  toast: { error: vi.fn() },
}));

const makeChatItem = (overrides: Partial<ChatHistoryItem> & { id: string }): ChatHistoryItem => ({
  type: 'chat',
  title: '历史对话',
  preview: '你好',
  date: '今天',
  messages: [
    { role: 'user', content: '你好' },
    { role: 'assistant', content: '你好，我是 AI' },
  ],
  provider: 'doubao',
  model: 'doubao-seed-evolving',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  ...overrides,
});

type FreshModules = Awaited<ReturnType<typeof loadFreshModules>>;

async function loadFreshModules() {
  // 工单 04 起本地 store 采用 skipHydration：测试 setup 显式绑定测试归属并触发水合
  const { bindLocalDataOwner, markLocalDataScopeHydrated } = await import(
    '@/lib/storage/local-data-owner'
  );
  bindLocalDataOwner('history-recovery-test-owner');
  markLocalDataScopeHydrated('conversations', 'history-recovery-test-owner');
  markLocalDataScopeHydrated('history', 'history-recovery-test-owner');
  markLocalDataScopeHydrated('relay', 'history-recovery-test-owner');

  const { useConversationsStore } = await import('./conversations-store');
  const { useHistoryStore } = await import('./history-store');
  const orchestrator = await import('./conversation-orchestrator');

  await useConversationsStore.persist.rehydrate();
  await useHistoryStore.persist.rehydrate();

  useConversationsStore.setState({
    conversations: [],
    currentConversationId: null,
    mode: 'single',
    lastActiveSingleId: null,
    lastActiveCompareId: null,
    isLoaded: true,
  });

  return { useConversationsStore, useHistoryStore, ...orchestrator };
}

/** 每个用例使用全新模块实例；IndexedDB 后端由内存 mock 替代，标记跨实例保留 */
async function setup(options: { items?: HistoryItem[]; clearMeta?: boolean } = {}) {
  vi.resetModules();
  if (options.clearMeta !== false) storageMock.meta.clear();
  storageMock.readFail.value = false;

  const modules: FreshModules = await loadFreshModules();
  modules.useHistoryStore.setState({ items: options.items ?? [] });
  return modules;
}

describe('历史回填（一次性迁移）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('首次启动把 chat 归档补进会话库：单聊复用条目 id，比较归档使用 conversationId', async () => {
    const { useConversationsStore, recoverConversationsFromHistory } = await setup({
      items: [
        makeChatItem({ id: 'conv-1', title: '单聊归档' }),
        makeChatItem({ id: 'hist-compare-1', conversationId: 'compare-1', title: '比较归档' }),
      ],
    });

    const recovered = await recoverConversationsFromHistory();

    expect(recovered).toBe(2);
    const conversations = useConversationsStore.getState().conversations;
    expect(conversations.map((conversation) => conversation.id).sort()).toEqual([
      'compare-1',
      'conv-1',
    ]);
    expect(conversations.every((conversation) => conversation.mode === 'single')).toBe(true);
    // 回填不切换当前会话
    expect(useConversationsStore.getState().currentConversationId).toBeNull();
    // 消息按目标会话 id 生成稳定消息 id
    expect(conversations.find((conversation) => conversation.id === 'compare-1')?.messages[0].id)
      .toBe('compare-1-msg-0');
  });

  it('已存在目标 id 的会话不被覆盖', async () => {
    const { useConversationsStore, recoverConversationsFromHistory } = await setup({
      items: [makeChatItem({ id: 'conv-1', title: '历史标题' })],
    });
    useConversationsStore.setState({
      conversations: [
        {
          id: 'conv-1',
          title: '本地标题',
          messages: [],
          provider: 'xunfei',
          model: 'lite',
          createdAt: 1,
          updatedAt: 1,
          mode: 'single',
        },
      ],
    });

    const recovered = await recoverConversationsFromHistory();

    expect(recovered).toBe(0);
    const conversations = useConversationsStore.getState().conversations;
    expect(conversations).toHaveLength(1);
    expect(conversations[0].title).toBe('本地标题');
  });

  it('非 chat 类型历史不进入会话库', async () => {
    const { useConversationsStore, recoverConversationsFromHistory } = await setup({
      items: [
        {
          id: 'voice-1',
          type: 'voice',
          title: '语音',
          preview: '',
          date: '今天',
          duration: '00:10',
          model: 'whisper',
          fileName: 'a.mp3',
          fileSize: 1,
          transcription: '你好',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });

    const recovered = await recoverConversationsFromHistory();

    expect(recovered).toBe(0);
    expect(useConversationsStore.getState().conversations).toEqual([]);
  });

  it('写入回填标记后，下次启动不再扫描', async () => {
    const first = await setup({ items: [makeChatItem({ id: 'conv-1' })] });
    await first.recoverConversationsFromHistory();
    expect(storageMock.conversationStorage.setMeta).toHaveBeenCalledTimes(1);

    // 模拟下一次启动：新模块实例 + 新的历史条目，标记仍在
    vi.resetModules();
    const second = await loadFreshModules();
    second.useHistoryStore.setState({ items: [makeChatItem({ id: 'conv-2' })] });

    const recovered = await second.recoverConversationsFromHistory();

    expect(recovered).toBe(0);
    expect(second.useConversationsStore.getState().conversations).toEqual([]);
  });

  it('会话库读取失败时内存导入保留，但不写回填标记', async () => {
    const { useConversationsStore, recoverConversationsFromHistory } = await setup({
      items: [makeChatItem({ id: 'conv-1' })],
    });
    storageMock.readFail.value = true;

    const recovered = await recoverConversationsFromHistory();

    expect(recovered).toBe(1);
    expect(useConversationsStore.getState().conversations).toHaveLength(1);
    expect(storageMock.conversationStorage.setMeta).not.toHaveBeenCalled();
  });

  it('历史库恰好在检查与订阅之间完成水合时，复查立即放行', async () => {
    const { useConversationsStore, useHistoryStore, recoverConversationsFromHistory } =
      await setup({ items: [makeChatItem({ id: 'conv-1' })] });
    const hasHydrated = vi
      .spyOn(useHistoryStore.persist, 'hasHydrated')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);

    const recovered = await recoverConversationsFromHistory();

    expect(recovered).toBe(1);
    expect(useConversationsStore.getState().conversations).toHaveLength(1);
    hasHydrated.mockRestore();
  });

  it('等待期间历史库完成水合时继续回填', async () => {
    const { useConversationsStore, useHistoryStore, recoverConversationsFromHistory } =
      await setup({ items: [makeChatItem({ id: 'conv-1' })] });
    const persist = useHistoryStore.persist;
    const hasHydrated = vi.spyOn(persist, 'hasHydrated').mockReturnValue(false);
    const onFinish = vi.spyOn(persist, 'onFinishHydration');

    const promise = recoverConversationsFromHistory();
    await vi.waitFor(() => expect(onFinish).toHaveBeenCalled());

    // 模拟水合完成：触发注册的完成回调
    (onFinish.mock.calls[0][0] as () => void)();

    expect(await promise).toBe(1);
    expect(useConversationsStore.getState().conversations).toHaveLength(1);
    hasHydrated.mockRestore();
    onFinish.mockRestore();
  });

  it('历史库水合超时则本轮跳过且不写标记', async () => {
    const { useConversationsStore, useHistoryStore, recoverConversationsFromHistory } =
      await setup({ items: [makeChatItem({ id: 'conv-1' })] });
    const hasHydrated = vi.spyOn(useHistoryStore.persist, 'hasHydrated').mockReturnValue(false);

    vi.useFakeTimers();
    try {
      const promise = recoverConversationsFromHistory();
      await vi.advanceTimersByTimeAsync(5000);

      expect(await promise).toBe(0);
      expect(useConversationsStore.getState().conversations).toEqual([]);
      expect(storageMock.conversationStorage.setMeta).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      hasHydrated.mockRestore();
    }
  });
});
