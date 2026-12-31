import 'fake-indexeddb/auto';

/**
 * partitioned-local-data.test.ts —— 会话、历史、接力按账号分区隔离（工单 05）
 *
 * 锁定外部行为（ADR-0109）：
 * 1. 升级后首个成功认证的账号认领原有三个库与旧 localStorage 数据，沿用基础库名/键名；
 * 2. 换账号（新页面模块生命周期）后看不到前一账号内容，新写入只落自己分区的库；
 * 3. 换回原账号后原有数据仍在，且不被其他账号写入污染；
 * 4. 主题等设备偏好（settings-store）保持设备级共享，不随账号分区。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn() } }));

function openRawDb(dbName: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv')) {
        db.createObjectStore('kv', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getRawKv(dbName: string, id: string): Promise<string | null> {
  const db = await openRawDb(dbName);
  const result = await new Promise<string | null>((resolve, reject) => {
    const tx = db.transaction('kv', 'readonly');
    const req = tx.objectStore('kv').get(id);
    req.onsuccess = () => resolve((req.result as { value?: string } | undefined)?.value ?? null);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return result;
}

const seedHistoryPayload = (id: string, title: string) =>
  JSON.stringify({
    state: {
      items: [
        {
          id,
          type: 'video',
          title,
          preview: title,
          date: '2026-01-01',
          model: 'cogvideox',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    },
    version: 0,
  });

const seedRelayPayload = (draft: string) =>
  JSON.stringify({
    state: {
      bundles: {},
      activeByTarget: { chat: null, image: null, voice: null, video: null },
      draftByTarget: { chat: draft, image: '', voice: '', video: '' },
    },
    version: 0,
  });

const seedConversationsPayload = (id: string, title: string) =>
  JSON.stringify({
    state: {
      conversations: [
        {
          id,
          title,
          messages: [{ id: `${id}-m1`, role: 'user', content: `${title}的问题` }],
          provider: 'xunfei',
          model: 'lite',
          createdAt: 1700000000000,
          updatedAt: 1700000000000,
          mode: 'single',
        },
      ],
      mode: 'single',
      currentConversationId: id,
      lastActiveSingleId: id,
      lastActiveCompareId: null,
    },
    version: 0,
  });

/** 模拟新页面：重置模块缓存并重新加载 store、归属与水合模块 */
async function loadFreshPage() {
  vi.resetModules();
  const owner = await import('./local-data-owner');
  const { hydrateScopedStoresForUser } = await import('./hydrate-scoped-stores');
  const { conversationStorage } = await import('./conversation-storage');
  const { useConversationsStore } = await import('@/stores/conversations-store');
  const { useHistoryStore } = await import('@/stores/history-store');
  const { useRelayStore } = await import('@/stores/relay-store');
  return {
    ...owner,
    hydrateScopedStoresForUser,
    conversationStorage,
    useConversationsStore,
    useHistoryStore,
    useRelayStore,
  };
}

const flushMicrotasks = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe('会话、历史、接力按账号分区隔离（工单 05）', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('场景 1：首个账号认领存量库与 legacy 数据；换 B 后隔离读写；换回 A 原数据仍在', async () => {
    // 预置升级前的存量 IndexedDB（基础库名）与旧 localStorage 备份
    await putSeed('ai-conversations-db', 'ai-chat-conversations', seedConversationsPayload('conv-a-db', 'A库内会话'));
    await putSeed('ai-history-db', 'ai-history-store', seedHistoryPayload('hist-a-db', 'A库内历史'));
    await putSeed('ai-relay-db', 'ai-relay-store', seedRelayPayload('A库内草稿'));
    const legacyConv = JSON.parse(seedConversationsPayload('conv-a-legacy', 'A旧localStorage会话'));
    localStorage.setItem(
      'ai-chat-conversations',
      JSON.stringify({ state: { conversations: legacyConv.state.conversations }, version: 0 })
    );

    // —— 账号 A 首次登录（新页面） ——
    const pageA = await loadFreshPage();
    expect(await pageA.hydrateScopedStoresForUser('user-a')).toBe(true);
    expect(localStorage.getItem('ai-local-data-owner-v1')).toBe('user-a');

    const convIdsA = pageA.useConversationsStore.getState().conversations.map((c) => c.id).sort();
    expect(convIdsA).toEqual(['conv-a-db', 'conv-a-legacy']);
    expect(pageA.useHistoryStore.getState().items.map((i) => i.id)).toEqual(['hist-a-db']);
    expect(pageA.useRelayStore.getState().draftByTarget.chat).toBe('A库内草稿');

    pageA.useConversationsStore.getState().createConversation('xunfei', 'lite');
    pageA.useHistoryStore.getState().addItem({
      id: 'hist-a-new',
      type: 'video',
      title: 'A登录后新建历史',
      preview: '',
      date: '刚刚',
      model: 'cogvideox',
    } as never);
    pageA.useRelayStore.getState().setDraftForTarget('chat', 'A登录后草稿');
    await pageA.conversationStorage.flushPending();
    await flushMicrotasks();

    const aConvRaw = await getRawKv('ai-conversations-db', 'ai-chat-conversations');
    const aHistRaw = await getRawKv('ai-history-db', 'ai-history-store');
    expect(aConvRaw).toContain('conv-a-db');
    expect(aHistRaw).toContain('hist-a-new');

    // —— 账号 B 登录（模拟整页重载后的新页面实例） ——
    const pageB = await loadFreshPage();
    expect(await pageB.hydrateScopedStoresForUser('user-b')).toBe(true);

    // B 看不到 A 的任何会话、历史、接力
    expect(pageB.useConversationsStore.getState().conversations).toEqual([]);
    expect(pageB.useHistoryStore.getState().items).toEqual([]);
    expect(pageB.useRelayStore.getState().draftByTarget.chat).toBe('');

    // B 新建三类数据
    const bConvId = pageB.useConversationsStore.getState().createConversation('doubao', 'seed');
    pageB.useConversationsStore.getState().updateMessages(bConvId, [
      { id: 'b-m1', role: 'user', content: 'B的提问' },
    ]);
    pageB.useHistoryStore.getState().addItem({
      id: 'hist-b-1',
      type: 'video',
      title: 'B的历史',
      preview: '',
      date: '刚刚',
      model: 'cogvideox',
    } as never);
    pageB.useRelayStore.getState().setDraftForTarget('chat', 'B的草稿');
    await pageB.conversationStorage.flushPending();
    await flushMicrotasks();

    const bDbName = pageB.resolvePartitionName('ai-conversations-db', 'user-b');
    const bHistDbName = pageB.resolvePartitionName('ai-history-db', 'user-b');
    const bRelayDbName = pageB.resolvePartitionName('ai-relay-db', 'user-b');
    expect(bDbName).not.toBe('ai-conversations-db');

    const bConvRaw = await getRawKv(bDbName, 'ai-chat-conversations');
    const bHistRaw = await getRawKv(bHistDbName, 'ai-history-store');
    const bRelayRaw = await getRawKv(bRelayDbName, 'ai-relay-store');
    expect(bConvRaw).toContain(bConvId);
    expect(bConvRaw).not.toContain('conv-a-db');
    expect(bHistRaw).toContain('hist-b-1');
    expect(bRelayRaw).toContain('B的草稿');

    // A 的基础库未被 B 覆盖
    expect(await getRawKv('ai-conversations-db', 'ai-chat-conversations')).toBe(aConvRaw);
    expect(await getRawKv('ai-history-db', 'ai-history-store')).toBe(aHistRaw);

    // —— 换回账号 A（再次新页面） ——
    const pageA2 = await loadFreshPage();
    expect(await pageA2.hydrateScopedStoresForUser('user-a')).toBe(true);
    const a2Ids = pageA2.useConversationsStore.getState().conversations.map((c) => c.id);
    expect(a2Ids).toContain('conv-a-db');
    expect(a2Ids).not.toContain(bConvId);
    expect(pageA2.useHistoryStore.getState().items.map((i) => i.id)).toContain('hist-a-new');
    expect(pageA2.useHistoryStore.getState().items.map((i) => i.id)).not.toContain('hist-b-1');
    expect(pageA2.useRelayStore.getState().draftByTarget.chat).toBe('A登录后草稿');
  });
});

async function putSeed(dbName: string, id: string, value: string): Promise<void> {
  const db = await openRawDb(dbName);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put({ id, value });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

describe('历史回填与元数据、localStorage 旧键、广播频道隔离（工单 05）', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('场景 2a：A 有未回填的 chat 历史时，B 回填结果为空，不污染 A 或 B 的会话库，也不写 A 的回填标记', async () => {
    const aChatHistory = JSON.stringify({
      state: {
        items: [
          {
            id: 'chat-hist-a-only',
            type: 'chat',
            title: 'A 的单聊归档',
            preview: 'A 的问题',
            date: '今天',
            messages: [{ role: 'user', content: 'A 的问题' }],
            provider: 'xunfei',
            model: 'lite',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-02T00:00:00.000Z',
          },
        ],
      },
      version: 0,
    });
    await putSeed('ai-history-db', 'ai-history-store', aChatHistory);

    // A 登录水合（不执行回填）
    const pageA = await loadFreshPage();
    expect(await pageA.hydrateScopedStoresForUser('u2a-a')).toBe(true);
    expect(pageA.useHistoryStore.getState().items.map((i) => i.id)).toContain('chat-hist-a-only');

    // B 在新页面登录：B 的 history 分区为空
    const pageB = await loadFreshPage();
    expect(await pageB.hydrateScopedStoresForUser('u2a-b')).toBe(true);
    expect(pageB.useHistoryStore.getState().items).toEqual([]);

    const { recoverConversationsFromHistory } = await import(
      '@/stores/conversation-orchestrator'
    );
    const recovered = await recoverConversationsFromHistory();
    await pageB.conversationStorage.flushPending();

    expect(recovered).toBe(0);
    expect(pageB.useConversationsStore.getState().conversations).toEqual([]);
    const bDb = pageB.resolvePartitionName('ai-conversations-db', 'u2a-b');
    const bRaw = await getRawKv(bDb, 'ai-chat-conversations');
    expect(bRaw ?? '').not.toContain('chat-hist-a-only');

    // A 的会话库未被写入 chat-hist-a-only，A 的回填标记也未被 B 写成已完成
    const aRaw = await getRawKv('ai-conversations-db', 'ai-chat-conversations');
    expect(aRaw ?? '').not.toContain('chat-hist-a-only');
    expect(
      await pageA.conversationStorage.getMeta('history-recovery-v1')
    ).toBeNull();
    expect(await pageB.conversationStorage.getMeta('history-recovery-v1')).toMatchObject({
      recovered: 0,
    });
  });

  it('场景 2b：A 的 history-recovery-v1 标记不影响 B；B 只回填 B 自己 history 里的归档', async () => {
    // A 已完成过回填（meta 落在 A 会话库）
    const pageA = await loadFreshPage();
    expect(await pageA.hydrateScopedStoresForUser('u2b-a')).toBe(true);
    await pageA.conversationStorage.setMeta('history-recovery-v1', { doneAt: 123, recovered: 5 });

    // B 在自己的 history 分区预置一条 chat 归档
    const bDbName = pageBResolveDb('ai-history-db', 'u2b-b');
    await putSeed(
      bDbName,
      'ai-history-store',
      seedChatHistoryPayload('chat-hist-b-own', 'B 自己的归档')
    );

    const pageB = await loadFreshPage();
    expect(await pageB.hydrateScopedStoresForUser('u2b-b')).toBe(true);
    // B 的 meta 不受 A 标记影响
    expect(await pageB.conversationStorage.getMeta('history-recovery-v1')).toBeNull();

    const { recoverConversationsFromHistory } = await import(
      '@/stores/conversation-orchestrator'
    );
    const recovered = await recoverConversationsFromHistory();
    await pageB.conversationStorage.flushPending();

    expect(recovered).toBe(1);
    expect(pageB.useConversationsStore.getState().conversations.map((c) => c.id)).toEqual([
      'chat-hist-b-own',
    ]);
    // A 的会话库没有被 B 的回填写入
    const aRaw = await getRawKv('ai-conversations-db', 'ai-chat-conversations');
    expect(aRaw ?? '').not.toContain('chat-hist-b-own');
  });

  it('场景 3：非认领账号 B 读写后，localStorage 的 ai-chat-conversations 与 ai-history-store 不被删除也不被读入；设备偏好保持共享', async () => {
    // 先让 A 认领（localStorage 旧键在 A 认领前可能已被 A 合并，此处模拟 A 分区已有数据后遗留的 localStorage 旧键）
    const pageA0 = await loadFreshPage();
    expect(await pageA0.hydrateScopedStoresForUser('u3-a')).toBe(true);
    pageA0.unbindLocalDataOwner();

    const legacyConvRaw = seedConversationsPayload('conv-in-legacy', 'localStorage遗留会话');
    const legacyHistRaw = seedHistoryPayload('hist-in-legacy', 'localStorage遗留历史');
    localStorage.setItem('ai-chat-conversations', legacyConvRaw);
    localStorage.setItem('ai-history-store', legacyHistRaw);

    // 设备偏好（settings-store）不随账号分区
    localStorage.setItem('ai-app-settings', JSON.stringify({ state: { theme: 'dark' }, version: 0 }));

    const pageB = await loadFreshPage();
    expect(await pageB.hydrateScopedStoresForUser('u3-b')).toBe(true);

    // 未读入旧键内容
    expect(pageB.useConversationsStore.getState().conversations).toEqual([]);
    expect(pageB.useHistoryStore.getState().items).toEqual([]);
    // B 写入自己的内容，触发所有存储 setItem 路径
    pageB.useConversationsStore.getState().createConversation('xunfei', 'lite');
    pageB.useHistoryStore.getState().addItem({
      id: 'hist-b-new-only',
      type: 'video',
      title: 'B 的新历史',
      preview: '',
      date: '刚刚',
      model: 'cogvideox',
    } as never);
    await pageB.conversationStorage.flushPending();
    await flushMicrotasks();

    // 旧 localStorage 键原封不动（未被 removeItem，也未被覆写）
    expect(localStorage.getItem('ai-chat-conversations')).toBe(legacyConvRaw);
    expect(localStorage.getItem('ai-history-store')).toBe(legacyHistRaw);
    // B 的写入没有落进基础库
    expect((await getRawKv('ai-history-db', 'ai-history-store')) ?? '').not.toContain('hist-b-new-only');

    // 设备偏好键未被分区改名，换账号后依然能读到同一份设置
    const { useSettingsStore } = await import('@/stores/settings-store');
    useSettingsStore.setState({ theme: 'light' } as never);
    const rawSettings = localStorage.getItem('ai-app-settings');
    expect(rawSettings).toContain('light');
  });

  it('场景 4：会话广播按分区隔离——A 分区实例写入不触发 B 分区实例的监听，同分区另一实例写入才触发', async () => {
    const channels = new Map<string, Set<FakeChannel>>();
    class FakeChannel {
      onmessage: ((event: MessageEvent) => void) | null = null;
      private listeners = new Set<(event: MessageEvent) => void>();
      addEventListener(_type: string, cb: (event: MessageEvent) => void) {
        this.listeners.add(cb);
      }
      removeEventListener(_type: string, cb: (event: MessageEvent) => void) {
        this.listeners.delete(cb);
      }
      constructor(public name: string) {
        let set = channels.get(name);
        if (!set) {
          set = new Set();
          channels.set(name, set);
        }
        set.add(this);
      }
      postMessage(data: unknown) {
        for (const peer of channels.get(this.name) ?? []) {
          if (peer !== this) {
            const ev = { data } as MessageEvent;
            peer.onmessage?.(ev);
            peer.listeners.forEach((cb) => cb(ev));
          }
        }
      }
      close() {
        channels.get(this.name)?.delete(this);
      }
    }
    vi.stubGlobal('BroadcastChannel', FakeChannel);

    // A 先绑定认领
    const pageA = await loadFreshPage();
    expect(await pageA.hydrateScopedStoresForUser('u4-a')).toBe(true);
    pageA.unbindLocalDataOwner();

    const { createSyncedDexieStorage } = await import('./synced-dexie-storage');
    const bDb = pageA.resolvePartitionName('ai-conversations-db', 'u4-b');
    const aChannel = pageA.resolvePartitionChannel('ai-conversations-sync', 'u4-a');
    const bChannel = pageA.resolvePartitionChannel('ai-conversations-sync', 'u4-b');
    expect(aChannel).not.toBe(bChannel);

    const aWriter = createSyncedDexieStorage({
      dbName: 'ai-conversations-db',
      channelName: aChannel,
    });
    const bWriter = createSyncedDexieStorage({
      dbName: bDb,
      channelName: bChannel,
    });
    // B 的同分区远端标签页实例：写入 B 库时应通知 bListener
    const bRemotePeer = createSyncedDexieStorage({
      dbName: bDb,
      channelName: bChannel,
    });

    const bListener = vi.fn();
    const aListener = vi.fn();
    bWriter.subscribe(bListener);
    aWriter.subscribe(aListener);

    // 向 A 库写入并广播
    await aWriter.getItem('ai-chat-conversations');
    await aWriter.setItem('ai-chat-conversations', seedConversationsPayload('conv-a-bc', 'A 广播'));
    await aWriter.flushPending();
    await flushMicrotasks();

    expect(aListener).not.toHaveBeenCalled(); // 自己的 writerId 忽略
    expect(bListener).not.toHaveBeenCalled(); // B 分区收不到 A 的广播

    // 同分区另一标签页写 B 库 → B 监听器收到通知，A 监听器不受影响
    await bRemotePeer.getItem('ai-chat-conversations');
    await bRemotePeer.setItem('ai-chat-conversations', seedConversationsPayload('conv-b-bc', 'B 广播'));
    await bRemotePeer.flushPending();
    await flushMicrotasks();

    expect(bListener).toHaveBeenCalledWith('ai-chat-conversations');
    expect(aListener).not.toHaveBeenCalled();
  });
});

type FakeChannel = {
  name: string;
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage: (data: unknown) => void;
  close: () => void;
  addEventListener: (type: string, cb: (event: MessageEvent) => void) => void;
  removeEventListener: (type: string, cb: (event: MessageEvent) => void) => void;
};

function pageBResolveDb(base: string, userId: string): string {
  return `${base}--u:${encodeURIComponent(userId)}`;
}

function seedChatHistoryPayload(id: string, title: string) {
  return JSON.stringify({
    state: {
      items: [
        {
          id,
          type: 'chat',
          title,
          preview: title,
          date: '今天',
          messages: [{ role: 'user', content: '你好' }],
          provider: 'xunfei',
          model: 'lite',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-02T00:00:00.000Z',
        },
      ],
    },
    version: 0,
  });
}
