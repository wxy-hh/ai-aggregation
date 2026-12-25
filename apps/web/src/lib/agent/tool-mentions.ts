/**
 * /chat @工具快捷点名纯函数模块（客户端与服务端共享，零 Node/数据库依赖）
 *
 * 职责：
 * 1. 定义可点名工具统一模型 MentionableToolItem（预留 connector 插槽供 T6–T8 复用）；
 * 2. 提供光标前 @query 触发检测（detectActiveMention），排除邮箱误触；
 * 3. 构建全局已启用工具候选列表（buildMentionableToolsList），标记会话级临时停用态；
 * 4. 生成克制的强调用意图系统提示词（formatMentionedToolsPrompt），不硬锁 tool_choice。
 */

import type { SanitizedAgentTool } from '@/lib/api/agent-tools';
import type { EnabledMcpToolItem } from '@/lib/api/mcp-servers';

/** 可点名工具来源分类（为 T6–T8 预留 connector） */
export type MentionableToolKind = 'webhook' | 'mcp' | 'connector';

/** 单条 @工具候选视图模型 */
export interface MentionableToolItem {
  kind: MentionableToolKind;
  /** 模型侧工具唯一标识（wh_<callName> / MCP modelToolName / 连接器工具名） */
  modelToolName: string;
  /** 面向用户展示的中文或可读名称 */
  displayName: string;
  description: string;
  /** 会话级 toolOverrides 中对应的覆盖键名列表 */
  overrideKeys: string[];
  requiresApproval: boolean;
  serverName?: string;
  serverHealthStatus?: 'healthy' | 'unhealthy' | 'unknown';
  /** 是否在当前会话中被临时关闭（选中点名时将自动恢复） */
  sessionDisabled: boolean;
}

/** 光标前活跃的 @query 匹配区间 */
export interface ActiveMentionMatch {
  /** '@' 字符在文本中的起始下标 */
  start: number;
  /** 匹配结束下标（通常为光标位置） */
  end: number;
  /** '@' 之后的查询关键词（不含 '@'） */
  query: string;
}

/** 允许触发 '@' 提及的前导分隔符（空白与常见中英文标点） */
const MENTION_BOUNDARY_RE = /[\s,，。！？；：、()（）【】[\]{}"'“”‘’]/;

/** 单条消息最多允许同时 @ 点名的工具数量 */
export const MAX_MENTIONED_TOOLS = 3;

/**
 * 检测光标前是否处于活跃的 @工具 提及输入状态。
 * - 支持行首与空白/常见中英文标点后键入 '@'；
 * - 拒绝邮箱地址（如 user@example.com）与含空白的跨词片段。
 */
export function detectActiveMention(
  text: string,
  cursorPos: number
): ActiveMentionMatch | null {
  const safeCursor = Math.max(0, Math.min(cursorPos, text.length));
  const beforeCursor = text.slice(0, safeCursor);
  const atIndex = beforeCursor.lastIndexOf('@');
  if (atIndex === -1) return null;

  // 若 '@' 之前存在非边界字符（如邮箱 user@），不触发工具点名
  if (atIndex > 0) {
    const prevChar = beforeCursor[atIndex - 1];
    if (!MENTION_BOUNDARY_RE.test(prevChar)) {
      return null;
    }
  }

  const query = beforeCursor.slice(atIndex + 1);
  // 若 '@' 与光标之间已包含空白字符或换行，则视作已完成或普通文本
  if (/\s/.test(query)) {
    return null;
  }

  return {
    start: atIndex,
    end: safeCursor,
    query,
  };
}

/**
 * 将 Webhook / MCP / 预留官方连接器汇总为 @工具候选列表：
 * - 严格过滤全局已停用的 Webhook 工具（绝不通过点名绕过全局停用）；
 * - 若工具在当前会话 toolOverrides 中被临时关闭，标记 sessionDisabled = true；
 * - 支持按关键词不区分大小写过滤。
 */
export function buildMentionableToolsList(options: {
  userTools: SanitizedAgentTool[];
  mcpTools: EnabledMcpToolItem[];
  connectorTools?: MentionableToolItem[];
  toolOverrides: Record<string, boolean>;
  query?: string;
}): MentionableToolItem[] {
  const {
    userTools = [],
    mcpTools = [],
    connectorTools = [],
    toolOverrides = {},
    query = '',
  } = options;

  const items: MentionableToolItem[] = [];

  for (const tool of userTools) {
    if (tool.enabled !== true) continue;
    const modelToolName = `wh_${tool.callName}`;
    const overrideKeys = [tool.callName, tool.id].filter(Boolean);
    const sessionDisabled = overrideKeys.some((key) => toolOverrides[key] === false);
    items.push({
      kind: 'webhook',
      modelToolName,
      displayName: tool.name,
      description: tool.description || `自定义 Webhook 工具 (${tool.method})`,
      overrideKeys,
      requiresApproval: tool.requiresApproval !== false,
      sessionDisabled,
    });
  }

  for (const tool of mcpTools) {
    const serverToolKey = `${tool.serverId}:${tool.toolName}`;
    const overrideKeys = [tool.modelToolName, serverToolKey];
    const sessionDisabled = overrideKeys.some((key) => toolOverrides[key] === false);
    items.push({
      kind: 'mcp',
      modelToolName: tool.modelToolName,
      displayName: tool.toolName,
      description: tool.description || `来自 MCP 服务「${tool.serverName}」`,
      overrideKeys,
      requiresApproval: tool.allowAutoExecute === false,
      serverName: tool.serverName,
      serverHealthStatus: tool.serverHealthStatus,
      sessionDisabled,
    });
  }

  for (const connectorTool of connectorTools) {
    items.push(connectorTool);
  }

  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) {
    return items;
  }

  return items.filter((item) => {
    const haystack = [
      item.displayName,
      item.modelToolName,
      item.serverName || '',
      item.description,
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  });
}

/**
 * 选中候选工具后，从输入文本中安全移除对应的 @query 片段并规整多余空格。
 */
export function removeMentionQueryFromText(
  text: string,
  match: ActiveMentionMatch
): { nextText: string; nextCursor: number } {
  const before = text.slice(0, match.start);
  const after = text.slice(match.end);

  // 若前后均存在空格则保留一个空格，避免产生双空格
  if (before.endsWith(' ') && after.startsWith(' ')) {
    const trimmedAfter = after.slice(1);
    return {
      nextText: `${before}${trimmedAfter}`,
      nextCursor: before.length,
    };
  }

  return {
    nextText: `${before}${after}`,
    nextCursor: before.length,
  };
}

/**
 * 为被用户显式 @ 点名的已挂载工具生成强调用意图系统提示词。
 * 不硬锁 tool_choice，允许复合指令先检索再调用；需审批工具仍照常触发审批卡。
 */
export function formatMentionedToolsPrompt(
  tools: Array<{ name: string; displayName?: string }>
): string | undefined {
  if (!Array.isArray(tools) || tools.length === 0) {
    return undefined;
  }

  const listText = tools
    .map((t) =>
      t.displayName && t.displayName !== t.name
        ? `- ${t.name}（${t.displayName}）`
        : `- ${t.name}`
    )
    .join('\n');

  return `【用户显式点名工具约束】：用户在本轮对话中通过 @ 明确指定使用以下工具完成任务：
${listText}
请优先围绕上述点名工具执行并达成用户诉求；若是复合任务，可先使用检索或阅读类工具补齐上下文，再调用点名工具。若点名工具需要人工审批，照常发起调用等待用户确认，不得绕过审批。若缺少必填参数，请向用户简洁追问确认，切勿编造参数或假装已调用。`;
}
