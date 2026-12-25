/**
 * 工具预填共享纯函数模块（客户端安全，零 Node/数据库依赖）
 *
 * 职责：
 * 1. 统一 cURL 导入与 AI 草稿两条入口的预填 DTO 契约（ToolPrefillDto）；
 * 2. 提供占位 URL 检测（isPlaceholderWebhookUrl），供服务端与抽屉实时共用；
 * 3. 构造脱敏 AI 补全提示词（buildSafeAiCompletionPrompt），严禁将密钥或敏感查询参数送给模型。
 */

import type { ParsedCurlDto } from './parse-curl';

/** 创建工具预填 DTO（统一 cURL 导入与 AI 草稿透传至 ToolDrawer） */
export interface ToolPrefillDto extends ParsedCurlDto {
  /** 可选 JSON 对象请求体模板（来自 cURL 嵌套 JSON 自动转换） */
  bodyTemplate?: string;
  /** 鉴权配置建议（来自 AI 草稿） */
  headersGuide?: string;
  /** 安全置换警告（如内网 URL 被替换为占位符） */
  securityWarning?: string;
  /** 是否触发了本地规则兜底（LLM 不可用或返回畸形 JSON） */
  fallbackUsed?: boolean;
  /** 本地规则兜底时的中文提示 */
  fallbackNotice?: string;
  /** 是否命中示例占位地址 */
  isPlaceholderUrl?: boolean;
  /** 是否锁定 callName 不随名称自动变更（AI 草稿锁定，cURL 解除误锁） */
  lockCallName?: boolean;
  /** 预填来源标记 */
  source?: 'curl' | 'ai_draft';
}

/** 精确或子域匹配的示例占位主机名后缀 */
const PLACEHOLDER_HOST_SUFFIXES = [
  'example.com',
  'example.org',
  'example.net',
  'xxx.com',
] as const;

/** 主机名包含即判定为占位地址的特征片段 */
const PLACEHOLDER_HOST_TOKENS = [
  'placeholder',
  'your-domain',
  'yourdomain',
  'demo-domain',
  'my-domain',
] as const;

/**
 * 判定给定 Webhook 地址是否为示例占位 URL。
 * 解析失败时返回 false，避免与普通格式校验错误重叠。
 */
export function isPlaceholderWebhookUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;

  let hostname: string;
  try {
    hostname = new URL(trimmed).hostname.toLowerCase();
  } catch {
    return false;
  }

  if (!hostname) return false;

  for (const suffix of PLACEHOLDER_HOST_SUFFIXES) {
    if (hostname === suffix || hostname.endsWith(`.${suffix}`)) {
      return true;
    }
  }

  for (const token of PLACEHOLDER_HOST_TOKENS) {
    if (hostname.includes(token)) {
      return true;
    }
  }

  return false;
}

/** AI 补全提示词安全长度上限（给服务端 500 字符上限预留富余） */
const MAX_AI_COMPLETION_PROMPT_LENGTH = 450;

/**
 * 为 cURL 解析结果构造脱敏的 AI 名称与描述补全提示词。
 *
 * 安全红线：
 * - 严禁传入任何鉴权请求头名称或取值；
 * - 严禁传入 URL 查询字符串（防止 ?access_token= / ?key= 等密钥外泄）；
 * - 仅保留 origin + pathname、请求方法与参数名/类型摘要。
 */
export function buildSafeAiCompletionPrompt(
  dto: Pick<ParsedCurlDto, 'method' | 'url' | 'params'>
): string {
  let safeEndpoint = '';
  try {
    const parsed = new URL(dto.url);
    safeEndpoint = `${parsed.origin}${parsed.pathname}`;
  } catch {
    // 非法 URL 时回退剥离 query 与 fragment 后的文本
    safeEndpoint = dto.url.split('?')[0]?.split('#')[0]?.trim() || '未知接口';
  }

  const paramList = (dto.params || [])
    .slice(0, 20)
    .map((p) => `${p.name}(${p.type})`)
    .join(', ');

  const lines = [
    `请根据以下脱敏接口摘要生成简明中文工具名称、英文调用名和调用时机描述（不要编造鉴权密钥）：`,
    `方法：${dto.method}`,
    `地址：${safeEndpoint}`,
  ];
  if (paramList) {
    lines.push(`参数：${paramList}`);
  }

  const joined = lines.join('\n');
  if (joined.length <= MAX_AI_COMPLETION_PROMPT_LENGTH) {
    return joined;
  }
  return joined.slice(0, MAX_AI_COMPLETION_PROMPT_LENGTH);
}
