/**
 * Worker ↔ Web 内网受保护流式执行与局部补画协议定义 (PRD-06 / ADR-0093 / ADR-0094)
 */

import type { ChatStreamToolApproval } from '../chat-stream-contract';
import type { ApprovalResumePayload, WireMessage } from '../chat-wire-contract';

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

/** 飞书审批恢复后的工具执行回执摘要 */
export interface FeishuApprovalExecutionReceipt {
  callId: string;
  toolName: string;
  toolDisplayName?: string;
  serverName?: string;
  host?: string;
  status: 'success' | 'failed';
  summary: string;
  durationMs?: number;
  fastFinish: boolean;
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
  /** 审批凭证绑定的作用域（默认绑定渠道会话） */
  approvalScope?: string;
  /** 飞书远程批准后回传的一次性恢复载荷（ADR-0041 / ADR-0094） */
  approvalResume?: ApprovalResumePayload;
  /** 显式屏蔽外部 Webhook / MCP 工具的调试开关（Phase 2A 默认放开） */
  excludeExternalTools?: boolean;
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
      type: 'approval_required';
      conversationId: string;
      approvalScope: string;
      approval: ChatStreamToolApproval;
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
      approvalExecution?: FeishuApprovalExecutionReceipt;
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
