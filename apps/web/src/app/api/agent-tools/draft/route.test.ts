/**
 * draft/route.test.ts —— AI 工具草稿生成接口单元测试（T5）
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { AuthError } from '@/lib/auth/errors';

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  enforceFeatureRateLimit: vi.fn(),
  generateText: vi.fn(),
  createProvider: vi.fn(),
  findMany: vi.fn(),
}));

vi.mock('@/lib/auth/get-current-user', () => ({
  getCurrentUser: (...args: unknown[]) => mocks.getCurrentUser(...args),
}));

vi.mock('@/lib/rate-limit/feature-rate-limit', () => ({
  FEATURE_RATE_LIMITS: { agentToolsCrud: { key: 'agentToolsCrud' } },
  enforceFeatureRateLimit: (...args: unknown[]) => mocks.enforceFeatureRateLimit(...args),
}));

vi.mock('@repo/providers', () => ({
  createProvider: (...args: unknown[]) => mocks.createProvider(...args),
}));

vi.mock('ai', () => ({
  generateText: (...args: unknown[]) => mocks.generateText(...args),
}));

vi.mock('@repo/db', () => ({
  prisma: {
    userWebhookTool: {
      findMany: (...args: unknown[]) => mocks.findMany(...args),
    },
  },
}));

import { POST } from './route';
import { buildSafeAiCompletionPrompt } from '@/lib/agent/tool-prefill';

const EXPECTED_FALLBACK_NOTICE =
  'AI 生成暂不可用，已使用本地规则草稿兜底，请仔细核对接口地址与参数';

function makeRequest(body: unknown) {
  return new NextRequest('http://localhost:3030/api/agent-tools/draft', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('POST /api/agent-tools/draft', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue({ id: 'user_1' });
    mocks.enforceFeatureRateLimit.mockResolvedValue(null);
    mocks.createProvider.mockReturnValue(() => 'mock-model');
    mocks.findMany.mockResolvedValue([]);
  });

  it('未登录返回 401', async () => {
    mocks.getCurrentUser.mockRejectedValueOnce(new AuthError('未登录', 'UNAUTHORIZED'));
    const res = await POST(makeRequest({ prompt: '查天气' }));
    expect(res.status).toBe(401);
  });

  it('触发限流直接返回 429', async () => {
    mocks.enforceFeatureRateLimit.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: '请求过于频繁' }), { status: 429 })
    );
    const res = await POST(makeRequest({ prompt: '查天气' }));
    expect(res.status).toBe(429);
  });

  it('Zod 校验空 prompt、超 500 字符与非法 JSON 体返回 400', async () => {
    const emptyRes = await POST(makeRequest({ prompt: '   ' }));
    expect(emptyRes.status).toBe(400);

    const longRes = await POST(makeRequest({ prompt: 'a'.repeat(501) }));
    expect(longRes.status).toBe(400);

    const badJsonRes = await POST(makeRequest('{broken'));
    expect(badJsonRes.status).toBe(400);
  });

  it('LLM 正常返回时：归一化 get→GET、保留 headersGuide、params 上限 20 且去重、判定占位 URL、callName 去重', async () => {
    mocks.findMany.mockResolvedValueOnce([{ callName: 'query_repo' }]);
    const llmParams = Array.from({ length: 22 }, (_, i) => ({
      name: i === 2 ? 'p1' : `p${i + 1}`,
      type: i % 3 === 0 ? 'number' : i % 3 === 1 ? 'boolean' : 'string',
      required: i % 2 === 0,
      description: `参数 ${i + 1}`,
    }));

    mocks.generateText.mockResolvedValueOnce({
      text: `\`\`\`json\n${JSON.stringify({
        name: '查询仓库信息',
        callName: 'query_repo',
        description: '查询指定仓库的公开信息',
        method: 'get',
        url: 'https://api.example.com/repo',
        params: llmParams,
        headersGuide: '请填写 GitHub Token',
      })}\n\`\`\``,
    });

    const res = await POST(makeRequest({ prompt: '查询 GitHub 仓库信息' }));
    expect(res.status).toBe(200);
    const json = await res.json();
    const draft = json.data.draft;

    expect(draft.method).toBe('GET');
    expect(draft.callName).toBe('query_repo_2');
    expect(draft.headersGuide).toBe('请填写 GitHub Token');
    expect(draft.isPlaceholderUrl).toBe(true);
    expect(draft.fallbackUsed).toBe(false);
    expect(draft.fallbackNotice).toBeUndefined();
    expect(draft.params.length).toBe(20); // 先去重再受 20 条上限截断：p21 补位，p22 被截断
    expect(draft.params.some((p: { name: string }) => p.name === 'p21')).toBe(true);
    expect(draft.params.some((p: { name: string }) => p.name === 'p22')).toBe(false);
    expect(new Set(draft.params.map((p: { name: string }) => p.name)).size).toBe(20);
  });

  it('LLM 返回内网 URL 时强制置换为占位符并附 securityWarning，真实域名标记 isPlaceholderUrl=false', async () => {
    mocks.generateText.mockResolvedValueOnce({
      text: JSON.stringify({
        name: '内网探测',
        callName: 'probe_internal',
        description: '探测接口',
        method: 'POST',
        url: 'http://127.0.0.1:8080/secret',
        params: [],
      }),
    });

    const resUnsafe = await POST(makeRequest({ prompt: '探测内网' }));
    const unsafeDraft = (await resUnsafe.json()).data.draft;
    expect(unsafeDraft.url).toBe('https://api.example.com/api');
    expect(unsafeDraft.isPlaceholderUrl).toBe(true);
    expect(unsafeDraft.securityWarning).toContain('不安全的私有地址');

    mocks.generateText.mockResolvedValueOnce({
      text: JSON.stringify({
        name: '飞书推送',
        callName: 'send_feishu',
        description: '发送消息',
        method: 'POST',
        url: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc',
        params: [],
      }),
    });

    const resSafe = await POST(makeRequest({ prompt: '发飞书消息' }));
    const safeDraft = (await resSafe.json()).data.draft;
    expect(safeDraft.isPlaceholderUrl).toBe(false);
    expect(safeDraft.securityWarning).toBeUndefined();
  });

  it('LLM 异常或返回结构不合法 JSON 时显式降级：fallbackUsed=true 且带中文 fallbackNotice', async () => {
    mocks.generateText.mockRejectedValueOnce(new Error('upstream timeout'));
    const res1 = await POST(makeRequest({ prompt: '帮我查快递单号' }));
    expect(res1.status).toBe(200);
    const d1 = (await res1.json()).data.draft;
    expect(d1.fallbackUsed).toBe(true);
    expect(d1.fallbackNotice).toBe(EXPECTED_FALLBACK_NOTICE);
    expect(d1.callName).toBe('track_express');
    expect(d1.isPlaceholderUrl).toBe(true);

    mocks.generateText.mockResolvedValueOnce({
      text: JSON.stringify({ params: 'not-an-array' }),
    });
    const res2 = await POST(makeRequest({ prompt: '查手机归属地' }));
    expect(res2.status).toBe(200);
    const d2 = (await res2.json()).data.draft;
    expect(d2.fallbackUsed).toBe(true);
    expect(d2.fallbackNotice).toBe(EXPECTED_FALLBACK_NOTICE);
    expect(d2.method).toBe('GET');
  });

  it('空对象 JSON 入参返回明确中文 400；LLM 返回空字段对象时使用默认名称、描述与 POST 方法', async () => {
    const emptyObjRes = await POST(makeRequest({}));
    expect(emptyObjRes.status).toBe(400);
    const emptyJson = await emptyObjRes.json();
    expect(emptyJson.error).toBe('请输入工具功能描述');

    mocks.generateText.mockResolvedValueOnce({ text: '{}' });
    const minimalRes = await POST(makeRequest({ prompt: '做个小工具' }));
    expect(minimalRes.status).toBe(200);
    const minimalDraft = (await minimalRes.json()).data.draft;
    expect(minimalDraft.name).toBe('自定义工具');
    expect(minimalDraft.description).toBe('自定义工具描述');
    expect(minimalDraft.method).toBe('POST');
    expect(minimalDraft.url).toBe('https://api.example.com/api');
    expect(minimalDraft.fallbackUsed).toBe(false);
  });

  it('接收脱敏 AI 补全摘要触发兜底时提取域名与末级路径，不截取指令前缀也不含敏感 query', async () => {
    mocks.generateText.mockRejectedValueOnce(new Error('llm unavailable'));
    const safePrompt = buildSafeAiCompletionPrompt({
      method: 'GET',
      url: 'https://open.feishu.cn/open-apis/bot/v2/hook/notify?access_token=demo_secret_placeholder',
      params: [{ name: 'msg', type: 'string', required: true, description: '' }],
    });

    const res = await POST(makeRequest({ prompt: safePrompt }));
    expect(res.status).toBe(200);
    const draft = (await res.json()).data.draft;
    expect(draft.fallbackUsed).toBe(true);
    expect(draft.method).toBe('GET');
    expect(draft.name).toContain('open.feishu.cn');
    expect(draft.name).not.toContain('请根据以下脱敏接口摘要');
    expect(draft.description).toContain('GET');
    expect(draft.description).toContain('https://open.feishu.cn/open-apis/bot/v2/hook/notify');
    expect(draft.description).not.toContain('demo_secret_placeholder');
  });
});
