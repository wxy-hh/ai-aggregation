import {
  setupAiSdkMocks,
  generateTextMock,
} from '../_lib/testing/mock-ai-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  currentUser: { id: 'user_1', username: 'testuser' },
}));

vi.mock('@/lib/auth/get-current-user', () => ({
  getCurrentUser: vi.fn(async () => {
    if (!mocks.currentUser) {
      const { AuthError } = await import('@/lib/auth/errors');
      throw new AuthError('未授权访问', 'UNAUTHORIZED');
    }
    return mocks.currentUser;
  }),
}));

vi.mock('@repo/providers', () => ({
  createProvider: () => () => ({}),
}));

import { POST } from './route';

describe('POST /api/chat/distill-faq (TC06: 对话提炼 FAQ API)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupAiSdkMocks();
    mocks.currentUser = { id: 'user_1', username: 'testuser' };
    generateTextMock.mockResolvedValue({
      text: JSON.stringify({
        question: '如何申请差旅报销？',
        answer: '进入财务系统，在日常报销中填写行程单并上传发票。',
        similarQuestions: ['差旅报销流程是什么', '怎么报销出差费用'],
      }),
    } as any);
  });

  it('断言 1: 未登录返回 HTTP 401', async () => {
    mocks.currentUser = null as any;
    const req = new NextRequest('http://localhost:3000/api/chat/distill-faq', {
      method: 'POST',
      body: JSON.stringify({
        userQuery: '怎么报销',
        aiResponse: '在财务系统操作',
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  it('断言 2: 请求体字段缺失返回 HTTP 400', async () => {
    const req = new NextRequest('http://localhost:3000/api/chat/distill-faq', {
      method: 'POST',
      body: JSON.stringify({
        userQuery: '',
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it('断言 3: 正常模型调用提取标准问答并返回 200 与 isFallback=false', async () => {
    const req = new NextRequest('http://localhost:3000/api/chat/distill-faq', {
      method: 'POST',
      body: JSON.stringify({
        userQuery: '那个，请问咱们公司怎么申请出差报销来着？',
        aiResponse: '好的！关于出差报销，您可以直接进入财务系统提交申请。',
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.question).toBe('如何申请差旅报销？');
    expect(json.data.answer).toBe('进入财务系统，在日常报销中填写行程单并上传发票。');
    expect(json.data.similarQuestions).toEqual(['差旅报销流程是什么', '怎么报销出差费用']);
    expect(json.data.isFallback).toBe(false);
  });

  it('断言 4: 模型调用抛出异常时平滑降级返回 isFallback=true 且状态码为 200', async () => {
    generateTextMock.mockRejectedValue(new Error('上游网络异常'));
    const req = new NextRequest('http://localhost:3000/api/chat/distill-faq', {
      method: 'POST',
      body: JSON.stringify({
        userQuery: '口语化问题内容',
        aiResponse: '口语化回答内容',
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.question).toBe('口语化问题内容');
    expect(json.data.answer).toBe('口语化回答内容');
    expect(Array.isArray(json.data.similarQuestions)).toBe(true);
    expect(json.data.similarQuestions).toEqual([]);
    expect(json.data.isFallback).toBe(true);
    expect(json.data.fallbackReferenceOnly).toBe(true);
    expect(json.data.referenceOriginalQuery).toBe('口语化问题内容');
    expect(json.data.referenceOriginalAnswer).toBe('口语化回答内容');
  });

  it('断言 5: 部分有据时升级提示词并二次清洗含缺失主题的相似问', async () => {
    generateTextMock.mockResolvedValueOnce({
      text: JSON.stringify({
        question: '2025 年差旅报销标准是多少？',
        answer: '2025 年差旅报销标准为 500 元/天。',
        similarQuestions: [
          '2025 出差补贴多少',
          '2026 Q4 报销标准是多少',
          '补充协议里的差旅标准',
        ],
      }),
    } as any);

    const req = new NextRequest('http://localhost:3000/api/chat/distill-faq', {
      method: 'POST',
      body: JSON.stringify({
        userQuery: '2025 年和 2026 Q4 的差旅报销标准分别是多少？补充协议有变化吗？',
        aiResponse: '2025 年为 500 元/天；暂未查到 2026 Q4 数据与补充协议。',
        evidenceGap: { partial: true, missingSummary: '缺少 2026 Q4、补充协议 数据' },
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.isFallback).toBe(false);
    expect(json.data.requiresScopeNarrowing).toBe(true);
    expect(json.data.similarQuestions).toEqual(['2025 出差补贴多少']);
    expect(json.data.removedSimilarQuestions).toEqual([
      '2026 Q4 报销标准是多少',
      '补充协议里的差旅标准',
    ]);

    const promptArg = generateTextMock.mock.calls[0]?.[0] as { system?: string; prompt?: string };
    expect(promptArg?.system).toContain('仅提炼有据部分');
    expect(promptArg?.prompt).toContain('2026 Q4');
  });

  it('断言 6: 中断回答且模型失败时返回仅对照降级，不编造相似问且要求完整性确认', async () => {
    generateTextMock.mockRejectedValueOnce(new Error('LLM_TIMEOUT'));

    const req = new NextRequest('http://localhost:3000/api/chat/distill-faq', {
      method: 'POST',
      body: JSON.stringify({
        userQuery: '请问退款和违约金的区别是什么？',
        aiResponse: '退款是指退还已付款项，关于违约金的部分',
        sourceDeliveryState: 'stopped',
        evidenceGap: { partial: true, missingSummary: '缺少违约金条款' },
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.isFallback).toBe(true);
    expect(json.data.fallbackReferenceOnly).toBe(true);
    expect(json.data.similarQuestions).toEqual([]);
    expect(json.data.referenceOriginalQuery).toBe('请问退款和违约金的区别是什么？');
    expect(json.data.referenceOriginalAnswer).toBe('退款是指退还已付款项，关于违约金的部分');
    expect(json.data.requiresCompletenessConfirmation).toBe(true);
    expect(json.data.requiresScopeNarrowing).toBe(true);
  });

  it('断言 7: 中断回答正常提炼时提示词禁止脑补缺失后文并返回 requiresCompletenessConfirmation=true', async () => {
    generateTextMock.mockResolvedValueOnce({
      text: JSON.stringify({
        question: '如何提交报销？',
        answer: '登录财务系统填写单据。',
        similarQuestions: ['报销怎么提交'],
      }),
    } as any);

    const req = new NextRequest('http://localhost:3000/api/chat/distill-faq', {
      method: 'POST',
      body: JSON.stringify({
        userQuery: '如何提交报销？',
        aiResponse: '登录财务系统填写单据，后续审批',
        sourceDeliveryState: 'incomplete',
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.requiresCompletenessConfirmation).toBe(true);
    expect(json.data.requiresScopeNarrowing).toBe(false);
    const promptArg = generateTextMock.mock.calls[0]?.[0] as { system?: string };
    expect(promptArg?.system).toContain('禁止脑补缺失后文');
  });

  it('断言 8: stop_requested 触发完整性确认；部分有据但缺失主题列表为空时不输出空括号', async () => {
    generateTextMock.mockResolvedValueOnce({
      text: JSON.stringify({
        question: '如何提交报销？',
        answer: '登录财务系统填写单据。',
        similarQuestions: [],
      }),
    } as any);

    const req = new NextRequest('http://localhost:3000/api/chat/distill-faq', {
      method: 'POST',
      body: JSON.stringify({
        userQuery: '如何提交报销？',
        aiResponse: '登录财务系统填写单据。',
        sourceDeliveryState: 'stop_requested',
        evidenceGap: { partial: true },
        missingTopics: [],
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.requiresCompletenessConfirmation).toBe(true);
    expect(json.data.requiresScopeNarrowing).toBe(true);
    const promptArg = generateTextMock.mock.calls[0]?.[0] as { system?: string };
    expect(promptArg?.system).toContain('仅提炼有据部分');
    expect(promptArg?.system).not.toContain('（缺失或未查到的子主题包括：）');
  });
});
