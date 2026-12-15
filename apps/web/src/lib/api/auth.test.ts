import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthApiError, authApi } from './auth';

describe('认证 API 客户端适配器与错误分类', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('挂起的刷新请求在 8 秒 abort 并抛 transient 类型中文超时错误', async () => {
    vi.useFakeTimers();
    let requestSignal: AbortSignal | null | undefined;
    vi.stubGlobal('fetch', vi.fn((_url: string, options?: RequestInit) => {
      const signal = options?.signal;
      requestSignal = signal;
      return new Promise<Response>((_resolve, reject) => {
        if (signal) signal.addEventListener('abort', () => reject(signal.reason));
      });
    }));

    const outcome = authApi.refresh().then(
      () => ({ kind: 'resolved' }),
      (error: unknown) => ({
        kind: error instanceof AuthApiError ? error.kind : 'other',
        message: error instanceof Error ? error.message : String(error),
      })
    );

    await vi.advanceTimersByTimeAsync(7_999);
    expect(await Promise.race([outcome, Promise.resolve({ kind: 'pending' })])).toEqual({
      kind: 'pending',
    });

    await vi.advanceTimersByTimeAsync(1);
    expect(await Promise.race([outcome, Promise.resolve({ kind: 'pending' })])).toEqual({
      kind: 'transient',
      message: '网络连接超时，请稍后重试',
    });
    expect(requestSignal?.aborted).toBe(true);
  });

  it('准确映射 401/403/423/500/503 HTTP 状态码到结构化 AuthApiError.kind', async () => {
    const cases: Array<[number, AuthApiError['kind'], string]> = [
      [401, 'unauthorized', 'UNAUTHORIZED'],
      [403, 'forbidden', 'FORBIDDEN'],
      [423, 'locked', 'ACCOUNT_LOCKED'],
      [500, 'transient', 'INTERNAL_ERROR'],
      [503, 'transient', 'SERVICE_UNAVAILABLE'],
    ];

    for (const [status, expectedKind, errorCode] of cases) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          new Response(JSON.stringify({ success: false, error: '错误提示', errorCode }), { status })
        )
      );

      await expect(authApi.refresh()).rejects.toMatchObject({
        name: 'AuthApiError',
        status,
        errorCode,
        message: '错误提示',
        kind: expectedKind,
      });
    }

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ success: false }), { status: 500 }))
    );
    await expect(authApi.refresh()).rejects.toMatchObject({
      status: 500,
      kind: 'transient',
      message: '请求失败: 500',
    });
  });

  it('底层 fetch 抛出空消息 Error 时兜底使用中文网络提示', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('');
    }));

    await expect(authApi.refresh()).rejects.toMatchObject({
      name: 'AuthApiError',
      status: null,
      kind: 'transient',
      message: '网络请求失败，请稍后重试',
    });
  });

  it('sendEmailCode 在传入 accessToken 时附带 Bearer 头（用于绑定邮箱发码）', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ success: true, message: 'ok' }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    await authApi.sendEmailCode('bind', 'u@example.com', 'token-xyz');

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/email/send-code',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer token-xyz',
        }),
      })
    );
  });
});
