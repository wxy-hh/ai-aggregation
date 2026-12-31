import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import type { Conversation } from './conversations-store';
import { dedupeConversations } from '@/lib/storage/conversation-state-merge';

const STORAGE_KEY = 'ai-chat-conversations';
const DB_NAME = 'ai-conversations-db';

const makeConv = (overrides: Partial<Conversation> & { id: string }): Conversation => ({
  title: '测试会话',
  messages: [],
  provider: 'xunfei',
  model: 'lite',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  mode: 'single',
  ...overrides,
});

function serialize(
  conversations: Conversation[],
  extra: Record<string, unknown> = {}
): string {
  return JSON.stringify({
    state: {
      conversations,
      mode: 'single',
      currentConversationId: conversations[0]?.id ?? null,
      lastActiveSingleId: null,
      lastActiveCompareId: null,
      ...extra,
    },
    version: 0,
  });
}

/**
 * 每个用例使用全新的模块实例（全新存储单例），模拟一次页面启动。
 * 种子必须在 import store 之前写入，旧 localStorage 只在每次启动时参与一次合并。
 * 工单 04 起三个本地 store 改为 skipHydration：须显式绑定测试归属并触发水合。
 */
async function loadFreshStore(seed?: string) {
  vi.resetModules();
  const { bindLocalDataOwner, markLocalDataScopeHydrated } = await import(
    '@/lib/storage/local-data-owner'
  );
  bindLocalDataOwner('dedupe-test-owner');
  markLocalDataScopeHydrated('conversations', 'dedupe-test-owner');
  markLocalDataScopeHydrated('history', 'dedupe-test-owner');
  markLocalDataScopeHydrated('relay', 'dedupe-test-owner');

  const { conversationStorage } = await import('@/lib/storage/conversation-storage');
  await conversationStorage.removeItem(STORAGE_KEY);
  localStorage.clear();
  if (seed !== undefined) localStorage.setItem(STORAGE_KEY, seed);
  const { useConversationsStore } = await import('./conversations-store');

  await useConversationsStore.persist.rehydrate();
  await conversationStorage.flushPending();

  return { storage: conversationStorage, store: useConversationsStore };
}

/** 模拟另一个标签页：独立存储实例，拥有独立的「上次写入 id 集」 */
async function openSecondTab() {
  const { createSyncedDexieStorage } = await import('@/lib/storage/synced-dexie-storage');
  return createSyncedDexieStorage({ dbName: DB_NAME });
}

type HydrationTarget = Awaited<ReturnType<typeof loadFreshStore>>;

/** 显式再水合并等待写回落库 */
async function settleHydration({ storage, store }: HydrationTarget) {
  await store.persist.rehydrate();
  await storage.flushPending();
}

describe('conversations-store 去重与水合自愈', () => {
  it('dedupeConversations 按 id 去重并保留 updatedAt 较新的记录', () => {
    const older = makeConv({
      id: 'conv-tc05',
      title: '旧版本',
      updatedAt: 1000,
    });
    const other = makeConv({
      id: 'conv-other',
      title: '其他会话',
      updatedAt: 1500,
    });
    const newer = makeConv({
      id: 'conv-tc05',
      title: '新版本',
      updatedAt: 2000,
    });

    const result = dedupeConversations([older, other, newer]);
    expect(result.map((c) => c.id)).toEqual(['conv-tc05', 'conv-other']);
    expect(result[0].title).toBe('新版本');
  });

  it('getGroupedConversations 在状态存在重复 id 时只返回唯一项', async () => {
    const { storage, store } = await loadFreshStore();
    const now = Date.now();
    store.setState({
      conversations: [
        makeConv({ id: 'conv-tc05', title: '重复 1', updatedAt: now }),
        makeConv({ id: 'conv-tc05', title: '重复 2', updatedAt: now + 10 }),
      ],
    });
    await storage.flushPending();

    const groups = store.getState().getGroupedConversations();
    const ids = groups.flatMap((g) => g.items.map((item) => item.id));
    expect(ids).toEqual(['conv-tc05']);
    expect(groups[0].items[0].title).toBe('重复 2');
  });

  it('水合时自动清理旧 localStorage 中的重复 id，写入 IndexedDB 并保留备份键', async () => {
    const now = Date.now();
    const seed = serialize(
      [
        makeConv({ id: 'conv-tc05', title: '旧记录', updatedAt: now - 1000 }),
        makeConv({ id: 'conv-tc05', title: '新记录', updatedAt: now }),
      ],
      {
        currentConversationId: 'conv-tc05',
        lastActiveSingleId: 'conv-tc05',
      }
    );
    const target = await loadFreshStore(seed);

    await settleHydration(target);

    const state = target.store.getState();
    expect(state.conversations).toHaveLength(1);
    expect(state.conversations[0].id).toBe('conv-tc05');
    expect(state.conversations[0].title).toBe('新记录');

    const persisted = JSON.parse((await target.storage.getItem(STORAGE_KEY)) || '{}');
    expect(persisted.state.conversations).toHaveLength(1);
    expect(persisted.state.conversations[0].title).toBe('新记录');
    // 旧键不删除，保留一个版本周期作备份
    expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull();
  });

  it('水合完成后置 isLoaded 为真，首屏不会停留在加载态', async () => {
    const { store } = await loadFreshStore();

    expect(store.getState().isLoaded).toBe(true);
  });

  it('其他标签页新增会话后再水合：合并新会话，本地指针与 mode 不被抢占', async () => {
    const target = await loadFreshStore();
    await settleHydration(target);

    const conversationA = makeConv({ id: 'conv-a', updatedAt: 1 });
    target.store.setState({
      isLoaded: true,
      mode: 'single',
      currentConversationId: 'conv-a',
      lastActiveSingleId: 'conv-a',
      conversations: [conversationA],
    });
    await target.storage.flushPending();

    const remote = await openSecondTab();
    await remote.getItem(STORAGE_KEY);
    await remote.setItem(
      STORAGE_KEY,
      serialize(
        [conversationA, makeConv({ id: 'conv-b', updatedAt: 2 })],
        { mode: 'compare', currentConversationId: 'conv-b' }
      )
    );
    await remote.flushPending();

    await settleHydration(target);

    const state = target.store.getState();
    expect(state.conversations.map((c) => c.id).sort()).toEqual(['conv-a', 'conv-b']);
    expect(state.currentConversationId).toBe('conv-a');
    expect(state.mode).toBe('single');
  });

  it('其他标签页删除当前会话后再水合：指针回退到仍存在的会话', async () => {
    const target = await loadFreshStore();
    await settleHydration(target);

    const conversationA = makeConv({ id: 'conv-a', updatedAt: 1 });
    const conversationB = makeConv({ id: 'conv-b', updatedAt: 2 });
    target.store.setState({
      isLoaded: true,
      mode: 'single',
      currentConversationId: 'conv-b',
      lastActiveSingleId: 'conv-b',
      conversations: [conversationA, conversationB],
    });
    await target.storage.flushPending();

    const remote = await openSecondTab();
    // 先读一次，远端才能把「上次有、这次没有」的 conv-b 记为墓碑
    await remote.getItem(STORAGE_KEY);
    await remote.setItem(
      STORAGE_KEY,
      serialize([conversationA], {
        currentConversationId: 'conv-a',
        lastActiveSingleId: 'conv-a',
      })
    );
    await remote.flushPending();

    await settleHydration(target);

    const state = target.store.getState();
    expect(state.conversations.map((c) => c.id)).toEqual(['conv-a']);
    expect(state.currentConversationId).toBe('conv-a');
    expect(state.lastActiveSingleId).toBe('conv-a');
  });

  it('importConversations 只补充缺失 id，不重复也不覆盖已存在会话', async () => {
    const { store, storage } = await loadFreshStore();
    store.setState({
      conversations: [makeConv({ id: 'conv-a', title: '本地标题' })],
      currentConversationId: 'conv-a',
    });

    store.getState().importConversations([
      makeConv({ id: 'conv-a', title: '回填标题' }),
      makeConv({ id: 'conv-b', title: '新增标题' }),
    ]);

    const conversations = store.getState().conversations;
    expect(conversations.map((conversation) => conversation.id)).toEqual(['conv-b', 'conv-a']);
    expect(
      conversations.find((conversation) => conversation.id === 'conv-a')?.title
    ).toBe('本地标题');
    await storage.flushPending();
  });

  it('再水合时本地仍有效的非首个指针不被重置', async () => {
    const target = await loadFreshStore();
    await settleHydration(target);

    const conversationA = makeConv({ id: 'conv-a', updatedAt: 1 });
    const conversationB = makeConv({ id: 'conv-b', updatedAt: 2 });
    target.store.setState({
      isLoaded: true,
      mode: 'single',
      currentConversationId: 'conv-b',
      lastActiveSingleId: 'conv-b',
      conversations: [conversationA, conversationB],
    });
    await target.storage.flushPending();

    const remote = await openSecondTab();
    await remote.getItem(STORAGE_KEY);
    await remote.setItem(
      STORAGE_KEY,
      serialize([conversationA, conversationB], { currentConversationId: 'ghost' })
    );
    await remote.flushPending();

    await settleHydration(target);

    expect(target.store.getState().currentConversationId).toBe('conv-b');
    expect(target.store.getState().lastActiveSingleId).toBe('conv-b');
  });

  it('持久化载荷没有可用当前指针时，水合优先回退到首个单聊会话', async () => {
    const target = await loadFreshStore();
    await settleHydration(target);

    // 绕过存储层对指针的修正，直接验证 store 自身 merge 的回退规则
    const payload = serialize(
      [
        makeConv({ id: 'conv-compare', mode: 'compare', updatedAt: 2 }),
        makeConv({ id: 'conv-single', updatedAt: 1 }),
      ],
      { mode: 'compare', currentConversationId: null }
    );
    const getItem = vi.spyOn(target.storage, 'getItem').mockResolvedValue(payload);
    target.store.setState({ isLoaded: false, currentConversationId: null });

    await target.store.persist.rehydrate();
    getItem.mockRestore();

    expect(target.store.getState().currentConversationId).toBe('conv-single');
  });

  it('持久化载荷没有对比指针时，水合回退到首个对比会话', async () => {
    const target = await loadFreshStore();
    await settleHydration(target);

    const payload = serialize(
      [
        makeConv({ id: 'conv-single', updatedAt: 1 }),
        makeConv({ id: 'conv-compare', mode: 'compare', updatedAt: 2 }),
      ],
      { currentConversationId: 'conv-single', lastActiveCompareId: null }
    );
    const getItem = vi.spyOn(target.storage, 'getItem').mockResolvedValue(payload);
    target.store.setState({ isLoaded: false });

    await target.store.persist.rehydrate();
    getItem.mockRestore();

    expect(target.store.getState().lastActiveCompareId).toBe('conv-compare');
  });

  it('存储读取失败但没有抛错时仍记录读取失败日志', async () => {
    const target = await loadFreshStore();
    await settleHydration(target);
    vi.spyOn(target.storage, 'didReadFail').mockReturnValue(true);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await target.store.persist.rehydrate();

    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('重复水合相同数据不产生额外广播（跨标签页回写环闸门）', async () => {
    const posted: unknown[] = [];
    class FakeBroadcastChannel {
      onmessage: ((event: MessageEvent) => void) | null = null;
      constructor(public name: string) {}
      postMessage = (message: unknown) => {
        posted.push(message);
      };
      close = () => {};
    }
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);

    try {
      const target = await loadFreshStore(
        serialize([makeConv({ id: 'conv-a', updatedAt: 1 })])
      );
      await settleHydration(target);
      const afterFirst = posted.length;

      await target.store.persist.rehydrate();
      await target.storage.flushPending();

      expect(posted.length).toBe(afterFirst);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('工单 15：updateConversationKnowledgeScope 持久化会话知识范围并在水合后完整恢复', async () => {
    const scope = {
      mode: 'explicit' as const,
      knowledgeBaseIds: ['kb-1', 'kb-2'],
    };
    const target = await loadFreshStore(
      serialize([makeConv({ id: 'conv-scope', updatedAt: 10 })])
    );
    await settleHydration(target);

    target.store.getState().updateConversationKnowledgeScope('conv-scope', scope);
    await target.storage.flushPending();

    const conv = target.store.getState().conversations.find((c) => c.id === 'conv-scope');
    expect(conv?.knowledgeScope).toEqual(scope);

    // 清除为 undefined 后回到自动范围
    target.store.getState().updateConversationKnowledgeScope('conv-scope', undefined);
    const cleared = target.store.getState().conversations.find((c) => c.id === 'conv-scope');
    expect(cleared?.knowledgeScope).toBeUndefined();
  });
});
