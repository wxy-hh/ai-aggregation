/**
 * 飞书双端会话挂载与短窗续接真值表纯函数 (PRD-06 §5.3 / ADR-0093)
 */

import { checkOwnerOnlyGroupGuard, type FeishuChatKind } from './routing';

/** 私聊短窗自动续接时长阈值：10 分钟 */
export const FEISHU_SESSION_CONTINUE_WINDOW_MS = 10 * 60 * 1000;

export type ChannelSessionMountMode =
  | 'rejected_non_owner'
  | 'continue_referenced'
  | 'continue_recent'
  | 'new';

export interface ChannelSessionMountInput {
  chatType: FeishuChatKind;
  senderOpenId: string;
  bindingExternalUserId?: string | null;
  text: string;
  nowMs: number;
  referencedConversationId?: string | null;
  latestP2pConversation?: {
    id: string;
    lastCompletedAtMs: number | null;
    latestVersionNumber?: number | null;
  } | null;
}

export interface ChannelSessionMountDecision {
  mode: ChannelSessionMountMode;
  conversationId: string | null;
  /** 仅私聊 10 分钟内自然续接时标记「vN · 续接上一轮」 */
  isImplicitRecentContinue: boolean;
  rejectReason?: string;
}

/** 显式断链新开词 */
function hasExplicitResetPhrase(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return /^(?:新对话|开启新对话|重新开始|重开|换个话题|换个问题|重置对话|清空上下文)(?:[，。,.!！\s]|$)/u.test(
    trimmed
  );
}

/** 轻改/微调词与局部代词检测（≤ 10 分钟内判定为续接上一轮） */
function hasRefinementOrCoreference(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return /(?:短点|精简|压到|压缩|缩短|改短|简洁|换色|换个颜色|换风格|换个风格|重画|再画|补画|第\s*\d+\s*张|这版|这一版|上版|上一版|上面|刚刚|刚才|再改|改一下|改成|改为|调整|加上|去掉|补充|语气|上线日|日期|标题改)/u.test(
    trimmed
  );
}

/**
 * 裁决飞书入站对话消息应挂载至哪个 ChannelConversation
 */
export function resolveChannelSessionMount(
  input: ChannelSessionMountInput
): ChannelSessionMountDecision {
  const guard = checkOwnerOnlyGroupGuard(
    input.chatType,
    input.senderOpenId,
    input.bindingExternalUserId
  );
  if (!guard.allowed) {
    return {
      mode: 'rejected_non_owner',
      conversationId: null,
      isImplicitRecentContinue: false,
      rejectReason: guard.reason,
    };
  }

  // 无论私聊还是群聊，显式引用历史结果卡片且含 conversationId 时强制精准续接
  if (input.referencedConversationId) {
    return {
      mode: 'continue_referenced',
      conversationId: input.referencedConversationId,
      isImplicitRecentContinue: false,
    };
  }

  // 群聊无引用时一律新建独立会话，严禁短窗串线
  if (input.chatType === 'group') {
    return {
      mode: 'new',
      conversationId: null,
      isImplicitRecentContinue: false,
    };
  }

  // 私聊显式断链词一律新建
  if (hasExplicitResetPhrase(input.text)) {
    return {
      mode: 'new',
      conversationId: null,
      isImplicitRecentContinue: false,
    };
  }

  const latest = input.latestP2pConversation;
  if (!latest || !latest.lastCompletedAtMs) {
    return {
      mode: 'new',
      conversationId: null,
      isImplicitRecentContinue: false,
    };
  }

  const elapsed = input.nowMs - latest.lastCompletedAtMs;
  if (elapsed <= FEISHU_SESSION_CONTINUE_WINDOW_MS && elapsed >= 0) {
    if (hasRefinementOrCoreference(input.text)) {
      return {
        mode: 'continue_recent',
        conversationId: latest.id,
        isImplicitRecentContinue: true,
      };
    }
    // ≤10 分钟内但未命中任何微调/代词，按明显换题新建防串线
    return {
      mode: 'new',
      conversationId: null,
      isImplicitRecentContinue: false,
    };
  }

  return {
    mode: 'new',
    conversationId: null,
    isImplicitRecentContinue: false,
  };
}
