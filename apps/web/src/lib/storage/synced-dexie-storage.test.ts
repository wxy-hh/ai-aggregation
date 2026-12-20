import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createSyncedDexieStorage } from './synced-dexie-storage';

let seq = 0;
const freshDb = () => `test-synced-${++seq}`;

const KEY = 'ai-chat-conversations';

function payload(conversations: Array<{ id: string; updatedAt?: number; messages?: unknown[] }>) {
  return JSON.stringify({
    state: { conversations, mode: 'single', currentConversationId: conversations[0]?.id ?? null },
    version: 0,
  });
}

function ids(value: string | null): string[] {
  if (!value) return [];
  const parsed = JSON.parse(value) as { state?: { conversations?: Array<{ id: string }> } };
  return (parsed.state?.conversations ?? []).map((c) => c.id).sort();
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('createSyncedDexieStorage', () => {
  it('首次写入前无数据时返回 null', async () => {
    const storage = createSyncedDexieStorage({ dbName: freshDb() });
    expect(await storage.getItem(KEY)).toBeNull();
    expect(storage.didReadFail()).toBe(false);
  });

  it('写入后读回同一载荷', async () => {
    const storage = createSyncedDexieStorage({ dbName: freshDb() });
    await storage.setItem(KEY, payload([{ id: 'a', updatedAt: 1 }]));
    await storage.flushPending();

    expect(ids(await storage.getItem(KEY))).toEqual(['a']);
  });

  it('另一个标签页写入的新会话不会被本页的旧快照覆盖', async () => {
    const dbName = freshDb();
    const tabA = createSyncedDexieStorage({ dbName });
    const tabB = createSyncedDexieStorage({ dbName });

    await tabA.setItem(KEY, payload([{ id: 'a', updatedAt: 1 }]));
    await tabA.flushPending();
    await tabB.getItem(KEY); // B 水合，看到 [a]

    // A 加了 b
    await tabA.setItem(KEY, payload([{ id: 'a', updatedAt: 1 }, { id: 'b', updatedAt: 2 }]));
    await tabA.flushPending();

    // B 仍持旧内存态（只有 a），写入时不得抹掉 b
    await tabB.setItem(KEY, payload([{ id: 'a', updatedAt: 3 }]));
    await tabB.flushPending();

    expect(ids(await tabA.getItem(KEY))).toEqual(['a', 'b']);
  });

  it('本页删除的会话写成墓碑，其他标签页的旧快照无法复活它', async () => {
    const dbName = freshDb();
    const tabA = createSyncedDexieStorage({ dbName });
    const tabB = createSyncedDexieStorage({ dbName });

    await tabA.setItem(KEY, payload([{ id: 'a', updatedAt: 1 }, { id: 'b', updatedAt: 1 }]));
    await tabA.flushPending();
    await tabB.getItem(KEY);

    // A 删除 b
    await tabA.setItem(KEY, payload([{ id: 'a', updatedAt: 2 }]));
    await tabA.flushPending();
    expect(ids(await tabA.getItem(KEY))).toEqual(['a']);

    // B 用旧快照写回（含 b）
    await tabB.setItem(KEY, payload([{ id: 'a', updatedAt: 3 }, { id: 'b', updatedAt: 1 }]));
    await tabB.flushPending();

    expect(ids(await tabA.getItem(KEY))).toEqual(['a']);
  });

  it('删除后以更新 updatedAt 重建同 id 会话可以复活', async () => {
    const storage = createSyncedDexieStorage({ dbName: freshDb() });
    await storage.setItem(KEY, payload([{ id: 'a', updatedAt: 1 }, { id: 'b', updatedAt: 1 }]));
    await storage.flushPending();

    await storage.setItem(KEY, payload([{ id: 'a', updatedAt: 2 }]));
    await storage.flushPending();

    // updatedAt 必须晚于墓碑时间
    await new Promise((r) => setTimeout(r, 5));
    await storage.setItem(KEY, payload([{ id: 'a', updatedAt: Date.now() + 1000 }, { id: 'b', updatedAt: Date.now() + 1000 }]));
    await storage.flushPending();

    expect(ids(await storage.getItem(KEY))).toEqual(['a', 'b']);
  });

  it('无变化的写入不与存储交互、不广播', async () => {
    const broadcast = vi.fn();
    vi.stubGlobal('BroadcastChannel', class {
      onmessage: ((e: MessageEvent) => void) | null = null;
      constructor(public name: string) {}
      postMessage = broadcast;
      close() {}
    });

    const dbName = freshDb();
    const tabA = createSyncedDexieStorage({ dbName, channelName: 'ch' });
    const tabB = createSyncedDexieStorage({ dbName, channelName: 'ch' });
    tabB.subscribe(() => {});

    const value = payload([{ id: 'a', updatedAt: 1 }]);
    await tabA.setItem(KEY, value);
    await tabA.flushPending();
    const firstCallCount = broadcast.mock.calls.length;

    // 原样再写一次：合并结果与缓存一致，跳过写库与广播
    await tabA.setItem(KEY, value);
    await tabA.flushPending();

    expect(broadcast.mock.calls.length).toBe(firstCallCount);

    vi.unstubAllGlobals();
  });

  it('写入后广播，其他标签页订阅者收到 key（忽略自己）', async () => {
    type Msg = { key: string; writerId: string };

    class FakeBroadcastChannel {
      static instances: FakeBroadcastChannel[] = [];
      static posted: Msg[] = [];
      onmessage: ((e: MessageEvent) => void) | null = null;
      constructor(public name: string) {
        FakeBroadcastChannel.instances.push(this);
      }
      postMessage = (msg: Msg) => {
        FakeBroadcastChannel.posted.push(msg);
        // 模拟真实广播：投递给其他实例
        for (const other of FakeBroadcastChannel.instances) {
          if (other !== this) other.onmessage?.({ data: msg } as MessageEvent);
        }
      };
      close = () => {};
    }
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
    const posted = FakeBroadcastChannel.posted;

    const dbName = freshDb();
    const tabA = createSyncedDexieStorage({ dbName, channelName: 'ch' });
    const tabB = createSyncedDexieStorage({ dbName, channelName: 'ch' });
    const onRemote = vi.fn();
    const onSelf = vi.fn();
    tabB.subscribe(onRemote);
    tabA.subscribe(onSelf);

    await tabA.setItem(KEY, payload([{ id: 'a', updatedAt: 1 }]));
    await tabA.flushPending();

    expect(posted).toHaveLength(1);
    expect(onRemote).toHaveBeenCalledWith(KEY);
    expect(onSelf).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
  });

  it('退订后不再收到广播（退订必须清掉自己的监听）', async () => {
    type Msg = { key: string; writerId: string };

    class FakeBroadcastChannel {
      static instances: FakeBroadcastChannel[] = [];
      onmessage: ((e: MessageEvent) => void) | null = null;
      constructor(public name: string) {
        FakeBroadcastChannel.instances.push(this);
      }
      postMessage = (msg: Msg) => {
        for (const other of FakeBroadcastChannel.instances) {
          if (other !== this) other.onmessage?.({ data: msg } as MessageEvent);
        }
      };
      close = () => {};
    }
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);

    const dbName = freshDb();
    const tabA = createSyncedDexieStorage({ dbName, channelName: 'ch' });
    const tabB = createSyncedDexieStorage({ dbName, channelName: 'ch' });
    const stale = vi.fn();
    const unsubscribe = tabB.subscribe(stale);
    unsubscribe();

    await tabA.setItem(KEY, payload([{ id: 'a', updatedAt: 1 }]));
    await tabA.flushPending();

    expect(stale).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
  });

  it('旧 localStorage 键只在库缺失该会话时参与合并，且不删除旧键', async () => {
    const legacyKey = 'ai-chat-conversations-legacy';
    const dbName = freshDb();
    const storage = createSyncedDexieStorage({ dbName, legacyKey });

    await storage.setItem(KEY, payload([{ id: 'db-only', updatedAt: 5 }]));
    await storage.flushPending();

    localStorage.setItem(legacyKey, payload([{ id: 'legacy-only', updatedAt: 1 }]));

    const other = createSyncedDexieStorage({ dbName, legacyKey });
    expect(ids(await other.getItem(KEY))).toEqual(['db-only', 'legacy-only']);
    expect(localStorage.getItem(legacyKey)).not.toBeNull();
  });

  it('removeItem 清空载荷与墓碑', async () => {
    const storage = createSyncedDexieStorage({ dbName: freshDb() });
    await storage.setItem(KEY, payload([{ id: 'a', updatedAt: 1 }]));
    await storage.flushPending();
    await storage.removeItem(KEY);

    expect(await storage.getItem(KEY)).toBeNull();
  });

  it('getMeta/setMeta 往返', async () => {
    const storage = createSyncedDexieStorage({ dbName: freshDb() });
    expect(await storage.getMeta('recovery')).toBeNull();
    await storage.setMeta('recovery', { doneAt: 123, recovered: 2 });
    expect(await storage.getMeta<{ doneAt: number }>('recovery')).toEqual({
      doneAt: 123,
      recovered: 2,
    });
  });

  it('并发 setItem 只落最后一次的值', async () => {
    const storage = createSyncedDexieStorage({ dbName: freshDb() });
    const p1 = storage.setItem(KEY, payload([{ id: 'first', updatedAt: 1 }]));
    const p2 = storage.setItem(KEY, payload([{ id: 'second', updatedAt: 2 }]));
    await Promise.all([p1, p2]);
    await storage.flushPending();

    expect(ids(await storage.getItem(KEY))).toEqual(['second']);
  });

  it('指针指向已删除会话时回退到现存会话', async () => {
    const storage = createSyncedDexieStorage({ dbName: freshDb() });
    await storage.setItem(
      KEY,
      JSON.stringify({
        state: {
          conversations: [{ id: 'a', updatedAt: 1 }, { id: 'b', updatedAt: 1 }],
          currentConversationId: 'b',
        },
        version: 0,
      })
    );
    await storage.flushPending();

    await storage.setItem(KEY, payload([{ id: 'a', updatedAt: 2 }]));
    await storage.flushPending();

    const result = JSON.parse((await storage.getItem(KEY))!) as {
      state: { currentConversationId: string };
    };
    expect(result.state.currentConversationId).toBe('a');
  });
});
