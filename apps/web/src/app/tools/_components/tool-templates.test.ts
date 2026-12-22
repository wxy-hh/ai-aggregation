/**
 * tool-templates.test.ts —— 工具配置模板常量与 DTO 校验测试
 *
 * 覆盖的规格与验收标准（工单 05 / spec §E1-E3）：
 * 1. 模板常量表（客户端安全，无密钥）：feishu_bot 与 dingtalk_bot；
 * 2. 固定 POST 请求、预填中文描述、消息文本参数（string / required）；
 * 3. 模板 DTO 以 createAgentToolSchema.partial() 单测锁定（防模板漂移成绕过校验的后门）；
 * 4. 补充合法 Webhook URL 后通过 createAgentToolSchema 全量校验；
 * 5. 注入非法或内网 URL 时被安全闸门拦截；
 * 6. 默认调用名接入 suggestCallName 与 CALL_NAME_REGEX 规范。
 */

import { describe, it, expect } from 'vitest';
import { createAgentToolSchema } from '@/schemas/agent-tool.schema';
import { CALL_NAME_REGEX } from '@/schemas/agent-tool-constants';
import { validateWebhookUrl } from '@/lib/webhook/validation';
import {
  TOOL_TEMPLATES,
  TOOL_TEMPLATE_LIST,
  templateToToolInput,
  templateToPartialDto,
  type ToolTemplate,
} from './tool-templates';

describe('工具配置模板（tool-templates）', () => {
  it('模板列表包含飞书、钉钉、企业微信三款 Markdown 卡片模板', () => {
    expect(TOOL_TEMPLATE_LIST).toHaveLength(3);
    expect(TOOL_TEMPLATE_LIST.map((t) => t.id)).toEqual([
      'feishu_bot',
      'dingtalk_bot',
      'wecom_bot',
    ]);
    expect(TOOL_TEMPLATES.feishu_bot.id).toBe('feishu_bot');
    expect(TOOL_TEMPLATES.dingtalk_bot.id).toBe('dingtalk_bot');
    expect(TOOL_TEMPLATES.wecom_bot.id).toBe('wecom_bot');
  });

  it('客户端安全性：模板中无任何敏感密钥、Token 或真实出站 Webhook URL', () => {
    for (const tpl of TOOL_TEMPLATE_LIST) {
      const json = JSON.stringify(tpl);
      expect(json).not.toMatch(/sk-[a-zA-Z0-9]+/);
      expect(json).not.toMatch(/Bearer\s+[a-zA-Z0-9_-]+/);
      expect(tpl.authHeaderName ?? '').toBe('');
      expect(tpl.requiresApproval).toBe(true);
      expect(tpl.securityHint.length).toBeGreaterThan(0);
      const dto = templateToToolInput(tpl);
      expect(dto.url).toBe('');
      expect(dto.signingSecret).toBeNull();
    }
  });

  it('固定 POST 方法、中文描述指导模型何时调用且预置合法 JSON bodyTemplate', () => {
    expect(TOOL_TEMPLATES.feishu_bot.method).toBe('POST');
    expect(TOOL_TEMPLATES.feishu_bot.description).toMatch(/飞书群/);
    expect(JSON.parse(TOOL_TEMPLATES.feishu_bot.bodyTemplate)).toMatchObject({
      msg_type: 'interactive',
      card: { config: { wide_screen_mode: true } },
    });

    expect(TOOL_TEMPLATES.dingtalk_bot.method).toBe('POST');
    expect(TOOL_TEMPLATES.dingtalk_bot.description).toMatch(/钉钉群/);
    expect(JSON.parse(TOOL_TEMPLATES.dingtalk_bot.bodyTemplate)).toMatchObject({
      msgtype: 'markdown',
    });

    expect(TOOL_TEMPLATES.wecom_bot.method).toBe('POST');
    expect(TOOL_TEMPLATES.wecom_bot.description).toMatch(/企业微信群/);
    expect(JSON.parse(TOOL_TEMPLATES.wecom_bot.bodyTemplate)).toMatchObject({
      msgtype: 'markdown',
    });
  });

  it('三平台参数规格：飞书 title 可选+text 必填，钉钉 title+text 必填，企微 content 必填', () => {
    expect(TOOL_TEMPLATES.feishu_bot.params.map((p) => [p.name, p.type, p.required])).toEqual([
      ['title', 'string', false],
      ['text', 'string', true],
    ]);
    expect(TOOL_TEMPLATES.dingtalk_bot.params.map((p) => [p.name, p.type, p.required])).toEqual([
      ['title', 'string', true],
      ['text', 'string', true],
    ]);
    expect(TOOL_TEMPLATES.wecom_bot.params.map((p) => [p.name, p.type, p.required])).toEqual([
      ['content', 'string', true],
    ]);
  });

  it('调用名接入合法规范，符合 CALL_NAME_REGEX 约束', () => {
    for (const tpl of TOOL_TEMPLATE_LIST) {
      expect(CALL_NAME_REGEX.test(tpl.defaultCallName)).toBe(true);
      expect(tpl.defaultCallName).toMatch(/^[a-z][a-z0-9_-]{1,30}$/);
    }
  });

  it('模板 DTO 锁定测试：通过 createAgentToolSchema.partial() 校验（防后门与字段漂移）', () => {
    const partialSchema = createAgentToolSchema.partial();

    for (const tpl of TOOL_TEMPLATE_LIST) {
      const partialDto = templateToPartialDto(tpl);
      const parseResult = partialSchema.safeParse(partialDto);
      expect(
        parseResult.success,
        `模板 ${tpl.id} 未通过 partial 校验: ${JSON.stringify(parseResult)}`
      ).toBe(true);

      if (parseResult.success) {
        expect(parseResult.data.name).toBe(tpl.defaultName);
        expect(parseResult.data.callName).toBe(tpl.defaultCallName);
        expect(parseResult.data.method).toBe('POST');
        expect(parseResult.data.requiresApproval).toBe(true);
        expect(parseResult.data.bodyTemplate).toBe(tpl.bodyTemplate.trim());
      }
    }
  });

  it('用户补填合法 Webhook 链接后，三平台模板全部通过 createAgentToolSchema 严格校验', () => {
    const samples: Array<[keyof typeof TOOL_TEMPLATES, string]> = [
      ['feishu_bot', 'https://open.feishu.cn/open-apis/bot/v2/hook/test-p0a-token-123456'],
      ['dingtalk_bot', 'https://oapi.dingtalk.com/robot/send?access_token=test-p0a-token-abcdef123'],
      ['wecom_bot', 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-wecom-key-123'],
    ];

    for (const [id, url] of samples) {
      const parsed = createAgentToolSchema.safeParse({
        ...templateToToolInput(TOOL_TEMPLATES[id]),
        url,
      });
      expect(parsed.success, `模板 ${id} 校验失败`).toBe(true);
    }
  });

  it('安全闸门：模板若被填入非法协议或内网 URL，被安全校验严格拦截', () => {
    const unsafeUrls = [
      'http://open.feishu.cn/open-apis/bot/v2/hook/xxx', // 非 https
      'https://192.168.1.1/hook', // 内网 IP
      'https://localhost:8080/hook', // 本地主机
      'not-a-valid-url', // 非法格式
    ];

    for (const unsafeUrl of unsafeUrls) {
      const validation = validateWebhookUrl(unsafeUrl);
      expect(validation.ok).toBe(false);

      const dto = {
        ...templateToToolInput(TOOL_TEMPLATES.feishu_bot),
        url: unsafeUrl,
      };
      const result = createAgentToolSchema.safeParse(dto);
      expect(result.success, `非法 URL 未被拦截: ${unsafeUrl}`).toBe(false);
    }
  });

  it('createAgentToolSchema 拒绝 GET 配置 bodyTemplate 或平台加签，且拒绝非法 JSON 模板', () => {
    const baseGet = {
      name: '查询工具',
      callName: 'query_tool',
      description: '只读查询',
      url: 'https://api.example.com/query',
      method: 'GET' as const,
      params: [],
    };
    expect(
      createAgentToolSchema.safeParse({ ...baseGet, bodyTemplate: '{"a":1}' }).success
    ).toBe(false);
    expect(
      createAgentToolSchema.safeParse({
        ...baseGet,
        signingMode: 'feishu_hmac',
        signingSecret: 'unit-key',
      }).success
    ).toBe(false);
    expect(
      createAgentToolSchema.safeParse({
        ...baseGet,
        method: 'POST',
        bodyTemplate: '{bad-json',
      }).success
    ).toBe(false);

    // requiredKeyword 空白串归一化为 null，非空则去首尾空白
    const emptyKw = createAgentToolSchema.safeParse({
      ...baseGet,
      method: 'POST',
      requiredKeyword: '   ',
    });
    expect(emptyKw.success && emptyKw.data.requiredKeyword).toBeNull();
    const trimKw = createAgentToolSchema.safeParse({
      ...baseGet,
      method: 'POST',
      requiredKeyword: '  告警  ',
    });
    expect(trimKw.success && trimKw.data.requiredKeyword).toBe('告警');
  });
});
