/**
 * 飞书入站消息 3.5 秒短窗防抖聚合器 (PRD-06 §5.1 / §5.5)
 *
 * 规则契约：
 * - 无引用的裸 image / file / merge_forward 立即触发贴 👀 反应，并按 chatId + senderOpenId 开启 3.5s 聚合窗；
 * - 窗内连续发出的媒体消息合并为一个 Bundle 并顺延定时器；
 * - 若窗内收到 <= 120 字的纯文本配对说明，立即取消定时器并提前 Flush；
 * - 带 parentId 的引用回复、或纯 text / post / audio 无待聚合媒体时零延迟直达路由。
 */

import { randomUUID } from 'node:crypto';
import type { FeishuMessageBundle, NormalizedFeishuMessage } from './types';

const FEISHU_DEBOUNCE_WINDOW_MS = 3500;
const FEISHU_PAIRING_TEXT_MAX_CHARS = 120;

interface PendingSlot {
  messages: NormalizedFeishuMessage[];
  timer: ReturnType<typeof setTimeout>;
}

export interface FeishuDebounceBundlerOptions {
  windowMs?: number;
  onAckMedia?: (msg: NormalizedFeishuMessage) => Promise<void> | void;
  onFlush: (bundle: FeishuMessageBundle) => Promise<void> | void;
}

function isMediaHoldingMessage(msg: NormalizedFeishuMessage): boolean {
  return (
    !msg.parentId &&
    (msg.msgType === 'image' || msg.msgType === 'file' || msg.msgType === 'merge_forward')
  );
}

/** 将一批同槽消息规约为唯一入站 Bundle */
function buildFeishuMessageBundle(
  messages: NormalizedFeishuMessage[]
): FeishuMessageBundle {
  const first = messages[0]!;
  const last = messages[messages.length - 1]!;
  const combinedTexts: string[] = [];
  const urls: string[] = [];
  const fileMessages: NormalizedFeishuMessage[] = [];
  const imageMessages: Array<{ messageId: string; imageKey: string }> = [];
  const mergeForwardMessageIds: string[] = [];
  let hasAudio = false;

  for (const msg of messages) {
    if (msg.text && msg.text.trim()) {
      combinedTexts.push(msg.text.trim());
    }
    for (const u of msg.urls) {
      if (!urls.includes(u)) urls.push(u);
    }
    if (msg.msgType === 'file' && msg.fileKey) {
      fileMessages.push(msg);
    }
    if (msg.imageKeys.length > 0) {
      for (const imageKey of msg.imageKeys) {
        imageMessages.push({ messageId: msg.messageId, imageKey });
      }
    }
    if (msg.msgType === 'merge_forward') {
      mergeForwardMessageIds.push(msg.messageId);
    }
    if (msg.msgType === 'audio') {
      hasAudio = true;
    }
  }

  return {
    bundleId: `bundle-${randomUUID()}`,
    chatId: first.chatId,
    chatType: first.chatType,
    senderOpenId: first.senderOpenId,
    parentId: last.parentId ?? first.parentId ?? null,
    messages,
    combinedText: combinedTexts.join('\n').trim(),
    urls,
    hasFile: fileMessages.length > 0,
    fileMessages,
    imageMessages,
    hasMergeForward: mergeForwardMessageIds.length > 0,
    mergeForwardMessageIds,
    hasAudio,
    primaryMessageId: first.messageId,
  };
}

export class FeishuDebounceBundler {
  private readonly slots = new Map<string, PendingSlot>();
  private readonly windowMs: number;
  private readonly onAckMedia?: (msg: NormalizedFeishuMessage) => Promise<void> | void;
  private readonly onFlush: (bundle: FeishuMessageBundle) => Promise<void> | void;

  constructor(options: FeishuDebounceBundlerOptions) {
    this.windowMs = options.windowMs ?? FEISHU_DEBOUNCE_WINDOW_MS;
    this.onAckMedia = options.onAckMedia;
    this.onFlush = options.onFlush;
  }

  private slotKey(msg: NormalizedFeishuMessage): string {
    return `${msg.chatId}:${msg.senderOpenId}`;
  }

  private async flushSlot(key: string): Promise<void> {
    const slot = this.slots.get(key);
    if (!slot) return;
    clearTimeout(slot.timer);
    this.slots.delete(key);
    if (slot.messages.length === 0) return;
    const bundle = buildFeishuMessageBundle(slot.messages);
    await this.onFlush(bundle);
  }

  /** 投入一条标准化飞书消息，按聚合规则立即或防抖后派发 */
  async push(msg: NormalizedFeishuMessage): Promise<void> {
    const key = this.slotKey(msg);
    const existing = this.slots.get(key);

    // 情况 1：带引用或音/富文本/纯文本到达
    if (!isMediaHoldingMessage(msg)) {
      if (existing) {
        // 若槽中已有未 Flush 的媒体，且当前文本 <= 120 字（或带有动作说明），并入提前 Flush
        if (
          !msg.parentId &&
          (msg.msgType === 'text' || msg.msgType === 'post') &&
          msg.text.trim().length <= FEISHU_PAIRING_TEXT_MAX_CHARS
        ) {
          existing.messages.push(msg);
          await this.flushSlot(key);
          return;
        }
        // 否则先冲洗旧媒体槽，再零延迟立即处理当前消息
        await this.flushSlot(key);
      }

      const immediateBundle = buildFeishuMessageBundle([msg]);
      await this.onFlush(immediateBundle);
      return;
    }

    // 情况 2：裸图片 / 文件 / 合并转发，先贴 👀，再入 3.5 秒防抖合并窗
    if (this.onAckMedia) {
      await Promise.resolve(this.onAckMedia(msg)).catch(() => undefined);
    }

    if (existing) {
      clearTimeout(existing.timer);
      existing.messages.push(msg);
      existing.timer = setTimeout(() => {
        void this.flushSlot(key);
      }, this.windowMs);
      return;
    }

    const timer = setTimeout(() => {
      void this.flushSlot(key);
    }, this.windowMs);

    this.slots.set(key, {
      messages: [msg],
      timer,
    });
  }

  /** 清理所有尚未触发的定时器（优雅停机用） */
  dispose(): void {
    for (const slot of this.slots.values()) {
      clearTimeout(slot.timer);
    }
    this.slots.clear();
  }
}
