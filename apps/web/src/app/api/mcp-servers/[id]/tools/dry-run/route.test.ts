import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => {
  process.env.AUTH_SECRET = 'test-secret-key-for-mcp-dryrun-tests-32-ch!';
  process.env.WEBHOOK_SECRET_KEY =
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  return {
    userFindUnique: vi.fn(),
    serverFindUnique: vi.fn(),
    snapshotFindFirst: vi.fn(),
    auditCreate: vi.fn(),
    check: vi.fn(),
    callTool: vi.fn(),
    dispose: vi.fn(async () => {}),
  };
});

vi.mock('@repo/db', () => ({
  prisma: {
    user: { findUnique: mocks.userFindUnique },
    mcpServerConfig: { findUnique: mocks.serverFindUnique },
    mcpToolSnapshot: { findFirst: mocks.snapshotFindFirst },
    mcpAuditRecord: { create: mocks.auditCreate },
  },
}));

vi.mock('@repo/redis', () => ({
  getRedisClient: () => ({
    get: vi.fn(async () => null),
    del: vi.fn(async () => 0),
    incr: vi.fn(async () => 1),
    expire: vi.fn(async () => 1),
  }),
}));

vi.mock('@repo/shared/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@repo/shared/server')>();
  class FakeRateLimiter {
    check = mocks.check;
  }
  return { ...actual, RateLimiter: FakeRateLimiter };
});

vi.mock('@/lib/agent/mcp/client', () => ({
  createMcpClientManager: () => ({
    callTool: mocks.callTool,
    dispose: mocks.dispose,
  }),
}));

import { POST } from './route';
import { signAccessToken } from '@/lib/auth/jwt';
import { encryptWebhookSecret } from '@/lib/crypto/webhook-secret';

function createReq(
  body: Record<string, unknown>,
  token: string | null = signAccessToken('user_1', 'user')
) {
  return new NextRequest('http://localhost/api/mcp-servers/srv_1/tools/dry-run', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-real-ip': '203.0.113.21',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe('POST /api/mcp-servers/[id]/tools/dry-run（零落库受控试运行）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.check.mockResolvedValue({ allowed: true, remaining: 9, reset: 0 });
    mocks.userFindUnique.mockResolvedValue({ id: 'user_1', username: 'u1', role: 'user' });
    mocks.serverFindUnique.mockResolvedValue({
      id: 'srv_1',
      userId: 'user_1',
      name: '测试 MCP',
      url: 'https://mcp.example.com/mcp',
      authHeaderName: 'Authorization',
      authHeaderValueEnc: encryptWebhookSecret('Bearer unit-test-placeholder'),
      snapshotVersion: 1,
    });
    mocks.snapshotFindFirst.mockResolvedValue({
      serverId: 'srv_1',
      version: 1,
      tools: [
        {
          toolName: 'read_doc',
          description: '读取文档',
          inputSchema: {
            type: 'object',
            properties: { docId: { type: 'string' } },
            required: ['docId'],
          },
          annotations: { readOnlyHint: true },
          modelToolName: 'mcp_srv1_read_doc',
        },
        {
          toolName: 'bad_tool',
          description: '不受支持',
          inputSchema: { type: 'object', $ref: 'https://evil.example.com/s.json' },
          annotations: null,
          modelToolName: 'mcp_srv1_bad_tool',
        },
      ],
    });
    mocks.callTool.mockResolvedValue({
      ok: true,
      content: { content: [{ type: 'text', text: '文档正文结果' }] },
      statusCode: 200,
      responseBytes: 128,
    });
  });

  it('未登录返回 401；限流触发返回 429；越权返回 404', async () => {
    expect(
      (await POST(createReq({ toolName: 'read_doc', args: { docId: '1' } }, null), {
        params: Promise.resolve({ id: 'srv_1' }),
      })).status
    ).toBe(401);

    mocks.check.mockResolvedValueOnce({ allowed: false, remaining: 0, reset: 60 });
    expect(
      (await POST(createReq({ toolName: 'read_doc', args: { docId: '1' } }), {
        params: Promise.resolve({ id: 'srv_1' }),
      })).status
    ).toBe(429);

    mocks.serverFindUnique.mockResolvedValueOnce({ id: 'srv_1', userId: 'other' });
    expect(
      (await POST(createReq({ toolName: 'read_doc', args: { docId: '1' } }), {
        params: Promise.resolve({ id: 'srv_1' }),
      })).status
    ).toBe(404);
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it('成功试运行返回截断预览、必调 dispose() 且严禁写入 McpAuditRecord', async () => {
    const req = createReq({ toolName: 'read_doc', args: { docId: 'd-1' } });
    const response = await POST(req, {
      params: Promise.resolve({ id: 'srv_1' }),
    });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.data).toMatchObject({
      ok: true,
      statusCode: 200,
      truncated: false,
      errorKind: null,
    });
    expect(payload.data.outputPreview).toContain('文档正文结果');
    expect(mocks.callTool).toHaveBeenCalledTimes(1);
    expect(mocks.callTool).toHaveBeenCalledWith(
      'https://mcp.example.com/mcp',
      'read_doc',
      { docId: 'd-1' },
      expect.objectContaining({
        signal: req.signal,
      })
    );
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it('参数超限、无快照、不支持工具、AJV 校验失败与解密失败一律 fail-closed 400', async () => {
    const hugeArgs = await POST(
      createReq({ toolName: 'read_doc', args: { docId: 'x'.repeat(65 * 1024) } }),
      { params: Promise.resolve({ id: 'srv_1' }) }
    );
    expect(hugeArgs.status).toBe(400);

    const ajvFail = await POST(createReq({ toolName: 'read_doc', args: {} }), {
      params: Promise.resolve({ id: 'srv_1' }),
    });
    expect(ajvFail.status).toBe(400);

    const unsupported = await POST(createReq({ toolName: 'bad_tool', args: {} }), {
      params: Promise.resolve({ id: 'srv_1' }),
    });
    expect(unsupported.status).toBe(400);

    mocks.serverFindUnique.mockResolvedValueOnce({
      id: 'srv_1',
      userId: 'user_1',
      name: '无快照',
      url: 'https://mcp.example.com/mcp',
      snapshotVersion: null,
    });
    const noSnap = await POST(createReq({ toolName: 'read_doc', args: { docId: '1' } }), {
      params: Promise.resolve({ id: 'srv_1' }),
    });
    expect(noSnap.status).toBe(400);

    mocks.serverFindUnique.mockResolvedValueOnce({
      id: 'srv_1',
      userId: 'user_1',
      name: '坏密文',
      url: 'https://mcp.example.com/mcp',
      authHeaderName: 'Authorization',
      authHeaderValueEnc: 'invalid-cipher-blob',
      snapshotVersion: 1,
    });
    const decryptFail = await POST(createReq({ toolName: 'read_doc', args: { docId: '1' } }), {
      params: Promise.resolve({ id: 'srv_1' }),
    });
    expect(decryptFail.status).toBe(400);
    expect(mocks.callTool).not.toHaveBeenCalled();
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it('上游调用失败或响应超 4000 字符时准确投影并保证 dispose()', async () => {
    mocks.callTool.mockResolvedValueOnce({
      ok: false,
      errorCode: 'MCP_OUTBOUND_TIMEOUT',
      reason: '上游超时',
      statusCode: 504,
      responseBytes: 0,
    });
    const failRes = await POST(createReq({ toolName: 'read_doc', args: { docId: 'd-1' } }), {
      params: Promise.resolve({ id: 'srv_1' }),
    });
    const failPayload = await failRes.json();
    expect(failRes.status).toBe(200);
    expect(failPayload.data).toMatchObject({
      ok: false,
      errorKind: 'timeout_or_aborted',
      statusCode: 504,
    });

    mocks.callTool.mockResolvedValueOnce({
      ok: true,
      content: '字'.repeat(4500),
      statusCode: 200,
      responseBytes: 13500,
    });
    const longRes = await POST(createReq({ toolName: 'read_doc', args: { docId: 'd-1' } }), {
      params: Promise.resolve({ id: 'srv_1' }),
    });
    const longPayload = await longRes.json();
    expect(longPayload.data.truncated).toBe(true);
    expect(longPayload.data.outputPreview).toContain('已截断');

    // 边界：恰好 4000 字符不截断
    mocks.callTool.mockResolvedValueOnce({
      ok: true,
      content: '字'.repeat(4000),
      statusCode: 200,
      responseBytes: 12000,
    });
    const exactPreviewRes = await POST(createReq({ toolName: 'read_doc', args: { docId: 'd-1' } }), {
      params: Promise.resolve({ id: 'srv_1' }),
    });
    const exactPreviewPayload = await exactPreviewRes.json();
    expect(exactPreviewPayload.data.truncated).toBe(false);

    // 超 200KB 响应必须 fail-closed 拒绝且不得泄露原始载荷片段
    mocks.callTool.mockResolvedValueOnce({
      ok: true,
      content: { content: [{ type: 'text', text: 'A'.repeat(210 * 1024) }] },
      statusCode: 200,
      responseBytes: 215040,
    });
    const tooLargeRes = await POST(createReq({ toolName: 'read_doc', args: { docId: 'd-1' } }), {
      params: Promise.resolve({ id: 'srv_1' }),
    });
    const tooLargePayload = await tooLargeRes.json();
    expect(tooLargeRes.status).toBe(200);
    expect(tooLargePayload.data).toMatchObject({
      ok: false,
      errorKind: 'response_too_large',
      outputPreview: '',
      truncated: false,
      statusCode: 200,
    });
    expect(tooLargePayload.data.responseBytes).toBeGreaterThan(200 * 1024);
    expect(tooLargePayload.data.summary).toContain('200KB');
    expect(mocks.auditCreate).not.toHaveBeenCalled();

    // 边界：参数序列化 JSON 恰好等于 64 KB 允许通过
    const exactArgsPadLen = 64 * 1024 - Buffer.byteLength(JSON.stringify({ docId: '' }), 'utf8');
    mocks.callTool.mockResolvedValueOnce({
      ok: true,
      content: 'ok',
      statusCode: 200,
      responseBytes: 2,
    });
    const exactArgsRes = await POST(
      createReq({ toolName: 'read_doc', args: { docId: 'a'.repeat(exactArgsPadLen) } }),
      { params: Promise.resolve({ id: 'srv_1' }) }
    );
    expect(exactArgsRes.status).toBe(200);
    expect(mocks.dispose).toHaveBeenCalledTimes(5);
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });
});
