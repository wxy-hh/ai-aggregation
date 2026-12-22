import { describe, it, expect, vi } from 'vitest';
import type { UserWebhookTool } from '@repo/db';
import { AuthError } from '@/lib/auth/errors';
import { createFeishuResendHandler } from './feishu-resend';

const { findFirstMock } = vi.hoisted(() => ({
  findFirstMock: vi.fn(),
}));

// 测试环境无真实 Prisma 数据库实例，保留原始导出并用最小替身验证默认查询参数（含 enabled: true 守卫）
vi.mock('@repo/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@repo/db')>();
  return {
    ...actual,
    prisma: {
      ...actual.prisma,
      userWebhookTool: {
        findFirst: findFirstMock,
      },
    },
  };
});

function makeFeishuTool(overrides: Partial<UserWebhookTool> = {}): UserWebhookTool {
  return {
    id: 'tool-feishu-1',
    userId: 'user-1',
    name: '飞书群机器人',
    callName: 'feishu_bot',
    description: '发送群消息',
    url: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-hook-id',
    method: 'POST',
    params: [
      { name: 'msg_type', type: 'string', required: false, description: '消息类型' },
      { name: 'content', type: 'string', required: true, description: '消息内容' },
    ],
    authHeaderName: null,
    authHeaderValueEnc: null,
    requiresApproval: true,
    enabled: true,
    bodyTemplate: null,
    signingMode: null,
    signingSecretEnc: null,
    requiredKeyword: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makeRequest(body: unknown): Request {
  return new Request('http://localhost/api/chat/feishu-resend', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('POST /api/chat/feishu-resend (ADR-0092)', () => {
  it('未登录返回 401', async () => {
    const handler = createFeishuResendHandler({
      getCurrentUser: async () => {
        throw new AuthError('未登录', 'UNAUTHORIZED');
      },
    });
    const res = await handler(makeRequest({ toolName: 'wh_feishu_bot', text: '测试' }));
    expect(res.status).toBe(401);
    const body = (await res.json()) as { errorId?: string };
    expect(body.errorId).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('触发限流返回 429 与 Retry-After 头', async () => {
    const handler = createFeishuResendHandler({
      getCurrentUser: async () => ({ id: 'user-1' }),
      checkRateLimit: async () => ({ allowed: false, remaining: 0, reset: 60 }),
    });
    const res = await handler(makeRequest({ toolName: 'wh_feishu_bot', text: '测试' }));
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('60');
  });

  it('空正文或非法 JSON 返回 400', async () => {
    const handler = createFeishuResendHandler({
      getCurrentUser: async () => ({ id: 'user-1' }),
      checkRateLimit: async () => ({ allowed: true, remaining: 10, reset: 60 }),
    });
    const badJson = await handler(makeRequest('{not-json'));
    expect(badJson.status).toBe(400);

    const blankText = await handler(makeRequest({ toolName: 'wh_feishu_bot', text: '   ' }));
    expect(blankText.status).toBe(400);
  });

  it('当前用户名下不存在或已停用工具返回 404', async () => {
    const findEnabledWebhookTool = vi.fn(async () => null);
    const handler = createFeishuResendHandler({
      getCurrentUser: async () => ({ id: 'user-1' }),
      checkRateLimit: async () => ({ allowed: true, remaining: 10, reset: 60 }),
      findEnabledWebhookTool,
    });
    const res = await handler(makeRequest({ toolName: 'wh_feishu_bot', text: '补充通知' }));
    expect(res.status).toBe(404);
    expect(findEnabledWebhookTool).toHaveBeenCalledWith('user-1', 'feishu_bot');
  });

  it('非飞书域名工具返回 403 禁止直发绕过', async () => {
    const executeWebhook = vi.fn();
    const handler = createFeishuResendHandler({
      getCurrentUser: async () => ({ id: 'user-1' }),
      checkRateLimit: async () => ({ allowed: true, remaining: 10, reset: 60 }),
      findEnabledWebhookTool: async () =>
        makeFeishuTool({ url: 'https://hooks.example.com/notify' }),
      executeWebhook,
    });
    const res = await handler(makeRequest({ toolName: 'wh_notify', text: '补充通知' }));
    expect(res.status).toBe(403);
    expect(executeWebhook).not.toHaveBeenCalled();
  });

  it('超过 20 KB UTF-8 上限返回 400 且不触发出站', async () => {
    const executeWebhook = vi.fn();
    const handler = createFeishuResendHandler({
      getCurrentUser: async () => ({ id: 'user-1' }),
      checkRateLimit: async () => ({ allowed: true, remaining: 10, reset: 60 }),
      findEnabledWebhookTool: async () => makeFeishuTool(),
      executeWebhook,
    });
    const res = await handler(makeRequest({ toolName: 'wh_feishu_bot', text: '字'.repeat(7000) }));
    expect(res.status).toBe(400);
    const data = (await res.json()) as { error: string };
    expect(data.error).toContain('20 KB');
    expect(executeWebhook).not.toHaveBeenCalled();
  });

  it('合法飞书补发按 msg_type_content 组装负载并返回真实耗时与状态（含业务错误码失败透传）', async () => {
    let clock = 1_700_000_000_000;
    const executeWebhook = vi.fn(async () => {
      clock += 320;
      return {
        ok: true,
        contentForModel: '{"code":0}',
        summaryForDisplay: '调用成功 (HTTP 200)',
      };
    });
    const handler = createFeishuResendHandler({
      getCurrentUser: async () => ({ id: 'user-1' }),
      checkRateLimit: async () => ({ allowed: true, remaining: 10, reset: 60 }),
      findEnabledWebhookTool: async () => makeFeishuTool(),
      executeWebhook,
      now: () => clock,
    });

    const okRes = await handler(makeRequest({ toolName: 'wh_feishu_bot', text: '更新后的通知正文' }));
    expect(okRes.status).toBe(200);
    const okData = (await okRes.json()) as Record<string, unknown>;
    expect(okData).toEqual({
      ok: true,
      summary: '调用成功 (HTTP 200)',
      durationMs: 320,
      sentAt: 1_700_000_000_320,
      sentText: '更新后的通知正文',
    });
    expect(executeWebhook).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'tool-feishu-1' }),
      {
        msg_type: 'text',
        content: JSON.stringify({ text: '更新后的通知正文' }),
      },
      expect.objectContaining({ userId: 'user-1' })
    );

    // 飞书业务码失败（如 19024）：执行器返回 ok: false，路由如实传回 ok: false 与原因
    executeWebhook.mockResolvedValueOnce({
      ok: false,
      contentForModel: '关键词未命中',
      summaryForDisplay: '飞书机器人安全设置「自定义关键词」未命中',
    });
    const bizFailRes = await handler(makeRequest({ toolName: 'wh_feishu_bot', text: '无关键词消息' }));
    expect(bizFailRes.status).toBe(200);
    const bizFailData = (await bizFailRes.json()) as { ok: boolean; summary: string };
    expect(bizFailData.ok).toBe(false);
    expect(bizFailData.summary).toContain('自定义关键词');
  });

  it('plain_text 载体形态按 { text } 传参给执行器', async () => {
    const executeWebhook = vi.fn(async () => ({
      ok: true,
      contentForModel: '{"code":0}',
      summaryForDisplay: '调用成功 (HTTP 200)',
    }));
    const handler = createFeishuResendHandler({
      getCurrentUser: async () => ({ id: 'user-1' }),
      checkRateLimit: async () => ({ allowed: true, remaining: 10, reset: 60 }),
      findEnabledWebhookTool: async () =>
        makeFeishuTool({
          params: [{ name: 'text', type: 'string', required: true, description: '正文' }],
        }),
      executeWebhook,
    });
    const res = await handler(makeRequest({ toolName: 'wh_feishu_bot', text: '纯文本通知' }));
    expect(res.status).toBe(200);
    expect(executeWebhook).toHaveBeenCalledWith(
      expect.anything(),
      { text: '纯文本通知' },
      expect.anything()
    );
  });

  it('免审批 plain_text 工具正常按 { text } 直发，非文本卡模板工具返回 400 且不出站', async () => {
    const executeWebhook = vi.fn(async () => ({
      ok: true,
      contentForModel: '{"code":0}',
      summaryForDisplay: '调用成功 (HTTP 200)',
    }));
    const handler = createFeishuResendHandler({
      getCurrentUser: async () => ({ id: 'user-1' }),
      checkRateLimit: async () => ({ allowed: true, remaining: 10, reset: 60 }),
      findEnabledWebhookTool: async (_uid, callName) =>
        callName === 'feishu_card'
          ? makeFeishuTool({
              callName: 'feishu_card',
              params: [{ name: 'card', type: 'object', required: true }],
            })
          : makeFeishuTool({
              requiresApproval: false,
              params: [{ name: 'text', type: 'string', required: true }],
            }),
      executeWebhook,
    });

    const cardRes = await handler(makeRequest({ toolName: 'wh_feishu_card', text: '纯文本' }));
    expect(cardRes.status).toBe(400);
    expect(executeWebhook).not.toHaveBeenCalled();

    const noApprovalPlainRes = await handler(makeRequest({ toolName: 'wh_feishu_bot', text: '直发文本' }));
    expect(noApprovalPlainRes.status).toBe(200);
    expect(executeWebhook).toHaveBeenCalledWith(
      expect.anything(),
      { text: '直发文本' },
      expect.anything()
    );
  });

  it('无注入默认工厂走默认鉴权与 Prisma 工具查询条件（含 enabled: true 守卫）', async () => {
    const defaultHandler = createFeishuResendHandler();
    const res = await defaultHandler(makeRequest({ toolName: 'wh_feishu_bot', text: '测试' }));
    expect(res.status).toBe(401);

    // 验证默认 findEnabledWebhookTool 必须带 enabled: true 查询（杀死 true -> false 变异）
    findFirstMock.mockReset();
    findFirstMock.mockResolvedValueOnce(null);
    const prismaDefaultHandler = createFeishuResendHandler({
      getCurrentUser: async () => ({ id: 'user-prisma-1' }),
      checkRateLimit: async () => ({ allowed: true, remaining: 10, reset: 60 }),
    });
    const notFoundRes = await prismaDefaultHandler(
      makeRequest({ toolName: 'wh_feishu_bot', text: '测试' })
    );
    expect(notFoundRes.status).toBe(404);
    expect(findFirstMock).toHaveBeenCalledWith({
      where: { userId: 'user-prisma-1', callName: 'feishu_bot', enabled: true },
    });
  });

  it('T1 飞书新卡片模板（title 可选 + text 必填 + bodyTemplate）在直发补发链路仍正常兼容', async () => {
    const executeWebhook = vi.fn(async () => ({
      ok: true,
      contentForModel: '{"code":0}',
      summaryForDisplay: '调用成功 (HTTP 200)',
    }));
    const handler = createFeishuResendHandler({
      getCurrentUser: async () => ({ id: 'user-1' }),
      checkRateLimit: async () => ({ allowed: true, remaining: 10, reset: 60 }),
      findEnabledWebhookTool: async () =>
        makeFeishuTool({
          params: [
            { name: 'title', type: 'string', required: false, description: '可选标题' },
            { name: 'text', type: 'string', required: true, description: 'Markdown 正文' },
          ],
          bodyTemplate: JSON.stringify({
            msg_type: 'interactive',
            card: {
              config: { wide_screen_mode: true },
              header: { title: { tag: 'plain_text', content: '{{title}}' } },
              elements: [{ tag: 'markdown', content: '{{text}}' }],
            },
          }),
        }),
      executeWebhook,
    });

    const res = await handler(makeRequest({ toolName: 'wh_feishu_bot', text: '补发新卡片消息' }));
    expect(res.status).toBe(200);
    expect(executeWebhook).toHaveBeenCalledWith(
      expect.objectContaining({ bodyTemplate: expect.stringContaining('interactive') }),
      { text: '补发新卡片消息' },
      expect.anything()
    );
  });
});
