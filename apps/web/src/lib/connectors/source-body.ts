/**
 * 连接器建文档的正文取源（ADR-0101 决策 4）
 *
 * 与群机器人飞书推送的 feishuPushSource 不同：产物正文不在消息历史里，
 * 服务端只能从当前打开的聚焦产物拿到全文。因此「会话有产物但工作台关闭」时
 * 绝不回退到上一条助手回答（那往往只是「报告已在右侧生成」的引导语）。
 */

import { resolveFeishuPushTitle } from '@/lib/webhook/feishu-digest';
import { FEISHU_DOC_MAX_BODY_BYTES } from './feishu-docs-client';

export type ConnectorSourceBodyResult =
  | { ok: true; markdown: string; suggestedTitle: string }
  | { ok: false; reason: string };

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function resolveConnectorDocBody(input: {
  artifactContext: unknown;
  messages: Array<{ role: string; content: string }>;
}): ConnectorSourceBodyResult {
  const ctx = asRecord(input.artifactContext);
  const directory = Array.isArray(ctx.directory) ? ctx.directory : [];
  const hasArtifacts = directory.length > 0;
  const workspaceOpen = ctx.workspaceOpen === true;
  const focus = asRecord(ctx.focus);
  const focusContent = typeof focus.content === 'string' ? focus.content.trim() : '';
  const focusTitle = typeof focus.title === 'string' ? focus.title.trim() : '';
  const lastEntry = directory.length > 0 ? asRecord(directory[directory.length - 1]) : {};
  const directoryTitle = typeof lastEntry.title === 'string' ? lastEntry.title.trim() : '';

  const lastAssistant = [...input.messages]
    .reverse()
    .find((m) => m.role === 'assistant' && typeof m.content === 'string' && m.content.trim());

  let content = '';
  let rawMarkdown = '';

  if (workspaceOpen && focusContent) {
    rawMarkdown = focus.content as string;
    content = rawMarkdown;
    const type = typeof focus.type === 'string' ? focus.type : 'markdown';
    if (type === 'code') {
      const lang = typeof focus.language === 'string' ? focus.language.trim() : '';
      content = `\`\`\`${lang}\n${rawMarkdown}\n\`\`\``;
    }
  } else if (!hasArtifacts && lastAssistant) {
    rawMarkdown = lastAssistant.content;
    content = rawMarkdown;
  } else if (hasArtifacts) {
    return {
      ok: false,
      reason:
        '当前会话已有产物，但工作台未打开，系统无法确认你要保存哪一份，本次未发起创建。请先打开目标产物后再说一次「存为飞书文档」，或点击产物右上角的「发送到…」选择飞书云文档。',
    };
  } else {
    return {
      ok: false,
      reason: '当前会话还没有可保存的内容。请先让智能体生成内容或打开要保存的产物，再要求保存为飞书文档。',
    };
  }

  if (!content.trim()) {
    return { ok: false, reason: '取到的正文为空，未发起创建飞书文档。' };
  }
  if (Buffer.byteLength(content, 'utf8') > FEISHU_DOC_MAX_BODY_BYTES) {
    return {
      ok: false,
      reason: `正文超过 ${Math.round(FEISHU_DOC_MAX_BODY_BYTES / 1024)} KB 上限，未发起创建。请精简内容，或手动编辑后再发送。`,
    };
  }

  const firstUser = input.messages.find((m) => m.role === 'user' && m.content.trim());
  const suggestedTitle = resolveFeishuPushTitle({
    focusTitle: workspaceOpen && focusContent ? focusTitle : undefined,
    directoryTitle: undefined,
    content,
    firstUserPrompt: directoryTitle ? undefined : firstUser?.content,
  });

  return { ok: true, markdown: content, suggestedTitle: directoryTitle && workspaceOpen && focusContent ? directoryTitle : suggestedTitle };
}
