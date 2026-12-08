/**
 * conversation-state-merge.ts
 *
 * 会话库持久化载荷的纯合并规则（无 IO、可单测）。
 * 存储层（synced-dexie-storage）与 store 的 persist merge 共用同一套语义：
 *
 * - 按 id 唯一，同 id 冲突时 updatedAt 新者胜（相同时消息更多者胜，再相同保留既有）。
 * - 删除以墓碑表达；墓碑 30 天后清理；墓碑优先于任何旧载荷。
 * - 当前会话指针在合并后若失效，按「本页 → 存储侧 → 首个同类会话 → null」回退。
 * - 合并结果与存储侧完全一致时 changed 为 false，调用方据此跳过写库与广播。
 */

export type ConversationPersistMode = 'single' | 'compare';

/** merge 所需的最小会话结构；Conversation 与测试替身都天然满足 */
export interface MergeableConversation {
  id: string;
  updatedAt?: number;
  messages?: readonly unknown[];
  /** 单聊 / 对比会话；用于指针回退时挑选同类会话 */
  mode?: string;
}

export interface ConversationPersistState<
  T extends MergeableConversation = MergeableConversation,
> {
  conversations?: T[];
  mode?: ConversationPersistMode;
  currentConversationId?: string | null;
  lastActiveSingleId?: string | null;
  lastActiveCompareId?: string | null;
  /** partialize 之外的扩展字段原样保留 */
  [key: string]: unknown;
}

export interface ConversationPersistPayload<
  T extends MergeableConversation = MergeableConversation,
> {
  state?: ConversationPersistState<T>;
  version?: number;
  /** 顶层扩展字段原样保留 */
  [key: string]: unknown;
}

export interface Tombstone {
  id: string;
  deletedAt: number;
}

/** 墓碑保留期：30 天 */
export const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * 同 id 取舍：updatedAt 新者胜；相同时消息更多者胜；仍相同时保留既有（existing）。
 */
export function pickNewerConversation<T extends MergeableConversation>(
  existing: T,
  incoming: T
): T {
  const existingAt = existing.updatedAt ?? 0;
  const incomingAt = incoming.updatedAt ?? 0;
  if (incomingAt > existingAt) return incoming;
  if (incomingAt < existingAt) return existing;

  const existingCount = existing.messages?.length ?? 0;
  const incomingCount = incoming.messages?.length ?? 0;
  return incomingCount > existingCount ? incoming : existing;
}

/**
 * 按会话 ID 去重：保留 updatedAt 较新（相同时消息更多 / 先出现）的记录，并维持首次出现顺序。
 * 从 conversations-store 抽出，供 store 水合与存储层合并共用。
 */
export function dedupeConversations<T extends MergeableConversation>(conversations: T[]): T[] {
  const indexById = new Map<string, number>();
  const result: T[] = [];

  for (const conv of conversations) {
    if (!conv?.id) continue;
    const existingIndex = indexById.get(conv.id);
    if (existingIndex === undefined) {
      indexById.set(conv.id, result.length);
      result.push(conv);
    } else {
      result[existingIndex] = pickNewerConversation(result[existingIndex], conv);
    }
  }

  return result;
}

function validIds(conversations: MergeableConversation[]): Set<string> {
  return new Set(conversations.map((conv) => conv.id));
}

function isUsablePointer(
  candidate: string | null | undefined,
  ids: ReadonlySet<string>
): candidate is string {
  return typeof candidate === 'string' && candidate.length > 0 && ids.has(candidate);
}

function firstIdOf(
  conversations: MergeableConversation[],
  predicate: (conv: MergeableConversation) => boolean
): string | null {
  const found = conversations.find(predicate);
  return found ? found.id : null;
}

function isSamePayload(
  stored: ConversationPersistPayload | null,
  merged: ConversationPersistPayload
): boolean {
  const storedState = stored?.state ?? {};
  const mergedState = merged.state ?? {};
  const keys = [
    'conversations',
    'mode',
    'currentConversationId',
    'lastActiveSingleId',
    'lastActiveCompareId',
  ] as const;

  for (const key of keys) {
    if (JSON.stringify(storedState[key]) !== JSON.stringify(mergedState[key])) {
      return false;
    }
  }
  return (stored?.version ?? 0) === (merged.version ?? 0);
}

export interface MergeConversationPayloadInput<
  T extends MergeableConversation = MergeableConversation,
> {
  /** 存储中已持久化的载荷（读失败时为 null） */
  stored: ConversationPersistPayload<T> | null;
  /** 本页本次要写入的载荷 */
  incoming: ConversationPersistPayload<T>;
  /** 存储中的墓碑 */
  tombstones: readonly Tombstone[];
  /** 本页上次成功写入时见过的 id 集合（读失败时为空集，调用方须另行拒绝写入） */
  lastWrittenIds: ReadonlySet<string>;
  now: number;
}

export interface MergeConversationPayloadResult<
  T extends MergeableConversation = MergeableConversation,
> {
  payload: ConversationPersistPayload<T>;
  tombstones: Tombstone[];
  /** 本次新判定为删除的 id（lastWrittenIds - incomingIds） */
  deletedIds: string[];
  /** 合并结果与 stored 是否不同；false 时调用方跳过写库与广播 */
  changed: boolean;
}

/**
 * 合并持久化载荷。纯函数：不读写任何存储，所有输入显式传入。
 */
export function mergeConversationPayload<T extends MergeableConversation>(
  input: MergeConversationPayloadInput<T>
): MergeConversationPayloadResult<T> {
  const { stored, incoming, now } = input;
  const storedState = stored?.state ?? {};
  const incomingState = incoming.state ?? {};

  const incomingConversations = Array.isArray(incomingState.conversations)
    ? incomingState.conversations
    : [];
  const storedConversations = Array.isArray(storedState.conversations)
    ? storedState.conversations
    : [];

  const incomingIds = validIds(incomingConversations);

  // 1. 本页「上次见过、这次没带」的 id = 本页删除
  const deletedIds = [...input.lastWrittenIds].filter((id) => !incomingIds.has(id));

  // 2. 墓碑：先清理过期，再补本次删除
  const tombstoneById = new Map<string, number>();
  for (const tombstone of input.tombstones) {
    if (!tombstone?.id) continue;
    if (now - tombstone.deletedAt > TOMBSTONE_TTL_MS) continue;
    const existing = tombstoneById.get(tombstone.id);
    tombstoneById.set(
      tombstone.id,
      existing === undefined ? tombstone.deletedAt : Math.max(existing, tombstone.deletedAt)
    );
  }
  for (const id of deletedIds) {
    if (!tombstoneById.has(id)) tombstoneById.set(id, now);
  }

  // 3. 基底按存储顺序；incoming 中更新的记录原位替换，新 id 追加
  const mergedById = new Map<string, T>();
  for (const conv of storedConversations) {
    if (conv?.id) mergedById.set(conv.id, conv);
  }
  for (const conv of incomingConversations) {
    if (!conv?.id) continue;
    const existing = mergedById.get(conv.id);
    mergedById.set(conv.id, existing ? pickNewerConversation(existing, conv) : conv);
  }

  // 4. 墓碑优先：墓碑时间不早于会话 updatedAt 时删除；严格更新的会话可以复活并移除墓碑
  const mergedConversations: T[] = [];
  for (const conv of mergedById.values()) {
    const deletedAt = tombstoneById.get(conv.id);
    if (deletedAt === undefined) {
      mergedConversations.push(conv);
      continue;
    }
    if ((conv.updatedAt ?? 0) > deletedAt) {
      tombstoneById.delete(conv.id);
      mergedConversations.push(conv);
    }
  }

  // 5. 指针回退
  const ids = validIds(mergedConversations);
  const storedPointers = {
    currentConversationId: storedState.currentConversationId,
    lastActiveSingleId: storedState.lastActiveSingleId,
    lastActiveCompareId: storedState.lastActiveCompareId,
  };
  const incomingPointers = {
    currentConversationId: incomingState.currentConversationId,
    lastActiveSingleId: incomingState.lastActiveSingleId,
    lastActiveCompareId: incomingState.lastActiveCompareId,
  };

  // 本页指针仍有效则保留（跨标签页不抢占）；否则用存储侧有效指针
  const pickPointer = (
    key: keyof typeof incomingPointers,
    fallback: () => string | null
  ): string | null => {
    if (isUsablePointer(incomingPointers[key], ids)) return incomingPointers[key];
    if (isUsablePointer(storedPointers[key], ids)) return storedPointers[key];
    return fallback();
  };

  const hasStateKey = (key: string): boolean =>
    Object.prototype.hasOwnProperty.call(incomingState, key) ||
    Object.prototype.hasOwnProperty.call(storedState, key);

  const currentConversationId = pickPointer('currentConversationId', () => {
    return (
      firstIdOf(mergedConversations, (c) => c.mode !== 'compare') ??
      (mergedConversations[0]?.id ?? null)
    );
  });
  // 模式记忆字段只在调用方原本就有该字段时输出，避免凭空补值把「无变化」误判为写入
  const lastActiveSingleId = hasStateKey('lastActiveSingleId')
    ? pickPointer(
        'lastActiveSingleId',
        () => currentConversationId ?? firstIdOf(mergedConversations, (c) => c.mode !== 'compare')
      )
    : undefined;
  const lastActiveCompareId = hasStateKey('lastActiveCompareId')
    ? pickPointer('lastActiveCompareId', () =>
        firstIdOf(mergedConversations, (c) => c.mode === 'compare')
      )
    : undefined;

  // 6. 组装：存储侧与本次载荷的扩展字段都保留，已知字段以合并结果为准
  const state: ConversationPersistState<T> = {
    ...storedState,
    ...incomingState,
    conversations: mergedConversations,
    currentConversationId,
  };
  if (lastActiveSingleId === undefined) {
    delete state.lastActiveSingleId;
  } else {
    state.lastActiveSingleId = lastActiveSingleId;
  }
  if (lastActiveCompareId === undefined) {
    delete state.lastActiveCompareId;
  } else {
    state.lastActiveCompareId = lastActiveCompareId;
  }
  const mode = incomingState.mode ?? storedState.mode;
  if (mode === undefined) {
    delete state.mode;
  } else {
    state.mode = mode;
  }

  const payload: ConversationPersistPayload<T> = {
    ...stored,
    ...incoming,
    state,
  };
  if (payload.version === undefined && stored?.version !== undefined) {
    payload.version = stored.version;
  }

  const tombstones = [...tombstoneById.entries()]
    .map(([id, deletedAt]) => ({ id, deletedAt }))
    .sort((a, b) => a.deletedAt - b.deletedAt || a.id.localeCompare(b.id));

  return {
    payload,
    tombstones,
    deletedIds,
    changed: !isSamePayload(stored, payload),
  };
}
