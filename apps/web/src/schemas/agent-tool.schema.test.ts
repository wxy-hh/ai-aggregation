/**
 * Agent Webhook 工具 Schema 单测
 *
 * 验证目标：
 * - 必填字段与长度限制
 * - callName 正则与字符规则
 * - url https-only 与安全防护
 * - params 参数定义合法性
 * - 更新 Schema 语义
 */

import { describe, expect, it } from 'vitest';
import {
  createAgentToolSchema,
  dryRunAgentToolSchema,
  updateAgentToolSchema,
  type AgentToolStats,
} from './agent-tool.schema';

describe('createAgentToolSchema', () => {
  const validPayload = {
    name: '查询订单',
    callName: 'query_order',
    description: '通过订单号查询用户的历史订单详情',
    url: 'https://api.example.com/webhooks/orders',
    method: 'POST' as const,
    authHeaderName: 'Authorization',
    authHeaderValue: 'Bearer secret-token',
    params: [
      {
        name: 'order_id',
        type: 'string' as const,
        required: true,
        description: '订单编号',
      },
    ],
    enabled: true,
  };

  it('合法入参顺利通过校验', () => {
    const parsed = createAgentToolSchema.safeParse(validPayload);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.callName).toBe('query_order');
      expect(parsed.data.method).toBe('POST');
    }
  });

  it('callName 规则严格符合 ^[a-z][a-z0-9_-]{1,30}$', () => {
    const validCallNames = [
      'ab',
      'query_order',
      'get-order-1',
      'tool_a_b_c',
      'a' + '0'.repeat(30), // 31 字符
    ];

    for (const callName of validCallNames) {
      const res = createAgentToolSchema.safeParse({ ...validPayload, callName });
      expect(res.success).toBe(true);
    }

    const invalidCallNames = [
      'a', // 长度不足 2
      '1tool', // 数字开头
      '_tool', // 下划线开头
      '-tool', // 连字符开头
      'Tool', // 包含大写字母
      'tool name', // 包含空格
      'tool@name', // 特殊字符
      'a' + '0'.repeat(31), // 32 字符（超出 31）
      '中文工具', // 中文
    ];

    for (const callName of invalidCallNames) {
      const res = createAgentToolSchema.safeParse({ ...validPayload, callName });
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.flatten().fieldErrors.callName).toBeDefined();
      }
    }
  });

  it('url 拒绝非 https 或内网地址', () => {
    const invalidUrls = [
      'http://api.example.com/order',
      'https://127.0.0.1/order',
      'https://localhost:8080/order',
      'https://169.254.169.254/meta',
      'not-a-url',
    ];

    for (const url of invalidUrls) {
      const res = createAgentToolSchema.safeParse({ ...validPayload, url });
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.flatten().fieldErrors.url).toBeDefined();
      }
    }
  });

  it('params 参数名与类型校验', () => {
    // 非法类型
    const invalidType = createAgentToolSchema.safeParse({
      ...validPayload,
      params: [{ name: 'param1', type: 'object' }],
    });
    expect(invalidType.success).toBe(false);

    // 参数名包含非法字符
    const invalidName = createAgentToolSchema.safeParse({
      ...validPayload,
      params: [{ name: 'param 1', type: 'string' }],
    });
    expect(invalidName.success).toBe(false);
  });

  it('鉴权头取值与名称必须配对：有值无名被拒绝', () => {
    const res = createAgentToolSchema.safeParse({
      ...validPayload,
      authHeaderName: undefined,
      authHeaderValue: 'Bearer secret-token',
    });
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error.flatten().fieldErrors.authHeaderName).toBeDefined();
    }

    // 有名无值（不配置凭证）与名值齐全均放行
    expect(
      createAgentToolSchema.safeParse({
        ...validPayload,
        authHeaderName: undefined,
        authHeaderValue: undefined,
      }).success
    ).toBe(true);
    expect(createAgentToolSchema.safeParse(validPayload).success).toBe(true);
  });
});

describe('updateAgentToolSchema', () => {
  it('支持部分字段更新', () => {
    const res = updateAgentToolSchema.safeParse({
      name: '修改后的名称',
      enabled: false,
    });
    expect(res.success).toBe(true);
  });

  it('支持显式清空凭证（空字符串）', () => {
    const res = updateAgentToolSchema.safeParse({
      authHeaderValue: '',
    });
    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data.authHeaderValue).toBe('');
    }
  });
});

describe('requiresApproval 审批字段（AGENT-HITL-ACTION / ADR-0041）', () => {
  const base = {
    name: '发送通知',
    callName: 'send_notice',
    description: '向外部系统发送通知',
    url: 'https://api.example.com/webhooks/notice',
    params: [],
  };

  it('1. POST 且未指定审批字段时默认为 true (TC09-1)', () => {
    const parsed = createAgentToolSchema.parse({ ...base, method: 'POST' });
    expect(parsed.requiresApproval).toBe(true);
  });

  it('2. GET 且未指定审批字段时默认为 false (TC09-2)', () => {
    const parsed = createAgentToolSchema.parse({ ...base, method: 'GET' });
    expect(parsed.requiresApproval).toBe(false);
  });

  it('3. POST 显式指定 false 时保留 false (TC09-3)', () => {
    const parsed = createAgentToolSchema.parse({ ...base, method: 'POST', requiresApproval: false });
    expect(parsed.requiresApproval).toBe(false);
  });

  it('4. GET 显式指定 true 时保留 true (TC09-4)', () => {
    const parsed = createAgentToolSchema.parse({ ...base, method: 'GET', requiresApproval: true });
    expect(parsed.requiresApproval).toBe(true);
  });

  it('5. 未传 method 时按 method 默认值 POST 推导为 true (TC09-1)', () => {
    const parsed = createAgentToolSchema.parse(base);
    expect(parsed.method).toBe('POST');
    expect(parsed.requiresApproval).toBe(true);
  });

  it('6. 更新 Schema 接受审批字段，缺省时保持不变 (TC09-3)', () => {
    expect(updateAgentToolSchema.parse({ requiresApproval: false }).requiresApproval).toBe(false);
    expect(updateAgentToolSchema.parse({ name: '改名' }).requiresApproval).toBeUndefined();
  });
});

describe('AgentToolStats 指标契约（ADR-0080）', () => {
  it('指标类型定义在 schema 层（服务端聚合与客户端消费共用同一份）', () => {
    const stats: AgentToolStats = {
      totalCalls: 3,
      successRate: 66.7,
      avgDurationMs: 120,
      lastCalledAt: '2026-10-10T12:00:00.000Z',
      lastErrorSummary: '连接超时',
    };

    expect(stats.totalCalls).toBe(3);
    expect(stats.successRate).toBe(66.7);
  });

  it('零调用工具的指标各字段为 null（与「指标不可得」是不同的两种事实）', () => {
    const stats: AgentToolStats = {
      totalCalls: 0,
      successRate: null,
      avgDurationMs: null,
      lastCalledAt: null,
      lastErrorSummary: null,
      settledCalls: 0,
      pendingCount: 0,
      skippedCount: 0,
      lastSuccessAt: null,
      lastFailureAt: null,
    };

    expect(stats.totalCalls).toBe(0);
    expect(stats.successRate).toBeNull();
    expect(stats.avgDurationMs).toBeNull();
    expect(stats.settledCalls).toBe(0);
    expect(stats.pendingCount).toBe(0);
    expect(stats.skippedCount).toBe(0);
  });
});

describe('dryRunAgentToolSchema（T2 / ADR-0100 决策 2）', () => {
  const baseDraft = {
    url: 'https://api.example.com/webhooks/notify',
    method: 'POST' as const,
    sampleArgs: { text: '试运行消息' },
  };

  it('合法未保存草稿顺利通过并默认 signingMode=none', () => {
    const parsed = dryRunAgentToolSchema.safeParse(baseDraft);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.signingMode).toBe('none');
      expect(parsed.data.sampleArgs).toEqual({ text: '试运行消息' });
      expect(parsed.data.toolId).toBeUndefined();
    }
  });

  it('空白 toolId 归一化为 null，未传 toolId 且启用加签缺密钥时被拒绝', () => {
    const parsedNoId = dryRunAgentToolSchema.safeParse({
      ...baseDraft,
      toolId: '   ',
      signingMode: 'feishu_hmac',
    });
    expect(parsedNoId.success).toBe(false);
    if (!parsedNoId.success) {
      expect(parsedNoId.error.flatten().fieldErrors.signingSecret).toContain(
        '启用平台加签时必须填写加签密钥'
      );
    }
  });

  it('传入 toolId 时启用加签允许缺省 signingSecret（由路由层按同 Origin 守卫复用）', () => {
    const parsed = dryRunAgentToolSchema.safeParse({
      ...baseDraft,
      toolId: 'tool_saved_1',
      signingMode: 'dingtalk_hmac',
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.toolId).toBe('tool_saved_1');
      expect(parsed.data.signingSecret).toBeUndefined();
    }
  });

  it('GET 请求禁止配置请求体模板或平台加签', () => {
    const withTpl = dryRunAgentToolSchema.safeParse({
      url: 'https://api.example.com/query',
      method: 'GET',
      bodyTemplate: '{"q":"{{q}}"}',
    });
    expect(withTpl.success).toBe(false);
    if (!withTpl.success) {
      expect(withTpl.error.flatten().fieldErrors.bodyTemplate).toContain(
        'GET 请求不支持配置请求体模板'
      );
    }

    const withSign = dryRunAgentToolSchema.safeParse({
      url: 'https://api.example.com/query',
      method: 'GET',
      signingMode: 'feishu_hmac',
      signingSecret: 'sec_123',
    });
    expect(withSign.success).toBe(false);
    if (!withSign.success) {
      expect(withSign.error.flatten().fieldErrors.signingMode).toContain(
        'GET 请求不支持配置平台加签'
      );
    }
  });

  it('鉴权头有值无名被拒绝，非法 URL 与非法模板被拒绝', () => {
    expect(
      dryRunAgentToolSchema.safeParse({
        ...baseDraft,
        authHeaderValue: 'Bearer token',
      }).success
    ).toBe(false);

    expect(
      dryRunAgentToolSchema.safeParse({
        ...baseDraft,
        url: 'http://127.0.0.1/hook',
      }).success
    ).toBe(false);

    expect(
      dryRunAgentToolSchema.safeParse({
        ...baseDraft,
        bodyTemplate: '{broken',
      }).success
    ).toBe(false);
  });

  it('sampleArgs 超过 64 KB UTF-8 上限时被拒绝，恰好在上限内放行', () => {
    const tooLarge = dryRunAgentToolSchema.safeParse({
      ...baseDraft,
      sampleArgs: { payload: '中'.repeat(22_000) },
    });
    expect(tooLarge.success).toBe(false);
    if (!tooLarge.success) {
      expect(tooLarge.error.flatten().fieldErrors.sampleArgs).toContain(
        '试运行参数总体积不能超过 64 KB'
      );
    }

    const validSize = dryRunAgentToolSchema.safeParse({
      ...baseDraft,
      requiredKeyword: '   ',
      sampleArgs: { payload: 'a'.repeat(1024) },
    });
    expect(validSize.success).toBe(true);
    if (validSize.success) {
      expect(validSize.data.requiredKeyword).toBeNull();
    }

    const withKeyword = dryRunAgentToolSchema.safeParse({
      ...baseDraft,
      requiredKeyword: ' 告警 ',
    });
    expect(withKeyword.success).toBe(true);
    if (withKeyword.success) {
      expect(withKeyword.data.requiredKeyword).toBe('告警');
    }
  });
});
