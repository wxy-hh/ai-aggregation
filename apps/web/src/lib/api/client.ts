import { getPendingAuthBootstrap, useAuthStore } from '@/stores/auth-store';
import { buildLoginRedirectPath, isAuthFlowPath } from '@/lib/auth/route-policy';
import { dispatchQuotaExhausted } from './quota-events';

const QUOTA_EXHAUSTED_CODES = new Set(['QUOTA_INSUFFICIENT', 'QUOTA_LIMIT_REACHED']);

/** 从 Zustand store 读取当前 Access Token（非 React 环境可用） */
export function getAccessToken(): string | null {
  return useAuthStore.getState().accessToken;
}

/**
 * 构建带 Authorization 的请求头（保留供表单流/旧调用方兼容）。
 * - contentType 不传时默认 application/json
 * - contentType 传 null 时不设 Content-Type（用于 FormData 上传）
 */
export function authHeaders(init?: HeadersInit, contentType?: string | null): HeadersInit {
  const token = getAccessToken();
  const headers: Record<string, string> = {};

  if (init) {
    for (const [k, v] of Object.entries(init)) {
      headers[k] = v as string;
    }
  }

  const ct = contentType === undefined ? 'application/json' : contentType;
  if (ct && !headers['Content-Type']) {
    headers['Content-Type'] = ct;
  }

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  return headers;
}

/** 构建请求头，自动附加 Bearer token，FormData 时不设 Content-Type */
function buildRequestHeaders(explicitHeaders?: HeadersInit): Headers {
  const headers = new Headers(explicitHeaders ?? {});

  // 如果外部已传 Authorization 则保留，否则用 store 中的 token
  if (!headers.has('Authorization')) {
    const token = getAccessToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  }

  return headers;
}

async function waitForInFlightBootstrap(): Promise<void> {
  const pending = getPendingAuthBootstrap?.();
  if (pending) {
    await pending;
  }
}

function redirectToLoginPreservingIntent(): void {
  if (typeof window === 'undefined') return;
  const pathname = window.location.pathname || '';
  if (isAuthFlowPath(pathname)) return;
  const currentPath = `${pathname}${window.location.search || ''}`;
  window.location.href = buildLoginRedirectPath(currentPath);
}

/**
 * 纯 HTTP 层：带 Authorization 的 fetch 封装。
 *
 * - 若发出时存在在途认证引导（getPendingAuthBootstrap），先等待引导完成再附带凭证发出，消灭首屏盲发 401
 * - 遇到 401 时复用 auth-store 引导或单飞刷新机制重试一次
 * - 仅当刷新确认会话已失效/账号被停用（unauthorized / forbidden）时清空状态并保留来源意图回跳登录页；
 *   遇到网络抖动或 5xx 瞬态故障时绝不误登出
 */
export async function rawAuthFetch(url: string, options?: RequestInit): Promise<Response> {
  const explicitAuth =
    options?.headers instanceof Headers
      ? options.headers.has('Authorization')
      : Boolean(
          options?.headers &&
            Object.keys(options.headers).some((k) => k.toLowerCase() === 'authorization')
        );

  if (!explicitAuth) {
    await waitForInFlightBootstrap();
  }

  const sentToken = getAccessToken();
  const headers = buildRequestHeaders(options?.headers);
  const isFormData = options?.body instanceof FormData;

  if (!isFormData && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(url, {
    ...options,
    headers,
  });

  if (response.status !== 401) {
    return response;
  }

  // 若发出前引导尚未开始或仍在途，先等待完成（复用 store 单飞引导）
  const store = useAuthStore.getState();
  if (store.status === 'bootstrapping') {
    await store.initialize();
  } else {
    await waitForInFlightBootstrap();
  }

  // 检查在途引导或并发请求是否已经换回了新凭证
  const latestToken = getAccessToken();
  if (latestToken && latestToken !== sentToken) {
    headers.set('Authorization', `Bearer ${latestToken}`);
    return fetch(url, {
      ...options,
      headers,
    });
  }

  // 401：走 auth-store 单飞刷新与结构化错误分级
  const refreshResult = await useAuthStore.getState().refreshSession();

  if (!refreshResult.ok) {
    if (refreshResult.reason === 'unauthorized' || refreshResult.reason === 'forbidden') {
      useAuthStore.getState().expireSession();
      redirectToLoginPreservingIntent();
    }
    return response;
  }

  headers.set('Authorization', `Bearer ${refreshResult.accessToken}`);
  return fetch(url, {
    ...options,
    headers,
  });
}

/**
 * 业务层包装：在 rawAuthFetch 基础上统一处理额度耗尽事件。
 * 所有需要自动刷新 token 的客户端请求都应使用此函数。
 */
export async function authFetch(url: string, options?: RequestInit): Promise<Response> {
  const response = await rawAuthFetch(url, options);

  // 额度耗尽：触发全局事件让弹框显示
  if (response.status === 402 || response.status === 429) {
    try {
      const cloned = response.clone();
      const data = await cloned.json();
      if (QUOTA_EXHAUSTED_CODES.has(data?.code)) {
        dispatchQuotaExhausted();
      }
    } catch {
      // 忽略非 JSON 响应体
    }
  }

  return response;
}

/** 规范别名导出：对齐全站 fetchWithAuth 命名 */
export const fetchWithAuth = authFetch;
