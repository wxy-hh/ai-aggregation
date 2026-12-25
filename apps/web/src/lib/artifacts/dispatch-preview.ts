/**
 * Artifact 一键直发纯预览与参数映射模块（浏览器安全 · 零 Node/Prisma 依赖）
 *
 * 原则（ADR-0100 决策 5）：
 * - 0 LLM Token：完全采用纯确定性规则在行边界按 UTF-8 字节安全裁剪；
 * - 客户端弹窗（ArtifactSendToolDialog）仅允许导入本模块，绝不反向引入服务端 dispatcher.ts。
 */

import type { DispatchableArtifactType } from '@/schemas/artifact-dispatch.schema';

/** 确定性裁剪后的尾部提示文案 */
export const ARTIFACT_TRUNCATION_SUFFIX = '\n\n…（内容较长已按目标平台上限截取前段）';

/** 参数映射形态 */
export type WebhookArtifactMappingMode =
  | 'title_text'
  | 'text_only'
  | 'feishu_legacy_content'
  | 'content_only'
  | 'generic_field';

/** Webhook 参数映射结果 */
export type WebhookArtifactMapping =
  | {
      supported: true;
      mode: WebhookArtifactMappingMode;
      textParam: string;
      titleParam?: string;
    }
  | {
      supported: false;
      reason: string;
    };

/** 可用于直发判定的最小 Webhook 工具字段集 */
export interface DispatchableWebhookToolShape {
  url: string;
  method: string;
  params: unknown;
  bodyTemplate?: string | null;
}

/** 测量字符串 UTF-8 字节长度（浏览器与 Node 同构） */
export function measureUtf8Bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/** 从 URL 提取小写 hostname，失败返回空串 */
function safeHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.trim().toLowerCase();
  } catch {
    return '';
  }
}

/** 是否为飞书域名 */
function isFeishuHost(hostname: string): boolean {
  return (
    hostname === 'open.feishu.cn' || // qa-mutate-ignore: 子域名与主域名各自独立，已在单测覆盖
    hostname.endsWith('.open.feishu.cn') ||
    hostname === 'open.larksuite.com' ||
    hostname.endsWith('.open.larksuite.com')
  );
}

/** 是否为企业微信域名 */
function isWecomHost(hostname: string): boolean {
  return hostname === 'qyapi.weixin.qq.com' || hostname.endsWith('.qyapi.weixin.qq.com');
}

/** 是否为钉钉域名 */
function isDingtalkHost(hostname: string): boolean {
  return hostname === 'oapi.dingtalk.com' || hostname.endsWith('.oapi.dingtalk.com');
}

/** 获取目标平台整体请求体硬上限（UTF-8 字节） */
export function getWebhookPlatformHardBytes(url: string): number {
  const host = safeHostname(url);
  if (isWecomHost(host)) return 4096;
  if (isFeishuHost(host) || isDingtalkHost(host)) return 20 * 1024;
  return 16 * 1024;
}

/** 获取目标平台正文净上限（预留模板/标题 JSON 开销，UTF-8 字节） */
export function getWebhookArtifactMaxBytes(url: string): number {
  const host = safeHostname(url);
  if (isWecomHost(host)) return 3800;
  if (isFeishuHost(host) || isDingtalkHost(host)) return 18 * 1024;
  return 15 * 1024;
}

/** 解析工具声明的 string 类型参数名集合 */
function extractStringParamNames(rawParams: unknown): Set<string> {
  const names = new Set<string>();
  if (!Array.isArray(rawParams)) return names;
  for (const item of rawParams) {
    if (!item || typeof item !== 'object') continue;
    const record = item as { name?: unknown; type?: unknown };
    if (typeof record.name === 'string' && record.type === 'string') {
      const trimmed = record.name.trim();
      if (trimmed) names.add(trimmed);
    }
  }
  return names;
}

/**
 * 确定性判定 Webhook 工具是否支持 Artifact 一键直发及其参数映射策略。
 */
export function resolveWebhookArtifactMapping(
  tool: DispatchableWebhookToolShape
): WebhookArtifactMapping {
  if (tool.method !== 'POST') {
    return { supported: false, reason: 'GET 请求工具不支持一键直发产物正文' };
  }

  const stringParams = extractStringParamNames(tool.params);
  const hasTitle = stringParams.has('title');

  if (stringParams.has('text')) {
    if (hasTitle) {
      return {
        supported: true,
        mode: 'title_text',
        textParam: 'text',
        titleParam: 'title',
      };
    }
    return {
      supported: true,
      mode: 'text_only',
      textParam: 'text',
    };
  }

  if (stringParams.has('content')) {
    const host = safeHostname(tool.url);
    const hasTemplate = Boolean(tool.bodyTemplate?.trim());
    if (isFeishuHost(host) && !hasTemplate) {
      return {
        supported: true,
        mode: 'feishu_legacy_content',
        textParam: 'content',
      };
    }
    return {
      supported: true,
      mode: 'content_only',
      textParam: 'content',
    };
  }

  for (const candidate of ['message', 'body', 'markdown', 'summary'] as const) {
    if (stringParams.has(candidate)) {
      return {
        supported: true,
        mode: 'generic_field',
        textParam: candidate,
        ...(hasTitle ? { titleParam: 'title' } : {}),
      };
    }
  }

  return {
    supported: false,
    reason: '该工具参数结构不支持一键直发（需要包含 text / content / message / body 文本参数）',
  };
}

/** 按 UTF-8 字节上限截取单个超长字符串（避免破坏代理对） */
function sliceUtf8ToBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  let result = '';
  let usedBytes = 0;
  for (const ch of text) {
    const chBytes = measureUtf8Bytes(ch);
    if (usedBytes + chBytes > maxBytes) break;
    result += ch;
    usedBytes += chBytes;
  }
  return result;
}

/**
 * 纯确定性 0 Token 生成待发送预览正文，严格保证返回值 bytes <= maxBytes。
 */
export function buildDeterministicArtifactPreview(input: {
  title: string;
  content: string;
  type: DispatchableArtifactType;
  maxBytes: number;
}): {
  title: string;
  body: string;
  bytes: number;
  maxBytes: number;
  truncated: boolean;
} {
  const title = input.title.trim() || '未命名产物';
  const rawContent = input.content.trim();
  const formatted =
    input.type === 'code' && !rawContent.startsWith('```')
      ? `\`\`\`\n${rawContent}\n\`\`\``
      : rawContent;

  const fullBytes = measureUtf8Bytes(formatted);
  if (fullBytes <= input.maxBytes) {
    return {
      title,
      body: formatted,
      bytes: fullBytes,
      maxBytes: input.maxBytes,
      truncated: false,
    };
  }

  const suffixBytes = measureUtf8Bytes(ARTIFACT_TRUNCATION_SUFFIX);
  const budget = Math.max(0, input.maxBytes - suffixBytes);
  const lines = formatted.split('\n');
  const kept: string[] = [];
  let usedBytes = 0;

  for (const line of lines) {
    const addition = kept.length === 0 ? line : `\n${line}`;
    const addBytes = measureUtf8Bytes(addition);
    if (usedBytes + addBytes > budget) break;
    kept.push(line);
    usedBytes += addBytes;
  }

  const base = kept.length > 0 ? kept.join('\n') : sliceUtf8ToBytes(formatted, budget);
  const body =
    measureUtf8Bytes(`${base}${ARTIFACT_TRUNCATION_SUFFIX}`) <= input.maxBytes
      ? `${base}${ARTIFACT_TRUNCATION_SUFFIX}`
      : sliceUtf8ToBytes(formatted, input.maxBytes);

  return {
    title,
    body,
    bytes: measureUtf8Bytes(body),
    maxBytes: input.maxBytes,
    truncated: true,
  };
}

/**
 * 依据映射策略将标题与正文组装为 Webhook 工具入参对象。
 */
export function buildWebhookDispatchArgs(
  tool: DispatchableWebhookToolShape,
  payload: { title: string; body: string }
): Record<string, unknown> {
  const mapping = resolveWebhookArtifactMapping(tool);
  if (!mapping.supported) {
    throw new Error(mapping.reason);
  }
  if (mapping.mode === 'title_text') {
    return {
      [mapping.titleParam ?? 'title']: payload.title,
      [mapping.textParam]: payload.body,
    };
  }
  if (mapping.mode === 'feishu_legacy_content') {
    return {
      msg_type: 'text',
      content: JSON.stringify({ text: `【${payload.title}】\n\n${payload.body}` }),
    };
  }
  if (mapping.mode === 'text_only' || mapping.mode === 'content_only') {
    return {
      [mapping.textParam]: payload.body,
    };
  }
  return {
    ...(mapping.titleParam ? { [mapping.titleParam]: payload.title } : {}),
    [mapping.textParam]: payload.body,
  };
}
