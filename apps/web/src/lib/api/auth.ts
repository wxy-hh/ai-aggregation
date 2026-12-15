/** 客户端认证传输适配器（纯 HTTP 层，不依赖 store，避免循环引用） */

export interface AuthUser {
  id: string;
  username: string;
  email: string | null;
  name: string | null;
  avatar: string | null;
  role: string;
  tokens?: number;
  memorySearchEnabled?: boolean;
  emailVerified: string | null;
  createdAt?: string;
}

export type AuthApiErrorKind =
  | 'unauthorized'
  | 'forbidden'
  | 'locked'
  | 'rate_limited'
  | 'transient'
  | 'client_error';

/** 结构化认证传输错误：保留 HTTP 状态码、业务错误码与故障分类 */
export class AuthApiError extends Error {
  public readonly status: number | null;
  public readonly errorCode?: string;
  public readonly kind: AuthApiErrorKind;

  constructor(
    message: string,
    options: {
      status: number | null;
      errorCode?: string;
      kind: AuthApiErrorKind;
    }
  ) {
    super(message);
    this.name = 'AuthApiError';
    this.status = options.status;
    this.errorCode = options.errorCode;
    this.kind = options.kind;
  }
}

interface AuthResponse<T = { user?: AuthUser; accessToken?: string }> {
  success: boolean;
  data?: T;
  error?: string;
  errorCode?: string;
  message?: string;
}

const AUTH_REQUEST_TIMEOUT_MS = 8_000;

function classifyHttpError(status: number): AuthApiErrorKind {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 423) return 'locked';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'transient';
  return 'client_error';
}

async function request<T = AuthResponse>(
  url: string,
  options?: RequestInit
): Promise<T> {
  const controller = new AbortController();
  const callerSignal = options?.signal;
  const forwardAbort = () => controller.abort(callerSignal?.reason);
  let timedOut = false;

  if (callerSignal?.aborted) {
    forwardAbort();
  } else {
    callerSignal?.addEventListener('abort', forwardAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, AUTH_REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      ...options,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...options?.headers },
      signal: controller.signal,
    });

    const data = (await res.json().catch(() => ({}))) as AuthResponse;

    if (!res.ok) {
      throw new AuthApiError(data.error || `请求失败: ${res.status}`, {
        status: res.status,
        errorCode: data.errorCode,
        kind: classifyHttpError(res.status),
      });
    }

    return data as T;
  } catch (error) {
    if (error instanceof AuthApiError) {
      throw error;
    }
    if (timedOut) {
      throw new AuthApiError('网络连接超时，请稍后重试', {
        status: null,
        kind: 'transient',
      });
    }
    // 浏览器主动取消（非超时）与底层网络异常统一归类为瞬态故障，绝不误判为会话失效
    throw new AuthApiError(
      error instanceof Error && error.message ? error.message : '网络请求失败，请稍后重试',
      {
        status: null,
        kind: 'transient',
      }
    );
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', forwardAbort);
  }
}

/** 请求中附带 Access Token */
function bearerHeaders(accessToken: string): HeadersInit {
  return { Authorization: `Bearer ${accessToken}` };
}

export interface RegisterPayload {
  username: string;
  password: string;
  name?: string;
  /** 选填邮箱；填写时必须同时带 emailCode */
  email?: string;
  /** 邮箱验证码（6 位数字） */
  emailCode?: string;
}

export const authApi = {
  async login(username: string, password: string) {
    return request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
  },

  async register(payload: RegisterPayload) {
    return request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async logout() {
    return request('/api/auth/logout', { method: 'POST' });
  },

  async getMe(accessToken: string) {
    return request('/api/auth/me', {
      headers: bearerHeaders(accessToken),
    });
  },

  async refresh() {
    return request<AuthResponse<{ user?: AuthUser; accessToken?: string }>>('/api/auth/refresh', {
      method: 'POST',
    });
  },

  /** 发送邮箱验证码；bind 用途必须附带当前会话 accessToken */
  async sendEmailCode(purpose: 'register' | 'bind', email: string, accessToken?: string) {
    return request('/api/auth/email/send-code', {
      method: 'POST',
      headers: accessToken ? bearerHeaders(accessToken) : undefined,
      body: JSON.stringify({ purpose, email }),
    });
  },

  /** 忘记密码：传用户名或邮箱均可 */
  async forgotPassword(account: string) {
    return request('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ account }),
    });
  },

  async resetPassword(token: string, newPassword: string) {
    return request('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, newPassword }),
    });
  },
};
