'use client';

import { create } from 'zustand';
import {
  AuthApiError,
  authApi,
  type AuthUser,
  type RegisterPayload,
} from '@/lib/api/auth';

/**
 * 认证引导（bootstrap）状态。只有两态、且单向迁移：
 * - `bootstrapping`：尚未取得服务端明确结论，不能当成"未登录"；
 * - `ready`：已有结论，此时 `isAuthenticated` 才可信。
 */
export type AuthStatus = 'bootstrapping' | 'ready';

export type RefreshSessionResult =
  | { ok: true; accessToken: string; user: AuthUser | null }
  | { ok: false; reason: 'unauthorized' | 'forbidden' | 'transient'; message?: string };

interface AuthState {
  user: AuthUser | null;
  accessToken: string | null;
  status: AuthStatus;
  isAuthenticated: boolean;

  login: (username: string, password: string) => Promise<void>;
  register: (payload: RegisterPayload) => Promise<void>;
  logout: () => Promise<void>;
  expireSession: () => void;
  refreshSession: () => Promise<RefreshSessionResult>;
  refreshAccessToken: () => Promise<string | null>;
  fetchUser: () => Promise<void>;
  initialize: (options?: { skipRemoteCheck?: boolean }) => Promise<void>;
}

const LEGACY_AUTH_STORAGE_KEY = 'ai-app-auth';
const AUTH_BROADCAST_CHANNEL = 'ai-aggregation-auth-sync';
const TOKEN_REFRESH_LEAD_SECONDS = 30;

type AuthSyncMessage =
  | { type: 'LOGOUT' }
  | { type: 'SESSION_ACTIVE'; userId: string };

function cleanupLegacyStorage() {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage?.removeItem?.(LEGACY_AUTH_STORAGE_KEY);
  } catch {
    // 忽略存储清理异常
  }
}

function createAuthChannel(): BroadcastChannel | null {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      return new BroadcastChannel(AUTH_BROADCAST_CHANNEL);
    }
  } catch {
    // 忽略不支持广播的环境
  }
  return null;
}

/** 仅解析 JWT 的 exp 声明用于判断是否临期（安全校验由服务端负责） */
function isTokenExpiringSoon(token: string, leadSeconds = TOKEN_REFRESH_LEAD_SECONDS): boolean {
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[1]) return true;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json =
      typeof atob === 'function'
        ? atob(base64)
        : Buffer.from(base64, 'base64').toString('utf8');
    const payload = JSON.parse(json) as { exp?: number };
    if (typeof payload.exp !== 'number') return false;
    return payload.exp <= Math.floor(Date.now() / 1000) + leadSeconds;
  } catch {
    return true;
  }
}

// 模块级在途引导 Promise，供请求层在首屏等待引导结论
let initializePromise: Promise<void> | null = null;

/**
 * 在途的认证引导（没有在途引导时为 null）。
 */
export function getPendingAuthBootstrap(): Promise<void> | null {
  return initializePromise;
}

/**
 * 创建客户端认证会话深模块。
 *
 * 设计约束（遵循 ADR-0007 与 ADR-0091）：
 * - 内存状态为唯一前端真相源，彻底移除 localStorage 认证持久化
 * - `login` / `register` 成功后原子置 `status = 'ready'`，杜绝跳转后重复引导
 * - 刷新失败时严格区分「确定失效（401/403）」与「瞬态故障（超时/断网/5xx）」，瞬态故障不踢人
 * - 通过 BroadcastChannel 同步跨标签页登出与登录状态
 */
export function createAuthStore(options?: { enableCrossTabSync?: boolean }) {
  let refreshInFlight: Promise<RefreshSessionResult> | null = null;
  let hasInitialized = false;
  const enableCrossTabSync =
    options?.enableCrossTabSync === undefined ? true : options.enableCrossTabSync;
  const channel = enableCrossTabSync ? createAuthChannel() : null;

  const broadcast = (message: AuthSyncMessage) => {
    try {
      channel?.postMessage(message);
    } catch {
      // 忽略广播发送失败
    }
  };

  const store = create<AuthState>()((set, get) => {
    const clearClientSession = (nextStatus: AuthStatus = 'ready') => {
      hasInitialized = true;
      set({
        user: null,
        accessToken: null,
        isAuthenticated: false,
        status: nextStatus,
      });
      cleanupLegacyStorage();
    };

    const invalidateAndBroadcastIfActive = () => {
      const hadSession = get().isAuthenticated || Boolean(get().accessToken);
      clearClientSession('ready');
      if (hadSession) {
        broadcast({ type: 'LOGOUT' });
      }
    };

    const runRefreshSession = async (): Promise<RefreshSessionResult> => {
      if (!refreshInFlight) {
        refreshInFlight = (async (): Promise<RefreshSessionResult> => {
          try {
            const res = await authApi.refresh();
            const accessToken = res.data?.accessToken;
            const user = res.data?.user ?? null;

            if (!accessToken) {
              invalidateAndBroadcastIfActive();
              return { ok: false, reason: 'unauthorized', message: '刷新未返回访问令牌' };
            }

            set((prev) => ({
              accessToken,
              user: user ?? prev.user,
              isAuthenticated: true,
            }));
            return { ok: true, accessToken, user };
          } catch (error) {
            if (error instanceof AuthApiError) {
              if (error.kind === 'forbidden') {
                invalidateAndBroadcastIfActive();
                return { ok: false, reason: 'forbidden', message: error.message };
              }
              if (error.kind === 'unauthorized') {
                invalidateAndBroadcastIfActive();
                return { ok: false, reason: 'unauthorized', message: error.message };
              }
              return { ok: false, reason: 'transient', message: error.message };
            }
            return {
              ok: false,
              reason: 'transient',
              message: error instanceof Error ? error.message : '网络异常',
            };
          }
        })().finally(() => {
          refreshInFlight = null;
        });
      }

      return refreshInFlight;
    };

    return {
      user: null,
      accessToken: null,
      status: 'bootstrapping',
      isAuthenticated: false,

      login: async (username, password) => {
        const res = await authApi.login(username, password);

        if (!res.success || !res.data?.user || !res.data?.accessToken) {
          throw new Error(res.error || '登录失败');
        }

        // 原子收敛：登录成功即拥有完整 User 与最新凭证，无需再次引导刷新
        hasInitialized = true;
        cleanupLegacyStorage();
        set({
          user: res.data.user,
          accessToken: res.data.accessToken,
          isAuthenticated: true,
          status: 'ready',
        });
        broadcast({ type: 'SESSION_ACTIVE', userId: res.data.user.id });
      },

      register: async (payload) => {
        const res = await authApi.register(payload);

        if (!res.success || !res.data?.user || !res.data?.accessToken) {
          throw new Error(res.error || '注册失败');
        }

        hasInitialized = true;
        cleanupLegacyStorage();
        set({
          user: res.data.user,
          accessToken: res.data.accessToken,
          isAuthenticated: true,
          status: 'ready',
        });
        broadcast({ type: 'SESSION_ACTIVE', userId: res.data.user.id });
      },

      expireSession: invalidateAndBroadcastIfActive,

      logout: async () => {
        clearClientSession('ready');
        broadcast({ type: 'LOGOUT' });

        try {
          await authApi.logout();
        } catch {
          // 忽略登出接口失败
        }

        if (typeof window !== 'undefined') {
          window.location.href = '/login?logout=1';
        }
      },

      refreshSession: runRefreshSession,

      refreshAccessToken: async () => {
        const result = await runRefreshSession();
        return result.ok ? result.accessToken : null;
      },

      fetchUser: async () => {
        const currentToken = get().accessToken;

        if (!currentToken) {
          const refreshRes = await runRefreshSession();
          if (!refreshRes.ok) {
            return;
          }
          // 幂等刷新已一步返回最新 User；仅当服务端未附带 user 时才补拉 /me
          if (refreshRes.user) {
            return;
          }
        }

        const activeToken = get().accessToken;
        if (!activeToken) return;

        try {
          const res = await authApi.getMe(activeToken);
          if (res.success && res.data?.user) {
            set({ user: res.data.user, isAuthenticated: true });
          }
        } catch (error) {
          if (error instanceof AuthApiError) {
            if (error.kind === 'forbidden') {
              clearClientSession();
              broadcast({ type: 'LOGOUT' });
              return;
            }
            if (error.kind === 'unauthorized') {
              const retryRefresh = await runRefreshSession();
              if (retryRefresh.ok && !retryRefresh.user) {
                try {
                  const retryMe = await authApi.getMe(retryRefresh.accessToken);
                  if (retryMe.success && retryMe.data?.user) {
                    set({ user: retryMe.data.user, isAuthenticated: true });
                  }
                } catch {
                  // 忽略二次拉取异常，保持刷新所得令牌态
                }
              }
              return;
            }
          }
          // 瞬态网络故障或 5xx 保留当前登录态，不误登出
        }
      },

      initialize: async (initOptions) => {
        if (initOptions?.skipRemoteCheck) {
          clearClientSession('ready');
          return;
        }

        if (hasInitialized && get().status === 'ready') {
          return;
        }

        if (initializePromise) {
          await initializePromise;
          return;
        }

        initializePromise = (async () => {
          cleanupLegacyStorage();
          const result = await runRefreshSession();
          if (result.ok) {
            // 仅当 /refresh 未一并返回 user 时才补拉 /me，常规路径严格 1 RTT 完成引导
            if (!result.user) {
              await get().fetchUser();
            }
          } else if (result.reason === 'transient') {
            // 引导期遇到网络抖动/5xx：标记当前会话未确立但不主动清 Cookie
            set({ user: null, accessToken: null, isAuthenticated: false });
          }
        })()
          .catch((bootstrapError) => {
            console.warn('[auth-store] 认证引导异常:', bootstrapError);
            set({ user: null, accessToken: null, isAuthenticated: false });
          })
          .finally(() => {
            hasInitialized = true;
            set({ status: 'ready' });
            initializePromise = null;
          });

        await initializePromise;
      },
    };
  });

  if (channel) {
    channel.addEventListener('message', (event: MessageEvent<AuthSyncMessage>) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'LOGOUT') {
        hasInitialized = true;
        cleanupLegacyStorage();
        store.setState({
          user: null,
          accessToken: null,
          isAuthenticated: false,
          status: 'ready',
        });
      } else if (msg.type === 'SESSION_ACTIVE') {
        const current = store.getState();
        if (!current.isAuthenticated || current.user?.id !== msg.userId) {
          void store.getState().refreshSession().then((res) => {
            if (res.ok) {
              hasInitialized = true;
              store.setState({ status: 'ready' });
            }
          });
        }
      }
    });
  }

  return store;
}

/** 默认全局 auth store */
export const useAuthStore = createAuthStore();

/**
 * 确保取得可用的短期 Access Token（供 WS 握手、异步非 fetch 通道复用）。
 * - 若仍在引导期，先等待引导结论
 * - 若当前令牌不存在或即将过期，触发单飞刷新
 */
export async function ensureValidAccessToken(): Promise<string | null> {
  const store = useAuthStore.getState();
  if (initializePromise) {
    await initializePromise;
  } else if (store.status === 'bootstrapping') {
    await store.initialize();
  }

  const latest = useAuthStore.getState();
  if (latest.accessToken && !isTokenExpiringSoon(latest.accessToken)) {
    return latest.accessToken;
  }

  const refreshed = await latest.refreshSession();
  return refreshed.ok ? refreshed.accessToken : null;
}

// 仅在本地开发或测试环境向 window 暴露用于状态校验，生产环境严格禁用
if (typeof window !== 'undefined' && process.env.NODE_ENV === 'development') {
  (window as unknown as { __authStore?: typeof useAuthStore }).__authStore = useAuthStore;
}
