/**
 * 飞书运行中任务追踪与追发单槽合并队列（ActiveRunTracker，PRD-06 §5.2.6）
 *
 * - 同一槽位有运行中任务时，不打断当前执行；
 * - 追发 1～N 条补充消息合并写入唯一待续槽（排队上限 1 轮，防雪崩）；
 * - 当前轮完成后若存在合并补充，沿用同一 conversationId 自动续接下一轮。
 */

export interface ActiveSlotState {
  running: boolean;
  conversationId: string | null;
  pendingFollowUps: string[];
  /** 已排队的自动续接轮次计数（确保单次突发追发只排 1 轮） */
  queuedRounds: number;
}

export interface QueuedFollowUpPayload {
  text: string;
  conversationId: string | null;
}

export class ActiveRunTracker {
  private readonly slots = new Map<string, ActiveSlotState>();

  /** 查询指定槽位当前是否在运行 */
  isRunning(slotKey: string): boolean {
    return this.slots.get(slotKey)?.running === true;
  }

  /**
   * 尝试进入运行态：若当前空闲则锁定槽位返回 true；
   * 若当前正在运行，则将补充消息合并至唯一待续槽并返回 false（不打断当前任务）。
   */
  tryAcquireOrEnqueue(
    slotKey: string,
    followUpText: string
  ): { acquired: boolean; mergedCount: number } {
    const existing = this.slots.get(slotKey);
    if (existing && existing.running) {
      const cleaned = followUpText.trim();
      if (cleaned) {
        existing.pendingFollowUps.push(cleaned);
      }
      return { acquired: false, mergedCount: existing.pendingFollowUps.length };
    }

    this.slots.set(slotKey, {
      running: true,
      conversationId: existing?.conversationId ?? null,
      pendingFollowUps: [],
      queuedRounds: 0,
    });
    return { acquired: true, mergedCount: 0 };
  }

  /**
   * 结束当前运行轮并按需出队合并后的追发指令（上限 1 轮自动续接）
   */
  completeAndDequeue(
    slotKey: string,
    latestConversationId: string | null
  ): QueuedFollowUpPayload | null {
    const slot = this.slots.get(slotKey);
    if (!slot) return null;

    const convId = latestConversationId ?? slot.conversationId;
    if (slot.pendingFollowUps.length > 0 && slot.queuedRounds < 1) {
      const mergedText = slot.pendingFollowUps.join('\n');
      slot.pendingFollowUps = [];
      slot.conversationId = convId;
      slot.queuedRounds += 1;
      slot.running = true;
      return { text: mergedText, conversationId: convId };
    }

    // 超出 1 轮排队上限或无待续消息，彻底释放槽位
    this.slots.delete(slotKey);
    return null;
  }

  /** 异常清理槽位，防止死锁 */
  forceRelease(slotKey: string): void {
    this.slots.delete(slotKey);
  }
}

const sharedActiveRunTracker = new ActiveRunTracker();

export function getSharedActiveRunTracker(): ActiveRunTracker {
  return sharedActiveRunTracker;
}
