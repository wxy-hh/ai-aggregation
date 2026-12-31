'use client';

import { create } from 'zustand';
import {
  AuthApiError,
  authApi,
  type AuthUser,
  type RegisterPayload,
} from '@/lib/api/auth';
import { buildLoginRedirectPath, isAuthFlowPath } from '@/lib/auth/route-policy';
import {
  performIdentityFullPageNavigation,
  writeIdentityChangeNotice,
  type IdentityChangeReason,
} from '@/lib/auth/identity-reload';

/**
 * 认证引导（bootstrap）状态：
 * - `bootstrapping`：尚未取得服务端明确结论，不能当成“未登录”；
 * - `ready`：已有结论，此时 `isAuthenticated` 才可信；
 * - `unverified`：首次核验遇到瞬态故障（5xx/断网/超时等），未确认登录也未确认失效，只能由用户手动重试或跨标签页登录触发重新核验。
 */
export type AuthStatus = 'bootstrapping' | 'ready' | 'unverified';

export type RefreshSessionResult =
  | { ok: true; accessToken: string; user: AuthUser | null }
  | {
      ok: false;
      reason: 'unauthorized' | 'forbidden' | 'transient' | 'stale';
      message?: string;
    };

interface AuthState {
  user: AuthUser | null;
  accessToken: string | null;
  status: AuthStatus;
  isAuthenticated: boolean;
  /** 会话代次：登出、会话失效、换人或收到跨标签页登出/换号时递增，同账号续期不变 */
  sessionEpoch: number;
  /** 页面归属：本页生命周期内第一个成功认证的身份，一旦建立不再改变 */
  ownerUserId: string | null;
  /** 已触发的身份变化整页跳转原因（供守卫抑制客户端 router.replace 抢占） */
  identityChangeReason: IdentityChangeReason | null;

  login: (username: string, password: string) => Promise<void>;
  register: (payload: RegisterPayload) => Promise<void>;
  logout: () => Promise<void>;
  expireSession: () => void;
  refreshSession: () => Promise<RefreshSessionResult>;
  refreshAccessToken: () => Promise<string | null>;
  fetchUser: () => Promise<void>;
  initialize: (options?: { skipRemoteCheck?: boolean; force?: boolean }) => Promise<void>;
  /** 待核验状态下由用户手动触发的重新核验入口（复用单飞刷新与引导收口） */
  retryVerification: () => Promise<RefreshSessionResult>;
}

const LEGACY_AUTH_STORAGE_KEY = 'ai-app-auth';
const AUTH_BROADCAST_CHANNEL = 'ai-aggregation-auth-sync';
const TOKEN_REFRESH_LEAD_SECONDS = 30;

/** 已进入身份变化整页跳转流程（或本页主动登出中）则不再重复发起跳转 */
function identityNavigationStartedReason(state: { identityChangeReason: IdentityChangeReason | null }): boolean {
  return state.identityChangeReason !== null;
}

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
 * 注意：仅首屏引导期（bootstrapping）的 Promise 对外暴露给请求层阻塞等待；
 * unverified 期间的手动重试不阻塞无关请求发出后立即返回的 401 处理。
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
  let refreshInFlight: { epoch: number; promise: Promise<RefreshSessionResult> } | null = null;
  let hasInitialized = false;
  const enableCrossTabSync =
    options?.enableCrossTabSync === undefined ? true : options.enableCrossTabSync;
  let triggerIdentityChangeRef: ((reason: 'remote-logout' | 'account-switched') => void) | null = null;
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
      set((prev) => ({
        user: null,
        accessToken: null,
        isAuthenticated: false,
        status: nextStatus,
        sessionEpoch: prev.sessionEpoch + 1,
      }));
      cleanupLegacyStorage();
    };

    /**
     * 统一身份变化整页跳转入口：
     * 仅在本页已有归属（ownerUserId 非空）、未进入本页主动登出且未发起过整页跳转时触发。
     */
    const triggerIdentityChange = (reason: Exclude<IdentityChangeReason, 'local-logout'>): void => {
      if (identityNavigationStartedReason(get())) return;
      if (!get().ownerUserId) return;

      set({ identityChangeReason: reason });

      const pathname = typeof window !== 'undefined' ? window.location.pathname || '' : '';
      const search = typeof window !== 'undefined' ? window.location.search || '' : '';
      let target: string;
      if (reason === 'account-switched') {
        target = '/chat';
      } else if (reason === 'remote-logout') {
        // 广播早于服务端登出完成，落点必须跳过远端探测以免把未吊销 Cookie 会话重新登录
        const returnTo = !isAuthFlowPath(pathname) ? `${pathname}${search}` : '';
        target = returnTo
          ? `/login?logout=1&redirect=${encodeURIComponent(returnTo)}`
          : '/login?logout=1';
      } else {
        // session-expired：携带现有来源意图的登录页
        target = isAuthFlowPath(pathname) ? '/login' : buildLoginRedirectPath(`${pathname}${search}`);
      }

      writeIdentityChangeNotice(reason);
      performIdentityFullPageNavigation(target);
    };

    triggerIdentityChangeRef = triggerIdentityChange;

    /** 校验返回的用户是否属于本页归属；他人时触发换号跳转并返回 false（不写回） */
    const canAdoptUser = (user: AuthUser): boolean => {
      const owner = get().ownerUserId;
      if (owner && owner !== user.id) {
        clearClientSession('ready');
        triggerIdentityChange('account-switched');
        return false;
      }
      return true;
    };

    const invalidateAndBroadcastIfActive = () => {
      const hadSession = get().isAuthenticated || Boolean(get().accessToken);
      clearClientSession('ready');
      if (hadSession) {
        broadcast({ type: 'LOGOUT' });
      }
      triggerIdentityChange('session-expired');
    };

    const runRefreshSession = async (): Promise<RefreshSessionResult> => {
      const startedEpoch = get().sessionEpoch;
      const startedUserId = get().user?.id;
      const isIdentityUnchanged = () =>
        get().sessionEpoch === startedEpoch && get().user?.id === startedUserId;
      if (!refreshInFlight || refreshInFlight.epoch !== startedEpoch) {
        const promise = (async (): Promise<RefreshSessionResult> => {
          try {
            const res = await authApi.refresh();
            // 在途期间身份或代次已变（登出/换人/会话失效），结果作废，不写回也不清会话
            if (!isIdentityUnchanged()) {
              return { ok: false, reason: 'stale' };
            }
            const accessToken = res.data?.accessToken;
            const user = res.data?.user ?? null;

            if (!accessToken) {
              invalidateAndBroadcastIfActive();
              return { ok: false, reason: 'unauthorized', message: '刷新未返回访问令牌' };
            }

            // 第三方登录换人且无广播：刷新返回他人时不写入乙，直接按换账号整页跳转
            if (user && !canAdoptUser(user)) {
              return { ok: false, reason: 'stale' };
            }

            // 已有归属或当前身份时，缺 user 的响应无法确认令牌归属，拒绝写回（首屏无身份时留给 fetchUser 补 /me）
            if (!user && (get().ownerUserId || get().user)) {
              return {
                ok: false,
                reason: 'transient',
                message: '刷新响应未包含用户身份，无法确认会话归属',
              };
            }

            set((prev) => ({
              accessToken,
              user: user ?? prev.user,
              ownerUserId: prev.ownerUserId ?? user?.id ?? null,
              isAuthenticated: true,
              // 任何一次刷新成功都回到 ready（含 unverified 手动重试与运行期刷新）
              status: 'ready',
              sessionEpoch: prev.sessionEpoch,
            }));
            return { ok: true, accessToken, user };
          } catch (error) {
            if (!isIdentityUnchanged()) {
              return { ok: false, reason: 'stale' };
            }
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
          if (refreshInFlight?.promise === promise) {
            refreshInFlight = null;
          }
        });
        refreshInFlight = { epoch: startedEpoch, promise };
      }

      return refreshInFlight.promise;
    };

    return {
      user: null,
      accessToken: null,
      status: 'bootstrapping',
      isAuthenticated: false,
      sessionEpoch: 0,
      ownerUserId: null,
      identityChangeReason: null,

      login: async (username, password) => {
        const res = await authApi.login(username, password);

        if (!res.success || !res.data?.user || !res.data?.accessToken) {
          throw new Error(res.error || '登录失败');
        }

        const nextUser = res.data.user;
        if (!canAdoptUser(nextUser)) return;

        // 原子收敛：登录成功即拥有完整 User 与最新凭证，无需再次引导刷新
        hasInitialized = true;
        cleanupLegacyStorage();
        set((prev) => ({
          user: nextUser,
          accessToken: res.data!.accessToken,
          ownerUserId: prev.ownerUserId ?? nextUser.id,
          isAuthenticated: true,
          status: 'ready',
          sessionEpoch: prev.sessionEpoch + 1,
        }));
        broadcast({ type: 'SESSION_ACTIVE', userId: nextUser.id });
      },

      register: async (payload) => {
        const res = await authApi.register(payload);

        if (!res.success || !res.data?.user || !res.data?.accessToken) {
          throw new Error(res.error || '注册失败');
        }

        const nextUser = res.data.user;
        if (!canAdoptUser(nextUser)) return;

        hasInitialized = true;
        cleanupLegacyStorage();
        set((prev) => ({
          user: nextUser,
          accessToken: res.data!.accessToken,
          ownerUserId: prev.ownerUserId ?? nextUser.id,
          isAuthenticated: true,
          status: 'ready',
          sessionEpoch: prev.sessionEpoch + 1,
        }));
        broadcast({ type: 'SESSION_ACTIVE', userId: nextUser.id });
      },

      expireSession: invalidateAndBroadcastIfActive,

      logout: async () => {
        clearClientSession('ready');
        set({ identityChangeReason: 'local-logout' });
        broadcast({ type: 'LOGOUT' });

        try {
          await authApi.logout();
        } catch {
          // 忽略登出接口失败
        }

        if (typeof window !== 'undefined') {
          performIdentityFullPageNavigation('/login?logout=1');
        }
      },

      refreshSession: runRefreshSession,

      refreshAccessToken: async () => {
        const result = await runRefreshSession();
        return result.ok ? result.accessToken : null;
      },

      fetchUser: async () => {
        const startedEpoch = get().sessionEpoch;
        const currentToken = get().accessToken;

        if (!currentToken) {
          const refreshRes = await runRefreshSession();
          if (!refreshRes.ok || get().sessionEpoch !== startedEpoch) {
            return;
          }
          // 幂等刷新已一步返回最新 User；仅当服务端未附带 user 时才补拉 /me
          if (refreshRes.user) {
            return;
          }
        }

        const activeToken = get().accessToken;
        if (!activeToken || get().sessionEpoch !== startedEpoch) return;

        try {
          const res = await authApi.getMe(activeToken);
          if (get().sessionEpoch !== startedEpoch) return;
          if (res.success && res.data?.user) {
            if (!canAdoptUser(res.data.user)) return;
            const nextUser = res.data.user;
            set((prev) => ({
              user: nextUser,
              ownerUserId: prev.ownerUserId ?? nextUser.id,
              isAuthenticated: true,
            }));
          }
        } catch (error) {
          if (get().sessionEpoch !== startedEpoch) return;
          if (error instanceof AuthApiError) {
            if (error.kind === 'forbidden') {
              clearClientSession();
              broadcast({ type: 'LOGOUT' });
              triggerIdentityChange('session-expired');
              return;
            }
            if (error.kind === 'unauthorized') {
              const retryRefresh = await runRefreshSession();
              if (get().sessionEpoch !== startedEpoch) return;
              if (retryRefresh.ok && !retryRefresh.user) {
                try {
                  const retryMe = await authApi.getMe(retryRefresh.accessToken);
                  if (get().sessionEpoch !== startedEpoch) return;
                  if (retryMe.success && retryMe.data?.user) {
                    if (!canAdoptUser(retryMe.data.user)) return;
                    const nextUser = retryMe.data.user;
                    set((prev) => ({
                      user: nextUser,
                      ownerUserId: prev.ownerUserId ?? nextUser.id,
                      isAuthenticated: true,
                    }));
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

        if (hasInitialized && get().status === 'ready' && !initOptions?.force) {
          return;
        }

        // 待核验状态绝不因组件挂载自动重试，只响应显式 force 或 retryVerification()
        if (get().status === 'unverified' && !initOptions?.force) {
          return;
        }

        if (initializePromise) {
          await initializePromise;
          return;
        }

        const initEpoch = get().sessionEpoch;
        let currentPromise: Promise<void>;
        // 记录发起时的状态，finally 仅在仍处于本轮引导态时落状态，避免覆盖手动登录或跨标签页结论
        initializePromise = (async (): Promise<AuthStatus | null> => {
          cleanupLegacyStorage();
          const result = await runRefreshSession();
          // 引导期间身份或代次已变（例如用户显式登录）：过期结果一律不写状态
          if (get().sessionEpoch !== initEpoch || (!result.ok && result.reason === 'stale')) {
            return null;
          }
          if (result.ok) {
            // 仅当 /refresh 未一并返回 user 时才补拉 /me，常规路径严格 1 RTT 完成引导
            if (!result.user) {
              await get().fetchUser();
            }
            return 'ready';
          }
          if (result.reason === 'transient') {
            // 引导期遇到网络抖动/5xx/超时：进入待核验，保留未登录态但不触发身份变化或失效清理
            set({ user: null, accessToken: null, isAuthenticated: false });
            return 'unverified';
          }
          return 'ready';
        })()
          .then((nextStatus) => {
            hasInitialized = true;
            if (nextStatus) {
              // 若期间已显式登录成功（代次变化已拦截，此处兜底已认证态），不覆盖为未登录/待核验
              if (nextStatus !== 'ready' && get().isAuthenticated) return;
              set({ status: nextStatus });
            }
          })
          .catch((bootstrapError) => {
            if (get().sessionEpoch !== initEpoch) return;
            console.warn('[auth-store] 认证引导异常:', bootstrapError);
            set({ user: null, accessToken: null, isAuthenticated: false, status: 'ready' });
          })
          .finally(() => {
            hasInitialized = true;
            // 兜底：非待核验场景下若状态仍滞留 bootstrapping，收口为 ready（期间已登录则 isAuthenticated 已可信）
            if (get().status === 'bootstrapping') {
              set({ status: 'ready' });
            }
            if (initializePromise === currentPromise) {
              initializePromise = null;
            }
          });

        currentPromise = initializePromise;
        await currentPromise;
      },

      retryVerification: async () => {
        const startedEpoch = get().sessionEpoch;
        // 复用同一轮引导 Promise（并发重复点击合并）；面板按钮在在途期间同时禁用
        await get().initialize({ force: true });
        // 若本轮因过期被丢弃且当前仍处 unverified（未发生登录），保持 unverified
        if (get().sessionEpoch !== startedEpoch) {
          return { ok: false, reason: 'stale' };
        }
        if (get().status === 'ready' && get().isAuthenticated) {
          return { ok: true, accessToken: get().accessToken ?? '', user: get().user };
        }
        if (get().status === 'unverified') {
          return { ok: false, reason: 'transient' };
        }
        return { ok: false, reason: 'unauthorized' };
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
        store.setState((prev) => ({
          user: null,
          accessToken: null,
          isAuthenticated: false,
          status: 'ready',
          sessionEpoch: prev.sessionEpoch + 1,
        }));
        // 本页已有归属时整页跳到跳过远端探测的登录页；无归属（如已在登录页）只清状态
        if (store.getState().ownerUserId) {
          triggerIdentityChangeRef?.('remote-logout');
        }
      } else if (msg.type === 'SESSION_ACTIVE') {
        const current = store.getState();
        // 本页有归属且收到他人登录广播：不等刷新立即整页跳 /chat
        if (current.ownerUserId && current.ownerUserId !== msg.userId) {
          store.setState((prev) => ({ sessionEpoch: prev.sessionEpoch + 1 }));
          triggerIdentityChangeRef?.('account-switched');
          return;
        }
        if (!current.isAuthenticated || current.user?.id !== msg.userId) {
          store.setState((prev) => ({ sessionEpoch: prev.sessionEpoch + 1 }));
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
  const initialState = useAuthStore.getState();
  const initialUserId = initialState.user?.id;
  const initialEpoch = initialState.sessionEpoch;
  if (initializePromise) {
    await initializePromise;
  } else if (initialState.status === 'bootstrapping') {
    await initialState.initialize();
  }

  const isIdentityUnchanged = () => {
    const current = useAuthStore.getState();
    return (
      current.sessionEpoch === initialEpoch &&
      current.user?.id === initialUserId
    );
  };

  if (!isIdentityUnchanged()) return null;

  const latest = useAuthStore.getState();
  // 待核验状态只由用户显式重试触发刷新，后台取令牌不自动发起刷新
  if (latest.status === 'unverified') return null;
  // 已有归属但当前处于未认证态（身份变化处理中）时不再取令牌也不发起刷新
  if (latest.ownerUserId && !latest.isAuthenticated) return null;
  if (latest.accessToken && !isTokenExpiringSoon(latest.accessToken)) {
    return latest.accessToken;
  }

  const refreshed = await latest.refreshSession();
  if (!refreshed.ok || !isIdentityUnchanged()) return null;
  return refreshed.accessToken;
}

// 仅在本地开发或测试环境向 window 暴露用于状态校验，生产环境严格禁用
if (typeof window !== 'undefined' && process.env.NODE_ENV === 'development') {
  (window as unknown as { __authStore?: typeof useAuthStore }).__authStore = useAuthStore;
}
