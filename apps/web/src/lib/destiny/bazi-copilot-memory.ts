/**
 * 八字追问的页面级会话记忆（仅存内存，不落 localStorage/IndexedDB）：
 * - 关闭抽屉、从大运卡再次发起追问：同一命盘接得上前文（US-9）
 * - 换命盘各自独立；离开命理工作区（clearCopilotMemory）后全部清空
 */
export type CopilotMemoryMsg = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status?: 'complete' | 'thinking' | 'typing' | 'failed';
  displayedContent?: string;
};

const storeByKey = new Map<string, CopilotMemoryMsg[]>();

export function readCopilotMemory(sessionKey: string): CopilotMemoryMsg[] | null {
  const arr = storeByKey.get(sessionKey);
  return arr && arr.length > 0 ? arr.map((m) => ({ ...m })) : null;
}

export function writeCopilotMemory(sessionKey: string, messages: CopilotMemoryMsg[]): void {
  storeByKey.set(sessionKey, messages.slice(-40).map((m) => ({ ...m })));
}

export function clearCopilotMemory(): void {
  storeByKey.clear();
}
