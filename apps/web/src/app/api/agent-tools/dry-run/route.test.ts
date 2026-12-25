/**
 * POST /api/agent-tools/dry-run 带参试运行路由测试（T2 / ADR-0100 决策 2）
 *
 * 验证目标：
 * 1. 未登录 401、限流 agentToolsTest 429、非法 JSON 400、Schema 校验 400
 * 2. 传不存在或他人 toolId 返回 404
 * 3. 未保存草稿可直接带参试运行，绝不写入 WebhookToolCall 或修改工具配置
 * 4. 编辑态同 Origin 复用库中已加密 authHeaderValueEnc / signingSecretEnc 成功
 * 5. 编辑态跨 Origin 修改 URL 拒绝复用旧密文，返回 400 CREDENTIAL_ORIGIN_MISMATCH
 * 6. 跨 Origin 时提供新明文或显式清除（"" / null）放行；清空 authHeaderName 连带不复用旧密文；
 *    清空名称同时传非空值返回 400；合并后加签缺密钥返回 400
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => {
  process.env.AUTH_SECRET = 'test-secret-key-for-agent-tools-dry-run-route!';
  return {
    userFindUnique: vi.fn(),
    toolFindUnique: vi.fn(),
    toolUpdate: vi.fn(),
    auditCreate: vi.fn(),
    enforceFeatureRateLimit: vi.fn(),
    dryRunWebhookTool: vi.fn(),
  };
});

vi.mock('@repo/db', () => ({
  prisma: {
    user: { findUnique: mocks.userFindUnique },
    userWebhookTool: {
      findUnique: mocks.toolFindUnique,
      update: mocks.toolUpdate,
    },
    webhookToolCall: { create: mocks.auditCreate },
  },
}));

vi.mock('@/lib/rate-limit/feature-rate-limit', () => ({
  FEATURE_RATE_LIMITS: {
    agentToolsTest: { prefix: 'agent-tools:test', window: 60, limit: 10 },
  },
  enforceFeatureRateLimit: mocks.enforceFeatureRateLimit,
}));

vi.mock('@/lib/webhook/executor', () => ({
  dryRunWebhookTool: mocks.dryRunWebhookTool,
}));

import { signAccessToken } from '@/lib/auth/jwt';
import { POST } from './route';

const OWNER_ID = 'user_owner_1';

function makeDryRunRequest(
  body: unknown,
  token: string | null = signAccessToken(OWNER_ID, 'user')
): NextRequest {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  return new NextRequest('http://localhost:3000/api/agent-tools/dry-run', {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const sampleResult = {
  ok: true,
  statusCode: 200,
  durationMs: 48,
  errorKind: null,
  summary: '调用成功 (HTTP 200)',
  businessError: null,
  requestPreview: {
    method: 'POST' as const,
    url: 'https://api.example.com/hook',
    headers: { 'Content-Type': 'application/json' },
    body: '{\n  "text": "hello"\n}',
  },
  responsePreview: '{"ok":true}',
  responseTruncated: false,
};

const savedTool = {
  id: 'tool_saved_1',
  userId: OWNER_ID,
  url: 'https://api.example.com/v1/notify',
  method: 'POST',
  authHeaderName: 'Authorization',
  authHeaderValueEnc: 'enc-auth-value',
  signingMode: 'feishu_hmac',
  signingSecretEnc: 'enc-signing-secret',
};

describe('POST /api/agent-tools/dry-run', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.userFindUnique.mockResolvedValue({
      id: OWNER_ID,
      email: 'owner@example.com',
      role: 'user',
      status: 'active',
    });
    mocks.toolFindUnique.mockResolvedValue(savedTool);
    mocks.enforceFeatureRateLimit.mockResolvedValue(null);
    mocks.dryRunWebhookTool.mockResolvedValue(sampleResult);
  });

  it('未登录返回 401，限流命中返回 429', async () => {
    const res401 = await POST(
      makeDryRunRequest({ url: 'https://api.example.com/hook', method: 'POST' }, null)
    );
    expect(res401.status).toBe(401);

    mocks.enforceFeatureRateLimit.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, error: '请求过于频繁' }), { status: 429 })
    );
    const res429 = await POST(
      makeDryRunRequest({ url: 'https://api.example.com/hook', method: 'POST' })
    );
    expect(res429.status).toBe(429);
    expect(mocks.dryRunWebhookTool).not.toHaveBeenCalled();
  });

  it('非法 JSON 或 Schema 校验失败返回 400', async () => {
    const badJson = await POST(makeDryRunRequest('{broken'));
    expect(badJson.status).toBe(400);

    const noSecretNoToolId = await POST(
      makeDryRunRequest({
        url: 'https://open.feishu.cn/open-apis/bot/v2/hook/test',
        method: 'POST',
        signingMode: 'feishu_hmac',
      })
    );
    expect(noSecretNoToolId.status).toBe(400);
    expect(mocks.dryRunWebhookTool).not.toHaveBeenCalled();
  });

  it('传不存在或他人 toolId 返回 404', async () => {
    mocks.toolFindUnique.mockResolvedValueOnce(null);
    const missing = await POST(
      makeDryRunRequest({
        toolId: 'missing_id',
        url: 'https://api.example.com/v1/notify',
        method: 'POST',
      })
    );
    expect(missing.status).toBe(404);

    mocks.toolFindUnique.mockResolvedValueOnce({ ...savedTool, userId: 'other_user' });
    const forbidden = await POST(
      makeDryRunRequest({
        toolId: savedTool.id,
        url: 'https://api.example.com/v1/notify',
        method: 'POST',
      })
    );
    expect(forbidden.status).toBe(404);
    expect(mocks.dryRunWebhookTool).not.toHaveBeenCalled();
  });

  it('未保存草稿直跑成功且绝不写审计表或更新数据库', async () => {
    const res = await POST(
      makeDryRunRequest({
        url: 'https://api.example.com/hook',
        method: 'POST',
        authHeaderName: 'X-Token',
        authHeaderValue: 'plain-token',
        sampleArgs: { text: '草稿测试' },
      })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data).toEqual(sampleResult);
    expect(mocks.dryRunWebhookTool).toHaveBeenCalledWith(
      expect.objectContaining({
        authHeaderName: 'X-Token',
        authHeaderValuePlain: 'plain-token',
        authHeaderValueEnc: null,
      }),
      { text: '草稿测试' },
      { userId: OWNER_ID }
    );
    expect(mocks.auditCreate).not.toHaveBeenCalled();
    expect(mocks.toolUpdate).not.toHaveBeenCalled();
  });

  it('同 Origin 编辑态自动复用库中鉴权密文与加签密文', async () => {
    const res = await POST(
      makeDryRunRequest({
        toolId: savedTool.id,
        // 同 Origin 修改路径允许复用
        url: 'https://api.example.com/v2/notify-test',
        method: 'POST',
        authHeaderName: 'Authorization',
        signingMode: 'feishu_hmac',
        sampleArgs: { text: '同域测试' },
      })
    );
    expect(res.status).toBe(200);
    expect(mocks.dryRunWebhookTool).toHaveBeenCalledWith(
      expect.objectContaining({
        authHeaderName: 'Authorization',
        authHeaderValuePlain: null,
        authHeaderValueEnc: 'enc-auth-value',
        signingMode: 'feishu_hmac',
        signingSecretPlain: null,
        signingSecretEnc: 'enc-signing-secret',
      }),
      { text: '同域测试' },
      { userId: OWNER_ID }
    );
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it('跨 Origin 修改 URL 且需复用鉴权密文时返回 400 CREDENTIAL_ORIGIN_MISMATCH', async () => {
    const res = await POST(
      makeDryRunRequest({
        toolId: savedTool.id,
        url: 'https://evil-debug.example.org/hook',
        method: 'POST',
        authHeaderName: 'Authorization',
        signingMode: 'none',
      })
    );
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.errorCode).toBe('CREDENTIAL_ORIGIN_MISMATCH');
    expect(mocks.dryRunWebhookTool).not.toHaveBeenCalled();
  });

  it('跨 Origin 修改 URL 且需复用加签密文时同样返回 400 CREDENTIAL_ORIGIN_MISMATCH', async () => {
    const res = await POST(
      makeDryRunRequest({
        toolId: savedTool.id,
        url: 'https://evil-debug.example.org/hook',
        method: 'POST',
        authHeaderName: null,
        authHeaderValue: '',
        signingMode: 'feishu_hmac',
      })
    );
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.errorCode).toBe('CREDENTIAL_ORIGIN_MISMATCH');
    expect(mocks.dryRunWebhookTool).not.toHaveBeenCalled();
  });

  it('跨 Origin 时显式清除旧凭证并提供新明文放行；不写审计表', async () => {
    const res = await POST(
      makeDryRunRequest({
        toolId: savedTool.id,
        url: 'https://other.example.org/hook',
        method: 'POST',
        authHeaderName: 'X-New',
        authHeaderValue: 'new-plain',
        signingMode: 'feishu_hmac',
        signingSecret: 'new-secret',
      })
    );
    expect(res.status).toBe(200);
    expect(mocks.dryRunWebhookTool).toHaveBeenCalledWith(
      expect.objectContaining({
        authHeaderName: 'X-New',
        authHeaderValuePlain: 'new-plain',
        authHeaderValueEnc: null,
        signingSecretPlain: 'new-secret',
        signingSecretEnc: null,
      }),
      {},
      { userId: OWNER_ID }
    );
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it('清空 authHeaderName 连带不复用旧密文；清空名称同时传非空值返回 400；加签缺密钥返回 400', async () => {
    // 1. 清空名称 + 非空值 -> 400
    const conflict = await POST(
      makeDryRunRequest({
        toolId: savedTool.id,
        url: savedTool.url,
        method: 'POST',
        authHeaderName: '',
        authHeaderValue: 'should-fail',
      })
    );
    expect(conflict.status).toBe(400);

    // 2. 清空名称（无值）+ 禁用加签 -> 不复用旧密文，跨 Origin 也放行
    const cleared = await POST(
      makeDryRunRequest({
        toolId: savedTool.id,
        url: 'https://other.example.org/hook',
        method: 'POST',
        authHeaderName: null,
        signingMode: 'none',
      })
    );
    expect(cleared.status).toBe(200);
    expect(mocks.dryRunWebhookTool).toHaveBeenCalledWith(
      expect.objectContaining({
        authHeaderName: null,
        authHeaderValueEnc: null,
        signingSecretEnc: null,
      }),
      {},
      { userId: OWNER_ID }
    );

    // 3. 启用加签但显式清空密钥且库中无法补足 -> 400
    const missingSign = await POST(
      makeDryRunRequest({
        toolId: savedTool.id,
        url: savedTool.url,
        method: 'POST',
        signingMode: 'feishu_hmac',
        signingSecret: '',
      })
    );
    expect(missingSign.status).toBe(400);
  });
});
