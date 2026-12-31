import 'fake-indexeddb/auto';

/**
 * owner-gated-hydration.test.ts —— 归属确定前后本地工作数据的读写隔离（fake-indexeddb 集成）
 *
 * 锁定行为（工单 04）：
 * 1. 归属未知时三个 store 不自动水合：hasHydrated() 为 false 且 IndexedDB 零事务读取；
 * 2. 归属未知时触发 store 写入只改内存态，磁盘上已有载荷一字节不变（写入门闩）；
 * 3. 绑定归属 A 后触发水合：历史、接力、会话照常恢复，isLoaded / isInitialized 置位，后续写入正常落盘；
 * 4. 切换归属 B（模拟未整页重载）：解除绑定并拒绝水合与写入，A 的磁盘数据不被污染。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** 用原生 IndexedDB 直接读写 kv 行，不经过被测适配器，保证断言独立 */
function openRawDb(dbName: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    // 不指定版本，避免与 Dexie 自身的 schema 版本号冲突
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

async function putRawKv(dbName: string, id: string, value: string): Promise<void> {
  const db = await openRawDb(dbName);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put({ id, value });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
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

const seedHistoryPayload = (title: string) =>
  JSON.stringify({
    state: {
      items: [
        {
          id: 'hist-seed-1',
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
          messages: [{ id: `${id}-m1`, role: 'user', content: '磁盘上的历史问题' }],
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

async function importFreshStores() {
  vi.resetModules();
  const { useConversationsStore } = await import('@/stores/conversations-store');
  const { useHistoryStore } = await import('@/stores/history-store');
  const { useRelayStore } = await import('@/stores/relay-store');
  const { hydrateScopedStoresForUser } = await import('./hydrate-scoped-stores');
  const { conversationStorage } = await import('./conversation-storage');
  const { getBoundLocalDataOwner, unbindLocalDataOwner } = await import('./local-data-owner');
  return {
    useConversationsStore,
    useHistoryStore,
    useRelayStore,
    hydrateScopedStoresForUser,
    conversationStorage,
    getBoundLocalDataOwner,
    unbindLocalDataOwner,
  };
}

const flushMicrotasks = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('归属门控下的本地数据水合（fake-indexeddb）', () => {
  beforeEach(async () => {
    const { unbindLocalDataOwner } = await import('./local-data-owner');
    unbindLocalDataOwner();
  });

  afterEach(async () => {
    const { unbindLocalDataOwner } = await import('./local-data-owner');
    unbindLocalDataOwner();
  });

  it('归属未知时三个 store hasHydrated() 为 false，IndexedDB 零事务读写', async () => {
    const txSpy = vi.spyOn(IDBDatabase.prototype, 'transaction');
    try {
      const { useConversationsStore, useHistoryStore, useRelayStore } =
        await importFreshStores();
      await flushMicrotasks();

      expect(useConversationsStore.persist.hasHydrated()).toBe(false);
      expect(useHistoryStore.persist.hasHydrated()).toBe(false);
      expect(useRelayStore.persist.hasHydrated()).toBe(false);
      expect(useConversationsStore.getState().isLoaded).toBe(false);
      expect(useHistoryStore.getState().isInitialized).toBe(false);
      expect(useRelayStore.getState().isInitialized).toBe(false);
      expect(txSpy).not.toHaveBeenCalled();
    } finally {
      txSpy.mockRestore();
    }
  });

  it('归属未知时的写入不落盘，绑定 A 后恢复库内数据并放行写入，切换 B 后重新锁死', async () => {
    const seedHistory = seedHistoryPayload('A 磁盘原有的历史');
    const seedRelay = seedRelayPayload('A 磁盘原有的草稿');
    const seedConversations = seedConversationsPayload('conv-disk-a', 'A 磁盘原有会话');
    await putRawKv('ai-history-db', 'ai-history-store', seedHistory);
    await putRawKv('ai-relay-db', 'ai-relay-store', seedRelay);
    await putRawKv('ai-conversations-db', 'ai-chat-conversations', seedConversations);

    const stores = await importFreshStores();
    const {
      useConversationsStore,
      useHistoryStore,
      useRelayStore,
      hydrateScopedStoresForUser,
      conversationStorage,
      getBoundLocalDataOwner,
    } = stores;

    // 1) 归属未知：调用真实 action 改内存态
    const tempId = useConversationsStore.getState().createConversation('xunfei', 'lite');
    useConversationsStore.getState().updateMessages(tempId, [
      { id: 'tmp-m1', role: 'user', content: '未登录时的临时消息' },
    ]);
    useHistoryStore.getState().addItem({
      id: 'hist-temp-unbound',
      type: 'video',
      title: '未归属时新增的历史',
      preview: '',
      date: '刚刚',
      model: 'cogvideox',
    } as never);
    useRelayStore.getState().setDraftForTarget('chat', '未归属时的草稿');

    expect(useConversationsStore.getState().conversations.length).toBe(1);
    expect(useHistoryStore.getState().items.map((i) => i.id)).toContain('hist-temp-unbound');
    expect(useRelayStore.getState().draftByTarget.chat).toBe('未归属时的草稿');

    await conversationStorage.flushPending();
    await flushMicrotasks();

    // 磁盘载荷与预置内容逐字节一致，未被空初始态或临时内存覆盖
    expect(await getRawKv('ai-conversations-db', 'ai-chat-conversations')).toBe(seedConversations);
    expect(await getRawKv('ai-history-db', 'ai-history-store')).toBe(seedHistory);
    expect(await getRawKv('ai-relay-db', 'ai-relay-store')).toBe(seedRelay);
    expect(useConversationsStore.persist.hasHydrated()).toBe(false);

    // 2) 绑定归属 A：完成三个 store 水合，磁盘已有数据恢复进内存
    const hydratedA = await hydrateScopedStoresForUser('user-a');
    expect(hydratedA).toBe(true);
    expect(getBoundLocalDataOwner()).toBe('user-a');
    expect(useConversationsStore.persist.hasHydrated()).toBe(true);
    expect(useHistoryStore.persist.hasHydrated()).toBe(true);
    expect(useRelayStore.persist.hasHydrated()).toBe(true);

    expect(useConversationsStore.getState().isLoaded).toBe(true);
    expect(useHistoryStore.getState().isInitialized).toBe(true);
    expect(useRelayStore.getState().isInitialized).toBe(true);
    expect(useConversationsStore.getState().conversations.map((c) => c.id)).toEqual(['conv-disk-a']);
    expect(useHistoryStore.getState().items.map((i) => i.id)).toEqual(['hist-seed-1']);
    expect(useRelayStore.getState().draftByTarget.chat).toBe('A 磁盘原有的草稿');

    // 归属 A 水合完成后的正常写入可以落盘
    useHistoryStore.getState().addItem({
      id: 'hist-from-a',
      type: 'video',
      title: 'A 登录后产生的历史',
      preview: '',
      date: '刚刚',
      model: 'cogvideox',
    } as never);
    useConversationsStore.getState().createConversation('xunfei', 'lite');
    await conversationStorage.flushPending();
    await flushMicrotasks();

    const historyAfterA = await getRawKv('ai-history-db', 'ai-history-store');
    expect(historyAfterA).toContain('hist-from-a');
    expect(historyAfterA).toContain('hist-seed-1');
    const convAfterA = await getRawKv('ai-conversations-db', 'ai-chat-conversations');
    expect(convAfterA).toContain('conv-disk-a');

    // 3) 切换归属 B（未整页重载）：拒绝改绑、解除绑定，后续写入不再落盘
    const rehydrateSpyConv = vi.spyOn(useConversationsStore.persist, 'rehydrate');
    const rehydrateSpyHist = vi.spyOn(useHistoryStore.persist, 'rehydrate');
    const rehydrateSpyRelay = vi.spyOn(useRelayStore.persist, 'rehydrate');

    const hydratedB = await hydrateScopedStoresForUser('user-b');
    expect(hydratedB).toBe(false);
    expect(getBoundLocalDataOwner()).toBeNull();
    expect(rehydrateSpyConv).not.toHaveBeenCalled();
    expect(rehydrateSpyHist).not.toHaveBeenCalled();
    expect(rehydrateSpyRelay).not.toHaveBeenCalled();

    useHistoryStore.getState().addItem({
      id: 'hist-contaminate-b',
      type: 'video',
      title: '不应落盘的串号历史',
      preview: '',
      date: '刚刚',
      model: 'cogvideox',
    } as never);
    useConversationsStore.setState({
      conversations: [
        {
          id: 'conv-contaminate-b',
          title: 'B 不该看到的内存残留',
          messages: [],
          provider: 'xunfei',
          model: 'lite',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    useRelayStore.getState().setDraftForTarget('chat', 'B 的草稿不应写入');

    await conversationStorage.flushPending();
    await flushMicrotasks();

    expect(await getRawKv('ai-history-db', 'ai-history-store')).toBe(historyAfterA);
    expect(await getRawKv('ai-history-db', 'ai-history-store')).not.toContain('hist-contaminate-b');
    expect(await getRawKv('ai-conversations-db', 'ai-chat-conversations')).toBe(convAfterA);
    expect(await getRawKv('ai-relay-db', 'ai-relay-store')).toBe(seedRelay);
  });
});

describe('hydrateScopedStoresForUser 边界分支', () => {
  it('空归属 ID 直接返回 false，不绑定任何归属', async () => {
    const { hydrateScopedStoresForUser, getBoundLocalDataOwner } = await importFreshStores();
    const res = await hydrateScopedStoresForUser('');
    expect(res).toBe(false);
    expect(getBoundLocalDataOwner()).toBeNull();
  });

  it('水合在途期间解绑归属时，返回 false 且不解锁任何写入权限', async () => {
    vi.resetModules();
    const { hydrateScopedStoresForUser } = await import('./hydrate-scoped-stores');
    const { useRelayStore } = await import('@/stores/relay-store');
    const ownerModule = await import('./local-data-owner');

    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    vi.spyOn(useRelayStore.persist, 'rehydrate').mockImplementation(async () => {
      await gate;
    });

    const pending = hydrateScopedStoresForUser('user-a');
    ownerModule.unbindLocalDataOwner();
    release();
    const res = await pending;

    expect(res).toBe(false);
    expect(ownerModule.getBoundLocalDataOwner()).toBeNull();
    expect(ownerModule.canWriteLocalData('conversations')).toBe(false);
    expect(ownerModule.canWriteLocalData('history')).toBe(false);
    expect(ownerModule.canWriteLocalData('relay')).toBe(false);
  });
});

describe('会话库读取失败时不开放写入', () => {
  it('水合期间 didReadFail() 为 true 时返回 false 且不解锁写入', async () => {
    vi.resetModules();
    const { hydrateScopedStoresForUser } = await import('./hydrate-scoped-stores');
    const { conversationStorage } = await import('./conversation-storage');
    const ownerModule = await import('./local-data-owner');
    const spy = vi.spyOn(conversationStorage, 'didReadFail').mockReturnValue(true);
    try {
      const res = await hydrateScopedStoresForUser('user-read-fail');
      expect(res).toBe(false);
      expect(ownerModule.canWriteLocalData('conversations')).toBe(false);
      expect(ownerModule.canWriteLocalData('history')).toBe(false);
      expect(ownerModule.canWriteLocalData('relay')).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('F2：历史/接力库读取失败时不放开门闩也不强制回写', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('历史库读取探测失败时 hydrateScopedStoresForUser 返回 false，不放行写入也不覆盖磁盘', async () => {
    vi.resetModules();
    localStorage.clear();
    const { unbindLocalDataOwner } = await import('./local-data-owner');
    unbindLocalDataOwner();
    await putRawKv('ai-history-db', 'ai-history-store', seedHistoryPayload('读取异常前的历史'));

    // 拦截 indexedDB.open('ai-history-db') 后发出的 IDBRequest 的 result 访问抛错
    const realOpen = indexedDB.open.bind(indexedDB);
    let failReads = true;
    const openSpy = vi.spyOn(indexedDB, 'open').mockImplementation(((name: string, version?: number) => {
      const req = version !== undefined ? realOpen(name, version) : realOpen(name);
      if (failReads && name === 'ai-history-db') {
        return new Proxy(req, {
          get(target, prop, receiver) {
            if (prop === 'result') throw new Error('Simulated IDB read abort');
            const val = Reflect.get(target, prop, target);
            return typeof val === 'function' ? val.bind(target) : val;
          },
        }) as unknown as IDBOpenDBRequest;
      }
      return req;
    }) as typeof indexedDB.open);

    try {
      const { hydrateScopedStoresForUser } = await import('./hydrate-scoped-stores');
      const ownerMod = await import('./local-data-owner');
      const { useHistoryStore } = await import('@/stores/history-store');
      failReads = true;
      const res = await hydrateScopedStoresForUser('owner-read-err');

      expect(openSpy).toHaveBeenCalled();
      expect(res).toBe(false);
      expect(ownerMod.canWriteLocalData('conversations')).toBe(false);
      expect(ownerMod.canWriteLocalData('history')).toBe(false);
      expect(ownerMod.canWriteLocalData('relay')).toBe(false);
      expect(useHistoryStore.getState().items).toEqual([]);

      failReads = false;
      expect(await getRawKv('ai-history-db', 'ai-history-store')).toContain('读取异常前的历史');
    } finally {
      openSpy.mockRestore();
      failReads = false;
    }
  });
});
