/**
 * tool-mentions.test.ts —— @工具快捷点名纯函数单元测试（T5）
 */

import { describe, it, expect } from 'vitest';
import {
  detectActiveMention,
  buildMentionableToolsList,
  removeMentionQueryFromText,
  formatMentionedToolsPrompt,
  type MentionableToolItem,
} from './tool-mentions';
import type { SanitizedAgentTool } from '@/lib/api/agent-tools';
import type { EnabledMcpToolItem } from '@/lib/api/mcp-servers';

const webhookEnabled: SanitizedAgentTool = {
  id: 'wh_1',
  userId: 'u_1',
  name: '飞书告警群',
  callName: 'feishu_alert',
  description: '发送运维告警到飞书',
  url: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc',
  method: 'POST',
  authHeaderName: null,
  hasAuthHeaderValue: false,
  params: [],
  enabled: true,
  requiresApproval: true,
  createdAt: '2026-12-25T00:00:00.000Z',
  updatedAt: '2026-12-25T00:00:00.000Z',
};

const webhookDisabled: SanitizedAgentTool = {
  ...webhookEnabled,
  id: 'wh_2',
  name: '已停用机器人',
  callName: 'disabled_bot',
  enabled: false,
};

const mcpItem: EnabledMcpToolItem = {
  serverId: 'srv_1',
  serverName: 'Notion 服务',
  toolName: 'search_pages',
  modelToolName: 'mcp_srv1_search_pages',
  description: '搜索工作区页面',
  allowAutoExecute: false,
  serverHealthStatus: 'unhealthy',
  serverHealthError: '连接超时',
};

describe('detectActiveMention', () => {
  it('在行首、空格与中文标点后正确匹配 @query', () => {
    expect(detectActiveMention('@飞书', 3)).toEqual({ start: 0, end: 3, query: '飞书' });
    expect(detectActiveMention('请用 @feishu', 10)).toEqual({ start: 3, end: 10, query: 'feishu' });
    expect(detectActiveMention('总结一下，@', 6)).toEqual({ start: 5, end: 6, query: '' });
  });

  it('不误触发邮箱地址或包含空白的跨词片段', () => {
    expect(detectActiveMention('联系我 user@example.com', 22)).toBeNull();
    expect(detectActiveMention('@飞书 明天再发', 9)).toBeNull();
    expect(detectActiveMention('没有提及符号', 6)).toBeNull();
  });
});

describe('buildMentionableToolsList', () => {
  it('严格排除全局停用 Webhook，保留全局启用 Webhook/MCP 与预留连接器并标记 sessionDisabled', () => {
    const connector: MentionableToolItem = {
      kind: 'connector',
      modelToolName: 'yuque_create_doc',
      displayName: '语雀新建文档',
      description: '归档至语雀知识库',
      overrideKeys: ['yuque_create_doc'],
      requiresApproval: true,
      sessionDisabled: false,
    };

    const list = buildMentionableToolsList({
      userTools: [webhookEnabled, webhookDisabled],
      mcpTools: [mcpItem],
      connectorTools: [connector],
      toolOverrides: {
        feishu_alert: false,
        'srv_1:search_pages': false,
      },
    });

    expect(list.map((i) => i.modelToolName)).toEqual([
      'wh_feishu_alert',
      'mcp_srv1_search_pages',
      'yuque_create_doc',
    ]);
    expect(list[0]).toMatchObject({
      kind: 'webhook',
      requiresApproval: true,
      sessionDisabled: true,
    });
    expect(list[1]).toMatchObject({
      kind: 'mcp',
      serverName: 'Notion 服务',
      serverHealthStatus: 'unhealthy',
      requiresApproval: true,
      sessionDisabled: true,
    });
    expect(list[2].kind).toBe('connector');

    // 未配置会话覆盖且 Webhook 描述为空时：sessionDisabled 必须为 false，描述使用兜底文案
    const cleanList = buildMentionableToolsList({
      userTools: [{ ...webhookEnabled, description: '' }],
      mcpTools: [mcpItem],
      toolOverrides: {},
    });
    expect(cleanList[0].sessionDisabled).toBe(false);
    expect(cleanList[0].description).toBe('自定义 Webhook 工具 (POST)');
    expect(cleanList[1].sessionDisabled).toBe(false);
  });

  it('支持按名称、模型名、服务名与描述不区分大小写筛选', () => {
    const list = buildMentionableToolsList({
      userTools: [webhookEnabled],
      mcpTools: [mcpItem],
      toolOverrides: {},
      query: 'notion',
    });
    expect(list).toHaveLength(1);
    expect(list[0].modelToolName).toBe('mcp_srv1_search_pages');
  });
});

describe('removeMentionQueryFromText 与 formatMentionedToolsPrompt', () => {
  it('移除 @query 片段并避免产生双空格', () => {
    const res = removeMentionQueryFromText('请帮我 @fei 发送告警', {
      start: 4,
      end: 8,
      query: 'fei',
    });
    expect(res.nextText).toBe('请帮我 发送告警');
    expect(res.nextCursor).toBe(4);
  });

  it('空数组返回 undefined，非空数组生成强调用意图且保留复合检索与审批约束', () => {
    expect(formatMentionedToolsPrompt([])).toBeUndefined();
    const prompt = formatMentionedToolsPrompt([
      { name: 'wh_feishu_alert', displayName: '飞书告警群' },
      { name: 'web_search' },
    ]);
    expect(prompt).toContain('wh_feishu_alert（飞书告警群）');
    expect(prompt).toContain('- web_search');
    expect(prompt).toContain('复合任务');
    expect(prompt).toContain('不得绕过审批');
  });
});
