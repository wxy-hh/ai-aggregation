/**
 * Webhook 请求体 JSON AST 模板校验、安全插值与存量飞书兼容性模块（T1 / ADR-0100 决策 1）
 *
 * 安全不变量：
 * 1. 模板必须为 UTF-8 不超过 16 KB、嵌套深度不超过 16 层的合法 JSON 顶层普通对象；
 * 2. 插值严格在 JSON AST 节点上完成，严禁裸拼 JSON 字符串；
 * 3. 整串精确匹配 "{{param}}" 且参数为 number/boolean 时保留原生类型，其余一律字符串化后交由 JSON.stringify 统一转义。
 */

/** 请求体模板 UTF-8 字节硬上限（16 KB） */
export const MAX_BODY_TEMPLATE_BYTES = 16 * 1024;

/** 请求体模板最大嵌套深度（防止恶意深层 JSON 递归爆栈） */
export const MAX_BODY_TEMPLATE_DEPTH = 16;

/** 单一占位符精确匹配正则（支持保留 number / boolean 原生类型） */
const EXACT_PLACEHOLDER_RE = /^\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}$/;

/** 模板字符串内嵌占位符匹配正则 */
const INLINE_PLACEHOLDER_RE = /\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}/g;

/** 默认飞书交互式卡片空标题兜底文案 */
const DEFAULT_FEISHU_CARD_TITLE_FALLBACK = '消息通知';

/** 判断是否为普通 JSON 对象（排除 null 与数组） */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 计算 JSON 容器嵌套深度（根对象视为深度 1，叶子原始值不额外计深） */
function measureJsonDepth(node: unknown, currentDepth: number): number {
  if (Array.isArray(node)) {
    let max = currentDepth;
    for (const item of node) {
      if (Array.isArray(item) || isPlainObject(item)) {
        max = Math.max(max, measureJsonDepth(item, currentDepth + 1));
      }
    }
    return max;
  }
  if (isPlainObject(node)) {
    let max = currentDepth;
    for (const value of Object.values(node)) {
      if (Array.isArray(value) || isPlainObject(value)) {
        max = Math.max(max, measureJsonDepth(value, currentDepth + 1));
      }
    }
    return max;
  }
  return currentDepth;
}

/** 校验请求体模板是否为合法 JSON 顶层普通对象（含体积与深度上限） */
export function validateBodyTemplate(
  raw: string
): { ok: true; parsed: Record<string, unknown> } | { ok: false; reason: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, reason: '请求体模板不能为空' };
  }

  // 使用浏览器与 Node 同构的 TextEncoder 统计 UTF-8 字节数，避免客户端抽屉引用时报错 Buffer 未定义
  const bytes = new TextEncoder().encode(trimmed).byteLength;
  if (bytes > MAX_BODY_TEMPLATE_BYTES) {
    return { ok: false, reason: '请求体模板大小不能超过 16 KB' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, reason: '请求体模板必须是合法的 JSON 格式' };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, reason: '请求体模板顶层必须是 JSON 对象（{ ... }）' };
  }

  if (measureJsonDepth(parsed, 1) > MAX_BODY_TEMPLATE_DEPTH) {
    return { ok: false, reason: `请求体模板嵌套深度不能超过 ${MAX_BODY_TEMPLATE_DEPTH} 层` };
  }

  return { ok: true, parsed };
}

/** 将非原生数值/布尔的占位符取值序列化为安全字符串 */
function formatPlaceholderValue(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return '';
    }
  }
  return String(value);
}

/** 在 JSON AST 上递归执行占位符插值 */
function interpolateAstNode(node: unknown, args: Record<string, unknown>): unknown {
  if (typeof node === 'string') {
    const exactMatch = EXACT_PLACEHOLDER_RE.exec(node);
    if (exactMatch) {
      const value = args[exactMatch[1]];
      if (typeof value === 'number' || typeof value === 'boolean') {
        return value;
      }
      return formatPlaceholderValue(value);
    }
    return node.replace(INLINE_PLACEHOLDER_RE, (_, key: string) =>
      formatPlaceholderValue(args[key])
    );
  }

  if (Array.isArray(node)) {
    return node.map((item) => interpolateAstNode(item, args));
  }

  if (isPlainObject(node)) {
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      next[key] = interpolateAstNode(value, args);
    }
    return next;
  }

  return node;
}

/** 飞书交互卡片可选 title 渲染为空时自动回填兜底标题，避免上游拒绝空标题 */
function applyFeishuCardTitleFallback(
  payload: Record<string, unknown>,
  fallbackTitle: string
): void {
  if (payload.msg_type !== 'interactive') return;
  const card = payload.card;
  if (!isPlainObject(card)) return;
  const header = card.header;
  if (!isPlainObject(header)) return;
  const title = header.title;
  if (!isPlainObject(title)) return;
  if (typeof title.content === 'string' && title.content.trim() === '') {
    title.content = fallbackTitle;
  }
}

/**
 * 基于合法 JSON AST 安全渲染请求体模板。
 * 模板非法时抛出包含明确中文原因的 Error，供执行器记录 template_error 审计。
 */
export function renderBodyTemplate(
  templateJson: string,
  args: Record<string, unknown>,
  options?: { feishuCardTitleFallback?: string }
): Record<string, unknown> {
  const validation = validateBodyTemplate(templateJson);
  if (!validation.ok) {
    throw new Error(validation.reason);
  }
  const rendered = interpolateAstNode(validation.parsed, args) as Record<string, unknown>;
  applyFeishuCardTitleFallback(
    rendered,
    options?.feishuCardTitleFallback ?? DEFAULT_FEISHU_CARD_TITLE_FALLBACK
  );
  return rendered;
}

/**
 * 存量无模板飞书 Webhook 请求体归一化：
 * 1. 纯扁平 `{ text }` 自动封装为飞书 v2 标准对象 `{ msg_type: 'text', content: { text } }`；
 * 2. 若 `content` 为合法 JSON 对象字符串（历史双重序列化形态），自动解包为标准对象；
 * 3. 非对象入参安全回落为空对象 `{}`。
 */
export function normalizeLegacyFeishuBody(args: unknown): Record<string, unknown> {
  if (!isPlainObject(args)) {
    return {};
  }

  const next: Record<string, unknown> = { ...args };

  if (
    typeof next.text === 'string' &&
    next.msg_type === undefined &&
    next.content === undefined
  ) {
    const { text, ...rest } = next;
    return {
      ...rest,
      msg_type: 'text',
      content: { text },
    };
  }

  if (typeof next.content === 'string') {
    const trimmed = next.content.trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsedContent = JSON.parse(trimmed);
        if (isPlainObject(parsedContent)) {
          next.content = parsedContent;
        }
      } catch {
        // 非法 JSON 字符串保持原值，避免静默吞掉用户意图
      }
    }
  }

  return next;
}
