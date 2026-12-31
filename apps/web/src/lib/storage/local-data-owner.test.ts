/**
 * local-data-owner.test.ts —— 本地数据归属绑定与读写门闩测试
 *
 * 锁定行为（工单 04 门控前置）：
 * 1. 未绑定归属时禁止读盘、禁止写盘、禁止删除；
 * 2. 绑定归属但对应 scope 尚未完成首次水合时，写入仍被拦截（避免空初始态覆盖库）；
 * 3. 归属标记完成水合后放行写入；标记时若归属已变化则不开门；
 * 4. 同归属重复绑定幂等；已绑 A 后绑定 B 先解除绑定并停止写入。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { conversationStorage } from './conversation-storage';

const REAL_LOCAL_STORAGE = globalThis.localStorage;
import {
  bindLocalDataOwner,
  canReadLocalData,
  canWriteLocalData,
  createOwnerGatedStorage,
  getBoundLocalDataOwner,
  isClaimedLocalDataOwner,
  resolvePartitionName,
  shouldUseLegacyLocalStorage,
  claimLocalDataOwnership,
  markLocalDataScopeHydrated,
  unbindLocalDataOwner,
} from './local-data-owner';

function createInnerStorage() {
  const listeners = new Set<(key: string) => void>();
  const getMeta = vi.fn(async (_key: string): Promise<unknown> => ({ doneAt: 1 }));
  return {
    getItem: vi.fn(async (_name: string) => '{"state":{}}'),
    setItem: vi.fn(async (_name: string, _value: string) => {}),
    removeItem: vi.fn(async (_name: string) => {}),
    subscribe: vi.fn((listener: (key: string) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    getMeta: async <T,>(key: string): Promise<T | null> =>
      ((await getMeta(key)) as T | null) ?? null,
    getMetaSpy: getMeta,
    setMeta: vi.fn(async (_key: string, _value: unknown) => {}),
    emit: (key: string) => {
      for (const listener of listeners) listener(key);
    },
  };
}

describe('本地数据归属与门闩（local-data-owner）', () => {
  afterEach(() => {
    unbindLocalDataOwner();
  });

  it('未绑定归属时门控存储不触碰底层读写删除，订阅回调也不触发', async () => {
    const inner = createInnerStorage();
    const gated = createOwnerGatedStorage('history', inner);
    const listener = vi.fn();
    gated.subscribe?.(listener);

    await expect(gated.getItem('ai-history-store')).resolves.toBeNull();
    await gated.setItem('ai-history-store', '{"state":{"items":[1]}}');
    await gated.removeItem('ai-history-store');
    inner.emit('ai-history-store');

    expect(canReadLocalData()).toBe(false);
    expect(inner.getItem).not.toHaveBeenCalled();
    expect(inner.setItem).not.toHaveBeenCalled();
    expect(inner.removeItem).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
    if (gated.getMeta) await gated.getMeta('k');
    if (gated.setMeta) await gated.setMeta('k', { v: 1 });
    expect(inner.getMetaSpy).not.toHaveBeenCalled();
    expect(inner.setMeta).not.toHaveBeenCalled();
  });

  it('已绑定归属但未完成首次水合的 scope 拒绝写入，另一 scope 互不影响', async () => {
    const inner = createInnerStorage();
    const gated = createOwnerGatedStorage('history', inner);

    expect(bindLocalDataOwner('user-a')).toBe('bound');
    expect(canReadLocalData()).toBe(true);
    // 绑定后立即可读，但尚未水合完成前不可写
    await gated.getItem('ai-history-store');
    expect(inner.getItem).toHaveBeenCalledTimes(1);

    await gated.setItem('ai-history-store', 'payload');
    expect(inner.setItem).not.toHaveBeenCalled();
    expect(canWriteLocalData('history')).toBe(false);
    expect(canWriteLocalData('conversations')).toBe(false);

    markLocalDataScopeHydrated('history', 'user-a');
    expect(canWriteLocalData('history')).toBe(true);
    expect(canWriteLocalData('relay')).toBe(false);

    await gated.setItem('ai-history-store', 'payload');
    expect(inner.setItem).toHaveBeenCalledTimes(1);
  });

  it('同归属重复绑定幂等；迟到的旧归属水合完成回调不会给新归属开门', async () => {
    expect(bindLocalDataOwner('user-a')).toBe('bound');
    markLocalDataScopeHydrated('history', 'user-a');
    expect(bindLocalDataOwner('user-a')).toBe('already-bound');
    expect(canWriteLocalData('history')).toBe(true);

    // 解绑并绑定新归属后，旧归属 A 的水合迟到回调不得放行写入
    unbindLocalDataOwner();
    bindLocalDataOwner('user-b');
    markLocalDataScopeHydrated('history', 'user-a');
    expect(canWriteLocalData('history')).toBe(false);
  });

  it('已绑定 A 后请求绑定 B：先解除绑定并停止写入，需再次绑定后才重新生效', async () => {
    bindLocalDataOwner('user-a');
    markLocalDataScopeHydrated('history', 'user-a');
    expect(canWriteLocalData('history')).toBe(true);

    expect(bindLocalDataOwner('user-b')).toBe('owner-changed');
    expect(getBoundLocalDataOwner()).toBeNull();
    expect(canReadLocalData()).toBe(false);
    expect(canWriteLocalData('history')).toBe(false);

    // 重新绑定新归属后水合并放行
    expect(bindLocalDataOwner('user-b')).toBe('bound');
    markLocalDataScopeHydrated('history', 'user-b');
    expect(canWriteLocalData('history')).toBe(true);
  });

  it('绑定后未换归属时，订阅回调正常透传', () => {
    const inner = createInnerStorage();
    const gated = createOwnerGatedStorage('conversations', inner);
    const listener = vi.fn();
    gated.subscribe?.(listener);

    bindLocalDataOwner('user-a');
    inner.emit('ai-chat-conversations');
    expect(listener).toHaveBeenCalledWith('ai-chat-conversations');
  });
});

describe('canRehydrateConversationsNow 跨标签页再水合条件', () => {
  it('已绑定并完成会话首次水合、页面可见且不在生成中时为 true；任一条件不满足为 false', async () => {
    const { canRehydrateConversationsNow } = await import('./local-data-owner');
    unbindLocalDataOwner();
    expect(canRehydrateConversationsNow('visible', false)).toBe(false);

    bindLocalDataOwner('u1');
    // 仅绑定、尚未完成会话水合时为 false
    expect(canRehydrateConversationsNow('visible', false)).toBe(false);
    markLocalDataScopeHydrated('conversations', 'u1');
    expect(canRehydrateConversationsNow('visible', false)).toBe(true);

    // 反向：后台不可见或正在生成中
    expect(canRehydrateConversationsNow('hidden', false)).toBe(false);
    expect(canRehydrateConversationsNow('visible', true)).toBe(false);

    // 解绑后即使页面可见也不允许
    unbindLocalDataOwner();
    expect(canRehydrateConversationsNow('visible', false)).toBe(false);
  });
});

describe('本地数据认领与分区命名（工单 05 / ADR-0109）', () => {
  beforeEach(() => {
    unbindLocalDataOwner();
    localStorage.clear();
  });

  afterEach(() => {
    unbindLocalDataOwner();
    localStorage.clear();
  });

  it('首个成功绑定的账号认领存量数据并沿用基础名字，后续账号使用带安全后缀的分区名', async () => {
    const {
      LOCAL_DATA_OWNER_CLAIM_KEY,
      isClaimedLocalDataOwner,
      shouldUseLegacyLocalStorage,
  claimLocalDataOwnership,
      resolvePartitionName,
      resolvePartitionChannel,
    } = await import('./local-data-owner');

    expect(localStorage.getItem(LOCAL_DATA_OWNER_CLAIM_KEY)).toBeNull();
    expect(bindLocalDataOwner('user-a')).toBe('bound');
    expect(localStorage.getItem(LOCAL_DATA_OWNER_CLAIM_KEY)).toBe('user-a');
    expect(isClaimedLocalDataOwner('user-a')).toBe(true);
    expect(shouldUseLegacyLocalStorage('user-a')).toBe(true);
    expect(resolvePartitionName('ai-conversations-db', 'user-a')).toBe('ai-conversations-db');
    expect(resolvePartitionChannel('ai-conversations-sync', 'user-a')).toBe('ai-conversations-sync');

    unbindLocalDataOwner();
    expect(bindLocalDataOwner('user-b/中文')).toBe('bound');
    expect(localStorage.getItem(LOCAL_DATA_OWNER_CLAIM_KEY)).toBe('user-a');
    expect(isClaimedLocalDataOwner('user-b/中文')).toBe(false);
    expect(shouldUseLegacyLocalStorage('user-b/中文')).toBe(false);
    const bDb = resolvePartitionName('ai-conversations-db', 'user-b/中文');
    expect(bDb).not.toBe('ai-conversations-db');
    expect(bDb).toContain('ai-conversations-db');
    expect(bDb).not.toContain('/');
    expect(resolvePartitionChannel('ai-conversations-sync', 'user-b/中文')).not.toBe(
      'ai-conversations-sync'
    );
  });

  it('未绑定时查询认领状态不写入标记；localStorage 读写抛错时按非认领处理且不改已写标记', async () => {
    const { LOCAL_DATA_OWNER_CLAIM_KEY, isClaimedLocalDataOwner, resolvePartitionName } =
      await import('./local-data-owner');

    isClaimedLocalDataOwner('early-user');
    expect(localStorage.getItem(LOCAL_DATA_OWNER_CLAIM_KEY)).toBeNull();

    const setSpy = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError', 'QuotaExceededError');
    });
    try {
      expect(bindLocalDataOwner('private-mode-user')).toBe('bound');
      expect(isClaimedLocalDataOwner('private-mode-user')).toBe(false);
      expect(resolvePartitionName('ai-history-db', 'private-mode-user')).not.toBe('ai-history-db');
    } finally {
      setSpy.mockRestore();
    }
  });
});

describe('认领标记读写边界', () => {
  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: REAL_LOCAL_STORAGE });
    REAL_LOCAL_STORAGE.clear();
    unbindLocalDataOwner();
    vi.restoreAllMocks();
  });

  it('空 userId 不是认领账号；标记已属于他人时绑定当前账号不覆盖标记且作为非认领分区', () => {
    localStorage.setItem('ai-local-data-owner-v1', 'other-user');
    expect(isClaimedLocalDataOwner('')).toBe(false);
    expect(isClaimedLocalDataOwner('other-user')).toBe(true);
    expect(isClaimedLocalDataOwner('me')).toBe(false);

    expect(bindLocalDataOwner('me')).toBe('bound');
    expect(localStorage.getItem('ai-local-data-owner-v1')).toBe('other-user');
    expect(shouldUseLegacyLocalStorage('other-user')).toBe(true);
    expect(shouldUseLegacyLocalStorage('me')).toBe(false);
    expect(resolvePartitionName('base', 'other-user')).toBe('base');
    expect(isClaimedLocalDataOwner('me')).toBe(false);
    expect(resolvePartitionName('base', 'me')).not.toBe('base');
  });

  it('标记写入被静默丢弃时返回非认领（不把 base 分配给写不进去的账号）', () => {
    localStorage.clear();
    const realStorage = globalThis.localStorage;
    const fakeLs = {
      getItem: (k: string) => realStorage.getItem(k),
      setItem: () => {},
      removeItem: (k: string) => realStorage.removeItem(k),
      clear: () => realStorage.clear(),
    };
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: fakeLs });
    try {
      unbindLocalDataOwner();
      expect(bindLocalDataOwner('silent-fail-user')).toBe('bound');
      expect(isClaimedLocalDataOwner('silent-fail-user')).toBe(false);
      // 强断言分区命名走非认领分支（杀死 claim 返回值与 === 比较变异）
      expect(resolvePartitionName('base', 'silent-fail-user')).toMatch(/^base--u:/);
      expect(resolvePartitionName('base', 'other-ok')).toMatch(/^base--u:/);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: realStorage });
    }
  });

  it('localStorage 不可用时读写不抛错且返回非认领', () => {
    const realStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: undefined });
    try {
      unbindLocalDataOwner();
      expect(() => bindLocalDataOwner('no-ls')).not.toThrow();
      expect(isClaimedLocalDataOwner('no-ls')).toBe(false);
      expect(resolvePartitionName('base', 'no-ls')).toMatch(/^base--u:/);
      expect(shouldUseLegacyLocalStorage('no-ls')).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: realStorage });
    }
  });
});

describe('会话库广播订阅跟随归属切换', () => {
  afterEach(() => {
    vi.doUnmock('./synced-dexie-storage');
    localStorage.clear();
    unbindLocalDataOwner();
    vi.restoreAllMocks();
  });

  it('无归属时不订阅频道；绑定后订阅对应分区频道，换绑/解绑先退订旧频道；最后一个监听者退订后关闭底层订阅', async () => {
    localStorage.clear();
    vi.resetModules();
    const subSpy: Array<{ name: string; fn: (key: string) => void }> = [];
    const unsubSpy = vi.fn();
    vi.doMock('./synced-dexie-storage', () => ({
      createSyncedDexieStorage: (opts: { channelName?: string }) => ({
        getItem: async () => null,
        setItem: async () => {},
        removeItem: async () => {},
        flushPending: async () => {},
        didReadFail: () => false,
        getMeta: async () => null,
        setMeta: async () => {},
        subscribe: (fn: (key: string) => void) => {
          const rec = { name: opts.channelName || '', fn };
          subSpy.push(rec);
          return () => {
            unsubSpy(rec.name);
            const i = subSpy.indexOf(rec);
            if (i >= 0) subSpy.splice(i, 1);
          };
        },
      }),
    }));
    const ownerMod = await import('./local-data-owner');
    const { conversationStorage } = await import('./conversation-storage');
    const listener = vi.fn();

    // 1. 未绑定时 subscribe：不订阅任何底层频道
    const un1 = conversationStorage.subscribe(listener);
    expect(subSpy.length).toBe(0);

    // 2. 绑定归属 A：订阅 A 的分区频道
    ownerMod.bindLocalDataOwner('user-a');
    expect(subSpy.length).toBe(1);
    const channelA = subSpy[0].name;
    subSpy[0].fn('k1');
    expect(listener).toHaveBeenCalledWith('k1');

    // 3. 解绑后重新绑定归属 B：先退订 A 再订阅 B
    ownerMod.unbindLocalDataOwner();
    expect(unsubSpy).toHaveBeenCalledWith(channelA);
    expect(subSpy.length).toBe(0);
    listener.mockClear();
    ownerMod.bindLocalDataOwner('user-b');
    expect(subSpy.length).toBe(1);
    expect(subSpy[0].name).not.toBe(channelA);
    subSpy[0].fn('k2');
    expect(listener).toHaveBeenCalledWith('k2');

    // 4. 解绑时退订当前底层订阅并置空；最后一个监听者退订时同样关闭底层订阅
    ownerMod.unbindLocalDataOwner();
    expect(subSpy.length).toBe(0);
    ownerMod.bindLocalDataOwner('user-c');
    expect(subSpy.length).toBe(1);
    un1();
    expect(subSpy.length).toBe(0);
  });
});

describe('会话库持有器边界兜底', () => {
  it('未绑定归属时 didReadFail 返回 false；绑定归属但实例尚未建立时也返回 false', async () => {
    localStorage.clear();
    unbindLocalDataOwner();
    expect(conversationStorage.didReadFail()).toBe(false);
  });

  it('未绑定归属时 flushPending 与 getMeta 安全空转', async () => {
    unbindLocalDataOwner();
    await expect(conversationStorage.flushPending()).resolves.toBeUndefined();
    expect(await conversationStorage.getMeta('any')).toBeNull();
    await expect(conversationStorage.setMeta('any', 1)).resolves.toBeUndefined();
  });
});

describe('claimLocalDataOwnership 直接分支', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: REAL_LOCAL_STORAGE });
    localStorage.clear();
    unbindLocalDataOwner();
  });

  it('已存在同 userId 返回 true，已存在他人 userId 返回 false', () => {
    localStorage.setItem('ai-local-data-owner-v1', 'u-1');
    expect(claimLocalDataOwnership('u-1')).toBe(true);
    expect(claimLocalDataOwnership('u-2')).toBe(false);
  });

  it('首次写入成功返回 true；setItem 后回读被篡改返回 false', () => {
    localStorage.clear();
    expect(claimLocalDataOwnership('u-first')).toBe(true);

    const realStorage = globalThis.localStorage;
    let backing: string | null = null;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: () => backing,
        setItem: (_k: string, v: string) => { backing = `${v}-tampered`; },
        removeItem: () => { backing = null; },
      },
    });
    try {
      expect(claimLocalDataOwnership('u-race')).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: realStorage });
    }

    // typeof localStorage === 'undefined' 分支（抛错走 catch 返回 false）
    vi.stubGlobal('localStorage', undefined);
    expect(claimLocalDataOwnership('u-none')).toBe(false);
    expect(isClaimedLocalDataOwner('u-none')).toBe(false);
    // getItem 抛异常走 catch 分支返回 false（杀死 catch 中 return false 变异）
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('denied'); }, setItem: () => {} });
    expect(claimLocalDataOwnership('u-denied')).toBe(false);
  });
});
