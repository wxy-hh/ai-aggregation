import { beforeEach, describe, expect, it } from 'vitest';
import { clearCopilotMemory, readCopilotMemory, writeCopilotMemory } from './bazi-copilot-memory';

describe('bazi-copilot-memory 页面级记忆', () => {
  beforeEach(() => clearCopilotMemory());

  it('同一 sessionKey 写入后可读回；换 sessionKey 或 clear 后返回 null；不共享引用', () => {
    const msgs = [{ id: '1', role: 'user' as const, content: '第一问' }];
    writeCopilotMemory('key-a', msgs);
    msgs[0].content = '外部篡改';
    expect(readCopilotMemory('key-a')?.[0].content).toBe('第一问');
    expect(readCopilotMemory('key-b')).toBeNull();
    writeCopilotMemory('key-b', [{ id: 'b', role: 'assistant', content: '乙会话' }]);
    expect(readCopilotMemory('key-a')?.[0].content).toBe('第一问');
    expect(readCopilotMemory('key-b')?.[0].content).toBe('乙会话');
    clearCopilotMemory();
    expect(readCopilotMemory('key-a')).toBeNull();
    writeCopilotMemory('k-empty', []);
    expect(readCopilotMemory('k-empty')).toBeNull();
  });
});
