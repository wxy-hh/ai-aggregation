'use client';

/**
 * synced-dexie-storage.ts
 *
 * 会话库的 Zustand Persist 存储适配器（string level），职责：
 *
 * 1. 以 IndexedDB（Dexie）为唯一写入后端，规避 localStorage 配额。
 * 2. **写前合并**：每次写入都重新读取库中最新载荷作为基底，按 id 与本次写入合并，
 *    避免多标签页各持全量快照互相覆盖（最后写入者把别人的新会话抹掉）。
 * 3. **墓碑**：本页「上次写入有、这次没有」的 id 记为删除；墓碑与人肉载荷同事务提交。
 * 4. **广播**：写入成功后经 BroadcastChannel 通知其他标签页（仅通知 key，不传数据）。
 * 5. **读保护**：读库失败时拒绝后续写入，避免用不完整的内存态覆盖完整库。
 * 6. **配额降级**：复用 ADR-0037 的产物版本淘汰后重试。
 *
 * 注意：不配置 persist 的 version/migrate。zustand 在 migrated 为真时会回写 setItem，
 * 一旦引入 migrate，远端触发的再水合就会写库并广播，形成跨标签页回写环。
 */

import Dexie, { type Table } from 'dexie';
import {
  mergeConversationPayload,
  type ConversationPersistPayload,
  type MergeableConversation,
  type Tombstone,
} from './conversation-state-merge';
import { dropOneVersion, isQuotaError, type PersistedPayload } from './quota';

// ==================== 常量 ====================

const TOMBSTONE_KEY = '__tombstones__';
const META_PREFIX = '__meta__:';
const LEGACY_IMPORTED_KEY = `${META_PREFIX}legacy-imported-v1`;

/** 配额淘汰重试上限，防止「淘汰不成功却无限重试」 */
const MAX_QUOTA_RETRIES = 8;

// ==================== 类型 ====================

interface KvRow {
  id: string;
  value: string;
}

export interface SyncedDexieStorageOptions {
  /** IndexedDB 数据库名 */
  dbName: string;
  /** 旧 localStorage 键名（作为只读备份参与合并，不删除） */
  legacyKey?: string;
  /** BroadcastChannel 名称；缺省则不广播 */
  channelName?: string;
  /** 合并用的载荷版本；仅透传，不写 persist 的 version */
  now?: () => number;
}

/** zustand StateStorage 同形（字符串级） */
export interface SyncedStateStorage {
  getItem: (name: string) => Promise<string | null>;
  setItem: (name: string, value: string) => Promise<void>;
  removeItem: (name: string) => Promise<void>;
  subscribe?: (listener: (key: string) => void) => () => void;
}

export interface SyncedDexieStorage extends SyncedStateStorage {
  /** 本实现始终支持订阅（zustand 的 StateStorage 接口里是可选） */
  subscribe: (listener: (key: string) => void) => () => void;
  /** 最近一次读取是否失败（水合门闩用） */
  didReadFail: () => boolean;
  /** 读取/写入元数据（回填标记等） */
  getMeta: <T>(key: string) => Promise<T | null>;
  setMeta: (key: string, value: unknown) => Promise<void>;
  /** 等待进行中的 flush（测试与「立即落库」场景用；不等待新写入） */
  flushPending: () => Promise<void>;
}

// ==================== Dexie 库 ====================

class SyncedPersistDB extends Dexie {
  kv!: Table<KvRow, string>;

  constructor(dbName: string) {
    super(dbName);
    this.version(1).stores({ kv: 'id' });
  }
}

// ==================== BroadcastChannel ====================

interface ChannelMessage {
  key: string;
  writerId: string;
}

/**
 * 广播通道：懒创建、可重开（最后一个监听器退订后关闭，下次订阅再建）。
 * 每个适配器实例有独立 writerId，收到自己的消息时忽略。
 */
function createChannel(channelName: string | undefined, writerId: string) {
  let channel: BroadcastChannel | null = null;
  let listener: ((key: string) => void) | null = null;

  const open = (): BroadcastChannel | null => {
    if (!channelName || typeof BroadcastChannel === 'undefined') return null;
    if (channel) return channel;
    try {
      const created = new BroadcastChannel(channelName);
      created.onmessage = (event: MessageEvent<ChannelMessage>) => {
        const data = event.data;
        if (!data?.key) return;
        if (data.writerId === writerId) return; // 忽略自己
        listener?.(data.key);
      };
      channel = created;
      return channel;
    } catch {
      return null;
    }
  };

  return {
    /** 订阅；返回退订函数 */
    subscribe: (next: (key: string) => void): (() => void) => {
      listener = next;
      open();
      return () => {
        // 适配器保证同一时刻只有一个订阅，退订直接清空监听槽
        listener = null;
        try {
          channel?.close();
        } catch {
          // 忽略
        }
        channel = null;
      };
    },
    post: (msg: ChannelMessage) => {
      const active = open();
      if (!active) return;
      try {
        active.postMessage(msg);
      } catch {
        // 通道被关闭等，忽略
      }
    },
    close: () => {
      listener = null;
      try {
        channel?.close();
      } catch {
        // 忽略
      }
      channel = null;
    },
  };
}

// ==================== 适配器 ====================

export function createSyncedDexieStorage(
  options: SyncedDexieStorageOptions
): SyncedDexieStorage {
  const { dbName, legacyKey, channelName } = options;
  const now = options.now ?? Date.now;

  let db: SyncedPersistDB | null = null;
  const getDb = (): SyncedPersistDB | null => {
    if (typeof indexedDB === 'undefined') return null;
    if (!db) db = new SyncedPersistDB(dbName);
    return db;
  };

  // 每个适配器实例独立的写入者标识：区分「本页写入」与「其他标签页写入」
  const writerId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

  const listeners = new Set<(key: string) => void>();
  const channel = createChannel(channelName, writerId);
  let unsubscribeChannel: (() => void) | null = null;

  const ensureChannelSubscription = () => {
    if (unsubscribeChannel) return;
    unsubscribeChannel = channel.subscribe((key) => {
      for (const listener of listeners) {
        try {
          listener(key);
        } catch {
          // 单个监听器异常不影响其他监听器
        }
      }
    });
  };

  // 水合与写入状态
  let readFailed = false;
  let lastWrittenIds = new Set<string>();
  /** 本页已知的墓碑；首次读库时从 kv 载入 */
  let tombstones: Tombstone[] = [];
  /** 待写入的最新值；后到覆盖先到 */
  let pending: { name: string; value: string } | null = null;
  let flushing: Promise<void> | null = null;
  let legacyMerged = false;

  // ---------- 底层读写 ----------

  async function readKv(database: SyncedPersistDB, key: string): Promise<string | null> {
    const row = await database.kv.get(key);
    return row?.value ?? null;
  }

  async function readTombstones(database: SyncedPersistDB): Promise<Tombstone[]> {
    const raw = await readKv(database, TOMBSTONE_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (item): item is Tombstone =>
          !!item &&
          typeof (item as Tombstone).id === 'string' &&
          typeof (item as Tombstone).deletedAt === 'number'
      );
    } catch {
      return [];
    }
  }

  /** 从旧 localStorage 键读载荷；不删除旧键，仅写标记 */
  function readLegacy(): ConversationPersistPayload | null {
    if (!legacyKey || typeof localStorage === 'undefined') return null;
    try {
      const raw = localStorage.getItem(legacyKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object') return null;
      return parsed as ConversationPersistPayload;
    } catch {
      return null;
    }
  }

  function parsePayload(value: string): ConversationPersistPayload | null {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (!parsed || typeof parsed !== 'object') return null;
      return parsed as ConversationPersistPayload;
    } catch {
      return null;
    }
  }

  // ---------- getItem ----------

  async function doGetItem(name: string): Promise<string | null> {
    const database = getDb();
    if (!database) return null;

    let raw: string | null;
    let storedTombstones: Tombstone[];
    try {
      // 先读墓碑再读载荷，保证看到的是「至少同样新」的删除状态
      storedTombstones = await readTombstones(database);
      raw = await readKv(database, name);
    } catch (error) {
      readFailed = true;
      console.warn('[conversations-storage] 读取失败，本次水合跳过且后续写入被拒绝:', error);
      return null;
    }

    readFailed = false;
    tombstones = storedTombstones;

    let payload = raw ? parsePayload(raw) : null;
    let needsWriteBack = false;

    // 旧 localStorage 备份：每次启动参与合并（不删除旧键，兼容仍开着的旧标签页）
    if (!legacyMerged && legacyKey) {
      legacyMerged = true;
      const legacy = readLegacy();
      if (legacy) {
        const merged = mergeConversationPayload({
          stored: payload,
          incoming: legacy,
          tombstones,
          // 旧载荷不是「本页上次写入」，不参与删除判定
          lastWrittenIds: new Set<string>(),
          now: now(),
        });
        if (merged.changed) {
          payload = merged.payload;
          tombstones = merged.tombstones;
          needsWriteBack = true;
        }
      }
    }

    // 应用墓碑 + 指针修正。lastWrittenIds 取载荷自身的 id 集，确保读取路径不产生新墓碑。
    if (payload) {
      const filtered = mergeConversationPayload({
        stored: payload,
        incoming: { state: { conversations: payload.state?.conversations ?? [] } },
        tombstones,
        lastWrittenIds: new Set(payload.state?.conversations?.map((c) => c.id) ?? []),
        now: now(),
      });
      if (filtered.changed) {
        payload = filtered.payload;
        needsWriteBack = true;
      }
    }

    lastWrittenIds = new Set(payload?.state?.conversations?.map((conv) => conv.id) ?? []);

    if (!payload) return null;

    // 只在内容确有变化时写回，避免每次启动都写库
    if (needsWriteBack) {
      try {
        await writePayloadAndTombstones(database, name, payload, tombstones);
        if (legacyMerged && legacyKey) {
          await database.kv.put({
            id: LEGACY_IMPORTED_KEY,
            value: JSON.stringify({ doneAt: now() }),
          });
        }
      } catch (error) {
        console.warn('[conversations-storage] 读取后的合并结果写回失败:', error);
      }
    }

    return JSON.stringify(payload);
  }

  // ---------- 写库 ----------

  async function writePayloadAndTombstones(
    database: SyncedPersistDB,
    name: string,
    payload: ConversationPersistPayload,
    nextTombstones: Tombstone[]
  ): Promise<void> {
    await database.transaction('rw', database.kv, async () => {
      await database.kv.put({ id: name, value: JSON.stringify(payload) });
      await database.kv.put({
        id: TOMBSTONE_KEY,
        value: JSON.stringify(nextTombstones),
      });
    });
  }

  /** 写库；配额错误时按最旧会话淘汰产物版本后重试 */
  async function writeWithQuotaRetry(
    database: SyncedPersistDB,
    name: string,
    payload: ConversationPersistPayload,
    nextTombstones: Tombstone[]
  ): Promise<void> {
    let attempt = payload;
    for (let i = 0; i <= MAX_QUOTA_RETRIES; i++) {
      try {
        await writePayloadAndTombstones(database, name, attempt, nextTombstones);
        return;
      } catch (error) {
        if (!isQuotaError(error)) throw error;
        const clone = JSON.parse(JSON.stringify(attempt)) as ConversationPersistPayload &
          PersistedPayload;
        if (!dropOneVersion(clone)) throw error;
        attempt = clone as ConversationPersistPayload;
      }
    }
    throw new Error('[conversations-storage] 配额淘汰重试次数耗尽');
  }

  // ---------- flush ----------

  async function flush(): Promise<void> {
    // 必须先取走 pending 再判断后端：没有 IndexedDB（SSR/测试）时若先 return，
    // 外层 `while (pending)` 会因 pending 未清空而空转成死循环。
    const current = pending;
    pending = null;
    if (!current) return;

    const database = getDb();
    if (!database) return;

    const incoming = parsePayload(current.value);
    if (!incoming) {
      console.warn('[conversations-storage] 写入值无法解析，跳过');
      return;
    }

    // 写前重读库中最新基底：必须看到其他标签页刚写入的会话与墓碑，
    // 用本实例的旧缓存会导致「后写者覆盖先写者」或复活他人已删会话。
    // 先读墓碑再读载荷，保证看到的删除状态至少同样新。
    let stored: ConversationPersistPayload | null;
    let storedTombstones: Tombstone[];
    let storedRaw: string | null;
    try {
      storedTombstones = await readTombstones(database);
      storedRaw = await readKv(database, current.name);
    } catch (error) {
      readFailed = true;
      console.warn('[conversations-storage] 写前读取失败，跳过本次写入以免覆盖完整数据:', error);
      return;
    }
    readFailed = false;

    // 读到的空库就是权威空态：不得用本实例缓存兜底，
    // 否则其他标签页 clearStorage 后，本页下一次写入会把整份旧列表写回。
    stored = storedRaw ? parsePayload(storedRaw) : null;

    tombstones = storedTombstones;

    const merged = mergeConversationPayload({
      stored,
      incoming,
      tombstones,
      lastWrittenIds,
      now: now(),
    });

    if (!merged.changed) {
      lastWrittenIds = new Set(
        (incoming.state?.conversations ?? []).map((conv) => conv.id)
      );
      return;
    }

    try {
      await writeWithQuotaRetry(database, current.name, merged.payload, merged.tombstones);
    } catch (error) {
      console.warn('[conversations-storage] 写入失败，保留内存态待下次写入:', error);
      return;
    }

    tombstones = merged.tombstones;
    // 用 incoming 的 id 集，而非合并结果，否则会漏判本页的删除
    lastWrittenIds = new Set(
      (incoming.state?.conversations ?? []).map((conv) => conv.id)
    );

    channel.post({ key: current.name, writerId });
  }

  function scheduleFlush(): Promise<void> {
    if (flushing) return flushing;

    // 串行处理：期间新到的值进入 pending，本轮结束后再处理一轮
    const run = (async () => {
      while (pending) {
        await flush();
      }
    })();

    // 注意：不能写成 `flushing = (async () => {... finally { flushing = null }})()`。
    // 循环体没有 await 时 finally 会同步执行，随后外层赋值把 null 覆盖成已完成的 promise，
    // 导致后续写入全部被「已有 flush 在进行」挡掉。
    let settled: Promise<void>;
    settled = run
      .catch(() => {
        // flush 内部已各自兜底，这里只防止未处理拒绝
      })
      .finally(() => {
        if (flushing !== settled) return;
        flushing = null;
        // 收尾瞬间又到了新值：补一次调度
        if (pending) void scheduleFlush();
      });
    flushing = settled;
    return settled;
  }

  // ---------- 对外接口 ----------

  return {
    getItem: (name) => doGetItem(name),

    setItem: (name, value) => {
      // 后到覆盖先到；合并计算推迟到 flush，避免流式期间每帧全表合并
      pending = { name, value };
      return scheduleFlush();
    },

    removeItem: async (name) => {
      const database = getDb();
      pending = null;
      lastWrittenIds = new Set();
      tombstones = [];
      if (!database) return;
      try {
        await database.kv.delete(name);
        await database.kv.delete(TOMBSTONE_KEY);
      } catch (error) {
        console.warn('[conversations-storage] removeItem 失败:', error);
      }
    },

    subscribe: (listener) => {
      listeners.add(listener);
      ensureChannelSubscription();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          unsubscribeChannel?.();
          unsubscribeChannel = null;
        }
      };
    },

    didReadFail: () => readFailed,

    getMeta: async <T,>(key: string): Promise<T | null> => {
      const database = getDb();
      if (!database) return null;
      const raw = await readKv(database, `${META_PREFIX}${key}`);
      if (!raw) return null;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return null;
      }
    },

    setMeta: async (key: string, value: unknown) => {
      const database = getDb();
      if (!database) return;
      if (readFailed) {
        console.warn('[conversations-storage] 读取曾失败，跳过元数据写入');
        return;
      }
      try {
        await database.kv.put({
          id: `${META_PREFIX}${key}`,
          value: JSON.stringify(value),
        });
      } catch (error) {
        console.warn('[conversations-storage] 元数据写入失败:', error);
      }
    },

    flushPending: async () => {
      await scheduleFlush();
    },
  };
}
