import { describe, expect, it, vi } from 'vitest';
import type { UserWebhookTool } from '@repo/db';
import { validateToolArgs } from '@/lib/agent/registry';
import { adaptFeishuWebhookTool, createUserWebhookToolsSnapshot, detectFeishuPayloadMode } from './user-webhook';

const { executeWebhookToolMock, writeAuditRecordMock } = vi.hoisted(() => ({
  executeWebhookToolMock: vi.fn(),
  writeAuditRecordMock: vi.fn(async () => {}),
}));

vi.mock('@/lib/webhook/executor', () => ({
  executeWebhookTool: executeWebhookToolMock,
  writeAuditRecord: writeAuditRecordMock,
  tryExtractHostname: (url: string) => {
    try {
      return new URL(url).hostname;
    } catch {
      return 'unknown-host';
    }
  },
}));

function makeFeishuTool(overrides: Partial<UserWebhookTool> = {}): UserWebhookTool {
  return {
    id: 'wh-feishu-1',
    userId: 'u1',
    name: '飞书群机器人',
    callName: 'feishu_bot',
    description: '将对话结果或通知推送到飞书群',
    url: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-token',
    method: 'POST',
    authHeaderName: null,
    authHeaderValueEnc: null,
    params: [
      { name: 'msg_type', type: 'string', required: true, description: '消息类型' },
      { name: 'content', type: 'string', required: true, description: '消息内容' },
    ],
    enabled: true,
    requiresApproval: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as UserWebhookTool;
}

describe('飞书 Webhook 工具模型侧适配 (adaptFeishuWebhookTool / user-webhook)', () => {
  it('需审批的飞书 msg_type + content 工具：放宽参数为可选、注入 20 KB 防抄录提示、保留并拼接参数说明、标记 msg_type_content', () => {
    const rawParams = [
      { name: 'msg_type', type: 'string', required: true, description: '消息类型' },
      { name: 'content', type: 'string', required: true },
      { name: 'remark', type: 'string', required: true, description: '备注信息' },
    ];
    const adapted = adaptFeishuWebhookTool(
      'open.feishu.cn',
      rawParams,
      '将对话结果或通知推送到飞书群',
      true
    );
    expect(adapted.feishuPayloadMode).toBe('msg_type_content');
    const adaptedList = adapted.params as Array<{ name: string; required?: boolean; description?: string }>;
    expect(adaptedList[0]).toMatchObject({
      name: 'msg_type',
      required: false,
      description: expect.stringContaining('消息类型（可选：'),
    });
    expect(adaptedList[1]).toMatchObject({
      name: 'content',
      required: false,
      description: expect.stringMatching(/^（可选：/),
    });
    expect(adaptedList[2]).toEqual({ name: 'remark', type: 'string', required: true, description: '备注信息' });

    const snapshot = createUserWebhookToolsSnapshot([makeFeishuTool()]);
    const spec = snapshot.registry.get('wh_feishu_bot')!;
    expect(spec.description).toContain('20 KB');
    expect(spec.description).toContain('严禁在参数中复述或拷贝长报告全文');
    expect(spec.description).toContain('≤500 字');
    expect(spec.approval?.feishuPayloadMode).toBe('msg_type_content');
    expect(spec.approval?.feishuHasBodyTemplate).toBeUndefined();
    expect(spec.approval?.feishuHasTitleParam).toBeUndefined();

    // 模型传 {} 或仅传 { msg_type: 'text' } 均可通过 schema 校验，不必拷贝 7,862 字全文
    expect(validateToolArgs(spec, {}).ok).toBe(true);
    expect(validateToolArgs(spec, { msg_type: 'text' }).ok).toBe(true);
  });

  it('需审批的飞书纯 text 参数工具（如预置模板/告警机器人）：放宽 text 为可选并标记 plain_text', () => {
    const tool = makeFeishuTool({
      id: 'wh-feishu-alert',
      callName: 'feishu_alert',
      params: [{ name: 'text', type: 'string', required: true, description: '推送文本' }],
    });
    const snapshot = createUserWebhookToolsSnapshot([tool]);
    const spec = snapshot.registry.get('wh_feishu_alert')!;
    expect(spec.description).toContain('20 KB');
    expect(spec.approval?.feishuPayloadMode).toBe('plain_text');
    expect(validateToolArgs(spec, {}).ok).toBe(true);
  });

  it('免审批的飞书工具（requiresApproval=false）：保留原必填校验，仅追加 20 KB 上限提示', () => {
    const tool = makeFeishuTool({ requiresApproval: false });
    const snapshot = createUserWebhookToolsSnapshot([tool]);
    const spec = snapshot.registry.get('wh_feishu_bot')!;
    expect(spec.approval).toBeUndefined();
    expect(spec.description).toContain('20 KB');
    expect(spec.description).toContain('切勿推送超长报告全文');
    // 免审批时模型仍需自己填全必填参数，传 {} 校验失败
    expect(validateToolArgs(spec, {}).ok).toBe(false);
  });

  it('非飞书域名工具：params 与 description 逐字保持原样且不携带 feishuPayloadMode', () => {
    const rawParams = [{ name: 'text', type: 'string', required: true, description: '通知内容' }];
    const adapted = adaptFeishuWebhookTool(
      'oapi.dingtalk.com',
      rawParams,
      '发送到钉钉群',
      true
    );
    expect(adapted).toEqual({
      params: rawParams,
      description: '发送到钉钉群',
    });
  });

  it('飞书域名含无关自定义字段的需审批工具：不放宽非 content/text 字段也不设 feishuPayloadMode', () => {
    // 飞书域名含无关自定义字段的需审批工具：不放宽非 content/text 字段也不设 feishuPayloadMode
    const rawParams = [{ name: 'title', type: 'string', required: true, description: '标题' }];
    const adapted = adaptFeishuWebhookTool('open.feishu.cn', rawParams, '自定义通知', true);
    expect(adapted.feishuPayloadMode).toBeUndefined();
    expect(adapted.params).toBe(rawParams);
    expect(adapted.description).toContain('20 KB');
  });

  it('仅声明 content 未声明 msg_type（含参数名空白）→ 自动补全可选 msg_type，恢复校验不剥离服务端注入字段', () => {
    const tool = makeFeishuTool({
      params: [{ name: ' content ', type: 'string', required: true, description: '正文' }],
    });
    const snapshot = createUserWebhookToolsSnapshot([tool]);
    const spec = snapshot.registry.get('wh_feishu_bot')!;
    expect(spec.approval?.feishuPayloadMode).toBe('msg_type_content');

    // 模型传 {} 与恢复校验传 { msg_type: 'text', content: '...' } 均必须完整保留，不得被 z.object 剥离 msg_type
    expect(validateToolArgs(spec, {})).toEqual({ ok: true, args: {} });
    const injected = { msg_type: 'text', content: JSON.stringify({ text: '要点摘要' }) };
    expect(validateToolArgs(spec, injected)).toEqual({ ok: true, args: injected });
  });

  it('带空白的 plain_text 工具：参数名规范化且不额外强加 msg_type 字段', () => {
    const tool = makeFeishuTool({
      callName: 'feishu_alert',
      params: [{ name: ' text ', type: 'string', required: true }],
    });
    const snapshot = createUserWebhookToolsSnapshot([tool]);
    const spec = snapshot.registry.get('wh_feishu_alert')!;
    expect(spec.approval?.feishuPayloadMode).toBe('plain_text');
    expect(spec.displayName).toBe('飞书群机器人');
    expect(spec.approval?.displayName).toBe('飞书群机器人');
    expect(detectFeishuPayloadMode(tool.params)).toBe('plain_text');
    expect(detectFeishuPayloadMode([{ name: 'card', type: 'object' }])).toBeUndefined();
    expect(validateToolArgs(spec, { msg_type: 'text', text: '摘要' })).toEqual({
      ok: true,
      args: { text: '摘要' },
    });
  });

  it('配置 requiredKeyword 时，模型侧描述追加明确关键词要求提示', () => {
    const tool = makeFeishuTool({ requiredKeyword: '告警' });
    const snapshot = createUserWebhookToolsSnapshot([tool]);
    const spec = snapshot.registry.get('wh_feishu_bot')!;
    expect(spec.description).toContain('必须包含关键词');
    expect(spec.description).toContain('告警');
  });

  it('飞书卡片模板工具：识别 feishuHasBodyTemplate 与 feishuHasTitleParam 并写入 approval 元数据', () => {
    const cardTool = makeFeishuTool({
      callName: 'feishu_card',
      bodyTemplate: JSON.stringify({
        msg_type: 'interactive',
        card: {
          header: { title: { tag: 'plain_text', content: '{{title}}' } },
          elements: [{ tag: 'markdown', content: '{{text}}' }],
        },
      }),
      params: [
        { name: 'title', type: 'string', required: false, description: '卡片标题' },
        { name: 'text', type: 'string', required: true, description: '卡片正文' },
      ],
    });
    const snapshot = createUserWebhookToolsSnapshot([cardTool]);
    const spec = snapshot.registry.get('wh_feishu_card')!;
    expect(spec.approval?.feishuPayloadMode).toBe('plain_text');
    expect(spec.approval?.feishuHasBodyTemplate).toBe(true);
    expect(spec.approval?.feishuHasTitleParam).toBe(true);
  });
});
