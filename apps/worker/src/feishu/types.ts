/**
 * Worker 侧飞书入站消息标准化、聚合 Bundle 与 Bot API 抽象定义
 */

import type {
  FeishuCardJson,
  FeishuChatKind,
  FeishuInboundMessageKind,
} from '@repo/shared';

export interface FeishuInboundMention {
  key?: string;
  id?: { open_id?: string };
  name?: string;
}

export interface NormalizedFeishuMessage {
  eventId: string;
  messageId: string;
  parentId?: string | null;
  rootId?: string | null;
  chatId: string;
  chatType: FeishuChatKind;
  senderOpenId: string;
  msgType: FeishuInboundMessageKind | string;
  text: string;
  urls: string[];
  fileKey?: string;
  fileName?: string;
  imageKeys: string[];
  createdAtMs: number;
  mentionsBot?: boolean;
}

export interface FeishuMessageBundle {
  bundleId: string;
  chatId: string;
  chatType: FeishuChatKind;
  senderOpenId: string;
  parentId?: string | null;
  messages: NormalizedFeishuMessage[];
  combinedText: string;
  urls: string[];
  hasFile: boolean;
  fileMessages: NormalizedFeishuMessage[];
  imageMessages: Array<{ messageId: string; imageKey: string }>;
  hasMergeForward: boolean;
  mergeForwardMessageIds: string[];
  hasAudio: boolean;
  primaryMessageId: string;
}

export interface FeishuMergedSubMessage {
  id: string;
  senderName?: string;
  msgType: string;
  content: string;
  createTime?: string;
}

export interface FeishuBotApi {
  addReaction(messageId: string, emojiType?: string): Promise<void>;
  replyCard(messageId: string, card: FeishuCardJson): Promise<{ messageId: string }>;
  sendCardToChat(chatId: string, card: FeishuCardJson): Promise<{ messageId: string }>;
  sendCardToOpenId?(openId: string, card: FeishuCardJson): Promise<{ messageId: string }>;
  patchCard(messageId: string, card: FeishuCardJson): Promise<void>;
  sendText(
    receiveIdType: 'chat_id' | 'open_id',
    receiveId: string,
    text: string
  ): Promise<{ messageId: string }>;
  replyText(messageId: string, text: string): Promise<{ messageId: string }>;
  sendImage(
    receiveIdType: 'chat_id' | 'open_id',
    receiveId: string,
    imageKey: string
  ): Promise<{ messageId: string }>;
  downloadMessageResource(
    messageId: string,
    fileKey: string,
    type: 'image' | 'file'
  ): Promise<{ buffer: Buffer; contentType?: string }>;
  uploadImage(buffer: Buffer, fileName?: string, contentType?: string): Promise<string>;
  getMergeForwardChildren(messageId: string): Promise<FeishuMergedSubMessage[]>;
}
