/**
 * Agent 自定义工具配置预置模板常量表（spec §E1 / 工单 05）
 *
 * 核心设计与安全约束：
 * 1. 客户端完全安全：无任何 API 密钥、私有凭证或真实出站 Webhook URL；
 * 2. 预置 POST 请求、指导模型调用时机的中文描述与消息文本参数；
 * 3. 模板 DTO 严格受控，以 createAgentToolSchema.partial() 锁定，杜绝格式漂移；
 * 4. 默认调用名符合 CALL_NAME_REGEX 命名规范，并可接入既有 suggestCallName 链路。
 */

import type {
  WebhookParamItem,
  CreateAgentToolFormInput,
  WebhookSigningMode,
} from '@/schemas/agent-tool.schema';

/** 单个工具模板定义类型 */
export interface ToolTemplate {
  /** 模板唯一标识 */
  id: 'feishu_bot' | 'dingtalk_bot' | 'wecom_bot';
  /** 模板标题（界面展示） */
  title: string;
  /** 模板副标题说明（界面展示） */
  subtitle: string;
  /** 模板图标标识（用于区分三平台视觉徽章） */
  icon: 'feishu' | 'dingtalk' | 'wecom';
  /** 默认工具名称 */
  defaultName: string;
  /** 默认调用名（英文，满足 CALL_NAME_REGEX 且供模型侧 wh_ 命名） */
  defaultCallName: string;
  /** 预填中文描述（指导模型何时调用） */
  description: string;
  /** 固定请求方式 */
  method: 'POST';
  /** URL 提示占位符 */
  urlPlaceholder: string;
  /** 预置参数列表 */
  params: WebhookParamItem[];
  /** 可选鉴权头名称（群机器人默认无需单独请求头鉴权） */
  authHeaderName?: string;
  /** 合法 JSON 对象请求体模板（T1 / ADR-0100） */
  bodyTemplate: string;
  /** 是否默认需要调用前确认（外部写操作显式开启） */
  requiresApproval: true;
  /** 预置加签模式 */
  signingMode: WebhookSigningMode;
  /** 平台安全设置引导文案 */
  securityHint: string;
}

/** 飞书交互式 Markdown 卡片模板 */
const FEISHU_CARD_TEMPLATE = JSON.stringify(
  {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: {
        title: { tag: 'plain_text', content: '{{title}}' },
      },
      elements: [{ tag: 'markdown', content: '{{text}}' }],
    },
  },
  null,
  2
);

/** 钉钉 Markdown 消息模板 */
const DINGTALK_MARKDOWN_TEMPLATE = JSON.stringify(
  {
    msgtype: 'markdown',
    markdown: {
      title: '{{title}}',
      text: '{{text}}',
    },
  },
  null,
  2
);

/** 企业微信 Markdown 消息模板 */
const WECOM_MARKDOWN_TEMPLATE = JSON.stringify(
  {
    msgtype: 'markdown',
    markdown: {
      content: '{{content}}',
    },
  },
  null,
  2
);

/**
 * 预置模板常量字典（飞书群机器人 / 钉钉群机器人 / 企业微信群机器人）
 */
export const TOOL_TEMPLATES: Record<'feishu_bot' | 'dingtalk_bot' | 'wecom_bot', ToolTemplate> = {
  feishu_bot: {
    id: 'feishu_bot',
    title: '飞书群机器人',
    subtitle: '以 Markdown 交互卡片将结果或通知推送至飞书群聊',
    icon: 'feishu',
    defaultName: '飞书群机器人',
    defaultCallName: 'feishu_bot',
    description: '当需要把消息、通知或 Markdown 报告摘要推送到飞书群时调用此工具',
    method: 'POST',
    urlPlaceholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/...',
    params: [
      {
        name: 'title',
        type: 'string',
        required: false,
        description: '可选的卡片标题，留空时自动使用「消息通知」',
      },
      {
        name: 'text',
        type: 'string',
        required: true,
        description: '需要发送到飞书群的 Markdown 消息正文',
      },
    ],
    bodyTemplate: FEISHU_CARD_TEMPLATE,
    requiresApproval: true,
    signingMode: 'none',
    securityHint: '若飞书群机器人开启了「签名校验」或「自定义关键词」，请在下一步高级设置中填写对应密钥或关键词。',
  },
  dingtalk_bot: {
    id: 'dingtalk_bot',
    title: '钉钉群机器人',
    subtitle: '以 Markdown 富文本将结果或通知推送至钉钉群聊',
    icon: 'dingtalk',
    defaultName: '钉钉群机器人',
    defaultCallName: 'dingtalk_bot',
    description: '当需要把消息、通知或 Markdown 摘要推送到钉钉群时调用此工具',
    method: 'POST',
    urlPlaceholder: 'https://oapi.dingtalk.com/robot/send?access_token=...',
    params: [
      {
        name: 'title',
        type: 'string',
        required: true,
        description: '钉钉会话列表展示的消息标题（必填）',
      },
      {
        name: 'text',
        type: 'string',
        required: true,
        description: '需要发送到钉钉群的 Markdown 消息正文',
      },
    ],
    bodyTemplate: DINGTALK_MARKDOWN_TEMPLATE,
    requiresApproval: true,
    signingMode: 'none',
    securityHint: '钉钉群机器人至少需启用「加签」或「自定义关键词」（或 IP 白名单）之一，否则上游将返回 310000 拒绝发送。',
  },
  wecom_bot: {
    id: 'wecom_bot',
    title: '企业微信群机器人',
    subtitle: '以 Markdown 消息将结果或通知推送至企业微信群聊',
    icon: 'wecom',
    defaultName: '企业微信群机器人',
    defaultCallName: 'wecom_bot',
    description: '当需要把消息、通知或 Markdown 摘要推送到企业微信群时调用此工具',
    method: 'POST',
    urlPlaceholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...',
    params: [
      {
        name: 'content',
        type: 'string',
        required: true,
        description: '需要发送到企业微信群的 Markdown 正文（上限 4096 字节）',
      },
    ],
    bodyTemplate: WECOM_MARKDOWN_TEMPLATE,
    requiresApproval: true,
    signingMode: 'none',
    securityHint: '企业微信 Markdown 正文上限为 4096 字节，超限将返回业务错误 40058。',
  },
};

/** 模板列表数组（按展示顺序） */
export const TOOL_TEMPLATE_LIST: ToolTemplate[] = [
  TOOL_TEMPLATES.feishu_bot,
  TOOL_TEMPLATES.dingtalk_bot,
  TOOL_TEMPLATES.wecom_bot,
];

/**
 * 提取模板自身预置的字段 DTO（不含 URL，专门供 createAgentToolSchema.partial() 锁定校验）
 */
export function templateToPartialDto(template: ToolTemplate) {
  return {
    name: template.defaultName,
    callName: template.defaultCallName,
    description: template.description,
    method: template.method,
    params: template.params.map((p) => ({ ...p })),
    enabled: true,
    requiresApproval: template.requiresApproval,
    bodyTemplate: template.bodyTemplate,
    signingMode: template.signingMode,
    requiredKeyword: null,
  };
}

/**
 * 将模板实体转换为创建工具表单所需的初始字段受控状态
 *
 * 注：返回的 URL 保持为空字符串，由用户后续在抽屉表单中填写真实 Webhook 地址。
 */
export function templateToToolInput(
  template: ToolTemplate
): Omit<CreateAgentToolFormInput, 'url'> & { url: string } {
  return {
    ...templateToPartialDto(template),
    url: '',
    authHeaderName: null,
    authHeaderValue: null,
    signingSecret: null,
  };
}
