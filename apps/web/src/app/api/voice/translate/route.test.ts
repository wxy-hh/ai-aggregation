import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BillingError } from '@/lib/billing/billing-errors';
import { QuotaSession } from '@repo/db';
import { createFakeQuotaSession } from '@/lib/billing/testing/fake-quota-session';

// 模拟测试依赖
const mocks = vi.hoisted(() => ({
  xunfeiChat: vi.fn(),
  reserve: vi.fn(),
  finalize: vi.fn(),
  currentRole: 'user',
}));

vi.mock('@repo/providers', () => ({ xunfeiChat: mocks.xunfeiChat }));
vi.mock('@/lib/api/with-auth', () => ({
  withAuth: vi.fn(
    (
      request: Request,
      handler: (user: { id: string; role: string }, request: Request) => unknown
    ) =>
      handler({ id: 'user_voice_1', role: mocks.currentRole }, request)
  ),
}));

import { POST } from './route';

function fakeSession() {
  return createFakeQuotaSession({
    outputLimit: 4096,
    hasReservation: true,
    inputUnits: 15,
    finalize: mocks.finalize,
  });
}

describe('POST /api/voice/translate 路由测试', () => {
  beforeEach(() => {
    mocks.currentRole = 'user';
    mocks.xunfeiChat.mockReset();
    mocks.reserve.mockReset();
    mocks.finalize.mockReset();
    mocks.reserve.mockResolvedValue(fakeSession());
    mocks.finalize.mockResolvedValue(undefined);
    mocks.xunfeiChat.mockResolvedValue({
      content: 'Hello world',
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    });
    // 一元管道在 @repo/db 包内以相对路径取 QuotaSession，Web 侧旧 mock 路径不生效；
    // 直接打桩真类的静态方法，才能命中管道内部真正调用的预留入口。
    vi.spyOn(QuotaSession, 'reserve').mockImplementation(mocks.reserve);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('正常翻译：通过管道扣除配额并返回翻译结果', async () => {
    const response = await POST(
      new Request('http://localhost/api/voice/translate', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': 'voice-req-1' },
        body: JSON.stringify({ text: '你好世界', sourceLanguage: 'Chinese', targetLanguage: 'English' }),
      }) as never
    );

    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.translatedText).toBe('Hello world');
    expect(mocks.reserve).toHaveBeenCalledWith(
      expect.objectContaining({ feature: 'voice', requestId: 'voice-req-1' }),
      undefined
    );
    expect(mocks.finalize).toHaveBeenCalledWith(
      'success',
      expect.objectContaining({
        action: 'voice-translate',
        endpoint: '/api/voice/translate',
        feature: 'voice',
        outputText: 'Hello world',
      })
    );
  });

  it('额度不足：预留失败返回 402', async () => {
    mocks.reserve.mockRejectedValue(
      new BillingError('QUOTA_INSUFFICIENT', '配额不足', { requestId: 'voice-req-2' })
    );

    const response = await POST(
      new Request('http://localhost/api/voice/translate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: '你好世界' }),
      }) as never
    );

    expect(response.status).toBe(402);
    const data = await response.json();
    expect(data.code).toBe('QUOTA_INSUFFICIENT');
    expect(mocks.xunfeiChat).not.toHaveBeenCalled();
    expect(mocks.finalize).not.toHaveBeenCalled();
  });

  it('上游模型调用失败：管道捕获并声明 failed 终态释放额度', async () => {
    mocks.xunfeiChat.mockRejectedValue(new Error('讯飞接口网络超时'));

    const response = await POST(
      new Request('http://localhost/api/voice/translate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: '你好世界' }),
      }) as never
    );

    expect(response.status).toBe(500);
    expect(mocks.finalize).toHaveBeenCalledWith(
      'failed',
      expect.objectContaining({
        action: 'voice-translate',
        reason: '讯飞接口网络超时',
      })
    );
  });
});
