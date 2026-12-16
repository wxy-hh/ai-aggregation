/**
 * 飞书 im.message.receive_v1 事件标准化解析器
 */

import { extractUrlsFromText } from '@repo/shared';
import type { FeishuInboundMention, NormalizedFeishuMessage } from './types';

export interface FeishuRawReceiveEvent {
  event_id?: string;
  sender?: {
    sender_id?: {
      open_id?: string;
      union_id?: string;
      user_id?: string;
    };
    sender_type?: string;
  };
  message?: {
    message_id?: string;
    root_id?: string;
    parent_id?: string;
    chat_id?: string;
    chat_type?: string;
    message_type?: string;
    content?: string;
    create_time?: string;
    mentions?: FeishuInboundMention[];
  };
}

/** 去除文本中的 @机器人 占位符（@_user_1、mention.name 与私聊手选字面 @前缀） */
function stripMentionPlaceholders(
  rawText: string,
  mentions?: FeishuInboundMention[]
): string {
  let result = rawText;
  if (Array.isArray(mentions)) {
    for (const mention of mentions) {
      if (mention.key) {
        result = result.split(mention.key).join(' ');
      }
      if (mention.name && mention.name.trim()) {
        result = result.split(`@${mention.name.trim()}`).join(' ');
      }
    }
  }
  result = result.replace(/@_user_\d+/g, ' ').replace(/\s+/g, ' ').trim();

  // 兜底：飞书私聊手选 @机器人 时部分版本不会下发 mentions，剥离前导字面 @机器人名称
  // 仅剥离机器人/助手特征名称（且后续不为 URL），避免误伤「@土豆姐Lauren的那些神级提示词」等标题
  const leadingBotMentionMatch = result.match(
    /^@(?:AI\s*工作助手(?:\s*[（(][^）)]{1,24}[）)])?|[^\s@]{1,20}(?:机器人|助手|Bot)(?:\s*[（(][^）)]{1,24}[）)])?)\s+(?!https?:\/\/)([\s\S]+)$/u
  );
  if (leadingBotMentionMatch?.[1]?.trim()) {
    result = leadingBotMentionMatch[1].trim();
  }

  return result;
}

/** 解析飞书富文本 post 结构，提取拼接后的文本、内嵌 image_key 与原始链接 href */
function extractPostContent(parsed: Record<string, unknown>): {
  text: string;
  imageKeys: string[];
  hrefs: string[];
} {
  // 飞书 post 可能是 { zh_cn: { title, content: [...] } } 或直接 { title, content: [...] }
  const localeBlock =
    (parsed.zh_cn as Record<string, unknown> | undefined) ??
    (parsed.en_us as Record<string, unknown> | undefined) ??
    parsed;
  const title = typeof localeBlock?.title === 'string' ? localeBlock.title.trim() : '';
  const rows = Array.isArray(localeBlock?.content) ? localeBlock.content : [];

  const textLines: string[] = [];
  if (title) textLines.push(title);
  const imageKeys: string[] = [];
  const hrefs: string[] = [];

  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const parts: string[] = [];
    for (const node of row) {
      if (!node || typeof node !== 'object') continue;
      const item = node as Record<string, unknown>;
      if (item.tag === 'text' && typeof item.text === 'string') {
        parts.push(item.text);
      } else if (item.tag === 'a') {
        const linkText = typeof item.text === 'string' ? item.text : '';
        const href = typeof item.href === 'string' ? item.href.trim().replace(/&amp;/gi, '&') : '';
        if (/^https?:\/\//i.test(href) && !hrefs.includes(href)) {
          hrefs.push(href);
        }
        parts.push(href ? `${linkText} ${href}`.trim() : linkText);
      } else if (item.tag === 'img' && typeof item.image_key === 'string' && item.image_key) {
        imageKeys.push(item.image_key);
      }
    }
    const line = parts.join(' ').trim();
    if (line) textLines.push(line);
  }

  return {
    text: textLines.join('\n').trim(),
    imageKeys,
    hrefs,
  };
}

/** 将飞书原始事件转换为统一入站消息结构；非法或不完整消息返回 null */
export function normalizeFeishuReceiveEvent(
  event: FeishuRawReceiveEvent
): NormalizedFeishuMessage | null {
  const message = event.message;
  const senderOpenId = event.sender?.sender_id?.open_id?.trim() || '';
  const senderType = event.sender?.sender_type;

  // 忽略机器人自身发出的回声事件
  if (senderType === 'app') {
    return null;
  }

  const messageId = message?.message_id?.trim() || '';
  const chatId = message?.chat_id?.trim() || '';
  if (!messageId || !chatId || !senderOpenId) {
    return null;
  }

  const chatType = message?.chat_type === 'group' ? 'group' : 'p2p';
  const msgType = message?.message_type?.trim() || 'text';
  const rawContent = message?.content || '{}';

  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(rawContent) as Record<string, unknown>;
  } catch {
    parsed = {};
  }

  let text = '';
  let fileKey: string | undefined;
  let fileName: string | undefined;
  let imageKeys: string[] = [];
  let postHrefs: string[] = [];

  switch (msgType) {
    case 'text': {
      const rawText = typeof parsed.text === 'string' ? parsed.text : '';
      text = stripMentionPlaceholders(rawText, message?.mentions);
      break;
    }
    case 'post': {
      const post = extractPostContent(parsed);
      text = stripMentionPlaceholders(post.text, message?.mentions);
      imageKeys = post.imageKeys;
      postHrefs = post.hrefs;
      break;
    }
    case 'image': {
      if (typeof parsed.image_key === 'string' && parsed.image_key) {
        imageKeys = [parsed.image_key];
      }
      break;
    }
    case 'file': {
      if (typeof parsed.file_key === 'string' && parsed.file_key) {
        fileKey = parsed.file_key;
      }
      if (typeof parsed.file_name === 'string' && parsed.file_name) {
        fileName = parsed.file_name;
      }
      break;
    }
    default:
      break;
  }

  const urls: string[] = [];
  for (const candidate of [...postHrefs, ...extractUrlsFromText(text)]) {
    if (!urls.includes(candidate)) {
      urls.push(candidate);
    }
    if (urls.length >= 5) break;
  }
  const createdAtMs = message?.create_time ? Number(message.create_time) || Date.now() : Date.now();

  return {
    eventId: event.event_id?.trim() || messageId,
    messageId,
    parentId: message?.parent_id?.trim() || null,
    rootId: message?.root_id?.trim() || null,
    chatId,
    chatType,
    senderOpenId,
    msgType,
    text,
    urls,
    fileKey,
    fileName,
    imageKeys,
    createdAtMs,
    mentionsBot: Array.isArray(message?.mentions) && message.mentions.length > 0,
  };
}
