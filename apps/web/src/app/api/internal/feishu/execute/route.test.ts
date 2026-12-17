import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockStartExecute, MockRejectedError } = vi.hoisted(() => {
  class RejectedErr extends Error {
    constructor(
      public readonly status: number,
      public readonly code: string,
      message: string
    ) {
      super(message);
    }
  }
  return {
    mockStartExecute: vi.fn(),
    MockRejectedError: RejectedErr,
  };
});

vi.mock('../_lib/execute-service', () => ({
  FeishuExecutionRejectedError: MockRejectedError,
  startFeishuInternalExecute: (...args: unknown[]) => mockStartExecute(...args),
}));

import { POST } from './route';

describe('POST /api/internal/feishu/execute 路由校验与错误映射', () => {
  const prevSecret = process.env.INTERNAL_CHANNEL_SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.INTERNAL_CHANNEL_SECRET = 'sec-route-test';
  });

  afterEach(() => {
    if (prevSecret === undefined) {
      delete process.env.INTERNAL_CHANNEL_SECRET;
    } else {
      process.env.INTERNAL_CHANNEL_SECRET = prevSecret;
    }
  });

  it('鉴权拦截：缺少内部密钥配置返回 503，Bearer 不匹配返回 401', async () => {
    delete process.env.INTERNAL_CHANNEL_SECRET;
    const res503 = await POST(
      new Request('http://localhost/api/internal/feishu/execute', {
        method: 'POST',
        body: JSON.stringify({}),
      })
    );
    expect(res503.status).toBe(503);

    process.env.INTERNAL_CHANNEL_SECRET = 'sec-route-test';
    const res401 = await POST(
      new Request('http://localhost/api/internal/feishu/execute', {
        method: 'POST',
        headers: { Authorization: 'Bearer wrong-secret' },
        body: JSON.stringify({}),
      })
    );
    expect(res401.status).toBe(401);
  });

  it('参数校验：非恢复请求空 messages 返回 400；携带 approvalResume 允许空 messages 并透传调用', async () => {
    const res400 = await POST(
      new Request('http://localhost/api/internal/feishu/execute', {
        method: 'POST',
        headers: { Authorization: 'Bearer sec-route-test' },
        body: JSON.stringify({
          userId: 'u1',
          externalChatId: 'oc_1',
          chatType: 'p2p',
          userDisplayText: '空消息',
          messages: [],
        }),
      })
    );
    expect(res400.status).toBe(400);
    expect(mockStartExecute).not.toHaveBeenCalled();

    mockStartExecute.mockResolvedValueOnce(
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode('{"type":"completed"}\n'));
          c.close();
        },
      })
    );

    const res200 = await POST(
      new Request('http://localhost/api/internal/feishu/execute', {
        method: 'POST',
        headers: { Authorization: 'Bearer sec-route-test' },
        body: JSON.stringify({
          userId: 'u1',
          conversationId: 'conv-1',
          externalChatId: 'oc_1',
          chatType: 'p2p',
          userDisplayText: '执行通知',
          approvalScope: 'feishu:conv-1',
          excludeExternalTools: false,
          approvalResume: {
            token: 'tok-1',
            callId: 'call-1',
            toolName: 'wh_notify',
            params: { text: 'hi' },
          },
          messages: [],
        }),
      })
    );

    expect(res200.status).toBe(200);
    expect(res200.headers.get('Content-Type')).toContain('application/x-ndjson');
    expect(mockStartExecute).toHaveBeenCalledTimes(1);
    expect(mockStartExecute.mock.calls[0]?.[0]).toMatchObject({
      approvalScope: 'feishu:conv-1',
      excludeExternalTools: false,
      approvalResume: { callId: 'call-1', toolName: 'wh_notify' },
    });
  });

  it('错误映射：FeishuExecutionRejectedError 原样返回状态码与错误码，未知异常返回 500', async () => {
    const baseBody = {
      userId: 'u1',
      externalChatId: 'oc_1',
      chatType: 'p2p',
      userDisplayText: '触发',
      messages: [{ role: 'user', content: '触发' }],
    };

    mockStartExecute.mockRejectedValueOnce(
      new MockRejectedError(409, 'APPROVAL_USED', '该审批已被使用')
    );
    const res409 = await POST(
      new Request('http://localhost/api/internal/feishu/execute', {
        method: 'POST',
        headers: { Authorization: 'Bearer sec-route-test' },
        body: JSON.stringify(baseBody),
      })
    );
    expect(res409.status).toBe(409);
    await expect(res409.json()).resolves.toMatchObject({
      code: 'APPROVAL_USED',
      error: '该审批已被使用',
    });

    mockStartExecute.mockRejectedValueOnce(new Error('意外崩溃'));
    const res500 = await POST(
      new Request('http://localhost/api/internal/feishu/execute', {
        method: 'POST',
        headers: { Authorization: 'Bearer sec-route-test' },
        body: JSON.stringify(baseBody),
      })
    );
    expect(res500.status).toBe(500);
    await expect(res500.json()).resolves.toMatchObject({
      code: 'INTERNAL_ERROR',
      error: '意外崩溃',
    });
  });
});
