/**
 * 聊天引用跳转知识库后的返回位置状态（工单 08 / ADR-0106）
 *
 * 使用 sessionStorage 在当前标签页内保存 { conversationId, messageId, scrollTop }，
 * 不在服务端持久化、不保存任何引用原文。
 */

const CITATION_RETURN_STATE_KEY = 'ai-agg:citation-return-state:v1';

export interface CitationReturnState {
  conversationId: string;
  messageId?: string;
  scrollTop: number;
  savedAt?: number;
}

/** 保存前往知识库前的对话与滚动位置 */
export function saveCitationReturnState(state: CitationReturnState): void {
  if (typeof window === 'undefined' || !state.conversationId.trim()) return;
  try {
    const payload: CitationReturnState = {
      conversationId: state.conversationId.trim(),
      ...(state.messageId?.trim() ? { messageId: state.messageId.trim() } : {}),
      scrollTop: Number.isFinite(state.scrollTop) && state.scrollTop > 0 ? state.scrollTop : 0, // qa-mutate-ignore: scrollTop=0 时 > 与 >= 在 JSON 序列化后均产出 0
      savedAt: state.savedAt ?? Date.now(),
    };
    window.sessionStorage.setItem(CITATION_RETURN_STATE_KEY, JSON.stringify(payload));
  } catch {
    // 隐私模式或存储配额已满时静默忽略，不阻断页面跳转
  }
}

/** 读取当前待恢复的返回位置（不清除） */
export function readCitationReturnState(): CitationReturnState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(CITATION_RETURN_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CitationReturnState> | null;
    if (!parsed || typeof parsed.conversationId !== 'string' || !parsed.conversationId.trim()) {
      return null;
    }
    const scrollTop =
      typeof parsed.scrollTop === 'number' && Number.isFinite(parsed.scrollTop) && parsed.scrollTop > 0
        ? parsed.scrollTop
        : 0;
    return {
      conversationId: parsed.conversationId.trim(),
      ...(typeof parsed.messageId === 'string' && parsed.messageId.trim()
        ? { messageId: parsed.messageId.trim() }
        : {}),
      scrollTop,
      ...(typeof parsed.savedAt === 'number' ? { savedAt: parsed.savedAt } : {}),
    };
  } catch {
    return null;
  }
}

/** 清除返回位置状态 */
export function clearCitationReturnState(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(CITATION_RETURN_STATE_KEY);
  } catch {
    // 忽略存储访问异常
  }
}

/** 读取并立即清除待恢复的返回位置（一次性消费） */
export function consumeCitationReturnState(): CitationReturnState | null {
  const state = readCitationReturnState();
  if (state) {
    clearCitationReturnState();
  }
  return state;
}
