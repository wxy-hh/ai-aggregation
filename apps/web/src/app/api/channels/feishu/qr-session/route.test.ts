import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  startFeishuQrSession: vi.fn(),
}));

vi.mock('@/lib/auth/get-current-user', () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock('../../_lib/qr-session-manager', () => ({
  startFeishuQrSession: mocks.startFeishuQrSession,
}));

import { POST } from './route';

describe('POST /api/channels/feishu/qr-session', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: 'u1' });
    mocks.startFeishuQrSession.mockResolvedValue({ sessionId: 's1', qrUrl: 'https://open.feishu.cn/qr/1' });
  });

  it('未传 body 时按默认参数发起；includeDocsScopes=true 时透传给会话管理器', async () => {
    const emptyRes = await POST(new NextRequest('http://localhost/api/channels/feishu/qr-session', { method: 'POST' }));
    expect(emptyRes.status).toBe(200);
    expect(mocks.startFeishuQrSession).toHaveBeenCalledWith('u1', { includeDocsScopes: false });

    const res = await POST(
      new NextRequest('http://localhost/api/channels/feishu/qr-session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ includeDocsScopes: true }),
      })
    );
    expect(res.status).toBe(200);
    expect(mocks.startFeishuQrSession).toHaveBeenLastCalledWith('u1', { includeDocsScopes: true });
  });
});
