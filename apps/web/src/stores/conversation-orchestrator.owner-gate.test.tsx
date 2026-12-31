import 'fake-indexeddb/auto';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatHistoryItem } from '@/types/history';

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), info: vi.fn() },
}));

import { OrchestratorEffect, conversationOrchestrator } from './conversation-orchestrator';
import { useConversationsStore } from './conversations-store';
import { useHistoryStore } from './history-store';
import { useRelayStore } from './relay-store';
import { useAuthStore } from './auth-store';
import { useChatStore } from './chat-store';
import { conversationStorage } from '@/lib/storage/conversation-storage';
import { hydrateScopedStoresForUser } from '@/lib/storage/hydrate-scoped-stores';
import {
  getBoundLocalDataOwner,
  unbindLocalDataOwner,
} from '@/lib/storage/local-data-owner';

const AUTH_INITIAL = useAuthStore.getState();

function seedIndexedDb(
  dbName: string,
  storeName: string,
  id: string,
  value: string
): Promise<void> {
  return new Promise((resolve, reject) => {
    const openReq = indexedDB.open(dbName);
    openReq.onupgradeneeded = () => {
      const db = openReq.result;
      if (!db.objectStoreNames.contains(storeName)) {
        db.createObjectStore(storeName, { keyPath: 'id' });
      }
    };
    openReq.onsuccess = () => {
      const db = openReq.result;
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put({ id, value });
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
    openReq.onerror = () => reject(openReq.error);
  });
}

const archivedChat: ChatHistoryItem = {
  id: 'hist-owner-gate-1',
  type: 'chat',
  title: '归属前历史里的对话',
  preview: '你好',
  date: '今天',
  messages: [{ role: 'user', content: '你好' }],
  provider: 'xunfei',
  model: 'lite',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
};

describe('OrchestratorEffect 按归属门控水合与恢复', () => {
  beforeEach(() => {
    cleanup();
    unbindLocalDataOwner();
    useAuthStore.setState({
      user: null,
      accessToken: null,
      status: 'bootstrapping',
      isAuthenticated: false,
      ownerUserId: null,
      identityChangeReason: null,
    });
  });

  afterEach(() => {
    cleanup();
    unbindLocalDataOwner();
    useAuthStore.setState({
      user: AUTH_INITIAL.user,
      accessToken: AUTH_INITIAL.accessToken,
      status: 'bootstrapping',
      isAuthenticated: false,
      ownerUserId: null,
      identityChangeReason: null,
    });
    vi.restoreAllMocks();
  });

  it('未登录 / 认证未完成时挂载不读库、不恢复、不订阅广播触发再水合', async () => {
    const getMetaSpy = vi.spyOn(conversationStorage, 'getMeta');
    const rehydrateSpy = vi.spyOn(useConversationsStore.persist, 'rehydrate');
    const initSpy = vi
      .spyOn(conversationOrchestrator, 'initializeOnce')
      .mockImplementation(() => {});

    render(<OrchestratorEffect />);

    // 模拟认证结论落定但未登录
    act(() => {
      useAuthStore.setState({ status: 'ready', isAuthenticated: false });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });

    expect(useConversationsStore.persist.hasHydrated()).toBe(false);
    expect(useHistoryStore.persist.hasHydrated()).toBe(false);
    expect(useRelayStore.persist.hasHydrated()).toBe(false);
    expect(rehydrateSpy).not.toHaveBeenCalled();
    expect(initSpy).not.toHaveBeenCalled();
    expect(getMetaSpy).not.toHaveBeenCalled();
    expect(getBoundLocalDataOwner()).toBeNull();
  });

  it('认证完成且归属确定后完成三个 store 水合，再触发一次 initializeOnce 与历史回填；归属未知期广播不触发再水合', async () => {
    await seedIndexedDb(
      'ai-history-db',
      'kv',
      'ai-history-store',
      JSON.stringify({ state: { items: [archivedChat] }, version: 0 })
    );
    await conversationStorage.setMeta('history-recovery-v1', null);

    const initSpy = vi
      .spyOn(conversationOrchestrator, 'initializeOnce')
      .mockImplementation(() => {});
    const convRehydrateSpy = vi.spyOn(useConversationsStore.persist, 'rehydrate');

    const { unmount } = render(<OrchestratorEffect />);

    // 登录页阶段（未认证）：即使外部模拟广播也不触发恢复或读库
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    expect(convRehydrateSpy).not.toHaveBeenCalled();

    // 用户在登录页完成登录
    act(() => {
      useAuthStore.setState({
        user: { id: 'owner-1', username: 'u1' } as never,
        accessToken: 'token',
        status: 'ready',
        isAuthenticated: true,
        ownerUserId: 'owner-1',
      });
    });

    await vi.waitFor(() => {
      expect(useConversationsStore.persist.hasHydrated()).toBe(true);
      expect(useHistoryStore.persist.hasHydrated()).toBe(true);
      expect(useRelayStore.persist.hasHydrated()).toBe(true);
      expect(useConversationsStore.getState().isLoaded).toBe(true);
    });

    await vi.waitFor(() => {
      expect(initSpy).toHaveBeenCalledTimes(1);
    });
    // 历史回填必须读到已水合的 history-store 归档，并导入到会话库
    await vi.waitFor(() => {
      expect(
        useConversationsStore.getState().conversations.map((c) => c.id)
      ).toContain('hist-owner-gate-1');
    });

    // 同归属重复 setState 不重复恢复
    act(() => {
      useAuthStore.setState({ accessToken: 'token-refreshed' });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(initSpy).toHaveBeenCalledTimes(1);

    unmount();
  });

  it('跨标签页广播：未绑定归属时不触发 rehydrate，绑定归属并完成水合后才由广播触发再水合', async () => {
    // 先完成归属绑定与初始水合，再挂载组件，排除组件首个 effect 的水合调用混入计数
    const { hydrateScopedStoresForUser } = await import('@/lib/storage/hydrate-scoped-stores');
    await act(async () => {
      useAuthStore.setState({
        user: { id: 'owner-sync', username: 'u2' } as never,
        accessToken: 'token',
        status: 'ready',
        isAuthenticated: true,
        ownerUserId: 'owner-sync',
      });
      await hydrateScopedStoresForUser('owner-sync');
    });
    const convRehydrateSpy = vi.spyOn(useConversationsStore.persist, 'rehydrate');
    let broadcastListener: ((key: string) => void) | null = null;
    vi.spyOn(conversationStorage, 'subscribe').mockImplementation((listener) => {
      broadcastListener = listener;
      return () => {
        broadcastListener = null;
      };
    });

    const { unmount } = render(<OrchestratorEffect />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(broadcastListener).not.toBeNull();
    convRehydrateSpy.mockClear();

    // 1. 已绑定且可见时收到远端广播：防抖后仅因广播触发 1 次 rehydrate
    act(() => {
      broadcastListener?.('ai-chat-conversations');
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(convRehydrateSpy).toHaveBeenCalledTimes(1);

    // 2. 解绑后收到广播：不触发 rehydrate
    convRehydrateSpy.mockClear();
    unbindLocalDataOwner();
    act(() => {
      broadcastListener?.('ai-chat-conversations');
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(convRehydrateSpy).not.toHaveBeenCalled();

    unmount();
  });

  it('已绑定归属 A 后认证归属突变为 B：先解绑停止写入且不再触发再水合', async () => {
    act(() => {
      useAuthStore.setState({
        user: { id: 'owner-A', username: 'a' } as never,
        accessToken: 'token-a',
        status: 'ready',
        isAuthenticated: true,
        ownerUserId: 'owner-A',
      });
    });
    render(<OrchestratorEffect />);
    await vi.waitFor(() => {
      expect(getBoundLocalDataOwner()).toBe('owner-A');
      expect(useConversationsStore.persist.hasHydrated()).toBe(true);
    });

    // 换号（未整页跳转的模拟）：ownerUserId 与 user.id 同时变成 B
    act(() => {
      useAuthStore.setState({
        user: { id: 'owner-B', username: 'b' } as never,
        ownerUserId: 'owner-B',
      });
    });
    await vi.waitFor(() => {
      expect(getBoundLocalDataOwner()).toBeNull();
    });

    const before = await conversationStorage.getItem('ai-chat-conversations');
    expect(before).toBeNull(); // 解绑后 getItem 也被门闩拦截
    useConversationsStore.getState().createConversation('xunfei', 'lite');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(getBoundLocalDataOwner()).toBeNull();
  });
});

describe('OrchestratorEffect 归属解析与取消守卫', () => {
  it('isAuthenticated 为 true 但 status 非 ready（bootstrapping）时不绑定归属也不水合', async () => {
    const rehydrateSpy = vi.spyOn(useConversationsStore.persist, 'rehydrate');
    render(<OrchestratorEffect />);

    await act(async () => {
      useAuthStore.setState({
        status: 'bootstrapping',
        isAuthenticated: true,
        ownerUserId: 'owner-boot',
      });
      await new Promise((r) => setTimeout(r, 50));
    });

    expect(getBoundLocalDataOwner()).toBeNull();
    expect(rehydrateSpy).not.toHaveBeenCalled();
  });

  it('已绑定归属 A 时归属突变为 null（登出但未跳转前）立即解绑停止写入', async () => {
    render(<OrchestratorEffect />);
    await act(async () => {
      useAuthStore.setState({
        status: 'ready',
        isAuthenticated: true,
        ownerUserId: 'owner-a',
      });
      await new Promise((r) => setTimeout(r, 150));
    });
    expect(getBoundLocalDataOwner()).toBe('owner-a');

    await act(async () => {
      useAuthStore.setState({ status: 'ready', isAuthenticated: false, ownerUserId: null });
      await new Promise((r) => setTimeout(r, 50));
    });

    expect(getBoundLocalDataOwner()).toBeNull();
  });
});

describe('OrchestratorEffect 异步取消与未就绪守卫', () => {
  it('水合在途期间组件卸载，resolve 后不执行刷新恢复与历史回填', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const rehydrateSpy = vi
      .spyOn(useConversationsStore.persist, 'rehydrate')
      .mockImplementation(async () => { await gate; });
    const initSpy = vi.spyOn(conversationOrchestrator, 'initializeOnce');

    const { unmount } = render(<OrchestratorEffect />);
    await act(async () => {
      useAuthStore.setState({ status: 'ready', isAuthenticated: true, ownerUserId: 'owner-slow' });
      await Promise.resolve();
    });
    unmount();
    await act(async () => {
      release();
      await gate;
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(rehydrateSpy).toHaveBeenCalled();
    expect(initSpy).not.toHaveBeenCalled();
  });
});

