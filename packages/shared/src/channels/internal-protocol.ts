/**
 * Worker ↔ Web 内网受保护流式执行与局部补画协议定义 (PRD-06 / ADR-0093)
 */

import type { WireMessage } from '../chat-wire-contract';

export interface FeishuImageMeta {
  index: number;
  prompt: string;
  size: string;
  status: 'succeeded' | 'failed';
  url?: string;
  feishuImgKey?: string;
  error?: string;
  retryCount: number;
}

export interface FeishuInternalExecuteRequest {
  userId: string;
  conversationId?: string | null;
  externalChatId: string;
  chatType: 'p2p' | 'group' | 'web';
  isImplicitRecentContinue?: boolean;
  /** 本轮最终挂载的用户消息（可含文件正文/视觉提纯/网页正文前置上下文） */
  messages: WireMessage[];
  /** 用户原始输入文本（展示为会话消息记录正文） */
  userDisplayText: string;
  /** 是否要求深度思考 */
  thinking?: boolean;
}

export type FeishuInternalExecuteStreamEvent =
  | {
      type: 'meta';
      conversationId: string;
      versionNumber: number;
      versionLabel?: string;
    }
  | {
      type: 'stage_copy_ready';
      conversationId: string;
      copyText: string;
      expectedImageCount: number;
    }
  | {
      type: 'image_generated';
      image: FeishuImageMeta;
    }
  | {
      type: 'image_failed';
      image: FeishuImageMeta;
    }
  | {
      type: 'completed';
      conversationId: string;
      channelMessageId: string;
      versionNumber: number;
      copyText: string;
      cleanBubbleText: string;
      images: FeishuImageMeta[];
      citations: string[];
      outcome: 'success' | 'partial';
    }
  | {
      type: 'failed';
      code: string;
      message: string;
      conversationId?: string;
    };

export interface FeishuRetryImageRequest {
  userId: string;
  externalMessageId: string;
  imageIndex?: number | null;
  retryAllFailed?: boolean;
}

export interface FeishuRetryImageResponse {
  conversationId: string;
  channelMessageId: string;
  copyText: string;
  images: FeishuImageMeta[];
  citations: string[];
  outcome: 'success' | 'partial';
}
